/**
 * F4.11: uploaded gallery photos (owner only, `gallery:manage`). See docs/MEDIA_STORAGE.md.
 *
 * Upload order, so that a failure never leaves a database row without files or the reverse:
 * 1. the route streams the upload to tmp/ in the volume while counting and hashing it;
 * 2. the same SHA-256 already stored → that asset is returned (and restored if it was archived);
 *    nothing is decoded or written again;
 * 3. sharp checks and re-encodes the image (images.ts);
 * 4. the WebP variants are written under a fresh server-generated key;
 * 5. one transaction re-checks the acting owner, inserts the asset, its variants and an audit row.
 *    If it fails, the files of step 4 are removed again.
 * A crash between 4 and 5 leaves a folder without a row; the cleanup job removes it.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { authorize } from "../auth/permissions.ts";
import type { Database, Executor } from "../db/client.ts";
import { galleryItems, mediaAssets, mediaAssetVariants } from "../db/schema/index.ts";
import { ApiError } from "../http/errors.ts";
import { processImage, type Variant } from "../media/images.ts";
import type { MediaStorage } from "../media/storage.ts";
import type { Principal } from "../plugins/request-context.ts";
import { sqlState } from "../repositories/errors.ts";
import { actingStaff, writeAudit } from "./admin-support.ts";

type AssetRow = typeof mediaAssets.$inferSelect;
type VariantRow = typeof mediaAssetVariants.$inferSelect;

/** What the admin API shows of an asset: never the storage key or a file system path. */
export function adminAsset(asset: AssetRow, rows: VariantRow[]) {
  return {
    id: asset.id,
    status: asset.status,
    sourceFormat: asset.sourceFormat,
    sourceBytes: asset.sourceBytes,
    mimeType: asset.mimeType,
    width: asset.width,
    height: asset.height,
    createdAt: asset.createdAt,
    variants: rows
      .map((v) => ({ variant: v.variant, width: v.width, height: v.height, bytes: v.bytes }))
      .sort((a, b) => a.width - b.width),
    previewPath: `/api/v1/admin/media/${asset.id}/thumb`,
  };
}
export type AdminAsset = ReturnType<typeof adminAsset>;

async function variantsOf(db: Executor, assetIds: string[]) {
  if (assetIds.length === 0) return new Map<string, VariantRow[]>();
  const rows = await db
    .select()
    .from(mediaAssetVariants)
    .where(inArray(mediaAssetVariants.assetId, assetIds));
  const byAsset = new Map<string, VariantRow[]>();
  for (const row of rows) byAsset.set(row.assetId, [...(byAsset.get(row.assetId) ?? []), row]);
  return byAsset;
}

// One upload is decoded at a time per API process: bounded memory on a small server.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

export interface UploadInput {
  path: string;
  header: Uint8Array;
  sha256: string;
  bytes: number;
  requestId?: string | undefined;
}

