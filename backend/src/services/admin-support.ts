/**
 * Shared building blocks of the admin API (F3.2). Every admin mutation:
 * 1. checks the permission of the principal (auth/permissions.ts, the one matrix);
 * 2. re-reads the acting staff member inside its transaction (FOR SHARE) and checks again that the
 *    row is active and that its *current* role has the permission, so a principal resolved just
 *    before a demotion or deactivation cannot act;
 * 3. locks the target row (FOR UPDATE) and compares the version the caller last saw;
 * 4. writes the change and one audit_log row in the same transaction.
 * A refused or failed mutation rolls back completely: no change and no audit row.
 */
import { eq, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { authorize, can, type Permission } from "../auth/permissions.ts";
import type { Database, Executor } from "../db/client.ts";
import { auditLog, staffMembers } from "../db/schema/index.ts";
import type { Principal } from "../plugins/request-context.ts";
import { DomainError } from "../repositories/errors.ts";

export interface ActingStaff {
  id: string;
  role: "owner" | "staff";
}

/** Step 1 and 2: the acting staff member, re-checked against the database inside `tx`. */
export async function actingStaff(
  tx: Executor,
  principal: Principal,
  permission: Permission,
): Promise<ActingStaff> {
  const acting = authorize(principal, permission);
  const [row] = await tx
    .select({ id: staffMembers.id, role: staffMembers.role, active: staffMembers.active })
    .from(staffMembers)
    .where(eq(staffMembers.id, acting.staffMemberId))
    .for("share");
  if (!row?.active) throw new DomainError("FORBIDDEN", "Not an active staff member");
  if (!can(row.role, permission)) {
    throw new DomainError("FORBIDDEN", "Role lacks permission", { permission });
  }
  return { id: row.id, role: row.role };
}

/** Audit entities written by the admin API; `after.change` names the kind of change. */
export type AuditEntity =
  | "service_category"
  | "service"
  | "vehicle_category"
  | "service_offer"
  | "service_duration"
  | "opening_hours"
  | "detailing_work_hours"
  | "blocked_period"
  | "travel_zone"
  | "postcode_zone_rule"
  | "business_settings"
  | "enquiry"
  | "promotion"
  | "gallery_item"
  | "media_asset";

/**
 * One audit row. `before` and `after` hold only the changed business fields: never tokens,
 * secrets, free-text notes or customer personal data.
 */
export async function writeAudit(
  tx: Executor,
  input: {
    actor: ActingStaff;
    entity: AuditEntity;
    entityId: string;
    action: "create" | "update" | "delete";
    change: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    requestId?: string | undefined;
  },
) {
  await tx.insert(auditLog).values({
    staffMemberId: input.actor.id,
    entity: input.entity,
    entityId: input.entityId,
    action: input.action,
    before: input.before,
    after: { change: input.change, actor: "staff", ...input.after },
    requestId: input.requestId ?? null,
  });
}

type VersionedTable = PgTable & { id: AnyPgColumn; version: AnyPgColumn };

/** Step 3: lock a row by id and compare its version; NOT_FOUND or VERSION_CONFLICT otherwise. */
export async function lockVersioned<T extends VersionedTable>(
  tx: Executor,
  table: T,
  id: string,
  expectedVersion: number,
): Promise<T["$inferSelect"]> {
  // Generic over tables: Drizzle cannot infer the row type of a type parameter.
  const rows = (await tx
    .select()
    .from(table as PgTable)
    .where(eq(table.id, id))
    .for("update")) as T["$inferSelect"][];
  const row = rows[0] as (T["$inferSelect"] & { version: number }) | undefined;
  if (!row) throw new DomainError("NOT_FOUND", "Not found");
  if (row.version !== expectedVersion) {
    throw new DomainError("VERSION_CONFLICT", "Changed by someone else", {
      currentVersion: row.version,
    });
  }
  return row;
}

/** The fields of `patch` whose value differs from `row`: the audit diff of an update. */
export function changes<R extends object>(
  row: R,
  patch: Partial<R>,
): { before: Partial<R>; after: Partial<R>; changed: (keyof R)[] } {
  const before: Partial<R> = {};
  const after: Partial<R> = {};
  const changed: (keyof R)[] = [];
  for (const key of Object.keys(patch) as (keyof R)[]) {
    const value = patch[key];
    if (value === undefined) continue;
    if (JSON.stringify(row[key]) === JSON.stringify(value)) continue;
    before[key] = row[key];
    after[key] = value;
    changed.push(key);
  }
  return { before, after, changed };
}

/** `version + 1` for an update statement. */
export const bump = (column: AnyPgColumn): SQL => sql`${column} + 1`;

export interface Page {
  page: number;
  pageSize: number;
}

/** List response with offset pagination; `total` is the number of matches over all pages. */
export const paged = <T>(rows: T[], page: Page, total: number) => ({
  data: rows,
  page: { page: page.page, pageSize: page.pageSize, total },
});

/** Escapes LIKE wildcards in user search text. */
export const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// ---- Generic create / update / delete of a versioned configuration row -------------------------

interface Mutation {
  permission: Permission;
  entity: AuditEntity;
  requestId?: string | undefined;
}

/**
 * Inserts a row after `check` (inside the transaction) and audits the given fields. `auditOf`
 * selects what is recorded; by default every inserted field.
 */
export async function createRow<T extends VersionedTable>(
  db: Database,
  principal: Principal,
  table: T,
  input: Mutation & {
    values: T["$inferInsert"];
    check?: (tx: Executor) => Promise<void>;
  },
): Promise<T["$inferSelect"]> {
  return db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, input.permission);
    await input.check?.(tx);
    const [row] = (await tx
      .insert(table as PgTable)
      .values(input.values as never)
      .returning()) as (T["$inferSelect"] & { id: string })[];
    await writeAudit(tx, {
      actor,
      entity: input.entity,
      entityId: row!.id,
      action: "create",
      change: `${input.entity}_create`,
      before: null,
      after: input.values as Record<string, unknown>,
      requestId: input.requestId,
    });
    return row!;
  });
}

