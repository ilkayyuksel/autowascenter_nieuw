/**
 * F4.17 against a real temporary PostgreSQL database: the owner's fixed travel buffer between
 * consecutive appointments at different physical places, in the public availability answer, in
 * the atomic reservation (also under concurrency), in staff confirmation and rescheduling, when the
 * owner changes the buffer, after cancellation and refusal, and in the agenda. All people and
 * addresses are fictitious.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { businessSettings, customers, staffMembers } from "../src/db/schema/index.ts";
import type { Principal } from "../src/plugins/request-context.ts";
import { computeAvailability } from "../src/repositories/availability.ts";
import { createBookingRequest } from "../src/repositories/booking-requests.ts";
import { DomainError } from "../src/repositories/errors.ts";
import {
  agreeToFinalPrice,
  cancelBookingRequest,
  rescheduleAppointment,
  scheduleAppointment,
  setFinalPrice,
} from "../src/services/booking-lifecycle.service.ts";
import { scheduleView } from "../src/services/admin-schedule.service.ts";
import { getSettingsAdmin, updateSettings } from "../src/services/admin-zones.service.ts";
import { settingsPatch } from "../src/schemas/admin.ts";
import { addCalendarDays } from "../../packages/domain/src/index.ts";
import { createAuthenticatedApi, token, userId, type Json } from "./clerk-fixtures.ts";
import { configurePlanning, localStart, localToday } from "./planning.ts";

let api: Awaited<ReturnType<typeof createAuthenticatedApi>>;
let staff: Principal;
let ownerToken: string;
let kimId: string;
let kimToken: string;
let louId: string;

/** Each test gets its own day, far enough ahead that "now" never interferes. */
let dayOffset = 4;
const nextDay = () => addCalendarDays(localToday(), dayOffset++);

const ADDRESS_A = { street: "Teststraat 1", postcode: "9000", city: "Gent" };
const ADDRESS_A_TYPED = { street: "  TESTSTRAAT   1 ", postcode: "9000", city: "gent" };
const ADDRESS_B = { street: "Proeflaan 22", postcode: "9000", city: "Gent" };

// Fixture (test only): 07:00–21:00, interval 30, 30 minutes per service, buffer 30.
// Detailcenter "interior" = 30 minutes; on site the three services below = 90 minutes.
const BUFFER = 30;

before(async () => {
  api = await createAuthenticatedApi();
  await configurePlanning(api.t.pool, {
    intervalMinutes: 30,
    minutesPerService: 30,
    travelBufferMinutes: BUFFER,
  });
  const [owner] = await api.t.db
    .insert(staffMembers)
    .values({ clerkUserId: userId("ownerf417"), displayName: "Eigenaar", role: "owner" })
    .returning();
  staff = { kind: "staff", staffMemberId: owner!.id, role: "owner" };
  ownerToken = token(userId("ownerf417"));
  const people = await api.t.db
    .insert(customers)
    .values([
      {
        clerkUserId: userId("kimf417"),
        firstName: "Kim",
        lastName: "Voorbeeld",
        email: "kim.f417@example.be",
        phone: "0470 00 00 11",
      },
      {
        clerkUserId: userId("louf417"),
        firstName: "Lou",
        lastName: "Voorbeeld",
        email: "lou.f417@example.be",
        phone: "0470 00 00 12",
      },
    ])
    .returning();
  kimId = people[0]!.id;
  louId = people[1]!.id;
  kimToken = token(userId("kimf417"));
});

after(async () => {
  await api?.close();
});

type Address = { street: string; postcode: string; city: string };

/** A reservation through the repository, as the public booking route stores it. */
function reserve(startAt: string, where: { address?: Address; customerId?: string | null } = {}) {
  const onSite = !!where.address;
  return createBookingRequest(api.t.db, {
    customerId: where.customerId ?? null,
    contact: {
      firstName: "Test",
      lastName: "Persoon",
      email: `test+${randomUUID().slice(0, 8)}@example.be`,
      phone: "0470 00 00 00",
    },
    location: onSite ? "on_site" : "detailcenter",
    ...(onSite
      ? {
          postcode: where.address!.postcode,
          street: where.address!.street,
          city: where.address!.city,
        }
      : {}),
    vehicle: onSite ? "suv" : "compact",
    services: onSite ? ["interior", "exterior", "seats"] : ["interior"],
    slotStartAt: startAt,
  });
}

