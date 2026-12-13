/**
 * Booking requests in real PostgreSQL transactions. A request is a preference with a snapshot of
 * services, prices, zone and resolved durations; it becomes an appointment only through
 * scheduleAndConfirm, which needs every duration, a concrete final price and customer agreement.
 * All business rules come from packages/domain; the database enforces the invariants again.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, gt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  canTransition,
  confirmationProblems,
  isoWeekday,
  locationTypes,
  preferredDateProblem,
  quote,
  resolveDuration,
  resolveZone,
  scheduledEnd,
  selectionViolations,
  totalDuration,
  type ActorType,
  type BookingStatus,
} from "../../../packages/domain/src/index.ts";
import { bookingCustomerSchema } from "../../../src/lib/demo-validation.ts";
import type { Database, Executor } from "../db/client.ts";
import {
  auditLog,
  blockedPeriods,
  bookingRequestItems,
  bookingRequests,
  bookingStatusEvents,
  businessSettings,
  detailingWorkHours,
  services,
  travelZones,
  vehicleCategories,
} from "../db/schema/index.ts";
import { loadCatalog, loadDurationEntries } from "./catalog.ts";
import { DomainError, EXCLUSION_VIOLATION, sqlState } from "./errors.ts";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

export const createBookingRequestInput = z.object({
  /** Verified customer from the session token; null for a guest. Never taken from the request body. */
  customerId: z.uuid().nullable().default(null),
  contact: z.object({
    firstName: z.string(),
    lastName: z.string(),
    email: z.string(),
    phone: z.string(),
    notes: z.string().default(""),
  }),
  location: z.enum(locationTypes),
  postcode: z.string().trim().optional(),
  street: z.string().trim().max(120).optional(),
  city: z.string().trim().max(80).optional(),
  coveredGarage: z.boolean().nullable().default(null),
  vehicle: z.string().min(1),
  vehicleMakeModel: z.string().trim().max(100).optional(),
  preferredDate: isoDate,
  alternativeDate: isoDate.optional(),
  preferredPeriod: z.enum(["morning", "afternoon", "no_preference"]),
  services: z.array(z.string().min(1)).min(1).max(20),
  idempotencyKey: z.uuid().optional(),
  source: z.string().trim().min(1).max(30).default("web"),
});
export type CreateBookingRequestInput = z.input<typeof createBookingRequestInput>;

export interface CreatedBookingRequest {
  id: string;
  reference: string;
  status: BookingStatus;
  /** true when an earlier request with the same idempotency key and payload was returned. */
  replayed: boolean;
}

