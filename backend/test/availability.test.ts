/**
 * F4.16 against a real temporary PostgreSQL database: the public availability API, the shared
 * capacity of the one detailing team, atomic reservation under concurrency (application lock and
 * the exclusion constraint on their own), release by cancellation and the admin side.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp, type BuildAppOptions } from "../src/app.ts";
import { customers, serviceDurations, staffMembers } from "../src/db/schema/index.ts";
import type { Principal } from "../src/plugins/request-context.ts";
import { createBookingRequest } from "../src/repositories/booking-requests.ts";
import { DomainError } from "../src/repositories/errors.ts";
import {
  agreeToFinalPrice,
  cancelBookingRequest,
  scheduleAppointment,
  setFinalPrice,
} from "../src/services/booking-lifecycle.service.ts";
import { createBlockedPeriod, scheduleView } from "../src/services/admin-schedule.service.ts";
import { getSettingsAdmin, updateSettings } from "../src/services/admin-zones.service.ts";
import { settingsPatch } from "../src/schemas/admin.ts";
import { addCalendarDays } from "../../packages/domain/src/index.ts";
import { adminUrl, createTestDatabase, withDatabase } from "./helpers.ts";
import { clearPlanning, configurePlanning, localStart, localToday } from "./planning.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let app: FastifyInstance;
let staff: Principal;
let customerId: string;
let customer: Principal;

const generous = { max: 100_000, timeWindow: "1 minute" };
const config: BuildAppOptions["config"] = {
  logLevel: "silent",
  corsOrigins: [],
  trustProxy: false,
  abuse: { bookingRequestsPerDay: 100_000 },
};

/** A day far enough ahead that "now" never interferes; each test uses its own day. */
let dayOffset = 5;
const nextDay = () => addCalendarDays(localToday(), dayOffset++);

before(async () => {
  t = await createTestDatabase();
  app = await buildApp({
    config,
    database: t,
    logger: false,
    rateLimits: {
      default: generous,
      quotes: generous,
      postcodeLookup: generous,
      bookingRequests: generous,
      enquiries: generous,
      availability: generous,
    },
  });
  const [owner] = await t.db
    .insert(staffMembers)
    .values({ clerkUserId: "user_owner_f416", displayName: "Eigenaar", role: "owner" })
    .returning();
  staff = { kind: "staff", staffMemberId: owner!.id, role: "owner" };
  const [c] = await t.db
    .insert(customers)
    .values({
      clerkUserId: "user_kim_f416",
      firstName: "Kim",
      lastName: "Voorbeeld",
      email: "kim@example.be",
      phone: "0470 00 00 01",
    })
    .returning();
  customerId = c!.id;
  customer = { kind: "customer", customerId, clerkUserId: "user_kim_f416" };
});

after(async () => {
  await app?.close();
  await t?.drop();
});

async function availability(query: Record<string, string>, target = app) {
  const response = await target.inject({
    method: "GET",
    url: `/api/v1/availability?${new URLSearchParams(query).toString()}`,
  });
  return {
    status: response.statusCode,
    json: JSON.parse(response.body) as Json,
    headers: response.headers,
    body: response.body,
  };
}
const detailcenter = (services: string[], vehicle = "compact") => ({
  services: services.join(","),
  vehicle,
  location: "detailcenter",
});
const onSite = (services: string[], vehicle = "suv") => ({
  services: services.join(","),
  vehicle,
  location: "on_site",
  postcode: "9000",
});
const times = (data: Json, date: string) =>
  ((data["dates"] as Json[]).find((d) => d["date"] === date)?.["slots"] ?? []).map(
    (s: Json) => s["time"],
  ) as string[];

