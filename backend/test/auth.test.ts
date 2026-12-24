/**
 * F3.1: Clerk authentication, principals, roles, customer linking and the owner bootstrap.
 *
 * Tokens are real RS256 JWTs in Clerk's session-token format, signed with an RSA key generated per
 * run and verified by the official `verifyToken` of @clerk/backend (networkless, like production
 * with CLERK_JWT_KEY). Clerk's Backend API is replaced by an in-memory identity provider. The API
 * runs as a fresh least-privilege role on a temporary, migrated and seeded PostgreSQL database.
 */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  createSign,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  type KeyObject,
} from "node:crypto";
import pg from "pg";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { buildApp, type BuildAppOptions } from "../src/app.ts";
import {
  createClerkVerifier,
  TokenRejectedError,
  type TokenVerifier,
} from "../src/auth/clerk-verifier.ts";
import {
  IdentityUnavailableError,
  toIdentityUser,
  type IdentityProvider,
  type IdentityUser,
} from "../src/auth/identity.ts";
import { authorize, can, permissions, rolePermissions } from "../src/auth/permissions.ts";
import { authConfig, describeEnv, readEnv } from "../src/config/env.ts";
import { createDatabase } from "../src/db/client.ts";
import { grantApplicationRole } from "../src/db/migrate.ts";
import { auditLog, bookingRequests, customers, staffMembers } from "../src/db/schema/index.ts";
import { resolvePrincipal } from "../src/plugins/auth.ts";
import type { Principal } from "../src/plugins/request-context.ts";
import { DomainError } from "../src/repositories/errors.ts";
import { resolveCustomerAccount } from "../src/services/customer-account.service.ts";
import {
  addStaffMember,
  bootstrapOwner,
  updateStaffMember,
} from "../src/services/staff.service.ts";
import { changeStatus } from "../src/services/booking-lifecycle.service.ts";
import { adminUrl, createTestDatabase, tomorrow, withDatabase } from "./helpers.ts";
import { configurePlanning, localStart, localToday } from "./planning.ts";
import { addCalendarDays } from "../../packages/domain/src/index.ts";

// Response bodies are arbitrary JSON; every assertion checks concrete values.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const ISSUER = "https://clerk.autowascenter.test";
const PARTY = "http://localhost:3100";
const SESSION_CATEGORY = "cl_B7d4PD111AAA";
const TEMPLATE_CATEGORY = "cl_B7d4PD222AAA";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const foreignKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwtKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
let sessionCounter = 0;
const userId = (name: string) => `user_${name.padEnd(12, "0")}`;

/** A Clerk-format session token; `undefined` in `claims` removes a claim. */
function token(
  sub: string,
  claims: Record<string, unknown> = {},
  options: { key?: KeyObject; header?: Record<string, unknown> } = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  sessionCounter += 1;
  const header = {
    alg: "RS256",
    typ: "JWT",
    kid: "ins_test",
    cat: SESSION_CATEGORY,
    ...options.header,
  };
  const payload: Record<string, unknown> = {
    azp: PARTY,
    exp: now + 60,
    iat: now - 5,
    nbf: now - 5,
    iss: ISSUER,
    sid: `sess_${String(sessionCounter).padStart(12, "0")}`,
    sub,
    v: 2,
    ...claims,
  };
  for (const [name, value] of Object.entries(payload))
    if (value === undefined) delete payload[name];
  const data = `${b64(header)}.${b64(payload)}`;
  const signature = createSign("RSA-SHA256")
    .update(data)
    .sign(options.key ?? keys.privateKey)
    .toString("base64url");
  return `${data}.${signature}`;
}

/** In-memory stand-in for Clerk's Backend API (users.getUser). */
class FakeIdentity implements IdentityProvider {
  users = new Map<string, IdentityUser>();
  calls = 0;
  unavailable = false;
  add(name: string, email: string | null, options: Partial<IdentityUser> = {}) {
    const id = userId(name);
    this.users.set(id, {
      clerkUserId: id,
      firstName: name[0]!.toUpperCase() + name.slice(1),
      lastName: "Voorbeeld",
      primaryEmail: email,
      primaryEmailVerified: email !== null,
      disabled: false,
      ...options,
    });
    return id;
  }
  async getUser(clerkUserId: string) {
    this.calls += 1;
    if (this.unavailable) throw new IdentityUnavailableError("network");
    return this.users.get(clerkUserId) ?? null;
  }
}

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let appDb: ReturnType<typeof createDatabase>;
let app: FastifyInstance;
let unconfigured: FastifyInstance;
let role: string;
const identity = new FakeIdentity();
const verifier: TokenVerifier = createClerkVerifier({
  jwtKey,
  issuer: ISSUER,
  authorizedParties: [PARTY],
});

const config: BuildAppOptions["config"] = {
  logLevel: "silent",
  corsOrigins: [PARTY],
  trustProxy: false,
  abuse: { bookingRequestsPerDay: 10_000 },
};
const generous = {
  default: { max: 10_000, timeWindow: "1 minute" },
  quotes: { max: 10_000, timeWindow: "1 minute" },
  postcodeLookup: { max: 10_000, timeWindow: "1 minute" },
  bookingRequests: { max: 10_000, timeWindow: "1 minute" },
  enquiries: { max: 10_000, timeWindow: "1 minute" },
};