/** Calendar date (YYYY-MM-DD) of a moment in the business time zone. */
export function localDate(moment: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(moment);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface CreateBookingRequestOptions {
  /**
   * Total the customer saw (null when the indication had no total). When given and the server's
   * own calculation differs, nothing is stored and PRICE_CHANGED carries the new quote.
   */
  expectedTotalCents?: number | null;
  /** Reject the same request (same fingerprint) submitted again within this many minutes. */
  duplicateWindowMinutes?: number;
}

export async function createBookingRequest(
  db: Database,
  rawInput: CreateBookingRequestInput,
  now: Date = new Date(),
  options: CreateBookingRequestOptions = {},
): Promise<CreatedBookingRequest> {
  const parsed = createBookingRequestInput.safeParse(rawInput);
  if (!parsed.success)
    throw new DomainError("VALIDATION_FAILED", "Invalid booking request", parsed.error.issues);
  const input = parsed.data;
  const contact = bookingCustomerSchema.safeParse(input.contact);
  if (!contact.success)
    throw new DomainError("VALIDATION_FAILED", "Invalid contact details", contact.error.issues);

  const services = [...new Set(input.services)].sort();
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        input.customerId,
        contact.data.email.trim().toLowerCase(),
        input.location,
        input.postcode ?? null,
        input.vehicle,
        services,
        input.preferredDate,
        input.alternativeDate ?? null,
        input.preferredPeriod,
      ]),
    )
    .digest("hex");
  // The rest of the stored snapshot. Not part of the duplicate fingerprint (a resubmission with
  // another note is still a duplicate), but an idempotency key must replay exactly one payload.
  const onSiteInput = input.location === "on_site";
  const snapshot: IdempotentSnapshot = {
    contactFirstName: contact.data.firstName,
    contactLastName: contact.data.lastName,
    contactPhone: contact.data.phone,
    street: onSiteInput ? (input.street ?? null) : null,
    city: onSiteInput ? (input.city ?? null) : null,
    coveredGarage: input.coveredGarage,
    vehicleMakeModel: input.vehicleMakeModel || null,
    notes: contact.data.notes || null,
  };

  try {
    return await db.transaction(async (tx) => {
      const windowMinutes = options.duplicateWindowMinutes ?? 0;
      const detectDuplicates = windowMinutes > 0;
      if (detectDuplicates) {
        // Serialises identical submissions so that two parallel duplicates cannot both pass. Taken
        // before the idempotency lookup, so a parallel retry with the same key sees the committed
        // first attempt as a replay instead of as a duplicate.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${fingerprint}))`);
      }

      if (input.idempotencyKey) {
        const replay = await findByIdempotencyKey(tx, input.idempotencyKey, fingerprint, snapshot);
        if (replay) return replay;
      }

      if (detectDuplicates) {
        const since = new Date(now.getTime() - windowMinutes * 60_000);
        const [duplicate] = await tx
          .select({ reference: bookingRequests.reference })
          .from(bookingRequests)
          .where(
            and(
              eq(bookingRequests.requestFingerprint, fingerprint),
              gt(bookingRequests.createdAt, since),
              ne(bookingRequests.status, "cancelled"),
            ),
          )
          .limit(1);
        if (duplicate) {
          throw new DomainError("DUPLICATE_REQUEST", "The same request was submitted moments ago", {
            reference: duplicate.reference,
          });
        }
      }

      const catalog = await loadCatalog(tx);
      const [settings] = await tx.select().from(businessSettings).where(eq(businessSettings.id, 1));
      if (!settings) throw new Error("business_settings is empty: run the catalogue seed first");

      const vehicle = catalog.vehicles.find((v) => v.slug === input.vehicle);
      if (!vehicle)
        throw new DomainError("UNKNOWN_VEHICLE", `Unknown vehicle category ${input.vehicle}`);

      const onSite = input.location === "on_site";
      const zone = onSite ? resolveZone(catalog, input.postcode ?? "") : null;
      if (onSite && !zone) {
        throw new DomainError("OUTSIDE_SERVICE_AREA", "No travel zone for this postcode", {
          postcode: input.postcode,
        });
      }

      const selection = {
        services,
        vehicle: vehicle.slug,
        location: input.location,
        zone: zone?.slug ?? null,
        coveredGarage: input.coveredGarage,
      };
      const violations = selectionViolations(catalog, selection);
      if (violations.length > 0)
        throw new DomainError("SELECTION_INVALID", "Selection breaks a rule", violations);
      const priced = quote(catalog, selection);
      if (priced.priceKind === null)
        throw new DomainError("SELECTION_INVALID", "Selection has no price indication");
      if (
        options.expectedTotalCents !== undefined &&
        options.expectedTotalCents !== priced.totalCents
      ) {
        throw new DomainError(
          "PRICE_CHANGED",
          "The price differs from the price the customer saw",
          {
            expectedTotalCents: options.expectedTotalCents,
            quote: priced,
          },
        );
      }

      await assertPreferredDates(tx, input.preferredDate, input.alternativeDate, settings, now);

      const entries = await loadDurationEntries(tx);
      const duration = totalDuration(entries, services, vehicle.slug, input.location);

      const reference = await nextReference(tx, now, settings.timezone);
      const [request] = await tx
        .insert(bookingRequests)
        .values({
          reference,
          customerId: input.customerId,
          ...snapshot,
          contactEmail: contact.data.email.trim().toLowerCase(),
          location: input.location,
          postcode: onSite ? (input.postcode ?? null) : null,
          travelZoneId: zone ? await zoneId(tx, zone.slug) : null,
          travelZoneName: zone?.name ?? null,
          vehicleCategoryId: await vehicleId(tx, vehicle.slug),
          vehicleCategoryName: vehicle.name,
          preferredDate: input.preferredDate,
          alternativeDate: input.alternativeDate ?? null,
          preferredPeriod: input.preferredPeriod,
          servicesSubtotalCents: priced.servicesSubtotalCents,
          travelFeeCents: priced.travelFeeCents ?? 0,
          onSiteMinimumCents: onSite ? catalog.onSiteMinimumCents : null,
          priceKind: priced.priceKind,
          totalCents: priced.totalCents,
          totalDurationMinutes: duration.minutes,
          idempotencyKey: input.idempotencyKey ?? null,
          requestFingerprint: fingerprint,
          source: input.source,
        })
        .returning({
          id: bookingRequests.id,
          reference: bookingRequests.reference,
          status: bookingRequests.status,
        });
      if (!request) throw new Error("Insert returned no row");

      const serviceIds = await serviceIdsBySlug(tx);
      await tx.insert(bookingRequestItems).values(
        priced.lines.map((line, index) => ({
          bookingRequestId: request.id,
          serviceId: lookup(serviceIds, line.service.slug),
          serviceSlug: line.service.slug,
          serviceName: line.service.name,
          role: line.service.role,
          priceKind: line.priceKind,
          amountCents: line.amountCents,
          durationMinutes:
            resolveDuration(entries, line.service.slug, vehicle.slug, input.location)?.minutes ??
            null,
          sortOrder: index + 1,
        })),
      );
      await tx.insert(bookingStatusEvents).values({
        bookingRequestId: request.id,
        fromStatus: null,
        toStatus: "requested",
        actor: input.customerId ? "customer" : "guest",
        customerId: input.customerId,
      });
      return { ...request, replayed: false };
    });
  } catch (error) {
    // Two concurrent submissions with the same key: the loser returns the winner's request.
    if (input.idempotencyKey && sqlState(error) === "23505") {
      const replay = await findByIdempotencyKey(db, input.idempotencyKey, fingerprint, snapshot);
      if (replay) return replay;
    }
    throw error;
  }
}

