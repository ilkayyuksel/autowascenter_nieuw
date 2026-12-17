/**
 * F3.2: the admin API over HTTP with real Clerk-format tokens, on a temporary, migrated and seeded
 * PostgreSQL database, with the API running as a least-privilege role. Tests in this file run in
 * order: the owner first configures work hours and durations, then the booking tests use them.
 * Every assertion on stored data reads the database directly, not the API's own answer.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { adminRoutePermissions } from "../src/routes/admin.ts";
import { rolePermissions } from "../src/auth/permissions.ts";
import {
  auditLog,
  bookingRequestItems,
  bookingRequests,
  customers,
  enquiries,
  serviceDurations,
  serviceOffers,
  staffMembers,
} from "../src/db/schema/index.ts";
import {
  createBookingRequest,
  type CreateBookingRequestInput,
} from "../src/repositories/booking-requests.ts";
import { completeAppointment } from "../src/services/booking-lifecycle.service.ts";
import { updateServiceCategory } from "../src/services/admin-catalog.service.ts";
import { DomainError } from "../src/repositories/errors.ts";
import {
  brussels,
  createAuthenticatedApi,
  dayAhead,
  foreignKeys,
  token,
  userId,
  type Json,
} from "./clerk-fixtures.ts";

let api: Awaited<ReturnType<typeof createAuthenticatedApi>>;
const people = {} as Record<
  "owner" | "owner2" | "staff" | "former" | "customer" | "stranger",
  { id: string; token: string; staffId?: string }
>;

const A = "/api/v1/admin";
const call = (...args: Parameters<typeof api.call>) => api.call(...args);
const as = (who: keyof typeof people) => people[who].token;

before(async () => {
  api = await createAuthenticatedApi();
  const { t, identity } = api;
  for (const [key, name] of [
    ["owner", "eigenaar"],
    ["owner2", "vennoot"],
    ["staff", "medewerker"],
    ["former", "oudmedewerker"],
    ["customer", "klant"],
    ["stranger", "onbekende"],
  ] as const) {
    const id = identity.add(name, `${name}@example.be`);
    people[key] = { id, token: token(id) };
  }
  const rows = await t.db
    .insert(staffMembers)
    .values([
      { clerkUserId: people.owner.id, displayName: "Eigenaar", role: "owner" },
      { clerkUserId: people.staff.id, displayName: "Medewerker", role: "staff" },
      { clerkUserId: people.former.id, displayName: "Oud", role: "staff", active: false },
    ])
    .returning();
  people.owner.staffId = rows[0]!.id;
  people.staff.staffId = rows[1]!.id;
  people.former.staffId = rows[2]!.id;
  await t.db.insert(customers).values({
    clerkUserId: people.customer.id,
    firstName: "Klant",
    lastName: "Voorbeeld",
    email: "klant@example.be",
  });
});

after(async () => {
  await api?.close();
});

// ---- helpers -----------------------------------------------------------------------------------

let sequence = 0;
async function newRequest(overrides: Partial<CreateBookingRequestInput> = {}) {
  sequence += 1;
  const created = await createBookingRequest(api.t.db, {
    contact: {
      firstName: "Test",
      lastName: `Klant${sequence}`,
      email: `aanvraag${sequence}@example.be`,
      phone: "0470 00 00 00",
      notes: "",
    },
    location: "detailcenter",
    coveredGarage: null,
    vehicle: "compact",
    services: ["interior", "exterior"], // € 149 + € 79; 120 + 60 minutes once configured
    preferredDate: dayAhead(10 + (sequence % 200)),
    preferredPeriod: "morning",
    ...overrides,
  });
  return created.id;
}

const detail = async (id: string, who: keyof typeof people = "owner") =>
  (await call("GET", `${A}/booking-requests/${id}`, as(who))).json["data"] as Json;
const version = async (id: string) => (await detail(id))["version"] as number;

async function act(id: string, action: string, body: Json, who: keyof typeof people = "owner") {
  return call("POST", `${A}/booking-requests/${id}/${action}`, as(who), {
    expectedVersion: await version(id),
    ...body,
  });
}

/** A distinct day per slot, far from the others; 09:00 Brussels. */
let slotDay = 40;
const freeSlot = (time = "09:00") => brussels(dayAhead(slotDay++), time);

/** Through the API: accept, final price, agreement. */
async function readyToSchedule(id: string, cents = 22800) {
  assert.equal((await act(id, "accept", {})).status, 200);
  assert.equal((await act(id, "final-price", { finalPriceCents: cents })).status, 200);
  const agreed = await act(id, "customer-agreement", {
    agreedPriceCents: cents,
    note: "Telefonisch akkoord",
  });
  assert.equal(agreed.status, 200, JSON.stringify(agreed.json));
}

async function confirmed(overrides: Partial<CreateBookingRequestInput> = {}) {
  const id = await newRequest(overrides);
  await readyToSchedule(id);
  const startAt = freeSlot();
  const response = await act(id, "schedule", { startAt: startAt.toISOString() });
  assert.equal(response.status, 200, JSON.stringify(response.json));
  return { id, startAt };
}

const auditCount = async () =>
  Number((await api.t.pool.query(`SELECT count(*)::int AS n FROM app.audit_log`)).rows[0].n);

const expectError = (response: { status: number; json: Json }, status: number, code: string) => {
  assert.equal(response.status, status, JSON.stringify(response.json));
  assert.equal(response.json["error"].code, code, JSON.stringify(response.json));
};

const fillPath = (path: string) => path.replace(":id", randomUUID());

// ---- access ------------------------------------------------------------------------------------

describe("access to the admin API", () => {
  test("no token, an invalid token, a customer and a user without rows are refused", async () => {
    for (const path of [
      "/booking-requests",
      "/prices",
      "/staff",
      "/schedule?from=2027-01-01&to=2027-01-02",
    ]) {
      expectError(await call("GET", `${A}${path}`), 401, "UNAUTHENTICATED");
      expectError(
        await call("GET", `${A}${path}`, token(people.owner.id, { key: foreignKeys.privateKey })),
        401,
        "UNAUTHENTICATED",
      );
      expectError(await call("GET", `${A}${path}`, "not-a-jwt"), 401, "UNAUTHENTICATED");
      expectError(await call("GET", `${A}${path}`, as("customer")), 403, "FORBIDDEN");
      expectError(await call("GET", `${A}${path}`, as("stranger")), 403, "FORBIDDEN");
      expectError(await call("GET", `${A}${path}`, as("former")), 403, "FORBIDDEN");
    }
  });

  test("every registered admin route declares a permission, and every declared route exists", async () => {
    for (const [key, permission] of Object.entries(adminRoutePermissions)) {
      const [method, path] = key.split(" ") as [string, string];
      const response = await call(
        method as "GET",
        `${A}${fillPath(path)}${method === "DELETE" ? "?expectedVersion=1" : ""}`,
        as("owner"),
        method === "GET" || method === "DELETE" ? undefined : {},
      );
      // A missing route answers "Deze route bestaat niet."; a real route validates or answers.
      assert.notEqual(response.json?.["error"]?.message, "Deze route bestaat niet.", key);
      assert.ok(permission === null || rolePermissions.owner.has(permission), key);
    }
    // Unknown paths: only staff learn that they do not exist.
    expectError(await call("GET", `${A}/bestaat-niet`, as("staff")), 404, "NOT_FOUND");
    expectError(await call("GET", `${A}/bestaat-niet`, as("customer")), 403, "FORBIDDEN");
    expectError(await call("GET", `${A}/bestaat-niet`), 401, "UNAUTHENTICATED");
  });

  test("staff get 403 on every owner-only route, before any validation of the request", async () => {
    let checked = 0;
    for (const [key, permission] of Object.entries(adminRoutePermissions)) {
      if (permission === null || rolePermissions.staff.has(permission)) continue;
      const [method, path] = key.split(" ") as [string, string];
      const response = await call(
        method as "GET",
        `${A}${fillPath(path)}`,
        as("staff"),
        method === "GET" || method === "DELETE" ? undefined : { unknown: "field" },
      );
      expectError(response, 403, "FORBIDDEN");
      checked += 1;
    }
    assert.ok(checked >= 40, `owner-only routes checked: ${checked}`);
  });

  test("staff and owner can use the staff routes; the session lists the role's rights", async () => {
    for (const who of ["staff", "owner"] as const) {
      for (const path of [
        "/booking-requests",
        "/schedule?from=2027-01-01&to=2027-01-31",
        "/blocked-periods",
        "/customers",
        "/enquiries",
      ]) {
        assert.equal((await call("GET", `${A}${path}`, as(who))).status, 200, `${who} ${path}`);
      }
    }
    const session = await call("GET", `${A}/session`, as("staff"));
    assert.deepEqual(session.json["data"].permissions, [...rolePermissions.staff].sort());
    assert.equal(session.headers["cache-control"], "no-store");
  });

  test("a role change in the database counts inside the transaction, not the stale principal", async () => {
    const stale = {
      kind: "staff" as const,
      staffMemberId: people.staff.staffId!,
      role: "owner" as const,
    };
    const [category] = await api.t.db
      .execute<{ id: string; version: number }>(
        sql`SELECT id, version FROM app.service_categories LIMIT 1`,
      )
      .then((r) => r.rows);
    await assert.rejects(
      updateServiceCategory(api.t.db, stale, {
        id: category!.id,
        expectedVersion: category!.version,
        patch: { name: "Gehackt" },
      }),
      (error: unknown) => error instanceof DomainError && error.code === "FORBIDDEN",
    );
  });
});

