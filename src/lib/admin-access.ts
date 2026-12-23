/**
 * Admin access in the website (F4.1): pure rules, no React and no Clerk.
 *
 * The website never decides on its own that someone is an admin. It sends the Clerk session token
 * to `GET /api/v1/admin/session`; the API verifies the token and reads the role from an active
 * `staff_members` row (backend/src/auth/permissions.ts). Only a 200 with a valid body opens the
 * admin shell; 401, 403, a network error, a timeout or an unexpected answer keep it closed.
 * Hiding tabs or links here is user experience only: every admin request is checked again by the API.
 *
 * F4.14: the website first asks `GET /api/v1/me/access` (200 for every signed-in user, no side
 * effects). Only when that names a staff role does it ask the admin session. A customer's page view
 * therefore no longer ends in an expected 403 in the browser console, while the admin session
 * itself, and every admin route, still answer 401/403 exactly as before.
 */

export const ADMIN_SESSION_PATH = "/api/v1/admin/session";
export const ACCESS_PATH = "/api/v1/me/access";

export type StaffRole = "owner" | "staff";

export interface AdminSession {
  role: StaffRole;
  permissions: readonly string[];
  /** F4.8: the signed-in staff member's own row (for "assign to me" and the header). */
  staffMemberId?: string | undefined;
  displayName?: string | null | undefined;
}

export type AdminAccess =
  | { status: "granted"; session: AdminSession }
  /** 401 or no token: the session is missing, expired or not accepted by the API. */
  | { status: "unauthenticated" }
  /** 403: signed in, but no active owner or staff record (customer, deactivated staff). */
  | { status: "forbidden" }
  /** Anything else: never treated as access (fail closed). */
  | { status: "unavailable"; reason: string };

const roles: readonly StaffRole[] = ["owner", "staff"];