before(async () => {
  t = await createTestDatabase();
  // F4.16 test fixture: bookings carry a chosen start time, which needs configured planning.
  await configurePlanning(t.pool);
  role = `aw_test_auth_${randomBytes(4).toString("hex")}`;
  const password = randomBytes(18).toString("hex");
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  await admin.end();
  await grantApplicationRole(t.pool, role);
  appDb = createDatabase(withDatabase(adminUrl(), t.name, { user: role, password }), { max: 10 });
  app = await buildApp({
    config,
    database: appDb,
    logger: false,
    rateLimits: generous,
    auth: { verifier, identity },
  });
  unconfigured = await buildApp({ config, database: appDb, logger: false, rateLimits: generous });
});

after(async () => {
  await app?.close();
  await unconfigured?.close();
  await appDb?.close();
  await t?.pool.query(`DROP OWNED BY ${role}`);
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`DROP ROLE IF EXISTS ${role}`);
  await admin.end();
  await t?.drop();
});

beforeEach(() => {
  identity.unavailable = false;
});

async function call(
  method: "GET" | "POST" | "PATCH",
  url: string,
  options: { bearer?: string; payload?: unknown; headers?: Record<string, string> } = {},
  target: FastifyInstance = app,
) {
  const response = await target.inject({
    method,
    url,
    headers: {
      ...(options.bearer ? { authorization: `Bearer ${options.bearer}` } : {}),
      ...options.headers,
    },
    ...(options.payload !== undefined ? { payload: options.payload as string } : {}),
  });
  const json = (response.body ? JSON.parse(response.body) : null) as Json;
  return { status: response.statusCode, json, headers: response.headers };
}

const me = (bearer?: string) => call("GET", "/api/v1/me", bearer ? { bearer } : {});
/** F4.12: a signed-in booking needs a completed registration (POST /me/onboarding). */
async function register(bearer: string) {
  const done = await call("POST", "/api/v1/me/onboarding", {
    bearer,
    payload: {
      firstName: "Nieuwe",
      lastName: "Klant",
      phone: "0470 12 34 56",
      accountType: "individual",
    },
  });
  assert.equal(done.status, 200, JSON.stringify(done.json));
}

