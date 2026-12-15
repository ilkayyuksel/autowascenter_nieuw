/**
 * F2.4 booking lifecycle against a real temporary PostgreSQL database, through the service layer
 * (services/booking-lifecycle.service.ts) with controlled test principals. These principals are
 * built here only: in the running API every request is a guest until Clerk arrives in F3.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { bookingStatuses, type BookingStatus } from "../../packages/domain/src/index.ts";
import {
  auditLog,
  blockedPeriods,
  bookingRequests,
  customers,
  detailingWorkHours,
  requestQuotas,
  serviceDurations,
  serviceOffers,
  staffMembers,
} from "../src/db/schema/index.ts";
import type { Principal } from "../src/plugins/request-context.ts";
import {
  createBookingRequest,
  getBookingRequest,
  type CreateBookingRequestInput,
} from "../src/repositories/booking-requests.ts";
import { DomainError } from "../src/repositories/errors.ts";
import {
  agreeToFinalPrice,
  bookingHistory,
  cancelBookingRequest,
  changeStatus,
  completeAppointment,
  reschedule,
  scheduleAppointment,
  setFinalPrice,
} from "../src/services/booking-lifecycle.service.ts";
import { createTestDatabase, rejectsWith, tomorrow } from "./helpers.ts";

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let staff: Principal;
let inactiveStaff: Principal;
let alex: Principal & { kind: "customer" };
let sam: Principal & { kind: "customer" };
const guest: Principal = { kind: "guest" };

const ids = async (table: "services" | "vehicle_categories", slug: string) =>
  (await t.pool.query(`SELECT id FROM app.${table} WHERE slug = $1`, [slug])).rows[0].id as string;

/** Every day 08:00–18:00 unless a test says otherwise. */
async function standardWorkHours() {
  await t.db.delete(detailingWorkHours);
  await t.db
    .insert(detailingWorkHours)
    .values(
      [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "08:00", closesAt: "18:00" })),
    );
}

before(async () => {
  t = await createTestDatabase();
  const [owner, former] = await t.db
    .insert(staffMembers)
    .values([
      { clerkUserId: "user_owner", displayName: "Eigenaar", role: "owner" },
      { clerkUserId: "user_former", displayName: "Oud-medewerker", role: "staff", active: false },
    ])
    .returning();
  staff = { kind: "staff", staffMemberId: owner!.id, role: "owner" };
  inactiveStaff = { kind: "staff", staffMemberId: former!.id, role: "staff" };
  const [a, s] = await t.db
    .insert(customers)
    .values([
      {
        clerkUserId: "user_alex",
        firstName: "Alex",
        lastName: "Peeters",
        email: "alex@example.be",
        phone: "0470",
      },
      {
        clerkUserId: "user_sam",
        firstName: "Sam",
        lastName: "Jacobs",
        email: "sam@example.be",
        phone: "0471",
      },
    ])
    .returning();
  alex = { kind: "customer", customerId: a!.id, clerkUserId: "user_alex" };
  sam = { kind: "customer", customerId: s!.id, clerkUserId: "user_sam" };
  // Durations as the owner would enter them; nothing here is a default of the application.
  await t.db.insert(serviceDurations).values([
    { serviceId: await ids("services", "interior"), durationMinutes: 120 },
    { serviceId: await ids("services", "exterior"), durationMinutes: 60 },
  ]);
  await standardWorkHours();
});
after(async () => {
  await t?.drop();
});

// ---- helpers -----------------------------------------------------------------------------------

const dayAhead = (days: number) => tomorrow(new Date(Date.now() + (days - 1) * 86_400_000));

