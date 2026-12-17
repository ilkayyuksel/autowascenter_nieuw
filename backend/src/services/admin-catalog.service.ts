/**
 * Catalogue management (F3.2, owner only): service categories, services, vehicle categories, the
 * price matrix, treatment durations and the combination rules derived from service flags.
 *
 * Rules that protect history:
 * - booking requests keep their own snapshot (names, prices, durations); a catalogue change never
 *   touches a stored request or a confirmed appointment. Before confirmation the server compares
 *   the current catalogue price again (F2.4, PRICE_REVIEW_REQUIRED);
 * - a service or vehicle category that appears in booking history is never deleted: deactivate it
 *   (409 RESOURCE_IN_USE otherwise);
 * - slugs are fixed at creation, because snapshots and duration settings refer to them;
 * - durations are only what the owner enters: no default, no fallback, NULL = not configured.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  locationTypes,
  resolveDuration,
  type LocationType,
  type PriceKind,
} from "../../../packages/domain/src/index.ts";
import { authorize } from "../auth/permissions.ts";
import type { Database, Executor } from "../db/client.ts";
import {
  serviceCategories,
  serviceDurations,
  serviceOffers,
  services,
  vehicleCategories,
} from "../db/schema/index.ts";
import type { Principal } from "../plugins/request-context.ts";
import { loadDurationEntries } from "../repositories/catalog.ts";
import { DomainError } from "../repositories/errors.ts";
import { catalogVersion, combinationRules } from "./catalog.service.ts";
import {
  actingStaff,
  bump,
  countOf,
  createRow,
  deleteRow,
  updateRow,
  writeAudit,
} from "./admin-support.ts";

type Req = { requestId?: string | undefined };

function unknownReference(field: string, message: string): never {
  throw new DomainError("UNKNOWN_REFERENCE", message, { [field]: message });
}

// ---- Service categories ------------------------------------------------------------------------

export async function listServiceCategoriesAdmin(db: Executor, principal: Principal) {
  authorize(principal, "catalog:manage");
  return db
    .select({
      id: serviceCategories.id,
      slug: serviceCategories.slug,
      name: serviceCategories.name,
      description: serviceCategories.description,
      sortOrder: serviceCategories.sortOrder,
      active: serviceCategories.active,
      serviceCount: sql<number>`(SELECT count(*)::int FROM app.services s WHERE s.category_id = ${serviceCategories.id})`,
      updatedAt: serviceCategories.updatedAt,
      version: serviceCategories.version,
    })
    .from(serviceCategories)
    .orderBy(asc(serviceCategories.sortOrder), asc(serviceCategories.slug));
}

export const createServiceCategory = (
  db: Database,
  principal: Principal,
  values: typeof serviceCategories.$inferInsert & Req,
) => {
  const { requestId, ...row } = values;
  return createRow(db, principal, serviceCategories, {
    permission: "catalog:manage",
    entity: "service_category",
    requestId,
    values: row,
  });
};

export const updateServiceCategory = (
  db: Database,
  principal: Principal,
  input: {
    id: string;
    expectedVersion: number;
    patch: Partial<typeof serviceCategories.$inferInsert>;
  } & Req,
) =>
  updateRow(db, principal, serviceCategories, {
    permission: "catalog:manage",
    entity: "service_category",
    ...input,
  });

/** Only an empty category can be deleted; otherwise move or deactivate its services first. */
export const deleteServiceCategory = (
  db: Database,
  principal: Principal,
  input: { id: string; expectedVersion: number } & Req,
) =>
  deleteRow(db, principal, serviceCategories, {
    permission: "catalog:manage",
    entity: "service_category",
    ...input,
    inUse: async (tx) => ({
      services: await countOf(
        tx,
        sql`SELECT count(*)::int AS n FROM app.services WHERE category_id = ${input.id}`,
      ),
    }),
  });

// ---- Vehicle categories ------------------------------------------------------------------------