let sequence = 0;
function bookingBody(email: string): Json {
  sequence += 1;
  return {
    location: "on_site",
    address: { postcode: "9000", street: "Voorbeeldstraat 1", city: "Gent" },
    coveredGarage: null,
    vehicle: { category: "suv", makeModel: "Voorbeeldmerk X3" },
    services: ["interior", "exterior", "seats"],
    // A different day per request keeps duplicate detection and slot conflicts out of the way.
    slot: { startAt: localStart(addCalendarDays(localToday(), 1 + sequence), "09:00") },
    customer: { firstName: "Gast", lastName: `Nummer${sequence}`, email, phone: "0470 00 00 00" },
    notes: `Aanvraag ${sequence}`,
    expectedTotalCents: 39700,
  };
}
const book = (email: string, bearer?: string) =>
  call("POST", "/api/v1/booking-requests", {
    payload: bookingBody(email),
    headers: {
      "idempotency-key": randomUUID(),
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
  });

async function insertStaff(name: string, staffRole: "owner" | "staff", active = true) {
  const [row] = await t.db
    .insert(staffMembers)
    .values({ clerkUserId: userId(name), displayName: name, role: staffRole, active })
    .returning();
  return row!;
}

/** Staff rows with audit entries cannot be deleted (FK, append-only history): deactivate them. */
const deactivate = (...ids: string[]) =>
  t.pool.query(`UPDATE app.staff_members SET active = false WHERE id = ANY($1)`, [ids]);

const expectDomain = async (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof DomainError && error.code === code);

describe("token verification (official verifyToken, networkless)", () => {
  test("a valid session token resolves to its Clerk user id and session", async () => {
    const session = await verifier.verify(token(userId("valid")));
    assert.equal(session.clerkUserId, userId("valid"));
    assert.match(session.sessionId, /^sess_/);
  });

  const rejected: [string, () => string, RegExp][] = [
    [
      "expired",
      () => token(userId("a"), { exp: Math.floor(Date.now() / 1000) - 120 }),
      /token-expired/,
    ],
    [
      "not yet valid",
      () => token(userId("a"), { nbf: Math.floor(Date.now() / 1000) + 120 }),
      /token-not-active-yet/,
    ],
    [
      "wrong issuer",
      () => token(userId("a"), { iss: "https://evil.clerk.accounts.dev" }),
      /token-invalid-issuer/,
    ],
    ["no issuer", () => token(userId("a"), { iss: undefined }), /token-invalid-issuer/],
    [
      "wrong authorized party",
      () => token(userId("a"), { azp: "https://evil.example" }),
      /token-invalid-authorized-parties/,
    ],
    [
      "missing authorized party",
      () => token(userId("a"), { azp: undefined }),
      /token-invalid-authorized-parties|azp-missing/,
    ],
    [
      "foreign signing key",
      () => token(userId("a"), {}, { key: foreignKeys.privateKey }),
      /token-invalid-signature/,
    ],
    [
      "tampered payload",
      () => {
        const [h, , s] = token(userId("a")).split(".");
        return `${h}.${b64({ sub: userId("admin"), iss: ISSUER, azp: PARTY, exp: 9e9, sid: "sess_000000000001" })}.${s}`;
      },
      /token-invalid-signature/,
    ],
    [
      "alg none",
      () => token(userId("a"), {}, { header: { alg: "none" } }),
      /token-invalid-algorithm/,
    ],
    [
      "JWT template instead of session token",
      () => token(userId("a"), {}, { header: { cat: TEMPLATE_CATEGORY } }),
      /not-a-session-token/,
    ],
    [
      "no category",
      () => token(userId("a"), {}, { header: { cat: undefined } }),
      /not-a-session-token/,
    ],
    ["sub is not a Clerk user id", () => token("auth0|123456789012"), /sub-invalid/],
    ["no session id", () => token(userId("a"), { sid: undefined }), /sid-invalid/],
    ["garbage", () => "not.a.jwt", /not-a-session-token|malformed|token-invalid/],
  ];
  for (const [name, make, reason] of rejected) {
    test(`rejects: ${name}`, async () => {
      await assert.rejects(
        verifier.verify(make()),
        (error: unknown) => error instanceof TokenRejectedError && reason.test(error.reason),
      );
      const response = await me(make());
      assert.equal(response.status, 401);
      assert.equal(response.json["error"].code, "UNAUTHENTICATED");
      assert.equal(response.headers["www-authenticate"], 'Bearer realm="api"');
    });
  }

  test("an audience is enforced when configured", async () => {
    const strict = createClerkVerifier({
      jwtKey,
      issuer: ISSUER,
      authorizedParties: [PARTY],
      audience: ["api"],
    });
    await assert.rejects(strict.verify(token(userId("aud"))), TokenRejectedError);
    assert.equal(
      (await strict.verify(token(userId("aud"), { aud: "api" }))).clerkUserId,
      userId("aud"),
    );
  });

  test("the verifier refuses an unusable key or an empty authorized-party list at start-up", () => {
    assert.throws(
      () => createClerkVerifier({ jwtKey: "nope", issuer: ISSUER, authorizedParties: [PARTY] }),
      /CLERK_JWT_KEY/,
    );
    assert.throws(
      () => createClerkVerifier({ jwtKey, issuer: ISSUER, authorizedParties: [] }),
      /CLERK_AUTHORIZED_PARTIES/,
    );
  });

  test("no token: public API works as a guest, /me and /admin answer 401", async () => {
    assert.equal((await call("GET", "/api/v1/catalog")).status, 200);
    const guestBooking = await book("gast-zonder-token@example.be");
    assert.equal(guestBooking.status, 201);
    for (const url of ["/api/v1/me", "/api/v1/me/booking-requests", "/api/v1/admin/session"]) {
      const response = await call("GET", url);
      assert.equal(response.status, 401, url);
      assert.equal(response.headers["cache-control"], "no-store");
    }
  });

  test("a malformed Authorization header is 401, never a guest", async () => {
    for (const value of [
      "Basic dXNlcjpwYXNz",
      "Bearer",
      "Bearer a b",
      `Bearer ${token(userId("x"))}, Bearer x`,
    ]) {
      const response = await call("GET", "/api/v1/catalog", { headers: { authorization: value } });
      assert.equal(response.status, 401, value);
    }
  });

  test("without Clerk configuration every bearer token is refused, guests still work", async () => {
    assert.equal(
      (await call("GET", "/api/v1/me", { bearer: token(userId("valid")) }, unconfigured)).status,
      401,
    );
    assert.equal((await call("GET", "/api/v1/catalog", {}, unconfigured)).status, 200);
  });
});

describe("principals and roles", () => {
  test("guest, user, customer, staff and owner come from the database, never from token claims", async () => {
    const plain = userId("plainuser");
    assert.deepEqual(await resolvePrincipal(t.db, plain), { kind: "user", clerkUserId: plain });

    // Claims that try to grant a role are ignored: the token only proves who the user is.
    identity.add("claimsrole", "claims-role@example.be");
    const claimed = await call("GET", "/api/v1/admin/session", {
      bearer: token(userId("claimsrole"), {
        role: "owner",
        metadata: { role: "admin" },
        o: { rol: "admin" },
      }),
      headers: { "x-principal": "staff", "x-staff-member-id": randomUUID() },
    });
    assert.equal(claimed.status, 403);

    const staff = await insertStaff("staffmember", "staff");
    const owner = await insertStaff("ownermember", "owner");
    assert.deepEqual(await resolvePrincipal(t.db, userId("staffmember")), {
      kind: "staff",
      staffMemberId: staff.id,
      role: "staff",
      clerkUserId: userId("staffmember"),
    });
    assert.equal(((await resolvePrincipal(t.db, userId("ownermember"))) as Json)["role"], "owner");

    const staffSession = await call("GET", "/api/v1/admin/session", {
      bearer: token(userId("staffmember")),
    });
    assert.equal(staffSession.status, 200);
    assert.equal(staffSession.json["data"].role, "staff");
    assert.ok(!staffSession.json["data"].permissions.includes("staff:manage"));
    assert.ok(staffSession.json["data"].permissions.includes("bookings:manage"));

    const ownerSession = await call("GET", "/api/v1/admin/session", {
      bearer: token(userId("ownermember")),
    });
    assert.equal(ownerSession.status, 200);
    assert.deepEqual(ownerSession.json["data"].permissions, [...permissions].sort());
    await deactivate(owner.id, staff.id);
  });

  test("an unknown or inactive staff member has no admin access but keeps the customer account", async () => {
    identity.add("unknownstaff", "unknown-staff@example.be");
    assert.equal(
      (await call("GET", "/api/v1/admin/session", { bearer: token(userId("unknownstaff")) }))
        .status,
      403,
    );

    const former = await insertStaff("formerstaff", "owner", false);
    identity.add("formerstaff", "former-staff@example.be");
    const bearer = token(userId("formerstaff"));
    assert.equal((await call("GET", "/api/v1/admin/session", { bearer })).status, 403);
    const profile = await me(bearer);
    assert.equal(profile.status, 200);
    assert.equal(profile.json["data"].staffRole, null);
    assert.equal(
      ((await resolvePrincipal(t.db, userId("formerstaff"))) as Json)["kind"],
      "customer",
    );
  });

  test("the permission matrix: owner everything, staff only daily work", () => {
    assert.deepEqual([...rolePermissions.owner].sort(), [...permissions].sort());
    assert.deepEqual([...rolePermissions.staff].sort(), [
      "bookings:manage",
      "bookings:read",
      "customers:read",
      "enquiries:manage",
      "enquiries:read",
      "schedule:blocks:manage",
      "schedule:read",
    ]);
    for (const ownerOnly of [
      "catalog:manage",
      "durations:manage",
      "work_hours:manage",
      "settings:manage",
      "staff:manage",
      "audit:read",
    ] as const) {
      assert.equal(can("staff", ownerOnly), false, ownerOnly);
      assert.equal(can("owner", ownerOnly), true, ownerOnly);
    }
  });

  test("forbidden rights: 401 for guests, 403 for customers, users and too-low roles", async () => {
    const staffPrincipal: Principal = { kind: "staff", staffMemberId: randomUUID(), role: "staff" };
    const cases: [Principal, string][] = [
      [{ kind: "guest" }, "UNAUTHENTICATED"],
      [{ kind: "user", clerkUserId: userId("someone") }, "FORBIDDEN"],
      [{ kind: "customer", customerId: randomUUID(), clerkUserId: userId("someone") }, "FORBIDDEN"],
      [staffPrincipal, "FORBIDDEN"],
    ];
    for (const [principal, code] of cases) {
      assert.throws(
        () => authorize(principal, "catalog:manage"),
        (error: unknown) => error instanceof DomainError && error.code === code,
      );
    }
    assert.equal(authorize(staffPrincipal, "bookings:manage"), staffPrincipal);
    // The lifecycle service uses the same check: a customer cannot move a request.
    await expectDomain(
      changeStatus(
        t.db,
        { kind: "customer", customerId: randomUUID(), clerkUserId: userId("c") },
        {
          id: randomUUID(),
          expectedVersion: 1,
          to: "under_review",
        },
      ),
      "FORBIDDEN",
    );
  });

  test("no self-promotion: staff cannot manage staff, nobody changes their own role or access", async () => {
    const owner = await insertStaff("selfowner", "owner");
    const worker = await insertStaff("selfworker", "staff");
    const ownerPrincipal: Principal = { kind: "staff", staffMemberId: owner.id, role: "owner" };
    const workerPrincipal: Principal = { kind: "staff", staffMemberId: worker.id, role: "staff" };

    await expectDomain(
      updateStaffMember(t.db, workerPrincipal, {
        staffMemberId: worker.id,
        expectedVersion: worker.version,
        role: "owner",
      }),
      "FORBIDDEN",
    );
    identity.add("newcomer", "newcomer@example.be");
    await expectDomain(
      addStaffMember(t.db, identity, workerPrincipal, {
        clerkUserId: userId("newcomer"),
        displayName: "Nieuw",
        role: "owner",
      }),
      "FORBIDDEN",
    );
    await expectDomain(
      updateStaffMember(t.db, ownerPrincipal, {
        staffMemberId: owner.id,
        expectedVersion: owner.version,
        role: "staff",
      }),
      "SELF_CHANGE_FORBIDDEN",
    );
    await expectDomain(
      updateStaffMember(t.db, ownerPrincipal, {
        staffMemberId: owner.id,
        expectedVersion: owner.version,
        active: false,
      }),
      "SELF_CHANGE_FORBIDDEN",
    );
    // A forged principal claiming "owner" for a staff row is re-checked in the database.
    await expectDomain(
      updateStaffMember(
        t.db,
        { kind: "staff", staffMemberId: worker.id, role: "owner" },
        {
          staffMemberId: owner.id,
          expectedVersion: owner.version,
          active: false,
        },
      ),
      "FORBIDDEN",
    );
    const [stillWorker] = await t.db
      .select()
      .from(staffMembers)
      .where(eq(staffMembers.id, worker.id));
    assert.equal(stillWorker?.role, "staff");

    // The owner can promote and demote others, with audit; a stale principal is refused.
    const promoted = await updateStaffMember(t.db, ownerPrincipal, {
      staffMemberId: worker.id,
      expectedVersion: worker.version,
      role: "owner",
    });
    assert.equal(promoted.role, "owner");
    await expectDomain(
      updateStaffMember(t.db, ownerPrincipal, {
        staffMemberId: worker.id,
        expectedVersion: worker.version,
        role: "staff",
      }),
      "VERSION_CONFLICT",
    );
    const added = await addStaffMember(t.db, identity, ownerPrincipal, {
      clerkUserId: userId("newcomer"),
      displayName: "Nieuw",
      role: "staff",
    });
    await expectDomain(
      addStaffMember(t.db, identity, ownerPrincipal, {
        clerkUserId: userId("newcomer"),
        displayName: "Nieuw",
        role: "staff",
      }),
      "STAFF_EXISTS",
    );
    // The promoted owner deactivates the first owner; that principal then can no longer act.
    await updateStaffMember(
      t.db,
      { kind: "staff", staffMemberId: worker.id, role: "owner" },
      {
        staffMemberId: owner.id,
        expectedVersion: owner.version,
        active: false,
      },
    );
    await expectDomain(
      updateStaffMember(t.db, ownerPrincipal, {
        staffMemberId: added.id,
        expectedVersion: added.version,
        role: "owner",
      }),
      "FORBIDDEN",
    );
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entity, "staff_member"));
    assert.deepEqual(audits.map((row) => (row.after as Json)["change"]).sort(), [
      "staff_access",
      "staff_access",
      "staff_add",
    ]);
    await deactivate(owner.id, worker.id, added.id);
  });
});