/** Stored request fields outside the fingerprint that an idempotent replay must also match. */
interface IdempotentSnapshot {
  contactFirstName: string;
  contactLastName: string;
  contactPhone: string;
  street: string | null;
  city: string | null;
  coveredGarage: boolean | null;
  vehicleMakeModel: string | null;
  notes: string | null;
}
const snapshotKeys = [
  "contactFirstName",
  "contactLastName",
  "contactPhone",
  "street",
  "city",
  "coveredGarage",
  "vehicleMakeModel",
  "notes",
] as const satisfies readonly (keyof IdempotentSnapshot)[];

async function findByIdempotencyKey(
  db: Executor,
  key: string,
  fingerprint: string,
  snapshot: IdempotentSnapshot,
): Promise<CreatedBookingRequest | null> {
  const [existing] = await db
    .select({
      id: bookingRequests.id,
      reference: bookingRequests.reference,
      status: bookingRequests.status,
      fingerprint: bookingRequests.requestFingerprint,
      contactFirstName: bookingRequests.contactFirstName,
      contactLastName: bookingRequests.contactLastName,
      contactPhone: bookingRequests.contactPhone,
      street: bookingRequests.street,
      city: bookingRequests.city,
      coveredGarage: bookingRequests.coveredGarage,
      vehicleMakeModel: bookingRequests.vehicleMakeModel,
      notes: bookingRequests.notes,
    })
    .from(bookingRequests)
    .where(eq(bookingRequests.idempotencyKey, key));
  if (!existing) return null;
  if (
    existing.fingerprint !== fingerprint ||
    snapshotKeys.some((name) => existing[name] !== snapshot[name])
  ) {
    throw new DomainError(
      "IDEMPOTENCY_KEY_REUSED",
      "Idempotency key was used for a different request",
    );
  }
  return {
    id: existing.id,
    reference: existing.reference,
    status: existing.status,
    replayed: true,
  };
}

