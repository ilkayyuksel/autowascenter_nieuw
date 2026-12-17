/**
 * Staff membership and roles (F3.1). There is no HTTP endpoint that changes staff in F3.1: these
 * functions are the central rules that the admin API of F3.2 will call, and the one-time owner
 * bootstrap (scripts/bootstrap-owner.ts) is a deliberate local action.
 *
 * Rules:
 * - Only an active owner manages staff ("staff:manage"); the role is re-read from the database
 *   inside the transaction, so a stale principal cannot act.
 * - Nobody changes their own role or access (no self-promotion, no self-lock-out).
 * - At least one active owner always remains.
 * - A role never comes from Clerk metadata, a token claim, an e-mail address or request data.
 */
import { and, eq, ne, sql } from "drizzle-orm";
import { isClerkUserId } from "../auth/clerk-verifier.ts";
import type { IdentityProvider } from "../auth/identity.ts";
import { IdentityUnavailableError } from "../auth/identity.ts";
import { authorize } from "../auth/permissions.ts";
import type { Database, Executor } from "../db/client.ts";
import { auditLog, staffMembers } from "../db/schema/index.ts";
import type { Principal, StaffRole } from "../plugins/request-context.ts";
import { DomainError } from "../repositories/errors.ts";

export type StaffMember = typeof staffMembers.$inferSelect;

