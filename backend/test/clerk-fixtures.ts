/**
 * Test fixtures for authenticated API tests (F3.2): real RS256 session tokens in Clerk's format,
 * signed with a key generated per run and verified by the official `verifyToken` of
 * @clerk/backend; an in-memory stand-in for Clerk's Backend API; and an app that runs as a fresh
 * least-privilege role on a temporary, migrated and seeded database. Nothing here talks to Clerk.
 */
import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { LocalMediaStorage, type MediaStorage } from "../src/media/storage.ts";
import type { FastifyInstance } from "fastify";
import { buildApp, type BuildAppOptions } from "../src/app.ts";
import { createClerkVerifier } from "../src/auth/clerk-verifier.ts";
import {
  IdentityUnavailableError,
  type IdentityProvider,
  type IdentityUser,
} from "../src/auth/identity.ts";
import { createDatabase } from "../src/db/client.ts";
import { grantApplicationRole } from "../src/db/migrate.ts";
import { adminUrl, createTestDatabase, withDatabase } from "./helpers.ts";

export const ISSUER = "https://clerk.autowascenter.test";
export const PARTY = "http://localhost:3100";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const foreignKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwtKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

let sessions = 0;
export const userId = (name: string) => `user_${name.padEnd(12, "0")}`;

/** A Clerk-format session token for `sub`. */
export function token(
  sub: string,
  options: { key?: KeyObject; claims?: Record<string, unknown> } = {},
) {
  const now = Math.floor(Date.now() / 1000);
  sessions += 1;
  const header = { alg: "RS256", typ: "JWT", kid: "ins_test", cat: "cl_B7d4PD111AAA" };
  const payload = {
    azp: PARTY,
    exp: now + 300,
    iat: now - 5,
    nbf: now - 5,
    iss: ISSUER,
    sid: `sess_${String(sessions).padStart(12, "0")}`,
    sub,
    v: 2,
    ...options.claims,
  };
  const data = `${b64(header)}.${b64(payload)}`;
  const signature = createSign("RSA-SHA256")
    .update(data)
    .sign(options.key ?? keys.privateKey)
    .toString("base64url");
  return `${data}.${signature}`;
}

/** In-memory stand-in for Clerk's Backend API (users.getUser). */
export class FakeIdentity implements IdentityProvider {
  users = new Map<string, IdentityUser>();
  unavailable = false;
  add(name: string, email: string | null, options: Partial<IdentityUser> = {}) {
    const id = userId(name);
    this.users.set(id, {
      clerkUserId: id,
      firstName: name,
      lastName: "Voorbeeld",
      primaryEmail: email,
      primaryEmailVerified: email !== null,
      disabled: false,
      ...options,
    });
    return id;
  }
  async getUser(clerkUserId: string) {
    if (this.unavailable) throw new IdentityUnavailableError("network");
    return this.users.get(clerkUserId) ?? null;
  }
}

const generous = {
  default: { max: 100_000, timeWindow: "1 minute" },
  quotes: { max: 100_000, timeWindow: "1 minute" },
  postcodeLookup: { max: 100_000, timeWindow: "1 minute" },
  bookingRequests: { max: 100_000, timeWindow: "1 minute" },
  enquiries: { max: 100_000, timeWindow: "1 minute" },
  mediaUploads: { max: 100_000, timeWindow: "1 minute" },
  mediaFiles: { max: 100_000, timeWindow: "1 minute" },
  availability: { max: 100_000, timeWindow: "1 minute" },
};

// Response bodies are arbitrary JSON; every assertion checks concrete values.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;

/**
 * A temporary database, a least-privilege API role and an app with Clerk verification on. F4.11:
 * also a temporary media folder (removed on close) unless another storage is given.
 */
export async function createAuthenticatedApi(options: { media?: MediaStorage | null } = {}) {
  const t = await createTestDatabase();
  const mediaRoot = await mkdtemp(join(tmpdir(), "aw-media-"));
  let media: MediaStorage | null;
  if (options.media !== undefined) media = options.media;
  else {
    const local = new LocalMediaStorage(mediaRoot);
    await local.init();
    media = local;
  }
  const role = `aw_test_admin_${randomBytes(4).toString("hex")}`;
  const password = randomBytes(18).toString("hex");
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  await admin.end();
  await grantApplicationRole(t.pool, role);
  const appDb = createDatabase(withDatabase(adminUrl(), t.name, { user: role, password }), {
    max: 10,
  });
  const identity = new FakeIdentity();
  const config: BuildAppOptions["config"] = {
    logLevel: "silent",
    corsOrigins: [PARTY],
    trustProxy: false,
    abuse: { bookingRequestsPerDay: 100_000 },
  };
  const app: FastifyInstance = await buildApp({
    config,
    database: appDb,
    logger: false,
    rateLimits: generous,
    media,
    auth: {
      verifier: createClerkVerifier({ jwtKey, issuer: ISSUER, authorizedParties: [PARTY] }),
      identity,
    },
  });

  async function call(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    url: string,
    bearer?: string | null,
    payload?: unknown,
  ) {
    const response = await app.inject({
      method,
      url,
      headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
      ...(payload !== undefined ? { payload: payload as string } : {}),
    });
    const json = (response.body ? JSON.parse(response.body) : null) as Json;
    return { status: response.statusCode, json, headers: response.headers };
  }

  return {
    t,
    app,
    appDb,
    identity,
    call,
    /** The API's database role (tests revoke a right to provoke a database error). */
    role,
    mediaRoot,
    async close() {
      await app.close();
      await rm(mediaRoot, { recursive: true, force: true });
      await appDb.close();
      await t.pool.query(`DROP OWNED BY ${role}`);
      const cleanup = new pg.Client({ connectionString: adminUrl() });
      await cleanup.connect();
      await cleanup.query(`DROP ROLE IF EXISTS ${role}`);
      await cleanup.end();
      await t.drop();
    },
  };
}

/** The instant of a wall-clock time in Europe/Brussels. */
export function brussels(date: string, time: string): Date {
  const guess = new Date(`${date}T${time}:00Z`);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Brussels",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(guess)
      .map((x) => [x.type, x.value]),
  );
  const asLocal = Date.parse(
    `${p["year"]}-${p["month"]}-${p["day"]}T${p["hour"]}:${p["minute"]}:00Z`,
  );
  return new Date(guess.getTime() - (asLocal - guess.getTime()));
}

/** Calendar date `days` from today (UTC date arithmetic, good enough for test days). */
export const dayAhead = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