export async function listVehicleCategoriesAdmin(db: Executor, principal: Principal) {
  authorize(principal, "catalog:manage");
  return db
    .select({
      id: vehicleCategories.id,
      slug: vehicleCategories.slug,
      name: vehicleCategories.name,
      description: vehicleCategories.description,
      examples: vehicleCategories.examples,
      sortOrder: vehicleCategories.sortOrder,
      active: vehicleCategories.active,
      offerCount: sql<number>`(SELECT count(*)::int FROM app.service_offers o WHERE o.vehicle_category_id = ${vehicleCategories.id})`,
      updatedAt: vehicleCategories.updatedAt,
      version: vehicleCategories.version,
    })
    .from(vehicleCategories)
    .orderBy(asc(vehicleCategories.sortOrder), asc(vehicleCategories.slug));
}

export const createVehicleCategory = (
  db: Database,
  principal: Principal,
  values: typeof vehicleCategories.$inferInsert & Req,
) => {
  const { requestId, ...row } = values;
  return createRow(db, principal, vehicleCategories, {
    permission: "catalog:manage",
    entity: "vehicle_category",
    requestId,
    values: row,
  });
};

export const updateVehicleCategory = (
  db: Database,
  principal: Principal,
  input: {
    id: string;
    expectedVersion: number;
    patch: Partial<typeof vehicleCategories.$inferInsert>;
  } & Req,
) =>
  updateRow(db, principal, vehicleCategories, {
    permission: "catalog:manage",
    entity: "vehicle_category",
    ...input,
  });

/** Deletes a category that no request or customer vehicle uses; its prices and durations go too. */
export const deleteVehicleCategory = (
  db: Database,
  principal: Principal,
  input: { id: string; expectedVersion: number } & Req,
) =>
  deleteRow(db, principal, vehicleCategories, {
    permission: "catalog:manage",
    entity: "vehicle_category",
    ...input,
    inUse: async (tx) => ({
      bookingRequests: await countOf(
        tx,
        sql`SELECT count(*)::int AS n FROM app.booking_requests WHERE vehicle_category_id = ${input.id}`,
      ),
      customerVehicles: await countOf(
        tx,
        sql`SELECT count(*)::int AS n FROM app.customer_vehicles WHERE vehicle_category_id = ${input.id}`,
      ),
    }),
    cascade: async (tx) => ({
      serviceOffers: await countOf(
        tx,
        sql`SELECT count(*)::int AS n FROM app.service_offers WHERE vehicle_category_id = ${input.id}`,
      ),
      serviceDurations: await countOf(
        tx,
        sql`SELECT count(*)::int AS n FROM app.service_durations WHERE vehicle_category_id = ${input.id}`,
      ),
    }),
  });

// ---- Services ----------------------------------------------------------------------------------

export async function listServicesAdmin(
  db: Executor,
  principal: Principal,
  filter: { category?: string | undefined; active?: boolean | undefined },
) {
  authorize(principal, "catalog:manage");
  return db
    .select({
      id: services.id,
      slug: services.slug,
      categoryId: services.categoryId,
      category: serviceCategories.slug,
      name: services.name,
      description: services.description,
      role: services.role,
      exclusiveGroup: services.exclusiveGroup,
      requiresCoveredGarageOnSite: services.requiresCoveredGarageOnSite,
      bookable: services.bookable,
      visible: services.visible,
      active: services.active,
      sortOrder: services.sortOrder,
      imagePath: services.imagePath,
      usedInBookingRequests: sql<boolean>`EXISTS (SELECT 1 FROM app.booking_request_items i WHERE i.service_id = ${services.id})`,
      updatedAt: services.updatedAt,
      version: services.version,
    })
    .from(services)
    .innerJoin(serviceCategories, eq(services.categoryId, serviceCategories.id))
    .where(
      and(
        filter.category ? eq(serviceCategories.slug, filter.category) : undefined,
        filter.active !== undefined ? eq(services.active, filter.active) : undefined,
      ),
    )
    .orderBy(asc(services.sortOrder), asc(services.slug));
}

