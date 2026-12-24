/**
 * F4.10: onboarding, the customer and business profile, e-mail synchronisation with Clerk and the
 * profile snapshot on booking requests, against a temporary, migrated and seeded PostgreSQL
 * database with real Clerk-format tokens. Assertions on stored data read the database directly.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  auditLog,
  bookingRequests,
  customerAddresses,
  customerCompanies,
  customers,
  staffMembers,
} from "../src/db/schema/index.ts";
import { createAuthenticatedApi, dayAhead, token, userId, type Json } from "./clerk-fixtures.ts";
import { configurePlanning, localStart } from "./planning.ts";

let api: Awaited<ReturnType<typeof createAuthenticatedApi>>;
const ME = "/api/v1/me";
const call = (...args: Parameters<typeof api.call>) => api.call(...args);
const as = (name: string) => token(userId(name));

function expectError(response: { status: number; json: Json }, status: number, code: string) {
  assert.equal(response.status, status, JSON.stringify(response.json));
  assert.equal(response.json["error"]["code"], code, JSON.stringify(response.json));
}

const person = { firstName: "Lien", lastName: "Peeters", phone: "0470 12 34 56" };
const address = {
  street: "Kerkstraat",
  houseNumber: "12A",
  box: "3",
  postcode: "9100",
  city: "Sint-Niklaas",
  country: "BE",
};
const company = {
  companyName: "Glans BV",
  vatNumber: "BE 0403.170.701",
  billingEmail: "Facturen@Glans.be",
};

async function customerOf(name: string) {
  const [row] = await api.t.db
    .select()
    .from(customers)
    .where(eq(customers.clerkUserId, userId(name)));
  return row!;
}

async function onboard(name: string, body: Json) {
  return call("POST", `${ME}/onboarding`, as(name), body);
}

let bookings = 0;
async function book(name: string | null, extra: Json = {}) {
  bookings += 1;
  const quote = await call("POST", "/api/v1/quotes", null, {
    location: "detailcenter",
    vehicle: "compact",
    services: ["interior"],
  });
  const response = await api.app.inject({
    method: "POST",
    url: "/api/v1/booking-requests",
    headers: {
      "idempotency-key": randomUUID(),
      ...(name ? { authorization: `Bearer ${as(name)}` } : {}),
    },
    payload: {
      location: "detailcenter",
      coveredGarage: null,
      vehicle: { category: "compact" },
      services: ["interior"],
      // A new day each time: no duplicate, no slot conflict.
      slot: { startAt: localStart(dayAhead(14 + bookings), "09:00") },
      customer: {
        firstName: "Lien",
        lastName: "Peeters",
        email: "lien@example.be",
        phone: "0470 12 34 56",
      },
      expectedTotalCents: quote.json["data"].totalCents,
      ...extra,
    },
  });
  assert.equal(response.statusCode, 201, response.body);
  const reference = (JSON.parse(response.body) as Json)["data"].reference as string;
  const [row] = await api.t.db
    .select()
    .from(bookingRequests)
    .where(eq(bookingRequests.reference, reference));
  return row!;
}

before(async () => {
  api = await createAuthenticatedApi();
  // F4.16 test fixture: bookings carry a chosen start time, which needs configured planning.
  await configurePlanning(api.t.pool);
  for (const name of ["lien", "bedrijf", "half", "dubbel", "wissel", "rest", "boeker", "zaak"])
    api.identity.add(name, `${name}@example.be`);
  api.identity.add("onbevestigd", "onbevestigd@example.be", { primaryEmailVerified: false });
  api.identity.add("eigenaar", "eigenaar@example.be");
  api.identity.add("medewerker", "medewerker@example.be");
  api.identity.add("toegang", "toegang@example.be");
  api.identity.add("oudstaff", "oudstaff@example.be");
  await api.t.db.insert(staffMembers).values([
    { clerkUserId: userId("eigenaar"), displayName: "Eigenaar", role: "owner" },
    { clerkUserId: userId("medewerker"), displayName: "Medewerker", role: "staff" },
  ]);
});

after(async () => {
  await api.close();
});

describe("registration (onboarding)", () => {
  test("a new individual completes onboarding with only the required fields", async () => {
    const first = await call("GET", ME, as("lien"));
    assert.equal(first.status, 200);
    assert.equal(first.json["data"].onboardingCompleted, false);
    // Names come from Clerk; gsm and account type are still missing: not a completed registration.
    assert.deepEqual(first.json["data"].missing, ["phone", "accountType"]);

    const done = await onboard("lien", { ...person, accountType: "individual" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    const data = done.json["data"];
    assert.equal(data.onboardingCompleted, true);
    assert.equal(data.accountType, "individual");
    assert.equal(data.email, "lien@example.be");
    assert.equal(data.company, null);
    assert.equal(data.billingAddress, null);
    assert.equal(data.serviceAddress, null);
    assert.deepEqual(data.missing, []);
    const row = await customerOf("lien");
    assert.ok(row.onboardingCompletedAt);
    assert.equal(row.phone, "0470 12 34 56");
  });

  test("a new business gives a company name; VAT number and billing e-mail are normalised", async () => {
    const done = await onboard("bedrijf", {
      ...person,
      accountType: "business",
      company,
      billingAddress: address,
    });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    const data = done.json["data"];
    assert.equal(data.accountType, "business");
    assert.equal(data.companyActive, true);
    assert.deepEqual(data.company, {
      companyName: "Glans BV",
      vatNumber: "BE0403170701",
      enterpriseNumber: null,
      billingEmail: "facturen@glans.be",
    });
    assert.deepEqual(data.billingAddress, address);
    assert.deepEqual(data.missing, []);
    const id = (await customerOf("bedrijf")).id;
    const stored = await api.t.db
      .select()
      .from(customerAddresses)
      .where(eq(customerAddresses.customerId, id));
    assert.equal(stored.length, 1);
    assert.equal(stored[0]!.kind, "billing");
  });

  test("required fields: names, gsm, account type, and a company name for a business", async () => {
    assert.equal((await call("GET", ME, as("half"))).status, 200);
    const missing = await onboard("half", { firstName: "Half" });
    expectError(missing, 400, "VALIDATION_ERROR");
    for (const field of ["lastName", "phone", "accountType"])
      assert.ok(missing.json["error"].fields[field], field);
    const business = await onboard("half", { ...person, accountType: "business" });
    expectError(business, 400, "VALIDATION_ERROR");
    assert.ok(business.json["error"].fields["company.companyName"]);
    const badVat = await onboard("half", {
      ...person,
      accountType: "business",
      company: { companyName: "X", vatNumber: "BE0403170702" },
    });
    assert.ok(badVat.json["error"].fields["company.vatNumber"]);
    const badAddress = await onboard("half", {
      ...person,
      accountType: "individual",
      serviceAddress: { ...address, postcode: "12" },
    });
    assert.ok(badAddress.json["error"].fields["serviceAddress.postcode"]);
    // Nothing was stored: the profile is still incomplete.
    const row = await customerOf("half");
    assert.equal(row.onboardingCompletedAt, null);
    assert.equal(row.accountType, null);
    const view = await call("GET", ME, as("half"));
    assert.equal(view.json["data"].onboardingCompleted, false);
    assert.ok(view.json["data"].missing.includes("accountType"));
  });

  test("an unverified primary e-mail address cannot register", async () => {
    expectError(
      await onboard("onbevestigd", { ...person, accountType: "individual" }),
      403,
      "EMAIL_NOT_VERIFIED",
    );
    const [row] = await api.t.db
      .select()
      .from(customers)
      .where(eq(customers.clerkUserId, userId("onbevestigd")));
    assert.equal(row, undefined);
  });

  test("onboarding runs once; a second attempt is refused and changes nothing", async () => {
    assert.equal((await onboard("dubbel", { ...person, accountType: "individual" })).status, 200);
    const again = await onboard("dubbel", {
      ...person,
      firstName: "Ander",
      accountType: "business",
      company,
    });
    expectError(again, 409, "ONBOARDING_COMPLETED");
    const row = await customerOf("dubbel");
    assert.equal(row.firstName, "Lien");
    assert.equal(row.accountType, "individual");
  });

  test("no role, staff flag, customer id or e-mail is accepted; registration never makes staff", async () => {
    for (const extra of [
      { role: "owner" },
      { staffRole: "staff" },
      { isAdmin: true },
      { customerId: randomUUID() },
      { email: "ander@example.be" },
      { clerkUserId: "user_x" },
    ]) {
      expectError(
        await onboard("rest", { ...person, accountType: "individual", ...extra }),
        400,
        "VALIDATION_ERROR",
      );
    }
    assert.equal((await onboard("rest", { ...person, accountType: "individual" })).status, 200);
    const staff = await api.t.db.select().from(staffMembers);
    assert.deepEqual(
      staff.map((s) => s.clerkUserId).sort(),
      [userId("eigenaar"), userId("medewerker")].sort(),
    );
    // The new customer stays a customer: the admin API refuses them.
    expectError(await call("GET", "/api/v1/admin/session", as("rest")), 403, "FORBIDDEN");
    const view = await call("GET", ME, as("rest"));
    assert.equal(view.json["data"].staffRole, null);
  });
});

describe("profile", () => {
  test("own profile: names, gsm, company, VAT and both addresses change with the version", async () => {
    let view = (await call("GET", ME, as("bedrijf"))).json["data"];
    const changed = await call("PATCH", ME, as("bedrijf"), {
      firstName: "An",
      phone: "0471 00 00 00",
      company: { companyName: "Glans & Co BV", vatNumber: "0403.170.701" },
      billingAddress: { ...address, street: "Markt", houseNumber: "1", box: null },
      serviceAddress: { ...address, postcode: "9000", city: "Gent" },
      expectedVersion: view.version,
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.json));
    view = changed.json["data"];
    assert.equal(view.firstName, "An");
    assert.equal(view.phone, "0471 00 00 00");
    assert.equal(view.company.companyName, "Glans & Co BV");
    assert.equal(view.company.vatNumber, "BE0403170701");
    // A company update replaces the details: the billing e-mail was not given again.
    assert.equal(view.company.billingEmail, null);
    assert.equal(view.billingAddress.street, "Markt");
    assert.equal(view.billingAddress.box, null);
    assert.equal(view.serviceAddress.city, "Gent");
    // Audit: field names only, never values.
    const id = (await customerOf("bedrijf")).id;
    const audits = await api.t.db
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(sql`${auditLog.entityId} = ${id} AND ${auditLog.after}->>'change' = 'profile'`);
    assert.ok(audits.length >= 1);
    assert.ok(!JSON.stringify(audits).includes("Glans"));
    assert.ok(!JSON.stringify(audits).includes("Markt"));

    // Removing the service address; a stale version is refused.
    const removed = await call("PATCH", ME, as("bedrijf"), {
      serviceAddress: null,
      expectedVersion: view.version,
    });
    assert.equal(removed.json["data"].serviceAddress, null);
    expectError(
      await call("PATCH", ME, as("bedrijf"), { firstName: "Oud", expectedVersion: view.version }),
      409,
      "VERSION_CONFLICT",
    );
  });

  test("wrong data, unknown fields and someone else's customer id are refused", async () => {
    const version = (await call("GET", ME, as("lien"))).json["data"].version;
    for (const [payload, field] of [
      [{ phone: "bel me" }, "phone"],
      [{ firstName: "" }, "firstName"],
      [{ accountType: "admin" }, "accountType"],
      [{ billingAddress: { ...address, country: "US" } }, "billingAddress.country"],
      [{ billingAddress: { ...address, houseNumber: "" } }, "billingAddress.houseNumber"],
      [{ billingAddress: { street: "Markt" } }, "billingAddress.houseNumber"],
    ] as const) {
      const response = await call("PATCH", ME, as("lien"), {
        ...payload,
        expectedVersion: version,
      });
      expectError(response, 400, "VALIDATION_ERROR");
      assert.ok(response.json["error"].fields[field], `${JSON.stringify(payload)} → ${field}`);
    }
    const other = await customerOf("bedrijf");
    for (const extra of [
      { customerId: other.id },
      { email: "x@example.be" },
      { role: "owner" },
      { notes: "x" },
    ])
      expectError(
        await call("PATCH", ME, as("lien"), { firstName: "X", ...extra, expectedVersion: version }),
        400,
        "VALIDATION_ERROR",
      );
    // Company details for an individual are refused, the other customer is untouched.
    expectError(
      await call("PATCH", ME, as("lien"), { company, expectedVersion: version }),
      400,
      "VALIDATION_ERROR",
    );
    assert.equal((await customerOf("bedrijf")).firstName, "An");
  });

  test("switching type: business needs a company name; back to individual keeps it inactive", async () => {
    assert.equal((await onboard("wissel", { ...person, accountType: "individual" })).status, 200);
    let view = (await call("GET", ME, as("wissel"))).json["data"];
    const noCompany = await call("PATCH", ME, as("wissel"), {
      accountType: "business",
      expectedVersion: view.version,
    });
    expectError(noCompany, 400, "VALIDATION_ERROR");
    assert.ok(noCompany.json["error"].fields["company.companyName"]);

    const toBusiness = await call("PATCH", ME, as("wissel"), {
      accountType: "business",
      company: { companyName: "Wissel BV" },
      expectedVersion: view.version,
    });
    assert.equal(toBusiness.status, 200, JSON.stringify(toBusiness.json));
    view = toBusiness.json["data"];
    assert.equal(view.companyActive, true);
    assert.ok(view.missing.includes("vatNumber"));

    const toIndividual = await call("PATCH", ME, as("wissel"), {
      accountType: "individual",
      expectedVersion: view.version,
    });
    view = toIndividual.json["data"];
    assert.equal(view.accountType, "individual");
    assert.equal(view.companyActive, false);
    assert.equal(view.company.companyName, "Wissel BV");
    const id = (await customerOf("wissel")).id;
    const [kept] = await api.t.db
      .select()
      .from(customerCompanies)
      .where(eq(customerCompanies.customerId, id));
    assert.equal(kept!.companyName, "Wissel BV");

    // Switching back restores the stored company without asking again.
    const back = await call("PATCH", ME, as("wissel"), {
      accountType: "business",
      expectedVersion: view.version,
    });
    assert.equal(back.status, 200);
    assert.equal(back.json["data"].companyActive, true);
  });
});

describe("Clerk", () => {
  test("a changed, verified primary address in Clerk updates the copy; an unverified one does not", async () => {
    const id = userId("lien");
    const user = api.identity.users.get(id)!;
    api.identity.users.set(id, { ...user, primaryEmail: "lien.nieuw@example.be" });
    const synced = await call("GET", ME, as("lien"));
    assert.equal(synced.json["data"].email, "lien.nieuw@example.be");
    assert.equal(synced.json["data"].emailSync, "synced");
    api.identity.users.set(id, {
      ...user,
      primaryEmail: "nog.niet@example.be",
      primaryEmailVerified: false,
    });
    const unverified = await call("GET", ME, as("lien"));
    assert.equal(unverified.json["data"].email, "lien.nieuw@example.be");
    assert.equal(unverified.json["data"].emailSync, "unverified");
    api.identity.users.set(id, { ...user, primaryEmail: "lien.nieuw@example.be" });
  });

  test("expired, wrongly signed and foreign-issuer tokens are refused", async () => {
    const id = userId("lien");
    for (const bearer of [
      token(id, { claims: { exp: Math.floor(Date.now() / 1000) - 60 } }),
      "not-a-token",
      token(id, { claims: { iss: "https://evil.example" } }),
    ]) {
      expectError(await call("GET", ME, bearer), 401, "UNAUTHENTICATED");
      expectError(
        await call("PATCH", ME, bearer, { firstName: "X", expectedVersion: 1 }),
        401,
        "UNAUTHENTICATED",
      );
      expectError(
        await call("POST", `${ME}/onboarding`, bearer, { ...person, accountType: "individual" }),
        401,
        "UNAUTHENTICATED",
      );
    }
  });
});

describe("history: booking snapshots", () => {
  test("an individual's request stores the account type and billing address; later edits leave it", async () => {
    assert.equal(
      (await onboard("boeker", { ...person, accountType: "individual", billingAddress: address }))
        .status,
      200,
    );
    const before = await book("boeker");
    assert.equal(before.customerAccountType, "individual");
    assert.equal(before.companyName, null);
    assert.equal(before.billingStreet, "Kerkstraat");
    assert.equal(before.billingHouseNumber, "12A");
    assert.equal(before.billingCountry, "BE");

    const version = (await call("GET", ME, as("boeker"))).json["data"].version;
    const changed = await call("PATCH", ME, as("boeker"), {
      accountType: "business",
      company: { companyName: "Boeker NV", vatNumber: "BE0403170701" },
      billingAddress: { ...address, street: "Nieuwstraat" },
      expectedVersion: version,
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.json));
    const [old] = await api.t.db
      .select()
      .from(bookingRequests)
      .where(eq(bookingRequests.id, before.id));
    assert.equal(old!.customerAccountType, "individual");
    assert.equal(old!.companyName, null);
    assert.equal(old!.billingStreet, "Kerkstraat");

    const after = await book("boeker");
    assert.equal(after.customerAccountType, "business");
    assert.equal(after.companyName, "Boeker NV");
    assert.equal(after.vatNumber, "BE0403170701");
    assert.equal(after.billingStreet, "Nieuwstraat");
    // The customer sees the snapshot of each request.
    const own = await call("GET", `${ME}/booking-requests/${after.reference}`, as("boeker"));
    assert.equal(own.json["data"].companyName, "Boeker NV");
  });

  test("a business request keeps its company snapshot after the profile switches to individual", async () => {
    assert.equal(
      (await onboard("zaak", { ...person, accountType: "business", company })).status,
      200,
    );
    const request = await book("zaak");
    assert.equal(request.companyName, "Glans BV");
    assert.equal(request.billingEmail, "facturen@glans.be");
    const version = (await call("GET", ME, as("zaak"))).json["data"].version;
    await call("PATCH", ME, as("zaak"), { accountType: "individual", expectedVersion: version });
    const [stored] = await api.t.db
      .select()
      .from(bookingRequests)
      .where(eq(bookingRequests.id, request.id));
    assert.equal(stored!.customerAccountType, "business");
    assert.equal(stored!.companyName, "Glans BV");
    const next = await book("zaak");
    assert.equal(next.customerAccountType, "individual");
    assert.equal(next.companyName, null);
  });

  test("the snapshot columns cannot be changed afterwards, not even directly in the database", async () => {
    const request = await book("zaak");
    for (const set of [
      "company_name = 'Ander BV'",
      "vehicle_make_model = 'Ander model'",
      "billing_street = 'X'",
      "contact_email = 'ander@example.be'",
      "contact_phone = '0'",
      "customer_account_type = 'business'",
    ]) {
      await assert.rejects(
        api.t.pool.query(`UPDATE app.booking_requests SET ${set} WHERE id = $1`, [request.id]),
        /snapshot/,
        set,
      );
    }
  });

  test("a guest request has no profile snapshot", async () => {
    const guest = await book(null);
    assert.equal(guest.customerId, null);
    assert.equal(guest.customerAccountType, null);
    assert.equal(guest.companyName, null);
    assert.equal(guest.billingStreet, null);
  });
});

describe("roles", () => {
  test("owner and staff keep their rights; their own customer profile gives none", async () => {
    for (const who of ["eigenaar", "medewerker"]) {
      const session = await call("GET", "/api/v1/admin/session", as(who));
      assert.equal(session.status, 200);
      assert.equal((await onboard(who, { ...person, accountType: "individual" })).status, 200);
      const again = await call("GET", "/api/v1/admin/session", as(who));
      assert.equal(again.json["data"].role, session.json["data"].role);
    }
    const staff = await api.t.db.select({ role: staffMembers.role }).from(staffMembers);
    assert.deepEqual(staff.map((s) => s.role).sort(), ["owner", "staff"]);
  });

  test("F4.14: GET /me/access names the staff role without side effects and grants nothing", async () => {
    await api.t.db.insert(staffMembers).values({
      clerkUserId: userId("oudstaff"),
      displayName: "Oud",
      role: "owner",
      active: false,
    });
    // Guests and bad tokens: 401 as everywhere under /me.
    expectError(await call("GET", `${ME}/access`, null), 401, "UNAUTHENTICATED");
    // Active staff: their role; the admin session agrees.
    for (const [who, role] of [
      ["eigenaar", "owner"],
      ["medewerker", "staff"],
    ] as const) {
      const access = await call("GET", `${ME}/access`, as(who));
      assert.equal(access.status, 200);
      assert.deepEqual(access.json["data"], { staffRole: role });
      assert.equal((await call("GET", "/api/v1/admin/session", as(who))).json["data"].role, role);
    }
    // A customer, a deactivated owner and a brand-new user: 200 with null (not a 403)…
    for (const who of ["lien", "oudstaff", "toegang"]) {
      const access = await call("GET", `${ME}/access`, as(who));
      assert.equal(access.status, 200, who);
      assert.deepEqual(access.json["data"], { staffRole: null });
      assert.equal(access.headers["cache-control"], "no-store");
      // …while the admin session and every admin route still refuse with 403.
      expectError(await call("GET", "/api/v1/admin/session", as(who)), 403, "FORBIDDEN");
      expectError(await call("GET", "/api/v1/admin/booking-requests", as(who)), 403, "FORBIDDEN");
    }
    // No side effects: unlike GET /me, nothing is linked or created for the new user.
    const created = await api.t.db
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.clerkUserId, userId("toegang")));
    assert.equal(created.length, 0);
    // No input is read: a role in the query changes nothing.
    const forged = await call("GET", `${ME}/access?staffRole=owner&role=owner`, as("lien"));
    assert.deepEqual(forged.json["data"], { staffRole: null });
    await api.t.db.delete(staffMembers).where(eq(staffMembers.clerkUserId, userId("oudstaff")));
  });

  test("a customer cannot promote themselves through the profile", async () => {
    const version = (await call("GET", ME, as("lien"))).json["data"].version;
    for (const extra of [
      { role: "owner" },
      { staffRole: "owner" },
      { permissions: ["staff:manage"] },
    ])
      expectError(
        await call("PATCH", ME, as("lien"), {
          firstName: "Lien",
          ...extra,
          expectedVersion: version,
        }),
        400,
        "VALIDATION_ERROR",
      );
    expectError(await call("GET", "/api/v1/admin/session", as("lien")), 403, "FORBIDDEN");
    expectError(
      await call("POST", "/api/v1/admin/staff", as("lien"), {
        clerkUserId: userId("lien"),
        displayName: "Lien",
        role: "owner",
      }),
      403,
      "FORBIDDEN",
    );
  });
});