let sequence = 0;
async function book(startAt: string, extra: Json = {}) {
  sequence += 1;
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/booking-requests",
    headers: { "idempotency-key": randomUUID() },
    payload: {
      location: "detailcenter",
      coveredGarage: null,
      vehicle: { category: "compact" },
      services: ["interior"],
      slot: { startAt },
      customer: {
        firstName: "Gast",
        lastName: `Nummer${sequence}`,
        email: `gast+${sequence}@example.be`,
        phone: "0470 00 00 00",
      },
      expectedTotalCents: 14900,
      ...extra,
    },
  });
  return { status: response.statusCode, json: JSON.parse(response.body) as Json };
}
/** Repository-level request for the signed-in customer (no HTTP, no duplicate window). */
const reserve = (startAt: string) =>
  createBookingRequest(t.db, {
    customerId,
    contact: {
      firstName: "Kim",
      lastName: "Voorbeeld",
      email: "kim@example.be",
      phone: "0470 00 00 01",
    },
    location: "detailcenter",
    vehicle: "compact",
    services: ["interior"],
    slotStartAt: startAt,
  });
const version = async (id: string) =>
  (await t.pool.query(`SELECT version FROM app.booking_requests WHERE id = $1`, [id])).rows[0]
    .version as number;
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainError ? error.code : String(error);
  }
  return "OK";
};

describe("availability: missing configuration never becomes hours", () => {
  test("nothing configured: a clear status, no dates, no invented duration", async () => {
    await clearPlanning(t.pool);
    const day = localToday();
    const r = await availability({
      ...detailcenter(["interior"]),
      from: day,
      to: addCalendarDays(day, 13),
    });
    assert.equal(r.status, 200);
    assert.equal(r.headers["cache-control"], "no-store");
    const data = r.json["data"];
    assert.equal(data.status, "duration_not_configured");
    assert.equal(data.durationMinutes, null);
    assert.deepEqual(data.missingServices, ["interior"]);
    assert.deepEqual(data.dates, []);
    assert.match(data.message, /behandelingsduur nog niet ingesteld/);
  });

  test("duration set but no interval, then no work hours: each a status of its own", async () => {
    await configurePlanning(t.pool, { opens: "09:00", closes: "17:00" });
    await t.pool.query(`UPDATE app.business_settings SET slot_interval_minutes = NULL`);
    const day = localToday();
    const q = { ...detailcenter(["interior"]), from: day, to: addCalendarDays(day, 6) };
    assert.equal((await availability(q)).json["data"].status, "slot_interval_not_configured");
    await t.pool.query(`UPDATE app.business_settings SET slot_interval_minutes = 15`);
    await t.pool.query(`DELETE FROM app.detailing_work_hours`);
    const none = (await availability(q)).json["data"];
    assert.equal(none.status, "work_hours_not_configured");
    assert.deepEqual(none.dates, []);
    // Carwash opening hours exist in the seed, but they are never used for detailing.
    const opening = await t.pool.query(`SELECT count(*)::int AS n FROM app.opening_hours`);
    assert.equal(opening.rows[0].n, 7);
    await configurePlanning(t.pool, { opens: "09:00", closes: "17:00" });
  });
});