describe("owner bootstrap", () => {
  test("only with a verified Clerk user, only while no active owner exists, never twice", async () => {
    await expectDomain(
      bootstrapOwner(t.db, null, { clerkUserId: userId("boss"), displayName: "Baas" }),
      "IDENTITY_UNAVAILABLE",
    );
    await expectDomain(
      bootstrapOwner(t.db, identity, { clerkUserId: userId("ghost"), displayName: "Baas" }),
      "UNKNOWN_CLERK_USER",
    );
    await expectDomain(
      bootstrapOwner(t.db, identity, { clerkUserId: "not-a-clerk-id", displayName: "Baas" }),
      "UNKNOWN_CLERK_USER",
    );
    identity.add("unverifiedboss", "unverified-boss@example.be", { primaryEmailVerified: false });
    await expectDomain(
      bootstrapOwner(t.db, identity, {
        clerkUserId: userId("unverifiedboss"),
        displayName: "Baas",
      }),
      "EMAIL_NOT_VERIFIED",
    );
    identity.add("lockedboss", "locked-boss@example.be", { disabled: true });
    await expectDomain(
      bootstrapOwner(t.db, identity, { clerkUserId: userId("lockedboss"), displayName: "Baas" }),
      "ACCOUNT_DISABLED",
    );
    const activeOwners = () =>
      t.pool.query(`SELECT id FROM app.staff_members WHERE role = 'owner' AND active`);
    assert.equal((await activeOwners()).rows.length, 0);

    // Two bootstraps at the same moment: exactly one owner.
    identity.add("boss", "boss@example.be");
    identity.add("rival", "rival@example.be");
    const results = await Promise.allSettled([
      bootstrapOwner(t.db, identity, { clerkUserId: userId("boss"), displayName: "Baas" }),
      bootstrapOwner(t.db, identity, { clerkUserId: userId("rival"), displayName: "Rivaal" }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const failure = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.equal((failure.reason as DomainError).code, "OWNER_EXISTS");
    const owners = await t.db
      .select()
      .from(staffMembers)
      .where(sql`${staffMembers.role} = 'owner' AND ${staffMembers.active}`);
    assert.equal(owners.length, 1);
    await expectDomain(
      bootstrapOwner(t.db, identity, { clerkUserId: userId("boss"), displayName: "Baas" }),
      "OWNER_EXISTS",
    );
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.entityId, owners[0]!.id));
    assert.deepEqual(audit?.after, {
      change: "owner_bootstrap",
      role: "owner",
      active: true,
      actor: "bootstrap-cli",
    });

    // A deactivated owner (no active owner left) can be restored, again only through the CLI path.
    await t.db
      .update(staffMembers)
      .set({ active: false })
      .where(eq(staffMembers.id, owners[0]!.id));
    const restored = await bootstrapOwner(t.db, identity, {
      clerkUserId: owners[0]!.clerkUserId,
      displayName: "Baas",
    });
    assert.equal(restored.created, false);
    assert.equal(restored.staffMember.active, true);
    await deactivate(...(await activeOwners()).rows.map((row) => row.id as string));
  });

  test("the CLI refuses without an exact --confirm and changes nothing", () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ["src/scripts/bootstrap-owner.ts", ...args], {
        encoding: "utf8",
        env: { PATH: process.env["PATH"] ?? "" },
      });
    const missing = run("--clerk-user-id", userId("boss"), "--display-name", "Baas");
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /--confirm must repeat/);
    const invalid = run(
      "--clerk-user-id",
      "admin@example.be",
      "--display-name",
      "Baas",
      "--confirm",
      "admin@example.be",
    );
    assert.equal(invalid.status, 2);
    assert.match(invalid.stderr, /Usage/);
  });
});

