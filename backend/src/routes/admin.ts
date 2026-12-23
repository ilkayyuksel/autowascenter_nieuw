/**
 * /api/v1/admin (F3.1 guard and session, F3.2 the admin API).
 *
 * Every admin route sits behind one guard on the whole prefix:
 * 1. a guest gets 401; a signed-in user without an active staff_members row gets 403;
 * 2. the route's permission from `adminRoutePermissions` is checked with the one authorisation
 *    function (auth/permissions.ts `authorize`) before the body is even validated, so a staff
 *    member gets 403 on an owner route whatever they send.
 * A route that is missing from the table stops the server at start-up: no admin endpoint can exist
 * without a declared right. The services check the same permission again and re-read the acting
 * staff member inside their transaction (services/admin-support.ts).
 *
 * The role itself is read from the database by plugins/auth.ts; never from the token or request.
 */
import type { FastifyPluginAsync } from "fastify";
import { eq } from "drizzle-orm";
import { staffMembers } from "../db/schema/index.ts";
import type { IdentityProvider } from "../auth/identity.ts";
import { authorize, rolePermissions, type Permission } from "../auth/permissions.ts";
import { ApiError } from "../http/errors.ts";
import { bookingRoutes } from "./admin/bookings.ts";
import { businessRoutes } from "./admin/business.ts";
import { catalogRoutes } from "./admin/catalog.ts";
import { scheduleRoutes } from "./admin/schedule.ts";
import { mediaRoutes } from "./admin/media.ts";
import type { RateLimits } from "../plugins/rate-limit.ts";
import type { MediaStorage } from "../media/storage.ts";

/**
 * Endpoint → required permission: the API side of the rights matrix
 * (docs/AUTHENTICATION_AND_SECURITY.md §17). `null` = any active staff member.
 */
export const adminRoutePermissions = {
  "GET /session": null,
  // Bookings (staff and owner)
  "GET /booking-requests": "bookings:read",
  "GET /booking-requests/:id": "bookings:read",
  "PATCH /booking-requests/:id": "bookings:manage",
  "POST /booking-requests/:id/review": "bookings:manage",
  "POST /booking-requests/:id/accept": "bookings:manage",
  "POST /booking-requests/:id/final-price": "bookings:manage",
  "POST /booking-requests/:id/customer-agreement": "bookings:manage",
  "POST /booking-requests/:id/schedule": "bookings:manage",
  "POST /booking-requests/:id/reschedule": "bookings:manage",
  "POST /booking-requests/:id/release": "bookings:manage",
  "POST /booking-requests/:id/complete": "bookings:manage",
  "POST /booking-requests/:id/cancel": "bookings:manage",
  // Agenda and blocked periods (staff and owner)
  "GET /schedule": "schedule:read",
  "GET /blocked-periods": "schedule:read",
  "POST /blocked-periods": "schedule:blocks:manage",
  "PATCH /blocked-periods/:id": "schedule:blocks:manage",
  "DELETE /blocked-periods/:id": "schedule:blocks:manage",
  // Hours (owner)
  "GET /opening-hours": "work_hours:manage",
  "PUT /opening-hours": "work_hours:manage",
  "GET /detailing-work-hours": "work_hours:manage",
  "PUT /detailing-work-hours": "work_hours:manage",
  // Catalogue, prices, durations (owner)
  "GET /service-categories": "catalog:manage",
  "POST /service-categories": "catalog:manage",
  "PATCH /service-categories/:id": "catalog:manage",
  "DELETE /service-categories/:id": "catalog:manage",
  "GET /vehicle-categories": "catalog:manage",
  "POST /vehicle-categories": "catalog:manage",
  "PATCH /vehicle-categories/:id": "catalog:manage",
  "DELETE /vehicle-categories/:id": "catalog:manage",
  "GET /services": "catalog:manage",
  "POST /services": "catalog:manage",
  "PATCH /services/:id": "catalog:manage",
  "DELETE /services/:id": "catalog:manage",
  "GET /combination-rules": "catalog:manage",
  "GET /prices": "catalog:manage",
  "PUT /prices": "catalog:manage",
  "PATCH /prices/:id": "catalog:manage",
  "GET /service-durations": "durations:manage",
  "PUT /service-durations": "durations:manage",
  // Zones and settings (owner)
  "GET /travel-zones": "zones:manage",
  "GET /travel-zones/lookup": "zones:manage",
  "POST /travel-zones": "zones:manage",
  "PATCH /travel-zones/:id": "zones:manage",
  "GET /postcode-rules": "zones:manage",
  "POST /postcode-rules": "zones:manage",
  "PATCH /postcode-rules/:id": "zones:manage",
  "DELETE /postcode-rules/:id": "zones:manage",
  "GET /settings": "settings:manage",
  "PATCH /settings": "settings:manage",
  // Customers (staff and owner, read only)
  "GET /customers": "customers:read",
  "GET /customers/:id": "customers:read",
  // Enquiries (staff and owner)
  "GET /enquiries": "enquiries:read",
  "GET /enquiries/:id": "enquiries:read",
  "PATCH /enquiries/:id": "enquiries:manage",
  // Staff and audit (owner)
  "GET /staff": "staff:manage",
  "POST /staff": "staff:manage",
  "PATCH /staff/:id": "staff:manage",
  "GET /audit-log": "audit:read",
  // Promotions and gallery (owner)
  "GET /promotions": "promotions:manage",
  "POST /promotions": "promotions:manage",
  "PATCH /promotions/:id": "promotions:manage",
  "DELETE /promotions/:id": "promotions:manage",
  "GET /gallery": "gallery:manage",
  "POST /gallery": "gallery:manage",
  "PATCH /gallery/:id": "gallery:manage",
  "DELETE /gallery/:id": "gallery:manage",
  // F4.11: photo upload, admin preview and the gallery order (owner)
  "PUT /gallery/order": "gallery:manage",
  "POST /media": "gallery:manage",
  "GET /media/:assetId/:variant": "gallery:manage",
} as const satisfies Record<string, Permission | null>;