/**
 * Locks the row, checks the version, applies only the fields that change, bumps the version and
 * audits the diff. `check` sees the merged result before anything is written.
 */
export async function updateRow<T extends VersionedTable>(
  db: Database,
  principal: Principal,
  table: T,
  input: Mutation & {
    id: string;
    expectedVersion: number;
    patch: Partial<T["$inferInsert"]>;
    check?: (tx: Executor, row: T["$inferSelect"], next: T["$inferSelect"]) => Promise<void>;
  },
): Promise<T["$inferSelect"]> {
  return db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, input.permission);
    const row = await lockVersioned(tx, table, input.id, input.expectedVersion);
    const diff = changes(row as Record<string, unknown>, input.patch as Record<string, unknown>);
    if (diff.changed.length === 0) return row;
    await input.check?.(tx, row, { ...row, ...diff.after });
    const [updated] = (await tx
      .update(table as PgTable)
      .set({ ...diff.after, version: bump(table.version) } as never)
      .where(eq(table.id, input.id))
      .returning()) as T["$inferSelect"][];
    const version = (row as { version: number }).version;
    await writeAudit(tx, {
      actor,
      entity: input.entity,
      entityId: input.id,
      action: "update",
      change: `${input.entity}_update`,
      before: { ...diff.before, version },
      after: { ...diff.after, version: version + 1 },
      requestId: input.requestId,
    });
    return updated!;
  });
}

/**
 * Deletes a row that nothing refers to. `inUse` returns what still refers to it (for example
 * booking history); anything non-empty refuses with 409 RESOURCE_IN_USE and nothing changes.
 */
export async function deleteRow<T extends VersionedTable>(
  db: Database,
  principal: Principal,
  table: T,
  input: Mutation & {
    id: string;
    expectedVersion: number;
    inUse?: (tx: Executor) => Promise<Record<string, number>>;
    /** What else disappears with the row (cascade), recorded in the audit row. */
    cascade?: (tx: Executor) => Promise<Record<string, number>>;
  },
): Promise<void> {
  await db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, input.permission);
    const row = await lockVersioned(tx, table, input.id, input.expectedVersion);
    const usage = Object.fromEntries(
      Object.entries((await input.inUse?.(tx)) ?? {}).filter(([, count]) => count > 0),
    );
    if (Object.keys(usage).length > 0) {
      throw new DomainError("RESOURCE_IN_USE", "Still referenced", { usage });
    }
    const removed = (await input.cascade?.(tx)) ?? {};
    await tx.delete(table as PgTable).where(eq(table.id, input.id));
    await writeAudit(tx, {
      actor,
      entity: input.entity,
      entityId: input.id,
      action: "delete",
      change: `${input.entity}_delete`,
      before: auditable(row as Record<string, unknown>),
      after: Object.keys(removed).length > 0 ? { cascade: removed } : null,
      requestId: input.requestId,
    });
  });
}

/** A row as stored in an audit entry: without timestamps and actor columns. */
export function auditable(row: Record<string, unknown>): Record<string, unknown> {
  const { createdAt: _c, updatedAt: _u, createdBy: _cb, updatedBy: _ub, ...rest } = row;
  return rest;
}

/** Number of rows of `query` (a `SELECT count(*)` with one integer column `n`). */
export async function countOf(tx: Executor, query: SQL): Promise<number> {
  const result = await tx.execute<{ n: number }>(query);
  return Number(result.rows[0]?.n ?? 0);
}
