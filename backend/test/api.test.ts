/**
 * HTTP tests of the Fastify app with app.inject() (no permanent server). The app runs as a
 * freshly created least-privilege role on a temporary, migrated and seeded database, exactly
 * like the API container runs as aw_new_app.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { buildApp, type BuildAppOptions } from "../src/app.ts";
import { createDatabase } from "../src/db/client.ts";
import { grantApplicationRole } from "../src/db/migrate.ts";
import {
  blockedPeriods,
  bookingRequests,
  detailingWorkHours,
  enquiries,
  postcodeZoneRules,
  serviceDurations,
  serviceOffers,
  services,
  vehicleCategories,
} from "../src/db/schema/index.ts";
import { registerShutdown } from "../src/server.ts";
import { describeEnv, readEnv, serverConfig } from "../src/config/env.ts";
import { adminUrl, createTestDatabase, tomorrow, withDatabase } from "./helpers.ts";
import { issueFormToken } from "../src/http/abuse.ts";
import { configurePlanning, localStart, localToday, slotSequence } from "./planning.ts";
import { addCalendarDays } from "../../packages/domain/src/index.ts";

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let appDb: ReturnType<typeof createDatabase>;
let app: FastifyInstance;
let role: string;
let password: string;

const config: BuildAppOptions["config"] = {
  logLevel: "silent",
  corsOrigins: ["http://127.0.0.1:3100"],
  trustProxy: false,
  // The daily limit has its own tests below; the shared app must not run into it.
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
  role = `aw_test_api_${randomBytes(4).toString("hex")}`;
  password = randomBytes(18).toString("hex");
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  await admin.end();
  await grantApplicationRole(t.pool, role);
  appDb = createDatabase(withDatabase(adminUrl(), t.name, { user: role, password }), { max: 5 });
  app = await buildApp({ config, database: appDb, logger: false, rateLimits: generous });
});

after(async () => {
  await app?.close();
  await appDb?.close();
  await t?.pool.query(`DROP OWNED BY ${role}`);
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`DROP ROLE IF EXISTS ${role}`);
  await admin.end();
  await t?.drop();
});

// Response bodies are arbitrary JSON; every assertion checks the concrete values.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
async function call(
  method: "GET" | "POST" | "OPTIONS",
  url: string,
  payload?: unknown,
  headers: Record<string, string> = {},
  target: FastifyInstance = app,
) {
  const response = await target.inject({
    method,
    url,
    headers,
    ...(payload !== undefined ? { payload: payload as string } : {}),
  });
  const json = (response.body ? JSON.parse(response.body) : null) as Json;
  return { status: response.statusCode, json, headers: response.headers };
}

const count = async (
  table: "booking_requests" | "enquiries" | "booking_request_items" | "booking_status_events",
) => (await t.pool.query(`SELECT count(*)::int AS n FROM app.${table}`)).rows[0].n as number;

let sequence = 0;
/** F4.16: every request gets a free start time of its own (one per day, see test/planning.ts). */
const nextSlot = slotSequence(2);
/**
 * A valid on-site request with a chosen start time; each call uses another e-mail and another slot,
 * so duplicate detection and slot conflicts do not interfere.
 */
function bookingBody(overrides: Json = {}): Json {
  sequence += 1;
  return {
    location: "on_site",
    address: { postcode: "9000", street: "Voorbeeldstraat 1", city: "Gent" },
    coveredGarage: null,
    vehicle: { category: "suv", makeModel: "Voorbeeldmerk X3" },
    services: ["interior", "exterior", "seats"],
    slot: { startAt: nextSlot() },
    customer: {
      firstName: "Alex",
      lastName: "Voorbeeld",
      email: `alex+${sequence}@example.be`,
      phone: "0470 00 00 00",
    },
    notes: "Hondenharen op de achterbank.",
    expectedTotalCents: 39700,
    ...overrides,
  };
}
const key = () => ({ "idempotency-key": randomUUID() });
/**
 * Test fixture: work hours, a slot interval and 30 minutes per service, configured before the
 * first booking (the catalogue tests above run on the unconfigured seed, like a new installation).
 */
let planned = false;
async function book(body: Json, headers: Record<string, string> = key()) {
  if (!planned) {
    await configurePlanning(t.pool);
    planned = true;
  }
  return call("POST", "/api/v1/booking-requests", body, headers);
}
const quote = (body: Json) => call("POST", "/api/v1/quotes", body);