describe("availability: public API", () => {
  test("dates and start times in Europe/Brussels, nothing else", async () => {
    const day = nextDay();
    const r = await availability({ ...detailcenter(["interior", "exterior"]), from: day, to: day });
    const data = r.json["data"];
    assert.equal(data.status, "available");
    assert.equal(data.timezone, "Europe/Brussels");
    assert.equal(data.durationMinutes, 60);
    assert.equal(data.slotIntervalMinutes, 15);
    assert.deepEqual(Object.keys(data).sort(), [
      "dates",
      "durationMinutes",
      "from",
      "latestDate",
      "message",
      "missingServices",
      "slotIntervalMinutes",
      "status",
      "timezone",
      "to",
    ]);
    const slots = times(data, day);
    assert.equal(slots[0], "09:00");
    assert.equal(slots.at(-1), "16:00", "16:00 + 60 min ends exactly at 17:00");
    assert.equal(slots.length, 29);
    const first = data.dates[0].slots[0];
    assert.deepEqual(Object.keys(first).sort(), ["startAt", "time"]);
    assert.equal(first.startAt, localStart(day, "09:00"));
  });

  test("the duration follows the configured rules for vehicle and location", async () => {
    const day = nextDay();
    const ids = await t.pool.query(
      `SELECT (SELECT id FROM app.services WHERE slug = 'interior') AS service,
              (SELECT id FROM app.vehicle_categories WHERE slug = 'suv') AS vehicle`,
    );
    await t.db.insert(serviceDurations).values([
      {
        serviceId: ids.rows[0].service,
        vehicleCategoryId: ids.rows[0].vehicle,
        durationMinutes: 120,
      },
      { serviceId: ids.rows[0].service, location: "on_site", durationMinutes: 75 },
    ]);
    const compact = (await availability({ ...detailcenter(["interior"]), from: day, to: day }))
      .json;
    assert.equal(compact["data"].durationMinutes, 30, "service default");
    const suv = (await availability({ ...detailcenter(["interior"], "suv"), from: day, to: day }))
      .json;
    assert.equal(suv["data"].durationMinutes, 120, "vehicle rule wins over the default");
    assert.equal(times(suv["data"], day).at(-1), "15:00");
    const onsite = (
      await availability({
        ...onSite(["interior", "exterior", "seats"], "compact"),
        from: day,
        to: day,
      })
    ).json;
    assert.equal(onsite["data"].durationMinutes, 75 + 30 + 30, "sum of every treatment");
    await t.pool.query(
      `DELETE FROM app.service_durations WHERE vehicle_category_id IS NOT NULL OR location IS NOT NULL`,
    );
  });

  test("parameters are validated server-side", async () => {
    const day = localToday();
    const bad = async (query: Record<string, string>, status: number, errorCode: string) => {
      const r = await availability(query);
      assert.equal(r.status, status, JSON.stringify(r.json));
      assert.equal(r.json["error"].code, errorCode);
    };
    await bad(
      { ...detailcenter(["interior"]), from: day, to: addCalendarDays(day, 62) },
      400,
      "VALIDATION_ERROR",
    );
    await bad(
      { ...detailcenter(["interior"]), from: day, to: addCalendarDays(day, -1) },
      400,
      "VALIDATION_ERROR",
    );
    await bad({ ...detailcenter(["interior"]), from: "morgen", to: day }, 400, "VALIDATION_ERROR");
    await bad(
      { ...detailcenter(["interior"], "tank"), from: day, to: day },
      400,
      "VALIDATION_ERROR",
    );
    await bad({ ...detailcenter(["teleport"]), from: day, to: day }, 422, "SERVICE_NOT_OFFERED");
    await bad(
      { ...detailcenter(["polish-1", "polish-2"]), from: day, to: day },
      422,
      "INVALID_SERVICE_COMBINATION",
    );
    await bad(
      { services: "interior", vehicle: "suv", location: "on_site", from: day, to: day },
      400,
      "INVALID_POSTCODE",
    );
    await bad(
      { ...onSite(["interior"]), postcode: "4000", from: day, to: day },
      422,
      "OUTSIDE_SERVICE_AREA",
    );
    await bad(
      { ...detailcenter(["interior"]), from: day, to: day, customerId: "x" },
      400,
      "VALIDATION_ERROR",
    );
  });

  test("its own rate limit", async () => {
    const limited = await buildApp({
      config,
      database: t,
      logger: false,
      rateLimits: { availability: { max: 2, timeWindow: "1 minute" } },
    });
    try {
      const day = localToday();
      const q = { ...detailcenter(["interior"]), from: day, to: day };
      assert.equal((await availability(q, limited)).status, 200);
      assert.equal((await availability(q, limited)).status, 200);
      const third = await availability(q, limited);
      assert.equal(third.status, 429);
      assert.equal(third.json["error"].code, "RATE_LIMITED");
    } finally {
      await limited.close();
    }
  });
});

