/**
 * Travel zones, postcode rules and business settings (F3.2, owner only). The zone of a postcode is
 * only ever decided by packages/domain (matchingZoneRule / resolveZone) over the active rules; the
 * lookup below is the same calculation the public API and the booking flow use. A zone or fee
 * change never alters a stored request: it keeps its zone name and travel fee snapshot.
 */
import { asc, eq, sql } from "drizzle-orm";
import { matchingZoneRule } from "../../../packages/domain/src/index.ts";
import { authorize } from "../auth/permissions.ts";
import type { Database, Executor } from "../db/client.ts";
import { businessSettings, postcodeZoneRules, travelZones } from "../db/schema/index.ts";
import type { Principal } from "../plugins/request-context.ts";
import { travelBufferSettingConflicts } from "../repositories/availability.ts";
import { loadCatalog } from "../repositories/catalog.ts";
import { DomainError } from "../repositories/errors.ts";
import { createRow, deleteRow, updateRow } from "./admin-support.ts";

type Req = { requestId?: string | undefined };

export async function listZonesAdmin(db: Executor, principal: Principal) {
  authorize(principal, "zones:manage");
  const zones = await db.select().from(travelZones).orderBy(asc(travelZones.sortOrder));
  const rules = await db
    .select()
    .from(postcodeZoneRules)
    .orderBy(asc(postcodeZoneRules.priority), asc(postcodeZoneRules.postcodeFrom));
  return zones.map((zone) => ({
    ...zone,
    rules: rules.filter((rule) => rule.zoneId === zone.id),
  }));
}

export const createZone = (
  db: Database,
  principal: Principal,
  values: typeof travelZones.$inferInsert & Req,
) => {
  const { requestId, ...row } = values;
  return createRow(db, principal, travelZones, {
    permission: "zones:manage",
    entity: "travel_zone",
    requestId,
    values: row,
  });
};

/** Name, fee, order and active flag. A zone is never deleted: requests refer to it. */
export const updateZone = (
  db: Database,
  principal: Principal,
  input: {
    id: string;
    expectedVersion: number;
    patch: Partial<typeof travelZones.$inferInsert>;
  } & Req,
) =>
  updateRow(db, principal, travelZones, {
    permission: "zones:manage",
    entity: "travel_zone",
    ...input,
  });

export async function listRulesAdmin(
  db: Executor,
  principal: Principal,
  filter: { zoneId?: string | undefined },
) {
  authorize(principal, "zones:manage");
  return db
    .select({
      id: postcodeZoneRules.id,
      zoneId: postcodeZoneRules.zoneId,
      zone: travelZones.slug,
      postcodeFrom: postcodeZoneRules.postcodeFrom,
      postcodeTo: postcodeZoneRules.postcodeTo,
      priority: postcodeZoneRules.priority,
      note: postcodeZoneRules.note,
      active: postcodeZoneRules.active,
      updatedAt: postcodeZoneRules.updatedAt,
      version: postcodeZoneRules.version,
    })
    .from(postcodeZoneRules)
    .innerJoin(travelZones, eq(postcodeZoneRules.zoneId, travelZones.id))
    .where(filter.zoneId ? eq(postcodeZoneRules.zoneId, filter.zoneId) : undefined)
    .orderBy(asc(postcodeZoneRules.priority), asc(postcodeZoneRules.postcodeFrom));
}

async function assertZone(tx: Executor, zoneId: string) {
  const [zone] = await tx
    .select({ id: travelZones.id })
    .from(travelZones)
    .where(eq(travelZones.id, zoneId));
  if (!zone) {
    throw new DomainError("UNKNOWN_REFERENCE", "Zone", { zoneId: "Deze zone bestaat niet." });
  }
}

export const createRule = (
  db: Database,
  principal: Principal,
  values: typeof postcodeZoneRules.$inferInsert & Req,
) => {
  const { requestId, ...row } = values;
  return createRow(db, principal, postcodeZoneRules, {
    permission: "zones:manage",
    entity: "postcode_zone_rule",
    requestId,
    values: row,
    check: (tx) => assertZone(tx, row.zoneId),
  });
};

