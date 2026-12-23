/**
 * F4.9: the customer portal's API (/api/v1/me) with real Clerk-format tokens on a temporary,
 * migrated and seeded PostgreSQL database: own requests only, cancellation through the booking
 * lifecycle (requested, under review and accepted only), history, audit, versions, concurrency
 * and a failing transaction. Assertions on stored data read the database directly.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { bookingRequests, customers, staffMembers } from "../src/db/schema/index.ts";
import { createBookingRequest } from "../src/repositories/booking-requests.ts";
import { completeAppointment } from "../src/services/booking-lifecycle.service.ts";
import { brussels, createAuthenticatedApi, dayAhead, token, type Json } from "./clerk-fixtures.ts";

let api: Awaited<ReturnType<typeof createAuthenticatedApi>>;
const ids = {} as Record<"owner" | "anna" | "bert", string>;
const customerIds = {} as Record<"owner" | "anna" | "bert", string>;
let ownerStaffId = "";
const A = "/api/v1/admin";
const ME = "/api/v1/me";
const call = (...args: Parameters<typeof api.call>) => api.call(...args);
const as = (who: keyof typeof ids) => token(ids[who]);

function expectError(response: { status: number; json: Json }, status: number, code: string) {
  assert.equal(response.status, status, JSON.stringify(response.json));
  assert.equal(response.json["error"]["code"], code, JSON.stringify(response.json));
}

let sequence = 0;
async function newRequest(who: keyof typeof ids, extra: Record<string, unknown> = {}) {
  sequence += 1;
  const created = await createBookingRequest(api.t.db, {
    contact: {
      firstName: "Test",
      lastName: `Portaal${sequence}`,
      email: `portaal${sequence}@example.be`,
      phone: "0470 00 00 00",
      notes: "",
    },
    location: "detailcenter",
    coveredGarage: null,
    vehicle: "compact",
    services: ["interior", "exterior"],
    preferredDate: dayAhead(20 + sequence),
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

let slotDay = 60;
async function confirm(id: string) {
  await admin(id, "accept");
  await admin(id, "final-price", { finalPriceCents: 22_800 });
  await admin(id, "customer-agreement", { agreedPriceCents: 22_800, note: "Telefonisch" });
  const startAt = brussels(dayAhead(slotDay++), "09:00");
  await admin(id, "schedule", { startAt: startAt.toISOString() });
  return startAt;
}

const cancel = async (who: keyof typeof ids, reference: string, body: Json, bearer?: string) =>
  call("POST", `${ME}/booking-requests/${reference}/cancel`, bearer ?? as(who), body);

before(async () => {
  api = await createAuthenticatedApi();
  ids.owner = api.identity.add("portaaleigenaar", "eigenaar@example.be");
  ids.anna = api.identity.add("anna", "anna@example.be");
  ids.bert = api.identity.add("bert", "bert@example.be");
  const [owner] = await api.t.db
    .insert(staffMembers)
    .values({ clerkUserId: ids.owner, displayName: "Eigenaar", role: "owner" })
    .returning();
  ownerStaffId = owner!.id;
  for (const who of ["owner", "anna", "bert"] as const) {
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

describe("customer portal: own data only", () => {
  test("a guest and an expired session get 401 everywhere", async () => {
    const { reference } = await newRequest("anna");
    const expired = token(ids.anna, { claims: { exp: Math.floor(Date.now() / 1000) - 120 } });
    for (const bearer of [null, expired]) {
      for (const [method, url] of [
        ["GET", ME],
        ["GET", `${ME}/booking-requests`],
        ["GET", `${ME}/booking-requests/${reference}`],
        ["POST", `${ME}/booking-requests/${reference}/cancel`],
      ] as const) {
        expectError(
          await call(method, url, bearer, method === "POST" ? { expectedVersion: 1 } : undefined),
          401,
          "UNAUTHENTICATED",
        );
      }
    }
  });

  test("the list and the detail show the customer's own requests with what the portal needs", async () => {
    const { reference } = await newRequest("anna", { services: ["interior", "seats"] });
    const list = await call("GET", `${ME}/booking-requests`, as("anna"));
    assert.equal(list.status, 200);
    const mine = list.json["data"] as Json[];
    assert.ok(mine.length >= 1);
    const row = mine.find((r) => r.reference === reference)!;
    assert.equal(row.services.length, 1, "one treatment");
    assert.equal(row.extras.length, 1, "one extra treatment");
    for (const hidden of ["id", "customerId", "contactEmail", "adminNotes", "idempotencyKey"])
      assert.equal(row[hidden], undefined, hidden);
    assert.equal(row.status, "requested");
    assert.equal(row.scheduledStartAt, null);

    const detail = (await call("GET", `${ME}/booking-requests/${reference}`, as("anna"))).json[
      "data"
    ];
    assert.ok(detail.items.length >= 2);
    assert.deepEqual(detail.items.map((i: Json) => i.role).sort(), ["extra", "main"]);
    assert.deepEqual(
      detail.history.map((h: Json) => [h.fromStatus, h.toStatus, h.actor]),
      [[null, "requested", "customer"]],
    );
    assert.equal(detail.history[0].note, undefined, "no notes in the customer's history");

    const others = (await call("GET", `${ME}/booking-requests`, as("bert"))).json["data"] as Json[];
    assert.equal(
      others.some((r) => r.reference === reference),
      false,
    );
  });

  test("someone else's request is not found, also for cancelling, and stays untouched", async () => {
    const { id, reference } = await newRequest("anna");
    expectError(
      await call("GET", `${ME}/booking-requests/${reference}`, as("bert")),
      404,
      "NOT_FOUND",
    );
    expectError(await cancel("bert", reference, { expectedVersion: 1 }), 404, "NOT_FOUND");
    assert.equal((await stored(id)).status, "requested");
    // A customer id or anything else in the body is refused, not used.
    expectError(
      await cancel("bert", reference, { expectedVersion: 1, customerId: customerIds.anna }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(await cancel("anna", "AW-0000-00000", { expectedVersion: 1 }), 404, "NOT_FOUND");
  });
});

describe("customer cancellation", () => {
  for (const [label, steps] of [
    ["requested", [] as string[]],
    ["under_review", ["review"]],
    ["accepted", ["accept"]],
  ] as const) {
    test(`cancels a request that is ${label}, with history and audit`, async () => {
      const { id, reference } = await newRequest("anna");
      for (const step of steps) await admin(id, step);
      const before = await stored(id);
      assert.equal(before.status, label);
      const response = await cancel("anna", reference, {
        expectedVersion: before.version,
        reason: "Andere plannen",
      });
      assert.equal(response.status, 200, JSON.stringify(response.json));
      assert.equal(response.json["data"].status, "cancelled");
      assert.ok(response.json["data"].cancelledAt);

      const after = await stored(id);
      assert.equal(after.status, "cancelled");
      assert.equal(after.cancelledByActor, "customer");
      assert.equal(after.version, before.version + 1);
      const events = await api.t.pool.query(
        `SELECT from_status, to_status, actor, customer_id, note FROM app.booking_status_events
          WHERE booking_request_id = $1 ORDER BY created_at`,
        [id],
      );
      const last = events.rows.at(-1);
      assert.deepEqual(
        [last.from_status, last.to_status, last.actor],
        [label, "cancelled", "customer"],
      );
      assert.equal(last.customer_id, customerIds.anna);
      assert.equal(last.note, "Andere plannen");
      assert.equal(events.rows.length, steps.length + 2, "earlier history is kept");
      const audit = await api.t.pool.query(
        `SELECT action, after, request_id, staff_member_id FROM app.audit_log
          WHERE entity = 'booking_request' AND entity_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [id],
      );
      assert.equal(audit.rows[0].after.status, "cancelled");
      assert.equal(audit.rows[0].staff_member_id, null);
      assert.ok(audit.rows[0].request_id);

      // The portal shows it as cancelled; a second cancellation is refused.
      const detail = (await call("GET", `${ME}/booking-requests/${reference}`, as("anna"))).json[
        "data"
      ];
      assert.equal(detail.status, "cancelled");
      assert.equal(detail.history.at(-1).toStatus, "cancelled");
      expectError(
        await cancel("anna", reference, { expectedVersion: after.version }),
        409,
        "INVALID_TRANSITION",
      );
      assert.equal((await stored(id)).version, after.version);
    });
  }

  test("a confirmed appointment cannot be cancelled online, also not by a staff member as customer", async () => {
    for (const who of ["anna", "owner"] as const) {
      const { id, reference } = await newRequest(who);
      await confirm(id);
      const before = await stored(id);
      const response = await cancel(who, reference, { expectedVersion: before.version });
      expectError(response, 409, "CONFIRMED_NOT_CANCELLABLE");
      assert.match(response.json["error"].message, /definitief bevestigd/);
      const after = await stored(id);
      assert.equal(after.status, "confirmed");
      assert.equal(after.version, before.version);
      assert.ok(after.scheduledStartAt);
    }
  });

  test("a completed appointment cannot be cancelled", async () => {
    const { id, reference } = await newRequest("anna");
    const startAt = await confirm(id);
    await completeAppointment(
      api.t.db,
      { kind: "staff", staffMemberId: ownerStaffId, role: "owner" },
      {
        id,
        expectedVersion: (await stored(id)).version,
        now: new Date(startAt.getTime() + 60_000),
      },
    );
    expectError(
      await cancel("anna", reference, { expectedVersion: (await stored(id)).version }),
      409,
      "INVALID_TRANSITION",
    );
    assert.equal((await stored(id)).status, "completed");
  });

  test("a stale version and two simultaneous cancellations: exactly one wins", async () => {
    const { id, reference } = await newRequest("anna");
    expectError(await cancel("anna", reference, { expectedVersion: 99 }), 409, "VERSION_CONFLICT");
    const version = (await stored(id)).version;
    const results = await Promise.all([
      cancel("anna", reference, { expectedVersion: version }),
      cancel("anna", reference, { expectedVersion: version }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const events = await api.t.pool.query(
      `SELECT count(*)::int AS n FROM app.booking_status_events WHERE booking_request_id = $1 AND to_status = 'cancelled'`,
      [id],
    );
    assert.equal(events.rows[0].n, 1);
  });

  test("the slot of a released appointment is free; cancelling the request keeps it free", async () => {
    const first = await newRequest("anna");
    const startAt = await confirm(first.id);
    await admin(first.id, "release", { note: "Klant vraagt ander moment" });
    assert.equal((await stored(first.id)).scheduledStartAt, null);
    const response = await cancel("anna", first.reference, {
      expectedVersion: (await stored(first.id)).version,
    });
    assert.equal(response.status, 200, JSON.stringify(response.json));
    // Another appointment fits exactly where the first one was.
    const second = await newRequest("bert");
    await admin(second.id, "accept");
    await admin(second.id, "final-price", { finalPriceCents: 22_800 });
    await admin(second.id, "customer-agreement", { agreedPriceCents: 22_800, note: "Telefonisch" });
    await admin(second.id, "schedule", { startAt: startAt.toISOString() });
    assert.equal((await stored(second.id)).status, "confirmed");
  });

  test("a failing transaction changes nothing", async () => {
    const { id, reference } = await newRequest("anna");
    const before = await stored(id);
    await api.t.pool.query(`
      CREATE FUNCTION app.f49_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'f49 test failure'; END $$;
      CREATE TRIGGER f49_fail BEFORE INSERT ON app.audit_log
        FOR EACH ROW WHEN (NEW.entity = 'booking_request') EXECUTE FUNCTION app.f49_fail();`);
    try {
      const response = await cancel("anna", reference, { expectedVersion: before.version });
      assert.equal(response.status, 500);
      assert.equal(
        JSON.stringify(response.json).includes("f49"),
        false,
        "no internals in the answer",
      );
    } finally {
      await api.t.pool.query(
        `DROP TRIGGER f49_fail ON app.audit_log; DROP FUNCTION app.f49_fail();`,
      );
    }
    const after = await stored(id);
    assert.equal(after.status, "requested");
    assert.equal(after.version, before.version);
    const events = await api.t.pool.query(
      `SELECT count(*)::int AS n FROM app.booking_status_events WHERE booking_request_id = $1`,
      [id],
    );
    assert.equal(events.rows[0].n, 1);
  });
});

describe("profile and account linking", () => {
  test("the profile is read and changed through /me; e-mail and ids cannot be sent", async () => {
    const me = (await call("GET", ME, as("bert"))).json["data"];
    const changed = await call("PATCH", ME, as("bert"), {
      phone: "+32470123456",
      expectedVersion: me.version,
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.json));
    assert.equal((await call("GET", ME, as("bert"))).json["data"].phone, "+32470123456");
    expectError(
      await call("PATCH", ME, as("bert"), {
        email: "x@example.be",
        expectedVersion: me.version + 1,
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  test("a guest request is linked only through a verified primary e-mail address", async () => {
    sequence += 1;
    const guest = await createBookingRequest(api.t.db, {
      contact: {
        firstName: "Cas",
        lastName: "Gast",
        email: "cas@example.be",
        phone: "0470 00 00 00",
        notes: "",
      },
      location: "detailcenter",
      coveredGarage: null,
      vehicle: "compact",
      services: ["interior"],
      preferredDate: dayAhead(90),
      preferredPeriod: "morning",
    });
    const unverified = api.identity.add("casniet", "cas@example.be", {
      primaryEmailVerified: false,
    });
    expectError(
      await call("GET", `${ME}/booking-requests`, token(unverified)),
      403,
      "EMAIL_NOT_VERIFIED",
    );
    assert.equal((await stored(guest.id)).customerId, null);

    const verified = api.identity.add("cas", "cas@example.be");
    const me = await call("GET", ME, token(verified));
    assert.equal(me.status, 200);
    assert.equal(me.json["data"].account.claimedRequests, 1);
    const list = (await call("GET", `${ME}/booking-requests`, token(verified))).json[
      "data"
    ] as Json[];
    assert.equal(list.length, 1);
    assert.equal(list[0]!.status, "requested");
  });
});
