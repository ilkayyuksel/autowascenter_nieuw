/**
 * Promotions and gallery metadata (F3.2, owner only).
 *
 * Promotions are stored and shown, never applied to a price: no quote, request or final price
 * uses them until a separately approved price rule exists (decision B9).
 *
 * Gallery items show either a built-in hashed image below /media/ (website build) or, since
 * F4.11, a photo uploaded through POST /admin/media (services/media.service.ts). A "result" image
 * needs the customer's consent (database constraint).
 */
import { asc, eq, inArray } from "drizzle-orm";
import { authorize } from "../auth/permissions.ts";
import type { Database, Executor } from "../db/client.ts";
import { galleryItems, promotionServices, promotions, services } from "../db/schema/index.ts";
import type { Principal } from "../plugins/request-context.ts";
import { DomainError } from "../repositories/errors.ts";
import { adminGallery, archiveIfUnused, assertUsableAsset } from "./media.service.ts";
import {
  actingStaff,
  bump,
  changes,
  createRow,
  deleteRow,
  lockVersioned,
  updateRow,
  writeAudit,
} from "./admin-support.ts";

type Req = { requestId?: string | undefined };

// ---- Promotions --------------------------------------------------------------------------------

async function promotionServiceSlugs(db: Executor, ids: string[]) {
  if (ids.length === 0) return new Map<string, string[]>();
  const rows = await db
    .select({ promotionId: promotionServices.promotionId, slug: services.slug })
    .from(promotionServices)
    .innerJoin(services, eq(promotionServices.serviceId, services.id))
    .where(inArray(promotionServices.promotionId, ids))
    .orderBy(asc(services.slug));
  const map = new Map<string, string[]>();
  for (const row of rows) map.set(row.promotionId, [...(map.get(row.promotionId) ?? []), row.slug]);
  return map;
}

const present = (row: typeof promotions.$inferSelect, slugs: string[]) => ({
  ...row,
  services: slugs,
  /** Promotions are never applied to quotes or prices (decision B9). */
  appliedToPrices: false,
});

export async function listPromotions(db: Executor, principal: Principal) {
  authorize(principal, "promotions:manage");
  const rows = await db.select().from(promotions).orderBy(asc(promotions.startsOn));
  const slugs = await promotionServiceSlugs(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((row) => present(row, slugs.get(row.id) ?? []));
}

async function serviceIds(tx: Executor, slugs: string[]) {
  const rows = await tx
    .select({ id: services.id, slug: services.slug })
    .from(services)
    .where(inArray(services.slug, slugs));
  const missing = slugs.filter((slug) => !rows.some((r) => r.slug === slug));
  if (missing.length > 0) {
    throw new DomainError("UNKNOWN_REFERENCE", "Services", {
      services: `Onbekende dienst: ${missing.join(", ")}.`,
    });
  }
  return rows.map((r) => r.id);
}

export interface PromotionInput {
  name: string;
  discountPercent: number;
  startsOn: string;
  endsOn: string;
  active: boolean;
  referencePriceCents: number;
  services: string[];
}

export async function createPromotion(
  db: Database,
  principal: Principal,
  input: PromotionInput & Req,
) {
  return db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, "promotions:manage");
    const ids = await serviceIds(tx, input.services);
    const { services: slugs, requestId, ...values } = input;
    const [row] = await tx
      .insert(promotions)
      .values({ ...values, createdBy: actor.id })
      .returning();
    await tx
      .insert(promotionServices)
      .values(ids.map((serviceId) => ({ promotionId: row!.id, serviceId })));
    await writeAudit(tx, {
      actor,
      entity: "promotion",
      entityId: row!.id,
      action: "create",
      change: "promotion_create",
      before: null,
      after: { ...values, services: [...slugs].sort() },
      requestId,
    });
    return present(row!, [...slugs].sort());
  });
}

export async function updatePromotion(
  db: Database,
  principal: Principal,
  input: Partial<PromotionInput> & { id: string; expectedVersion: number } & Req,
) {
  return db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, "promotions:manage");
    const row = await lockVersioned(tx, promotions, input.id, input.expectedVersion);
    const currentSlugs = (await promotionServiceSlugs(tx, [row.id])).get(row.id) ?? [];
    const { id: _id, expectedVersion: _v, requestId, services: nextSlugs, ...patch } = input;
    const diff = changes(row, patch);
    const next = { ...row, ...diff.after };
    if (next.startsOn > next.endsOn) {
      throw new DomainError("PROFILE_INVALID", "Dates", [
        { path: ["endsOn"], message: "Einde ligt voor de start." },
      ]);
    }
    const sortedNext = nextSlugs ? [...nextSlugs].sort() : currentSlugs;
    const servicesChanged = JSON.stringify(sortedNext) !== JSON.stringify(currentSlugs);
    if (diff.changed.length === 0 && !servicesChanged) return present(row, currentSlugs);
    if (servicesChanged) {
      const ids = await serviceIds(tx, sortedNext);
      await tx.delete(promotionServices).where(eq(promotionServices.promotionId, row.id));
      await tx
        .insert(promotionServices)
        .values(ids.map((serviceId) => ({ promotionId: row.id, serviceId })));
    }
    const [updated] = await tx
      .update(promotions)
      .set({ ...diff.after, version: bump(promotions.version) })
      .where(eq(promotions.id, row.id))
      .returning();
    await writeAudit(tx, {
      actor,
      entity: "promotion",
      entityId: row.id,
      action: "update",
      change: "promotion_update",
      before: {
        ...diff.before,
        ...(servicesChanged ? { services: currentSlugs } : {}),
        version: row.version,
      },
      after: {
        ...diff.after,
        ...(servicesChanged ? { services: sortedNext } : {}),
        version: row.version + 1,
      },
      requestId,
    });
    return present(updated!, sortedNext);
  });
}