describe("one team: shared capacity, blocks, no personal data", () => {
  test("an on-site booking blocks the Detailcenter, and the answer reveals nothing about it", async () => {
    const day = nextDay();
    const onsite = await book(localStart(day, "09:00"), {
      location: "on_site",
      address: { postcode: "9000", street: "Voorbeeldstraat 1", city: "Gent" },
      vehicle: { category: "suv" },
      services: ["interior", "exterior", "seats"],
      expectedTotalCents: 39700,
    });
    assert.equal(onsite.status, 201, JSON.stringify(onsite.json));
    const r = await availability({ ...detailcenter(["interior"]), from: day, to: day });
    assert.equal(times(r.json["data"], day)[0], "10:30", "09:00–10:30 is taken by the on-site job");
    assert.doesNotMatch(r.body, new RegExp(onsite.json["data"].reference));
    assert.doesNotMatch(r.body, /Nummer|example\.be|Gent|Voorbeeld/);
    // And the other way round: on site cannot take the Detailcenter's time either.
    const back = await availability({
      ...onSite(["interior", "exterior", "seats"]),
      from: day,
      to: day,
    });
    assert.ok(!times(back.json["data"], day).includes("09:30"));
  });

  test("a blocked period and the end of the day exclude starts; ending exactly at a booking is fine", async () => {
    const day = nextDay();
    await createBlockedPeriod(t.db, staff, {
      startsOn: day,
      endsOn: day,
      startTime: "13:00",
      endTime: "17:00",
      reason: "Opleiding",
    });
    assert.equal((await book(localStart(day, "11:00"))).status, 201);
    const r = (
      await availability({ ...detailcenter(["interior", "exterior"]), from: day, to: day })
    ).json;
    const slots = times(r["data"], day);
    assert.ok(slots.includes("10:00"), "10:00–11:00 ends exactly when the booking starts");
    assert.ok(!slots.includes("10:15"), "overlaps the booking");
    assert.ok(slots.includes("11:30"), "starts exactly when the booking ends");
    assert.ok(!slots.includes("12:15"), "runs into the blocked period");
    assert.equal(slots.at(-1), "12:00");
    const refused = await book(localStart(day, "14:00"));
    assert.equal(refused.status, 409);
    assert.equal(refused.json["error"].code, "SLOT_UNAVAILABLE");
  });
});

