/**
 * Account popup: GET /api/v1/me/appointments with real Clerk-format tokens on a temporary, migrated
 * and seeded PostgreSQL database. Upcoming and past groups with the lifecycle's own statuses,
 * server-side sorting and paging (no request missing from the history), and customer isolation:
 * the query can never name a customer, and another customer's request stays invisible.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { bookingRequests, customers, staffMembers } from "../src/db/schema/index.ts";
import { createBookingRequest } from "../src/repositories/booking-requests.ts";
import { completeAppointment } from "../src/services/booking-lifecycle.service.ts";
import { brussels, createAuthenticatedApi, dayAhead, token, type Json } from "./clerk-fixtures.ts";

let api: Awaited<ReturnType<typeof createAuthenticatedApi>>;
type Who = "owner" | "carla" | "daan" | "eva";
const ids = {} as Record<Who, string>;
const customerIds = {} as Record<Who, string>;
let ownerStaffId = "";
const A = "/api/v1/admin";
const ME = "/api/v1/me";
const call = (...args: Parameters<typeof api.call>) => api.call(...args);
const as = (who: Who) => token(ids[who]);

function expectError(response: { status: number; json: Json }, status: number, code: string) {
  assert.equal(response.status, status, JSON.stringify(response.json));
  assert.equal(response.json["error"]["code"], code, JSON.stringify(response.json));
}

let sequence = 0;
async function newRequest(who: Who, preferredInDays: number, extra: Record<string, unknown> = {}) {
  sequence += 1;
  const created = await createBookingRequest(api.t.db, {
    contact: {
      firstName: "Test",
      lastName: `Historiek${sequence}`,
      email: `historiek${sequence}@example.be`,
      phone: "0470 00 00 00",
      notes: "",
    },
    location: "detailcenter",
    coveredGarage: null,
    vehicle: "compact",
    services: ["interior", "exterior"],
    preferredDate: dayAhead(preferredInDays),
    preferredPeriod: "morning",
    customerId: customerIds[who],
    ...extra,
  });
  const [row] = await api.t.db
    .select()
    .from(bookingRequests)
    .where(eq(bookingRequests.id, created.id));
  return { id: created.id, reference: row!.reference };
}

const stored = async (id: string) =>
  (await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, id)))[0]!;

async function admin(id: string, action: string, body: Json = {}) {
  const response = await call("POST", `${A}/booking-requests/${id}/${action}`, as("owner"), {
    expectedVersion: (await stored(id)).version,
    ...body,
  });
  assert.equal(response.status, 200, `${action}: ${JSON.stringify(response.json)}`);
}

async function confirmAt(id: string, startAt: Date) {
  await admin(id, "accept");
  await admin(id, "final-price", { finalPriceCents: 22_800 });
  await admin(id, "customer-agreement", { agreedPriceCents: 22_800, note: "Telefonisch" });
  await admin(id, "schedule", { startAt: startAt.toISOString() });
}

const page = (who: Who, query: string) => call("GET", `${ME}/appointments?${query}`, as(who));
const refs = (response: { json: Json }) =>
  (response.json["data"] as Json[]).map((r) => r["reference"] as string);

before(async () => {
  api = await createAuthenticatedApi();
  ids.owner = api.identity.add("histeigenaar", "histeigenaar@example.be");
  ids.carla = api.identity.add("carla", "carla@example.be");
  ids.daan = api.identity.add("daan", "daan@example.be");
  ids.eva = api.identity.add("eva", "eva@example.be");
  const [owner] = await api.t.db
    .insert(staffMembers)
    .values({ clerkUserId: ids.owner, displayName: "Eigenaar", role: "owner" })
    .returning();
  ownerStaffId = owner!.id;
  for (const who of ["owner", "carla", "daan", "eva"] as const) {
    assert.equal((await call("GET", ME, as(who))).status, 200);
    const [row] = await api.t.db
      .select()
      .from(customers)
      .where(eq(customers.clerkUserId, ids[who]));
    customerIds[who] = row!.id;
  }
  // Planning needs durations and work hours (never defaults); every day 07:00–20:00.
  const durations = await call("PUT", `${A}/service-durations`, as("owner"), {
    changes: [
      {
        service: "interior",
        vehicle: null,
        location: null,
        durationMinutes: 120,
        expectedVersion: null,
      },
      {
        service: "exterior",
        vehicle: null,
        location: null,
        durationMinutes: 60,
        expectedVersion: null,
      },
    ],
  });
  assert.equal(durations.status, 200, JSON.stringify(durations.json));
  const week = (await call("GET", `${A}/detailing-work-hours`, as("owner"))).json["data"];
  const hours = await call("PUT", `${A}/detailing-work-hours`, as("owner"), {
    revision: week.revision,
    days: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      status: "open",
      opensAt: "07:00",
      closesAt: "20:00",
    })),
  });
  assert.equal(hours.status, 200, JSON.stringify(hours.json));
});

after(async () => {
  await api?.close();
});

describe("account popup: appointment history", () => {
  test("a customer without requests gets two empty groups", async () => {
    for (const group of ["upcoming", "past"]) {
      const response = await page("eva", `group=${group}`);
      assert.equal(response.status, 200, JSON.stringify(response.json));
      assert.deepEqual(response.json["data"], []);
      assert.deepEqual(response.json["page"], { page: 1, pageSize: 10, total: 0 });
    }
  });

  test("upcoming is soonest first, past most recent first, with the lifecycle's statuses", async () => {
    const later = await newRequest("carla", 40);
    const sooner = await newRequest("carla", 30);
    const confirmed = await newRequest("carla", 90);
    await confirmAt(confirmed.id, brussels(dayAhead(35), "09:00"));
    const cancelled = await newRequest("carla", 50);
    const cancel = await call(
      "POST",
      `${ME}/booking-requests/${cancelled.reference}/cancel`,
      as("carla"),
      { expectedVersion: (await stored(cancelled.id)).version },
    );
    assert.equal(cancel.status, 200, JSON.stringify(cancel.json));
    const done = await newRequest("carla", 60);
    const doneStart = brussels(dayAhead(45), "09:00");
    await confirmAt(done.id, doneStart);
    await completeAppointment(
      api.t.db,
      { kind: "staff", staffMemberId: ownerStaffId, role: "owner" },
      {
        id: done.id,
        expectedVersion: (await stored(done.id)).version,
        now: new Date(doneStart.getTime() + 60_000),
      },
    );

    const upcoming = await page("carla", "group=upcoming");
    assert.equal(upcoming.status, 200);
    // Preferred day 30, scheduled day 35, preferred day 40.
    assert.deepEqual(refs(upcoming), [sooner.reference, confirmed.reference, later.reference]);
    assert.deepEqual(
      (upcoming.json["data"] as Json[]).map((r) => r["status"]),
      ["requested", "confirmed", "requested"],
    );
    const shown = (upcoming.json["data"] as Json[])[1]!;
    assert.equal(shown["totalDurationMinutes"], 180, "duration snapshot");
    assert.ok(shown["scheduledStartAt"] && shown["scheduledEndAt"]);
    assert.ok(Array.isArray(shown["services"]));
    for (const hidden of ["id", "customerId", "contactEmail", "adminNotes", "idempotencyKey"])
      assert.equal(shown[hidden], undefined, hidden);

    const past = await page("carla", "group=past");
    // Completed (scheduled day 45) before cancelled (preferred day 50) — most recent first.
    assert.deepEqual(refs(past), [cancelled.reference, done.reference]);
    assert.deepEqual(
      (past.json["data"] as Json[]).map((r) => r["status"]),
      ["cancelled", "completed"],
    );
    assert.equal(past.json["page"]["total"], 2);
  });

  test("pages never skip or repeat a request, beyond the old limit of the list", async () => {
    const made: string[] = [];
    for (let i = 0; i < 7; i += 1) made.push((await newRequest("daan", 100 + i)).reference);
    const seen: string[] = [];
    for (let n = 1; n <= 4; n += 1) {
      const response = await page("daan", `group=upcoming&page=${n}&pageSize=2`);
      assert.equal(response.status, 200);
      assert.deepEqual(response.json["page"], { page: n, pageSize: 2, total: 7 });
      seen.push(...refs(response));
    }
    assert.deepEqual(seen, made, "every request once, soonest first");
  });

  test("the query is strict: no customer id, unknown group or oversized page", async () => {
    for (const query of [
      `group=upcoming&customerId=${customerIds.carla}`,
      "group=everything",
      "",
      "group=past&pageSize=500",
      "group=past&page=0",
    ])
      expectError(await page("daan", query), 400, "VALIDATION_ERROR");
  });

  test("a guest and an expired session get 401", async () => {
    const expired = token(ids.carla, { claims: { exp: Math.floor(Date.now() / 1000) - 120 } });
    for (const bearer of [null, expired])
      expectError(
        await call("GET", `${ME}/appointments?group=upcoming`, bearer),
        401,
        "UNAUTHENTICATED",
      );
  });
});

describe("account popup: customer isolation", () => {
  test("each customer sees only their own appointments", async () => {
    const carlas = new Set<string>();
    const daans = new Set<string>();
    for (const group of ["upcoming", "past"]) {
      for (const r of refs(await page("carla", `group=${group}&pageSize=50`))) carlas.add(r);
      for (const r of refs(await page("daan", `group=${group}&pageSize=50`))) daans.add(r);
    }
    const rows = await api.t.db.select().from(bookingRequests);
    for (const row of rows) {
      if (carlas.has(row.reference)) assert.equal(row.customerId, customerIds.carla);
      if (daans.has(row.reference)) assert.equal(row.customerId, customerIds.daan);
    }
    assert.ok(carlas.size > 0 && daans.size > 0);
    assert.equal([...carlas].filter((r) => daans.has(r)).length, 0);
  });

  test("another customer's detail is not found and cannot be cancelled", async () => {
    const theirs = await newRequest("daan", 120);
    expectError(
      await call("GET", `${ME}/booking-requests/${theirs.reference}`, as("carla")),
      404,
      "NOT_FOUND",
    );
    expectError(
      await call("POST", `${ME}/booking-requests/${theirs.reference}/cancel`, as("carla"), {
        expectedVersion: 1,
      }),
      404,
      "NOT_FOUND",
    );
    // A customer id in the body is refused, never used.
    expectError(
      await call("POST", `${ME}/booking-requests/${theirs.reference}/cancel`, as("carla"), {
        expectedVersion: 1,
        customerId: customerIds.daan,
      }),
      400,
      "VALIDATION_ERROR",
    );
    assert.equal((await stored(theirs.id)).status, "requested");
  });

  test("the owner's account popup shows only the owner's own requests, and staff rights stay", async () => {
    const own = await newRequest("owner", 130);
    const mine = refs(await page("owner", "group=upcoming&pageSize=50"));
    assert.deepEqual(mine, [own.reference]);
    const session = await call("GET", `${A}/session`, as("owner"));
    assert.equal(session.status, 200);
    assert.equal(session.json["data"]["role"], "owner");
    expectError(await call("GET", `${A}/session`, as("carla")), 403, "FORBIDDEN");
  });

  test("a profile change leaves the snapshot of earlier requests unchanged", async () => {
    const before = (await page("carla", "group=upcoming&pageSize=50")).json["data"] as Json[];
    const profile = (await call("GET", ME, as("carla"))).json["data"];
    const patched = await call("PATCH", ME, as("carla"), {
      expectedVersion: profile.version,
      accountType: "business",
      company: { companyName: "Historiek BV", vatNumber: "BE0403170701" },
      billingAddress: {
        street: "Proefstraat",
        houseNumber: "1",
        postcode: "9000",
        city: "Gent",
        country: "BE",
      },
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.json));
    const after = (await page("carla", "group=upcoming&pageSize=50")).json["data"] as Json[];
    assert.deepEqual(
      after.map((r) => [r["reference"], r["customerAccountType"], r["companyName"]]),
      before.map((r) => [r["reference"], r["customerAccountType"], r["companyName"]]),
    );
  });
});