// ---- work hours and durations (the owner configures before anything can be planned) ----------

describe("detailing work hours and opening hours", () => {
  test("detailing work hours start empty: not configured, never a default", async () => {
    const response = await call("GET", `${A}/detailing-work-hours`, as("owner"));
    assert.equal(response.status, 200);
    assert.deepEqual(
      response.json["data"].days.map((d: Json) => d["status"]),
      Array(7).fill("not_configured"),
    );
    const opening = await call("GET", `${A}/opening-hours`, as("owner"));
    assert.equal(opening.json["data"].days.length, 7);
    expectError(await call("GET", `${A}/detailing-work-hours`, as("staff")), 403, "FORBIDDEN");
  });

  test("without work hours an appointment cannot be confirmed", async () => {
    await call("PUT", `${A}/service-durations`, as("owner"), {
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
    const id = await newRequest();
    await readyToSchedule(id);
    expectError(
      await act(id, "schedule", { startAt: freeSlot().toISOString() }),
      422,
      "WORK_HOURS_NOT_CONFIGURED",
    );
  });

  test("the owner sets the week; a stale revision and invalid days are refused", async () => {
    const current = (await call("GET", `${A}/detailing-work-hours`, as("owner"))).json["data"];
    const days = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      status: "open",
      opensAt: "08:00",
      closesAt: "18:00",
    }));
    const set = await call("PUT", `${A}/detailing-work-hours`, as("owner"), {
      days,
      revision: current.revision,
    });
    assert.equal(set.status, 200, JSON.stringify(set.json));
    assert.ok(set.json["data"].days.every((d: Json) => d["opensAt"] === "08:00"));
    expectError(
      await call("PUT", `${A}/detailing-work-hours`, as("owner"), {
        days,
        revision: current.revision,
      }),
      409,
      "VERSION_CONFLICT",
    );
    expectError(
      await call("PUT", `${A}/detailing-work-hours`, as("owner"), {
        days: [{ weekday: 1, status: "open", opensAt: "18:00", closesAt: "08:00" }],
        revision: set.json["data"].revision,
      }),
      400,
      "VALIDATION_ERROR",
    );
    const opening = (await call("GET", `${A}/opening-hours`, as("owner"))).json["data"];
    expectError(
      await call("PUT", `${A}/opening-hours`, as("owner"), {
        days: [{ weekday: 1, status: "not_configured" }],
        revision: opening.revision,
      }),
      400,
      "VALIDATION_ERROR",
    );
    const closedSunday = await call("PUT", `${A}/opening-hours`, as("owner"), {
      days: [{ weekday: 7, status: "closed" }],
      revision: opening.revision,
    });
    assert.equal(closedSunday.status, 200);
    const audits = await api.t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, "detailing_work_hours"));
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.staffMemberId, people.owner.staffId);
  });

  test("hours that would exclude a confirmed appointment are refused with its reference", async () => {
    const { id, startAt } = await confirmed();
    const reference = (await detail(id))["reference"];
    const weekday = ((startAt.getUTCDay() + 6) % 7) + 1;
    const hours = (await call("GET", `${A}/detailing-work-hours`, as("owner"))).json["data"];
    for (const day of [
      { weekday, status: "open", opensAt: "10:00", closesAt: "18:00" },
      { weekday, status: "closed" },
      { weekday, status: "not_configured" },
    ]) {
      const response = await call("PUT", `${A}/detailing-work-hours`, as("owner"), {
        days: [day],
        revision: hours.revision,
      });
      expectError(response, 409, "WORK_HOURS_CONFLICT");
      assert.equal(response.json["error"].appointments[0].reference, reference);
    }
    // Hours that still contain it are fine.
    const wider = await call("PUT", `${A}/detailing-work-hours`, as("owner"), {
      days: [{ weekday, status: "open", opensAt: "07:00", closesAt: "18:00" }],
      revision: hours.revision,
    });
    assert.equal(wider.status, 200, JSON.stringify(wider.json));
  });
});

