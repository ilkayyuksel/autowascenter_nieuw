/**
 * F5.2: packs a verified F5.1 bundle folder into ONE tar file (then encrypted as a whole) and
 * unpacks it again. Deliberately minimal and strict: a flat POSIX ustar archive with exactly the
 * five bundle files, regular files only. Unpacking refuses any other name, a path, a link, a
 * duplicate or a bad header checksum, so a manipulated archive can never write outside the target.
 */
import { createReadStream, createWriteStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import { BackupError, DATA_FILES, MANIFEST, SUMS } from "./common.ts";

export const BUNDLE_FILES = [MANIFEST, SUMS, ...DATA_FILES] as const;
const BLOCK = 512;
const OCTAL_LIMIT = 0o77777777777; // 11 octal digits: 8 GiB - 1

function writeString(header: Buffer, offset: number, length: number, value: string) {
  header.write(value.slice(0, length), offset, length, "utf8");
}

function writeOctal(header: Buffer, offset: number, length: number, value: number) {
  writeString(header, offset, length, `${value.toString(8).padStart(length - 1, "0")}\0`);
}

/** Size field; above 8 GiB in GNU base-256 (big-endian binary, high bit set). */
function writeSize(header: Buffer, value: number) {
  if (value <= OCTAL_LIMIT) return writeOctal(header, 124, 12, value);
  header[124] = 0x80;
  let rest = BigInt(value);
  for (let i = 135; i > 124; i--) {
    header[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
}

function checksum(header: Buffer): number {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
  return sum;
}

function headerFor(name: string, size: number, mtime: number): Buffer {
  const header = Buffer.alloc(BLOCK);
  writeString(header, 0, 100, name);
  writeOctal(header, 100, 8, 0o600);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeSize(header, size);
  writeOctal(header, 136, 12, Math.floor(mtime / 1000));
  header[156] = 0x30; // "0": regular file
  writeString(header, 257, 6, "ustar\0");
  writeString(header, 263, 2, "00");
  writeString(header, 148, 8, `${checksum(header).toString(8).padStart(6, "0")}\0 `);
  return header;
}

/** Writes `dir`'s bundle files into a new tar file (never overwrites, mode 0600). */
export async function packBundle(dir: string, target: string): Promise<void> {
  const out = createWriteStream(target, { flags: "wx", mode: 0o600 });
  const done = new Promise<void>((resolve, reject) => {
    out.on("finish", resolve);
    out.on("error", reject);
  });
  const write = (chunk: Buffer) =>
    new Promise<void>((resolve, reject) => out.write(chunk, (e) => (e ? reject(e) : resolve())));
  try {
    for (const name of BUNDLE_FILES) {
      const path = join(dir, name);
      const info = await stat(path);
      if (!info.isFile()) throw new BackupError("PACK_FAILED", `${name} is not a file`);
      await write(headerFor(name, info.size, info.mtimeMs));
      let written = 0;
      for await (const chunk of createReadStream(path)) {
        await write(chunk as Buffer);
        written += (chunk as Buffer).length;
      }
      if (written !== info.size)
        throw new BackupError("PACK_FAILED", `${name} changed while packing`);
      const pad = (BLOCK - (info.size % BLOCK)) % BLOCK;
      if (pad) await write(Buffer.alloc(pad));
    }
    await write(Buffer.alloc(BLOCK * 2));
  } finally {
    out.end();
  }
  await done;
}

function readString(header: Buffer, offset: number, length: number): string {
  const raw = header.subarray(offset, offset + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? length : end).toString("utf8");
}

function readSize(header: Buffer): number {
  if (header[124]! & 0x80) {
    let value = 0n;
    for (let i = 125; i < 136; i++) value = (value << 8n) | BigInt(header[i]!);
    if (value > BigInt(Number.MAX_SAFE_INTEGER))
      throw new BackupError("INVALID_ARCHIVE", "Entry too large");
    return Number(value);
  }
  const text = readString(header, 124, 12).trim();
  if (!/^[0-7]+$/.test(text)) throw new BackupError("INVALID_ARCHIVE", "Bad size field");
  return Number.parseInt(text, 8);
}

/** Unpacks exactly the five bundle files into the (existing, empty) folder `dir`. */
export async function unpackBundle(file: string, dir: string): Promise<void> {
  const input = await open(file, "r");
  try {
    const total = (await input.stat()).size;
    const seen = new Set<string>();
    let position = 0;
    const header = Buffer.alloc(BLOCK);
    for (;;) {
      if (position + BLOCK > total) throw new BackupError("INVALID_ARCHIVE", "Archive ends early");
      await input.read(header, 0, BLOCK, position);
      position += BLOCK;
      if (header.every((b) => b === 0)) break;
      const stored = Number.parseInt(readString(header, 148, 8).trim(), 8);
      if (stored !== checksum(header))
        throw new BackupError("INVALID_ARCHIVE", "Bad header checksum");
      if (readString(header, 257, 6) !== "ustar")
        throw new BackupError("INVALID_ARCHIVE", "Not a ustar archive");
      const type = header[156];
      if (type !== 0x30 && type !== 0)
        throw new BackupError("INVALID_ARCHIVE", "Only regular files are allowed");
      const name = readString(header, 0, 100);
      if (
        readString(header, 345, 155) !== "" ||
        !(BUNDLE_FILES as readonly string[]).includes(name) ||
        seen.has(name)
      ) {
        throw new BackupError("INVALID_ARCHIVE", "Unexpected entry in the backup archive");
      }
      seen.add(name);
      const size = readSize(header);
      if (position + size > total) throw new BackupError("INVALID_ARCHIVE", "Archive ends early");
      const out = await open(join(dir, name), "wx", 0o600);
      try {
        const chunk = Buffer.alloc(1 << 20);
        let left = size;
        let at = position;
        while (left > 0) {
          const { bytesRead } = await input.read(chunk, 0, Math.min(chunk.length, left), at);
          if (bytesRead === 0) throw new BackupError("INVALID_ARCHIVE", "Archive ends early");
          await out.write(chunk, 0, bytesRead);
          left -= bytesRead;
          at += bytesRead;
        }
      } finally {
        await out.close();
      }
      position += size + ((BLOCK - (size % BLOCK)) % BLOCK);
    }
    const missing = BUNDLE_FILES.filter((n) => !seen.has(n));
    if (missing.length > 0)
      throw new BackupError("INVALID_ARCHIVE", `Archive lacks: ${missing.join(", ")}`);
  } finally {
    await input.close();
  }
}
