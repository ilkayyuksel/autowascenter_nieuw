/**
 * Admin views on booking requests (F3.2): list with search, filters, sorting and pagination, and
 * the detail with items, status history and the duration that would apply today. Read-only: every
 * change goes through services/booking-lifecycle.service.ts.
 */
import { and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import {
  resolveDuration,
  totalDuration,
  type BookingStatus,
  type LocationType,
} from "../../../packages/domain/src/index.ts";
import { authorize } from "../auth/permissions.ts";
import type { Executor } from "../db/client.ts";
import { bookingRequests, staffMembers, vehicleCategories } from "../db/schema/index.ts";
import type { Principal } from "../plugins/request-context.ts";
import { getBookingRequest } from "../repositories/booking-requests.ts";
import { loadDurationEntries } from "../repositories/catalog.ts";
import { DomainError } from "../repositories/errors.ts";
import { settings } from "./catalog.service.ts";
import { likePattern, paged, type Page } from "./admin-support.ts";

export interface BookingListFilter extends Page {
  status?: BookingStatus[] | undefined;
  q?: string | undefined;
  location?: LocationType | undefined;
  customerId?: string | undefined;
  dateField: "preferred" | "scheduled" | "created";
  from?: string | undefined;
  to?: string | undefined;
  sort: "created" | "preferred" | "scheduled" | "reference";
  order: "asc" | "desc";
}

const b = bookingRequests;

/** Summary columns of the list: what staff need to pick a request, no address or notes. */
const summary = {
  id: b.id,
  reference: b.reference,
  status: b.status,
  location: b.location,
  contactFirstName: b.contactFirstName,
  contactLastName: b.contactLastName,
  vehicleCategoryName: b.vehicleCategoryName,
  travelZoneName: b.travelZoneName,
  preferredDate: b.preferredDate,
  alternativeDate: b.alternativeDate,
  preferredPeriod: b.preferredPeriod,
  priceKind: b.priceKind,
  totalCents: b.totalCents,
  finalPriceCents: b.finalPriceCents,
  customerAgreed: sql<boolean>`${b.customerAgreedAt} IS NOT NULL`,
  scheduledStartAt: b.scheduledStartAt,
  scheduledEndAt: b.scheduledEndAt,
  linkedCustomer: sql<boolean>`${b.customerId} IS NOT NULL`,
  services: sql<string[]>`ARRAY(
    SELECT i.service_slug FROM app.booking_request_items i
    WHERE i.booking_request_id = ${b.id} ORDER BY i.sort_order)`,
  createdAt: b.createdAt,
  updatedAt: b.updatedAt,
  version: b.version,
};

export async function listBookingRequests(
  db: Executor,
  principal: Principal,
  filter: BookingListFilter,
) {
  authorize(principal, "bookings:read");
  const { timezone } = await settings(db);
  const conditions: (SQL | undefined)[] = [
    filter.status ? inArray(b.status, filter.status) : undefined,
    filter.location ? eq(b.location, filter.location) : undefined,
    filter.customerId ? eq(b.customerId, filter.customerId) : undefined,
  ];
  if (filter.q) {
    const q = filter.q.trim();
    conditions.push(
      or(
        sql`${b.reference} ILIKE ${`${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`,
        sql`${b.contactEmail} ILIKE ${likePattern(q)}`,
        sql`(${b.contactFirstName} || ' ' || ${b.contactLastName}) ILIKE ${likePattern(q)}`,
      ),
    );
  }
  // Dates are calendar days in the business time zone.
  const day: SQL =
    filter.dateField === "preferred"
      ? sql`${b.preferredDate}`
      : filter.dateField === "scheduled"
        ? sql`(${b.scheduledStartAt} AT TIME ZONE ${timezone})::date`
        : sql`(${b.createdAt} AT TIME ZONE ${timezone})::date`;
  if (filter.from) conditions.push(sql`${day} >= ${filter.from}::date`);
  if (filter.to) conditions.push(sql`${day} <= ${filter.to}::date`);
  const where = and(...conditions);

  const column = {
    created: b.createdAt,
    preferred: b.preferredDate,
    scheduled: b.scheduledStartAt,
    reference: b.reference,
  }[filter.sort];
  const direction = filter.order === "asc" ? asc : desc;
  const ordering =
    filter.sort === "scheduled"
      ? sql`${b.scheduledStartAt} ${sql.raw(filter.order === "asc" ? "ASC" : "DESC")} NULLS LAST`
      : direction(column);

  const rows = await db
    .select(summary)
    .from(b)
    .where(where)
    .orderBy(ordering, direction(b.id))
    .limit(filter.pageSize)
    .offset((filter.page - 1) * filter.pageSize);
  const [count] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(b)
    .where(where);
  return paged(rows, filter, count?.total ?? 0);
}

/**
 * One request for staff: the snapshot, the items, the status history (with the staff member's
 * display name) and the durations that the current configuration resolves for it. `durations`
 * marks every treatment without a configured duration as `not_configured`: such a request cannot
 * be confirmed until the owner sets it.
 */
export async function getBookingRequestForStaff(db: Executor, principal: Principal, id: string) {
  authorize(principal, "bookings:read");
  const found = await getBookingRequest(db, id);
  if (!found) throw new DomainError("NOT_FOUND", "Booking request not found");
  const { request, items, events } = found;
  const [vehicle] = await db
    .select({ slug: vehicleCategories.slug })
    .from(vehicleCategories)
    .where(eq(vehicleCategories.id, request.vehicleCategoryId));
  const entries = await loadDurationEntries(db);
  const slugs = items.map((i) => i.serviceSlug);
  const total = vehicle
    ? totalDuration(entries, slugs, vehicle.slug, request.location)
    : { minutes: null, missing: slugs };
  const staffIds = [...new Set(events.map((e) => e.staffMemberId).filter((v) => v !== null))];
  const names = new Map(
    staffIds.length > 0
      ? (
          await db
            .select({ id: staffMembers.id, displayName: staffMembers.displayName })
            .from(staffMembers)
            .where(inArray(staffMembers.id, staffIds))
        ).map((s) => [s.id, s.displayName])
      : [],
  );
  // Internal fields that staff do not need: the idempotency key and the duplicate fingerprint.
  const { idempotencyKey: _key, requestFingerprint: _fingerprint, ...visible } = request;
  return {
    ...visible,
    items: items.map((item) => {
      const resolved = vehicle
        ? resolveDuration(entries, item.serviceSlug, vehicle.slug, request.location)
        : null;
      return {
        serviceSlug: item.serviceSlug,
        serviceName: item.serviceName,
        role: item.role,
        priceKind: item.priceKind,
        amountCents: item.amountCents,
        /** Snapshot: filled in at confirmation, never changed afterwards by configuration. */
        snapshotDurationMinutes: item.durationMinutes,
        currentDuration: resolved
          ? { status: "configured", minutes: resolved.minutes, source: resolved.source }
          : { status: "not_configured", minutes: null, source: null },
      };
    }),
    currentTotalDurationMinutes: total.minutes,
    durationsMissing: total.missing,
    history: events.map((e) => ({
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      actor: e.actor,
      staffMember: e.staffMemberId
        ? { id: e.staffMemberId, displayName: names.get(e.staffMemberId) ?? null }
        : null,
      note: e.note,
      createdAt: e.createdAt,
    })),
  };
}