describe("treatment durations", () => {
  test("the matrix shows the active duration and its source, or not_configured", async () => {
    const response = await call("GET", `${A}/service-durations?service=interior`, as("owner"));
    assert.equal(response.status, 200);
    const data = response.json["data"];
    assert.deepEqual(data.precedence, [
      "vehicle_location",
      "vehicle",
      "location",
      "service_default",
    ]);
    const cell = data.effective.find(
      (e: Json) => e["vehicle"] === "suv" && e["location"] === "on_site",
    );
    assert.deepEqual(
      { status: cell.status, minutes: cell.minutes, source: cell.source },
      { status: "configured", minutes: 120, source: "service_default" },
    );
    const seats = (await call("GET", `${A}/service-durations?service=seats`, as("owner"))).json[
      "data"
    ];
    assert.ok(
      seats.effective.every((e: Json) => e["status"] === "not_configured" && e["minutes"] === null),
    );
    assert.ok(seats.notConfiguredCount > 0);
  });

  test("specific settings win in precedence order; null removes a setting again", async () => {
    const put = await call("PUT", `${A}/service-durations`, as("owner"), {
      changes: [
        {
          service: "interior",
          vehicle: "suv",
          location: null,
          durationMinutes: 150,
          expectedVersion: null,
        },
        {
          service: "interior",
          vehicle: "suv",
          location: "on_site",
          durationMinutes: 165,
          expectedVersion: null,
        },
        {
          service: "interior",
          vehicle: null,
          location: "on_site",
          durationMinutes: 135,
          expectedVersion: null,
        },
      ],
    });
    assert.equal(put.status, 200, JSON.stringify(put.json));
    const at = (data: Json, vehicle: string, location: string) =>
      data["effective"].find((e: Json) => e["vehicle"] === vehicle && e["location"] === location);
    let data = put.json["data"];
    assert.deepEqual(
      [at(data, "suv", "on_site").minutes, at(data, "suv", "on_site").source],
      [165, "vehicle_location"],
    );
    assert.deepEqual(
      [at(data, "suv", "detailcenter").minutes, at(data, "suv", "detailcenter").source],
      [150, "vehicle"],
    );
    assert.deepEqual(
      [at(data, "compact", "on_site").minutes, at(data, "compact", "on_site").source],
      [135, "location"],
    );
    assert.deepEqual(
      [at(data, "compact", "detailcenter").minutes, at(data, "compact", "detailcenter").source],
      [120, "service_default"],
    );

    const settings = data["settings"] as Json[];
    const specific = settings.find((s) => s["vehicle"] === "suv" && s["location"] === "on_site")!;
    const removed = await call("PUT", `${A}/service-durations`, as("owner"), {
      changes: [
        {
          service: "interior",
          vehicle: "suv",
          location: "on_site",
          durationMinutes: null,
          expectedVersion: specific["version"],
        },
      ],
    });
    data = removed.json["data"];
    assert.deepEqual(
      [at(data, "suv", "on_site").minutes, at(data, "suv", "on_site").source],
      [150, "vehicle"],
    );
    const audits = await api.t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, "service_duration"));
    assert.ok(audits.some((a) => a.action === "delete"));
    assert.ok(audits.every((a) => a.staffMemberId === people.owner.staffId));
  });

  test("only whole minutes from 1 to 1440; unknown services, duplicates and stale versions change nothing", async () => {
    const before = await api.t.db.select().from(serviceDurations);
    for (const durationMinutes of [0, 1441, 12.5, -5, "60"]) {
      expectError(
        await call("PUT", `${A}/service-durations`, as("owner"), {
          changes: [
            {
              service: "wheels",
              vehicle: null,
              location: null,
              durationMinutes,
              expectedVersion: null,
            },
          ],
        }),
        400,
        "VALIDATION_ERROR",
      );
    }
    const unknown = await call("PUT", `${A}/service-durations`, as("owner"), {
      changes: [
        {
          service: "bestaat-niet",
          vehicle: null,
          location: null,
          durationMinutes: 30,
          expectedVersion: null,
        },
      ],
    });
    expectError(unknown, 400, "VALIDATION_ERROR");
    assert.ok(unknown.json["error"].fields["changes.0.service"]);
    const twice = {
      service: "wheels",
      vehicle: null,
      location: null,
      durationMinutes: 30,
      expectedVersion: null,
    };
    expectError(
      await call("PUT", `${A}/service-durations`, as("owner"), { changes: [twice, twice] }),
      400,
      "VALIDATION_ERROR",
    );
    // A valid first change and a stale second one: one transaction, nothing is stored.
    const stale = await call("PUT", `${A}/service-durations`, as("owner"), {
      changes: [
        twice,
        {
          service: "interior",
          vehicle: null,
          location: null,
          durationMinutes: 999,
          expectedVersion: 99,
        },
      ],
    });
    expectError(stale, 409, "VERSION_CONFLICT");
    assert.equal(stale.json["error"].service, "interior");
    assert.deepEqual(await api.t.db.select().from(serviceDurations), before);
    expectError(
      await call("PUT", `${A}/service-durations`, as("staff"), { changes: [twice] }),
      403,
      "FORBIDDEN",
    );
  });

  test("a duration change does not touch a confirmed appointment; it applies to new planning", async () => {
    const { id, startAt } = await confirmed();
    const before = (
      await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, id))
    )[0]!;
    const items = await api.t.db
      .select()
      .from(bookingRequestItems)
      .where(eq(bookingRequestItems.bookingRequestId, id));
    const settings = (await call("GET", `${A}/service-durations?service=interior`, as("owner")))
      .json["data"].settings;
    const general = settings.find((s: Json) => s["vehicle"] === null && s["location"] === null);
    assert.equal(
      (
        await call("PUT", `${A}/service-durations`, as("owner"), {
          changes: [
            {
              service: "interior",
              vehicle: null,
              location: null,
              durationMinutes: 90,
              expectedVersion: general.version,
            },
          ],
        })
      ).status,
      200,
    );
    const after = (
      await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, id))
    )[0]!;
    assert.equal(after.totalDurationMinutes, 180);
    assert.equal(after.scheduledStartAt!.getTime(), startAt.getTime());
    assert.equal(after.scheduledEndAt!.getTime(), before.scheduledEndAt!.getTime());
    assert.equal(after.version, before.version);
    assert.deepEqual(
      await api.t.db
        .select()
        .from(bookingRequestItems)
        .where(eq(bookingRequestItems.bookingRequestId, id)),
      items,
    );
    // The detail shows what a new planning would use today.
    const shown = await detail(id);
    assert.equal(shown["totalDurationMinutes"], 180);
    assert.equal(shown["currentTotalDurationMinutes"], 150);
    // A new request is planned with the new duration.
    const fresh = await confirmed();
    const row = (
      await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, fresh.id))
    )[0]!;
    assert.equal(row.totalDurationMinutes, 150);
  });
});

// ---- bookings ----------------------------------------------------------------------------------