async function assertPreferredDates(
  tx: Executor,
  preferred: string,
  alternative: string | undefined,
  settings: { timezone: string; maxPreferenceDaysAhead: number },
  now: Date,
) {
  const today = localDate(now, settings.timezone);
  const latest = addDays(today, settings.maxPreferenceDaysAhead);
  const hours = await tx.select().from(detailingWorkHours);
  const workHours = hours.map((h) => ({
    weekday: h.weekday,
    closed: h.closed,
    startsAt: h.opensAt,
    endsAt: h.closesAt,
  }));
  const blocked = (await tx.select().from(blockedPeriods)).map((b) => ({
    startsOn: b.startsOn,
    endsOn: b.endsOn,
    fullDay: b.startTime === null,
  }));
  for (const [field, date] of [
    ["preferredDate", preferred],
    ["alternativeDate", alternative],
  ] as const) {
    if (date === undefined) continue;
    if (Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || addDays(date, 0) !== date) {
      throw new DomainError("DATE_INVALID", `${field} is not a calendar date`, { field });
    }
    if (date < today || date > latest)
      throw new DomainError("DATE_OUT_OF_RANGE", `${field} is out of range`, { field });
    const problem = preferredDateProblem(date, workHours, blocked);
    if (problem === "closed_day")
      throw new DomainError("DATE_CLOSED", `${field} falls on a closed day`, { field });
    if (problem === "blocked_day")
      throw new DomainError("DATE_BLOCKED", `${field} is blocked`, { field });
  }
}

async function nextReference(tx: Executor, now: Date, timeZone: string) {
  const result = await tx.execute<{ value: string }>(
    sql`SELECT nextval('app.booking_reference_seq')::text AS value`,
  );
  const value = result.rows[0]?.value;
  if (!value) throw new Error("booking_reference_seq returned nothing");
  return `AW-${localDate(now, timeZone).slice(0, 4)}-${value.padStart(5, "0")}`;
}

async function zoneId(tx: Executor, slug: string) {
  const [row] = await tx
    .select({ id: travelZones.id })
    .from(travelZones)
    .where(eq(travelZones.slug, slug));
  if (!row) throw new Error(`Unknown zone ${slug}`);
  return row.id;
}

async function vehicleId(tx: Executor, slug: string) {
  const [row] = await tx
    .select({ id: vehicleCategories.id })
    .from(vehicleCategories)
    .where(eq(vehicleCategories.slug, slug));
  if (!row) throw new Error(`Unknown vehicle ${slug}`);
  return row.id;
}

async function serviceIdsBySlug(tx: Executor) {
  return new Map(
    (await tx.select({ id: services.id, slug: services.slug }).from(services)).map((s) => [
      s.slug,
      s.id,
    ]),
  );
}

function lookup(map: Map<string, string>, key: string) {
  const value = map.get(key);
  if (value === undefined) throw new Error(`Unknown service ${key}`);
  return value;
}

// ---------------------------------------------------------------------------
// Status changes
// ---------------------------------------------------------------------------

export type Actor =
  { type: "staff"; staffMemberId: string } | { type: "customer"; customerId: string };

async function lockRequest(tx: Executor, id: string, expectedVersion: number, actor: Actor) {
  const [row] = await tx
    .select()
    .from(bookingRequests)
    .where(eq(bookingRequests.id, id))
    .for("update");
  // A customer never learns whether someone else's request exists.
  if (!row || (actor.type === "customer" && row.customerId !== actor.customerId)) {
    throw new DomainError("NOT_FOUND", "Booking request not found");
  }
  if (row.version !== expectedVersion) {
    throw new DomainError("VERSION_CONFLICT", "Booking request was changed by someone else", {
      currentVersion: row.version,
    });
  }
  return row;
}

const actorColumns = (actor: Actor) =>
  actor.type === "staff"
    ? { actor: "staff" as ActorType, staffMemberId: actor.staffMemberId, customerId: null }
    : { actor: "customer" as ActorType, customerId: actor.customerId, staffMemberId: null };

/**
 * Moves a request to another status (not to `confirmed`: use scheduleAndConfirm). Lock, check the
 * version and the transition rule, update and record the event in one transaction.
 */