/** The `data` of a 200 from /admin/session, or null when it is not exactly what the API sends. */
export function parseAdminSession(body: unknown): AdminSession | null {
  if (typeof body !== "object" || body === null) return null;
  const data = (body as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return null;
  const { role, permissions } = data as { role?: unknown; permissions?: unknown };
  if (typeof role !== "string" || !roles.includes(role as StaffRole)) return null;
  if (!Array.isArray(permissions) || !permissions.every((p) => typeof p === "string")) return null;
  const { staffMemberId, displayName } = data as { staffMemberId?: unknown; displayName?: unknown };
  return {
    role: role as StaffRole,
    permissions: [...permissions],
    ...(typeof staffMemberId === "string" ? { staffMemberId } : {}),
    ...(typeof displayName === "string" ? { displayName } : {}),
  };
}

export interface FetchAdminAccessOptions {
  /** "" = same origin (production behind Caddy); else an origin from validApiOrigin(). */
  apiOrigin: string;
  /** A fresh Clerk session token; null when Clerk has none. */
  token: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** `{ data: { staffRole } }` → the role, null for "not staff", undefined for a malformed body. */
function parseStaffRole(body: unknown): StaffRole | null | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const data = (body as { data?: unknown }).data;
  if (typeof data !== "object" || data === null || !("staffRole" in data)) return undefined;
  const role = (data as { staffRole: unknown }).staffRole;
  if (role === null) return null;
  return typeof role === "string" && roles.includes(role as StaffRole)
    ? (role as StaffRole)
    : undefined;
}

export async function fetchAdminAccess({
  apiOrigin,
  token,
  fetchImpl = fetch,
  timeoutMs = 8000,
}: FetchAdminAccessOptions): Promise<AdminAccess> {
  if (!token) return { status: "unauthenticated" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const get = (path: string) =>
    fetchImpl(`${apiOrigin}${path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
    });
  try {
    // Step 1: staff at all? Expected "no" is a 200 here, not a 403.
    const probe = await get(ACCESS_PATH);
    if (probe.status === 401) return { status: "unauthenticated" };
    if (probe.status !== 200) return { status: "unavailable", reason: `http-${probe.status}` };
    let probeBody: unknown;
    try {
      probeBody = await probe.json();
    } catch {
      return { status: "unavailable", reason: "invalid-response" };
    }
    const staffRole = parseStaffRole(probeBody);
    if (staffRole === undefined) return { status: "unavailable", reason: "invalid-response" };
    if (staffRole === null) return { status: "forbidden" };
    // Step 2: the authoritative admin session (role, permissions) for staff only.
    const response = await get(ADMIN_SESSION_PATH);
    if (response.status === 401) return { status: "unauthenticated" };
    if (response.status === 403) return { status: "forbidden" };
    if (response.status !== 200)
      return { status: "unavailable", reason: `http-${response.status}` };
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return { status: "unavailable", reason: "invalid-response" };
    }
    const session = parseAdminSession(body);
    return session
      ? { status: "granted", session }
      : { status: "unavailable", reason: "invalid-response" };
  } catch {
    return { status: "unavailable", reason: controller.signal.aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}

/** The only places a sign-in may return to. `/admin` has no sub-routes: its sections are `?tab=`. */
// F4.12: /exclusieve-detailing, so a guest who signs in during the booking wizard returns to it.
const returnPaths = new Set(["/", "/account", "/admin", "/exclusieve-detailing"]);
const internalBase = "https://return.invalid";

/**
 * An internal return path (pathname + search) from untrusted input, or null. Rejects absolute and
 * protocol-relative URLs, backslashes, control characters and any path outside the allowlist, so
 * a crafted `?redirect=` can never lead off the site or back to the sign-in page (no loops).
 */
export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if (value.includes("\\")) return null;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null; // control characters
  }
  let url: URL;
  try {
    url = new URL(value, internalBase);
  } catch {
    return null;
  }
  if (url.origin !== internalBase || !returnPaths.has(url.pathname)) return null;
  return `${url.pathname}${url.search}`;
}

export const isAdminPath = (path: string) => new URL(path, internalBase).pathname === "/admin";

/**
 * Where a freshly signed-in user goes, or null to stay on the sign-in page with a message.
 * - active owner or staff → the return path, else /admin;
 * - everyone else → the return path unless it is /admin, else /account; never the admin panel;
 * - 401 or no answer → null: no redirect, so a refused token can never start a loop.
 */
export function signInDestination(access: AdminAccess, returnPath: string | null): string | null {
  if (access.status === "granted") return returnPath ?? "/admin";
  if (access.status === "forbidden") {
    return returnPath && !isAdminPath(returnPath) ? returnPath : "/account";
  }
  return null;
}

/** The sign-in URL that brings the user back to `returnPath` after the admin check. */
export function signInHref(returnPath: string | null): string {
  const safe = safeReturnPath(returnPath);
  return safe ? `/sign-in?redirect=${encodeURIComponent(safe)}` : "/sign-in";
}

/**
 * Admin sections (`/admin?tab=…`) → the API permissions they need, mirroring
 * `adminRoutePermissions` in backend/src/routes/admin.ts. A section is shown only when the session
 * holds every listed permission.
 */
export const adminTabPermissions = {
  dashboard: ["bookings:read"],
  agenda: ["schedule:read"],
  reservaties: ["bookings:read"],
  blokkades: ["schedule:read", "schedule:blocks:manage"],
  aanvragen: ["enquiries:read"],
  klanten: ["customers:read"],
  diensten: ["catalog:manage"],
  prijzen: ["catalog:manage"],
  duur: ["durations:manage", "catalog:manage"],
  uren: ["work_hours:manage"],
  zones: ["zones:manage"],
  promoties: ["promotions:manage", "catalog:manage"],
  galerij: ["gallery:manage"],
  instellingen: ["settings:manage"],
  medewerkers: ["staff:manage"],
  audit: ["audit:read"],
} as const satisfies Record<string, readonly string[]>;

export type AdminTab = keyof typeof adminTabPermissions;

export function canOpenTab(session: AdminSession, tab: string): boolean {
  if (!Object.hasOwn(adminTabPermissions, tab)) return false;
  return adminTabPermissions[tab as AdminTab].every((p) => session.permissions.includes(p));
}

export const roleLabel = (role: StaffRole) => (role === "owner" ? "Owner" : "Staff");