/** Promotions never affected a price, so deleting one rewrites no history (audited). */
export const deletePromotion = (
  db: Database,
  principal: Principal,
  input: { id: string; expectedVersion: number } & Req,
) =>
  deleteRow(db, principal, promotions, {
    permission: "promotions:manage",
    entity: "promotion",
    ...input,
  });

// ---- Gallery -----------------------------------------------------------------------------------

/** F4.11: every item with its uploaded asset (status, size, admin preview path). */
export const listGallery = (db: Database, principal: Principal) => adminGallery(db, principal);

type GalleryRow = typeof galleryItems.$inferSelect;

/** Rules of the database constraints, checked first for a clear field error. */
function assertGallery(
  row: Pick<GalleryRow, "kind" | "afterImagePath" | "resultConsent" | "imagePath" | "imageAssetId">,
) {
  if (row.kind !== "result" && row.afterImagePath !== null) {
    throw new DomainError("PROFILE_INVALID", "Gallery", [
      { path: ["afterImagePath"], message: "Een na-foto hoort alleen bij een resultaat." },
    ]);
  }
  if (row.kind === "result" && !row.resultConsent) {
    throw new DomainError("PROFILE_INVALID", "Gallery", [
      { path: ["resultConsent"], message: "Een klantresultaat vraagt toestemming van de klant." },
    ]);
  }
  if ((row.imagePath === null) === (row.imageAssetId === null)) {
    throw new DomainError("PROFILE_INVALID", "Gallery", [
      {
        path: ["imageAssetId"],
        message: "Kies een geüploade foto of een bestaand beeld onder /media/, niet beide.",
      },
    ]);
  }
}

export async function createGalleryItem(
  db: Database,
  principal: Principal,
  values: typeof galleryItems.$inferInsert & Req,
) {
  const { requestId, ...row } = values;
  assertGallery({
    kind: row.kind,
    afterImagePath: row.afterImagePath ?? null,
    resultConsent: row.resultConsent ?? false,
    imagePath: row.imagePath ?? null,
    imageAssetId: row.imageAssetId ?? null,
  });
  return createRow(db, principal, galleryItems, {
    permission: "gallery:manage",
    entity: "gallery_item",
    requestId,
    values: row,
    check: async (tx) => {
      if (row.imageAssetId) await assertUsableAsset(tx, row.imageAssetId);
    },
  });
}

/**
 * Metadata changes, (de)activation and replacing the photo. A replaced uploaded photo is archived
 * in the same transaction when no other item uses it; it is never served again.
 */
export const updateGalleryItem = (
  db: Database,
  principal: Principal,
  input: {
    id: string;
    expectedVersion: number;
    patch: Partial<typeof galleryItems.$inferInsert>;
  } & Req,
) =>
  updateRow(db, principal, galleryItems, {
    permission: "gallery:manage",
    entity: "gallery_item",
    ...input,
    check: async (tx, row, next) => {
      assertGallery(next);
      if (next.imageAssetId && next.imageAssetId !== row.imageAssetId) {
        await assertUsableAsset(tx, next.imageAssetId);
      }
      if (row.imageAssetId && row.imageAssetId !== next.imageAssetId) {
        await archiveIfUnused(tx, row.imageAssetId, row.id);
      }
    },
  });

/**
 * Removes the item. Its uploaded photo is archived (no longer served) when no other item uses it;
 * the files are removed later by the cleanup job (docs/MEDIA_STORAGE.md). Built-in /media/ images
 * belong to the website build and stay.
 */
export const deleteGalleryItem = (
  db: Database,
  principal: Principal,
  input: { id: string; expectedVersion: number } & Req,
) =>
  deleteRow(db, principal, galleryItems, {
    permission: "gallery:manage",
    entity: "gallery_item",
    ...input,
    cascade: async (tx) => {
      const [row] = await tx
        .select({ assetId: galleryItems.imageAssetId })
        .from(galleryItems)
        .where(eq(galleryItems.id, input.id));
      return row?.assetId
        ? { archivedMediaAssets: await archiveIfUnused(tx, row.assetId, input.id) }
        : {};
    },
  });

/**
 * F4.11: a new order for the whole gallery in one transaction. Every item must be listed once with
 * the version the caller saw; positions become 10, 20, 30… One audit row records the new order.
 */
export async function reorderGallery(
  db: Database,
  principal: Principal,
  input: { items: { id: string; expectedVersion: number }[] } & Req,
) {
  return db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, "gallery:manage");
    const all = await tx.select({ id: galleryItems.id }).from(galleryItems).for("update");
    const listed = new Set(input.items.map((i) => i.id));
    if (all.length !== listed.size || all.some((row) => !listed.has(row.id))) {
      throw new DomainError("VERSION_CONFLICT", "Gallery changed", { currentVersion: null });
    }
    for (const [index, item] of input.items.entries()) {
      const row = await lockVersioned(tx, galleryItems, item.id, item.expectedVersion);
      const position = (index + 1) * 10;
      if (row.sortOrder === position) continue;
      await tx
        .update(galleryItems)
        .set({ sortOrder: position, version: bump(galleryItems.version) })
        .where(eq(galleryItems.id, item.id));
    }
    await writeAudit(tx, {
      actor,
      entity: "gallery_item",
      entityId: "order",
      action: "update",
      change: "gallery_item_reorder",
      before: null,
      after: { order: input.items.map((i) => i.id) },
      requestId: input.requestId,
    });
    return adminGallery(tx as unknown as Database, principal);
  });
}
