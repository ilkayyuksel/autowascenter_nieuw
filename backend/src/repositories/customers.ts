/**
 * Customer records and their link to a Clerk user (F3.1). Every write is one transaction with an
 * audit row; the audit row lists what changed, never the personal data itself (privacy, §10 of the
 * F3.1 brief: anonymising a customer must not require rewriting the append-only audit log).
 */
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database, Executor } from "../db/client.ts";
import {
  auditLog,
  bookingRequestItems,
  bookingRequests,
  bookingStatusEvents,
  customers,
} from "../db/schema/index.ts";
import { DomainError } from "./errors.ts";

export type Customer = typeof customers.$inferSelect;

/**
 * How GET /me obtained the customer record:
 * - `existing`: already linked to this Clerk user.
 * - `linked`: exactly one unlinked record had the verified e-mail address; it is now linked.
 * - `created`: no unlinked record had the address; a new record was created.
 * - `created_unlinked`: several unlinked records had the address; nothing was linked
 *   automatically, a new record was created and staff resolve the duplicates.
 */
export type LinkOutcome = "existing" | "linked" | "created" | "created_unlinked";

export interface LinkResult {
  customer: Customer;
  outcome: LinkOutcome;
  /** Guest booking requests (no customer yet, same verified address) now on this customer. */
  claimedRequests: number;
}

export async function findCustomerByClerkUserId(db: Executor, clerkUserId: string) {
  const [row] = await db.select().from(customers).where(eq(customers.clerkUserId, clerkUserId));
  return row ?? null;
}

export async function findCustomerById(db: Executor, id: string) {
  const [row] = await db.select().from(customers).where(eq(customers.id, id));
  return row ?? null;
}

export async function auditCustomer(
  tx: Executor,
  input: {
    customerId: string;
    action: "create" | "update";
    change: string;
    after: Record<string, unknown>;
    actor: "customer" | "system";
    requestId?: string | undefined;
  },
) {
  await tx.insert(auditLog).values({
    staffMemberId: null,
    entity: "customer",
    entityId: input.customerId,
    action: input.action,
    before: null,
    after: {
      change: input.change,
      actor: input.actor,
      customerId: input.customerId,
      ...input.after,
    },
    requestId: input.requestId ?? null,
  });
}

/** Clerk names that do not fit the customer columns are left empty rather than cut off. */
const nameOrNull = (value: string | null, max: number) =>
  value !== null && value.length >= 1 && value.length <= max ? value : null;

/**
 * Links or creates the customer record of a verified Clerk user. The caller has already checked
 * with Clerk (server-side) that `email` is the user's verified primary address.
 *
 * Concurrency: an advisory lock per Clerk user serialises the first sign-in of one user (two tabs,
 * a double click); a second lock per e-mail address serialises two users that verified the same
 * address; candidate rows are locked FOR UPDATE. The unique index on `clerk_user_id` stays the
 * last line of defence.
 */