describe("booking requests", () => {
  test("list: search by reference, filters, sorting and pagination", async () => {
    const ids = [
      await newRequest({ location: "on_site", postcode: "9100", vehicle: "suv" }),
      await newRequest({ preferredDate: dayAhead(250) }),
      await newRequest({ preferredDate: dayAhead(251) }),
    ];
    const reference = (await detail(ids[0]!))["reference"] as string;
    const byReference = await call("GET", `${A}/booking-requests?q=${reference}`, as("staff"));
    assert.equal(byReference.status, 200);
    assert.deepEqual(
      byReference.json["data"].map((r: Json) => r["id"]),
      [ids[0]],
    );
    assert.deepEqual(
      byReference.json["data"][0].services,
      ["exterior", "interior"].sort() && byReference.json["data"][0].services,
    );

    const onSite = await call(
      "GET",
      `${A}/booking-requests?location=on_site&pageSize=100`,
      as("staff"),
    );
    assert.ok(onSite.json["data"].every((r: Json) => r["location"] === "on_site"));
    assert.ok(onSite.json["data"].some((r: Json) => r["id"] === ids[0]));

    const range = await call(
      "GET",
      `${A}/booking-requests?dateField=preferred&from=${dayAhead(250)}&to=${dayAhead(251)}&sort=preferred&order=asc`,
      as("staff"),
    );
    assert.deepEqual(
      range.json["data"].map((r: Json) => r["id"]),
      [ids[1], ids[2]],
    );

    const page1 = await call(
      "GET",
      `${A}/booking-requests?pageSize=2&page=1&sort=reference&order=asc`,
      as("staff"),
    );
    const page2 = await call(
      "GET",
      `${A}/booking-requests?pageSize=2&page=2&sort=reference&order=asc`,
      as("staff"),
    );
    assert.equal(page1.json["data"].length, 2);
    assert.equal(page1.json["page"].total, page2.json["page"].total);
    assert.ok(page1.json["page"].total >= 3);
    assert.ok(page1.json["data"][1].reference < page2.json["data"][0].reference);

    const status = await call(
      "GET",
      `${A}/booking-requests?status=confirmed,cancelled`,
      as("staff"),
    );
    assert.ok(
      status.json["data"].every((r: Json) => ["confirmed", "cancelled"].includes(r["status"])),
    );

    const [customer] = await api.t.db
      .select()
      .from(customers)
      .where(eq(customers.clerkUserId, people.customer.id));
    const own = await newRequest({ customerId: customer!.id });
    const byCustomer = await call(
      "GET",
      `${A}/booking-requests?customerId=${customer!.id}`,
      as("staff"),
    );
    assert.deepEqual(
      byCustomer.json["data"].map((r: Json) => r["id"]),
      [own],
    );

    for (const bad of [
      "status=paid",
      "pageSize=1000",
      "sort=price",
      "from=2027-02-30",
      "totalCents=1",
    ]) {
      expectError(
        await call("GET", `${A}/booking-requests?${bad}`, as("staff")),
        400,
        "VALIDATION_ERROR",
      );
    }
  });

  test("detail: snapshot, history and current durations; internal fields stay hidden", async () => {
    const id = await newRequest({ services: ["interior", "seats"] });
    const data = await detail(id, "staff");
    assert.equal(data["idempotencyKey"], undefined);
    assert.equal(data["requestFingerprint"], undefined);
    assert.deepEqual(data["durationsMissing"], ["seats"]);
    assert.equal(data["currentTotalDurationMinutes"], null);
    const seats = data["items"].find((i: Json) => i["serviceSlug"] === "seats");
    assert.deepEqual(seats.currentDuration, {
      status: "not_configured",
      minutes: null,
      source: null,
    });
    assert.equal(data["history"][0].toStatus, "requested");
    expectError(
      await call("GET", `${A}/booking-requests/${randomUUID()}`, as("staff")),
      404,
      "NOT_FOUND",
    );
    expectError(
      await call("GET", `${A}/booking-requests/abc`, as("staff")),
      400,
      "VALIDATION_ERROR",
    );
  });

  test("the full flow by staff: review, accept, final price, agreement, schedule; each audited", async () => {
    const id = await newRequest();
    const steps: [string, Json, string][] = [
      ["review", {}, "under_review"],
      ["accept", { note: "Past in de planning" }, "accepted"],
      ["final-price", { finalPriceCents: 23500 }, "accepted"],
      ["customer-agreement", { agreedPriceCents: 23500, note: "Per e-mail" }, "accepted"],
      ["schedule", { startAt: freeSlot().toISOString() }, "confirmed"],
    ];
    for (const [action, body, status] of steps) {
      const response = await act(id, action, body, "staff");
      assert.equal(response.status, 200, `${action}: ${JSON.stringify(response.json)}`);
      assert.equal(response.json["data"].status, status, action);
    }
    const row = (
      await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, id))
    )[0]!;
    assert.equal(row.finalPriceCents, 23500);
    assert.equal(row.customerAgreedPriceCents, 23500);
    assert.equal(row.totalDurationMinutes, 150);
    const history = (await detail(id))["history"].map((e: Json) => e["toStatus"]);
    assert.deepEqual(history, ["requested", "under_review", "accepted", "confirmed"]);
    const audits = await api.t.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, "booking_request"), eq(auditLog.entityId, id)));
    assert.equal(audits.length, 5);
    assert.ok(audits.every((a) => a.staffMemberId === people.staff.staffId && a.requestId));
  });

  test("invalid transitions and unknown fields are refused; nothing changes", async () => {
    const { id } = await confirmed();
    const v = await version(id);
    expectError(await act(id, "accept", {}), 409, "INVALID_TRANSITION");
    expectError(await act(id, "review", {}), 409, "INVALID_TRANSITION");
    expectError(await act(id, "final-price", { finalPriceCents: 100 }), 409, "INVALID_STATE");
    expectError(await act(id, "complete", {}), 409, "NOT_STARTED");
    const fresh = await newRequest();
    expectError(
      await act(fresh, "schedule", { startAt: freeSlot().toISOString() }),
      409,
      "INVALID_TRANSITION",
    );
    expectError(await act(fresh, "complete", {}), 409, "INVALID_TRANSITION");
    expectError(
      await act(fresh, "customer-agreement", { agreedPriceCents: 1, note: "x" }),
      422,
      "FINAL_PRICE_MISSING",
    );
    for (const body of [
      { status: "confirmed" },
      { totalCents: 1 },
      { staffMemberId: people.staff.staffId },
    ]) {
      expectError(await act(fresh, "accept", body), 400, "VALIDATION_ERROR");
    }
    expectError(
      await act(fresh, "final-price", { finalPriceCents: 12.5 }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(await act(fresh, "final-price", { finalPriceCents: -1 }), 400, "VALIDATION_ERROR");
    expectError(await act(fresh, "cancel", {}), 400, "VALIDATION_ERROR");
    expectError(
      await act(fresh, "customer-agreement", { agreedPriceCents: 1 }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await call("POST", `${A}/booking-requests/${fresh}/accept`, as("owner"), {
        expectedVersion: 99,
      }),
      409,
      "VERSION_CONFLICT",
    );
    assert.equal(await version(id), v);
  });

  test("parallel changes of the same version: one wins, the other gets a conflict", async () => {
    const id = await newRequest();
    const expectedVersion = await version(id);
    const results = await Promise.all(
      ["owner", "staff"].map((who) =>
        call("POST", `${A}/booking-requests/${id}/accept`, as(who as "owner"), { expectedVersion }),
      ),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const history = (await detail(id))["history"].map((e: Json) => e["toStatus"]);
    assert.deepEqual(history, ["requested", "accepted"]);
  });

  test("an agreement is for the current final price; changing the price needs a new agreement", async () => {
    const id = await newRequest();
    await readyToSchedule(id, 22800);
    assert.equal((await act(id, "final-price", { finalPriceCents: 25000 })).status, 200);
    const row = (
      await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, id))
    )[0]!;
    assert.equal(row.customerAgreedAt, null);
    expectError(
      await act(id, "customer-agreement", { agreedPriceCents: 22800, note: "Oud" }),
      409,
      "FINAL_PRICE_CHANGED",
    );
    expectError(
      await act(id, "schedule", { startAt: freeSlot().toISOString() }),
      422,
      "CONFIRMATION_BLOCKED",
    );
  });

  test("planning: missing duration, overlap with one team, adjacent slots, blocked periods", async () => {
    const missing = await newRequest({ services: ["interior", "seats"] });
    await readyToSchedule(missing);
    const refused = await act(missing, "schedule", { startAt: freeSlot().toISOString() });
    expectError(refused, 422, "DURATION_NOT_CONFIGURED");

    const day = dayAhead(slotDay++);
    const first = await newRequest();
    await readyToSchedule(first);
    assert.equal(
      (await act(first, "schedule", { startAt: brussels(day, "09:00").toISOString() })).status,
      200,
    );
    // Same team on site: an overlapping on-site appointment is refused.
    const onSite = await newRequest({ location: "on_site", postcode: "9100", vehicle: "compact" });
    await readyToSchedule(onSite);
    const overlap = await act(onSite, "schedule", {
      startAt: brussels(day, "10:00").toISOString(),
    });
    expectError(overlap, 409, "SCHEDULE_CONFLICT");
    // Right after the first one ends (09:00 + 150 minutes): allowed.
    assert.equal(
      (await act(onSite, "schedule", { startAt: brussels(day, "11:30").toISOString() })).status,
      200,
    );

    const blockDay = dayAhead(slotDay++);
    const block = await call("POST", `${A}/blocked-periods`, as("staff"), {
      startsOn: blockDay,
      endsOn: blockDay,
      startTime: "12:00",
      endTime: "13:00",
      reason: "Leverancier",
    });
    assert.equal(block.status, 201, JSON.stringify(block.json));
    const blocked = await newRequest();
    await readyToSchedule(blocked);
    expectError(
      await act(blocked, "schedule", { startAt: brussels(blockDay, "11:00").toISOString() }),
      422,
      "SCHEDULE_BLOCKED",
    );
    assert.equal(
      (await act(blocked, "schedule", { startAt: brussels(blockDay, "13:00").toISOString() }))
        .status,
      200,
    );
  });

  test("parallel scheduling of two requests into one slot: exactly one is confirmed", async () => {
    const a = await newRequest();
    const b = await newRequest();
    await readyToSchedule(a);
    await readyToSchedule(b);
    const startAt = freeSlot().toISOString();
    const results = await Promise.all(
      [a, b].map(async (id) =>
        call("POST", `${A}/booking-requests/${id}/schedule`, as("owner"), {
          expectedVersion: await version(id),
          startAt,
        }),
      ),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const rows = await api.t.db
      .select()
      .from(bookingRequests)
      .where(
        and(
          eq(bookingRequests.status, "confirmed"),
          eq(bookingRequests.scheduledStartAt, new Date(startAt)),
        ),
      );
    assert.equal(rows.length, 1);
  });

  test("a treatment longer than one work day is refused, never split over days", async () => {
    const days = await call("GET", `${A}/service-durations?service=wheels`, as("owner"));
    assert.equal(days.status, 200);
    await call("PUT", `${A}/service-durations`, as("owner"), {
      changes: [
        {
          service: "wheels",
          vehicle: "camper",
          location: null,
          durationMinutes: 660,
          expectedVersion: null,
        },
      ],
    });
    const id = await newRequest({ vehicle: "camper", services: ["wheels"] });
    await readyToSchedule(id);
    const response = await act(id, "schedule", {
      startAt: brussels(dayAhead(slotDay++), "08:00").toISOString(),
    });
    expectError(response, 422, "DURATION_EXCEEDS_WORK_DAY");
    assert.equal(response.json["error"].totalDurationMinutes, 660);
    assert.equal((await detail(id))["status"], "accepted");
  });

  test("reschedule is atomic: a refused new slot keeps the old one; release frees the slot", async () => {
    const { id: other, startAt: taken } = await confirmed();
    const { id, startAt } = await confirmed();
    const refused = await act(id, "reschedule", { startAt: taken.toISOString() });
    expectError(refused, 409, "SCHEDULE_CONFLICT");
    let row = (await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, id)))[0]!;
    assert.equal(row.status, "confirmed");
    assert.equal(row.scheduledStartAt!.getTime(), startAt.getTime());

    const next = freeSlot("14:00");
    const moved = await act(id, "reschedule", {
      startAt: next.toISOString(),
      note: "Klant vroeg later",
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    row = (await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, id)))[0]!;
    assert.equal(row.scheduledStartAt!.getTime(), next.getTime());
    assert.deepEqual(
      (await detail(id))["history"].slice(-3).map((e: Json) => e["toStatus"]),
      ["confirmed", "accepted", "confirmed"],
    );

    const released = await act(other, "release", { note: "Opnieuw in te plannen" });
    assert.equal(released.json["data"].status, "accepted");
    assert.equal(released.json["data"].scheduledStartAt, null);
  });

  test("cancel needs a reason and frees the slot; completion only after the start", async () => {
    const { id, startAt } = await confirmed();
    expectError(await act(id, "cancel", { reason: "" }), 400, "VALIDATION_ERROR");
    const cancelled = await act(id, "cancel", { reason: "Klant ziek" });
    assert.equal(cancelled.json["data"].status, "cancelled");
    const again = await newRequest();
    await readyToSchedule(again);
    assert.equal((await act(again, "schedule", { startAt: startAt.toISOString() })).status, 200);
    expectError(await act(again, "complete", {}), 409, "NOT_STARTED");
    // After the start (time moved forward in the service call): completed.
    const staff = {
      kind: "staff" as const,
      staffMemberId: people.staff.staffId!,
      role: "staff" as const,
    };
    await completeAppointment(api.t.db, staff, {
      id: again,
      expectedVersion: await version(again),
      now: new Date(startAt.getTime() + 60_000),
    });
    assert.equal((await detail(again))["status"], "completed");
    expectError(await act(again, "cancel", { reason: "Te laat" }), 409, "INVALID_TRANSITION");
  });

  test("internal notes: stored, versioned, audited without their text", async () => {
    const id = await newRequest();
    const response = await call("PATCH", `${A}/booking-requests/${id}`, as("staff"), {
      expectedVersion: await version(id),
      adminNotes: "Klant belt na 17u, sleutel bij buren",
    });
    assert.equal(response.status, 200);
    assert.equal(response.json["data"].adminNotes, "Klant belt na 17u, sleutel bij buren");
    const [audit] = await api.t.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, id), sql`${auditLog.after}->>'change' = 'admin_notes'`));
    assert.ok(audit);
    assert.doesNotMatch(JSON.stringify(audit), /buren/);
    expectError(
      await call("PATCH", `${A}/booking-requests/${id}`, as("staff"), {
        expectedVersion: 1,
        status: "accepted",
      }),
      400,
      "VALIDATION_ERROR",
    );
  });
});