describe("customer identity and guest linking", () => {
  test("first sign-in creates a customer from the verified Clerk address and claims guest requests", async () => {
    const guestA = await book("Nieuwe.Klant@Example.be");
    const guestB = await book("nieuwe.klant@example.be");
    const other = await book("iemand-anders@example.be");
    assert.equal(guestA.status, 201);

    identity.add("newcustomer", "nieuwe.klant@example.be");
    const bearer = token(userId("newcustomer"));
    const first = await me(bearer);
    assert.equal(first.status, 200);
    assert.equal(first.json["data"].email, "nieuwe.klant@example.be");
    assert.equal(first.json["data"].emailVerified, true);
    assert.equal(first.json["data"].firstName, "Newcustomer");
    assert.equal(first.json["data"].phone, null);
    assert.deepEqual(first.json["data"].account, { outcome: "created", claimedRequests: 2 });
    assert.equal(first.json["data"].id, undefined);
    assert.equal(first.headers["cache-control"], "no-store");

    const again = await me(bearer);
    assert.deepEqual(again.json["data"].account, { outcome: "existing", claimedRequests: 0 });

    const list = await call("GET", "/api/v1/me/booking-requests", { bearer });
    assert.deepEqual(
      list.json["data"].map((r: Json) => r.reference).sort(),
      [guestA.json["data"].reference, guestB.json["data"].reference].sort(),
    );
    assert.equal(list.json["data"][0].id, undefined);
    const detail = await call(
      "GET",
      `/api/v1/me/booking-requests/${guestA.json["data"].reference}`,
      { bearer },
    );
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.json["data"].items.map((i: Json) => i.service).sort(), [
      "exterior",
      "interior",
      "seats",
    ]);
    assert.equal(
      (await call("GET", `/api/v1/me/booking-requests/${other.json["data"].reference}`, { bearer }))
        .status,
      404,
    );

    // Signed in, a new request is linked directly to the customer once the registration is done.
    const incomplete = await book("nieuwe.klant@example.be", bearer);
    assert.equal(incomplete.status, 409);
    assert.equal(incomplete.json["error"].code, "PROFILE_INCOMPLETE");
    await register(bearer);
    const signedIn = await book("nieuwe.klant@example.be", bearer);
    assert.equal(signedIn.status, 201);
    const [stored] = await t.db
      .select({ customerId: bookingRequests.customerId })
      .from(bookingRequests)
      .where(eq(bookingRequests.reference, signedIn.json["data"].reference));
    const [customer] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.clerkUserId, userId("newcustomer")));
    assert.equal(stored?.customerId, customer!.id);

    // The audit row names the outcome and request ids, not the e-mail address or names.
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.entityId, customer!.id));
    assert.equal((audit?.after as Json)["outcome"], "created");
    assert.ok(!JSON.stringify(audit?.after).includes("@"));
  });

  test("exactly one unlinked customer record with the verified address is linked", async () => {
    const [record] = await t.db
      .insert(customers)
      .values({
        firstName: "Bestaand",
        lastName: "Record",
        email: "bestaand@example.be",
        phone: "0470 11 11 11",
      })
      .returning();
    const guest = await book("BESTAAND@example.be");
    identity.add("existing", "bestaand@example.be", { firstName: "Andere", lastName: "Naam" });
    const response = await me(token(userId("existing")));
    assert.equal(response.status, 200);
    assert.deepEqual(response.json["data"].account, { outcome: "linked", claimedRequests: 1 });
    // Business data already on the record wins over the Clerk profile.
    assert.equal(response.json["data"].firstName, "Bestaand");
    assert.equal(response.json["data"].phone, "0470 11 11 11");
    const [linked] = await t.db.select().from(customers).where(eq(customers.id, record!.id));
    assert.equal(linked?.clerkUserId, userId("existing"));
    assert.notEqual(linked?.emailVerifiedAt, null);
    const [request] = await t.db
      .select({ customerId: bookingRequests.customerId })
      .from(bookingRequests)
      .where(eq(bookingRequests.reference, guest.json["data"].reference));
    assert.equal(request?.customerId, record!.id);
  });

  test("several matching records: no automatic link, nothing claimed", async () => {
    for (const lastName of ["Een", "Twee"]) {
      await t.db
        .insert(customers)
        .values({ firstName: "Dubbel", lastName, email: "dubbel@example.be", phone: null });
    }
    const guest = await book("dubbel@example.be");
    identity.add("duplicate", "dubbel@example.be");
    const response = await me(token(userId("duplicate")));
    assert.equal(response.status, 200);
    assert.deepEqual(response.json["data"].account, {
      outcome: "created_unlinked",
      claimedRequests: 0,
    });
    const unlinked = await t.pool.query(
      `SELECT count(*)::int AS n FROM app.customers WHERE email = 'dubbel@example.be' AND clerk_user_id IS NULL`,
    );
    assert.equal(unlinked.rows[0].n, 2);
    const [request] = await t.db
      .select({ customerId: bookingRequests.customerId })
      .from(bookingRequests)
      .where(eq(bookingRequests.reference, guest.json["data"].reference));
    assert.equal(request?.customerId, null);
    const [customer] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.clerkUserId, userId("duplicate")));
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.entityId, customer!.id));
    assert.equal((audit?.after as Json)["unlinkedCandidates"], 2);
  });

  test("an unverified e-mail address links nothing and creates nothing", async () => {
    const guest = await book("onbevestigd@example.be");
    identity.add("unverified", "onbevestigd@example.be", { primaryEmailVerified: false });
    identity.add("noemail", null);
    for (const name of ["unverified", "noemail"]) {
      const response = await me(token(userId(name)));
      assert.equal(response.status, 403, name);
      assert.equal(response.json["error"].code, "EMAIL_NOT_VERIFIED");
      assert.equal(
        (
          await t.db
            .select()
            .from(customers)
            .where(eq(customers.clerkUserId, userId(name)))
        ).length,
        0,
      );
    }
    const [request] = await t.db
      .select({ customerId: bookingRequests.customerId })
      .from(bookingRequests)
      .where(eq(bookingRequests.reference, guest.json["data"].reference));
    assert.equal(request?.customerId, null);
  });

  test("linking never uses name or phone", async () => {
    await t.db.insert(customers).values({
      firstName: "Naam",
      lastName: "Gelijk",
      email: "ander-adres@example.be",
      phone: "0470 22 22 22",
    });
    identity.add("samename", "eigen-adres@example.be", { firstName: "Naam", lastName: "Gelijk" });
    const response = await me(token(userId("samename")));
    assert.equal(response.json["data"].account.outcome, "created");
    const [untouched] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.email, "ander-adres@example.be"));
    assert.equal(untouched?.clerkUserId, null);
  });

  test("concurrent first sign-ins: one customer, one link, guest requests claimed once", async () => {
    await t.db.insert(customers).values({
      firstName: "Parallel",
      lastName: "Klant",
      email: "parallel@example.be",
      phone: null,
    });
    await book("parallel@example.be");
    await book("parallel@example.be");
    identity.add("parallel", "parallel@example.be");
    identity.add("parallelsecond", "parallel@example.be");
    const tokens = [
      ...Array.from({ length: 6 }, () => token(userId("parallel"))),
      ...Array.from({ length: 2 }, () => token(userId("parallelsecond"))),
    ];
    const responses = await Promise.all(tokens.map((bearer) => me(bearer)));
    assert.deepEqual(
      responses.map((r) => r.status),
      Array(8).fill(200),
    );
    const outcomes = responses.map((r) => r.json["data"].account.outcome).sort();
    assert.equal(outcomes.filter((o) => o !== "existing").length, 2);
    assert.ok(outcomes.includes("linked"));
    assert.ok(outcomes.includes("created"));
    const rows = await t.pool.query(
      `SELECT clerk_user_id FROM app.customers WHERE email = 'parallel@example.be' ORDER BY clerk_user_id`,
    );
    assert.deepEqual(
      rows.rows.map((r) => r.clerk_user_id),
      [userId("parallel"), userId("parallelsecond")],
    );
    const claimed = responses.reduce((sum, r) => sum + r.json["data"].account.claimedRequests, 0);
    assert.equal(claimed, 2);
    const owners = await t.pool.query(
      `SELECT count(DISTINCT customer_id)::int AS n FROM app.booking_requests WHERE lower(contact_email) = 'parallel@example.be'`,
    );
    assert.equal(owners.rows[0].n, 1);
  });

  test("a deleted, banned or unreachable Clerk account is handled safely", async () => {
    assert.equal((await me(token(userId("deletedinclerk")))).status, 401);
    identity.add("banned", "banned@example.be", { disabled: true });
    const banned = await me(token(userId("banned")));
    assert.equal(banned.status, 403);
    assert.equal(banned.json["error"].code, "ACCOUNT_DISABLED");
    identity.add("offline", "offline@example.be");
    identity.unavailable = true;
    const offline = await me(token(userId("offline")));
    assert.equal(offline.status, 503);
    assert.equal(offline.json["error"].code, "IDENTITY_UNAVAILABLE");
    assert.equal(offline.headers["retry-after"], "30");
    // Without a secret key the API cannot look users up, but linked customers keep working.
    await expectDomain(
      resolveCustomerAccount(t.db, null, { kind: "user", clerkUserId: userId("offline") }),
      "IDENTITY_UNAVAILABLE",
    );
  });

  test("a linked customer keeps working when Clerk is unreachable", async () => {
    // F4.10: GET /me checks the e-mail copy with Clerk; without Clerk the stored copy is used.
    identity.add("cached", "cached@example.be");
    const bearer = token(userId("cached"));
    await me(bearer);
    identity.unavailable = true;
    const again = await me(bearer);
    assert.equal(again.status, 200);
    assert.equal(again.json["data"].email, "cached@example.be");
    assert.equal(again.json["data"].emailSync, "unavailable");
    // Own requests need no Clerk lookup at all once linked.
    const calls = identity.calls;
    assert.equal((await call("GET", "/api/v1/me/booking-requests", { bearer })).status, 200);
    assert.equal(identity.calls, calls);
    identity.unavailable = false;
  });

  test("maps the Backend API user: only a verified primary address counts", () => {
    const base = {
      id: userId("map"),
      firstName: " Alex ",
      lastName: "",
      primaryEmailAddressId: "idn_2",
    };
    const mapped = toIdentityUser({
      ...base,
      emailAddresses: [
        { id: "idn_1", emailAddress: "other@example.be", verification: { status: "verified" } },
        { id: "idn_2", emailAddress: " Alex@Example.BE ", verification: { status: "unverified" } },
      ],
      banned: false,
      locked: false,
    });
    assert.deepEqual(mapped, {
      clerkUserId: userId("map"),
      firstName: "Alex",
      lastName: null,
      primaryEmail: "alex@example.be",
      primaryEmailVerified: false,
      disabled: false,
    });
    assert.equal(toIdentityUser({ ...base, emailAddresses: [], locked: true }).disabled, true);
  });
});