const totals = new Map<string, number>();
/** The price the website would show (the route refuses a booking without it). */
async function expectedTotal(address?: Address) {
  const key = address ? `on_site:${address.postcode}` : "detailcenter";
  if (!totals.has(key)) {
    const r = await api.call("POST", "/api/v1/quotes", null, {
      location: address ? "on_site" : "detailcenter",
      ...(address ? { postcode: address.postcode } : {}),
      vehicle: address ? "suv" : "compact",
      services: address ? ["interior", "exterior", "seats"] : ["interior"],
      coveredGarage: null,
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    totals.set(key, r.json["data"]["totalCents"] as number);
  }
  return totals.get(key)!;
}

/** A guest booking through the real public HTTP route. */
async function bookHttp(startAt: string, address?: Address) {
  const onSite = !!address;
  const expectedTotalCents = await expectedTotal(address);
  const response = await api.app.inject({
    method: "POST",
    url: "/api/v1/booking-requests",
    headers: { "idempotency-key": randomUUID() },
    payload: {
      location: onSite ? "on_site" : "detailcenter",
      ...(onSite ? { address } : {}),
      coveredGarage: null,
      vehicle: { category: onSite ? "suv" : "compact" },
      services: onSite ? ["interior", "exterior", "seats"] : ["interior"],
      slot: { startAt },
      customer: {
        firstName: "Gast",
        lastName: "Voorbeeld",
        email: `gast+${randomUUID().slice(0, 8)}@example.be`,
        phone: "0470 00 00 00",
      },
      expectedTotalCents,
    },
  });
  return { status: response.statusCode, json: JSON.parse(response.body) as Json };
}

/** Free start times of one day, as the public API answers them (guest unless a token is given). */
async function startTimes(day: string, address?: Address, bearer?: string) {
  const onSite = !!address;
  const r = await api.call("POST", "/api/v1/availability", bearer ?? null, {
    services: onSite ? ["interior", "exterior", "seats"] : ["interior"],
    vehicle: onSite ? "suv" : "compact",
    location: onSite ? "on_site" : "detailcenter",
    ...(onSite
      ? { postcode: address!.postcode, address: { street: address!.street, city: address!.city } }
      : {}),
    from: day,
    to: day,
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const data = r.json["data"] as Json;
  return {
    status: data["status"] as string,
    times: ((data["dates"] as Json[])[0]?.["slots"] ?? []).map((s: Json) => s["time"]) as string[],
    data,
  };
}

const version = async (id: string) =>
  (await api.t.pool.query(`SELECT version FROM app.booking_requests WHERE id = $1`, [id])).rows[0]
    .version as number;
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainError ? error.code : String(error);
  }
  return "OK";
};
const rowCount = async () =>
  (
    await api.t.pool.query(
      `SELECT (SELECT count(*) FROM app.booking_requests)::int AS requests,
              (SELECT count(*) FROM app.booking_request_items)::int AS items,
              (SELECT count(*) FROM app.audit_log)::int AS audits,
              (SELECT count(*) FROM app.email_outbox)::int AS mails`,
    )
  ).rows[0] as { requests: number; items: number; audits: number; mails: number };
async function setBuffer(value: number | null) {
  const current = await getSettingsAdmin(api.t.db, staff);
  return updateSettings(api.t.db, staff, {
    expectedVersion: current.version,
    patch: { travelBufferMinutes: value },
    requestId: "test-travel-buffer",
  });
}
/** Accepted, priced and agreed, so that staff may confirm it. */
async function readyToConfirm(id: string, cents: number) {
  await api.t.pool.query(
    `UPDATE app.booking_requests SET status = 'accepted', version = version + 1 WHERE id = $1`,
    [id],
  );
  await setFinalPrice(api.t.db, staff, {
    id,
    expectedVersion: await version(id),
    finalPriceCents: cents,
  });
  await agreeToFinalPrice(api.t.db, staff, {
    id,
    expectedVersion: await version(id),
    agreedPriceCents: cents,
    note: "Telefonisch akkoord",
  });
}

describe("travel buffer in the public availability answer and at submission", () => {
  test("on site after the Detailcenter: enough buffer is offered and accepted, too little is not", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00")); // Detailcenter 09:00–09:30
    const offered = await startTimes(day, ADDRESS_A);
    assert.equal(offered.status, "available");
    assert.ok(!offered.times.includes("09:30"), "no travel time left");
    assert.ok(offered.times.includes("10:00"), "09:30 + 30 minutes");
    // Not before either: on site 07:30–09:00 leaves no time to reach the Detailcenter.
    assert.ok(!offered.times.includes("07:30"));
    assert.ok(offered.times.includes("07:00"), "07:00–08:30 leaves exactly 30 minutes");

    const before = await rowCount();
    const refused = await bookHttp(localStart(day, "09:30"), ADDRESS_A);
    assert.equal(refused.status, 409);
    assert.equal(refused.json["error"]["code"], "TRAVEL_BUFFER_CONFLICT");
    assert.ok(!JSON.stringify(refused.json).includes("AW-"), "nothing about the other booking");
    assert.deepEqual(await rowCount(), before, "a refused request changes nothing");

    const accepted = await bookHttp(localStart(day, "10:00"), ADDRESS_A);
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    const row = await api.t.pool.query(
      `SELECT scheduled_start_at, scheduled_end_at, total_duration_minutes
       FROM app.booking_requests WHERE reference = $1`,
      [accepted.json["data"]["reference"]],
    );
    // The buffer is never treatment time: the stored slot is start + 90 minutes, not 120.
    assert.equal(row.rows[0].scheduled_start_at.toISOString(), localStart(day, "10:00"));
    assert.equal(row.rows[0].scheduled_end_at.toISOString(), localStart(day, "11:30"));
    assert.equal(row.rows[0].total_duration_minutes, 90);
  });

  test("Detailcenter directly after the Detailcenter needs no buffer", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00"));
    assert.ok((await startTimes(day)).times.includes("09:30"));
    assert.equal((await bookHttp(localStart(day, "09:30"))).status, 201);
  });

  test("Detailcenter directly after an on-site appointment is refused; after the buffer it is fine", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00"), { address: ADDRESS_A }); // on site 09:00–10:30
    const offered = await startTimes(day);
    assert.ok(!offered.times.includes("10:30"));
    assert.ok(offered.times.includes("11:00"));
    const refused = await bookHttp(localStart(day, "10:30"));
    assert.equal(refused.json["error"]["code"], "TRAVEL_BUFFER_CONFLICT");
    assert.equal((await bookHttp(localStart(day, "11:00"))).status, 201);
  });

  test("two different on-site addresses need the buffer, also for the same customer", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00"), { address: ADDRESS_A, customerId: kimId });
    const offered = await startTimes(day, ADDRESS_B, kimToken);
    assert.ok(!offered.times.includes("10:30"));
    assert.ok(offered.times.includes("11:00"));
    assert.equal(
      await code(reserve(localStart(day, "10:30"), { address: ADDRESS_B, customerId: kimId })),
      "TRAVEL_BUFFER_CONFLICT",
    );
    assert.equal(
      await code(reserve(localStart(day, "11:00"), { address: ADDRESS_B, customerId: kimId })),
      "OK",
    );
  });

  test("the same on-site address of the signed-in customer needs no buffer; others learn nothing", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00"), { address: ADDRESS_A, customerId: kimId });
    // Kim types the same address differently: same place, 10:30 directly after.
    const kim = await startTimes(day, ADDRESS_A_TYPED, kimToken);
    assert.ok(kim.times.includes("10:30"));
    // A guest or another customer typing Kim's address does not see whether Kim has an
    // appointment there: for them it is another place, so the buffer applies.
    const guest = await startTimes(day, ADDRESS_A);
    assert.ok(!guest.times.includes("10:30"));
    assert.ok(guest.times.includes("11:00"));
    assert.deepEqual(
      (await startTimes(day, ADDRESS_A, token(userId("louf417")))).times,
      guest.times,
    );
    // Submission agrees with what each of them was shown.
    assert.equal(
      await code(reserve(localStart(day, "10:30"), { address: ADDRESS_A, customerId: louId })),
      "TRAVEL_BUFFER_CONFLICT",
    );
    assert.equal(
      await code(
        reserve(localStart(day, "10:30"), { address: ADDRESS_A_TYPED, customerId: kimId }),
      ),
      "OK",
    );
  });

  test("the booking's own address snapshot decides, never the current customer profile", async () => {
    const day = nextDay();
    const first = await reserve(localStart(day, "09:00"), {
      address: ADDRESS_A,
      customerId: kimId,
    });
    // A later profile change (another default service address) does not move the appointment.
    await api.t.pool.query(
      `INSERT INTO app.customer_addresses
         (customer_id, kind, street, house_number, postcode, city, country, is_default)
       VALUES ($1, 'service', 'Proeflaan', '22', '9000', 'Gent', 'BE', true)`,
      [kimId],
    );
    const stored = await api.t.pool.query(
      `SELECT street, postcode, city FROM app.booking_requests WHERE id = $1`,
      [first.id],
    );
    assert.deepEqual(stored.rows[0], { street: "Teststraat 1", postcode: "9000", city: "Gent" });
    assert.ok((await startTimes(day, ADDRESS_A, kimToken)).times.includes("10:30"));
    assert.ok(!(await startTimes(day, ADDRESS_B, kimToken)).times.includes("10:30"));
  });

  test("an incomplete on-site address is conservatively another place", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00"), {
      address: { street: "Teststraat", postcode: "9000", city: "Gent" },
      customerId: kimId,
    });
    const offered = await startTimes(
      day,
      { street: "Teststraat", postcode: "9000", city: "Gent" },
      kimToken,
    );
    assert.ok(!offered.times.includes("10:30"));
  });

  test("the POST body is strict and the GET form still answers (without an address)", async () => {
    const day = nextDay();
    const unknown = await api.call("POST", "/api/v1/availability", null, {
      services: ["interior"],
      vehicle: "compact",
      location: "detailcenter",
      from: day,
      to: day,
      customerId: kimId,
    });
    assert.equal(unknown.status, 400);
    const get = await api.call(
      "GET",
      `/api/v1/availability?services=interior&vehicle=compact&location=detailcenter&from=${day}&to=${day}`,
    );
    assert.equal(get.status, 200);
    assert.deepEqual(
      (get.json["data"]["dates"] as Json[])[0]?.["slots"],
      (await startTimes(day)).data["dates"][0]["slots"],
    );
  });
});