type RouteKey = keyof typeof adminRoutePermissions;
const PREFIX = "/api/v1/admin";

/** "GET /booking-requests/:id" for a route registered below the admin prefix. */
const routeKey = (method: string, url: string) =>
  `${method === "HEAD" ? "GET" : method} ${url.slice(PREFIX.length) || "/"}`;

const isRouteKey = (key: string): key is RouteKey => key in adminRoutePermissions;

export function adminRoutes(
  identity: IdentityProvider | null,
  limits: RateLimits,
  media: MediaStorage | null,
): FastifyPluginAsync {
  return async (app) => {
    // Start-up check: every admin route must declare its permission.
    app.addHook("onRoute", (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const method of methods) {
        const key = routeKey(method, route.url);
        if (!isRouteKey(key)) throw new Error(`Admin route without a permission: ${key}`);
      }
    });

    app.addHook("onRequest", async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.header("vary", "authorization");
      if (request.principal.kind === "guest") {
        throw new ApiError(401, "UNAUTHENTICATED", "Meld je eerst aan.");
      }
      if (request.principal.kind !== "staff") {
        throw new ApiError(403, "FORBIDDEN", "Je hebt geen toegang tot deze actie.");
      }
      const url = request.routeOptions.url;
      if (!url) return; // unknown path: the not-found handler answers 404 to staff
      const key = routeKey(request.method, url);
      const permission = isRouteKey(key) ? adminRoutePermissions[key] : undefined;
      if (permission === undefined) {
        throw new ApiError(403, "FORBIDDEN", "Je hebt geen toegang tot deze actie.");
      }
      if (permission) authorize(request.principal, permission);
    });

    // Refused or failed admin actions are logged without body or personal data. Changes that
    // succeed are in audit_log; a refused change rolls back and leaves no audit row.
    app.addHook("onResponse", async (request, reply) => {
      if (reply.statusCode < 400 || request.method === "GET" || request.method === "HEAD") return;
      const principal = request.principal;
      request.log.info(
        {
          route: request.routeOptions.url ?? null,
          method: request.method,
          statusCode: reply.statusCode,
          staffMemberId: principal.kind === "staff" ? principal.staffMemberId : null,
        },
        "admin.rejected",
      );
    });

    // Unknown admin paths pass the same guard: without staff rights nobody learns which exist.
    app.setNotFoundHandler(async () => {
      throw new ApiError(404, "NOT_FOUND", "Deze route bestaat niet.");
    });

    /** Who is signed in as staff and what that role may do (for the admin UI in F4). */
    app.get("/session", async (request) => {
      const principal = request.principal as Extract<typeof request.principal, { kind: "staff" }>;
      // F4.8: the staff member's own id and name, for the header and "assign to me". Rights stay
      // with `role`/`permissions` and are checked again on every request.
      const [self] = await app.db
        .select({ displayName: staffMembers.displayName })
        .from(staffMembers)
        .where(eq(staffMembers.id, principal.staffMemberId));
      return {
        data: {
          role: principal.role,
          permissions: [...rolePermissions[principal.role]].sort(),
          staffMemberId: principal.staffMemberId,
          displayName: self?.displayName ?? null,
        },
      };
    });

    await app.register(bookingRoutes);
    await app.register(scheduleRoutes);
    await app.register(catalogRoutes);
    await app.register(businessRoutes(identity));
    await app.register(mediaRoutes(limits, media));
  };
}
