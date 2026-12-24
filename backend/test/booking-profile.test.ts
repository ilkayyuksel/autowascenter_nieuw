/**
 * F4.12: the booking wizard on the customer profile. Server-side customer identification for every
 * signed-in kind (customer, owner, staff, a new user), the profile snapshot and the service
 * address of a request, and the security of the public booking endpoint; against a temporary,
 * migrated and seeded PostgreSQL database with real Clerk-format tokens.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { bookingRequests, customers, staffMembers } from "../src/db/schema/index.ts";
import { createAuthenticatedApi, dayAhead, token, userId, type Json } from "./clerk-fixtures.ts";
import { configurePlanning, localStart } from "./planning.ts";

let api: Awaited<ReturnType<typeof createAuthenticatedApi>>;
const ME = "/api/v1/me";
const as = (name: string) => token(userId(name));

const person = { firstName: "Lien", lastName: "Peeters", phone: "0470 12 34 56" };
const billing = {
  street: "Facturatiestraat",
  houseNumber: "1",
  box: null,
  postcode: "9100",
  city: "Sint-Niklaas",
  country: "BE",
};
const service = {
  street: "Werfstraat",
  houseNumber: "8",
  box: null,
  postcode: "9000",
  city: "Gent",
  country: "BE",
};
const company = {
  companyName: "Glans BV",
  vatNumber: "BE 0403.170.701",
  enterpriseNumber: "0403.170.701",
  billingEmail: "facturen@glans.be",
};

let day = 30;
type Place = { location: "detailcenter" } | { location: "on_site"; address: Json };
const detailcenter: Place = { location: "detailcenter" };

async function quoteFor(place: Place, services: string[], vehicle: string) {
  const quote = await api.call("POST", "/api/v1/quotes", null, {
    location: place.location,
    ...(place.location === "on_site" ? { postcode: place.address["postcode"] } : {}),
    vehicle,
    services,
  });
  assert.equal(quote.status, 200, JSON.stringify(quote.json));
  return quote.json["data"].totalCents as number | null;
}

/** A complete wizard body; a new preferred date each time keeps duplicate detection away. */
async function body(place: Place = detailcenter, extra: Json = {}) {
  day += 1;
  const services = place.location === "on_site" ? ["interior", "exterior", "seats"] : ["interior"];
  const vehicle = place.location === "on_site" ? "suv" : "compact";
  return {
    ...place,
    coveredGarage: null,
    vehicle: { category: vehicle },
    services,
    slot: { startAt: localStart(dayAhead(day), "09:00") },
    customer: { ...person, email: "getypt@example.be" },
    expectedTotalCents: await quoteFor(place, services, vehicle),
    ...extra,
  };
}