async function assertCategory(tx: Executor, categoryId: string) {
  const [found] = await tx
    .select({ id: serviceCategories.id })
    .from(serviceCategories)
    .where(eq(serviceCategories.id, categoryId));
  if (!found) unknownReference("categoryId", "Deze categorie bestaat niet.");
}

export const createService = (
  db: Database,
  principal: Principal,
  values: typeof services.$inferInsert & Req,
) => {
  const { requestId, ...row } = values;
  return createRow(db, principal, services, {
    permission: "catalog:manage",
    entity: "service",
    requestId,
    values: row,
    check: (tx) => assertCategory(tx, row.categoryId),
  });
};

export const updateService = (
  db: Database,
  principal: Principal,
  input: {
    id: string;
    expectedVersion: number;
    patch: Partial<typeof services.$inferInsert>;
  } & Req,
) =>
  updateRow(db, principal, services, {
    permission: "catalog:manage",
    entity: "service",
    ...input,
    check: async (tx, row, next) => {
      if (next.categoryId !== row.categoryId) await assertCategory(tx, next.categoryId);
    },
  });

/**
 * Deletes a service that never appeared in a booking request or promotion; its prices and
 * durations go with it. A service with history can only be deactivated.
 */
export const deleteService = (
  db: Database,
  principal: Principal,
  input: { id: string; expectedVersion: number } & Req,
) =>
  deleteRow(db, principal, services, {
    permission: "catalog:manage",
    entity: "service",
    ...input,
    inUse: async (tx) => ({
      bookingRequests: await countOf(
        tx,
        sql`SELECT count(DISTINCT booking_request_id)::int AS n FROM app.booking_request_items WHERE service_id = ${input.id}`,
      ),
      promotions: await countOf(
        tx,
        sql`SELECT count(*)::int AS n FROM app.promotion_services WHERE service_id = ${input.id}`,
      ),
    }),
    cascade: async (tx) => ({
      serviceOffers: await countOf(
        tx,
        sql`SELECT count(*)::int AS n FROM app.service_offers WHERE service_id = ${input.id}`,
      ),
      serviceDurations: await countOf(
        tx,
        sql`SELECT count(*)::int AS n FROM app.service_durations WHERE service_id = ${input.id}`,
      ),
    }),
  });

/** The combination rules as the API enforces them; they are edited through the service flags. */
export async function combinationRulesAdmin(db: Executor, principal: Principal) {
  authorize(principal, "catalog:manage");
  return {
    ...(await combinationRules(db)),
    editableThrough: {
      exclusiveGroups: "services.exclusiveGroup",
      extrasRequireMainServiceOnSite: "services.role (main | extra)",
      coveredGarageRequiredOnSite: "services.requiresCoveredGarageOnSite",
      onSiteMinimum: "settings.onSiteMinimumCents",
    },
  };
}

// ---- Prices ------------------------------------------------------------------------------------

const offerColumns = {
  id: serviceOffers.id,
  service: services.slug,
  serviceName: services.name,
  serviceActive: services.active,
  vehicle: vehicleCategories.slug,
  vehicleName: vehicleCategories.name,
  vehicleActive: vehicleCategories.active,
  location: serviceOffers.location,
  available: serviceOffers.available,
  priceKind: serviceOffers.priceKind,
  amountCents: serviceOffers.amountCents,
  updatedAt: serviceOffers.updatedAt,
  version: serviceOffers.version,
};