export async function transitionBookingRequest(
  db: Database,
  input: {
    id: string;
    expectedVersion: number;
    to: BookingStatus;
    actor: Actor;
    note?: string;
    now?: Date;
  },
) {
  if (input.to === "confirmed")
    throw new DomainError("USE_SCHEDULE", "Confirm through scheduleAndConfirm");
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, input.id, input.expectedVersion, input.actor);
    if (!canTransition(row.status, input.to, input.actor.type)) {
      throw new DomainError("INVALID_TRANSITION", `Cannot go from ${row.status} to ${input.to}`, {
        from: row.status,
        to: input.to,
      });
    }
    if (input.to === "cancelled" && input.actor.type === "staff" && !input.note?.trim()) {
      throw new DomainError("REASON_REQUIRED", "Staff must give a cancellation reason");
    }
    if (input.to === "completed" && (!row.scheduledStartAt || now < row.scheduledStartAt)) {
      throw new DomainError("NOT_STARTED", "An appointment can only be completed after it started");
    }
    const rescheduling = row.status === "confirmed" && input.to === "accepted";
    const [updated] = await tx
      .update(bookingRequests)
      .set({
        status: input.to,
        version: row.version + 1,
        ...(input.to === "cancelled"
          ? {
              cancelledAt: now,
              cancelledByActor: input.actor.type,
              cancellationReason: input.note?.trim() || null,
            }
          : {}),
        ...(rescheduling ? { scheduledStartAt: null, scheduledEndAt: null } : {}),
      })
      .where(and(eq(bookingRequests.id, row.id), eq(bookingRequests.version, row.version)))
      .returning({
        id: bookingRequests.id,
        status: bookingRequests.status,
        version: bookingRequests.version,
      });
    await tx.insert(bookingStatusEvents).values({
      bookingRequestId: row.id,
      fromStatus: row.status,
      toStatus: input.to,
      note: input.note?.trim() || null,
      ...actorColumns(input.actor),
    });
    return updated;
  });
}

/**
 * Staff record the concrete final price and, separately, when the customer agreed to it. Changing
 * the price without a new agreement clears the agreement.
 */
export async function recordFinalPrice(
  db: Database,
  input: {
    id: string;
    expectedVersion: number;
    finalPriceCents: number;
    customerAgreedAt: Date | null;
    staffMemberId: string;
    requestId?: string;
  },
) {
  if (!Number.isSafeInteger(input.finalPriceCents) || input.finalPriceCents < 0) {
    throw new DomainError("VALIDATION_FAILED", "Final price must be whole, non-negative cents");
  }
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, input.id, input.expectedVersion, {
      type: "staff",
      staffMemberId: input.staffMemberId,
    });
    if (!["requested", "under_review", "accepted"].includes(row.status)) {
      throw new DomainError("INVALID_STATE", `Final price cannot change in status ${row.status}`);
    }
    const [updated] = await tx
      .update(bookingRequests)
      .set({
        finalPriceCents: input.finalPriceCents,
        customerAgreedAt: input.customerAgreedAt,
        version: row.version + 1,
      })
      .where(eq(bookingRequests.id, row.id))
      .returning({ id: bookingRequests.id, version: bookingRequests.version });
    await tx.insert(auditLog).values({
      staffMemberId: input.staffMemberId,
      entity: "booking_request",
      entityId: row.id,
      action: "update",
      before: { finalPriceCents: row.finalPriceCents, customerAgreedAt: row.customerAgreedAt },
      after: { finalPriceCents: input.finalPriceCents, customerAgreedAt: input.customerAgreedAt },
      requestId: input.requestId ?? null,
    });
    return updated;
  });
}

/**
 * accepted → confirmed with a concrete time slot. Durations are resolved again from the current
 * configuration; the slot may not fall on a closed day, in a blocked period or overlap another
 * confirmed appointment (exclusion constraint, also under concurrency).
 */