async function submit(bearer: string | null, payload: Json, key: string = randomUUID()) {
  const response = await api.app.inject({
    method: "POST",
    url: "/api/v1/booking-requests",
    headers: { "idempotency-key": key, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    payload,
  });
  return { status: response.statusCode, json: JSON.parse(response.body) as Json };
}

async function stored(reference: string) {
  const [row] = await api.t.db
    .select()
    .from(bookingRequests)
    .where(eq(bookingRequests.reference, reference));
  return row!;
}

async function customersOf(name: string) {
  return api.t.db
    .select()
    .from(customers)
    .where(eq(customers.clerkUserId, userId(name)));
}

const countRequests = async () =>
  Number(
    (await api.t.pool.query<{ n: string }>(`SELECT count(*) AS n FROM app.booking_requests`))
      .rows[0]!.n,
  );

function expectError(response: { status: number; json: Json }, status: number, code: string) {
  assert.equal(response.status, status, JSON.stringify(response.json));
  assert.equal(response.json["error"]["code"], code, JSON.stringify(response.json));
}

async function onboard(name: string, data: Json) {
  const response = await api.call("POST", `${ME}/onboarding`, as(name), { ...person, ...data });
  assert.equal(response.status, 200, JSON.stringify(response.json));
}

async function staffRows() {
  return api.t.pool.query(
    `SELECT id, clerk_user_id, role, active, version FROM app.staff_members ORDER BY id`,
  );
}

before(async () => {
  api = await createAuthenticatedApi();
  // F4.16 test fixture: bookings carry a chosen start time, which needs configured planning.
  await configurePlanning(api.t.pool);
  for (const name of [
    "particulier",
    "zaak",
    "adres",
    "eigenaar",
    "medewerker",
    "nieuw",
    "parallel",
    "veilig",
    "token",
    "prijs",
    "fout",
    "dubbel",
  ])
    api.identity.add(name, `${name}@example.be`);
  api.identity.add("onbevestigd", "onbevestigd@example.be", { primaryEmailVerified: false });
  await api.t.db.insert(staffMembers).values([
    { clerkUserId: userId("eigenaar"), displayName: "Eigenaar", role: "owner" },
    { clerkUserId: userId("medewerker"), displayName: "Medewerker", role: "staff" },
  ]);
  await onboard("particulier", { accountType: "individual", billingAddress: billing });
  await onboard("zaak", {
    accountType: "business",
    company,
    billingAddress: billing,
    serviceAddress: service,
  });
});

after(async () => {
  await api.close();
});

describe("guests", () => {
  test("a guest still books without an account: no customer, no profile snapshot", async () => {
    const response = await submit(null, await body());
    assert.equal(response.status, 201, JSON.stringify(response.json));
    const row = await stored(response.json["data"].reference);
    assert.equal(row.customerId, null);
    assert.equal(row.contactEmail, "getypt@example.be");
    assert.equal(row.customerAccountType, null);
    assert.equal(row.billingStreet, null);
  });
});

describe("signed-in customers: profile snapshot", () => {
  test("an individual: linked, account e-mail from the profile, contact edits for this request only", async () => {
    const response = await submit(
      as("particulier"),
      await body(detailcenter, {
        customer: {
          firstName: "Lieve",
          lastName: "Peeters",
          phone: "0470 99 99 99",
          email: "x@y.be",
        },
      }),
    );
    assert.equal(response.status, 201, JSON.stringify(response.json));
    const row = await stored(response.json["data"].reference);
    const [customer] = await customersOf("particulier");
    assert.equal(row.customerId, customer!.id);
    // The e-mail address of a signed-in booker is the verified account address, never the body.
    assert.equal(row.contactEmail, "particulier@example.be");
    // Name and phone may differ for this one request; the profile itself is not changed.
    assert.equal(row.contactFirstName, "Lieve");
    assert.equal(row.contactPhone, "0470 99 99 99");
    const [after] = await customersOf("particulier");
    assert.equal(after!.firstName, "Lien");
    assert.equal(after!.phone, "0470 12 34 56");
    assert.equal(after!.version, customer!.version);
    assert.equal(row.customerAccountType, "individual");
    assert.equal(row.companyName, null);
    assert.equal(row.billingStreet, "Facturatiestraat");
    // Detailcenter: no service address at all, also not the billing address.
    assert.equal(row.location, "detailcenter");
    assert.equal(row.street, null);
    assert.equal(row.postcode, null);
    assert.equal(row.city, null);
  });

  test("a business: company, VAT, enterprise number, billing e-mail and address from the database", async () => {
    // Company details in the body are refused (strict schema), so the browser cannot replace them.
    expectError(
      await submit(as("zaak"), await body(detailcenter, { company: { companyName: "Nep NV" } })),
      400,
      "VALIDATION_ERROR",
    );
    const response = await submit(as("zaak"), await body());
    assert.equal(response.status, 201, JSON.stringify(response.json));
    const row = await stored(response.json["data"].reference);
    assert.equal(row.customerAccountType, "business");
    assert.equal(row.companyName, "Glans BV");
    assert.equal(row.vatNumber, "BE0403170701");
    assert.equal(row.enterpriseNumber, "0403170701");
    assert.equal(row.billingEmail, "facturen@glans.be");
    assert.equal(row.billingStreet, "Facturatiestraat");
    assert.equal(row.contactEmail, "zaak@example.be");
  });
});

describe("service address versus billing address", () => {
  test("on site with the default service address: the chosen address is stored", async () => {
    const response = await submit(
      as("zaak"),
      await body({
        location: "on_site",
        address: { postcode: "9000", street: "Werfstraat 8", city: "Gent" },
      }),
    );
    assert.equal(response.status, 201, JSON.stringify(response.json));
    const row = await stored(response.json["data"].reference);
    assert.equal(row.postcode, "9000");
    assert.equal(row.street, "Werfstraat 8");
    assert.equal(row.city, "Gent");
    // The billing address stays the billing snapshot, separate from where the work happens.
    assert.equal(row.billingStreet, "Facturatiestraat");
    assert.equal(row.billingPostcode, "9100");
  });

  test("on site with another address for this request only; a later profile change leaves the request", async () => {
    await onboard("adres", {
      accountType: "individual",
      billingAddress: billing,
      serviceAddress: service,
    });
    const response = await submit(
      as("adres"),
      await body({
        location: "on_site",
        address: { postcode: "9050", street: "Andere straat 5", city: "Gentbrugge" },
      }),
    );
    assert.equal(response.status, 201, JSON.stringify(response.json));
    const reference = response.json["data"].reference as string;
    const row = await stored(reference);
    assert.equal(row.street, "Andere straat 5");
    assert.equal(row.postcode, "9050");
    // Neither the default service address nor the billing address is used instead.
    assert.notEqual(row.street, "Facturatiestraat 1");
    const profile = (await api.call("GET", ME, as("adres"))).json["data"];
    assert.equal(profile.serviceAddress.street, "Werfstraat", "profile not changed by the booking");

    const changed = await api.call("PATCH", ME, as("adres"), {
      serviceAddress: { ...service, street: "Nieuwe werf", postcode: "9030", city: "Mariakerke" },
      billingAddress: { ...billing, street: "Nieuwe facturatie" },
      expectedVersion: profile.version,
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.json));
    const again = await stored(reference);
    assert.equal(again.street, "Andere straat 5");
    assert.equal(again.postcode, "9050");
    assert.equal(again.billingStreet, "Facturatiestraat");
    // The customer sees the historical snapshot of the request.
    const own = await api.call("GET", `${ME}/booking-requests/${reference}`, as("adres"));
    assert.equal(own.json["data"].street, "Andere straat 5");
    assert.equal(own.json["data"].postcode, "9050");
  });
});

describe("customer linking for owner and staff", () => {
  for (const [name, role] of [
    ["eigenaar", "owner"],
    ["medewerker", "staff"],
  ] as const) {
    test(`the ${role} books as their own customer; the staff identity stays separate`, async () => {
      const staffBefore = (await staffRows()).rows;
      // No customer record yet: the booking provisions it, then asks for the registration.
      expectError(await submit(as(name), await body()), 409, "PROFILE_INCOMPLETE");
      assert.equal((await customersOf(name)).length, 1);
      await onboard(name, { accountType: "individual" });

      const response = await submit(as(name), await body());
      assert.equal(response.status, 201, JSON.stringify(response.json));
      const row = await stored(response.json["data"].reference);
      const [customer] = await customersOf(name);
      assert.equal(row.customerId, customer!.id);
      assert.equal(row.contactEmail, `${name}@example.be`);

      // The history names the customer as actor, never the staff member.
      const events = await api.t.pool.query(
        `SELECT actor, customer_id, staff_member_id FROM app.booking_status_events
          WHERE booking_request_id = $1`,
        [row.id],
      );
      assert.deepEqual(events.rows, [
        { actor: "customer", customer_id: customer!.id, staff_member_id: null },
      ]);
      // Same staff rows, roles, versions; rights unchanged.
      assert.deepEqual((await staffRows()).rows, staffBefore);
      const session = await api.call("GET", "/api/v1/admin/session", as(name));
      assert.equal(session.status, 200);
      assert.equal(session.json["data"].role, role);
      // The request is in their own customer portal.
      const own = await api.call("GET", `${ME}/booking-requests`, as(name));
      assert.ok(
        (own.json["data"] as Json[]).some((r) => r["reference"] === row.reference),
        "own request listed",
      );
    });
  }

  test("a new signed-in user: the record is provisioned once, booking waits for the registration", async () => {
    const before = await countRequests();
    expectError(await submit(as("nieuw"), await body()), 409, "PROFILE_INCOMPLETE");
    assert.equal(await countRequests(), before, "nothing stored");
    const records = await customersOf("nieuw");
    assert.equal(records.length, 1);
    assert.equal(records[0]!.email, "nieuw@example.be");
    assert.equal(records[0]!.onboardingCompletedAt, null);
    await onboard("nieuw", { accountType: "individual" });
    const response = await submit(as("nieuw"), await body());
    assert.equal(response.status, 201);
    assert.equal((await stored(response.json["data"].reference)).customerId, records[0]!.id);
  });

  test("an unverified e-mail address never links: refused, no record, nothing stored", async () => {
    const before = await countRequests();
    expectError(await submit(as("onbevestigd"), await body()), 403, "EMAIL_NOT_VERIFIED");
    assert.equal((await customersOf("onbevestigd")).length, 0);
    assert.equal(await countRequests(), before);
    const guests = await api.t.pool.query(
      `SELECT count(*)::int AS n FROM app.customers WHERE email = 'onbevestigd@example.be'`,
    );
    assert.equal(guests.rows[0].n, 0);
  });

  test("several unlinked records with the same address are not merged", async () => {
    await api.t.db.insert(customers).values([
      { firstName: "Een", lastName: "Gast", email: "dubbel@example.be", phone: "0470 00 00 01" },
      { firstName: "Twee", lastName: "Gast", email: "dubbel@example.be", phone: "0470 00 00 02" },
    ]);
    expectError(await submit(as("dubbel"), await body()), 409, "PROFILE_INCOMPLETE");
    const all = await api.t.pool.query(
      `SELECT clerk_user_id FROM app.customers WHERE email = 'dubbel@example.be' ORDER BY created_at`,
    );
    assert.equal(all.rows.length, 3, "a new record; the two guest records stay as they are");
    assert.equal(all.rows.filter((r) => r.clerk_user_id === null).length, 2);
    await onboard("dubbel", { accountType: "individual" });
    const response = await submit(as("dubbel"), await body());
    assert.equal(response.status, 201);
    const [own] = await customersOf("dubbel");
    assert.equal((await stored(response.json["data"].reference)).customerId, own!.id);
  });

  test("parallel first submissions provision exactly one customer record", async () => {
    const payloads = await Promise.all([1, 2, 3, 4, 5].map(() => body()));
    const results = await Promise.all(payloads.map((p) => submit(as("parallel"), p)));
    for (const result of results) expectError(result, 409, "PROFILE_INCOMPLETE");
    assert.equal((await customersOf("parallel")).length, 1);
    await onboard("parallel", { accountType: "individual" });
    const next = await Promise.all([1, 2, 3].map(() => body()));
    const created = await Promise.all(next.map((p) => submit(as("parallel"), p)));
    const [customer] = await customersOf("parallel");
    for (const result of created) {
      assert.equal(result.status, 201, JSON.stringify(result.json));
      assert.equal((await stored(result.json["data"].reference)).customerId, customer!.id);
    }
    assert.equal((await customersOf("parallel")).length, 1);
  });
});

describe("security of the booking endpoint", () => {
  test("customer ids, Clerk user ids, roles and admin fields in the body are refused", async () => {
    await onboard("veilig", { accountType: "individual" });
    const [other] = await customersOf("particulier");
    const staffBefore = (await staffRows()).rows;
    const before = await countRequests();
    for (const extra of [
      { customerId: other!.id },
      { clerkUserId: userId("eigenaar") },
      { customer: { ...person, email: "a@b.be", customerId: other!.id } },
      { role: "owner" },
      { staffRole: "owner" },
      { permissions: ["staff:manage"] },
      { customerAccountType: "business" },
    ]) {
      expectError(
        await submit(as("veilig"), await body(detailcenter, extra)),
        400,
        "VALIDATION_ERROR",
      );
      expectError(await submit(null, await body(detailcenter, extra)), 400, "VALIDATION_ERROR");
    }
    assert.equal(await countRequests(), before);
    assert.deepEqual((await staffRows()).rows, staffBefore);
    // Booking never grants admin access.
    const response = await submit(as("veilig"), await body());
    assert.equal(response.status, 201);
    expectError(await api.call("GET", "/api/v1/admin/session", as("veilig")), 403, "FORBIDDEN");
    expectError(
      await api.call("GET", "/api/v1/admin/booking-requests", as("veilig")),
      403,
      "FORBIDDEN",
    );
  });

  test("another customer's request stays invisible", async () => {
    const response = await submit(as("particulier"), await body());
    const reference = response.json["data"].reference as string;
    expectError(
      await api.call("GET", `${ME}/booking-requests/${reference}`, as("zaak")),
      404,
      "NOT_FOUND",
    );
    const list = (await api.call("GET", `${ME}/booking-requests`, as("zaak"))).json[
      "data"
    ] as Json[];
    assert.ok(!list.some((r) => r["reference"] === reference));
  });
});

describe("submission", () => {
  test("an expired token is refused; a fresh token with the same key stores once", async () => {
    await onboard("token", { accountType: "individual" });
    const payload = await body();
    const key = randomUUID();
    const before = await countRequests();
    const expired = token(userId("token"), {
      claims: { exp: Math.floor(Date.now() / 1000) - 120 },
    });
    expectError(await submit(expired, payload, key), 401, "UNAUTHENTICATED");
    assert.equal(await countRequests(), before);
    const first = await submit(as("token"), payload, key);
    assert.equal(first.status, 201);
    const replay = await submit(as("token"), payload, key);
    assert.equal(replay.status, 200, "same key: the stored request, no second one");
    assert.equal(replay.json["data"].reference, first.json["data"].reference);
    assert.equal(await countRequests(), before + 1);
  });

  test("PRICE_CHANGED for a signed-in booker stores nothing", async () => {
    await onboard("prijs", { accountType: "individual" });
    const before = await countRequests();
    const response = await submit(as("prijs"), await body(detailcenter, { expectedTotalCents: 1 }));
    expectError(response, 409, "PRICE_CHANGED");
    assert.ok(response.json["error"].quote);
    assert.equal(await countRequests(), before);
  });

  test("a failed transaction stores no request and no half snapshot", async () => {
    await onboard("fout", { accountType: "business", company, billingAddress: billing });
    const before = await countRequests();
    await api.t.pool.query(`REVOKE INSERT ON app.booking_status_events FROM ${api.role}`);
    try {
      const response = await submit(as("fout"), await body());
      assert.equal(response.status, 500);
      assert.ok(!JSON.stringify(response.json).includes("booking_status_events"));
    } finally {
      await api.t.pool.query(`GRANT INSERT ON app.booking_status_events TO ${api.role}`);
    }
    assert.equal(await countRequests(), before);
    const response = await submit(as("fout"), await body());
    assert.equal(response.status, 201);
    assert.equal((await stored(response.json["data"].reference)).companyName, "Glans BV");
  });
});
