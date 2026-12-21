/**
 * F4.8: what the admin dashboard relies on, over HTTP with real Clerk-format tokens on a temporary,
 * migrated and seeded PostgreSQL database. Each screen's request is tried for owner, staff,
 * customer and guest; every change is read back with a new request (as after a page refresh) and,
 * for prices, through the public catalogue the website uses.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import {
  auditLog,
  customers,
  enquiries,
  serviceOffers,
  services,
  staffMembers,
  vehicleCategories,
} from "../src/db/schema/index.ts";
import { createAuthenticatedApi, token, type Json } from "./clerk-fixtures.ts";

let api: Awaited<ReturnType<typeof createAuthenticatedApi>>;
const people = {} as Record<"owner" | "staff" | "customer", { id: string; token: string; staffId?: string }>;
const A = "/api/v1/admin";
const call = (...args: Parameters<typeof api.call>) => api.call(...args);
const as = (who: keyof typeof people) => people[who].token;

function expectError(response: { status: number; json: Json }, status: number, code: string) {
  assert.equal(response.status, status, JSON.stringify(response.json));
  assert.equal(response.json["error"]["code"], code);
}

before(async () => {
  api = await createAuthenticatedApi();
  for (const [key, name] of [
    ["owner", "eigenaar"],
    ["staff", "medewerker"],
    ["customer", "klant"],
  ] as const) {
    const id = api.identity.add(name, `${name}@example.be`);
    people[key] = { id, token: token(id) };
  }
  const rows = await api.t.db
    .insert(staffMembers)
    .values([
      { clerkUserId: people.owner.id, displayName: "Eigenaar Een", role: "owner" },
      { clerkUserId: people.staff.id, displayName: "Medewerker Twee", role: "staff" },
    ])
    .returning();
  people.owner.staffId = rows[0]!.id;
  people.staff.staffId = rows[1]!.id;
  await api.t.db.insert(customers).values({
    clerkUserId: people.customer.id,
    firstName: "Klant",
    lastName: "Voorbeeld",
    email: "klant@example.be",
  });
});

after(async () => {
  await api?.close();
});

/** The first request of every dashboard section (src/lib/admin-access.ts adminTabPermissions). */
const sections: Record<string, { paths: string[]; staff: boolean }> = {
  dashboard: { paths: ["/booking-requests?status=requested,under_review,accepted"], staff: true },
  reservaties: { paths: ["/booking-requests?page=1&pageSize=25&sort=created&order=desc"], staff: true },
  agenda: { paths: ["/schedule?from=2027-03-15&to=2027-03-21"], staff: true },
  blokkades: { paths: ["/blocked-periods?from=2027-01-01"], staff: true },
  aanvragen: { paths: ["/enquiries?status=new,in_progress"], staff: true },
  klanten: { paths: ["/customers?q=Kl"], staff: true },
  diensten: { paths: ["/services", "/service-categories", "/vehicle-categories"], staff: false },
  prijzen: { paths: ["/prices?service=interior"], staff: false },
  duur: { paths: ["/service-durations", "/service-durations?service=interior"], staff: false },
  uren: { paths: ["/opening-hours", "/detailing-work-hours"], staff: false },
  zones: { paths: ["/travel-zones", "/travel-zones/lookup?postcode=9000"], staff: false },
  promoties: { paths: ["/promotions"], staff: false },
  galerij: { paths: ["/gallery"], staff: false },
  instellingen: { paths: ["/settings"], staff: false },
  medewerkers: { paths: ["/staff"], staff: false },
  audit: { paths: ["/audit-log"], staff: false },
};