export async function storeUpload(
  db: Database,
  storage: MediaStorage,
  principal: Principal,
  input: UploadInput,
): Promise<{ asset: AdminAsset; duplicate: boolean }> {
  authorize(principal, "gallery:manage");
  const existing = await restoreDuplicate(db, principal, input);
  if (existing) return { asset: existing, duplicate: true };

  return serial(async () => {
    const image = await processImage(input.path, input.header);
    const key = randomUUID();
    try {
      await storage.writeAsset(key, image.variants);
    } catch {
      throw new ApiError(
        503,
        "MEDIA_STORAGE_FAILED",
        "De foto kon niet bewaard worden. Er is niets opgeslagen; probeer het later opnieuw.",
      );
    }
    try {
      const asset = await db.transaction(async (tx) => {
        const actor = await actingStaff(tx, principal, "gallery:manage");
        const [row] = await tx
          .insert(mediaAssets)
          .values({
            storageKey: key,
            sha256: input.sha256,
            sourceFormat: image.format,
            sourceBytes: input.bytes,
            width: image.width,
            height: image.height,
            createdBy: actor.id,
          })
          .returning();
        const rows = await tx
          .insert(mediaAssetVariants)
          .values(
            image.variants.map((v) => ({
              assetId: row!.id,
              variant: v.variant,
              width: v.width,
              height: v.height,
              bytes: v.data.length,
            })),
          )
          .returning();
        // No file name, no EXIF, no path: format, size and dimensions only.
        await writeAudit(tx, {
          actor,
          entity: "media_asset",
          entityId: row!.id,
          action: "create",
          change: "media_asset_upload",
          before: null,
          after: {
            sourceFormat: image.format,
            sourceBytes: input.bytes,
            width: image.width,
            height: image.height,
            variants: rows.map((v) => `${v.variant}:${v.width}x${v.height}`).sort(),
          },
          requestId: input.requestId,
        });
        return adminAsset(row!, rows);
      });
      return { asset, duplicate: false };
    } catch (error) {
      await storage.removeAsset(key).catch(() => undefined);
      // Two identical uploads at the same moment: the other one won; return it.
      if (sqlState(error) === "23505") {
        const winner = await restoreDuplicate(db, principal, input);
        if (winner) return { asset: winner, duplicate: true };
      }
      throw error;
    }
  });
}

/** The asset with the same hash, made active again if it was archived; null when new. */
async function restoreDuplicate(
  db: Database,
  principal: Principal,
  input: UploadInput,
): Promise<AdminAsset | null> {
  return db.transaction(async (tx) => {
    const [found] = await tx
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.sha256, input.sha256))
      .for("update");
    if (!found) return null;
    let asset = found;
    if (found.status === "archived") {
      const actor = await actingStaff(tx, principal, "gallery:manage");
      [asset] = (await tx
        .update(mediaAssets)
        .set({ status: "active", archivedAt: null })
        .where(eq(mediaAssets.id, found.id))
        .returning()) as [AssetRow];
      await writeAudit(tx, {
        actor,
        entity: "media_asset",
        entityId: found.id,
        action: "update",
        change: "media_asset_restore",
        before: { status: "archived" },
        after: { status: "active" },
        requestId: input.requestId,
      });
    }
    return adminAsset(asset, (await variantsOf(tx, [asset.id])).get(asset.id) ?? []);
  });
}

/** An active asset that a gallery item may point to; a field error otherwise. */
export async function assertUsableAsset(tx: Executor, assetId: string) {
  const [asset] = await tx
    .select({ status: mediaAssets.status })
    .from(mediaAssets)
    .where(eq(mediaAssets.id, assetId))
    .for("share");
  if (asset?.status !== "active") {
    throw new ApiError(
      422,
      "MEDIA_NOT_FOUND",
      "Deze foto bestaat niet (meer). Upload ze opnieuw.",
      {
        fields: { imageAssetId: "Deze foto bestaat niet (meer). Upload ze opnieuw." },
      },
    );
  }
}

/**
 * Archives an asset that no gallery item other than `exceptItemId` uses any more. Archived assets
 * are never served; the cleanup job removes their files after the retention period.
 */
export async function archiveIfUnused(tx: Executor, assetId: string, exceptItemId: string) {
  const archived = await tx
    .update(mediaAssets)
    .set({ status: "archived", archivedAt: sql`now()` })
    .where(
      and(
        eq(mediaAssets.id, assetId),
        eq(mediaAssets.status, "active"),
        sql`NOT EXISTS (SELECT 1 FROM ${galleryItems} WHERE ${galleryItems.imageAssetId} = ${assetId} AND ${galleryItems.id} <> ${exceptItemId})`,
      ),
    )
    .returning({ id: mediaAssets.id });
  return archived.length;
}

/** Admin preview of any stored asset (also unpublished or archived). */
export async function adminMediaFile(
  db: Database,
  storage: MediaStorage,
  principal: Principal,
  assetId: string,
  variant: Variant,
) {
  authorize(principal, "gallery:manage");
  const [asset] = await db
    .select({ storageKey: mediaAssets.storageKey, sha256: mediaAssets.sha256 })
    .from(mediaAssets)
    .where(eq(mediaAssets.id, assetId));
  if (!asset) return null;
  const file = await storage.readVariant(asset.storageKey, variant);
  return file ? { ...file, etag: `"${asset.sha256.slice(0, 32)}-${variant}"` } : null;
}