/** The full price matrix, inactive services and vehicles included, in cents incl. VAT. */
export async function listPricesAdmin(
  db: Executor,
  principal: Principal,
  filter: {
    service?: string | undefined;
    vehicle?: string | undefined;
    location?: LocationType | undefined;
  },
) {
  authorize(principal, "catalog:manage");
  const rows = await db
    .select(offerColumns)
    .from(serviceOffers)
    .innerJoin(services, eq(serviceOffers.serviceId, services.id))
    .innerJoin(vehicleCategories, eq(serviceOffers.vehicleCategoryId, vehicleCategories.id))
    .where(
      and(
        filter.service ? eq(services.slug, filter.service) : undefined,
        filter.vehicle ? eq(vehicleCategories.slug, filter.vehicle) : undefined,
        filter.location ? eq(serviceOffers.location, filter.location) : undefined,
      ),
    )
    .orderBy(
      asc(services.sortOrder),
      asc(vehicleCategories.sortOrder),
      asc(serviceOffers.location),
    );
  return { vatIncluded: true, currency: "EUR", unit: "cents", prices: rows };
}

export interface PriceChange {
  service: string;
  vehicle: string;
  location: LocationType;
  available: boolean;
  priceKind: PriceKind;
  amountCents: number | null;
  expectedVersion: number | null;
}

type OfferRow = typeof serviceOffers.$inferSelect;
const priceFields = (row: Pick<OfferRow, "available" | "priceKind" | "amountCents">) => ({
  available: row.available,
  priceKind: row.priceKind,
  amountCents: row.amountCents,
});

function assertKindMatches(kind: PriceKind, amount: number | null, field = "amountCents") {
  if ((kind === "on_request") !== (amount === null)) {
    throw new DomainError("PROFILE_INVALID", "Price kind", [
      {
        path: [field],
        message: "Een prijs op aanvraag heeft geen bedrag; een exacte of vanaf-prijs wel.",
      },
    ]);
  }
  if (amount !== null && (!Number.isSafeInteger(amount) || amount < 0)) {
    throw new DomainError("PROFILE_INVALID", "Amount", [
      { path: [field], message: "Gebruik gehele, niet-negatieve centen." },
    ]);
  }
}

