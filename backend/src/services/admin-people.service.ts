/**
 * Customers, enquiries, staff and the audit log in the admin API (F3.2).
 *
 * Privacy: lists show what is needed to find someone, never more. A customer's Clerk id, an
 * enquiry's message and phone number appear only in the detail view of someone with the right.
 * Nothing here deletes a customer or an enquiry: erasure is a separate, deliberate procedure
 * (AUTHENTICATION_AND_SECURITY.md §16), because booking history and the audit log are immutable.
 */
import { and, asc, desc, eq, gte, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import { authorize } from "../auth/permissions.ts";
import type { Database, Executor } from "../db/client.ts";
import {
  auditLog,
  bookingRequests,
  customerVehicles,
  customers,
  enquiries,
  staffMembers,
  vehicleCategories,
} from "../db/schema/index.ts";
import type { Principal } from "../plugins/request-context.ts";
import { DomainError } from "../repositories/errors.ts";
import { settings } from "./catalog.service.ts";
import {
  actingStaff,
  bump,
  changes,
  likePattern,
  lockVersioned,
  paged,
  writeAudit,
  type Page,
} from "./admin-support.ts";

type Req = { requestId?: string | undefined };

// ---- Customers (read only) ---------------------------------------------------------------------

export async function listCustomers(
  db: Executor,
  principal: Principal,
  filter: Page & { q?: string | undefined },
) {
  authorize(principal, "customers:read");
  const where = filter.q
    ? or(
        sql`${customers.email} ILIKE ${likePattern(filter.q.trim().toLowerCase())}`,
        sql`(coalesce(${customers.firstName}, '') || ' ' || coalesce(${customers.lastName}, '')) ILIKE ${likePattern(filter.q.trim())}`,
        sql`${customers.phone} ILIKE ${likePattern(filter.q.trim())}`,
      )
    : undefined;
  const rows = await db
    .select({
      id: customers.id,
      firstName: customers.firstName,
      lastName: customers.lastName,
      email: customers.email,
      hasAccount: sql<boolean>`${customers.clerkUserId} IS NOT NULL`,
      anonymized: sql<boolean>`${customers.anonymizedAt} IS NOT NULL`,
      bookingRequestCount: sql<number>`(SELECT count(*)::int FROM app.booking_requests r WHERE r.customer_id = ${customers.id})`,
      createdAt: customers.createdAt,
    })
    .from(customers)
    .where(where)
    .orderBy(desc(customers.createdAt), asc(customers.id))
    .limit(filter.pageSize)
    .offset((filter.page - 1) * filter.pageSize);
  const [count] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(customers)
    .where(where);
  return paged(rows, filter, count?.total ?? 0);
}

/** One customer with vehicles and request summaries; the Clerk id is not exposed. */
export async function getCustomer(db: Executor, principal: Principal, id: string) {
  authorize(principal, "customers:read");
  const [customer] = await db.select().from(customers).where(eq(customers.id, id));
  if (!customer) throw new DomainError("NOT_FOUND", "Customer not found");
  const vehicles = await db
    .select({
      id: customerVehicles.id,
      vehicleCategory: vehicleCategories.slug,
      makeModel: customerVehicles.makeModel,
      label: customerVehicles.label,
      active: customerVehicles.active,
    })
    .from(customerVehicles)
    .innerJoin(vehicleCategories, eq(customerVehicles.vehicleCategoryId, vehicleCategories.id))
    .where(eq(customerVehicles.customerId, id));
  const requests = await db
    .select({
      id: bookingRequests.id,
      reference: bookingRequests.reference,
      status: bookingRequests.status,
      location: bookingRequests.location,
      preferredDate: bookingRequests.preferredDate,
      scheduledStartAt: bookingRequests.scheduledStartAt,
      createdAt: bookingRequests.createdAt,
    })
    .from(bookingRequests)
    .where(eq(bookingRequests.customerId, id))
    .orderBy(desc(bookingRequests.createdAt))
    .limit(100);
  const { clerkUserId, ...visible } = customer;
  return {
    ...visible,
    hasAccount: clerkUserId !== null,
    emailVerified: customer.emailVerifiedAt !== null,
    vehicles,
    bookingRequests: requests,
  };
}

// ---- Enquiries ---------------------------------------------------------------------------------

type EnquiryStatus = "new" | "in_progress" | "answered" | "archived";
type EnquiryType = "contact" | "business_quote" | "gift_card";

export async function listEnquiries(
  db: Executor,
  principal: Principal,
  filter: Page & {
    type?: EnquiryType | undefined;
    status?: EnquiryStatus[] | undefined;
    q?: string | undefined;
  },
) {
  authorize(principal, "enquiries:read");
  const conditions: (SQL | undefined)[] = [
    filter.type ? eq(enquiries.type, filter.type) : undefined,
    filter.status ? inArray(enquiries.status, filter.status) : undefined,
  ];
  if (filter.q) {
    const pattern = likePattern(filter.q.trim());
    conditions.push(
      or(
        sql`${enquiries.reference} ILIKE ${pattern}`,
        sql`${enquiries.name} ILIKE ${pattern}`,
        sql`${enquiries.email} ILIKE ${pattern}`,
        sql`${enquiries.subject} ILIKE ${pattern}`,
      ),
    );
  }
  const where = and(...conditions);
  const rows = await db
    .select({
      id: enquiries.id,
      reference: enquiries.reference,
      type: enquiries.type,
      status: enquiries.status,
      name: enquiries.name,
      subject: enquiries.subject,
      handledBy: enquiries.handledBy,
      answeredAt: enquiries.answeredAt,
      createdAt: enquiries.createdAt,
      version: enquiries.version,
    })
    .from(enquiries)
    .where(where)
    .orderBy(desc(enquiries.createdAt), asc(enquiries.id))
    .limit(filter.pageSize)
    .offset((filter.page - 1) * filter.pageSize);
  const [count] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(enquiries)
    .where(where);
  return paged(rows, filter, count?.total ?? 0);
}

async function presentEnquiry(db: Executor, row: typeof enquiries.$inferSelect) {
  const [handler] = row.handledBy
    ? await db
        .select({ id: staffMembers.id, displayName: staffMembers.displayName })
        .from(staffMembers)
        .where(eq(staffMembers.id, row.handledBy))
    : [];
  return { ...row, handledBy: handler ?? null };
}

export async function getEnquiry(db: Executor, principal: Principal, id: string) {
  authorize(principal, "enquiries:read");
  const [row] = await db.select().from(enquiries).where(eq(enquiries.id, id));
  if (!row) throw new DomainError("NOT_FOUND", "Enquiry not found");
  return presentEnquiry(db, row);
}

/**
 * Status and handler of an enquiry. A handled enquiry never goes back to "new"; `answeredAt` is
 * set the first time it becomes "answered". The handler must be an active staff member. The
 * enquiry's content is never edited and never deleted.
 */
export async function updateEnquiry(
  db: Database,
  principal: Principal,
  input: {
    id: string;
    expectedVersion: number;
    status?: Exclude<EnquiryStatus, "new"> | undefined;
    handledBy?: string | null | undefined;
    now?: Date;
  } & Req,
) {
  return db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, "enquiries:manage");
    const row = await lockVersioned(tx, enquiries, input.id, input.expectedVersion);
    if (input.handledBy) {
      const [handler] = await tx
        .select({ active: staffMembers.active })
        .from(staffMembers)
        .where(eq(staffMembers.id, input.handledBy));
      if (!handler?.active) {
        throw new DomainError("UNKNOWN_REFERENCE", "Handler", {
          handledBy: "Kies een actieve medewerker.",
        });
      }
    }
    const patch = {
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.handledBy !== undefined ? { handledBy: input.handledBy } : {}),
    };
    const diff = changes(row, patch);
    if (diff.changed.length === 0) return presentEnquiry(tx, row);
    const answeredAt =
      input.status === "answered" && row.answeredAt === null
        ? (input.now ?? new Date())
        : undefined;
    const [updated] = await tx
      .update(enquiries)
      .set({
        ...diff.after,
        ...(answeredAt ? { answeredAt } : {}),
        version: bump(enquiries.version),
      })
      .where(eq(enquiries.id, row.id))
      .returning();
    await writeAudit(tx, {
      actor,
      entity: "enquiry",
      entityId: row.id,
      action: "update",
      change: "enquiry_handling",
      before: { ...diff.before, version: row.version },
      after: { ...diff.after, version: row.version + 1 },
      requestId: input.requestId,
    });
    return presentEnquiry(tx, updated!);
  });
}