describe("atomic reservation", () => {
  test("a slot taken meanwhile is refused with 409 SLOT_UNAVAILABLE and nothing about the other booking", async () => {
    const startAt = localStart(nextDay(), "09:00");
    assert.equal((await book(startAt)).status, 201);
    const second = await book(startAt);
    assert.equal(second.status, 409);
    assert.equal(second.json["error"].code, "SLOT_UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(second.json), /AW-\d{4}|Nummer|example\.be/);
    // An overlapping (not identical) start is refused too.
    assert.equal(
      (await book(new Date(Date.parse(startAt) + 15 * 60_000).toISOString())).status,
      409,
    );
  });

  test("parallel submissions for one slot: exactly one succeeds", async () => {
    const startAt = localStart(nextDay(), "10:00");
    const results = await Promise.all(Array.from({ length: 6 }, () => book(startAt)));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409, 409, 409, 409, 409]);
    for (const r of results.filter((x) => x.status === 409))
      assert.equal(r.json["error"].code, "SLOT_UNAVAILABLE");
    const active = await t.pool.query(
      `SELECT count(*)::int AS n FROM app.booking_requests
        WHERE scheduled_start_at = $1 AND status <> 'cancelled'`,
      [startAt],
    );
    assert.equal(active.rows[0].n, 1);
  });

  test("the exclusion constraint alone refuses overlap between concurrent transactions", async () => {
    // Two requests without a slot, then two transactions that both try to give them the same time,
    // without the application lock: PostgreSQL lets exactly one of them commit.
    const a = await createBookingRequest(t.db, {
      contact: {
        firstName: "Een",
        lastName: "Test",
        email: "een@example.be",
        phone: "0470 00 00 02",
      },
      location: "detailcenter",
      vehicle: "compact",
      services: ["interior"],
      preferredDate: nextDay(),
      preferredPeriod: "morning",
    });
    const b = await createBookingRequest(t.db, {
      contact: {
        firstName: "Twee",
        lastName: "Test",
        email: "twee@example.be",
        phone: "0470 00 00 03",
      },
      location: "detailcenter",
      vehicle: "compact",
      services: ["interior"],
      preferredDate: nextDay(),
      preferredPeriod: "morning",
    });
    const start = localStart(nextDay(), "09:00");
    const end = new Date(Date.parse(start) + 30 * 60_000).toISOString();
    const url = withDatabase(adminUrl(), t.name);
    const one = new pg.Client({ connectionString: url });
    const two = new pg.Client({ connectionString: url });
    await one.connect();
    await two.connect();
    try {
      const set = `UPDATE app.booking_requests SET scheduled_start_at = $2, scheduled_end_at = $3 WHERE id = $1`;
      await one.query("BEGIN");
      await two.query("BEGIN");
      await one.query(set, [a.id, start, end]);
      const blocked = two.query(set, [b.id, start, end]).then(
        () => "updated",
        (error: { code?: string }) => error.code,
      );
      await one.query("COMMIT");
      assert.equal(await blocked, "23P01");
      await two.query("ROLLBACK");
      // A cancelled row keeps its times as history and no longer occupies the slot.
      await t.pool.query(
        `UPDATE app.booking_requests SET status = 'cancelled', cancelled_at = now() WHERE id = $1`,
        [a.id],
      );
      await t.pool.query(set, [b.id, start, end]);
    } finally {
      await one.end();
      await two.end();
    }
  });

  test("a reserved request is not a confirmed appointment; confirmation keeps every existing rule", async () => {
    const day = nextDay();
    const startAt = localStart(day, "09:00");
    const created = await reserve(startAt);
    const id = created.id;
    assert.equal(created.status, "requested");
    // Without a final price and agreement the slot cannot become a definitive appointment.
    assert.equal(
      await code(
        scheduleAppointment(t.db, staff, {
          id,
          expectedVersion: await version(id),
          startAt: new Date(startAt),
        }),
      ),
      "INVALID_TRANSITION",
    );
    await t.pool.query(
      `UPDATE app.booking_requests SET status = 'accepted', version = version + 1 WHERE id = $1`,
      [id],
    );
    assert.equal(
      await code(
        scheduleAppointment(t.db, staff, {
          id,
          expectedVersion: await version(id),
          startAt: new Date(startAt),
        }),
      ),
      "CONFIRMATION_BLOCKED",
    );
    await setFinalPrice(t.db, staff, {
      id,
      expectedVersion: await version(id),
      finalPriceCents: 14900,
    });
    await agreeToFinalPrice(t.db, staff, {
      id,
      expectedVersion: await version(id),
      agreedPriceCents: 14900,
      note: "Telefonisch akkoord",
    });
    // Another request may not be confirmed onto this reserved slot.
    const other = await createBookingRequest(t.db, {
      contact: {
        firstName: "Drie",
        lastName: "Test",
        email: "drie@example.be",
        phone: "0470 00 00 04",
      },
      location: "on_site",
      postcode: "9000",
      vehicle: "suv",
      services: ["interior", "exterior", "seats"],
      preferredDate: day,
      preferredPeriod: "morning",
    });
    await t.pool.query(
      `UPDATE app.booking_requests SET status = 'accepted', version = version + 1 WHERE id = $1`,
      [other.id],
    );
    await setFinalPrice(t.db, staff, {
      id: other.id,
      expectedVersion: await version(other.id),
      finalPriceCents: 39700,
    });
    await agreeToFinalPrice(t.db, staff, {
      id: other.id,
      expectedVersion: await version(other.id),
      agreedPriceCents: 39700,
      note: "Mail",
    });
    assert.equal(
      await code(
        scheduleAppointment(t.db, staff, {
          id: other.id,
          expectedVersion: await version(other.id),
          startAt: new Date(Date.parse(startAt) + 15 * 60_000),
        }),
      ),
      "SCHEDULE_CONFLICT",
    );
    // The request itself is confirmed at its own reserved time.
    const confirmed = await scheduleAppointment(t.db, staff, {
      id,
      expectedVersion: await version(id),
      startAt: new Date(startAt),
    });
    assert.equal(confirmed?.status, "confirmed");
    const row = await t.pool.query(
      `SELECT scheduled_start_at, scheduled_end_at FROM app.booking_requests WHERE id = $1`,
      [id],
    );
    assert.equal(row.rows[0].scheduled_start_at.toISOString(), startAt);
  });
});