describe("travel buffer under concurrency", () => {
  test("two parallel requests that together would leave too little travel time: one wins", async () => {
    const day = nextDay();
    const results = await Promise.all([
      bookHttp(localStart(day, "10:00")), // Detailcenter 10:00–10:30
      bookHttp(localStart(day, "10:30"), ADDRESS_A), // on site 10:30–12:00
    ]);
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409], JSON.stringify(results.map((r) => r.json)));
    const loser = results.find((r) => r.status === 409)!;
    assert.equal(loser.json["error"]["code"], "TRAVEL_BUFFER_CONFLICT");
    const rows = await api.t.pool.query(
      `SELECT count(*)::int AS n FROM app.booking_requests
       WHERE status <> 'cancelled' AND scheduled_start_at::date = $1::date`,
      [day],
    );
    assert.equal(rows.rows[0].n, 1);
  });

  test("two parallel requests with enough travel time both succeed", async () => {
    const day = nextDay();
    const results = await Promise.all([
      bookHttp(localStart(day, "09:00")),
      bookHttp(localStart(day, "10:00"), ADDRESS_A),
      bookHttp(localStart(day, "12:00")),
    ]);
    assert.deepEqual(
      results.map((r) => r.status),
      [201, 201, 201],
    );
  });

  test("many parallel requests around one appointment never leave a too short move", async () => {
    const day = nextDay();
    await reserve(localStart(day, "12:00"), { address: ADDRESS_A }); // on site 12:00–13:30
    const starts = ["11:00", "11:30", "13:30", "14:00", "10:30", "14:30"];
    await Promise.all(starts.map((time) => bookHttp(localStart(day, time))));
    const conflicts = await api.t.pool.query(
      `WITH s AS (
         SELECT location, street, scheduled_start_at, scheduled_end_at,
                lag(scheduled_end_at) OVER w AS prev_end, lag(location) OVER w AS prev_location
         FROM app.booking_requests
         WHERE status <> 'cancelled' AND scheduled_start_at::date = $1::date
         WINDOW w AS (ORDER BY scheduled_start_at))
       SELECT count(*)::int AS n FROM s
       WHERE prev_end IS NOT NULL AND location <> prev_location
         AND scheduled_start_at < prev_end + interval '30 minutes'`,
      [day],
    );
    assert.equal(conflicts.rows[0].n, 0);
  });
});