export async function scheduleAndConfirm(
  db: Database,
  input: {
    id: string;
    expectedVersion: number;
    startAt: Date;
    staffMemberId: string;
    note?: string;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  try {
    return await db.transaction(async (tx) => {
      // Serialises scheduling so that blocked-period checks and the insert see the same calendar.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('app.booking_schedule'))`);
      const actor: Actor = { type: "staff", staffMemberId: input.staffMemberId };
      const row = await lockRequest(tx, input.id, input.expectedVersion, actor);
      if (!canTransition(row.status, "confirmed", "staff")) {
        throw new DomainError(
          "INVALID_TRANSITION",
          `Cannot confirm a request in status ${row.status}`,
        );
      }
      const [vehicle] = await tx
        .select({ slug: vehicleCategories.slug })
        .from(vehicleCategories)
        .where(eq(vehicleCategories.id, row.vehicleCategoryId));
      if (!vehicle) throw new Error("Vehicle category of request not found");
      const items = await tx
        .select()
        .from(bookingRequestItems)
        .where(eq(bookingRequestItems.bookingRequestId, row.id))
        .orderBy(asc(bookingRequestItems.sortOrder));
      const entries = await loadDurationEntries(tx);
      const total = totalDuration(
        entries,
        items.map((i) => i.serviceSlug),
        vehicle.slug,
        row.location,
      );
      const problems = confirmationProblems({
        missingDurations: total.missing,
        finalPriceCents: row.finalPriceCents,
        customerAgreedAt: row.customerAgreedAt,
        startAt: input.startAt,
        now,
      });
      if (problems.length > 0) {
        const code = problems.some((p) => p.code === "duration_not_configured")
          ? "DURATION_NOT_CONFIGURED"
          : "CONFIRMATION_BLOCKED";
        throw new DomainError(code, "Request cannot be confirmed yet", problems);
      }
      const minutes = total.minutes ?? 0;
      const endAt = scheduledEnd(input.startAt, minutes);

      const [settings] = await tx.select().from(businessSettings).where(eq(businessSettings.id, 1));
      const timeZone = settings?.timezone ?? "Europe/Brussels";
      const startDay = localDate(input.startAt, timeZone);
      const [workDay] = await tx
        .select()
        .from(detailingWorkHours)
        .where(eq(detailingWorkHours.weekday, isoWeekday(startDay)));
      if (workDay?.closed)
        throw new DomainError("SCHEDULE_CLOSED_DAY", "Detailing is closed on that day");

      const blocked = await tx.execute(sql`
        SELECT 1 FROM app.blocked_periods b
        WHERE tstzrange(
                (b.starts_on + coalesce(b.start_time, time '00:00')) AT TIME ZONE ${timeZone},
                CASE WHEN b.end_time IS NULL
                     THEN (b.ends_on + 1)::timestamp AT TIME ZONE ${timeZone}
                     ELSE (b.ends_on + b.end_time) AT TIME ZONE ${timeZone} END,
                '[)')
              && tstzrange(${input.startAt.toISOString()}::timestamptz, ${endAt.toISOString()}::timestamptz, '[)')
        LIMIT 1`);
      if (blocked.rows.length > 0)
        throw new DomainError("SCHEDULE_BLOCKED", "The slot overlaps a blocked period");

      for (const item of items) {
        const resolved = resolveDuration(entries, item.serviceSlug, vehicle.slug, row.location);
        await tx
          .update(bookingRequestItems)
          .set({ durationMinutes: resolved?.minutes ?? null })
          .where(eq(bookingRequestItems.id, item.id));
      }
      const [updated] = await tx
        .update(bookingRequests)
        .set({
          status: "confirmed",
          scheduledStartAt: input.startAt,
          scheduledEndAt: endAt,
          totalDurationMinutes: minutes,
          version: row.version + 1,
        })
        .where(eq(bookingRequests.id, row.id))
        .returning({
          id: bookingRequests.id,
          status: bookingRequests.status,
          version: bookingRequests.version,
          scheduledEndAt: bookingRequests.scheduledEndAt,
        });
      await tx.insert(bookingStatusEvents).values({
        bookingRequestId: row.id,
        fromStatus: row.status,
        toStatus: "confirmed",
        note: input.note?.trim() || null,
        ...actorColumns(actor),
      });
      return updated;
    });
  } catch (error) {
    if (sqlState(error) === EXCLUSION_VIOLATION) {
      throw new DomainError("SCHEDULE_CONFLICT", "The slot overlaps another confirmed appointment");
    }
    throw error;
  }
}

/** A request with its items and full status history (oldest first). */
export async function getBookingRequest(db: Executor, id: string) {
  const [request] = await db.select().from(bookingRequests).where(eq(bookingRequests.id, id));
  if (!request) return null;
  const items = await db
    .select()
    .from(bookingRequestItems)
    .where(eq(bookingRequestItems.bookingRequestId, id))
    .orderBy(asc(bookingRequestItems.sortOrder));
  const events = await db
    .select()
    .from(bookingStatusEvents)
    .where(eq(bookingStatusEvents.bookingRequestId, id))
    .orderBy(asc(bookingStatusEvents.createdAt), asc(bookingStatusEvents.id));
  return { request, items, events };
}