// ---- Staff and audit (owner) -------------------------------------------------------------------

export async function listStaff(db: Executor, principal: Principal) {
  authorize(principal, "staff:manage");
  return db
    .select({
      id: staffMembers.id,
      clerkUserId: staffMembers.clerkUserId,
      displayName: staffMembers.displayName,
      role: staffMembers.role,
      active: staffMembers.active,
      createdAt: staffMembers.createdAt,
      updatedAt: staffMembers.updatedAt,
      version: staffMembers.version,
    })
    .from(staffMembers)
    .orderBy(desc(staffMembers.active), asc(staffMembers.displayName));
}

export async function listAudit(
  db: Executor,
  principal: Principal,
  filter: Page & {
    entity?: string | undefined;
    entityId?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
  },
) {
  authorize(principal, "audit:read");
  const { timezone } = await settings(db);
  const day = sql`(${auditLog.createdAt} AT TIME ZONE ${timezone})::date`;
  const where = and(
    filter.entity ? eq(auditLog.entity, filter.entity) : undefined,
    filter.entityId ? eq(auditLog.entityId, filter.entityId) : undefined,
    filter.from ? gte(day, sql`${filter.from}::date`) : undefined,
    filter.to ? lte(day, sql`${filter.to}::date`) : undefined,
  );
  const rows = await db
    .select({
      id: auditLog.id,
      createdAt: auditLog.createdAt,
      entity: auditLog.entity,
      entityId: auditLog.entityId,
      action: auditLog.action,
      staffMember: {
        id: auditLog.staffMemberId,
        displayName: staffMembers.displayName,
      },
      before: auditLog.before,
      after: auditLog.after,
      requestId: auditLog.requestId,
    })
    .from(auditLog)
    .leftJoin(staffMembers, eq(auditLog.staffMemberId, staffMembers.id))
    .where(where)
    .orderBy(desc(auditLog.id))
    .limit(filter.pageSize)
    .offset((filter.page - 1) * filter.pageSize);
  const [count] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(auditLog)
    .where(where);
  return paged(rows, filter, count?.total ?? 0);
}