describe("cancellation and refusal release the travel time", () => {
  test("a customer cancels the on-site appointment: the Detailcenter start right after is offered", async () => {
    const day = nextDay();
    const onSite = await reserve(localStart(day, "09:00"), {
      address: ADDRESS_A,
      customerId: kimId,
    });
    assert.ok(!(await startTimes(day)).times.includes("10:30"));
    await cancelBookingRequest(
      api.t.db,
      { kind: "customer", customerId: kimId, clerkUserId: userId("kimf417") },
      {
        id: onSite.id,
        expectedVersion: await version(onSite.id),
      },
    );
    assert.ok((await startTimes(day)).times.includes("10:30"));
    assert.equal((await bookHttp(localStart(day, "10:30"))).status, 201);
  });

  test("staff refuse the request: the on-site start right after it is offered again", async () => {
    const day = nextDay();
    const center = await reserve(localStart(day, "09:00"));
    assert.ok(!(await startTimes(day, ADDRESS_B)).times.includes("09:30"));
    await cancelBookingRequest(api.t.db, staff, {
      id: center.id,
      expectedVersion: await version(center.id),
      reason: "Niet mogelijk",
    });
    assert.ok((await startTimes(day, ADDRESS_B)).times.includes("09:00"));
    assert.equal((await bookHttp(localStart(day, "09:30"), ADDRESS_B)).status, 201);
  });
});