const lockCatalog = (tx: Executor) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('app.catalog_prices'))`);

async function slugIds(tx: Executor) {
  const s = await tx.select({ id: services.id, slug: services.slug }).from(services);
  const v = await tx
    .select({ id: vehicleCategories.id, slug: vehicleCategories.slug })
    .from(vehicleCategories);
  return {
    service: new Map(s.map((row) => [row.slug, row.id])),
    vehicle: new Map(v.map((row) => [row.slug, row.id])),
  };
}

/**
 * Sets prices in one transaction: every change succeeds or none does. An existing row needs the
 * version the owner saw; a missing combination is created with `expectedVersion: null`. Each
 * changed row gets its own audit entry. Booking requests keep their snapshot.
 */
export async function putPrices(
  db: Database,
  principal: Principal,
  input: { changes: PriceChange[] } & Req,
) {
  const keys = input.changes.map((c) => `${c.service}|${c.vehicle}|${c.location}`);
  if (new Set(keys).size !== keys.length) {
    throw new DomainError("PROFILE_INVALID", "Duplicate", [
      { path: ["changes"], message: "Elke combinatie maximaal één keer per wijziging." },
    ]);
  }
  input.changes.forEach((c, i) =>
    assertKindMatches(c.priceKind, c.amountCents, `changes.${i}.amountCents`),
  );
  const updated = await db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, "catalog:manage");
    await lockCatalog(tx);
    const ids = await slugIds(tx);
    const result: {
      id: string;
      service: string;
      vehicle: string;
      location: LocationType;
      changed: boolean;
    }[] = [];
    for (const [i, change] of input.changes.entries()) {
      const serviceId = ids.service.get(change.service);
      const vehicleId = ids.vehicle.get(change.vehicle);
      if (!serviceId) unknownReference(`changes.${i}.service`, "Deze dienst bestaat niet.");
      if (!vehicleId)
        unknownReference(`changes.${i}.vehicle`, "Deze voertuigcategorie bestaat niet.");
      const [existing] = await tx
        .select()
        .from(serviceOffers)
        .where(
          and(
            eq(serviceOffers.serviceId, serviceId),
            eq(serviceOffers.vehicleCategoryId, vehicleId),
            eq(serviceOffers.location, change.location),
          ),
        )
        .for("update");
      const next = priceFields(change);
      const key = { service: change.service, vehicle: change.vehicle, location: change.location };
      if (existing) {
        if (change.expectedVersion !== existing.version) {
          throw new DomainError("VERSION_CONFLICT", "Price changed meanwhile", {
            ...key,
            currentVersion: existing.version,
          });
        }
        const before = priceFields(existing);
        if (JSON.stringify(before) === JSON.stringify(next)) {
          result.push({ id: existing.id, ...key, changed: false });
          continue;
        }
        await tx
          .update(serviceOffers)
          .set({ ...next, updatedBy: actor.id, version: bump(serviceOffers.version) })
          .where(eq(serviceOffers.id, existing.id));
        await writeAudit(tx, {
          actor,
          entity: "service_offer",
          entityId: existing.id,
          action: "update",
          change: "price",
          before: { ...key, ...before, version: existing.version },
          after: { ...key, ...next, version: existing.version + 1 },
          requestId: input.requestId,
        });
        result.push({ id: existing.id, ...key, changed: true });
      } else {
        if (change.expectedVersion !== null) {
          throw new DomainError("VERSION_CONFLICT", "Price row no longer exists", {
            ...key,
            currentVersion: null,
          });
        }
        const [created] = await tx
          .insert(serviceOffers)
          .values({
            serviceId,
            vehicleCategoryId: vehicleId,
            location: change.location,
            ...next,
            updatedBy: actor.id,
          })
          .returning({ id: serviceOffers.id });
        await writeAudit(tx, {
          actor,
          entity: "service_offer",
          entityId: created!.id,
          action: "create",
          change: "price",
          before: null,
          after: { ...key, ...next, version: 1 },
          requestId: input.requestId,
        });
        result.push({ id: created!.id, ...key, changed: true });
      }
    }
    return result;
  });
  const rows = await db
    .select(offerColumns)
    .from(serviceOffers)
    .innerJoin(services, eq(serviceOffers.serviceId, services.id))
    .innerJoin(vehicleCategories, eq(serviceOffers.vehicleCategoryId, vehicleCategories.id))
    .where(
      inArray(
        serviceOffers.id,
        updated.map((u) => u.id),
      ),
    );
  return {
    updated: rows,
    unchanged: updated.filter((u) => !u.changed).map((u) => u.id),
    catalogVersion: await catalogVersion(db),
    note: "Bestaande aanvragen behouden hun prijs-snapshot; bij bevestigen wordt de actuele prijs opnieuw gecontroleerd.",
  };
}

/** One price row by id (PATCH): the same rules as putPrices. */
export async function patchPrice(
  db: Database,
  principal: Principal,
  input: {
    id: string;
    expectedVersion: number;
    available?: boolean | undefined;
    priceKind?: PriceKind | undefined;
    amountCents?: number | null | undefined;
  } & Req,
) {
  authorize(principal, "catalog:manage");
  const [row] = await db
    .select({
      service: services.slug,
      vehicle: vehicleCategories.slug,
      location: serviceOffers.location,
      available: serviceOffers.available,
      priceKind: serviceOffers.priceKind,
      amountCents: serviceOffers.amountCents,
    })
    .from(serviceOffers)
    .innerJoin(services, eq(serviceOffers.serviceId, services.id))
    .innerJoin(vehicleCategories, eq(serviceOffers.vehicleCategoryId, vehicleCategories.id))
    .where(eq(serviceOffers.id, input.id));
  if (!row) throw new DomainError("NOT_FOUND", "Price not found");
  const result = await putPrices(db, principal, {
    requestId: input.requestId,
    changes: [
      {
        service: row.service,
        vehicle: row.vehicle,
        location: row.location,
        available: input.available ?? row.available,
        priceKind: input.priceKind ?? row.priceKind,
        amountCents: input.amountCents !== undefined ? input.amountCents : row.amountCents,
        expectedVersion: input.expectedVersion,
      },
    ],
  });
  return { ...result, updated: result.updated[0] ?? null };
}

// ---- Durations ---------------------------------------------------------------------------------

/**
 * The duration configuration for the admin matrix:
 * - `settings`: every configured row (service, vehicle or null = all, location or null = both);
 * - `effective`: per service × active vehicle × location the duration that applies today, with its
 *   `source` in precedence order (vehicle_location → vehicle → location → service_default), or
 *   `status: "not_configured"` with `minutes: null`. Nothing is ever filled in by default.
 */
export async function durationOverview(
  db: Executor,
  principal: Principal,
  filter: { service?: string | undefined },
) {
  authorize(principal, "durations:manage");
  const settings = await db
    .select({
      id: serviceDurations.id,
      service: services.slug,
      vehicle: vehicleCategories.slug,
      location: serviceDurations.location,
      durationMinutes: serviceDurations.durationMinutes,
      updatedAt: serviceDurations.updatedAt,
      version: serviceDurations.version,
    })
    .from(serviceDurations)
    .innerJoin(services, eq(serviceDurations.serviceId, services.id))
    .leftJoin(vehicleCategories, eq(serviceDurations.vehicleCategoryId, vehicleCategories.id))
    .where(filter.service ? eq(services.slug, filter.service) : undefined)
    .orderBy(
      asc(services.sortOrder),
      asc(vehicleCategories.sortOrder),
      asc(serviceDurations.location),
    );
  const serviceRows = await db
    .select({ slug: services.slug, name: services.name, active: services.active })
    .from(services)
    .where(filter.service ? eq(services.slug, filter.service) : undefined)
    .orderBy(asc(services.sortOrder));
  const vehicles = await db
    .select({ slug: vehicleCategories.slug })
    .from(vehicleCategories)
    .where(eq(vehicleCategories.active, true))
    .orderBy(asc(vehicleCategories.sortOrder));
  const offered = new Set(
    (
      await db
        .select({
          service: services.slug,
          vehicle: vehicleCategories.slug,
          location: serviceOffers.location,
        })
        .from(serviceOffers)
        .innerJoin(services, eq(serviceOffers.serviceId, services.id))
        .innerJoin(vehicleCategories, eq(serviceOffers.vehicleCategoryId, vehicleCategories.id))
        .where(eq(serviceOffers.available, true))
    ).map((o) => `${o.service}|${o.vehicle}|${o.location}`),
  );
  const entries = await loadDurationEntries(db);
  const effective = serviceRows.flatMap((service) =>
    vehicles.flatMap((vehicle) =>
      locationTypes.map((location) => {
        const resolved = resolveDuration(entries, service.slug, vehicle.slug, location);
        return {
          service: service.slug,
          serviceActive: service.active,
          vehicle: vehicle.slug,
          location,
          offered: offered.has(`${service.slug}|${vehicle.slug}|${location}`),
          status: resolved ? ("configured" as const) : ("not_configured" as const),
          minutes: resolved?.minutes ?? null,
          source: resolved?.source ?? null,
        };
      }),
    ),
  );
  return {
    unit: "minutes",
    precedence: ["vehicle_location", "vehicle", "location", "service_default"],
    settings,
    effective,
    notConfiguredCount: effective.filter((e) => e.status === "not_configured" && e.offered).length,
  };
}

export interface DurationChange {
  service: string;
  vehicle: string | null;
  location: LocationType | null;
  durationMinutes: number | null;
  expectedVersion: number | null;
}

/**
 * Sets or removes duration settings in one transaction. `durationMinutes: null` removes a setting,
 * so that combination falls back to a less specific setting or becomes "not configured". Confirmed
 * appointments keep their stored duration and times; a change only affects future confirmations.
 */
export async function putDurations(
  db: Database,
  principal: Principal,
  input: { changes: DurationChange[] } & Req,
) {
  const keys = input.changes.map((c) => `${c.service}|${c.vehicle}|${c.location}`);
  if (new Set(keys).size !== keys.length) {
    throw new DomainError("PROFILE_INVALID", "Duplicate", [
      { path: ["changes"], message: "Elke instelling maximaal één keer per wijziging." },
    ]);
  }
  await db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, "durations:manage");
    const ids = await slugIds(tx);
    for (const [i, change] of input.changes.entries()) {
      const serviceId = ids.service.get(change.service);
      if (!serviceId) unknownReference(`changes.${i}.service`, "Deze dienst bestaat niet.");
      const vehicleId = change.vehicle === null ? null : ids.vehicle.get(change.vehicle);
      if (vehicleId === undefined)
        unknownReference(`changes.${i}.vehicle`, "Deze voertuigcategorie bestaat niet.");
      const [existing] = await tx
        .select()
        .from(serviceDurations)
        .where(
          and(
            eq(serviceDurations.serviceId, serviceId),
            vehicleId === null
              ? isNull(serviceDurations.vehicleCategoryId)
              : eq(serviceDurations.vehicleCategoryId, vehicleId),
            change.location === null
              ? isNull(serviceDurations.location)
              : eq(serviceDurations.location, change.location),
          ),
        )
        .for("update");
      const scope = { service: change.service, vehicle: change.vehicle, location: change.location };
      if ((existing?.version ?? null) !== change.expectedVersion) {
        throw new DomainError("VERSION_CONFLICT", "Duration changed meanwhile", {
          ...scope,
          currentVersion: existing?.version ?? null,
        });
      }
      if (change.durationMinutes === null) {
        if (!existing) continue;
        await tx.delete(serviceDurations).where(eq(serviceDurations.id, existing.id));
        await writeAudit(tx, {
          actor,
          entity: "service_duration",
          entityId: existing.id,
          action: "delete",
          change: "duration",
          before: {
            ...scope,
            durationMinutes: existing.durationMinutes,
            version: existing.version,
          },
          after: { ...scope, durationMinutes: null },
          requestId: input.requestId,
        });
      } else if (existing) {
        if (existing.durationMinutes === change.durationMinutes) continue;
        await tx
          .update(serviceDurations)
          .set({
            durationMinutes: change.durationMinutes,
            updatedBy: actor.id,
            version: bump(serviceDurations.version),
          })
          .where(eq(serviceDurations.id, existing.id));
        await writeAudit(tx, {
          actor,
          entity: "service_duration",
          entityId: existing.id,
          action: "update",
          change: "duration",
          before: {
            ...scope,
            durationMinutes: existing.durationMinutes,
            version: existing.version,
          },
          after: {
            ...scope,
            durationMinutes: change.durationMinutes,
            version: existing.version + 1,
          },
          requestId: input.requestId,
        });
      } else {
        const [created] = await tx
          .insert(serviceDurations)
          .values({
            serviceId,
            vehicleCategoryId: vehicleId,
            location: change.location,
            durationMinutes: change.durationMinutes,
            updatedBy: actor.id,
          })
          .returning({ id: serviceDurations.id });
        await writeAudit(tx, {
          actor,
          entity: "service_duration",
          entityId: created!.id,
          action: "create",
          change: "duration",
          before: null,
          after: { ...scope, durationMinutes: change.durationMinutes, version: 1 },
          requestId: input.requestId,
        });
      }
    }
  });
  const touched = [...new Set(input.changes.map((c) => c.service))];
  const overview = await durationOverview(db, principal, {});
  return {
    settings: overview.settings.filter((s) => touched.includes(s.service)),
    effective: overview.effective.filter((e) => touched.includes(e.service)),
    note: "Bevestigde afspraken behouden hun duur en tijdstip; de wijziging geldt voor nieuwe planningen.",
  };
}