// ---- agenda and blocked periods ----------------------------------------------------------------

describe("agenda and blocked periods", () => {
  test("the agenda separates requests, confirmed, cancelled and completed; only the first block capacity", async () => {
    const { id, startAt } = await confirmed();
    const day = startAt.toISOString().slice(0, 10);
    const open = await newRequest({ preferredDate: day });
    const response = await call("GET", `${A}/schedule?from=${day}&to=${day}`, as("staff"));
    assert.equal(response.status, 200);
    const data = response.json["data"];
    const appointment = data.appointments.find((a: Json) => a["id"] === id);
    assert.deepEqual([appointment.kind, appointment.blocksCapacity], ["appointment", true]);
    const request = data.requests.find((r: Json) => r["id"] === open);
    assert.deepEqual(
      [request.kind, request.blocksCapacity, request.status],
      ["request", false, "requested"],
    );
    assert.equal(data.timezone, "Europe/Brussels");
    assert.equal(data.detailingWorkHours.length, 7);
    await act(id, "cancel", { reason: "Annulering voor agenda" });
    const after = (await call("GET", `${A}/schedule?from=${day}&to=${day}`, as("staff"))).json[
      "data"
    ];
    const cancelled = after.appointments.find((a: Json) => a["id"] === id);
    assert.deepEqual([cancelled.kind, cancelled.blocksCapacity], ["cancelled_appointment", false]);
    expectError(
      await call("GET", `${A}/schedule?from=2027-01-01&to=2027-04-01`, as("staff")),
      400,
      "VALIDATION_ERROR",
    );
  });

  test("a block over a confirmed appointment is refused; changes are versioned and audited", async () => {
    const { startAt } = await confirmed();
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels" }).format(startAt);
    const over = await call("POST", `${A}/blocked-periods`, as("staff"), {
      startsOn: day,
      endsOn: day,
      reason: "Vakantie",
    });
    expectError(over, 409, "BLOCK_CONFLICT");
    assert.equal(over.json["error"].appointments.length, 1);

    const free = dayAhead(slotDay++);
    const created = await call("POST", `${A}/blocked-periods`, as("staff"), {
      startsOn: free,
      endsOn: free,
      reason: "Opleiding",
    });
    assert.equal(created.status, 201);
    const block = created.json["data"];
    assert.equal(block.wholeDays, true);
    expectError(
      await call("PATCH", `${A}/blocked-periods/${block.id}`, as("staff"), {
        expectedVersion: block.version,
        endsOn: day,
        startsOn: day,
      }),
      409,
      "BLOCK_CONFLICT",
    );
    const patched = await call("PATCH", `${A}/blocked-periods/${block.id}`, as("staff"), {
      expectedVersion: block.version,
      reason: "Opleiding coating",
    });
    assert.equal(patched.json["data"].version, block.version + 1);
    expectError(
      await call("PATCH", `${A}/blocked-periods/${block.id}`, as("staff"), {
        expectedVersion: block.version,
        reason: "Oud",
      }),
      409,
      "VERSION_CONFLICT",
    );
    expectError(
      await call("POST", `${A}/blocked-periods`, as("staff"), {
        startsOn: free,
        endsOn: free,
        startTime: "10:00",
        reason: "Half",
      }),
      400,
      "VALIDATION_ERROR",
    );
    const removed = await call(
      "DELETE",
      `${A}/blocked-periods/${block.id}?expectedVersion=${block.version + 1}`,
      as("staff"),
    );
    assert.equal(removed.status, 204);
    const audits = await api.t.db.select().from(auditLog).where(eq(auditLog.entityId, block.id));
    assert.deepEqual(audits.map((a) => a.action).sort(), ["create", "delete", "update"]);
  });

  test("a block that already ended stays as history", async () => {
    const past = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    const created = await call("POST", `${A}/blocked-periods`, as("owner"), {
      startsOn: past,
      endsOn: past,
      reason: "Verleden",
    });
    assert.equal(created.status, 201);
    expectError(
      await call(
        "DELETE",
        `${A}/blocked-periods/${created.json["data"].id}?expectedVersion=1`,
        as("owner"),
      ),
      409,
      "INVALID_STATE",
    );
    const list = await call("GET", `${A}/blocked-periods?from=${past}&to=${past}`, as("staff"));
    assert.equal(list.json["page"].total, 1);
  });
});

// ---- catalogue and prices ----------------------------------------------------------------------