describe("staff confirmation and rescheduling keep the buffer", () => {
  test("confirming at another start time checks the travel buffer, then succeeds at a valid one", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00")); // Detailcenter 09:00–09:30
    const onSite = await reserve(localStart(day, "13:00"), { address: ADDRESS_A });
    await readyToConfirm(onSite.id, 39700);
    const before = await rowCount();
    const refusal = await scheduleAppointment(api.t.db, staff, {
      id: onSite.id,
      expectedVersion: await version(onSite.id),
      startAt: new Date(localStart(day, "09:45")),
    }).catch((error: unknown) => error as DomainError);
    assert.ok(refusal instanceof DomainError);
    assert.equal(refusal.code, "TRAVEL_BUFFER_CONFLICT");
    assert.equal((refusal.details as Json)["gapMinutes"], 15);
    assert.equal((refusal.details as Json)["requiredMinutes"], 30);
    assert.match(String((refusal.details as Json)["reference"]), /^AW-/);
    assert.deepEqual(await rowCount(), before, "nothing changed");
    const kept = await api.t.pool.query(
      `SELECT status, scheduled_start_at FROM app.booking_requests WHERE id = $1`,
      [onSite.id],
    );
    assert.equal(kept.rows[0].status, "accepted");
    assert.equal(kept.rows[0].scheduled_start_at.toISOString(), localStart(day, "13:00"));
    const confirmed = await scheduleAppointment(api.t.db, staff, {
      id: onSite.id,
      expectedVersion: await version(onSite.id),
      startAt: new Date(localStart(day, "10:00")),
    });
    assert.equal(confirmed?.status, "confirmed");
  });

  test("rescheduling a confirmed appointment too close to another place is refused atomically", async () => {
    const day = nextDay();
    await reserve(localStart(day, "15:00"), { address: ADDRESS_B }); // on site 15:00–16:30
    const center = await reserve(localStart(day, "09:00"));
    await readyToConfirm(center.id, 14900);
    await scheduleAppointment(api.t.db, staff, {
      id: center.id,
      expectedVersion: await version(center.id),
      startAt: new Date(localStart(day, "09:00")),
    });
    assert.equal(
      await code(
        rescheduleAppointment(api.t.db, staff, {
          id: center.id,
          expectedVersion: await version(center.id),
          startAt: new Date(localStart(day, "14:15")),
        }),
      ),
      "TRAVEL_BUFFER_CONFLICT",
    );
    const kept = await api.t.pool.query(
      `SELECT status, scheduled_start_at FROM app.booking_requests WHERE id = $1`,
      [center.id],
    );
    assert.equal(kept.rows[0].status, "confirmed", "the original appointment stays");
    assert.equal(kept.rows[0].scheduled_start_at.toISOString(), localStart(day, "09:00"));
    assert.equal(
      await code(
        rescheduleAppointment(api.t.db, staff, {
          id: center.id,
          expectedVersion: await version(center.id),
          startAt: new Date(localStart(day, "14:00")),
        }),
      ),
      "OK",
    );
  });

  test("the admin API answers 409 TRAVEL_BUFFER_CONFLICT with the neighbouring reference", async () => {
    const day = nextDay();
    const neighbour = await reserve(localStart(day, "09:00"), { address: ADDRESS_A });
    const center = await reserve(localStart(day, "15:00"));
    await readyToConfirm(center.id, 14900);
    const r = await api.call(
      "POST",
      `/api/v1/admin/booking-requests/${center.id}/schedule`,
      ownerToken,
      {
        expectedVersion: await version(center.id),
        startAt: localStart(day, "10:30"),
      },
    );
    assert.equal(r.status, 409);
    assert.equal(r.json["error"]["code"], "TRAVEL_BUFFER_CONFLICT");
    assert.equal(r.json["error"]["reference"], neighbour.reference);
    assert.equal(r.json["error"]["requiredMinutes"], 30);
  });
});