describe("customer API: own data only", () => {
  test("PATCH /me changes only allowed contact fields, with version check and audit", async () => {
    identity.add("patcher", "patcher@example.be");
    const bearer = token(userId("patcher"));
    const profile = await me(bearer);
    const version = profile.json["data"].version as number;

    const updated = await call("PATCH", "/api/v1/me", {
      bearer,
      payload: { firstName: "  Patrick ", phone: "+32 470 12 34 56", expectedVersion: version },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json["data"].firstName, "Patrick");
    assert.equal(updated.json["data"].phone, "+32 470 12 34 56");
    assert.equal(updated.json["data"].email, "patcher@example.be");

    const stale = await call("PATCH", "/api/v1/me", {
      bearer,
      payload: { lastName: "X", expectedVersion: version },
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.json["error"].code, "VERSION_CONFLICT");

    const invalid = await call("PATCH", "/api/v1/me", {
      bearer,
      payload: { phone: "bel me", expectedVersion: version + 1 },
    });
    assert.equal(invalid.status, 400);
    assert.ok(invalid.json["error"].fields.phone);

    for (const field of ["email", "customerId", "clerkUserId", "role", "staffRole", "id"]) {
      const smuggled = await call("PATCH", "/api/v1/me", {
        bearer,
        payload: { [field]: "x", expectedVersion: version + 1 },
      });
      assert.equal(smuggled.status, 400, field);
    }
    const empty = await call("PATCH", "/api/v1/me", {
      bearer,
      payload: { expectedVersion: version + 1 },
    });
    assert.equal(empty.status, 400);

    // F4.10: the gsm number is required; it can be changed but no longer cleared.
    const cleared = await call("PATCH", "/api/v1/me", {
      bearer,
      payload: { phone: null, expectedVersion: version + 1 },
    });
    assert.equal(cleared.status, 400);
    assert.ok(cleared.json["error"].fields.phone);

    const [customer] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.clerkUserId, userId("patcher")));
    const audits = await t.db
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(
        sql`${auditLog.entityId} = ${customer!.id} AND ${auditLog.after}->>'change' = 'profile'`,
      )
      .orderBy(auditLog.id);
    assert.deepEqual(
      audits.map((a) => (a.after as Json)["fields"]),
      [["firstName", "phone"]],
    );
    assert.ok(!JSON.stringify(audits).includes("Patrick"));
    assert.equal(
      (await call("PATCH", "/api/v1/me", { payload: { firstName: "X", expectedVersion: 1 } }))
        .status,
      401,
    );
  });

  test("customers cannot read another customer's requests", async () => {
    identity.add("ownera", "owner-a@example.be");
    identity.add("ownerb", "owner-b@example.be");
    const a = token(userId("ownera"));
    const b = token(userId("ownerb"));
    await me(a);
    await me(b);
    await register(a);
    const requestA = await book("owner-a@example.be", a);
    const reference = requestA.json["data"].reference as string;

    assert.equal(
      (await call("GET", `/api/v1/me/booking-requests/${reference}`, { bearer: a })).status,
      200,
    );
    const foreign = await call("GET", `/api/v1/me/booking-requests/${reference}`, { bearer: b });
    assert.equal(foreign.status, 404);
    assert.equal(foreign.json["error"].code, "NOT_FOUND");
    const listB = await call("GET", "/api/v1/me/booking-requests", { bearer: b });
    assert.deepEqual(listB.json["data"], []);
    // No id, customer id or e-mail in the URL or query changes whose data is returned.
    const [customerA] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.clerkUserId, userId("ownera")));
    const tricks = await call(
      "GET",
      `/api/v1/me/booking-requests?customerId=${customerA!.id}&email=owner-a@example.be`,
      { bearer: b },
    );
    assert.deepEqual(tricks.json["data"], []);
    assert.equal(
      (await call("GET", "/api/v1/me/booking-requests/not-a-reference", { bearer: b })).status,
      400,
    );
    const profileB = await me(b);
    assert.equal(profileB.json["data"].email, "owner-b@example.be");
  });
});

