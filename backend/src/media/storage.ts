/**
 * F4.11: the media volume (docs/MEDIA_STORAGE.md).
 *
 * Layout below MEDIA_ROOT (in Docker: the named volume `autowascenter-new_media_data` on
 * /data/media, writable by the API only):
 *
 *   assets/<storage-key>/thumb.webp | standard.webp | large.webp
 *   tmp/<random>.upload                          (an upload being checked; removed afterwards)
 *
 * Every path is built here from a server-generated UUID and a fixed variant name; nothing from a
 * request (file name, field, header) is ever part of a path, and every resolved path is checked to
 * stay below the root. No directory listing exists: files are only reachable through the API.
 */
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import type { ProcessedVariant, Variant } from "./images.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VARIANTS = new Set<Variant>(["thumb", "standard", "large"]);

export interface MediaStorage {
  /** A fresh path for an incoming upload, inside the volume (not in the tmpfs /tmp). */
  tempPath(): Promise<string>;
  /** Writes all variants of a new asset; the asset appears complete or not at all. */
  writeAsset(key: string, files: ProcessedVariant[]): Promise<void>;
  readVariant(key: string, variant: Variant): Promise<{ stream: Readable; bytes: number } | null>;
  removeAsset(key: string): Promise<void>;
  removeFile(path: string): Promise<void>;
  /** Asset folders present on disk with their age (for the cleanup job). */
  listAssets(): Promise<{ key: string; modifiedMs: number }[]>;
  /** Temporary uploads and unfinished asset folders older than `olderThanMs`. */
  removeStaleTemporary(olderThanMs: number): Promise<number>;
}

export class LocalMediaStorage implements MediaStorage {
  readonly root: string;
  private readonly assets: string;
  private readonly tmp: string;

  constructor(root: string) {
    this.root = resolve(root);
    this.assets = resolve(this.root, "assets");
    this.tmp = resolve(this.root, "tmp");
  }

  /** Creates the two folders; fails early when the volume is missing or read-only. */
  async init(): Promise<void> {
    await mkdir(this.assets, { recursive: true, mode: 0o750 });
    await mkdir(this.tmp, { recursive: true, mode: 0o750 });
  }

  private inside(base: string, ...parts: string[]): string {
    const path = resolve(base, ...parts);
    if (!path.startsWith(base + sep)) throw new Error("media path outside the storage root");
    return path;
  }

  private assetDir(key: string): string {
    if (!UUID.test(key)) throw new Error("invalid storage key");
    return this.inside(this.assets, key);
  }

  async tempPath(): Promise<string> {
    return this.inside(this.tmp, `${randomUUID()}.upload`);
  }

  async writeAsset(key: string, files: ProcessedVariant[]): Promise<void> {
    const target = this.assetDir(key);
    const partial = this.inside(this.assets, `${key}.partial`);
    await mkdir(partial, { mode: 0o750 });
    try {
      for (const file of files) {
        if (!VARIANTS.has(file.variant)) throw new Error("invalid variant");
        // `wx`: never overwrite; mode 0640: readable by the API user only.
        await writeFile(this.inside(partial, `${file.variant}.webp`), file.data, {
          flag: "wx",
          mode: 0o640,
        });
      }
      await rename(partial, target);
    } catch (error) {
      await rm(partial, { recursive: true, force: true });
      throw error;
    }
  }

  async readVariant(key: string, variant: Variant) {
    if (!VARIANTS.has(variant)) return null;
    const path = this.inside(this.assetDir(key), `${variant}.webp`);
    try {
      const info = await stat(path);
      if (!info.isFile()) return null;
      return { stream: createReadStream(path), bytes: info.size };
    } catch {
      return null;
    }
  }

  async removeAsset(key: string): Promise<void> {
    await rm(this.assetDir(key), { recursive: true, force: true });
  }

  /** Removes a temporary upload; only paths inside tmp/ are accepted. */
  async removeFile(path: string): Promise<void> {
    const target = resolve(path);
    if (!target.startsWith(this.tmp + sep)) throw new Error("media path outside tmp/");
    await rm(target, { force: true });
  }

  async listAssets() {
    const entries = await readdir(this.assets, { withFileTypes: true });
    const folders = entries.filter((e) => e.isDirectory() && UUID.test(e.name));
    return Promise.all(
      folders.map(async (e) => ({
        key: e.name,
        modifiedMs: (await stat(this.inside(this.assets, e.name))).mtimeMs,
      })),
    );
  }

  async removeStaleTemporary(olderThanMs: number): Promise<number> {
    const limit = Date.now() - olderThanMs;
    let removed = 0;
    const sweep = async (dir: string, match: (name: string) => boolean) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (!match(entry.name)) continue;
        const path = this.inside(dir, entry.name);
        if ((await stat(path)).mtimeMs > limit) continue;
        await rm(path, { recursive: true, force: true });
        removed += 1;
      }
    };
    await sweep(this.tmp, (name) => name.endsWith(".upload"));
    await sweep(this.assets, (name) => name.endsWith(".partial"));
    return removed;
  }
}