describe("server", () => {
  test("configuration: validated, empty means unset, secrets never described", () => {
    const signing = { REQUEST_SIGNING_SECRET: "s".repeat(32) };
    const config = serverConfig(
      readEnv({
        ...signing,
        NODE_ENV: "production",
        CORS_ORIGIN: "",
        TRUST_PROXY: "",
        PORT: "3001",
      }),
    );
    // F2.4: production refuses to start without the signing secret, and never describes it.
    assert.throws(
      () => serverConfig(readEnv({ NODE_ENV: "production" })),
      /REQUEST_SIGNING_SECRET/,
    );
    // Migrations and the seed read the same environment without needing the API secret.
    assert.equal(readEnv({ NODE_ENV: "production" }).REQUEST_SIGNING_SECRET, undefined);
    assert.throws(() => readEnv({ REQUEST_SIGNING_SECRET: "too-short" }), /32 characters/);
    assert.deepEqual(config.abuse, {
      signingSecret: "s".repeat(32),
      bookingRequestsPerDay: 20,
      minFillSeconds: 3,
      timingAction: "log",
      formTokenMaxAgeSeconds: 86400,
    });
    assert.doesNotMatch(JSON.stringify(describeEnv(readEnv(signing))), /ssssssss/);
    assert.deepEqual(config.corsOrigins, []);
    assert.equal(config.trustProxy, false);
    assert.deepEqual(
      serverConfig(readEnv({ CORS_ORIGIN: "https://a.example, http://127.0.0.1:3100" }))
        .corsOrigins,
      ["https://a.example", "http://127.0.0.1:3100"],
    );
    assert.throws(
      () => readEnv({ ...signing, NODE_ENV: "production", CORS_ORIGIN: "*" }),
      /not allowed in production/,
    );
    assert.throws(() => readEnv({ TRUST_PROXY: "true" }), /IP addresses/);
    assert.throws(() => readEnv({ PORT: "99999" }), /PORT/);
    const secret = "postgres://aw_new_app:very-secret@db:5432/x";
    assert.throws(
      () => readEnv({ DATABASE_URL: "mysql://x:very-secret@db/x" }),
      (error: Error) => !error.message.includes("very-secret"),
    );
    assert.doesNotMatch(
      JSON.stringify(describeEnv(readEnv({ DATABASE_URL: secret }))),
      /very-secret/,
    );
  });

  test("starts on a random port, answers, and closes cleanly", async () => {
    const handle = createDatabase(withDatabase(adminUrl(), t.name, { user: role, password }), {
      max: 2,
    });
    const server = await buildApp({ config, database: handle, logger: false });
    await server.listen({ host: "127.0.0.1", port: 0 });
    const address = server.server.address();
    assert.ok(address && typeof address === "object");
    const live = await fetch(`http://127.0.0.1:${address.port}/health/live`);
    assert.equal(live.status, 200);
    assert.deepEqual(await live.json(), { status: "ok" });
    const ready = await fetch(`http://127.0.0.1:${address.port}/health/ready`);
    assert.equal(ready.status, 200);
    await server.close();
    await handle.close();
  });

  test("graceful shutdown on SIGTERM closes the app and its database pool", async () => {
    const server = await buildApp({
      config,
      databaseUrl: withDatabase(adminUrl(), t.name, { user: role, password }),
      logger: false,
    });
    await server.ready();
    const signals = new EventEmitter();
    const exits: number[] = [];
    let resolveExit: () => void = () => {};
    const exited = new Promise<void>((resolve) => (resolveExit = resolve));
    registerShutdown(server, signals as unknown as NodeJS.Process, (code) => {
      exits.push(code);
      resolveExit();
    });
    signals.emit("SIGTERM");
    await exited;
    assert.deepEqual(exits, [0]);
    assert.equal((server.pool as unknown as { ended: boolean }).ended, true);
  });

  test("health: live without database, ready with database, 503 without leaking details", async () => {
    assert.deepEqual((await call("GET", "/health/live")).json, { status: "ok" });
    const ready = await call("GET", "/health/ready");
    assert.equal(ready.status, 200);
    assert.deepEqual(ready.json, { status: "ok", checks: { database: "ok" } });
    assert.equal(ready.headers["cache-control"], "no-store");

    const down = await buildApp({
      config,
      databaseUrl: "postgres://nobody:secret-value@127.0.0.1:1/nothing",
      logger: false,
    });
    const notReady = await call("GET", "/health/ready", undefined, {}, down);
    assert.equal(notReady.status, 503);
    assert.deepEqual(notReady.json, { status: "unavailable", checks: { database: "unavailable" } });
    assert.deepEqual((await call("GET", "/health/live", undefined, {}, down)).json, {
      status: "ok",
    });
    const catalog = await call("GET", "/api/v1/catalog", undefined, {}, down);
    assert.equal(catalog.status, 503);
    assert.equal(catalog.json["error"].code, "SERVICE_UNAVAILABLE");
    assert.doesNotMatch(
      JSON.stringify(catalog.json),
      /secret-value|127\.0\.0\.1|ECONNREFUSED|nobody/,
    );
    await down.close();
  });

  test("request id, security headers and safe errors", async () => {
    const response = await call("GET", "/api/v1/travel-zones");
    assert.match(String(response.headers["x-request-id"]), /^[0-9a-f-]{36}$/);
    assert.equal(response.headers["x-content-type-options"], "nosniff");
    assert.equal(response.headers["referrer-policy"], "no-referrer");
    assert.equal(response.headers["cross-origin-resource-policy"], "same-origin");
    assert.match(String(response.headers["content-security-policy"]), /default-src 'none'/);
    assert.equal(response.headers["x-powered-by"], undefined);

    const echoed = await call("GET", "/health/live", undefined, {
      "x-request-id": "caddy-req-12345",
    });
    assert.equal(echoed.headers["x-request-id"], "caddy-req-12345");
    const replaced = await call("GET", "/health/live", undefined, { "x-request-id": "<script>" });
    assert.notEqual(replaced.headers["x-request-id"], "<script>");

    const missing = await call("GET", "/api/v1/does-not-exist");
    assert.equal(missing.status, 404);
    assert.equal(missing.json["error"].code, "NOT_FOUND");
    assert.equal(missing.json["error"].requestId, missing.headers["x-request-id"]);

    const badJson = await app.inject({
      method: "POST",
      url: "/api/v1/quotes",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    assert.equal(badJson.statusCode, 400);
    assert.equal(JSON.parse(badJson.body).error.code, "VALIDATION_ERROR");
    const tooLarge = await call("POST", "/api/v1/quotes", { padding: "x".repeat(40_000) });
    assert.equal(tooLarge.status, 413);
    assert.equal(tooLarge.json["error"].code, "PAYLOAD_TOO_LARGE");
    const wrongType = await app.inject({
      method: "POST",
      url: "/api/v1/quotes",
      headers: { "content-type": "text/plain" },
      payload: "hello",
    });
    assert.equal(wrongType.statusCode, 415);
  });

  test("CORS only for allowlisted origins", async () => {
    const allowed = await call("GET", "/api/v1/travel-zones", undefined, {
      origin: "http://127.0.0.1:3100",
    });
    assert.equal(allowed.headers["access-control-allow-origin"], "http://127.0.0.1:3100");
    const denied = await call("GET", "/api/v1/travel-zones", undefined, {
      origin: "https://evil.example",
    });
    assert.equal(denied.headers["access-control-allow-origin"], undefined);
    const preflight = await call("OPTIONS", "/api/v1/booking-requests", undefined, {
      origin: "http://127.0.0.1:3100",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type,idempotency-key",
    });
    assert.equal(preflight.status, 204);
    assert.match(String(preflight.headers["access-control-allow-headers"]), /Idempotency-Key/);
  });

  test("customer and admin endpoints require authentication, unknown admin paths too (F3.2)", async () => {
    for (const url of [
      "/api/v1/me",
      "/api/v1/me/booking-requests",
      "/api/v1/admin/session",
      "/api/v1/admin/booking-requests",
      "/api/v1/admin/prices",
      "/api/v1/admin/does-not-exist",
    ]) {
      const response = await call("GET", url);
      assert.equal(response.status, 401, url);
      assert.equal(response.json["error"].code, "UNAUTHENTICATED", url);
    }
  });
});

describe("public catalogue", () => {
  test("full catalogue for the wizard, with cache headers and ETag", async () => {
    const response = await call("GET", "/api/v1/catalog");
    assert.equal(response.status, 200);
    const data = response.json["data"];
    assert.equal(data.vehicleCategories.length, 4);
    assert.equal(data.serviceCategories.length, 5);
    assert.equal(data.services.length, 14);
    assert.equal(data.prices.length, 112);
    assert.equal(data.travelZones.length, 5);
    assert.equal(data.onSiteMinimumCents, 15000);
    assert.equal(data.vatIncluded, true);
    assert.match(data.catalogVersion, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(response.headers["cache-control"], "public, max-age=30");
    const etag = String(response.headers["etag"]);
    const notModified = await app.inject({
      method: "GET",
      url: "/api/v1/catalog",
      headers: { "if-none-match": etag },
    });
    assert.equal(notModified.statusCode, 304);
  });

  test("vehicle categories, service categories, services and prices", async () => {
    const vehicles = (await call("GET", "/api/v1/vehicle-categories")).json["data"];
    assert.deepEqual(
      vehicles.map((v: Json) => v["slug"]),
      ["compact", "suv", "large", "camper"],
    );
    const categories = (await call("GET", "/api/v1/service-categories")).json["data"];
    assert.deepEqual(
      categories.map((c: Json) => c["slug"]),
      ["interieur", "exterieur", "extra", "polijsten", "coating"],
    );
    const coating = (await call("GET", "/api/v1/services?category=coating")).json["data"];
    assert.deepEqual(
      coating.map((s: Json) => s["slug"]),
      ["polish-1-coat", "polish-2-coat", "polish-3-coat", "wheels", "glass"],
    );
    assert.ok(coating.every((s: Json) => s["requiresCoveredGarageOnSite"] === true));

    const suvOnSite = (await call("GET", "/api/v1/prices?vehicle=suv&location=on_site")).json[
      "data"
    ];
    assert.equal(suvOnSite.length, 14);
    assert.deepEqual(
      suvOnSite.find((p: Json) => p["service"] === "interior"),
      {
        service: "interior",
        vehicle: "suv",
        location: "on_site",
        available: true,
        priceKind: "exact",
        amountCents: 19900,
      },
    );
    assert.deepEqual(
      suvOnSite.find((p: Json) => p["service"] === "residue"),
      {
        service: "residue",
        vehicle: "suv",
        location: "on_site",
        available: true,
        priceKind: "on_request",
        amountCents: null,
      },
    );
    const camper = (await call("GET", "/api/v1/prices?vehicle=camper")).json["data"];
    assert.ok(
      camper.every((p: Json) => p["priceKind"] === "on_request" && p["amountCents"] === null),
    );
    assert.equal((await call("GET", "/api/v1/prices?location=garage")).status, 400);
    assert.equal((await call("GET", "/api/v1/prices?unknown=1")).status, 400);

    // Hidden services and inactive vehicles disappear from the public views.
    await t.db.update(services).set({ visible: false }).where(eq(services.slug, "odour"));
    await t.db
      .update(vehicleCategories)
      .set({ active: false })
      .where(eq(vehicleCategories.slug, "camper"));
    const visible = (await call("GET", "/api/v1/services")).json["data"];
    assert.equal(visible.length, 13);
    assert.equal((await call("GET", "/api/v1/prices")).json["data"].length, 13 * 3 * 2);
    await t.db.update(services).set({ visible: true }).where(eq(services.slug, "odour"));
    await t.db
      .update(vehicleCategories)
      .set({ active: true })
      .where(eq(vehicleCategories.slug, "camper"));
  });

  test("combination rules, locations, travel zones and opening hours", async () => {
    const rules = (await call("GET", "/api/v1/combination-rules")).json["data"];
    assert.deepEqual(rules.exclusiveGroups[0].services, [
      "polish-1",
      "polish-1-coat",
      "polish-2",
      "polish-2-coat",
      "polish-3",
      "polish-3-coat",
    ]);
    assert.deepEqual(rules.extrasRequireMainServiceOnSite.services, [
      "seats",
      "engine",
      "odour",
      "residue",
    ]);
    assert.equal(rules.onSiteMinimum.minimumCents, 15000);
    assert.equal(rules.onSiteMinimum.includesTravelFee, false);

    const locations = (await call("GET", "/api/v1/locations")).json["data"];
    assert.equal(locations[0].type, "detailcenter");
    assert.equal(locations[0].address.postcode, "9100");
    assert.equal(locations[0].travelFeeCents, 0);
    assert.equal(locations[1].type, "on_site");
    assert.equal(locations[1].minimumCents, 15000);

    const zones = (await call("GET", "/api/v1/travel-zones")).json["data"];
    assert.deepEqual(
      zones.map((z: Json) => [z["slug"], z["feeCents"]]),
      [
        ["local", 0],
        ["waasland", 1500],
        ["cities", 3000],
        ["central", 4500],
        ["coast", 6000],
      ],
    );

    const future = tomorrow(new Date(Date.now() + 30 * 86400000));
    await t.db.insert(blockedPeriods).values([
      { startsOn: future, endsOn: future, reason: "Interne opleiding" },
      {
        startsOn: future,
        endsOn: future,
        startTime: "10:00",
        endTime: "11:00",
        reason: "Levering",
      },
    ]);
    const hours = (await call("GET", "/api/v1/opening-hours")).json["data"];
    assert.equal(hours.weekly.length, 7);
    assert.deepEqual(hours.weekly[0], {
      weekday: 1,
      day: "maandag",
      closed: false,
      opensAt: "09:00",
      closesAt: "19:00",
    });
    assert.deepEqual(hours.weekly[6], {
      weekday: 7,
      day: "zondag",
      closed: false,
      opensAt: "09:00",
      closesAt: "18:00",
    });
    assert.deepEqual(hours.detailingWorkHours, []);
    assert.deepEqual(
      hours.closedDays,
      [{ startsOn: future, endsOn: future }],
      "only full days, never the reason",
    );
    assert.doesNotMatch(JSON.stringify(hours), /opleiding|Levering/i);
    await t.db.delete(blockedPeriods);
  });
});

describe("postcode lookup", () => {
  test("every travel zone, unknown postcodes and invalid input", async () => {
    const expectations: [string, string | null, number | null][] = [
      ["9100", "local", 0],
      ["9120", "waasland", 1500],
      ["9200", "cities", 3000],
      ["9000", "cities", 3000],
      ["2000", "cities", 3000],
      ["1000", "central", 4500],
      ["3000", "central", 4500],
      ["8400", "coast", 6000],
      ["4000", null, null],
      ["9999", null, null],
    ];
    for (const [postcode, zone, fee] of expectations) {
      const { status, json } = await call(
        "GET",
        `/api/v1/travel-zones/lookup?postcode=${postcode}`,
      );
      assert.equal(status, 200);
      assert.equal(json["data"].zone?.slug ?? null, zone, postcode);
      assert.equal(json["data"].zone?.feeCents ?? null, fee, postcode);
      assert.equal(json["data"].inServiceArea, zone !== null);
      assert.deepEqual(json["data"].locations.detailcenter, { available: true, travelFeeCents: 0 });
      assert.equal(json["data"].locations.onSite.available, zone !== null);
    }
    for (const bad of ["910", "91000", "abcd", ""]) {
      const response = await call("GET", `/api/v1/travel-zones/lookup?postcode=${bad}`);
      assert.equal(response.status, 400, bad);
      assert.equal(response.json["error"].code, "INVALID_POSTCODE");
    }
  });

  test("disabled postcode rules are ignored", async () => {
    await t.db
      .update(postcodeZoneRules)
      .set({ active: false })
      .where(and(eq(postcodeZoneRules.postcodeFrom, 9100), eq(postcodeZoneRules.priority, 20)));
    const fallback = await call("GET", "/api/v1/travel-zones/lookup?postcode=9100");
    assert.equal(fallback.json["data"].zone.slug, "waasland", "the next active rule decides");
    await t.db
      .update(postcodeZoneRules)
      .set({ active: false })
      .where(eq(postcodeZoneRules.postcodeFrom, 9100));
    const none = await call("GET", "/api/v1/travel-zones/lookup?postcode=9100");
    assert.equal(none.json["data"].zone, null);
    await t.db
      .update(postcodeZoneRules)
      .set({ active: true })
      .where(eq(postcodeZoneRules.postcodeFrom, 9100));
    assert.equal(
      (await call("GET", "/api/v1/travel-zones/lookup?postcode=9100")).json["data"].zone.slug,
      "local",
    );
  });
});

describe("price calculation", () => {
  test("exact prices with travel fee, VAT included", async () => {
    const { status, json } = await quote({
      location: "on_site",
      postcode: "9000",
      vehicle: "suv",
      services: ["interior", "exterior", "seats"],
    });
    assert.equal(status, 200);
    const q = json["data"];
    assert.deepEqual(
      q.lines.map((l: Json) => [l["service"], l["priceKind"], l["amountCents"]]),
      [
        ["interior", "exact", 19900],
        ["exterior", "exact", 8900],
        ["seats", "exact", 7900],
      ],
    );
    assert.equal(q.servicesSubtotalCents, 36700);
    assert.equal(q.travelFeeCents, 3000);
    assert.equal(q.totalCents, 39700);
    assert.equal(q.priceKind, "exact");
    assert.deepEqual(q.minimum, {
      applies: true,
      minimumCents: 15000,
      met: true,
      shortfallCents: 0,
    });
    assert.deepEqual(q.violations, []);
    assert.deepEqual(q.duration, {
      totalMinutes: null,
      configured: false,
      missingServices: ["interior", "exterior", "seats"],
    });
  });

  test("from prices, prices on request and the Detailcenter without travel", async () => {
    const from = (
      await quote({ location: "detailcenter", vehicle: "compact", services: ["polish-1"] })
    ).json["data"];
    assert.equal(from.priceKind, "from");
    assert.equal(from.totalCents, 29900);
    assert.equal(from.travelFeeCents, 0);
    assert.equal(from.minimum.applies, false);

    const residue = (
      await quote({
        location: "detailcenter",
        vehicle: "compact",
        services: ["interior", "residue"],
      })
    ).json["data"];
    assert.equal(residue.priceKind, "on_request");
    assert.equal(residue.totalCents, null);
    assert.equal(residue.lines[1].amountCents, null);

    const camper = (
      await quote({
        location: "on_site",
        postcode: "9100",
        vehicle: "camper",
        services: ["interior"],
      })
    ).json["data"];
    assert.equal(camper.priceKind, "on_request");
    assert.equal(camper.totalCents, null);
    assert.equal(camper.minimum.met, null, "the minimum cannot be judged on a price on request");
  });

  test("minimum service amount on location, travel fee excluded", async () => {
    const short = (
      await quote({
        location: "on_site",
        postcode: "9120",
        vehicle: "compact",
        services: ["exterior"],
      })
    ).json["data"];
    assert.equal(short.servicesSubtotalCents, 8900);
    assert.equal(short.travelFeeCents, 1500);
    assert.equal(short.totalCents, 10400);
    assert.deepEqual(short.minimum, {
      applies: true,
      minimumCents: 15000,
      met: false,
      shortfallCents: 6100,
    });
    assert.equal(short.violations[0].code, "MINIMUM_NOT_MET");
    assert.equal(short.violations[0].shortfallCents, 6100);
    assert.match(short.violations[0].message, /€150 .* €61/);
    const met = (
      await quote({
        location: "on_site",
        postcode: "9120",
        vehicle: "compact",
        services: ["interior"],
      })
    ).json["data"];
    assert.equal(met.minimum.met, true);
    const centre = (
      await quote({ location: "detailcenter", vehicle: "compact", services: ["exterior"] })
    ).json["data"];
    assert.equal(centre.minimum.applies, false);
    assert.deepEqual(centre.violations, []);
  });

  test("all travel zones change only the travel fee", async () => {
    for (const [postcode, fee] of [
      ["9100", 0],
      ["9160", 1500],
      ["2800", 3000],
      ["3000", 4500],
      ["8300", 6000],
    ] as const) {
      const q = (
        await quote({ location: "on_site", postcode, vehicle: "compact", services: ["interior"] })
      ).json["data"];
      assert.equal(q.travelFeeCents, fee, postcode);
      assert.equal(q.totalCents, 16500 + fee, postcode);
    }
    const ignored = (
      await quote({
        location: "detailcenter",
        postcode: "8300",
        vehicle: "compact",
        services: ["interior"],
      })
    ).json["data"];
    assert.equal(ignored.totalCents, 14900, "the Detailcenter has no travel fee");
    assert.equal(ignored.zone, null);
  });

  test("invalid combinations, unknown input and postcode validation", async () => {
    const codes = async (body: Json) =>
      (await quote(body)).json["data"].violations.map((v: Json) => v["code"]);
    assert.deepEqual(
      await codes({
        location: "detailcenter",
        vehicle: "compact",
        services: ["polish-1", "polish-2"],
      }),
      ["INVALID_SERVICE_COMBINATION"],
    );
    assert.deepEqual(
      await codes({
        location: "on_site",
        postcode: "9100",
        vehicle: "compact",
        services: ["seats", "engine", "odour"],
      }),
      ["INVALID_SERVICE_COMBINATION"],
    );
    assert.deepEqual(
      await codes({
        location: "on_site",
        postcode: "9100",
        vehicle: "compact",
        services: ["wheels"],
      }),
      ["INVALID_SERVICE_COMBINATION"],
    );
    assert.deepEqual(
      await codes({
        location: "on_site",
        postcode: "9100",
        vehicle: "compact",
        services: ["wheels"],
        coveredGarage: true,
      }),
      [],
    );
    assert.deepEqual(
      await codes({ location: "detailcenter", vehicle: "compact", services: ["teleport"] }),
      ["SERVICE_NOT_OFFERED"],
    );
    assert.deepEqual(
      await codes({
        location: "on_site",
        postcode: "4000",
        vehicle: "compact",
        services: ["interior"],
      }),
      ["OUTSIDE_SERVICE_AREA"],
    );
    assert.deepEqual(
      await codes({ location: "on_site", vehicle: "compact", services: ["interior"] }),
      ["POSTCODE_REQUIRED"],
    );

    const badPostcode = await quote({
      location: "on_site",
      postcode: "91000",
      vehicle: "compact",
      services: ["interior"],
    });
    assert.equal(badPostcode.status, 400);
    assert.equal(badPostcode.json["error"].code, "INVALID_POSTCODE");
    const unknownVehicle = await quote({
      location: "detailcenter",
      vehicle: "tank",
      services: ["interior"],
    });
    assert.equal(unknownVehicle.status, 400);
    assert.ok(unknownVehicle.json["error"].fields.vehicle);
    const smuggled = await quote({
      location: "detailcenter",
      vehicle: "compact",
      services: ["interior"],
      totalCents: 1,
    });
    assert.equal(smuggled.status, 400, "unknown fields are refused, not ignored");
    assert.equal(
      (await quote({ location: "detailcenter", vehicle: "compact", services: [] })).status,
      400,
    );
  });

  test("unavailable offers are not offered and never priced at zero", async () => {
    const wheels = await t.pool.query(`SELECT id FROM app.services WHERE slug = 'wheels'`);
    await t.db
      .update(serviceOffers)
      .set({ available: false })
      .where(eq(serviceOffers.serviceId, wheels.rows[0].id));
    const q = (await quote({ location: "detailcenter", vehicle: "compact", services: ["wheels"] }))
      .json["data"];
    assert.equal(q.totalCents, null);
    assert.deepEqual(q.notOffered, ["wheels"]);
    assert.equal(q.violations[0].code, "SERVICE_NOT_OFFERED");
    await t.db
      .update(serviceOffers)
      .set({ available: true })
      .where(eq(serviceOffers.serviceId, wheels.rows[0].id));
  });
});

describe("booking requests", () => {
  test("a guest request is stored with its reserved start time and is not an appointment", async () => {
    const before = await count("booking_requests");
    const body = bookingBody();
    const { status, json, headers } = await book(body);
    assert.equal(status, 201);
    assert.equal(headers["cache-control"], "no-store");
    const data = json["data"];
    assert.match(data.reference, /^AW-\d{4}-\d{5}$/);
    assert.equal(data.status, "requested");
    assert.equal(data.statusLabel, "Ontvangen");
    // F4.16: the chosen time is reserved, but this is still no confirmed appointment.
    assert.equal(data.scheduled, null);
    const start = new Date(body["slot"].startAt);
    assert.deepEqual(data.reservedSlot, {
      startAt: start.toISOString(),
      endAt: new Date(start.getTime() + 90 * 60_000).toISOString(),
      durationMinutes: 90,
    });
    assert.equal(data.pricing.totalCents, 39700);
    assert.equal(data.pricing.travelZone, "Antwerpen, Gent, Aalst en Mechelen");
    assert.equal(data.items.length, 3);
    assert.match(data.message, /gereserveerd/);
    assert.match(data.message, /nog geen definitief bevestigde afspraak/);
    assert.doesNotMatch(data.message, /is bevestigd|geboekt/i);
    assert.equal(await count("booking_requests"), before + 1);

    const [row] = await t.db
      .select()
      .from(bookingRequests)
      .where(eq(bookingRequests.reference, data.reference));
    assert.equal(row?.customerId, null);
    assert.equal(row?.status, "requested");
    assert.equal(row?.totalDurationMinutes, 90, "the configured durations, summed");
    assert.equal(row?.scheduledStartAt?.toISOString(), start.toISOString());
    assert.equal(row?.scheduledEndAt?.getTime(), start.getTime() + 90 * 60_000);
    assert.equal(row?.preferredPeriod, "no_preference", "no period is guessed from the time");
    const items = await t.pool.query(
      `SELECT service_slug, amount_cents, duration_minutes FROM app.booking_request_items WHERE booking_request_id = $1 ORDER BY sort_order`,
      [row!.id],
    );
    assert.deepEqual(
      items.rows.map((r) => [r.service_slug, r.amount_cents, r.duration_minutes]),
      [
        ["interior", 19900, 30],
        ["exterior", 8900, 30],
        ["seats", 7900, 30],
      ],
    );
    const events = await t.pool.query(
      `SELECT from_status, to_status, actor FROM app.booking_status_events WHERE booking_request_id = $1`,
      [row!.id],
    );
    assert.deepEqual(events.rows, [{ from_status: null, to_status: "requested", actor: "guest" }]);
  });

  test("the snapshot keeps the submitted price after a later price change", async () => {
    const { json } = await book(bookingBody());
    const reference = json["data"].reference;
    const interior = await t.pool.query(`SELECT id FROM app.services WHERE slug = 'interior'`);
    const suv = await t.pool.query(`SELECT id FROM app.vehicle_categories WHERE slug = 'suv'`);
    const where = and(
      eq(serviceOffers.serviceId, interior.rows[0].id),
      eq(serviceOffers.vehicleCategoryId, suv.rows[0].id),
      eq(serviceOffers.location, "on_site"),
    );
    await t.db.update(serviceOffers).set({ amountCents: 21900 }).where(where);
    const stored = await t.pool.query(
      `SELECT r.total_cents, i.amount_cents FROM app.booking_requests r JOIN app.booking_request_items i ON i.booking_request_id = r.id
       WHERE r.reference = $1 AND i.service_slug = 'interior'`,
      [reference],
    );
    assert.deepEqual(stored.rows[0], { total_cents: 39700, amount_cents: 19900 });

    // A customer who still saw the old price is asked to agree again: nothing is stored.
    const before = await count("booking_requests");
    const changed = await book(bookingBody());
    assert.equal(changed.status, 409);
    assert.equal(changed.json["error"].code, "PRICE_CHANGED");
    assert.equal(changed.json["error"].expectedTotalCents, 39700);
    assert.equal(changed.json["error"].quote.totalCents, 41700);
    assert.equal(await count("booking_requests"), before);
    const agreed = await book(bookingBody({ expectedTotalCents: 41700 }));
    assert.equal(agreed.status, 201);
    assert.equal(agreed.json["data"].pricing.totalCents, 41700);
    await t.db.update(serviceOffers).set({ amountCents: 19900 }).where(where);
  });

  test("the server never trusts a total, a customer id or other smuggled fields", async () => {
    for (const extra of [
      { totalCents: 1 },
      { customerId: randomUUID() },
      { status: "confirmed" },
    ]) {
      const response = await book(bookingBody(extra));
      assert.equal(response.status, 400, JSON.stringify(extra));
      assert.equal(response.json["error"].code, "VALIDATION_ERROR");
    }
    const tampered = await book(bookingBody({ expectedTotalCents: 100 }));
    assert.equal(tampered.status, 409);
    assert.equal(tampered.json["error"].code, "PRICE_CHANGED");
  });

  test("prices on request and from prices are accepted with the right expectation", async () => {
    const camper = await book(
      bookingBody({
        location: "detailcenter",
        address: undefined,
        vehicle: { category: "camper" },
        services: ["polish-1"],
        expectedTotalCents: null,
      }),
    );
    assert.equal(camper.status, 201);
    assert.equal(camper.json["data"].pricing.priceKind, "on_request");
    assert.equal(camper.json["data"].pricing.totalCents, null);
    assert.equal(camper.json["data"].address, null);
    const from = await book(
      bookingBody({
        location: "detailcenter",
        address: undefined,
        vehicle: { category: "compact" },
        services: ["polish-2"],
        expectedTotalCents: 49900,
      }),
    );
    assert.equal(from.status, 201);
    assert.equal(from.json["data"].pricing.priceKind, "from");
  });

  test("business rules and validation errors", async () => {
    const expectError = async (body: Json, status: number, code: string) => {
      const response = await book(body);
      assert.equal(response.status, status, `${code}: ${JSON.stringify(response.json)}`);
      assert.equal(response.json["error"].code, code);
      return response.json["error"];
    };
    const combination = await expectError(
      bookingBody({ services: ["polish-1", "polish-2", "interior"] }),
      422,
      "INVALID_SERVICE_COMBINATION",
    );
    assert.equal(combination.violations[0].rule, "exclusive_group_conflict");
    await expectError(bookingBody({ services: ["seats"] }), 422, "INVALID_SERVICE_COMBINATION");
    await expectError(
      bookingBody({ services: ["wheels"], coveredGarage: false }),
      422,
      "INVALID_SERVICE_COMBINATION",
    );
    await expectError(
      bookingBody({ services: ["exterior"], expectedTotalCents: 11900 }),
      422,
      "MINIMUM_NOT_MET",
    );
    await expectError(bookingBody({ services: ["teleport"] }), 422, "SERVICE_NOT_OFFERED");
    await expectError(bookingBody({ address: { postcode: "4000" } }), 422, "OUTSIDE_SERVICE_AREA");
    await expectError(bookingBody({ address: { postcode: "91000" } }), 400, "INVALID_POSTCODE");
    await expectError(bookingBody({ address: undefined }), 400, "INVALID_POSTCODE");
    await expectError(bookingBody({ vehicle: { category: "tank" } }), 400, "VALIDATION_ERROR");
    // F4.16: a start time in the past, off the interval grid, outside the work hours or beyond
    // the horizon is never accepted; the old preference fields no longer exist on this route.
    for (const startAt of [
      "2020-01-01T09:00:00Z",
      localStart(addCalendarDays(localToday(), 300), "09:07"),
      localStart(addCalendarDays(localToday(), 301), "06:00"),
      localStart(addCalendarDays(localToday(), 302), "20:00"),
      localStart(addCalendarDays(localToday(), 900), "09:00"),
    ]) {
      const refused = await expectError(
        bookingBody({ slot: { startAt } }),
        409,
        "SLOT_UNAVAILABLE",
      );
      assert.deepEqual(Object.keys(refused).sort(), ["code", "message", "requestId"].sort());
    }
    await expectError(bookingBody({ slot: { startAt: "morgen" } }), 400, "VALIDATION_ERROR");
    await expectError(bookingBody({ slot: undefined }), 400, "VALIDATION_ERROR");
    await expectError(
      bookingBody({ slot: undefined, preference: { date: tomorrow(), period: "morning" } }),
      400,
      "VALIDATION_ERROR",
    );
    const contact = await expectError(
      bookingBody({ customer: { firstName: "", lastName: "V", email: "alex@", phone: "12" } }),
      400,
      "VALIDATION_ERROR",
    );
    assert.ok(contact.fields["customer.email"]);
    assert.ok(contact.fields["customer.firstName"]);
    assert.ok(contact.fields["customer.phone"]);

    const date = addCalendarDays(localToday(), 303);
    const weekday = ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
    await t.db
      .update(detailingWorkHours)
      .set({ closed: true, opensAt: null, closesAt: null })
      .where(eq(detailingWorkHours.weekday, weekday));
    await expectError(
      bookingBody({ slot: { startAt: localStart(date, "09:00") } }),
      409,
      "SLOT_UNAVAILABLE",
    );
    await configurePlanning(t.pool);
  });

  test("idempotency: same key replays, a different payload conflicts, parallel submissions store once", async () => {
    const headers = key();
    const body = bookingBody();
    const first = await book(body, headers);
    assert.equal(first.status, 201);
    const replay = await book(body, headers);
    assert.equal(replay.status, 200);
    assert.equal(replay.json["data"].reference, first.json["data"].reference);
    const conflict = await book(
      {
        ...body,
        notes: "Iets anders",
        services: ["interior", "exterior"],
        expectedTotalCents: 31800,
      },
      headers,
    );
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json["error"].code, "IDEMPOTENCY_CONFLICT");
    // Fields outside the duplicate fingerprint count too: a changed note is another payload.
    for (const changed of [
      { notes: "Andere opmerking" },
      { customer: { ...body["customer"], phone: "0470 99 99 99" } },
    ]) {
      const response = await book({ ...body, ...changed }, headers);
      assert.equal(response.status, 409, JSON.stringify(changed));
      assert.equal(response.json["error"].code, "IDEMPOTENCY_CONFLICT");
    }

    const parallelHeaders = key();
    const parallelBody = bookingBody();
    const results = await Promise.all([
      book(parallelBody, parallelHeaders),
      book(parallelBody, parallelHeaders),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
    assert.equal(results[0].json["data"].reference, results[1].json["data"].reference);
    const stored = await t.pool.query(
      `SELECT count(*)::int AS n FROM app.booking_requests WHERE idempotency_key = $1`,
      [parallelHeaders["idempotency-key"]],
    );
    assert.equal(stored.rows[0].n, 1);

    const missing = await book(bookingBody(), {});
    assert.equal(missing.status, 400);
    assert.ok(missing.json["error"].fields["Idempotency-Key"]);
    assert.equal((await book(bookingBody(), { "idempotency-key": "not-a-uuid" })).status, 400);
  });

  test("duplicate requests with a new key are refused with the existing reference", async () => {
    const body = bookingBody();
    const first = await book(body);
    assert.equal(first.status, 201);
    const again = await book(body);
    assert.equal(again.status, 409);
    assert.equal(again.json["error"].code, "DUPLICATE_REQUEST");
    assert.equal(again.json["error"].reference, first.json["data"].reference);

    const racing = bookingBody();
    const results = await Promise.all([book(racing), book(racing), book(racing)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
  });

  test("honeypot: accepted silently, nothing stored", async () => {
    const before = await count("booking_requests");
    const response = await book(bookingBody({ website: "https://spam.example" }), {});
    assert.equal(response.status, 201);
    assert.equal(response.json["data"].reference, null);
    assert.equal(await count("booking_requests"), before);
  });

  test("a failure inside the transaction stores nothing at all", async () => {
    const before = await Promise.all([
      count("booking_requests"),
      count("booking_request_items"),
      count("booking_status_events"),
    ]);
    // The request row insert succeeds, the item insert fails: the whole transaction must roll back.
    await t.pool.query(`REVOKE INSERT ON app.booking_request_items FROM ${role}`);
    try {
      const response = await book(bookingBody());
      assert.equal(response.status, 500);
      assert.equal(response.json["error"].code, "INTERNAL_ERROR");
      assert.doesNotMatch(
        JSON.stringify(response.json),
        /permission|booking_request_items|insert/i,
      );
    } finally {
      await grantApplicationRole(t.pool, role);
    }
    const afterCounts = await Promise.all([
      count("booking_requests"),
      count("booking_request_items"),
      count("booking_status_events"),
    ]);
    assert.deepEqual(afterCounts, before);
  });

  test("configured durations are snapshotted and decide the reserved end; a missing one blocks planning", async () => {
    await t.db.delete(serviceDurations);
    const interior = await t.pool.query(`SELECT id FROM app.services WHERE slug = 'interior'`);
    await t.db
      .insert(serviceDurations)
      .values({ serviceId: interior.rows[0].id, durationMinutes: 180 });
    const partial = (
      await quote({
        location: "on_site",
        postcode: "9000",
        vehicle: "suv",
        services: ["interior", "exterior"],
      })
    ).json["data"];
    assert.deepEqual(partial.duration, {
      totalMinutes: null,
      configured: false,
      missingServices: ["exterior"],
    });
    const full = (
      await quote({ location: "on_site", postcode: "9000", vehicle: "suv", services: ["interior"] })
    ).json["data"];
    assert.deepEqual(full.duration, { totalMinutes: 180, configured: true, missingServices: [] });

    // A selection with a missing duration cannot be planned online: nothing is stored.
    const before = await count("booking_requests");
    const missing = await book(
      bookingBody({ services: ["interior", "exterior"], expectedTotalCents: 31800 }),
    );
    assert.equal(missing.status, 422);
    assert.equal(missing.json["error"].code, "PLANNING_UNAVAILABLE");
    assert.equal(missing.json["error"].status, "duration_not_configured");
    assert.equal(await count("booking_requests"), before);

    const exterior = await t.pool.query(`SELECT id FROM app.services WHERE slug = 'exterior'`);
    await t.db
      .insert(serviceDurations)
      .values({ serviceId: exterior.rows[0].id, durationMinutes: 45 });
    const body = bookingBody({ services: ["interior", "exterior"], expectedTotalCents: 31800 });
    const { json } = await book(body);
    const row = await t.pool.query(
      `SELECT r.status, r.total_duration_minutes, r.scheduled_start_at, r.scheduled_end_at, array_agg(i.duration_minutes ORDER BY i.sort_order) AS durations
       FROM app.booking_requests r JOIN app.booking_request_items i ON i.booking_request_id = r.id
       WHERE r.reference = $1 GROUP BY r.id`,
      [json["data"].reference],
    );
    const start = new Date(body["slot"].startAt);
    assert.deepEqual(row.rows[0], {
      status: "requested",
      total_duration_minutes: 225,
      scheduled_start_at: start,
      scheduled_end_at: new Date(start.getTime() + 225 * 60_000),
      durations: [180, 45],
    });
    await configurePlanning(t.pool);
  });
});

describe("enquiries", () => {
  const contact = (overrides: Json = {}) => ({
    name: "Sam Voorbeeld",
    email: "Sam@Example.be",
    phone: "",
    subject: "Vraag over polijsten",
    message: "Hoe lang duurt een polijstbehandeling?",
    ...overrides,
  });
  const post = (path: string, body: Json, headers: Record<string, string> = key()) =>
    call("POST", `/api/v1/enquiries/${path}`, body, headers);

  test("contact form: stored with a reference, validated with the website schema", async () => {
    const response = await post("contact", contact());
    assert.equal(response.status, 201);
    assert.match(response.json["data"].reference, /^AV-\d{4}-\d{5}$/);
    const [row] = await t.db
      .select()
      .from(enquiries)
      .where(eq(enquiries.reference, response.json["data"].reference));
    assert.equal(row?.type, "contact");
    assert.equal(row?.email, "sam@example.be");
    assert.equal(row?.phone, null);
    assert.equal(row?.status, "new");

    const invalid = await post("contact", contact({ email: "sam@", message: "" }));
    assert.equal(invalid.status, 400);
    assert.ok(invalid.json["error"].fields.email);
    assert.ok(invalid.json["error"].fields.message);
    assert.equal((await post("contact", contact({ customerId: randomUUID() }))).status, 400);
    assert.equal((await post("contact", contact({ phone: "bel me" }))).status, 400);
  });

  test("business quote and gift card", async () => {
    const quoteResponse = await post("business-quote", {
      company: "Voorbeeld BV",
      contact: "Kim Voorbeeld",
      email: "kim@example.be",
      phone: "0470 11 22 33",
      count: 12,
      vehicle: "Bestelwagens",
      services: ["Wagenparkreiniging aan vaste prijs per wagen"],
      frequency: "Maandelijks",
      information: "",
    });
    assert.equal(quoteResponse.status, 201, JSON.stringify(quoteResponse.json));
    const [quoteRow] = await t.db
      .select()
      .from(enquiries)
      .where(eq(enquiries.reference, quoteResponse.json["data"].reference));
    assert.equal(quoteRow?.type, "business_quote");
    assert.deepEqual((quoteRow?.details as Json)["count"], 12);

    const gift = await post("gift-card", {
      amountCents: 5000,
      recipient: "Jo",
      sender: "Kim",
      email: "kim@example.be",
      message: "Proficiat!",
    });
    assert.equal(gift.status, 201, JSON.stringify(gift.json));
    const [giftRow] = await t.db
      .select()
      .from(enquiries)
      .where(eq(enquiries.reference, gift.json["data"].reference));
    assert.equal(giftRow?.type, "gift_card");
    assert.deepEqual(giftRow?.details, { amountCents: 5000, recipient: "Jo", sender: "Kim" });

    for (const amountCents of [0, -500, 12.5, 100001]) {
      const bad = await post("gift-card", {
        amountCents,
        recipient: "Jo",
        sender: "Kim",
        email: "kim@example.be",
      });
      assert.equal(bad.status, 400, String(amountCents));
    }
    const badQuote = await post("business-quote", {
      company: "X",
      contact: "Y",
      email: "y@example.be",
      phone: "0470112233",
      count: 0,
      vehicle: "Auto",
      services: [],
      frequency: "Soms",
      information: "",
    });
    assert.equal(badQuote.status, 400);
    assert.ok(
      badQuote.json["error"].fields.count &&
        badQuote.json["error"].fields.services &&
        badQuote.json["error"].fields.frequency,
    );
  });

  test("honeypot, idempotency and required key", async () => {
    const before = await count("enquiries");
    const spam = await post("contact", contact({ website: "x" }), {});
    assert.equal(spam.status, 201);
    assert.equal(spam.json["data"].reference, null);
    assert.equal(await count("enquiries"), before);

    const headers = key();
    const first = await post("contact", contact(), headers);
    const replay = await post("contact", contact(), headers);
    assert.equal(replay.status, 200);
    assert.equal(replay.json["data"].reference, first.json["data"].reference);
    const conflict = await post("contact", contact({ subject: "Andere vraag" }), headers);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json["error"].code, "IDEMPOTENCY_CONFLICT");
    const otherForm = await post(
      "gift-card",
      { amountCents: 2500, recipient: "Jo", sender: "Kim", email: "kim@example.be" },
      headers,
    );
    assert.equal(otherForm.status, 409, "a key belongs to one form");
    assert.equal(await count("enquiries"), before + 1);

    const parallel = key();
    const results = await Promise.all([
      post("contact", contact(), parallel),
      post("contact", contact(), parallel),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
    assert.equal(await count("enquiries"), before + 2);

    assert.equal((await post("contact", contact(), {})).status, 400);
  });
});

describe("rate limiting", () => {
  test("public write endpoints are limited per IP with Retry-After", async () => {
    const limited = await buildApp({
      config,
      database: appDb,
      logger: false,
      rateLimits: {
        quotes: { max: 2, timeWindow: "1 minute" },
        enquiries: { max: 1, timeWindow: "1 minute" },
        bookingRequests: { max: 1, timeWindow: "1 minute" },
        postcodeLookup: { max: 1, timeWindow: "1 minute" },
      },
    });
    const body = { location: "detailcenter", vehicle: "compact", services: ["interior"] };
    assert.equal((await call("POST", "/api/v1/quotes", body, {}, limited)).status, 200);
    assert.equal((await call("POST", "/api/v1/quotes", body, {}, limited)).status, 200);
    const blocked = await call("POST", "/api/v1/quotes", body, {}, limited);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.json["error"].code, "RATE_LIMITED");
    assert.ok(Number(blocked.headers["retry-after"]) > 0);

    await call("POST", "/api/v1/enquiries/contact", { website: "bot" }, {}, limited);
    assert.equal(
      (await call("POST", "/api/v1/enquiries/contact", { website: "bot" }, {}, limited)).status,
      429,
      "honeypot hits count too",
    );
    await call("GET", "/api/v1/travel-zones/lookup?postcode=9000", undefined, {}, limited);
    assert.equal(
      (await call("GET", "/api/v1/travel-zones/lookup?postcode=9100", undefined, {}, limited))
        .status,
      429,
    );
    await call("POST", "/api/v1/booking-requests", { website: "bot" }, {}, limited);
    assert.equal(
      (await call("POST", "/api/v1/booking-requests", { website: "bot" }, {}, limited)).status,
      429,
    );

    // Health checks are never limited.
    for (let i = 0; i < 5; i++)
      assert.equal((await call("GET", "/health/live", undefined, {}, limited)).status, 200);
    await limited.close();
  });
});

describe("abuse protection (F2.4)", () => {
  const secret = "test-signing-secret-of-at-least-32-chars";
  const appWith = (abuse: NonNullable<BuildAppOptions["config"]["abuse"]>) =>
    buildApp({
      config: { ...config, abuse: { signingSecret: secret, ...abuse } },
      database: appDb,
      logger: false,
      rateLimits: generous,
    });
  const post = (
    target: FastifyInstance,
    body: Json,
    remoteAddress: string,
    headers: Record<string, string> = {},
  ) =>
    target
      .inject({
        method: "POST",
        url: "/api/v1/booking-requests",
        payload: body,
        remoteAddress,
        headers: { "idempotency-key": randomUUID(), ...headers },
      })
      .then((r) => ({
        status: r.statusCode,
        json: JSON.parse(r.body) as Json,
        headers: r.headers,
      }));

  test("daily limit per client: exact, not bypassed by headers, IPv6 per /64", async () => {
    const limited = await appWith({ bookingRequestsPerDay: 2 });
    try {
      const ip = "198.51.100.7";
      assert.equal((await post(limited, bookingBody(), ip)).status, 201);
      assert.equal(
        (await post(limited, bookingBody({ website: "bot" }), ip)).status,
        201,
        "honeypot",
      );
      assert.equal(
        (await post(limited, bookingBody(), ip)).status,
        201,
        "honeypot hits do not count",
      );
      const third = await post(limited, bookingBody(), ip);
      assert.equal(third.status, 429);
      assert.equal(third.json["error"].code, "DAILY_LIMIT_REACHED");
      assert.ok(Number(third.headers["retry-after"]) > 0);
      assert.equal(third.json["error"].retryAfterSeconds, Number(third.headers["retry-after"]));
      const spoofed = await post(limited, bookingBody(), ip, { "x-forwarded-for": "203.0.113.50" });
      assert.equal(spoofed.status, 429, "X-Forwarded-For is ignored without TRUST_PROXY");
      assert.equal(
        (await post(limited, bookingBody(), "203.0.113.9")).status,
        201,
        "another client",
      );

      assert.equal((await post(limited, bookingBody(), "2001:db8:1:2::1")).status, 201);
      assert.equal((await post(limited, bookingBody(), "2001:db8:1:2::2")).status, 201);
      assert.equal(
        (await post(limited, bookingBody(), "2001:db8:1:2:ffff::9")).status,
        429,
        "same /64",
      );
      assert.equal((await post(limited, bookingBody(), "2001:db8:1:3::1")).status, 201);

      const subjects = await t.pool.query(`SELECT subject FROM app.request_quotas`);
      for (const { subject } of subjects.rows)
        assert.doesNotMatch(subject, /198\.51|203\.0|2001/, "only HMACs are stored");
    } finally {
      await limited.close();
    }
  });

  test("signed form tokens: issued by the server, checked for form, age and signature", async () => {
    const issued = await call("POST", "/api/v1/form-tokens", { form: "booking-request" });
    assert.equal(issued.status, 200);
    assert.equal(issued.headers["cache-control"], "no-store");
    assert.equal(issued.json["data"].form, "booking-request");
    assert.match(issued.json["data"].formToken, /^[\w-]+\.[\w-]+$/);
    assert.ok(Date.parse(issued.json["data"].expiresAt) > Date.parse(issued.json["data"].issuedAt));
    assert.equal((await call("POST", "/api/v1/form-tokens", { form: "admin" })).status, 400);

    // Default (F2.1): a missing or too fast token is only logged, the request is stored.
    const logged = await book(bookingBody({ formToken: issued.json["data"].formToken }));
    assert.equal(logged.status, 201);

    const strict = await appWith({ timingAction: "reject", minFillSeconds: 3 });
    try {
      const ip = "192.0.2.10";
      const reason = async (body: Json) => {
        const response = await post(strict, body, ip);
        return response.status === 422 ? response.json["error"].reason : response.status;
      };
      const tenSecondsAgo = new Date(Date.now() - 10_000);
      assert.equal(await reason(bookingBody()), "missing");
      assert.equal(
        await reason(bookingBody({ formToken: issueFormToken(secret, "booking-request") })),
        "too_fast",
      );
      assert.equal(
        await reason(bookingBody({ formToken: issueFormToken(secret, "contact", tenSecondsAgo) })),
        "wrong_form",
      );
      assert.equal(
        await reason(
          bookingBody({
            formToken: issueFormToken(
              "another-secret-of-32-characters-x",
              "booking-request",
              tenSecondsAgo,
            ),
          }),
        ),
        "invalid",
      );
      assert.equal(
        await reason(
          bookingBody({
            formToken: issueFormToken(
              secret,
              "booking-request",
              new Date(Date.now() - 25 * 3600_000),
            ),
          }),
        ),
        "expired",
      );
      assert.equal(
        await reason(
          bookingBody({ formToken: issueFormToken(secret, "booking-request", tenSecondsAgo) }),
        ),
        201,
      );

      const contact = await strict.inject({
        method: "POST",
        url: "/api/v1/enquiries/contact",
        remoteAddress: ip,
        headers: { "idempotency-key": randomUUID() },
        payload: {
          name: "Sam",
          email: "sam@example.be",
          phone: "",
          subject: "Vraag",
          message: "Hallo daar",
          formToken: issueFormToken(secret, "contact", tenSecondsAgo),
        },
      });
      assert.equal(contact.statusCode, 201, contact.body);
      const early = await strict.inject({
        method: "POST",
        url: "/api/v1/enquiries/contact",
        remoteAddress: ip,
        headers: { "idempotency-key": randomUUID() },
        payload: {
          name: "Sam",
          email: "sam@example.be",
          phone: "",
          subject: "Vraag",
          message: "Hallo daar",
        },
      });
      assert.equal(early.statusCode, 422);
      assert.equal(JSON.parse(early.body).error.code, "FORM_CHECK_FAILED");
    } finally {
      await strict.close();
    }
  });

  test("no request field or header turns a caller into a customer or staff member", async () => {
    // F3.1: a bearer token that cannot be verified is refused, never treated as a guest.
    const before = await count("booking_requests");
    const forged = await book(bookingBody(), { ...key(), authorization: "Bearer forged" });
    assert.equal(forged.status, 401);
    assert.equal(forged.json["error"].code, "UNAUTHENTICATED");
    assert.equal(forged.headers["www-authenticate"], 'Bearer realm="api"');
    assert.equal(await count("booking_requests"), before);

    const response = await book(bookingBody(), {
      ...key(),
      "x-customer-id": randomUUID(),
      "x-staff-member-id": randomUUID(),
      "x-principal": "staff",
    });
    assert.equal(response.status, 201);
    const [stored] = await t.db
      .select()
      .from(bookingRequests)
      .where(eq(bookingRequests.reference, response.json["data"].reference));
    assert.equal(stored?.customerId, null);
    const events = await t.pool.query(
      `SELECT actor FROM app.booking_status_events WHERE booking_request_id = $1`,
      [stored!.id],
    );
    assert.deepEqual(events.rows, [{ actor: "guest" }]);
    // Not a route; below /admin a guest gets 401 before learning whether a path exists (F3.2).
    assert.equal(
      (await call("POST", "/api/v1/admin/booking-requests/x/transitions", {})).status,
      401,
    );
    // F4.9: customers cancel their own requests here; a guest is refused before anything else.
    assert.equal((await call("POST", "/api/v1/me/booking-requests/x/cancel", {})).status, 401);
  });
});
