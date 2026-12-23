/**
 * F4.11: controlled physical removal of photo files (docs/MEDIA_STORAGE.md §Retentie). Never part
 * of a request: run on purpose with `npm run media:cleanup` (dry run) or `-- --apply`.
 *
 * 1. Orphans: an active asset that no gallery item uses and that is older than `orphanHours` (an
 *    upload whose gallery item was never saved) is archived.
 * 2. Expired: an archived asset older than the retention period that no item uses is deleted from
 *    the database (the foreign key from gallery_items refuses it while in use) and then from disk.
 * 3. Stray folders: an asset folder without a database row (a crash between writing the files and
 *    the transaction) older than `strayMinutes`.
 * 4. Unfinished temporary uploads older than `strayMinutes`.
 * Every removal writes an audit row without file names (actor "system").
 */
import { and, eq, lt, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { auditLog, galleryItems, mediaAssets } from "../db/schema/index.ts";
import type { MediaStorage } from "./storage.ts";

export interface CleanupOptions {
  apply: boolean;
  archiveRetentionDays: number;
  orphanHours?: number;
  strayMinutes?: number;
  now?: Date;
}

export interface CleanupReport {
  apply: boolean;
  orphansArchived: number;
  assetsDeleted: number;
  strayFolders: number;
  temporaryFiles: number;
}

const unused = sql`NOT EXISTS (SELECT 1 FROM ${galleryItems} WHERE ${galleryItems.imageAssetId} = ${mediaAssets.id})`;

export async function cleanupMedia(
  db: Database,
  storage: MediaStorage,
  options: CleanupOptions,
): Promise<CleanupReport> {
  const now = options.now ?? new Date();
  const orphanBefore = new Date(now.getTime() - (options.orphanHours ?? 24) * 3600_000);
  const archivedBefore = new Date(now.getTime() - options.archiveRetentionDays * 86400_000);
  const strayMs = (options.strayMinutes ?? 60) * 60_000;
  const report: CleanupReport = {
    apply: options.apply,
    orphansArchived: 0,
    assetsDeleted: 0,
    strayFolders: 0,
    temporaryFiles: 0,
  };

  // 1. Orphans.
  const orphanWhere = and(
    eq(mediaAssets.status, "active"),
    lt(mediaAssets.createdAt, orphanBefore),
    unused,
  );
  if (options.apply) {
    const rows = await db
      .update(mediaAssets)
      .set({ status: "archived", archivedAt: now })
      .where(orphanWhere)
      .returning({ id: mediaAssets.id });
    report.orphansArchived = rows.length;
  } else {
    report.orphansArchived = (
      await db.select({ id: mediaAssets.id }).from(mediaAssets).where(orphanWhere)
    ).length;
  }

  // 2. Expired archived assets: row first (in a transaction with its audit row), then files.
  const expired = await db
    .select({ id: mediaAssets.id, storageKey: mediaAssets.storageKey })
    .from(mediaAssets)
    .where(
      and(eq(mediaAssets.status, "archived"), lt(mediaAssets.archivedAt, archivedBefore), unused),
    );
  for (const asset of expired) {
    report.assetsDeleted += 1;
    if (!options.apply) continue;
    const deleted = await db.transaction(async (tx) => {
      const rows = await tx
        .delete(mediaAssets)
        .where(and(eq(mediaAssets.id, asset.id), eq(mediaAssets.status, "archived"), unused))
        .returning({ id: mediaAssets.id });
      if (rows.length === 0) return false;
      await tx.insert(auditLog).values({
        staffMemberId: null,
        entity: "media_asset",
        entityId: asset.id,
        action: "delete",
        before: { status: "archived" },
        after: { change: "media_cleanup", actor: "system" },
      });
      return true;
    });
    if (deleted) await storage.removeAsset(asset.storageKey);
    else report.assetsDeleted -= 1;
  }

  // 3. Folders without a row.
  const known = new Set(
    (await db.select({ key: mediaAssets.storageKey }).from(mediaAssets)).map((r) => r.key),
  );
  for (const folder of await storage.listAssets()) {
    if (known.has(folder.key) || now.getTime() - folder.modifiedMs < strayMs) continue;
    report.strayFolders += 1;
    if (options.apply) await storage.removeAsset(folder.key);
  }

  // 4. Unfinished uploads.
  if (options.apply) report.temporaryFiles = await storage.removeStaleTemporary(strayMs);
  return report;
}