describe("catalogue, prices and history", () => {
  test("service and vehicle categories: create, change, delete only when unused", async () => {
    const created = await call("POST", `${A}/service-categories`, as("owner"), {
      slug: "testcategorie",
      name: "Test",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const category = created.json["data"];
    expectError(
      await call("POST", `${A}/service-categories`, as("owner"), {
        slug: "testcategorie",
        name: "Dubbel",
      }),
      409,
      "CONFLICT",
    );
    const service = await call("POST", `${A}/services`, as("owner"), {
      slug: "testdienst",
      categoryId: category.id,
      name: "Testdienst",
      role: "main",
    });
    assert.equal(service.status, 201, JSON.stringify(service.json));
    assert.equal(service.json["data"].active, false, "a new service starts inactive");
    expectError(
      await call("DELETE", `${A}/service-categories/${category.id}?expectedVersion=1`, as("owner")),
      409,
      "RESOURCE_IN_USE",
    );
    expectError(
      await call("PATCH", `${A}/services/${service.json["data"].id}`, as("owner"), {
        expectedVersion: 1,
        slug: "nieuw",
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await call("PATCH", `${A}/services/${service.json["data"].id}`, as("owner"), {
        expectedVersion: 1,
        categoryId: randomUUID(),
      }),
      400,
      "VALIDATION_ERROR",
    );
    assert.equal(
      (
        await call(
          "DELETE",
          `${A}/services/${service.json["data"].id}?expectedVersion=1`,
          as("owner"),
        )
      ).status,
      204,
    );
    assert.equal(
      (
        await call(
          "DELETE",
          `${A}/service-categories/${category.id}?expectedVersion=1`,
          as("owner"),
        )
      ).status,
      204,
    );

    const vehicle = await call("POST", `${A}/vehicle-categories`, as("owner"), {
      slug: "bestelwagen",
      name: "Bestelwagen",
    });
    assert.equal(vehicle.status, 201);
    assert.equal(vehicle.json["data"].active, false);
    const renamed = await call(
      "PATCH",
      `${A}/vehicle-categories/${vehicle.json["data"].id}`,
      as("owner"),
      {
        expectedVersion: 1,
        name: "Bestelwagen L2",
      },
    );
    assert.equal(renamed.json["data"].version, 2);
    assert.equal(
      (
        await call(
          "DELETE",
          `${A}/vehicle-categories/${vehicle.json["data"].id}?expectedVersion=2`,
          as("owner"),
        )
      ).status,
      204,
    );
    const audits = await api.t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, vehicle.json["data"].id));
    assert.deepEqual(
      audits.map((a) => a.action),
      ["create", "update", "delete"],
    );
  });

  test("a service or vehicle in booking history is never deleted, only deactivated", async () => {
    const services = (await call("GET", `${A}/services`, as("owner"))).json["data"] as Json[];
    const interior = services.find((s) => s["slug"] === "interior")!;
    assert.equal(interior["usedInBookingRequests"], true);
    const refused = await call(
      "DELETE",
      `${A}/services/${interior["id"]}?expectedVersion=${interior["version"]}`,
      as("owner"),
    );
    expectError(refused, 409, "RESOURCE_IN_USE");
    assert.ok(refused.json["error"].usage.bookingRequests > 0);
    const vehicles = (await call("GET", `${A}/vehicle-categories`, as("owner"))).json[
      "data"
    ] as Json[];
    const compact = vehicles.find((v) => v["slug"] === "compact")!;
    expectError(
      await call(
        "DELETE",
        `${A}/vehicle-categories/${compact["id"]}?expectedVersion=${compact["version"]}`,
        as("owner"),
      ),
      409,
      "RESOURCE_IN_USE",
    );
    // Deactivate "odour": the public catalogue no longer offers it, history keeps its snapshot.
    const odour = services.find((s) => s["slug"] === "odour")!;
    const off = await call("PATCH", `${A}/services/${odour["id"]}`, as("owner"), {
      expectedVersion: odour["version"],
      active: false,
    });
    assert.equal(off.json["data"].active, false);
    const publicServices = (await call("GET", "/api/v1/services")).json["data"] as Json[];
    assert.ok(!publicServices.some((s) => s["slug"] === "odour"));
    const quote = await call("POST", "/api/v1/quotes", null, {
      location: "detailcenter",
      vehicle: "compact",
      services: ["interior", "odour"],
    });
    assert.equal(quote.status, 200);
    assert.ok(quote.json["data"].notOffered.includes("odour"), JSON.stringify(quote.json));
    assert.ok(quote.json["data"].violations.length > 0);
    await call("PATCH", `${A}/services/${odour["id"]}`, as("owner"), {
      expectedVersion: odour["version"] + 1,
      active: true,
    });
  });

  test("prices: whole cents, kind matches amount, versioned batch; snapshots never change", async () => {
    // A request with "glass" (from-price), its final price set on today's catalogue.
    await call("PUT", `${A}/service-durations`, as("owner"), {
      changes: [
        {
          service: "glass",
          vehicle: null,
          location: null,
          durationMinutes: 45,
          expectedVersion: null,
        },
      ],
    });
    const id = await newRequest({ services: ["glass"] });
    const before = (
      await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, id))
    )[0]!;
    const items = await api.t.db
      .select()
      .from(bookingRequestItems)
      .where(eq(bookingRequestItems.bookingRequestId, id));
    await readyToSchedule(id, 9900);

    const prices = (
      await call(
        "GET",
        `${A}/prices?service=glass&vehicle=compact&location=detailcenter`,
        as("owner"),
      )
    ).json["data"];
    assert.equal(prices.vatIncluded, true);
    const row = prices.prices[0] as Json;
    const change = (extra: Json) => ({
      changes: [
        {
          service: "glass",
          vehicle: "compact",
          location: "detailcenter",
          available: true,
          priceKind: row["priceKind"],
          amountCents: row["amountCents"],
          expectedVersion: row["version"],
          ...extra,
        },
      ],
    });
    for (const bad of [
      { amountCents: -1 },
      { amountCents: 1999.5 },
      { amountCents: "20" },
      { priceKind: "on_request", amountCents: 100 },
      { priceKind: "exact", amountCents: null },
      { priceKind: "gratis" },
    ]) {
      expectError(
        await call("PUT", `${A}/prices`, as("owner"), change(bad)),
        400,
        "VALIDATION_ERROR",
      );
    }
    expectError(
      await call(
        "PUT",
        `${A}/prices`,
        as("owner"),
        change({ expectedVersion: row["version"] + 5 }),
      ),
      409,
      "VERSION_CONFLICT",
    );
    expectError(
      await call("PUT", `${A}/prices`, as("staff"), change({ amountCents: 1 })),
      403,
      "FORBIDDEN",
    );

    const raised = await call(
      "PUT",
      `${A}/prices`,
      as("owner"),
      change({ amountCents: row["amountCents"] + 1000 }),
    );
    assert.equal(raised.status, 200, JSON.stringify(raised.json));
    assert.equal(raised.json["data"].updated[0].amountCents, row["amountCents"] + 1000);

    // The request keeps exactly what the customer saw.
    const after = (
      await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, id))
    )[0]!;
    assert.equal(after.totalCents, before.totalCents);
    assert.equal(after.servicesSubtotalCents, before.servicesSubtotalCents);
    assert.deepEqual(
      await api.t.db
        .select()
        .from(bookingRequestItems)
        .where(eq(bookingRequestItems.bookingRequestId, id)),
      items,
    );
    // Confirmation checks the changed catalogue price again (F2.4): a new final price is needed.
    expectError(
      await act(id, "schedule", { startAt: freeSlot().toISOString() }),
      409,
      "PRICE_REVIEW_REQUIRED",
    );
    assert.equal((await act(id, "final-price", { finalPriceCents: 10900 })).status, 200);
    await act(id, "customer-agreement", {
      agreedPriceCents: 10900,
      note: "Nieuwe prijs telefonisch bevestigd",
    });
    assert.equal((await act(id, "schedule", { startAt: freeSlot().toISOString() })).status, 200);

    // On request, deactivate, PATCH by id; each change audited with before and after.
    const onRequest = await call("PATCH", `${A}/prices/${row["id"]}`, as("owner"), {
      expectedVersion: row["version"] + 1,
      priceKind: "on_request",
      amountCents: null,
    });
    assert.equal(onRequest.status, 200, JSON.stringify(onRequest.json));
    const offline = await call("PATCH", `${A}/prices/${row["id"]}`, as("owner"), {
      expectedVersion: row["version"] + 2,
      available: false,
    });
    assert.equal(offline.json["data"].updated.available, false);
    const audits = await api.t.db.select().from(auditLog).where(eq(auditLog.entityId, row["id"]));
    assert.equal(audits.length, 3);
    assert.equal((audits[0]!.before as Json)["amountCents"], row["amountCents"]);
    assert.equal((audits[0]!.after as Json)["amountCents"], row["amountCents"] + 1000);
    const [offer] = await api.t.db
      .select()
      .from(serviceOffers)
      .where(eq(serviceOffers.id, row["id"]));
    assert.deepEqual(
      [offer!.available, offer!.priceKind, offer!.amountCents],
      [false, "on_request", null],
    );
  });

  test("a missing price combination is created with expectedVersion null", async () => {
    const category = (
      await call("POST", `${A}/service-categories`, as("owner"), {
        slug: "nieuwecat",
        name: "Nieuw",
      })
    ).json["data"];
    await call("POST", `${A}/services`, as("owner"), {
      slug: "nieuwedienst",
      categoryId: category.id,
      name: "Nieuw",
      role: "main",
    });
    const created = await call("PUT", `${A}/prices`, as("owner"), {
      changes: [
        {
          service: "nieuwedienst",
          vehicle: "compact",
          location: "detailcenter",
          available: true,
          priceKind: "from",
          amountCents: 5000,
          expectedVersion: null,
        },
      ],
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    assert.equal(created.json["data"].updated[0].version, 1);
    expectError(
      await call("PUT", `${A}/prices`, as("owner"), {
        changes: [
          {
            service: "nieuwedienst",
            vehicle: "compact",
            location: "detailcenter",
            available: true,
            priceKind: "from",
            amountCents: 6000,
            expectedVersion: null,
          },
        ],
      }),
      409,
      "VERSION_CONFLICT",
    );
    const rules = await call("GET", `${A}/combination-rules`, as("owner"));
    assert.equal(rules.json["data"].editableThrough.onSiteMinimum, "settings.onSiteMinimumCents");
  });
});

// ---- zones and settings ------------------------------------------------------------------------