const lockStaffRoles = (tx: Executor) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('app.staff_roles'))`);

function validDisplayName(value: string): string {
  const name = value.trim();
  if (name.length < 1 || name.length > 80) {
    throw new DomainError("PROFILE_INVALID", "Display name", [
      { path: ["displayName"], message: "Gebruik 1 tot 80 tekens." },
    ]);
  }
  return name;
}

async function verifiedClerkUser(identity: IdentityProvider | null, clerkUserId: string) {
  if (!isClerkUserId(clerkUserId)) throw new DomainError("UNKNOWN_CLERK_USER", "Not a user id");
  if (!identity) throw new DomainError("IDENTITY_UNAVAILABLE", "CLERK_SECRET_KEY is not set");
  let user;
  try {
    user = await identity.getUser(clerkUserId);
  } catch (error) {
    if (error instanceof IdentityUnavailableError) {
      throw new DomainError("IDENTITY_UNAVAILABLE", error.message);
    }
    throw error;
  }
  if (!user) throw new DomainError("UNKNOWN_CLERK_USER", "Clerk does not know this user");
  if (user.disabled) throw new DomainError("ACCOUNT_DISABLED", "Clerk account banned or locked");
  if (!user.primaryEmail || !user.primaryEmailVerified) {
    throw new DomainError("EMAIL_NOT_VERIFIED", "Primary e-mail address is not verified");
  }
  return user;
}

/** The acting owner, re-checked inside the transaction (FOR SHARE: no concurrent demotion). */
async function lockActingOwner(tx: Executor, principal: Principal) {
  const acting = authorize(principal, "staff:manage");
  const [row] = await tx
    .select()
    .from(staffMembers)
    .where(eq(staffMembers.id, acting.staffMemberId))
    .for("share");
  if (!row || !row.active || row.role !== "owner") {
    throw new DomainError("FORBIDDEN", "Not an active owner");
  }
  return row;
}

async function activeOwnerCount(tx: Executor, exceptId?: string) {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(staffMembers)
    .where(
      and(
        eq(staffMembers.role, "owner"),
        eq(staffMembers.active, true),
        ...(exceptId ? [ne(staffMembers.id, exceptId)] : []),
      ),
    );
  return row?.count ?? 0;
}

async function auditStaff(
  tx: Executor,
  input: {
    actorStaffMemberId: string | null;
    staffMemberId: string;
    action: "create" | "update";
    change: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown>;
    requestId?: string | undefined;
  },
) {
  await tx.insert(auditLog).values({
    staffMemberId: input.actorStaffMemberId,
    entity: "staff_member",
    entityId: input.staffMemberId,
    action: input.action,
    before: input.before,
    after: { change: input.change, ...input.after },
    requestId: input.requestId ?? null,
  });
}

/** An owner adds a staff member (role "staff" or "owner") for an existing, verified Clerk user. */
export async function addStaffMember(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
  input: { clerkUserId: string; displayName: string; role: StaffRole; requestId?: string },
): Promise<StaffMember> {
  authorize(principal, "staff:manage");
  const displayName = validDisplayName(input.displayName);
  await verifiedClerkUser(identity, input.clerkUserId);
  return db.transaction(async (tx) => {
    await lockStaffRoles(tx);
    const acting = await lockActingOwner(tx, principal);
    if (acting.clerkUserId === input.clerkUserId) {
      throw new DomainError("SELF_CHANGE_FORBIDDEN", "Cannot add yourself");
    }
    const [existing] = await tx
      .select({ id: staffMembers.id })
      .from(staffMembers)
      .where(eq(staffMembers.clerkUserId, input.clerkUserId));
    if (existing) throw new DomainError("STAFF_EXISTS", "Already a staff member");
    const [created] = await tx
      .insert(staffMembers)
      .values({ clerkUserId: input.clerkUserId, displayName, role: input.role, active: true })
      .returning();
    await auditStaff(tx, {
      actorStaffMemberId: acting.id,
      staffMemberId: created!.id,
      action: "create",
      change: "staff_add",
      before: null,
      after: { role: input.role, active: true, actor: "staff" },
      requestId: input.requestId,
    });
    return created!;
  });
}

/** An owner changes another member's role and/or active flag; never their own. */
export async function updateStaffMember(
  db: Database,
  principal: Principal,
  input: {
    staffMemberId: string;
    expectedVersion: number;
    role?: StaffRole;
    active?: boolean;
    requestId?: string;
  },
): Promise<StaffMember> {
  authorize(principal, "staff:manage");
  return db.transaction(async (tx) => {
    await lockStaffRoles(tx);
    const acting = await lockActingOwner(tx, principal);
    if (acting.id === input.staffMemberId) {
      throw new DomainError("SELF_CHANGE_FORBIDDEN", "Cannot change yourself");
    }
    const [target] = await tx
      .select()
      .from(staffMembers)
      .where(eq(staffMembers.id, input.staffMemberId))
      .for("update");
    if (!target) throw new DomainError("NOT_FOUND", "No such staff member");
    if (target.version !== input.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Staff member changed meanwhile");
    }
    const role = input.role ?? target.role;
    const active = input.active ?? target.active;
    const losesOwner = target.role === "owner" && target.active && (role !== "owner" || !active);
    if (losesOwner && (await activeOwnerCount(tx, target.id)) === 0) {
      throw new DomainError("LAST_OWNER", "At least one active owner must remain");
    }
    const [updated] = await tx
      .update(staffMembers)
      .set({ role, active, version: sql`${staffMembers.version} + 1` })
      .where(eq(staffMembers.id, target.id))
      .returning();
    await auditStaff(tx, {
      actorStaffMemberId: acting.id,
      staffMemberId: target.id,
      action: "update",
      change: "staff_access",
      before: { role: target.role, active: target.active },
      after: { role, active, actor: "staff" },
      requestId: input.requestId,
    });
    return updated!;
  });
}

/**
 * One-time bootstrap of the first owner, from the local CLI only (scripts/bootstrap-owner.ts).
 * Works only while no active owner exists; the Clerk user must exist, not be banned or locked and
 * have a verified primary e-mail address. An existing staff row of that user (for example a
 * deactivated former owner) becomes the active owner; otherwise a row is created.
 */
export async function bootstrapOwner(
  db: Database,
  identity: IdentityProvider | null,
  input: { clerkUserId: string; displayName: string },
): Promise<{ staffMember: StaffMember; created: boolean }> {
  const displayName = validDisplayName(input.displayName);
  await verifiedClerkUser(identity, input.clerkUserId);
  return db.transaction(async (tx) => {
    await lockStaffRoles(tx);
    if ((await activeOwnerCount(tx)) > 0) {
      throw new DomainError("OWNER_EXISTS", "An active owner already exists");
    }
    const [existing] = await tx
      .select()
      .from(staffMembers)
      .where(eq(staffMembers.clerkUserId, input.clerkUserId))
      .for("update");
    let staffMember: StaffMember;
    if (existing) {
      [staffMember] = (await tx
        .update(staffMembers)
        .set({ role: "owner", active: true, version: sql`${staffMembers.version} + 1` })
        .where(eq(staffMembers.id, existing.id))
        .returning()) as [StaffMember];
    } else {
      [staffMember] = (await tx
        .insert(staffMembers)
        .values({ clerkUserId: input.clerkUserId, displayName, role: "owner", active: true })
        .returning()) as [StaffMember];
    }
    await auditStaff(tx, {
      actorStaffMemberId: null,
      staffMemberId: staffMember.id,
      action: existing ? "update" : "create",
      change: "owner_bootstrap",
      before: existing ? { role: existing.role, active: existing.active } : null,
      after: { role: "owner", active: true, actor: "bootstrap-cli" },
    });
    return { staffMember, created: !existing };
  });
}