describe("the owner sets the travel buffer", () => {
  test("validation: whole multiples of 5 from 0 to 240, null for not configured", () => {
    for (const ok of [0, 5, 30, 240, null])
      assert.equal(
        settingsPatch.safeParse({ expectedVersion: 1, travelBufferMinutes: ok }).success,
        true,
        String(ok),
      );
    for (const bad of [-5, 3, 7.5, 245, "30"])
      assert.equal(
        settingsPatch.safeParse({ expectedVersion: 1, travelBufferMinutes: bad }).success,
        false,
        String(bad),
      );
  });

  test("a buffer that would make the existing planning infeasible is refused; nothing changes", async () => {
    const day = nextDay();
    await setBuffer(0);
    const center = await reserve(localStart(day, "09:00")); // 09:00–09:30
    const onSite = await reserve(localStart(day, "09:30"), { address: ADDRESS_A }); // directly after
    const before = await getSettingsAdmin(api.t.db, staff);
    const audits = (await rowCount())["audits"];
    const refusal = await setBuffer(BUFFER).catch((error: unknown) => error as DomainError);
    assert.ok(refusal instanceof DomainError);
    assert.equal(refusal.code, "TRAVEL_BUFFER_SETTING_CONFLICT");
    const conflicts = (refusal.details as Json)["conflicts"] as Json[];
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]!["earlier"]["reference"], center.reference);
    assert.equal(conflicts[0]!["later"]["reference"], onSite.reference);
    assert.equal(conflicts[0]!["gapMinutes"], 0);
    assert.equal(conflicts[0]!["missingMinutes"], 30);
    assert.equal(conflicts[0]!["date"], day);
    const after = await getSettingsAdmin(api.t.db, staff);
    assert.equal(after.travelBufferMinutes, 0);
    assert.equal(after.version, before.version, "not saved");
    assert.equal((await rowCount())["audits"], audits, "no audit row for a refused change");
    const kept = await api.t.pool.query(
      `SELECT status, scheduled_start_at FROM app.booking_requests WHERE id = ANY($1)`,
      [[center.id, onSite.id]],
    );
    assert.ok(
      kept.rows.every((r) => r.status === "requested"),
      "nothing moved or cancelled",
    );

    // Through the admin API: 409 with the pairs, so the owner can correct the planning.
    const http = await api.call("PATCH", "/api/v1/admin/settings", ownerToken, {
      expectedVersion: after.version,
      travelBufferMinutes: BUFFER,
    });
    assert.equal(http.status, 409);
    assert.equal(http.json["error"]["code"], "TRAVEL_BUFFER_SETTING_CONFLICT");
    assert.equal(http.json["error"]["conflicts"].length, 1);

    // The owner corrects the planning through the normal flow, then saves again.
    await cancelBookingRequest(api.t.db, staff, {
      id: onSite.id,
      expectedVersion: await version(onSite.id),
      reason: "Verplaatst na overleg",
    });
    const saved = await setBuffer(BUFFER);
    assert.equal(saved.travelBufferMinutes, BUFFER);
  });

  test("a valid change is saved, audited and used by the next availability answer at once", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00"), { address: ADDRESS_A }); // 09:00–10:30
    assert.deepEqual((await startTimes(day)).times.filter((x) => x >= "10:30").slice(0, 1), [
      "11:00",
    ]);
    const audits = (await rowCount())["audits"];
    await setBuffer(0);
    assert.equal((await rowCount())["audits"], audits + 1);
    assert.ok((await startTimes(day)).times.includes("10:30"), "0 = explicitly no buffer");
    // Raising it again is checked against the whole planning (earlier tests left pairs exactly
    // 30 minutes apart, so 60 is refused and 30 is accepted).
    assert.equal(await code(setBuffer(60)), "TRAVEL_BUFFER_SETTING_CONFLICT");
    assert.equal((await getSettingsAdmin(api.t.db, staff)).travelBufferMinutes, 0);
    await setBuffer(BUFFER);
    assert.deepEqual((await startTimes(day)).times.filter((x) => x >= "10:30").slice(0, 1), [
      "11:00",
    ]);
  });

  test("not configured (null) is not 0: no on-site start times, the Detailcenter keeps working", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00"), { address: ADDRESS_A }); // on site 09:00–10:30
    await setBuffer(null);
    const onSite = await startTimes(day, ADDRESS_B);
    assert.equal(onSite.status, "travel_buffer_not_configured");
    assert.deepEqual(onSite.times, []);
    assert.match(onSite.data["message"], /nog niet volledig ingesteld/);
    const refused = await bookHttp(localStart(day, "14:00"), ADDRESS_B);
    assert.equal(refused.status, 422);
    assert.equal(refused.json["error"]["code"], "PLANNING_UNAVAILABLE");
    assert.equal(refused.json["error"]["status"], "travel_buffer_not_configured");
    const center = await startTimes(day);
    assert.equal(center.status, "available");
    // Each Detailcenter start of this day is directly before or after the on-site appointment
    // (09:00–10:30), so it needs a move of unknown length. Only starts at least 240 minutes away
    // (the largest buffer the owner can choose) are offered: from 14:30, nothing before.
    assert.equal(center.times[0], "14:30");
    assert.ok(!center.times.includes("14:00") && !center.times.includes("07:00"));
    // A Detailcenter day without on-site appointments works fully.
    const freeDay = nextDay();
    assert.equal((await startTimes(freeDay)).times.length, 28);
    await setBuffer(BUFFER);
    assert.equal((await startTimes(day, ADDRESS_B)).status, "available");
  });
});