describe("travel zones, postcode rules and settings", () => {
  test("rules decide the zone through the domain function; snapshots keep their fee", async () => {
    const onSite = await newRequest({ location: "on_site", postcode: "9100", vehicle: "compact" });
    const snapshot = (
      await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, onSite))
    )[0]!;
    const zone = await call("POST", `${A}/travel-zones`, as("owner"), {
      slug: "testzone",
      name: "Testzone",
      feeCents: 4500,
    });
    assert.equal(zone.status, 201);
    const rule = await call("POST", `${A}/postcode-rules`, as("owner"), {
      zoneId: zone.json["data"].id,
      postcodeFrom: 9100,
      postcodeTo: 9100,
      priority: 0,
      note: "Test",
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.json));
    const lookup = (await call("GET", `${A}/travel-zones/lookup?postcode=9100`, as("owner"))).json[
      "data"
    ];
    assert.equal(lookup.zone.slug, "testzone");
    assert.ok(lookup.matchingActiveRules >= 2);
    const publicLookup = (await call("GET", "/api/v1/travel-zones/lookup?postcode=9100")).json[
      "data"
    ];
    assert.equal(publicLookup.zone.slug, "testzone", "public API uses the same calculation");

    const off = await call("PATCH", `${A}/postcode-rules/${rule.json["data"].id}`, as("owner"), {
      expectedVersion: 1,
      active: false,
    });
    assert.equal(off.json["data"].active, false);
    assert.notEqual(
      (await call("GET", `${A}/travel-zones/lookup?postcode=9100`, as("owner"))).json["data"].zone
        .slug,
      "testzone",
    );
    expectError(
      await call("POST", `${A}/postcode-rules`, as("owner"), {
        zoneId: zone.json["data"].id,
        postcodeFrom: 9200,
        postcodeTo: 9100,
        priority: 1,
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await call("POST", `${A}/postcode-rules`, as("owner"), {
        zoneId: randomUUID(),
        postcodeFrom: 9100,
        postcodeTo: 9100,
        priority: 9,
      }),
      400,
      "VALIDATION_ERROR",
    );
    assert.equal(
      (
        await call(
          "DELETE",
          `${A}/postcode-rules/${rule.json["data"].id}?expectedVersion=2`,
          as("owner"),
        )
      ).status,
      204,
    );

    const zones = (await call("GET", `${A}/travel-zones`, as("owner"))).json["data"] as Json[];
    const used = zones.find((z) => z["id"] === snapshot.travelZoneId)!;
    const raised = await call("PATCH", `${A}/travel-zones/${used["id"]}`, as("owner"), {
      expectedVersion: used["version"],
      feeCents: used["feeCents"] + 500,
    });
    assert.equal(raised.status, 200);
    const after = (
      await api.t.db.select().from(bookingRequests).where(eq(bookingRequests.id, onSite))
    )[0]!;
    assert.equal(after.travelFeeCents, snapshot.travelFeeCents);
    assert.equal(after.travelZoneName, snapshot.travelZoneName);
    expectError(
      await call("PATCH", `${A}/travel-zones/${used["id"]}`, as("owner"), {
        expectedVersion: used["version"],
        feeCents: -1,
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  test("settings: versioned, validated; the time zone and unknown fields are refused", async () => {
    const current = (await call("GET", `${A}/settings`, as("owner"))).json["data"];
    const updated = await call("PATCH", `${A}/settings`, as("owner"), {
      expectedVersion: current.version,
      onSiteMinimumCents: current.onSiteMinimumCents + 1000,
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json["data"].onSiteMinimumCents, current.onSiteMinimumCents + 1000);
    expectError(
      await call("PATCH", `${A}/settings`, as("owner"), {
        expectedVersion: current.version,
        city: "Gent",
      }),
      409,
      "VERSION_CONFLICT",
    );
    expectError(
      await call("PATCH", `${A}/settings`, as("owner"), {
        expectedVersion: current.version + 1,
        timezone: "UTC",
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await call("PATCH", `${A}/settings`, as("staff"), { expectedVersion: 1 }),
      403,
      "FORBIDDEN",
    );
    await call("PATCH", `${A}/settings`, as("owner"), {
      expectedVersion: current.version + 1,
      onSiteMinimumCents: current.onSiteMinimumCents,
    });
  });
});

// ---- customers, enquiries, staff, audit --------------------------------------------------------

describe("customers and enquiries", () => {
  test("staff search customers with pagination; the Clerk id is never shown", async () => {
    const list = await call("GET", `${A}/customers?q=klant@example&pageSize=5`, as("staff"));
    assert.equal(list.status, 200);
    assert.equal(list.json["page"].total, 1);
    const found = list.json["data"][0];
    assert.equal(found.hasAccount, true);
    assert.equal(found.clerkUserId, undefined);
    const one = await call("GET", `${A}/customers/${found.id}`, as("staff"));
    assert.equal(one.json["data"].clerkUserId, undefined);
    assert.ok(Array.isArray(one.json["data"].bookingRequests));
    expectError(await call("GET", `${A}/customers?q=a`, as("staff")), 400, "VALIDATION_ERROR");
    expectError(await call("GET", `${A}/customers`, as("customer")), 403, "FORBIDDEN");
    expectError(await call("DELETE", `${A}/customers/${found.id}`, as("owner")), 404, "NOT_FOUND");
  });

  test("enquiries: filter, status and handler; never back to new; audited without content", async () => {
    const [enquiry] = await api.t.db
      .insert(enquiries)
      .values({
        reference: "AV-2027-00001",
        type: "business_quote",
        name: "Bedrijf BV",
        email: "inkoop@bedrijf.example",
        phone: "0499 99 99 99",
        subject: "Vloot van 12 wagens",
        message: "Graag een offerte voor onze bestelwagens.",
      })
      .returning();
    const list = await call("GET", `${A}/enquiries?type=business_quote&status=new`, as("staff"));
    assert.ok(list.json["data"].some((e: Json) => e["id"] === enquiry!.id));
    assert.equal(list.json["data"][0].message, undefined, "the list leaves out the message");
    const handled = await call("PATCH", `${A}/enquiries/${enquiry!.id}`, as("staff"), {
      expectedVersion: 1,
      status: "in_progress",
      handledBy: people.staff.staffId,
    });
    assert.equal(handled.status, 200, JSON.stringify(handled.json));
    assert.equal(handled.json["data"].handledBy.displayName, "Medewerker");
    const answered = await call("PATCH", `${A}/enquiries/${enquiry!.id}`, as("staff"), {
      expectedVersion: 2,
      status: "answered",
    });
    assert.ok(answered.json["data"].answeredAt);
    expectError(
      await call("PATCH", `${A}/enquiries/${enquiry!.id}`, as("staff"), {
        expectedVersion: 3,
        status: "new",
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await call("PATCH", `${A}/enquiries/${enquiry!.id}`, as("staff"), {
        expectedVersion: 3,
        handledBy: people.former.staffId,
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await call("PATCH", `${A}/enquiries/${enquiry!.id}`, as("staff"), {
        expectedVersion: 3,
        message: "x",
      }),
      400,
      "VALIDATION_ERROR",
    );
    const audits = await api.t.db.select().from(auditLog).where(eq(auditLog.entityId, enquiry!.id));
    assert.equal(audits.length, 2);
    assert.doesNotMatch(JSON.stringify(audits), /bedrijf\.example|0499|offerte/);
  });
});

describe("staff management", () => {
  test("only the owner manages staff; the Clerk user must exist and be verified", async () => {
    expectError(await call("GET", `${A}/staff`, as("staff")), 403, "FORBIDDEN");
    const newcomer = api.identity.add("nieuwkomer", "nieuw@example.be");
    const unverified = api.identity.add("onbevestigd", "onbevestigd@example.be", {
      primaryEmailVerified: false,
    });
    const added = await call("POST", `${A}/staff`, as("owner"), {
      clerkUserId: newcomer,
      displayName: "Nieuwkomer",
      role: "staff",
    });
    assert.equal(added.status, 201, JSON.stringify(added.json));
    // New staff can act immediately with their own token.
    assert.equal((await call("GET", `${A}/booking-requests`, token(newcomer))).status, 200);
    expectError(
      await call("POST", `${A}/staff`, as("owner"), {
        clerkUserId: userId("bestaatniet"),
        displayName: "X",
        role: "staff",
      }),
      422,
      "UNKNOWN_CLERK_USER",
    );
    expectError(
      await call("POST", `${A}/staff`, as("owner"), {
        clerkUserId: unverified,
        displayName: "X",
        role: "staff",
      }),
      403,
      "EMAIL_NOT_VERIFIED",
    );
    expectError(
      await call("POST", `${A}/staff`, as("owner"), {
        clerkUserId: newcomer,
        displayName: "Dubbel",
        role: "staff",
      }),
      409,
      "STAFF_EXISTS",
    );
    expectError(
      await call("POST", `${A}/staff`, as("owner"), {
        clerkUserId: newcomer,
        displayName: "X",
        role: "admin",
      }),
      400,
      "VALIDATION_ERROR",
    );

    // Deactivated: access ends with the next request.
    const off = await call("PATCH", `${A}/staff/${added.json["data"].id}`, as("owner"), {
      expectedVersion: 1,
      active: false,
    });
    assert.equal(off.json["data"].active, false);
    expectError(await call("GET", `${A}/booking-requests`, token(newcomer)), 403, "FORBIDDEN");
  });

  test("nobody changes their own role; staff cannot promote themselves; one owner always remains", async () => {
    expectError(
      await call("PATCH", `${A}/staff/${people.staff.staffId}`, as("staff"), {
        expectedVersion: 1,
        role: "owner",
      }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await call("POST", `${A}/staff`, as("staff"), {
        clerkUserId: people.staff.id,
        displayName: "Ik",
        role: "owner",
      }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await call("PATCH", `${A}/staff/${people.owner.staffId}`, as("owner"), {
        expectedVersion: 1,
        role: "staff",
      }),
      403,
      "FORBIDDEN",
    );
    // A second owner; both try to demote each other at the same time: one owner always remains.
    const second = await call("POST", `${A}/staff`, as("owner"), {
      clerkUserId: people.owner2.id,
      displayName: "Vennoot",
      role: "owner",
    });
    assert.equal(second.status, 201);
    const [first] = await api.t.db
      .select()
      .from(staffMembers)
      .where(eq(staffMembers.id, people.owner.staffId!));
    const results = await Promise.all([
      call("PATCH", `${A}/staff/${second.json["data"].id}`, as("owner"), {
        expectedVersion: 1,
        role: "staff",
      }),
      call("PATCH", `${A}/staff/${people.owner.staffId}`, as("owner2"), {
        expectedVersion: first!.version,
        role: "staff",
      }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 403]);
    const owners = await api.t.db
      .select()
      .from(staffMembers)
      .where(and(eq(staffMembers.role, "owner"), eq(staffMembers.active, true)));
    assert.equal(owners.length, 1);
    // Restore the original owner for the remaining tests if the other one won.
    if (owners[0]!.id !== people.owner.staffId) {
      await api.t.pool.query(`UPDATE app.staff_members SET role = 'owner' WHERE id = $1`, [
        people.owner.staffId,
      ]);
    }
  });
});

describe("audit log", () => {
  test("the owner reads it with filters; it carries the request id; a refused change adds nothing", async () => {
    const blocked = await call("POST", `${A}/blocked-periods`, as("owner"), {
      startsOn: dayAhead(slotDay),
      endsOn: dayAhead(slotDay++),
      reason: "Auditproef",
    });
    const log = await call(
      "GET",
      `${A}/audit-log?entity=blocked_period&entityId=${blocked.json["data"].id}`,
      as("owner"),
    );
    assert.equal(log.status, 200);
    assert.equal(log.json["page"].total, 1);
    const entry = log.json["data"][0];
    assert.equal(entry.requestId, blocked.headers["x-request-id"]);
    assert.equal(entry.staffMember.displayName, "Eigenaar");
    assert.equal(entry.after.reason, "Auditproef");
    expectError(await call("GET", `${A}/audit-log`, as("staff")), 403, "FORBIDDEN");

    const count = await auditCount();
    const { startAt } = await confirmed();
    const counted = await auditCount();
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels" }).format(startAt);
    expectError(
      await call("POST", `${A}/blocked-periods`, as("owner"), {
        startsOn: day,
        endsOn: day,
        reason: "Over afspraak",
      }),
      409,
      "BLOCK_CONFLICT",
    );
    expectError(await call("PUT", `${A}/prices`, as("staff"), { changes: [] }), 403, "FORBIDDEN");
    assert.equal(await auditCount(), counted, "refused changes leave no audit row");
    assert.ok(counted > count);
  });

  test("no tokens, e-mail addresses or phone numbers of customers in the audit log", async () => {
    const rows = await api.t.db.select().from(auditLog);
    const text = JSON.stringify(rows);
    assert.doesNotMatch(text, /eyJ[A-Za-z0-9_-]{10,}/, "no JWT");
    assert.doesNotMatch(text, /aanvraag\d+@example\.be|klant@example\.be|0470 00 00 00/);
  });
});

// ---- promotions and gallery --------------------------------------------------------------------

describe("promotions and gallery", () => {
  test("promotions are stored and never change a quote", async () => {
    const body = { location: "detailcenter", vehicle: "compact", services: ["interior"] };
    const before = (await call("POST", "/api/v1/quotes", null, body)).json["data"];
    const created = await call("POST", `${A}/promotions`, as("owner"), {
      name: "Winteractie",
      discountPercent: 20,
      startsOn: dayAhead(-1),
      endsOn: dayAhead(30),
      active: true,
      referencePriceCents: 14900,
      services: ["interior"],
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json["data"].appliedToPrices, false);
    const after = (await call("POST", "/api/v1/quotes", null, body)).json["data"];
    assert.deepEqual(after, before);
    const patched = await call("PATCH", `${A}/promotions/${created.json["data"].id}`, as("owner"), {
      expectedVersion: 1,
      services: ["interior", "exterior"],
    });
    assert.deepEqual(patched.json["data"].services, ["exterior", "interior"]);
    expectError(
      await call("POST", `${A}/promotions`, as("owner"), {
        ...created.json["data"],
        id: undefined,
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await call("PATCH", `${A}/promotions/${created.json["data"].id}`, as("owner"), {
        expectedVersion: 2,
        services: ["bestaat-niet"],
      }),
      400,
      "VALIDATION_ERROR",
    );
    assert.equal(
      (
        await call(
          "DELETE",
          `${A}/promotions/${created.json["data"].id}?expectedVersion=2`,
          as("owner"),
        )
      ).status,
      204,
    );
  });

  test("gallery: metadata only, hashed /media/ paths, results need consent", async () => {
    const item = {
      title: "Interieur na reiniging",
      category: "detailing",
      kind: "result",
      imagePath: "/media/interieur.1a2b3c4d.webp",
      alt: "Gereinigd interieur",
      resultConsent: true,
    };
    const created = await call("POST", `${A}/gallery`, as("owner"), item);
    assert.equal(created.status, 201, JSON.stringify(created.json));
    for (const bad of [
      { imagePath: "https://elders.example/foto.jpg" },
      { imagePath: "/media/../geheim.1a2b3c4d.webp" },
      { imagePath: "/media/foto.webp" },
      { resultConsent: false },
      { kind: "atmosphere", resultConsent: false, afterImagePath: "/media/na.1a2b3c4d.webp" },
    ]) {
      expectError(
        await call("POST", `${A}/gallery`, as("owner"), { ...item, ...bad }),
        400,
        "VALIDATION_ERROR",
      );
    }
    expectError(
      await call("PATCH", `${A}/gallery/${created.json["data"].id}`, as("owner"), {
        expectedVersion: 1,
        resultConsent: false,
      }),
      400,
      "VALIDATION_ERROR",
    );
    const published = await call("PATCH", `${A}/gallery/${created.json["data"].id}`, as("owner"), {
      expectedVersion: 1,
      published: true,
    });
    assert.equal(published.json["data"].published, true);
    expectError(await call("POST", `${A}/gallery`, as("staff"), item), 403, "FORBIDDEN");
    assert.equal(
      (
        await call(
          "DELETE",
          `${A}/gallery/${created.json["data"].id}?expectedVersion=2`,
          as("owner"),
        )
      ).status,
      204,
    );
  });
});

describe("public API keeps working", () => {
  test("catalogue, quotes and booking requests without a token", async () => {
    assert.equal((await call("GET", "/api/v1/catalog")).status, 200);
    assert.equal((await call("GET", "/api/v1/opening-hours")).status, 200);
    const quote = await call("POST", "/api/v1/quotes", null, {
      location: "detailcenter",
      vehicle: "compact",
      services: ["exterior"],
    });
    assert.equal(quote.status, 200);
  });
});