describe("cancellation releases the slot", () => {
  test("a customer cancels: the start time is offered again", async () => {
    const day = nextDay();
    const startAt = localStart(day, "09:00");
    const created = await reserve(startAt);
    const q = { ...detailcenter(["interior"]), from: day, to: day };
    assert.ok(!times((await availability(q)).json["data"], day).includes("09:00"));
    await cancelBookingRequest(t.db, customer, {
      id: created.id,
      expectedVersion: await version(created.id),
    });
    assert.ok(times((await availability(q)).json["data"], day).includes("09:00"));
    assert.equal((await book(startAt)).status, 201, "another customer can take it now");
  });

  test("staff refuse a request (cancel with a reason): the start time is free again", async () => {
    const day = nextDay();
    const startAt = localStart(day, "11:00");
    const created = await reserve(startAt);
    assert.equal(
      await code(
        cancelBookingRequest(t.db, staff, {
          id: created.id,
          expectedVersion: await version(created.id),
        }),
      ),
      "REASON_REQUIRED",
    );
    await cancelBookingRequest(t.db, staff, {
      id: created.id,
      expectedVersion: await version(created.id),
      reason: "Niet mogelijk",
    });
    const r = await availability({ ...detailcenter(["interior"]), from: day, to: day });
    assert.ok(times(r.json["data"], day).includes("11:00"));
  });
});

describe("admin side", () => {
  test("the agenda shows a reservation with time, duration, location, services and status", async () => {
    const day = nextDay();
    const created = await reserve(localStart(day, "14:00"));
    const view = await scheduleView(t.db, staff, { from: day, to: day });
    const row = view.appointments.find((a) => a.id === created.id);
    assert.ok(row);
    assert.equal(row.kind, "reservation");
    assert.equal(row.blocksCapacity, true);
    assert.equal(row.status, "requested");
    assert.equal(row.location, "detailcenter");
    assert.equal(row.totalDurationMinutes, 30);
    assert.deepEqual(row.services, ["Diep clean interieur"]);
    assert.equal(row.scheduledStartAt?.toISOString(), localStart(day, "14:00"));
    assert.equal(row.scheduledEndAt?.toISOString(), localStart(day, "14:30"));
    assert.ok(!view.requests.some((r) => r.id === created.id), "not listed as a preference too");
  });

  test("the owner sets the start interval in the existing settings; empty means not configured", async () => {
    assert.equal(
      settingsPatch.safeParse({ expectedVersion: 1, slotIntervalMinutes: 7 }).success,
      false,
    );
    assert.equal(
      settingsPatch.safeParse({ expectedVersion: 1, slotIntervalMinutes: 4 }).success,
      false,
    );
    assert.equal(
      settingsPatch.safeParse({ expectedVersion: 1, slotIntervalMinutes: 245 }).success,
      false,
    );
    assert.equal(
      settingsPatch.safeParse({ expectedVersion: 1, slotIntervalMinutes: null }).success,
      true,
    );
    const day = nextDay();
    const q = { ...detailcenter(["interior"]), from: day, to: day };
    let current = await getSettingsAdmin(t.db, staff);
    await updateSettings(t.db, staff, {
      expectedVersion: current.version,
      patch: { slotIntervalMinutes: 60 },
      requestId: "test-interval",
    });
    assert.deepEqual(times((await availability(q)).json["data"], day).slice(0, 3), [
      "09:00",
      "10:00",
      "11:00",
    ]);
    current = await getSettingsAdmin(t.db, staff);
    assert.equal(current.slotIntervalMinutes, 60);
    await updateSettings(t.db, staff, {
      expectedVersion: current.version,
      patch: { slotIntervalMinutes: null },
      requestId: "test-interval",
    });
    assert.equal((await availability(q)).json["data"].status, "slot_interval_not_configured");
    current = await getSettingsAdmin(t.db, staff);
    await updateSettings(t.db, staff, {
      expectedVersion: current.version,
      patch: { slotIntervalMinutes: 15 },
      requestId: "test-interval",
    });
  });

  test("a blocked period over a reservation is refused; staff cancel first", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00"));
    assert.equal(
      await code(
        createBlockedPeriod(t.db, staff, {
          startsOn: day,
          endsOn: day,
          startTime: null,
          endTime: null,
          reason: "Sluiting",
        }),
      ),
      "BLOCK_CONFLICT",
    );
  });
});
