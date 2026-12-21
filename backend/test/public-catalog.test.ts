/**
 * F4.7: the public website reads its catalogue, prices, zones, business details and opening hours
 * from the public API. These tests run the real app (least-privilege role, migrated and seeded
 * temporary database) and check that an admin change is visible on the public endpoints without
 * a redeploy, that the website's client-side model gives the same answers as the backend, and
 * that nothing internal leaks through the public business endpoint.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { quote, resolveZone } from "../../packages/domain/src/index.ts";
import { loadCatalog } from "../src/repositories/catalog.ts";
import { staffMembers } from "../src/db/schema/index.ts";
import { catalogResponseSchema, toDomainCatalog } from "../../src/lib/public-site.ts";
import { createAuthenticatedApi, token, type Json } from "./clerk-fixtures.ts";

let api: Awaited<ReturnType<typeof createAuthenticatedApi>>;
let owner: string;
const A = "/api/v1/admin";

before(async () => {
  api = await createAuthenticatedApi();
  const id = api.identity.add("eigenaarf47", "eigenaar-f47@example.be");
  await api.t.db
    .insert(staffMembers)
    .values({ clerkUserId: id, displayName: "Eigenaar", role: "owner" });
  owner = token(id);
});

after(async () => {
  await api?.close();
});

const publicCatalog = async () => {
  const response = await api.call("GET", "/api/v1/catalog");
  assert.equal(response.status, 200);
  // The website validates the answer with this schema: the backend must keep matching it.
  return catalogResponseSchema.parse(response.json["data"]);
};

describe("public catalogue for the website", () => {
  test("carries zone rules without internal notes, and a content revision", async () => {
    const data = await publicCatalog();
    assert.equal(data.zoneRules.length, 18);
    for (const rule of data.zoneRules)
      assert.deepEqual(Object.keys(rule).sort(), [
        "postcodeFrom",
        "postcodeTo",
        "priority",
        "zone",
      ]);
    assert.match(data.revision, /^[A-Za-z0-9_-]{8,64}$/);
    assert.equal((await publicCatalog()).revision, data.revision, "stable while nothing changes");
    const response = await api.call("GET", "/api/v1/catalog");
    assert.equal(response.headers["cache-control"], "public, max-age=30");
  });

  test("the website model resolves every postcode exactly like the backend", async () => {
    const website = toDomainCatalog(await publicCatalog());
    const backend = await loadCatalog(api.appDb.db);
    for (let postcode = 1000; postcode <= 9999; postcode++) {
      const code = String(postcode);
      assert.equal(
        resolveZone(website, code)?.slug ?? null,
        resolveZone(backend, code)?.slug ?? null,
        `postcode ${code}`,
      );
    }
  });

  test("the website model quotes every service, vehicle and location like the backend", async () => {
    const website = toDomainCatalog(await publicCatalog());
    const backend = await loadCatalog(api.appDb.db);
    assert.equal(website.onSiteMinimumCents, 15000);
    assert.deepEqual(
      website.zones.map((z) => z.feeCents),
      [0, 1500, 3000, 4500, 6000],
    );
    for (const service of backend.services)
      for (const vehicle of backend.vehicles)
        for (const location of ["detailcenter", "on_site"] as const)
          for (const zone of location === "on_site" ? ["local", "coast"] : [null]) {
            const input = { services: [service.slug], vehicle: vehicle.slug, location, zone };
            assert.deepEqual(
              quote(website, input),
              quote(backend, input),
              `${service.slug}/${vehicle.slug}/${location}`,
            );
          }
  });
});

describe("admin changes reach the public website without a redeploy", () => {
  test("a new price changes the catalogue and its revision", async () => {
    const before = await publicCatalog();
    const listed = await api.call(
      "GET",
      `${A}/prices?service=exterior&vehicle=compact&location=detailcenter`,
      owner,
    );
    assert.equal(listed.status, 200, JSON.stringify(listed.json));
    const row = listed.json["data"].prices[0] as Json;
    const changed = await api.call("PATCH", `${A}/prices/${row["id"]}`, owner, {
      expectedVersion: row["version"],
      amountCents: 8400,
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.json));
    const after = await publicCatalog();
    assert.notEqual(after.revision, before.revision);
    const price = after.prices.find(
      (p) => p.service === "exterior" && p.vehicle === "compact" && p.location === "detailcenter",
    );
    assert.equal(price?.amountCents, 8400);
  });

  test("a service appears when activated and disappears when deactivated", async () => {
    const categories = (await api.call("GET", `${A}/service-categories`, owner)).json[
      "data"
    ] as Json[];
    const extra = categories.find((c) => c["slug"] === "extra")!;
    const created = await api.call("POST", `${A}/services`, owner, {
      slug: "koplampen",
      categoryId: extra["id"],
      name: "Koplampen herstellen",
      role: "extra",
      active: true,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    let data = await publicCatalog();
    assert.ok(data.services.some((s) => s.slug === "koplampen"));
    const service = created.json["data"] as Json;
    const off = await api.call("PATCH", `${A}/services/${service["id"]}`, owner, {
      expectedVersion: service["version"],
      active: false,
    });
    assert.equal(off.status, 200, JSON.stringify(off.json));
    data = await publicCatalog();
    assert.equal(
      data.services.some((s) => s.slug === "koplampen"),
      false,
    );
    assert.equal(
      data.prices.some((p) => p.service === "koplampen"),
      false,
    );
  });

  test("a new zone and postcode rule are used for the postcode check", async () => {
    const zone = await api.call("POST", `${A}/travel-zones`, owner, {
      slug: "limburg",
      name: "Limburg",
      feeCents: 7500,
    });
    assert.equal(zone.status, 201, JSON.stringify(zone.json));
    const rule = await api.call("POST", `${A}/postcode-rules`, owner, {
      zoneId: zone.json["data"].id,
      postcodeFrom: 3500,
      postcodeTo: 3999,
      priority: 1,
      note: "Interne notitie",
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.json));
    const data = await publicCatalog();
    assert.ok(data.travelZones.some((z) => z.slug === "limburg" && z.feeCents === 7500));
    assert.equal(resolveZone(toDomainCatalog(data), "3500")?.slug, "limburg");
    assert.equal(JSON.stringify(data).includes("Interne notitie"), false);
  });

  test("changed business details appear on the public business endpoint", async () => {
    const current = (await api.call("GET", `${A}/settings`, owner)).json["data"] as Json;
    const updated = await api.call("PATCH", `${A}/settings`, owner, {
      expectedVersion: current["version"],
      phone: "+32470000000",
      street: "Nieuwe Straat 1",
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.json));
    const response = await api.call("GET", "/api/v1/business");
    assert.equal(response.status, 200);
    assert.equal(response.headers["cache-control"], "public, max-age=120");
    const data = response.json["data"] as Json;
    assert.equal(data["phone"], "+32470000000");
    assert.equal(data["address"].street, "Nieuwe Straat 1");
  });
});

describe("public business endpoint", () => {
  test("returns exactly the allowlisted fields, without login", async () => {
    const response = await api.call("GET", "/api/v1/business");
    assert.equal(response.status, 200);
    const data = response.json["data"] as Json;
    assert.deepEqual(Object.keys(data).sort(), [
      "address",
      "email",
      "phone",
      "timezone",
      "vatNumber",
      "whatsapp",
    ]);
    assert.deepEqual(Object.keys(data["address"]).sort(), ["city", "postcode", "street"]);
    const text = JSON.stringify(response.json);
    for (const internal of ["onSiteMinimum", "version", "smtp", "password", "updatedBy", "id"])
      assert.equal(text.toLowerCase().includes(internal.toLowerCase()), false, internal);
  });

  test("opening hours stay public with a limited cache", async () => {
    const response = await api.call("GET", "/api/v1/opening-hours");
    assert.equal(response.status, 200);
    assert.equal(response.headers["cache-control"], "public, max-age=120");
    assert.equal((response.json["data"].weekly as Json[]).length, 7);
  });
});