/** The instant of a wall-clock time in Europe/Brussels. */
function brussels(date: string, time: string): Date {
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

/** A free morning slot (08:00 Brussels) on its own day, far from the other tests' days. */
let nextSlotDay = 100;
const freeSlot = () => brussels(dayAhead(nextSlotDay++), "08:00");

let sequence = 0;
async function newRequest(overrides: Partial<CreateBookingRequestInput> = {}) {
  sequence += 1;
  const created = await createBookingRequest(t.db, {
    contact: {
      firstName: "Test",
      lastName: "Klant",
      email: `klant${sequence}@example.be`,
      phone: "0470 00 00 00",
      notes: "",
    },
    location: "detailcenter",
    coveredGarage: null,
    vehicle: "compact",
    services: ["interior", "exterior"], // 149 + 79 = €228, 120 + 60 = 180 minutes
    preferredDate: dayAhead(3),
    preferredPeriod: "morning",
    ...overrides,
  });
  return created.id;
}

async function row(id: string) {
  const [found] = await t.db.select().from(bookingRequests).where(eq(bookingRequests.id, id));
  assert.ok(found);
  return found;
}
const version = async (id: string) => (await row(id)).version;
const events = async (id: string) => (await getBookingRequest(t.db, id))!.events;

async function expectCode(promise: Promise<unknown>, code: string) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof DomainError, `expected DomainError ${code}, got ${String(error)}`);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected ${code}, but it succeeded`);
}

/** Final price + agreement recorded by staff (as after a phone call). */
async function priceAndAgreement(id: string, cents = 22800) {
  await setFinalPrice(t.db, staff, {
    id,
    expectedVersion: await version(id),
    finalPriceCents: cents,
  });
  await agreeToFinalPrice(t.db, staff, {
    id,
    expectedVersion: await version(id),
    agreedPriceCents: cents,
    note: "Telefonisch akkoord",
  });
}

/** Brings a fresh request to `status` through the real lifecycle; returns its id and slot. */
async function inStatus(status: BookingStatus, overrides: Partial<CreateBookingRequestInput> = {}) {
  const id = await newRequest(overrides);
  let start: Date | null = null;
  const go = async (to: BookingStatus) => {
    const expectedVersion = await version(id);
    if (to === "cancelled")
      return cancelBookingRequest(t.db, staff, { id, expectedVersion, reason: "Testannulering" });
    if (to === "confirmed") {
      start = freeSlot();
      return scheduleAppointment(t.db, staff, { id, expectedVersion, startAt: start });
    }
    if (to === "completed")
      return completeAppointment(t.db, staff, {
        id,
        expectedVersion,
        now: new Date(start!.getTime() + 3_600_000),
      });
    return changeStatus(t.db, staff, { id, expectedVersion, to });
  };
  const path: Record<BookingStatus, BookingStatus[]> = {
    requested: [],
    under_review: ["under_review"],
    accepted: ["accepted"],
    confirmed: ["accepted", "confirmed"],
    completed: ["accepted", "confirmed", "completed"],
    cancelled: ["cancelled"],
  };
  for (const to of path[status]) {
    if (to === "confirmed") await priceAndAgreement(id);
    await go(to);
  }
  if (status === "accepted") await priceAndAgreement(id);
  assert.equal((await row(id)).status, status);
  return { id, start: start as Date | null };
}

/** Attempts `to` with the service function a staff member would use. */
async function staffAttempt(id: string, to: BookingStatus, start: Date | null) {
  const expectedVersion = await version(id);
  if (to === "confirmed")
    return scheduleAppointment(t.db, staff, { id, expectedVersion, startAt: freeSlot() });
  if (to === "cancelled")
    return cancelBookingRequest(t.db, staff, { id, expectedVersion, reason: "Klant belde af" });
  if (to === "completed")
    return completeAppointment(t.db, staff, {
      id,
      expectedVersion,
      now: new Date((start ?? new Date()).getTime() + 3_600_000),
    });
  if (to === "requested") {
    // Not a target of any service function: the repository rule refuses it for every actor.
    const { transitionBookingRequest } = await import("../src/repositories/booking-requests.ts");
    return transitionBookingRequest(t.db, {
      id,
      expectedVersion,
      to,
      actor: { type: "staff", staffMemberId: (staff as { staffMemberId: string }).staffMemberId },
    });
  }
  return changeStatus(t.db, staff, { id, expectedVersion, to });
}

// ---- tests -------------------------------------------------------------------------------------

describe("status transitions", () => {
  test("every allowed and forbidden staff transition, with history and audit", async () => {
    const allowed: Record<BookingStatus, BookingStatus[]> = {
      requested: ["under_review", "accepted", "cancelled"],
      under_review: ["accepted", "cancelled"],
      accepted: ["confirmed", "cancelled"],
      confirmed: ["accepted", "completed", "cancelled"],
      completed: [],
      cancelled: [],
    };
    for (const from of bookingStatuses) {
      for (const to of bookingStatuses) {
        const { id, start } = await inStatus(from);
        const before = await row(id);
        const eventsBefore = (await events(id)).length;
        const audits = async () =>
          (await t.db.select().from(auditLog).where(eq(auditLog.entityId, id))).length;
        const auditsBefore = await audits();
        const label = `${from} → ${to}`;
        if (allowed[from].includes(to)) {
          await staffAttempt(id, to, start);
          const after = await row(id);
          assert.equal(after.status, to, label);
          assert.equal(after.version, before.version + 1, label);
          const history = await events(id);
          assert.equal(history.length, eventsBefore + 1, label);
          assert.deepEqual(
            [history.at(-1)?.fromStatus, history.at(-1)?.toStatus, history.at(-1)?.actor],
            [from, to, "staff"],
            label,
          );
          assert.equal(await audits(), auditsBefore + 1, `${label}: one audit row`);
        } else {
          const error = await expectCode(staffAttempt(id, to, start), "INVALID_TRANSITION");
          assert.ok(error, label);
          const after = await row(id);
          assert.equal(after.status, from, label);
          assert.equal(after.version, before.version, `${label}: nothing changed`);
          assert.equal((await events(id)).length, eventsBefore, label);
          assert.equal(await audits(), auditsBefore, label);
        }
      }
    }
  });

  test("the same transition twice: one wins, the other is refused; no duplicate event", async () => {
    const id = await newRequest();
    const results = await Promise.allSettled([
      changeStatus(t.db, staff, { id, expectedVersion: 1, to: "under_review" }),
      changeStatus(t.db, staff, { id, expectedVersion: 1, to: "under_review" }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.equal((rejected.reason as DomainError).code, "VERSION_CONFLICT");
    // Repeating it with the fresh version is not a transition at all.
    await expectCode(
      changeStatus(t.db, staff, { id, expectedVersion: 2, to: "under_review" }),
      "INVALID_TRANSITION",
    );
    assert.deepEqual(
      (await events(id)).map((e) => e.toStatus),
      ["requested", "under_review"],
    );
  });

  test("status change and audit are one transaction: if the audit fails, nothing changes", async () => {
    const id = await newRequest();
    await t.pool.query(`CREATE FUNCTION app.test_fail_audit() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END $$`);
    await t.pool.query(`CREATE TRIGGER test_fail_audit BEFORE INSERT ON app.audit_log
      FOR EACH ROW EXECUTE FUNCTION app.test_fail_audit()`);
    try {
      await assert.rejects(
        changeStatus(t.db, staff, { id, expectedVersion: 1, to: "under_review" }),
        /audit unavailable|Failed query/,
      );
    } finally {
      await t.pool.query(`DROP TRIGGER test_fail_audit ON app.audit_log`);
      await t.pool.query(`DROP FUNCTION app.test_fail_audit()`);
    }
    const unchanged = await row(id);
    assert.equal(unchanged.status, "requested");
    assert.equal(unchanged.version, 1);
    assert.equal((await events(id)).length, 1, "no status event without its audit row");
  });

  test("history and snapshots cannot be changed or deleted afterwards", async () => {
    const { id } = await inStatus("confirmed");
    const append = "23001";
    await rejectsWith(
      t.pool.query(
        `UPDATE app.booking_status_events SET note = 'x' WHERE booking_request_id = $1`,
        [id],
      ),
      append,
    );
    await rejectsWith(
      t.pool.query(`DELETE FROM app.booking_status_events WHERE booking_request_id = $1`, [id]),
      append,
    );
    await rejectsWith(t.pool.query(`DELETE FROM app.audit_log WHERE entity_id = $1`, [id]), append);
    // Deleting the request would cascade into its history: refused as well.
    await rejectsWith(t.pool.query(`DELETE FROM app.booking_requests WHERE id = $1`, [id]), append);
    await rejectsWith(
      t.pool.query(`DELETE FROM app.booking_request_items WHERE booking_request_id = $1`, [id]),
      append,
    );
    for (const column of [
      "total_cents = 1",
      "services_subtotal_cents = 1",
      "price_kind = 'from'",
      "reference = 'AW-2000-00001'",
      "preferred_date = preferred_date + 1",
    ]) {
      await rejectsWith(
        t.pool.query(`UPDATE app.booking_requests SET ${column} WHERE id = $1`, [id]),
        append,
      );
    }
    await rejectsWith(
      t.pool.query(
        `UPDATE app.booking_request_items SET amount_cents = 1 WHERE booking_request_id = $1`,
        [id],
      ),
      append,
    );
    await rejectsWith(
      t.pool.query(
        `UPDATE app.booking_request_items SET service_name = 'x' WHERE booking_request_id = $1`,
        [id],
      ),
      append,
    );
    // Working columns stay editable.
    await t.pool.query(
      `UPDATE app.booking_requests SET admin_notes = 'Sleutel aan de balie' WHERE id = $1`,
      [id],
    );
    await t.pool.query(
      `UPDATE app.booking_request_items SET duration_minutes = duration_minutes WHERE booking_request_id = $1`,
      [id],
    );
  });
});

describe("authorisation boundary", () => {
  test("guests, other customers, customers on staff actions and inactive staff are refused", async () => {
    const id = await newRequest({ customerId: alex.customerId });
    const target = { id, expectedVersion: 1 };
    for (const attempt of [
      () => changeStatus(t.db, guest, { ...target, to: "under_review" }),
      () => cancelBookingRequest(t.db, guest, target),
      () => setFinalPrice(t.db, guest, { ...target, finalPriceCents: 100 }),
      () => agreeToFinalPrice(t.db, guest, { ...target, agreedPriceCents: 100 }),
      () => scheduleAppointment(t.db, guest, { ...target, startAt: freeSlot() }),
      () => bookingHistory(t.db, guest, id),
    ]) {
      await expectCode(attempt(), "UNAUTHENTICATED");
    }
    for (const attempt of [
      () => changeStatus(t.db, alex, { ...target, to: "accepted" }),
      () => setFinalPrice(t.db, alex, { ...target, finalPriceCents: 100 }),
      () => scheduleAppointment(t.db, alex, { ...target, startAt: freeSlot() }),
      () => completeAppointment(t.db, alex, target),
      () => reschedule(t.db, alex, target),
    ]) {
      await expectCode(attempt(), "FORBIDDEN");
    }
    await expectCode(cancelBookingRequest(t.db, sam, target), "NOT_FOUND");
    await expectCode(bookingHistory(t.db, sam, id), "NOT_FOUND");
    await expectCode(
      changeStatus(t.db, inactiveStaff, { ...target, to: "under_review" }),
      "FORBIDDEN",
    );
    await expectCode(
      changeStatus(
        t.db,
        { kind: "staff", staffMemberId: randomUUID(), role: "owner" },
        {
          ...target,
          to: "under_review",
        },
      ),
      "FORBIDDEN",
    );
    assert.equal((await row(id)).version, 1, "nothing changed");
    assert.equal((await bookingHistory(t.db, alex, id)).request.id, id);
  });
});

describe("final price and customer agreement", () => {
  test("a from-price or price on request never becomes the final price by itself", async () => {
    const from = await newRequest({ services: ["polish-1"] }); // from €299
    const onRequest = await newRequest({ vehicle: "camper" }); // everything on request
    for (const id of [from, onRequest]) {
      await changeStatus(t.db, staff, { id, expectedVersion: 1, to: "accepted" });
      const accepted = await row(id);
      assert.equal(accepted.finalPriceCents, null);
      assert.equal(accepted.customerAgreedAt, null);
    }
    await t.db.insert(serviceDurations).values({
      serviceId: await ids("services", "polish-1"),
      durationMinutes: 240,
    });
    const blocked = await expectCode(
      scheduleAppointment(t.db, staff, { id: from, expectedVersion: 2, startAt: freeSlot() }),
      "CONFIRMATION_BLOCKED",
    );
    assert.deepEqual(
      (blocked.details as { code: string }[]).map((p) => p.code),
      ["final_price_missing", "customer_agreement_missing"],
    );
    assert.equal((await row(onRequest)).totalCents, null, "the snapshot stays on request");
    await priceAndAgreement(onRequest, 41000);
    const confirmed = await scheduleAppointment(t.db, staff, {
      id: onRequest,
      expectedVersion: await version(onRequest),
      startAt: freeSlot(),
    });
    assert.equal(confirmed?.status, "confirmed");
    const stored = await row(onRequest);
    assert.equal(stored.finalPriceCents, 41000);
    assert.equal(stored.customerAgreedPriceCents, 41000);
    assert.ok(stored.customerAgreedAt && stored.finalPriceSetAt);
    assert.equal(stored.totalCents, null, "the original snapshot is kept next to the final price");
  });

  test("an agreement is for one amount: a changed final price needs a new agreement", async () => {
    const id = await newRequest({ customerId: alex.customerId });
    await changeStatus(t.db, staff, { id, expectedVersion: 1, to: "accepted" });
    await expectCode(
      agreeToFinalPrice(t.db, alex, { id, expectedVersion: 2, agreedPriceCents: 22800 }),
      "FINAL_PRICE_MISSING",
    );
    await setFinalPrice(t.db, staff, { id, expectedVersion: 2, finalPriceCents: 24000 });
    const priced = await row(id);
    assert.equal(priced.finalPriceCents, 24000);
    assert.ok(priced.finalPriceSetAt);
    assert.equal((priced.finalPriceBasis as { totalCents: number }).totalCents, 22800);

    // The customer saw an older amount: nothing is stored.
    const changed = await expectCode(
      agreeToFinalPrice(t.db, alex, { id, expectedVersion: 3, agreedPriceCents: 22800 }),
      "FINAL_PRICE_CHANGED",
    );
    assert.deepEqual(changed.details, { finalPriceCents: 24000 });
    await expectCode(
      agreeToFinalPrice(t.db, sam, { id, expectedVersion: 3, agreedPriceCents: 24000 }),
      "NOT_FOUND",
    );
    await agreeToFinalPrice(t.db, alex, { id, expectedVersion: 3, agreedPriceCents: 24000 });
    const agreed = await row(id);
    assert.equal(agreed.customerAgreedPriceCents, 24000);
    assert.ok(agreed.customerAgreedAt);

    // Same amount again (e.g. after a price review): the agreement stays.
    await setFinalPrice(t.db, staff, { id, expectedVersion: 4, finalPriceCents: 24000 });
    assert.equal((await row(id)).customerAgreedPriceCents, 24000);
    // Another amount: the agreement is gone, confirmation is blocked until the customer agrees.
    await setFinalPrice(t.db, staff, { id, expectedVersion: 5, finalPriceCents: 23000 });
    const cleared = await row(id);
    assert.equal(cleared.customerAgreedAt, null);
    assert.equal(cleared.customerAgreedPriceCents, null);
    const blocked = await expectCode(
      scheduleAppointment(t.db, staff, { id, expectedVersion: 6, startAt: freeSlot() }),
      "CONFIRMATION_BLOCKED",
    );
    assert.deepEqual(
      (blocked.details as { code: string }[]).map((p) => p.code),
      ["customer_agreement_missing"],
    );

    // Staff record an agreement given by phone only with a note.
    await expectCode(
      agreeToFinalPrice(t.db, staff, { id, expectedVersion: 6, agreedPriceCents: 23000 }),
      "NOTE_REQUIRED",
    );
    await agreeToFinalPrice(t.db, staff, {
      id,
      expectedVersion: 6,
      agreedPriceCents: 23000,
      note: "Akkoord per e-mail",
    });

    // The database refuses an agreement that does not match the final price.
    await rejectsWith(
      t.pool.query(
        `UPDATE app.booking_requests SET customer_agreed_price_cents = 1 WHERE id = $1`,
        [id],
      ),
      "23514",
      "booking_requests_agreement_matches_final_price",
    );

    const audits = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, id))
      .orderBy(auditLog.id);
    assert.deepEqual(
      audits.map((a) => {
        const after = a.after as Record<string, unknown>;
        return [after["change"], after["actor"], after["customerAgreedPriceCents"] ?? null];
      }),
      [
        ["status", "staff", null],
        ["final_price", "staff", null],
        ["customer_agreement", "customer", 24000],
        ["final_price", "staff", 24000],
        ["final_price", "staff", null],
        ["customer_agreement", "staff", 23000],
      ],
    );

    await scheduleAppointment(t.db, staff, { id, expectedVersion: 7, startAt: freeSlot() });
    await expectCode(
      setFinalPrice(t.db, staff, { id, expectedVersion: 8, finalPriceCents: 1 }),
      "INVALID_STATE",
    );
    await expectCode(
      agreeToFinalPrice(t.db, alex, { id, expectedVersion: 8, agreedPriceCents: 23000 }),
      "INVALID_STATE",
    );
  });

  test("a price change between request and appointment is never confirmed silently", async () => {
    const interior = await ids("services", "interior");
    const compact = await ids("vehicle_categories", "compact");
    const offer = and(
      eq(serviceOffers.serviceId, interior),
      eq(serviceOffers.vehicleCategoryId, compact),
      eq(serviceOffers.location, "detailcenter"),
    );
    try {
      // 1. The customer requests at today's price: interior €149 + exterior €79.
      const id = await newRequest({ customerId: alex.customerId });
      assert.equal((await row(id)).totalCents, 22800);
      // 2. The catalogue price rises in the meantime.
      await t.db.update(serviceOffers).set({ amountCents: 15900 }).where(offer);
      // 3. Staff review the request and 4. set the final price against the current catalogue.
      await changeStatus(t.db, staff, { id, expectedVersion: 1, to: "under_review" });
      await setFinalPrice(t.db, staff, { id, expectedVersion: 2, finalPriceCents: 23800 });
      const basis = (await row(id)).finalPriceBasis as { totalCents: number };
      assert.equal(
        basis.totalCents,
        23800,
        "the final price was set knowing the new catalogue price",
      );
      // 5. The customer agrees, 6. only then the appointment can be planned.
      await expectCode(
        scheduleAppointment(t.db, staff, { id, expectedVersion: 3, startAt: freeSlot() }),
        "INVALID_TRANSITION",
      );
      await agreeToFinalPrice(t.db, alex, { id, expectedVersion: 3, agreedPriceCents: 23800 });
      await changeStatus(t.db, staff, { id, expectedVersion: 4, to: "accepted" });

      // The catalogue changes again after the agreement: staff must review before confirming.
      await t.db.update(serviceOffers).set({ amountCents: 16900 }).where(offer);
      const review = await expectCode(
        scheduleAppointment(t.db, staff, { id, expectedVersion: 5, startAt: freeSlot() }),
        "PRICE_REVIEW_REQUIRED",
      );
      assert.equal(
        (review.details as { currentBasis: { totalCents: number } }).currentBasis.totalCents,
        24800,
      );
      // Staff keep the agreed amount explicitly: the agreement stays valid for that amount.
      await setFinalPrice(t.db, staff, {
        id,
        expectedVersion: 5,
        finalPriceCents: 23800,
        note: "Afgesproken prijs behouden",
      });
      const confirmed = await scheduleAppointment(t.db, staff, {
        id,
        expectedVersion: 6,
        startAt: freeSlot(),
      });
      assert.equal(confirmed?.status, "confirmed");

      // History: the request snapshot is untouched, the final price and agreement are separate.
      const stored = await getBookingRequest(t.db, id);
      assert.equal(stored?.request.totalCents, 22800);
      assert.deepEqual(
        stored?.items.map((i) => [i.serviceSlug, i.amountCents]),
        [
          ["interior", 14900],
          ["exterior", 7900],
        ],
      );
      assert.equal(stored?.request.finalPriceCents, 23800);
      assert.equal(stored?.request.customerAgreedPriceCents, 23800);
      const priceAudits = await t.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, id), eq(auditLog.action, "update")))
        .orderBy(auditLog.id);
      assert.deepEqual(
        priceAudits.map(
          (a) =>
            (a.after as { finalPriceBasis?: { totalCents: number } }).finalPriceBasis?.totalCents ??
            null,
        ),
        [23800, null, 24800],
        "every final price keeps the catalogue price it was based on",
      );
    } finally {
      await t.db.update(serviceOffers).set({ amountCents: 14900 }).where(offer);
    }
  });

  test("treatments must still be offered at confirmation", async () => {
    const { id } = await inStatus("accepted");
    const exterior = await ids("services", "exterior");
    const compact = await ids("vehicle_categories", "compact");
    const offer = and(
      eq(serviceOffers.serviceId, exterior),
      eq(serviceOffers.vehicleCategoryId, compact),
      eq(serviceOffers.location, "detailcenter"),
    );
    await t.db.update(serviceOffers).set({ available: false }).where(offer);
    try {
      const error = await expectCode(
        scheduleAppointment(t.db, staff, {
          id,
          expectedVersion: await version(id),
          startAt: freeSlot(),
        }),
        "SELECTION_INVALID",
      );
      assert.deepEqual(error.details, [{ code: "not_offered", services: ["exterior"] }]);
    } finally {
      await t.db.update(serviceOffers).set({ available: true }).where(offer);
    }
  });
});

describe("durations, work hours and blocked periods", () => {
  test("missing durations block confirmation, never the request; total is the sum", async () => {
    const id = await newRequest({ services: ["interior", "exterior", "seats"] });
    const created = await getBookingRequest(t.db, id);
    assert.equal(created?.request.totalDurationMinutes, null);
    assert.deepEqual(
      created?.items.map((i) => i.durationMinutes),
      [120, 60, null],
    );
    await changeStatus(t.db, staff, { id, expectedVersion: 1, to: "accepted" });
    await priceAndAgreement(id, 29700);
    const missing = await expectCode(
      scheduleAppointment(t.db, staff, { id, expectedVersion: 4, startAt: freeSlot() }),
      "DURATION_NOT_CONFIGURED",
    );
    assert.deepEqual(missing.details, [{ code: "duration_not_configured", services: ["seats"] }]);
    assert.equal((await row(id)).status, "accepted");

    // The owner configures it; a vehicle-specific value wins over the service default.
    const seats = await ids("services", "seats");
    const compact = await ids("vehicle_categories", "compact");
    await t.db.insert(serviceDurations).values([
      { serviceId: seats, durationMinutes: 45 },
      {
        serviceId: await ids("services", "interior"),
        vehicleCategoryId: compact,
        durationMinutes: 100,
      },
    ]);
    try {
      const start = freeSlot();
      const confirmed = await scheduleAppointment(t.db, staff, {
        id,
        expectedVersion: 4,
        startAt: start,
      });
      assert.equal(
        confirmed?.scheduledEndAt?.getTime(),
        start.getTime() + (100 + 60 + 45) * 60_000,
      );
      const stored = await getBookingRequest(t.db, id);
      assert.equal(stored?.request.totalDurationMinutes, 205);
      assert.deepEqual(
        stored?.items.map((i) => i.durationMinutes),
        [100, 60, 45],
      );
    } finally {
      await t.pool.query(
        `DELETE FROM app.service_durations WHERE service_id = $1 OR vehicle_category_id = $2`,
        [seats, compact],
      );
    }
  });

  test("the appointment must fit configured detailing work hours", async () => {
    const { id } = await inStatus("accepted"); // 180 minutes
    const date = dayAhead(nextSlotDay++);
    const weekday = ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
    const attempt = (time: string) =>
      scheduleAppointment(t.db, staff, { id, expectedVersion: 4, startAt: brussels(date, time) });
    try {
      await t.db.delete(detailingWorkHours).where(eq(detailingWorkHours.weekday, weekday));
      await expectCode(attempt("09:00"), "WORK_HOURS_NOT_CONFIGURED");
      await t.db.insert(detailingWorkHours).values({ weekday, closed: true });
      await expectCode(attempt("09:00"), "SCHEDULE_CLOSED_DAY");
      await t.db
        .update(detailingWorkHours)
        .set({ closed: false, opensAt: "09:00", closesAt: "17:00" })
        .where(eq(detailingWorkHours.weekday, weekday));
      await expectCode(attempt("08:30"), "SCHEDULE_OUTSIDE_WORK_HOURS"); // starts too early
      await expectCode(attempt("14:30"), "SCHEDULE_OUTSIDE_WORK_HOURS"); // ends 17:30
      await expectCode(attempt("23:00"), "SCHEDULE_OUTSIDE_WORK_HOURS"); // runs past midnight
      const confirmed = await attempt("14:00"); // ends exactly at closing time
      assert.equal(confirmed?.status, "confirmed");
    } finally {
      await standardWorkHours();
    }
  });

  test("blocked periods: full days and time ranges block, an adjacent block does not", async () => {
    const { id } = await inStatus("accepted");
    const date = dayAhead(nextSlotDay++);
    const attempt = () =>
      scheduleAppointment(t.db, staff, {
        id,
        expectedVersion: 4,
        startAt: brussels(date, "10:00"),
      });
    try {
      await t.db
        .insert(blockedPeriods)
        .values({ startsOn: date, endsOn: date, reason: "Vakantie" });
      await expectCode(attempt(), "SCHEDULE_BLOCKED");
      await t.db.delete(blockedPeriods);
      await t.db.insert(blockedPeriods).values({
        startsOn: date,
        endsOn: date,
        startTime: "12:30",
        endTime: "14:00",
        reason: "Levering",
      });
      await expectCode(attempt(), "SCHEDULE_BLOCKED"); // 10:00–13:00 overlaps 12:30
      await t.db.delete(blockedPeriods);
      await t.db.insert(blockedPeriods).values({
        startsOn: date,
        endsOn: date,
        startTime: "13:00",
        endTime: "14:00",
        reason: "Levering",
      });
      assert.equal((await attempt())?.status, "confirmed", "ends exactly when the block starts");
    } finally {
      await t.db.delete(blockedPeriods);
    }
  });
});

describe("capacity: one detailing team", () => {
  test("no overlap between Detailcenter and on-site appointments; adjacent is fine", async () => {
    const date = dayAhead(nextSlotDay++);
    const centre = await inStatus("accepted");
    const onSite = await inStatus("accepted", {
      location: "on_site",
      postcode: "9100",
      street: "Teststraat 1",
      city: "Sint-Niklaas",
    });
    await scheduleAppointment(t.db, staff, {
      id: centre.id,
      expectedVersion: 4,
      startAt: brussels(date, "08:00"), // until 11:00
    });
    const conflict = await expectCode(
      scheduleAppointment(t.db, staff, {
        id: onSite.id,
        expectedVersion: 4,
        startAt: brussels(date, "10:30"),
      }),
      "SCHEDULE_CONFLICT",
    );
    assert.match(String((conflict.details as { reference: string }).reference), /^AW-/);
    const adjacent = await scheduleAppointment(t.db, staff, {
      id: onSite.id,
      expectedVersion: 4,
      startAt: brussels(date, "11:00"),
    });
    assert.equal(adjacent?.status, "confirmed");
  });

  test("parallel confirmations: one slot, one winner; a double click confirms once", async () => {
    const date = dayAhead(nextSlotDay++);
    const a = await inStatus("accepted");
    const b = await inStatus("accepted");
    const results = await Promise.allSettled([
      scheduleAppointment(t.db, staff, {
        id: a.id,
        expectedVersion: 4,
        startAt: brussels(date, "09:00"),
      }),
      scheduleAppointment(t.db, staff, {
        id: b.id,
        expectedVersion: 4,
        startAt: brussels(date, "10:00"),
      }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(
      (
        (results.find((r) => r.status === "rejected") as PromiseRejectedResult)
          .reason as DomainError
      ).code,
      "SCHEDULE_CONFLICT",
    );

    const c = await inStatus("accepted");
    const slot = freeSlot();
    const twice = await Promise.allSettled([
      scheduleAppointment(t.db, staff, { id: c.id, expectedVersion: 4, startAt: slot }),
      scheduleAppointment(t.db, staff, { id: c.id, expectedVersion: 4, startAt: slot }),
    ]);
    assert.deepEqual(
      twice.map((r) => (r.status === "fulfilled" ? "ok" : (r.reason as DomainError).code)).sort(),
      ["VERSION_CONFLICT", "ok"],
    );
    assert.deepEqual((await events(c.id)).filter((e) => e.toStatus === "confirmed").length, 1);
  });
});

describe("cancellation, rescheduling and completion", () => {
  test("customers cancel their own unconfirmed requests; a confirmed one only via staff", async () => {
    for (const status of ["requested", "under_review", "accepted"] as const) {
      const { id } = await inStatus(status, { customerId: alex.customerId });
      await cancelBookingRequest(t.db, alex, { id, expectedVersion: await version(id) });
      const cancelled = await row(id);
      assert.equal(cancelled.status, "cancelled");
      assert.equal(cancelled.cancelledByActor, "customer");
      const last = (await events(id)).at(-1);
      assert.deepEqual([last?.actor, last?.customerId], ["customer", alex.customerId]);
    }
    for (const status of ["confirmed", "completed", "cancelled"] as const) {
      const { id } = await inStatus(status, { customerId: alex.customerId });
      await expectCode(
        cancelBookingRequest(t.db, alex, { id, expectedVersion: await version(id) }),
        "INVALID_TRANSITION",
      );
    }
    const { id } = await inStatus("confirmed", { customerId: alex.customerId });
    await expectCode(
      cancelBookingRequest(t.db, staff, { id, expectedVersion: await version(id) }),
      "REASON_REQUIRED",
    );
  });

  test("cancelling or rescheduling a confirmed appointment releases its slot", async () => {
    const first = await inStatus("confirmed");
    const slot = first.start!;
    const waiting = await inStatus("accepted");
    await expectCode(
      scheduleAppointment(t.db, staff, { id: waiting.id, expectedVersion: 4, startAt: slot }),
      "SCHEDULE_CONFLICT",
    );
    await cancelBookingRequest(t.db, staff, {
      id: first.id,
      expectedVersion: await version(first.id),
      reason: "Klant ziek",
    });
    const cancelled = await row(first.id);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.scheduledStartAt?.getTime(), slot.getTime(), "times kept for history");
    assert.equal(cancelled.cancellationReason, "Klant ziek");
    await scheduleAppointment(t.db, staff, { id: waiting.id, expectedVersion: 4, startAt: slot });
    assert.equal((await row(waiting.id)).status, "confirmed", "the freed slot can be used");

    // Rescheduling: confirmed → accepted clears the slot; confirming again needs a free slot.
    await reschedule(t.db, staff, {
      id: waiting.id,
      expectedVersion: 5,
      note: "Klant vraagt later",
    });
    const replanned = await row(waiting.id);
    assert.equal(replanned.status, "accepted");
    assert.equal(replanned.scheduledStartAt, null);
    assert.equal(replanned.customerAgreedPriceCents, 22800, "the agreement stays");
    const other = await inStatus("accepted");
    await scheduleAppointment(t.db, staff, { id: other.id, expectedVersion: 4, startAt: slot });
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entityId, waiting.id));
    assert.ok(audits.some((a) => (a.after as { change: string }).change === "reschedule"));
  });

  test("completion only after the start; completed and cancelled are final", async () => {
    const { id, start } = await inStatus("confirmed");
    await expectCode(
      completeAppointment(t.db, staff, {
        id,
        expectedVersion: await version(id),
        now: new Date(start!.getTime() - 60_000),
      }),
      "NOT_STARTED",
    );
    await completeAppointment(t.db, staff, {
      id,
      expectedVersion: await version(id),
      now: new Date(start!.getTime() + 60_000),
    });
    for (const attempt of [
      () => cancelBookingRequest(t.db, staff, { id, expectedVersion: 6, reason: "Te laat" }),
      () => changeStatus(t.db, staff, { id, expectedVersion: 6, to: "accepted" }),
    ]) {
      await expectCode(attempt(), "INVALID_TRANSITION");
    }
  });
});

describe("daily limit of booking requests", () => {
  const quota = (subject: string, max = 3) => ({ dailyQuota: { subject, max } });
  const request = (n: number, extra: Partial<CreateBookingRequestInput> = {}) => ({
    contact: {
      firstName: "Limiet",
      lastName: "Test",
      email: `limiet${n}@example.be`,
      phone: "0470 00 00 00",
    },
    location: "detailcenter" as const,
    coveredGarage: null,
    vehicle: "compact",
    services: ["interior"],
    preferredDate: dayAhead(3),
    preferredPeriod: "morning" as const,
    ...extra,
  });
  const stored = async (subject: string) =>
    (await t.db.select().from(requestQuotas).where(eq(requestQuotas.subject, subject))).reduce(
      (sum, r) => sum + r.count,
      0,
    );

  test("exactly the limit is stored, also with parallel submissions", async () => {
    const before = (await t.db.select().from(bookingRequests)).length;
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        createBookingRequest(t.db, request(1000 + i), new Date(), quota("subject-parallel")),
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    assert.equal(ok.length, 3);
    assert.ok(refused.every((r) => (r.reason as DomainError).code === "DAILY_LIMIT_REACHED"));
    assert.equal((await t.db.select().from(bookingRequests)).length, before + 3);
    assert.equal(await stored("subject-parallel"), 3, "refused requests are not counted");
    const details = (refused[0]!.reason as DomainError).details as { retryAfterSeconds: number };
    assert.ok(details.retryAfterSeconds > 0 && details.retryAfterSeconds <= 86_400);
  });

  test("invalid requests and idempotent replays do not count; other clients and days do", async () => {
    const subject = "subject-mixed";
    await expectCode(
      createBookingRequest(t.db, request(2000, { vehicle: "tank" }), new Date(), quota(subject)),
      "UNKNOWN_VEHICLE",
    );
    assert.equal(await stored(subject), 0);
    const key = randomUUID();
    await createBookingRequest(
      t.db,
      request(2001, { idempotencyKey: key }),
      new Date(),
      quota(subject, 1),
    );
    const replay = await createBookingRequest(
      t.db,
      request(2001, { idempotencyKey: key }),
      new Date(),
      quota(subject, 1),
    );
    assert.equal(replay.replayed, true, "a replay returns the stored request despite the limit");
    await expectCode(
      createBookingRequest(t.db, request(2002), new Date(), quota(subject, 1)),
      "DAILY_LIMIT_REACHED",
    );
    await createBookingRequest(t.db, request(2003), new Date(), quota("another-client", 1));
    const tomorrowNow = new Date(Date.now() + 86_400_000);
    await createBookingRequest(t.db, request(2004), tomorrowNow, quota(subject, 1));
    assert.equal(await stored(subject), 2, "one per day");
  });
});
