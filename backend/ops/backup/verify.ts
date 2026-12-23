/**
 * F5.1: integrity check of a backup bundle. A bundle that does not pass every check here is not
 * a backup. Read-only: it never changes the bundle, and Docker only runs throwaway containers
 * without network that read the files through stdin.
 */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  BackupError,
  DATA_FILES,
  MANIFEST,
  SUMS,
  must,
  parseListing,
  readManifest,
  sha256File,
  type Manifest,
  type Runner,
} from "./common.ts";

export type VerifyResult = {
  manifest: Manifest;
  checks: Record<string, string>;
};

async function exists(path: string) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Parses `<sha256>  <name>` lines. */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!match) throw new BackupError("CHECKSUM_MISMATCH", "SHA256SUMS has an unreadable line");
    sums.set(match[2]!, match[1]!);
  }
  return sums;
}

export async function verifyBundle(dir: string, run: Runner): Promise<VerifyResult> {
  const checks: Record<string, string> = {};

  // 1. Expected files.
  for (const name of [MANIFEST, SUMS, ...DATA_FILES]) {
    if (!(await exists(join(dir, name)))) {
      throw new BackupError("MISSING_FILE", `Bundle file missing: ${name}`);
    }
  }
  checks["files"] = "ok";

  // 2. Manifest complete.
  const manifest = await readManifest(dir);
  checks["manifest"] = "ok";

  // 3. Checksums: SHA256SUMS and the manifest agree with the bytes on disk.
  const sums = parseSums(await readFile(join(dir, SUMS), "utf8"));
  for (const name of [MANIFEST, ...DATA_FILES]) {
    const expected = sums.get(name);
    if (!expected)
      throw new BackupError("CHECKSUM_MISMATCH", `SHA256SUMS has no entry for ${name}`);
    const actual = await sha256File(join(dir, name));
    if (actual !== expected)
      throw new BackupError("CHECKSUM_MISMATCH", `Checksum mismatch: ${name}`);
    if (name !== MANIFEST) {
      const entry = manifest.files[name];
      const bytes = (await stat(join(dir, name))).size;
      if (!entry || entry.sha256 !== actual || entry.bytes !== bytes) {
        throw new BackupError("CHECKSUM_MISMATCH", `Manifest does not match ${name}`);
      }
    }
  }
  checks["sha256"] = `ok (${sums.size} files)`;

  // 4. Database dump: custom format and readable by pg_restore of the same major version.
  const head = (await readFile(join(dir, "db.dump"))).subarray(0, 5).toString("latin1");
  if (head !== "PGDMP")
    throw new BackupError("INVALID_DUMP", "db.dump is not a pg_dump custom-format archive");
  const list = await must(
    run,
    "INVALID_DUMP",
    "pg_restore --list",
    [
      "run",
      "--rm",
      "-i",
      "--network",
      "none",
      manifest.source.postgresImage,
      "pg_restore",
      "--list",
    ],
    { stdinFile: join(dir, "db.dump") },
  );
  const toc = list.stdout.split(/\r?\n/);
  const tableData = toc.filter((line) => / TABLE DATA /.test(line)).length;
  const tables = Object.keys(manifest.postgres.tables).length;
  if (tables === 0 || tableData !== tables) {
    throw new BackupError(
      "INVALID_DUMP",
      `Dump lists ${tableData} tables with data, manifest ${tables}`,
    );
  }
  if (!toc.some((line) => / SCHEMA - app /.test(line))) {
    throw new BackupError("INVALID_DUMP", "Dump has no schema app");
  }
  checks["pg_restore --list"] =
    `ok (${toc.filter((l) => /^\d+;/.test(l)).length} entries, ${tableData} tables with data)`;

  // 5. Media: listing matches the manifest, the archive contains exactly the listed files.
  const files = parseListing(await readFile(join(dir, "media-files.txt"), "utf8"));
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
  if (files.length !== manifest.media.fileCount || totalBytes !== manifest.media.totalBytes) {
    throw new BackupError("MEDIA_MISMATCH", "media-files.txt does not match the manifest counts");
  }
  const archive = await must(
    run,
    "INVALID_MEDIA_ARCHIVE",
    "tar -t",
    ["run", "--rm", "-i", "--network", "none", manifest.source.postgresImage, "tar", "-tf", "-"],
    { stdinFile: join(dir, "media.tar") },
  );
  const entries = archive.stdout
    .split(/\r?\n/)
    .map((e) => e.trim())
    .filter((e) => e && !e.endsWith("/"))
    .map((e) => (e.startsWith("./") ? e : `./${e}`))
    .sort();
  const listed = files.map((f) => f.path).sort();
  if (entries.length !== listed.length || entries.some((e, i) => e !== listed[i])) {
    throw new BackupError(
      "MEDIA_MISMATCH",
      `media.tar has ${entries.length} files, listing ${listed.length}`,
    );
  }
  const archiveBytes = (await stat(join(dir, "media.tar"))).size;
  if (archiveBytes < totalBytes) {
    throw new BackupError(
      "MEDIA_MISMATCH",
      "media.tar is smaller than the files it should contain",
    );
  }
  checks["media"] = `ok (${files.length} files, ${totalBytes} bytes)`;

  // 6. Database and media agreed at backup time.
  const refs = manifest.media.references;
  if (refs.missingFiles !== 0 || refs.sizeMismatches !== 0) {
    throw new BackupError(
      "MEDIA_MISMATCH",
      "The backup recorded missing or mismatching media files",
    );
  }
  checks["references"] = `ok (${refs.assets} assets, ${refs.variants} variants)`;

  return { manifest, checks };
}