/**
 * Public file: only an active asset that a PUBLISHED gallery item shows. An unpublished, replaced
 * or deleted photo is not reachable, even with a known id.
 */
export async function publicMediaFile(
  db: Database,
  storage: MediaStorage,
  assetId: string,
  variant: Variant,
) {
  const [asset] = await db
    .select({ storageKey: mediaAssets.storageKey, sha256: mediaAssets.sha256 })
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.id, assetId),
        eq(mediaAssets.status, "active"),
        sql`EXISTS (SELECT 1 FROM ${galleryItems} WHERE ${galleryItems.imageAssetId} = ${mediaAssets.id} AND ${galleryItems.published})`,
      ),
    );
  if (!asset) return null;
  const file = await storage.readVariant(asset.storageKey, variant);
  return file ? { ...file, etag: `"${asset.sha256.slice(0, 32)}-${variant}"` } : null;
}

/** GET /api/v1/gallery: published items in order, with responsive image URLs. */
export async function publicGallery(db: Database) {
  const items = await db
    .select({
      id: galleryItems.id,
      title: galleryItems.title,
      description: galleryItems.description,
      category: galleryItems.category,
      kind: galleryItems.kind,
      alt: galleryItems.alt,
      position: galleryItems.sortOrder,
      imagePath: galleryItems.imagePath,
      afterImagePath: galleryItems.afterImagePath,
      assetId: galleryItems.imageAssetId,
      assetStatus: mediaAssets.status,
    })
    .from(galleryItems)
    .leftJoin(mediaAssets, eq(mediaAssets.id, galleryItems.imageAssetId))
    .where(eq(galleryItems.published, true))
    .orderBy(asc(galleryItems.sortOrder), asc(galleryItems.createdAt), asc(galleryItems.id));
  const visible = items.filter((item) => item.imagePath || item.assetStatus === "active");
  const variants = await variantsOf(
    db,
    visible.flatMap((item) => (item.assetId ? [item.assetId] : [])),
  );
  return visible.map((item) => {
    const files = (item.assetId ? (variants.get(item.assetId) ?? []) : []).sort(
      (a, b) => a.width - b.width,
    );
    const url = (variant: string) => `/api/v1/media/${item.assetId}/${variant}`;
    const standard = files.find((f) => f.variant === "standard");
    return {
      id: item.id,
      title: item.title,
      description: item.description,
      category: item.category,
      kind: item.kind,
      alt: item.alt,
      position: item.position,
      image: item.assetId
        ? {
            src: url("standard"),
            thumb: url("thumb"),
            width: standard?.width ?? null,
            height: standard?.height ?? null,
            srcset: files.map((f) => ({ src: url(f.variant), width: f.width })),
          }
        : { src: item.imagePath!, thumb: item.imagePath!, width: null, height: null, srcset: [] },
      afterImage: item.afterImagePath,
    };
  });
}

/** Admin list: every item with its asset (status, size, preview path). */
export async function adminGallery(db: Database, principal: Principal) {
  authorize(principal, "gallery:manage");
  const items = await db
    .select()
    .from(galleryItems)
    .orderBy(asc(galleryItems.sortOrder), asc(galleryItems.createdAt), asc(galleryItems.id));
  const ids = [...new Set(items.flatMap((i) => (i.imageAssetId ? [i.imageAssetId] : [])))];
  const assets = ids.length
    ? await db.select().from(mediaAssets).where(inArray(mediaAssets.id, ids))
    : [];
  const variants = await variantsOf(db, ids);
  const byId = new Map(assets.map((a) => [a.id, adminAsset(a, variants.get(a.id) ?? [])]));
  return items.map((item) => ({
    ...item,
    asset: item.imageAssetId ? (byId.get(item.imageAssetId) ?? null) : null,
  }));
}