/** Change a rule, including (de)activating it; the range must stay ordered. */
export const updateRule = (
  db: Database,
  principal: Principal,
  input: {
    id: string;
    expectedVersion: number;
    patch: Partial<typeof postcodeZoneRules.$inferInsert>;
  } & Req,
) =>
  updateRow(db, principal, postcodeZoneRules, {
    permission: "zones:manage",
    entity: "postcode_zone_rule",
    ...input,
    check: async (tx, row, next) => {
      if (next.zoneId !== row.zoneId) await assertZone(tx, next.zoneId);
      if (next.postcodeFrom > next.postcodeTo) {
        throw new DomainError("PROFILE_INVALID", "Range", [
          { path: ["postcodeTo"], message: "Het bereik is omgekeerd." },
        ]);
      }
    },
  });

/** A rule is configuration, not history: it may be deleted (audited). */
export const deleteRule = (
  db: Database,
  principal: Principal,
  input: { id: string; expectedVersion: number } & Req,
) =>
  deleteRow(db, principal, postcodeZoneRules, {
    permission: "zones:manage",
    entity: "postcode_zone_rule",
    ...input,
  });

/**
 * Test tool: which active rule decides a postcode, with the domain function the booking flow uses.
 * Also counts how many active rules match, so overlapping rules are visible.
 */
export async function lookupZone(db: Executor, principal: Principal, postcode: string) {
  authorize(principal, "zones:manage");
  const catalog = await loadCatalog(db);
  const number = Number(postcode);
  const rule = matchingZoneRule(catalog.zoneRules, number);
  const zone = rule ? (catalog.zones.find((z) => z.slug === rule.zone) ?? null) : null;
  return {
    postcode,
    zone: zone ? { slug: zone.slug, name: zone.name, feeCents: zone.feeCents } : null,
    matchedRule: rule ?? null,
    matchingActiveRules: catalog.zoneRules.filter(
      (r) => number >= r.postcodeFrom && number <= r.postcodeTo,
    ).length,
    inServiceArea: zone !== null,
  };
}

// ---- Business settings -------------------------------------------------------------------------

export async function getSettingsAdmin(db: Executor, principal: Principal) {
  authorize(principal, "settings:manage");
  const [row] = await db.select().from(businessSettings).where(eq(businessSettings.id, 1));
  if (!row) throw new Error("business_settings is empty: run the catalogue seed first");
  return { ...row, id: undefined };
}

/**
 * Business details and the on-site minimum. The time zone is not editable here: stored times and
 * the agenda depend on it. Credentials and secrets are never settings.
 *
 * F4.17: a new travel buffer is checked against the active planning under the scheduling lock, so
 * no reservation or confirmation can slip in between the check and the update. When consecutive
 * appointments at different places would lie closer together than the new buffer, nothing is
 * saved (409 TRAVEL_BUFFER_SETTING_CONFLICT with the pairs and the missing minutes); appointments
 * are never moved or cancelled automatically. Lock order: the settings row (updateRow), then the
 * scheduling lock. Scheduling paths take only the scheduling lock and read the settings without a
 * row lock, so the two orders cannot deadlock.
 */
export async function updateSettings(
  db: Database,
  principal: Principal,
  input: {
    expectedVersion: number;
    patch: Partial<typeof businessSettings.$inferInsert>;
  } & Req,
) {
  const tableWithId = businessSettings as typeof businessSettings & {
    id: typeof businessSettings.id;
  };
  // business_settings has a smallint id = 1; the generic helper compares ids as values.
  const updated = await updateRow(db, principal, tableWithId, {
    permission: "settings:manage",
    entity: "business_settings",
    id: 1 as unknown as string,
    expectedVersion: input.expectedVersion,
    patch: input.patch,
    requestId: input.requestId,
    check: async (tx, _row, next) => {
      if (!("travelBufferMinutes" in input.patch) || next.travelBufferMinutes === null) return;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('app.booking_schedule'))`);
      const conflicts = await travelBufferSettingConflicts(
        tx,
        next.travelBufferMinutes,
        new Date(),
        next.timezone,
      );
      if (conflicts.length > 0) {
        throw new DomainError("TRAVEL_BUFFER_SETTING_CONFLICT", "Buffer conflicts with planning", {
          conflicts,
        });
      }
    },
  });
  return { ...updated, id: undefined };
}