describe("admin dashboard access (F4.8)", () => {
  test("the session names the staff member, so the panel can show the name and assign work", async () => {
    for (const who of ["owner", "staff"] as const) {
      const session = await call("GET", `${A}/session`, as(who));
      assert.equal(session.status, 200);
      assert.equal(session.json["data"].role, who);
      assert.equal(session.json["data"].staffMemberId, people[who].staffId);
      assert.equal(session.json["data"].displayName, who === "owner" ? "Eigenaar Een" : "Medewerker Twee");
      assert.equal(session.json["data"].clerkUserId, undefined, "no Clerk ID in the session answer");
    }
    expectError(await call("GET", `${A}/session`, as("customer")), 403, "FORBIDDEN");
    expectError(await call("GET", `${A}/session`), 401, "UNAUTHENTICATED");
  });

  test("every section loads for the owner; staff only gets its own sections; others nothing", async () => {
    for (const [section, { paths, staff }] of Object.entries(sections)) {
      for (const path of paths) {
        assert.equal((await call("GET", `${A}${path}`, as("owner"))).status, 200, `owner ${section} ${path}`);
        const asStaff = await call("GET", `${A}${path}`, as("staff"));
        assert.equal(asStaff.status, staff ? 200 : 403, `staff ${section} ${path}`);
        expectError(await call("GET", `${A}${path}`, as("customer")), 403, "FORBIDDEN");
        expectError(await call("GET", `${A}${path}`), 401, "UNAUTHENTICATED");
      }
    }
  });
});