export async function linkOrCreateCustomer(
  db: Database,
  input: {
    clerkUserId: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    requestId?: string;
    now?: Date;
  },
): Promise<LinkResult> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('app.customer_clerk_user'), hashtext(${input.clerkUserId}))`,
    );
    const existing = await findCustomerByClerkUserId(tx, input.clerkUserId);
    if (existing) return { customer: existing, outcome: "existing", claimedRequests: 0 };

    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('app.customer_email'), hashtext(${input.email}))`,
    );
    const candidates = await tx
      .select()
      .from(customers)
      .where(
        and(
          isNull(customers.clerkUserId),
          isNull(customers.anonymizedAt),
          eq(customers.email, input.email),
        ),
      )
      .for("update");

    let customer: Customer;
    let outcome: LinkOutcome;
    if (candidates.length === 1) {
      const candidate = candidates[0]!;
      // Link; business data already on the record wins over the Clerk profile.
      const [linked] = await tx
        .update(customers)
        .set({
          clerkUserId: input.clerkUserId,
          emailVerifiedAt: now,
          firstName: candidate.firstName ?? nameOrNull(input.firstName, 60),
          lastName: candidate.lastName ?? nameOrNull(input.lastName, 80),
          version: sql`${customers.version} + 1`,
        })
        .where(eq(customers.id, candidate.id))
        .returning();
      customer = linked!;
      outcome = "linked";
    } else {
      const [created] = await tx
        .insert(customers)
        .values({
          clerkUserId: input.clerkUserId,
          email: input.email,
          emailVerifiedAt: now,
          firstName: nameOrNull(input.firstName, 60),
          lastName: nameOrNull(input.lastName, 80),
          phone: null,
        })
        .returning();
      customer = created!;
      outcome = candidates.length === 0 ? "created" : "created_unlinked";
    }

    // Guest requests with the same (now verified) address belong to this customer, unless the
    // address is ambiguous: then staff decide, nothing moves automatically.
    let claimedIds: string[] = [];
    if (outcome !== "created_unlinked") {
      const claimed = await tx
        .update(bookingRequests)
        .set({ customerId: customer.id, version: sql`${bookingRequests.version} + 1` })
        .where(
          and(
            isNull(bookingRequests.customerId),
            sql`lower(${bookingRequests.contactEmail}) = ${input.email}`,
          ),
        )
        .returning({ id: bookingRequests.id });
      claimedIds = claimed.map((row) => row.id);
    }

    await auditCustomer(tx, {
      customerId: customer.id,
      action: outcome === "linked" ? "update" : "create",
      change: "account_link",
      actor: "customer",
      after: {
        outcome,
        unlinkedCandidates: candidates.length,
        claimedBookingRequestIds: claimedIds,
      },
      requestId: input.requestId,
    });
    return { customer, outcome, claimedRequests: claimedIds.length };
  });
}

const ownRequestColumns = {
  id: bookingRequests.id,
  reference: bookingRequests.reference,
  status: bookingRequests.status,
  location: bookingRequests.location,
  vehicleCategoryName: bookingRequests.vehicleCategoryName,
  // F4.9: what the customer entered and what was agreed, for "Mijn afspraken".
  vehicleMakeModel: bookingRequests.vehicleMakeModel,
  postcode: bookingRequests.postcode,
  street: bookingRequests.street,
  city: bookingRequests.city,
  travelZoneName: bookingRequests.travelZoneName,
  preferredDate: bookingRequests.preferredDate,
  alternativeDate: bookingRequests.alternativeDate,
  preferredPeriod: bookingRequests.preferredPeriod,
  priceKind: bookingRequests.priceKind,
  totalCents: bookingRequests.totalCents,
  travelFeeCents: bookingRequests.travelFeeCents,
  servicesSubtotalCents: bookingRequests.servicesSubtotalCents,
  finalPriceCents: bookingRequests.finalPriceCents,
  customerAgreedAt: bookingRequests.customerAgreedAt,
  customerAgreedPriceCents: bookingRequests.customerAgreedPriceCents,
  cancelledAt: bookingRequests.cancelledAt,
  // F4.10: the profile snapshot stored with the request (unchanged by later profile edits).
  customerAccountType: bookingRequests.customerAccountType,
  companyName: bookingRequests.companyName,
  vatNumber: bookingRequests.vatNumber,
  scheduledStartAt: bookingRequests.scheduledStartAt,
  scheduledEndAt: bookingRequests.scheduledEndAt,
  // Account popup: the treatment duration snapshot taken at submission (NULL = not configured).
  totalDurationMinutes: bookingRequests.totalDurationMinutes,
  version: bookingRequests.version,
  createdAt: bookingRequests.createdAt,
};

type OwnRow = { id: string } & Record<string, unknown>;