describe("agenda", () => {
  test("shows the buffer and consecutive appointments that lie too close, without addresses", async () => {
    const day = nextDay();
    await setBuffer(0);
    const center = await reserve(localStart(day, "09:00"));
    const onSite = await reserve(localStart(day, "09:30"), { address: ADDRESS_B });
    // Then the planning is corrected the other way round: the buffer itself stays 0, so the
    // agenda shows nothing; with a buffer it shows the pair (here set directly, as a migration
    // or a manual database change could leave it).
    let view = await scheduleView(api.t.db, staff, { from: day, to: day });
    assert.equal(view.travelBufferMinutes, 0);
    assert.deepEqual(view.travelConflicts, []);
    await api.t.db.update(businessSettings).set({ travelBufferMinutes: 30 });
    view = await scheduleView(api.t.db, staff, { from: day, to: day });
    assert.deepEqual(view.travelConflicts, [
      {
        earlierReference: center.reference,
        laterReference: onSite.reference,
        gapMinutes: 0,
        missingMinutes: 30,
      },
    ]);
    const row = view.appointments.find((a) => a.id === onSite.id)!;
    assert.ok(!("street" in row) && !("city" in row) && !("postcode" in row));
    // The buffer is not treatment time: the appointment keeps its 90 minutes.
    assert.equal(row.totalDurationMinutes, 90);
    await cancelBookingRequest(api.t.db, staff, {
      id: onSite.id,
      expectedVersion: await version(onSite.id),
      reason: "Testopruiming",
    });
  });

  test("computeAvailability for staff compares every address (helper used by the engine)", async () => {
    const day = nextDay();
    await reserve(localStart(day, "09:00"), { address: ADDRESS_A, customerId: louId });
    const asKim = await computeAvailability(
      api.t.db,
      {
        services: ["interior", "exterior", "seats"],
        vehicle: "suv",
        location: "on_site",
        postcode: "9000",
        street: ADDRESS_A.street,
        city: ADDRESS_A.city,
        coveredGarage: null,
        from: day,
        to: day,
      },
      new Date(),
      { kind: "public", customerId: kimId },
    );
    assert.equal(asKim.travelBufferMinutes, BUFFER);
    assert.ok(
      !asKim.dates[0]!.slots.some((s) => s.time === "10:30"),
      "Lou's address stays private",
    );
  });
});
