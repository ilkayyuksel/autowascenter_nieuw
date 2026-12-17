/**
 * Roles and permissions (F3.1). The role comes only from an active `staff_members` row, resolved
 * server-side from the verified Clerk user id; never from the token, metadata, a header or a body.
 * This file is the single source of the matrix; docs/AUTHENTICATION_AND_SECURITY.md §10 mirrors it.
 */
import { DomainError } from "../repositories/errors.ts";
import type { Principal, StaffRole } from "../plugins/request-context.ts";

export const permissions = [
  // Bookings and daily work: staff and owner.
  "bookings:read",
  "bookings:manage",
  "schedule:read",
  "schedule:blocks:manage",
  "customers:read",
  "enquiries:read",
  "enquiries:manage",
  // Business configuration and security: owner only.
  "catalog:manage",
  "durations:manage",
  "work_hours:manage",
  "zones:manage",
  "settings:manage",
  "promotions:manage",
  "gallery:manage",
  "staff:manage",
  "audit:read",
] as const;

export type Permission = (typeof permissions)[number];

const staffPermissions: ReadonlySet<Permission> = new Set<Permission>([
  "bookings:read",
  "bookings:manage",
  "schedule:read",
  "schedule:blocks:manage",
  "customers:read",
  "enquiries:read",
  "enquiries:manage",
]);

export const rolePermissions: Readonly<Record<StaffRole, ReadonlySet<Permission>>> = {
  owner: new Set<Permission>(permissions),
  staff: staffPermissions,
};

export function can(role: StaffRole, permission: Permission): boolean {
  return rolePermissions[role].has(permission);
}

export type StaffPrincipal = Extract<Principal, { kind: "staff" }>;

/**
 * The one authorisation check for staff actions: guest → UNAUTHENTICATED (401), a signed-in user
 * who is not active staff → FORBIDDEN (403), staff whose role lacks the permission → FORBIDDEN.
 * Repositories check again inside their transaction that the staff member is still active.
 */
export function authorize(principal: Principal, permission: Permission): StaffPrincipal {
  if (principal.kind === "guest") throw new DomainError("UNAUTHENTICATED", "Sign in first");
  if (principal.kind !== "staff") throw new DomainError("FORBIDDEN", "Staff only");
  if (!can(principal.role, permission)) {
    throw new DomainError("FORBIDDEN", "Role lacks permission", { permission });
  }
  return principal;
}