/** The treatment names per request (F4.9), from the snapshot taken at submission. */
async function withServiceNames<T extends OwnRow>(db: Executor, rows: T[]) {
  if (rows.length === 0) return [];
  const items = await db
    .select({
      bookingRequestId: bookingRequestItems.bookingRequestId,
      name: bookingRequestItems.serviceName,
      role: bookingRequestItems.role,
    })
    .from(bookingRequestItems)
    .where(
      inArray(
        bookingRequestItems.bookingRequestId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(bookingRequestItems.sortOrder);
  return rows.map((row) => {
    const own = items.filter((i) => i.bookingRequestId === row.id);
    return {
      ...row,
      services: own.filter((i) => i.role !== "extra").map((i) => i.name),
      extras: own.filter((i) => i.role === "extra").map((i) => i.name),
    };
  });
}

/** A customer's own booking requests, newest first; the filter is on the verified customer id. */
export async function listCustomerBookingRequests(db: Executor, customerId: string) {
  const rows = await db
    .select(ownRequestColumns)
    .from(bookingRequests)
    .where(eq(bookingRequests.customerId, customerId))
    .orderBy(desc(bookingRequests.createdAt))
    .limit(100);
  return withServiceNames(db, rows);
}

/**
 * Account popup: "upcoming" = every request that is not finished (requested, under review,
 * accepted, confirmed), "past" = completed or cancelled. Statuses are the lifecycle's own; nothing
 * is derived from the clock, so a confirmed appointment stays here until staff complete it.
 */
export const appointmentGroups = {
  upcoming: ["requested", "under_review", "accepted", "confirmed"],
  past: ["completed", "cancelled"],
} as const;
export type AppointmentGroup = keyof typeof appointmentGroups;

/**
 * One page of the customer's own appointments, filtered and sorted in PostgreSQL. The moment is the
 * scheduled start when there is one, else the start of the preferred day in Europe/Brussels:
 * upcoming ascending (soonest first), past descending (most recent first); ties by submission and
 * id, so pages never overlap or skip a row. The filter is the verified customer id only.
 */
export async function listCustomerAppointments(
  db: Executor,
  customerId: string,
  query: { group: AppointmentGroup; page: number; pageSize: number },
) {
  const where = and(
    eq(bookingRequests.customerId, customerId),
    inArray(bookingRequests.status, [...appointmentGroups[query.group]]),
  );
  const moment = sql`coalesce(${bookingRequests.scheduledStartAt}, (${bookingRequests.preferredDate}::timestamp at time zone 'Europe/Brussels'))`;
  const direction = query.group === "upcoming" ? asc : desc;
  const [rows, [counted]] = await Promise.all([
    db
      .select(ownRequestColumns)
      .from(bookingRequests)
      .where(where)
      .orderBy(
        direction(moment),
        direction(bookingRequests.createdAt),
        direction(bookingRequests.id),
      )
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(bookingRequests)
      .where(where),
  ]);
  return {
    rows: await withServiceNames(db, rows),
    page: { page: query.page, pageSize: query.pageSize, total: counted?.total ?? 0 },
  };
}

/** One own request with its services; null for an unknown reference or someone else's request. */
export async function getCustomerBookingRequest(
  db: Executor,
  customerId: string,
  reference: string,
) {
  const [request] = await db
    .select(ownRequestColumns)
    .from(bookingRequests)
    .where(
      and(eq(bookingRequests.reference, reference), eq(bookingRequests.customerId, customerId)),
    );
  if (!request) return null;
  const items = await db
    .select({
      service: bookingRequestItems.serviceSlug,
      name: bookingRequestItems.serviceName,
      priceKind: bookingRequestItems.priceKind,
      amountCents: bookingRequestItems.amountCents,
      role: bookingRequestItems.role,
    })
    .from(bookingRequestItems)
    .where(eq(bookingRequestItems.bookingRequestId, request.id))
    .orderBy(bookingRequestItems.sortOrder);
  // Status history without notes (staff notes are internal) and without staff names.
  const history = await db
    .select({
      fromStatus: bookingStatusEvents.fromStatus,
      toStatus: bookingStatusEvents.toStatus,
      actor: bookingStatusEvents.actor,
      createdAt: bookingStatusEvents.createdAt,
    })
    .from(bookingStatusEvents)
    .where(eq(bookingStatusEvents.bookingRequestId, request.id))
    .orderBy(asc(bookingStatusEvents.createdAt));
  return { ...request, items, history };
}