describe("changes persist and reach the website (F4.8)", () => {
  const priceRow = async () => {
    const response = await call("GET", `${A}/prices?service=interior&vehicle=compact&location=detailcenter`, as("owner"));
    assert.equal(response.status, 200);
    return response.json["data"].prices[0] as Json;
  };

  test("a price saved in euros as cents is stored, read back after a refresh and public", async () => {
    const before = await priceRow();
    const change = {
      service: "interior",
      vehicle: "compact",
      location: "detailcenter",
      available: true,
      priceKind: "exact",
      amountCents: 15_450, // "154,50" in the form
      expectedVersion: before["version"],
    };
    expectError(await call("PUT", `${A}/prices`, as("staff"), { changes: [change] }), 403, "FORBIDDEN");
    const saved = await call("PUT", `${A}/prices`, as("owner"), { changes: [change] });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));

    const after = await priceRow();
    assert.equal(after["amountCents"], 15_450);
    assert.equal(after["version"], before["version"] + 1);
    const [service] = await api.t.db.select().from(services).where(eq(services.slug, "interior"));
    const [vehicle] = await api.t.db.select().from(vehicleCategories).where(eq(vehicleCategories.slug, "compact"));
    const [stored] = await api.t.db
      .select()
      .from(serviceOffers)
      .where(
        and(
          eq(serviceOffers.serviceId, service!.id),
          eq(serviceOffers.vehicleCategoryId, vehicle!.id),
          eq(serviceOffers.location, "detailcenter"),
        ),
      );
    assert.equal(stored!.amountCents, 15_450);

    const catalog = await call("GET", "/api/v1/catalog");
    const live = catalog.json["data"].prices.find(
      (p: Json) => p.service === "interior" && p.vehicle === "compact" && p.location === "detailcenter",
    );
    assert.equal(live.amountCents, 15_450);

    // The same form sent again with the old version: refused, nothing overwritten.
    expectError(await call("PUT", `${A}/prices`, as("owner"), { changes: [{ ...change, amountCents: 1 }] }), 409, "VERSION_CONFLICT");
    assert.equal((await priceRow())["amountCents"], 15_450);

    const audit = await call("GET", `${A}/audit-log?entity=service_offer`, as("owner"));
    assert.ok(audit.json["data"].some((row: Json) => row.after?.amountCents === 15_450 && row.requestId));
    expectError(await call("GET", `${A}/audit-log`, as("staff")), 403, "FORBIDDEN");
    const rows = await api.t.db.select().from(auditLog).where(eq(auditLog.entity, "service_offer"));
    assert.ok(rows.length >= 1);
  });

  test("a new service starts inactive and stays off the website", async () => {
    const categories = (await call("GET", `${A}/service-categories`, as("owner"))).json["data"] as Json[];
    const created = await call("POST", `${A}/services`, as("owner"), {
      slug: "f48-testdienst",
      categoryId: categories[0]!.id,
      name: "Testdienst",
      role: "extra",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json["data"].active, false);
    const listed = (await call("GET", `${A}/services`, as("owner"))).json["data"] as Json[];
    assert.equal(listed.find((s) => s.slug === "f48-testdienst")?.active, false);
    const catalog = await call("GET", "/api/v1/catalog");
    assert.equal(catalog.json["data"].services.some((s: Json) => s.slug === "f48-testdienst"), false);
  });

  test("a duration is a setting or nothing: empty removes it, no default appears", async () => {
    const put = (durationMinutes: number | null, expectedVersion: number | null) =>
      call("PUT", `${A}/service-durations`, as("owner"), {
        changes: [{ service: "exterior", vehicle: "suv", location: "on_site", durationMinutes, expectedVersion }],
      });
    const effective = async () =>
      ((await call("GET", `${A}/service-durations?service=exterior`, as("owner"))).json["data"] as Json);
    assert.equal((await put(95, null)).status, 200);
    let data = await effective();
    const setting = data["settings"].find((s: Json) => s.vehicle === "suv" && s.location === "on_site");
    assert.equal(setting.durationMinutes, 95);
    const cell = data["effective"].find((e: Json) => e.vehicle === "suv" && e.location === "on_site");
    assert.deepEqual([cell.minutes, cell.source], [95, "vehicle_location"]);
    assert.equal((await put(null, setting.version)).status, 200);
    data = await effective();
    assert.equal(data["settings"].some((s: Json) => s.vehicle === "suv" && s.location === "on_site"), false);
    expectError(
      await call("PUT", `${A}/service-durations`, as("owner"), {
        changes: [{ service: "exterior", vehicle: null, location: null, durationMinutes: 12.5, expectedVersion: null }],
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  test("staff blocks a period, sees it again after a refresh, and deletes it with its version", async () => {
    const created = await call("POST", `${A}/blocked-periods`, as("staff"), {
      startsOn: "2027-08-02",
      endsOn: "2027-08-06",
      reason: "Jaarlijks verlof",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const id = created.json["data"].id as string;
    const list = await call("GET", `${A}/blocked-periods?from=2027-08-01`, as("staff"));
    assert.ok(list.json["data"].some((b: Json) => b.id === id && b.wholeDays === true));
    expectError(await call("DELETE", `${A}/blocked-periods/${id}?expectedVersion=99`, as("staff")), 409, "VERSION_CONFLICT");
    assert.equal((await call("DELETE", `${A}/blocked-periods/${id}?expectedVersion=${created.json["data"].version}`, as("staff"))).status, 204);
    const again = await call("GET", `${A}/blocked-periods?from=2027-08-01`, as("staff"));
    assert.equal(again.json["data"].some((b: Json) => b.id === id), false);
  });

  test("staff assigns an enquiry to themselves with the ID from the session", async () => {
    const [enquiry] = await api.t.db
      .insert(enquiries)
      .values({
        reference: "AV-2027-00048",
        type: "contact",
        name: "An Voorbeeld",
        email: "an@example.be",
        subject: "Vraag",
        message: "Hallo",
      })
      .returning();
    const session = (await call("GET", `${A}/session`, as("staff"))).json["data"];
    const patched = await call("PATCH", `${A}/enquiries/${enquiry!.id}`, as("staff"), {
      handledBy: session.staffMemberId,
      status: "in_progress",
      expectedVersion: enquiry!.version,
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.json));
    const detail = (await call("GET", `${A}/enquiries/${enquiry!.id}`, as("staff"))).json["data"];
    assert.deepEqual(detail.handledBy, { id: people.staff.staffId, displayName: "Medewerker Twee" });
    assert.equal(detail.status, "in_progress");
  });

  test("an owner cannot change their own role or access; promotions never change prices", async () => {
    const own = ((await call("GET", `${A}/staff`, as("owner"))).json["data"] as Json[]).find(
      (s) => s.id === people.owner.staffId,
    )!;
    expectError(
      await call("PATCH", `${A}/staff/${own.id}`, as("owner"), { active: false, expectedVersion: own.version }),
      403,
      "FORBIDDEN",
    );
    const priceBefore = (await call("GET", "/api/v1/catalog")).json["data"].prices;
    const promotion = await call("POST", `${A}/promotions`, as("owner"), {
      name: "Lente",
      discountPercent: 20,
      startsOn: "2027-04-01",
      endsOn: "2027-04-30",
      active: true,
      referencePriceCents: 15_450,
      services: ["interior"],
    });
    assert.equal(promotion.status, 201, JSON.stringify(promotion.json));
    assert.equal(promotion.json["data"].appliedToPrices, false);
    assert.deepEqual((await call("GET", "/api/v1/catalog")).json["data"].prices, priceBefore);
  });
});