describe("configuration", () => {
  const pem = jwtKey.trim();
  const clerk = { CLERK_JWT_KEY: pem, CLERK_ISSUER: ISSUER, CLERK_AUTHORIZED_PARTIES: PARTY };

  test("Clerk settings: all or nothing, no wildcard, https in production, escaped PEM accepted", () => {
    assert.equal(authConfig(readEnv({})).verifier, null);
    assert.deepEqual(authConfig(readEnv(clerk)).verifier, {
      jwtKey: pem,
      issuer: ISSUER,
      authorizedParties: [PARTY],
      audience: [],
    });
    const escaped = readEnv({ ...clerk, CLERK_JWT_KEY: pem.replace(/\n/g, "\\n") });
    assert.equal(escaped.CLERK_JWT_KEY, pem);
    assert.throws(
      () => readEnv({ CLERK_JWT_KEY: pem }),
      /CLERK_ISSUER.*CLERK_AUTHORIZED_PARTIES|CLERK_AUTHORIZED_PARTIES/,
    );
    assert.throws(
      () => readEnv({ ...clerk, CLERK_AUTHORIZED_PARTIES: "*" }),
      /CLERK_AUTHORIZED_PARTIES/,
    );
    assert.throws(() => readEnv({ ...clerk, NODE_ENV: "production" }), /https:\/\/ in production/);
    assert.throws(
      () => readEnv({ ...clerk, CLERK_ISSUER: "http://clerk.example" }),
      /CLERK_ISSUER/,
    );
    assert.throws(() => readEnv({ ...clerk, CLERK_JWT_KEY: "sk_test_abc" }), /CLERK_JWT_KEY/);
    assert.throws(() => readEnv({ CLERK_SECRET_KEY: "pk_test_abc" }), /CLERK_SECRET_KEY/);
  });

  test("the start-up description never contains a Clerk value", () => {
    const secret = `sk_test_${randomBytes(16).toString("hex")}`;
    const described = JSON.stringify(describeEnv(readEnv({ ...clerk, CLERK_SECRET_KEY: secret })));
    assert.ok(!described.includes(secret));
    assert.ok(!described.includes("BEGIN PUBLIC KEY"));
    assert.match(described, /"clerkAuth":"configured"/);
    assert.match(described, /development instance/);
  });
});
