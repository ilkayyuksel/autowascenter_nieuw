/**
 * Integration tests against a real PostgreSQL 18 (the local container from deploy/compose.local.yaml).
 * Each run creates an empty temporary database, applies all migrations, seeds and drops it again.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { and, eq, sql } from "drizzle-orm";
import { initialCatalog, quote, resolveDuration } from "../../packages/domain/src/index.ts";
import { grantApplicationRole } from "../src/db/migrate.ts";
import { seedCatalog } from "../src/db/seed-catalog.ts";
import {
  auditLog,
  blockedPeriods,
  bookingRequestItems,
  bookingRequests,
  bookingStatusEvents,
  businessSettings,
  customers,
  detailingWorkHours,
  openingHours,
  postcodeZoneRules,
  serviceDurations,
  serviceOffers,
  services,
  staffMembers,
  travelZones,
  vehicleCategories,
} from "../src/db/schema/index.ts";
import { loadCatalog, loadDurationEntries } from "../src/repositories/catalog.ts";
import {
  createBookingRequest,
  getBookingRequest,
  recordFinalPrice,
  scheduleAndConfirm,
  transitionBookingRequest,
  type CreateBookingRequestInput,
} from "../src/repositories/booking-requests.ts";
import { DomainError } from "../src/repositories/errors.ts";
import { adminUrl, createTestDatabase, rejectsWith, tomorrow, withDatabase } from "./helpers.ts";

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let staffId: string;

before(async () => {
  t = await createTestDatabase();
  const [staff] = await t.db
    .insert(staffMembers)
    .values({ clerkUserId: "user_test_owner", displayName: "Test eigenaar", role: "owner" })
    .returning();
  staffId = staff!.id;
});
after(async () => {
  await t?.drop();
});

const ids = async (table: "services" | "vehicle_categories" | "travel_zones", slug: string) => {
  const result = await t.pool.query(`SELECT id FROM app.${table} WHERE slug = $1`, [slug]);
  return result.rows[0].id as string;
};

const guestRequest = (
  overrides: Partial<CreateBookingRequestInput> = {},
): CreateBookingRequestInput => ({
  contact: {
    firstName: "Alex",
    lastName: "Peeters",
    email: "Alex@Example.be ",
    phone: "+32 470 00 00 00",
    notes: "",
  },
  location: "on_site",
  postcode: "9000",
  street: "Teststraat 1",
  city: "Gent",
  coveredGarage: null,
  vehicle: "suv",
  preferredDate: tomorrow(),
  preferredPeriod: "morning",
  services: ["interior", "exterior", "seats"],
  ...overrides,
});

async function expectDomainError(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof DomainError, `expected DomainError ${code}, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

describe("migrations", () => {
  test("create every table of the design in schema app, nothing in public", async () => {
    const { rows } = await t.pool.query<{ table_schema: string; table_name: string }>(
      `SELECT table_schema, table_name FROM information_schema.tables
       WHERE table_schema IN ('app', 'public') AND table_type = 'BASE TABLE' ORDER BY table_name`,
    );
    assert.deepEqual(
      rows.map((r) => `${r.table_schema}.${r.table_name}`),
      [
        "audit_log",
        "blocked_periods",
        "booking_request_items",
        "booking_requests",
        "booking_status_events",
        "business_settings",
        "customer_addresses",
        "customer_companies",
        "customer_vehicles",
        "customers",
        "detailing_work_hours",
        "email_outbox",
        "enquiries",
        "gallery_items",
        "idempotency_keys",
        "media_asset_variants",
        "media_assets",
        "opening_hours",
        "postcode_zone_rules",
        "promotion_services",
        "promotions",
        "request_quotas",
        "service_categories",
        "service_durations",
        "service_offers",
        "services",
        "staff_members",
        "travel_zones",
        "vehicle_categories",
      ].map((name) => `app.${name}`),
    );
  });

  test("no money column uses a floating point or numeric type", async () => {
    const { rows } = await t.pool.query<{ column_name: string; data_type: string }>(
      `SELECT column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'app' AND (column_name LIKE '%cents' OR data_type IN ('real', 'double precision', 'numeric', 'money'))`,
    );
    assert.ok(rows.length >= 10);
    for (const row of rows) assert.equal(row.data_type, "integer", row.column_name);
  });

  test("running the migrations again is harmless", async () => {
    const { runMigrations } = await import("../src/db/migrate.ts");
    await runMigrations(t.pool);
    const { rows } = await t.pool.query(
      `SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`,
    );
    assert.equal(rows[0].n, 11);
  });
});

describe("catalogue seed", () => {
  test("seeds 112 offers that match the shared catalogue exactly", async () => {
    const counts = await t.pool.query(`SELECT
      (SELECT count(*) FROM app.vehicle_categories)::int AS vehicles,
      (SELECT count(*) FROM app.service_categories)::int AS categories,
      (SELECT count(*) FROM app.services)::int AS services,
      (SELECT count(*) FROM app.service_offers)::int AS offers,
      (SELECT count(*) FROM app.travel_zones)::int AS zones,
      (SELECT count(*) FROM app.postcode_zone_rules)::int AS rules,
      (SELECT count(*) FROM app.service_durations)::int AS durations,
      (SELECT count(*) FROM app.detailing_work_hours)::int AS work_hours,
      (SELECT count(*) FROM app.opening_hours)::int AS opening_hours`);
    assert.deepEqual(counts.rows[0], {
      vehicles: 4,
      categories: 5,
      services: 14,
      offers: 112,
      zones: 5,
      rules: 18,
      durations: 0,
      work_hours: 0,
      opening_hours: 7,
    });
    const fromDb = await loadCatalog(t.db);
    const key = (o: { service: string; vehicle: string; location: string }) =>
      `${o.service}/${o.vehicle}/${o.location}`;
    const sortOffers = <T extends { service: string; vehicle: string; location: string }>(
      list: readonly T[],
    ) => [...list].sort((a, b) => key(a).localeCompare(key(b)));
    assert.deepEqual(sortOffers(fromDb.offers), sortOffers(initialCatalog.offers));
    assert.deepEqual(fromDb.services, initialCatalog.services);
    assert.deepEqual(fromDb.zones, initialCatalog.zones);
    assert.equal(fromDb.onSiteMinimumCents, 15000);
    const sortRules = (list: readonly { postcodeFrom: number; priority: number; zone: string }[]) =>
      [...list].map((r) => `${r.priority}:${r.postcodeFrom}:${r.zone}`).sort();
    assert.deepEqual(sortRules(fromDb.zoneRules), sortRules(initialCatalog.zoneRules));
  });

  test("a second run creates no duplicates and keeps admin changes", async () => {
    const interior = await ids("services", "interior");
    const suv = await ids("vehicle_categories", "suv");
    await t.db
      .update(serviceOffers)
      .set({ amountCents: 18900, version: sql`${serviceOffers.version} + 1` })
      .where(
        and(
          eq(serviceOffers.serviceId, interior),
          eq(serviceOffers.vehicleCategoryId, suv),
          eq(serviceOffers.location, "detailcenter"),
        ),
      );
    await t.db
      .update(travelZones)
      .set({ feeCents: 2000, name: "Waasland (aangepast)" })
      .where(eq(travelZones.slug, "waasland"));
    await t.db
      .update(services)
      .set({ name: "Interieur deluxe", bookable: false })
      .where(eq(services.slug, "interior"));
    await t.db
      .update(businessSettings)
      .set({ onSiteMinimumCents: 17500 })
      .where(eq(businessSettings.id, 1));
    await t.db
      .update(openingHours)
      .set({ closed: true, opensAt: null, closesAt: null })
      .where(eq(openingHours.weekday, 7));
    const local = await ids("travel_zones", "local");
    await t.db
      .update(postcodeZoneRules)
      .set({ zoneId: await ids("travel_zones", "waasland") })
      .where(eq(postcodeZoneRules.zoneId, local));

    const report = await seedCatalog(t.db);
    assert.deepEqual(Object.values(report.inserted), [0, 0, 0, 0, 0, 0, 0, 0]);
    assert.equal(report.totalOffers, 112);

    const [offer] = await t.db
      .select()
      .from(serviceOffers)
      .where(
        and(
          eq(serviceOffers.serviceId, interior),
          eq(serviceOffers.vehicleCategoryId, suv),
          eq(serviceOffers.location, "detailcenter"),
        ),
      );
    assert.equal(offer?.amountCents, 18900);
    assert.equal(offer?.version, 2);
    const [zone] = await t.db.select().from(travelZones).where(eq(travelZones.slug, "waasland"));
    assert.deepEqual([zone?.feeCents, zone?.name], [2000, "Waasland (aangepast)"]);
    const [service] = await t.db.select().from(services).where(eq(services.slug, "interior"));
    assert.deepEqual([service?.name, service?.bookable], ["Interieur deluxe", false]);
    const [settings] = await t.db.select().from(businessSettings);
    assert.equal(settings?.onSiteMinimumCents, 17500);
    const [sunday] = await t.db.select().from(openingHours).where(eq(openingHours.weekday, 7));
    assert.equal(sunday?.closed, true);
    const rule9100 = await t.pool.query(
      `SELECT count(*)::int AS n FROM app.postcode_zone_rules WHERE postcode_from = 9100 AND postcode_to = 9100`,
    );
    assert.equal(rule9100.rows[0].n, 1, "the edited rule is not inserted a second time");

    // Restore the catalogue for the remaining tests.
    await t.db
      .update(serviceOffers)
      .set({ amountCents: 17900 })
      .where(eq(serviceOffers.id, offer!.id));
    await t.db
      .update(travelZones)
      .set({ feeCents: 1500, name: "Waasland" })
      .where(eq(travelZones.slug, "waasland"));
    await t.db
      .update(services)
      .set({ name: "Diep clean interieur", bookable: true })
      .where(eq(services.slug, "interior"));
    await t.db
      .update(businessSettings)
      .set({ onSiteMinimumCents: 15000 })
      .where(eq(businessSettings.id, 1));
    await t.db
      .update(postcodeZoneRules)
      .set({ zoneId: local })
      .where(and(eq(postcodeZoneRules.postcodeFrom, 9100), eq(postcodeZoneRules.priority, 20)));
  });

  test("the seed refuses an inconsistent catalogue and writes nothing", async () => {
    const broken = {
      ...initialCatalog,
      offers: [...initialCatalog.offers, { ...initialCatalog.offers[0]!, amountCents: 10.5 }],
    };
    await assert.rejects(seedCatalog(t.db, broken), /inconsistent/);
  });

  test("updated_at is maintained by the database", async () => {
    // Even an explicit old value is replaced by now().
    await t.pool.query(
      `UPDATE app.travel_zones SET updated_at = '2000-01-01', sort_order = 5 WHERE slug = 'coast'`,
    );
    const [zone] = await t.db.select().from(travelZones).where(eq(travelZones.slug, "coast"));
    assert.ok(zone!.updatedAt.getTime() > Date.parse("2020-01-01"));
  });
});

describe("constraints", () => {
  test("unique keys: slugs, offer matrix, duration scope (NULLS NOT DISTINCT), clerk ids", async () => {
    const interior = await ids("services", "interior");
    const compact = await ids("vehicle_categories", "compact");
    await rejectsWith(
      t.pool.query(`INSERT INTO app.travel_zones (slug, name, fee_cents) VALUES ('local', 'x', 0)`),
      "23505",
    );
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.service_offers (service_id, vehicle_category_id, location, price_kind, amount_cents) VALUES ($1, $2, 'on_site', 'exact', 100)`,
        [interior, compact],
      ),
      "23505",
      "service_offers_service_vehicle_location_unique",
    );
    await t.db.insert(serviceDurations).values({ serviceId: interior, durationMinutes: 90 });
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.service_durations (service_id, duration_minutes) VALUES ($1, 100)`,
        [interior],
      ),
      "23505",
      "service_durations_scope_unique",
    );
    await t.db.delete(serviceDurations);
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.staff_members (clerk_user_id, display_name, role) VALUES ('user_test_owner', 'x', 'staff')`,
      ),
      "23505",
    );
  });

  test("foreign keys: no dangling references, catalogue rows in use cannot be deleted", async () => {
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.service_offers (service_id, vehicle_category_id, location, price_kind, amount_cents) VALUES ($1, $2, 'on_site', 'exact', 100)`,
        [randomUUID(), await ids("vehicle_categories", "compact")],
      ),
      "23503",
    );
    // ON DELETE RESTRICT reports restrict_violation (23001).
    await rejectsWith(t.pool.query(`DELETE FROM app.travel_zones WHERE slug = 'cities'`), "23001");
    await rejectsWith(
      t.pool.query(`DELETE FROM app.service_categories WHERE slug = 'interieur'`),
      "23001",
    );
  });

  test("prices: integer cents only, price kind and amount must agree, never negative", async () => {
    const offerId = (
      await t.pool.query(`SELECT id FROM app.service_offers WHERE amount_cents IS NOT NULL LIMIT 1`)
    ).rows[0].id;
    await rejectsWith(
      t.pool.query(`UPDATE app.service_offers SET amount_cents = $2 WHERE id = $1`, [
        offerId,
        "149.5",
      ]),
      "22P02",
    );
    await rejectsWith(
      t.pool.query(
        `UPDATE app.service_offers SET price_kind = 'on_request' WHERE id = $1 AND amount_cents IS NOT NULL`,
        [offerId],
      ),
      "23514",
      "service_offers_amount_matches_kind",
    );
    await rejectsWith(
      t.pool.query(
        `UPDATE app.service_offers SET price_kind = 'exact', amount_cents = NULL WHERE id = $1`,
        [offerId],
      ),
      "23514",
      "service_offers_amount_matches_kind",
    );
    await rejectsWith(
      t.pool.query(`UPDATE app.service_offers SET amount_cents = -1 WHERE id = $1`, [offerId]),
      "23514",
    );
    await rejectsWith(
      t.pool.query(`UPDATE app.travel_zones SET fee_cents = -100 WHERE slug = 'local'`),
      "23514",
    );
  });

  test("durations: 1..1440 minutes, never zero", async () => {
    const interior = await ids("services", "interior");
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.service_durations (service_id, duration_minutes) VALUES ($1, 0)`,
        [interior],
      ),
      "23514",
    );
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.service_durations (service_id, duration_minutes) VALUES ($1, 1441)`,
        [interior],
      ),
      "23514",
    );
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.service_durations (service_id, duration_minutes) VALUES ($1, NULL)`,
        [interior],
      ),
      "23502",
    );
  });

  test("postcode rules and settings stay valid", async () => {
    const zone = await ids("travel_zones", "local");
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.postcode_zone_rules (zone_id, postcode_from, postcode_to, priority) VALUES ($1, 9200, 9100, 5)`,
        [zone],
      ),
      "23514",
    );
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.postcode_zone_rules (zone_id, postcode_from, postcode_to, priority) VALUES ($1, 999, 999, 5)`,
        [zone],
      ),
      "23514",
    );
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.business_settings (id, on_site_minimum_cents, max_preference_days_ahead, phone, whatsapp, email, street, postcode, city, vat_number) VALUES (2, 0, 10, '', '', '', '', '', '', '')`,
      ),
      "23514",
    );
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.detailing_work_hours (weekday, opens_at, closes_at) VALUES (1, '17:00', '09:00')`,
      ),
      "23514",
    );
    await rejectsWith(
      t.pool.query(`INSERT INTO app.detailing_work_hours (weekday, closed) VALUES (8, true)`),
      "23514",
    );
  });

  test("gallery results need customer consent; customers have a normalised e-mail", async () => {
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.gallery_items (title, category, kind, image_path, alt) VALUES ('x', 'detailing', 'result', 'a.webp', 'x')`,
      ),
      "23514",
      "gallery_items_result_consent",
    );
    await rejectsWith(
      t.pool.query(
        `INSERT INTO app.customers (first_name, last_name, email, phone) VALUES ('A', 'B', ' Alex@Example.be', '0470')`,
      ),
      "23514",
      "customers_email_normalized",
    );
  });
});

describe("booking requests", () => {
  test("a guest request stores a snapshot of services, prices, zone and NULL durations", async () => {
    const created = await createBookingRequest(t.db, guestRequest());
    assert.match(created.reference, /^AW-\d{4}-\d{5}$/);
    assert.equal(created.status, "requested");
    const stored = await getBookingRequest(t.db, created.id);
    assert.ok(stored);
    const { request, items, events } = stored;
    assert.equal(request.customerId, null);
    assert.equal(request.contactEmail, "alex@example.be");
    assert.equal(request.travelZoneName, "Antwerpen, Gent, Aalst en Mechelen");
    assert.equal(request.servicesSubtotalCents, 36700);
    assert.equal(request.travelFeeCents, 3000);
    assert.equal(request.totalCents, 39700);
    assert.equal(request.priceKind, "exact");
    assert.equal(request.onSiteMinimumCents, 15000);
    assert.equal(request.totalDurationMinutes, null, "no duration is invented");
    assert.equal(request.scheduledStartAt, null, "a request is not an appointment");
    assert.deepEqual(
      items.map((i) => [i.serviceSlug, i.priceKind, i.amountCents, i.durationMinutes]),
      [
        ["interior", "exact", 19900, null],
        ["exterior", "exact", 8900, null],
        ["seats", "exact", 7900, null],
      ],
    );
    assert.deepEqual(
      events.map((e) => [e.fromStatus, e.toStatus, e.actor]),
      [[null, "requested", "guest"]],
    );

    // A later price change does not touch the snapshot.
    const interior = await ids("services", "interior");
    const suv = await ids("vehicle_categories", "suv");
    await t.db
      .update(serviceOffers)
      .set({ amountCents: 25000 })
      .where(
        and(
          eq(serviceOffers.serviceId, interior),
          eq(serviceOffers.vehicleCategoryId, suv),
          eq(serviceOffers.location, "on_site"),
        ),
      );
    const again = await getBookingRequest(t.db, created.id);
    assert.equal(again?.items[0]?.amountCents, 19900);
    assert.equal(again?.request.totalCents, 39700);
    await t.db
      .update(serviceOffers)
      .set({ amountCents: 19900 })
      .where(
        and(
          eq(serviceOffers.serviceId, interior),
          eq(serviceOffers.vehicleCategoryId, suv),
          eq(serviceOffers.location, "on_site"),
        ),
      );
  });

  test("the server applies the same rules as the website", async () => {
    await expectDomainError(
      createBookingRequest(t.db, guestRequest({ services: ["seats"] })),
      "SELECTION_INVALID",
    );
    await expectDomainError(
      createBookingRequest(t.db, guestRequest({ services: ["wheels"], coveredGarage: false })),
      "SELECTION_INVALID",
    );
    await expectDomainError(
      createBookingRequest(t.db, guestRequest({ services: ["exterior"] })),
      "SELECTION_INVALID",
    );
    await expectDomainError(
      createBookingRequest(t.db, guestRequest({ services: ["polish-1", "polish-2"] })),
      "SELECTION_INVALID",
    );
    await expectDomainError(
      createBookingRequest(t.db, guestRequest({ postcode: "4000" })),
      "OUTSIDE_SERVICE_AREA",
    );
    await expectDomainError(
      createBookingRequest(t.db, guestRequest({ vehicle: "tank" })),
      "UNKNOWN_VEHICLE",
    );
    await expectDomainError(
      createBookingRequest(t.db, guestRequest({ preferredDate: "2020-01-01" })),
      "DATE_OUT_OF_RANGE",
    );
    await expectDomainError(
      createBookingRequest(
        t.db,
        guestRequest({
          contact: { firstName: "", lastName: "P", email: "x@", phone: "1", notes: "" },
        }),
      ),
      "VALIDATION_FAILED",
    );

    const wheels = await createBookingRequest(
      t.db,
      guestRequest({ services: ["wheels"], coveredGarage: true }),
    );
    assert.equal((await getBookingRequest(t.db, wheels.id))?.request.totalCents, 27500 + 3000);

    const camper = await createBookingRequest(
      t.db,
      guestRequest({
        location: "detailcenter",
        postcode: undefined,
        vehicle: "camper",
        services: ["polish-1"],
      }),
    );
    const stored = await getBookingRequest(t.db, camper.id);
    assert.equal(stored?.request.priceKind, "on_request");
    assert.equal(stored?.request.totalCents, null);
    assert.equal(stored?.request.travelFeeCents, 0);
    assert.equal(stored?.request.travelZoneId, null);
  });

  test("an unavailable offer cannot be requested and is never priced at €0", async () => {
    const wheels = await ids("services", "wheels");
    const compact = await ids("vehicle_categories", "compact");
    await t.db
      .update(serviceOffers)
      .set({ available: false })
      .where(
        and(eq(serviceOffers.serviceId, wheels), eq(serviceOffers.vehicleCategoryId, compact)),
      );
    const catalog = await loadCatalog(t.db);
    assert.equal(
      quote(catalog, {
        services: ["wheels"],
        vehicle: "compact",
        location: "detailcenter",
        zone: null,
      }).kind,
      "not_offered",
    );
    await expectDomainError(
      createBookingRequest(
        t.db,
        guestRequest({ location: "detailcenter", vehicle: "compact", services: ["wheels"] }),
      ),
      "SELECTION_INVALID",
    );
    await t.db
      .update(serviceOffers)
      .set({ available: true })
      .where(
        and(eq(serviceOffers.serviceId, wheels), eq(serviceOffers.vehicleCategoryId, compact)),
      );
  });

  test("preferred dates on closed detailing days or blocked days are rejected", async () => {
    const date = tomorrow(new Date(Date.now() + 2 * 86400000));
    const weekday = ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
    await t.db.insert(detailingWorkHours).values({ weekday, closed: true });
    await expectDomainError(
      createBookingRequest(t.db, guestRequest({ preferredDate: date })),
      "DATE_CLOSED",
    );
    await t.db.delete(detailingWorkHours);
    const [block] = await t.db
      .insert(blockedPeriods)
      .values({ startsOn: date, endsOn: date, reason: "Opleiding" })
      .returning();
    await expectDomainError(
      createBookingRequest(t.db, guestRequest({ alternativeDate: date })),
      "DATE_BLOCKED",
    );
    await t.db.delete(blockedPeriods).where(eq(blockedPeriods.id, block!.id));
  });

  test("idempotency: the same key returns the same request, a different payload is refused", async () => {
    const key = randomUUID();
    const first = await createBookingRequest(t.db, guestRequest({ idempotencyKey: key }));
    const second = await createBookingRequest(t.db, guestRequest({ idempotencyKey: key }));
    assert.equal(second.id, first.id);
    assert.equal(second.replayed, true);
    await expectDomainError(
      createBookingRequest(t.db, guestRequest({ idempotencyKey: key, services: ["interior"] })),
      "IDEMPOTENCY_KEY_REUSED",
    );
    const parallelKey = randomUUID();
    const results = await Promise.all([
      createBookingRequest(t.db, guestRequest({ idempotencyKey: parallelKey })),
      createBookingRequest(t.db, guestRequest({ idempotencyKey: parallelKey })),
    ]);
    assert.equal(results[0].id, results[1].id);
    const { rows } = await t.pool.query(
      `SELECT count(*)::int AS n FROM app.booking_requests WHERE idempotency_key = $1`,
      [parallelKey],
    );
    assert.equal(rows[0].n, 1);
  });

  test("a failing step rolls back the whole transaction: no request, items or events", async () => {
    const before = await t.pool.query(`SELECT
      (SELECT count(*) FROM app.booking_requests)::int AS r,
      (SELECT count(*) FROM app.booking_request_items)::int AS i,
      (SELECT count(*) FROM app.booking_status_events)::int AS e`);
    // The item insert fails (unknown service id) after the request row was already inserted.
    await assert.rejects(
      t.db.transaction(async (tx) => {
        const [request] = await tx
          .insert(bookingRequests)
          .values({
            reference: "AW-2099-99999",
            contactFirstName: "A",
            contactLastName: "B",
            contactEmail: "a@example.be",
            contactPhone: "0470",
            location: "detailcenter",
            vehicleCategoryId: await ids("vehicle_categories", "compact"),
            vehicleCategoryName: "x",
            preferredDate: tomorrow(),
            preferredPeriod: "morning",
            servicesSubtotalCents: 0,
            priceKind: "exact",
            totalCents: 0,
            requestFingerprint: "x",
          })
          .returning();
        await tx
          .insert(bookingStatusEvents)
          .values({ bookingRequestId: request!.id, toStatus: "requested", actor: "guest" });
        await tx.insert(bookingRequestItems).values({
          bookingRequestId: request!.id,
          serviceId: randomUUID(),
          serviceSlug: "x",
          serviceName: "x",
          role: "main",
          priceKind: "exact",
          amountCents: 0,
        });
      }),
    );
    const afterCounts = await t.pool.query(`SELECT
      (SELECT count(*) FROM app.booking_requests)::int AS r,
      (SELECT count(*) FROM app.booking_request_items)::int AS i,
      (SELECT count(*) FROM app.booking_status_events)::int AS e`);
    assert.deepEqual(afterCounts.rows[0], before.rows[0]);
  });
});

describe("status history and confirmation", () => {
  // F2.4: a definitive appointment needs configured detailing work hours. These tests are about
  // other rules, so every day is open all day here; the work-hours rules have their own tests
  // (test/lifecycle.test.ts).
  before(async () => {
    await t.db.delete(detailingWorkHours);
    await t.db.insert(detailingWorkHours).values(
      [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
        weekday,
        opensAt: "00:00",
        closesAt: "23:59:59",
      })),
    );
  });

  test("every transition is recorded; optimistic locking and transition rules apply", async () => {
    const { id } = await createBookingRequest(t.db, guestRequest());
    const staff = { type: "staff" as const, staffMemberId: staffId };
    await transitionBookingRequest(t.db, {
      id,
      expectedVersion: 1,
      to: "under_review",
      actor: staff,
    });
    await expectDomainError(
      transitionBookingRequest(t.db, { id, expectedVersion: 1, to: "accepted", actor: staff }),
      "VERSION_CONFLICT",
    );
    await expectDomainError(
      transitionBookingRequest(t.db, { id, expectedVersion: 2, to: "completed", actor: staff }),
      "INVALID_TRANSITION",
    );
    await expectDomainError(
      transitionBookingRequest(t.db, { id, expectedVersion: 2, to: "confirmed", actor: staff }),
      "USE_SCHEDULE",
    );
    await expectDomainError(
      transitionBookingRequest(t.db, { id, expectedVersion: 2, to: "cancelled", actor: staff }),
      "REASON_REQUIRED",
    );
    await transitionBookingRequest(t.db, {
      id,
      expectedVersion: 2,
      to: "cancelled",
      actor: staff,
      note: "Klant belde af",
    });
    await expectDomainError(
      transitionBookingRequest(t.db, { id, expectedVersion: 3, to: "accepted", actor: staff }),
      "INVALID_TRANSITION",
    );
    const stored = await getBookingRequest(t.db, id);
    assert.deepEqual(
      stored?.events.map((e) => [e.fromStatus, e.toStatus, e.actor]),
      [
        [null, "requested", "guest"],
        ["requested", "under_review", "staff"],
        ["under_review", "cancelled", "staff"],
      ],
    );
    assert.equal(stored?.request.cancellationReason, "Klant belde af");
    assert.ok(stored?.request.cancelledAt);
    // History is append-only, also for the owner role.
    await rejectsWith(
      t.pool.query(
        `UPDATE app.booking_status_events SET note = 'x' WHERE booking_request_id = $1`,
        [id],
      ),
      "23001",
    );
  });

  test("customers cancel only their own unconfirmed requests", async () => {
    const [customer] = await t.db
      .insert(customers)
      .values({
        clerkUserId: "user_test_customer",
        firstName: "Alex",
        lastName: "Peeters",
        email: "alex@example.be",
        phone: "0470",
      })
      .returning();
    const [other] = await t.db
      .insert(customers)
      .values({ firstName: "Sam", lastName: "Jacobs", email: "sam@example.be", phone: "0471" })
      .returning();
    const own = await createBookingRequest(t.db, guestRequest({ customerId: customer!.id }));
    const events = (await getBookingRequest(t.db, own.id))!.events;
    assert.equal(events[0]?.actor, "customer");
    await expectDomainError(
      transitionBookingRequest(t.db, {
        id: own.id,
        expectedVersion: 1,
        to: "cancelled",
        actor: { type: "customer", customerId: other!.id },
      }),
      "NOT_FOUND",
    );
    await expectDomainError(
      transitionBookingRequest(t.db, {
        id: own.id,
        expectedVersion: 1,
        to: "accepted",
        actor: { type: "customer", customerId: customer!.id },
      }),
      "INVALID_TRANSITION",
    );
    await transitionBookingRequest(t.db, {
      id: own.id,
      expectedVersion: 1,
      to: "cancelled",
      actor: { type: "customer", customerId: customer!.id },
    });
    assert.equal((await getBookingRequest(t.db, own.id))?.request.cancelledByActor, "customer");
  });

  test("confirmation is blocked without durations, final price or customer agreement", async () => {
    const staff = { type: "staff" as const, staffMemberId: staffId };
    const { id } = await createBookingRequest(
      t.db,
      guestRequest({ services: ["interior", "exterior"] }),
    );
    await transitionBookingRequest(t.db, { id, expectedVersion: 1, to: "accepted", actor: staff });
    const startAt = new Date(Date.now() + 5 * 86400000);
    startAt.setUTCHours(8, 0, 0, 0);
    await expectDomainError(
      scheduleAndConfirm(t.db, { id, expectedVersion: 2, startAt, staffMemberId: staffId }),
      "DURATION_NOT_CONFIGURED",
    );

    // The database itself refuses a confirmed request without schedule, price and agreement.
    await rejectsWith(
      t.pool.query(`UPDATE app.booking_requests SET status = 'confirmed' WHERE id = $1`, [id]),
      "23514",
      "booking_requests_confirmed_complete",
    );

    const interior = await ids("services", "interior");
    const exterior = await ids("services", "exterior");
    const suv = await ids("vehicle_categories", "suv");
    await t.db.insert(serviceDurations).values([
      { serviceId: interior, vehicleCategoryId: suv, location: "on_site", durationMinutes: 180 },
      { serviceId: interior, durationMinutes: 150 },
    ]);
    await expectDomainError(
      scheduleAndConfirm(t.db, { id, expectedVersion: 2, startAt, staffMemberId: staffId }),
      "DURATION_NOT_CONFIGURED",
    );
    await t.db
      .insert(serviceDurations)
      .values({ serviceId: exterior, location: "on_site", durationMinutes: 90 });
    const entries = await loadDurationEntries(t.db);
    assert.equal(resolveDuration(entries, "interior", "suv", "on_site")?.minutes, 180);
    assert.equal(resolveDuration(entries, "interior", "compact", "on_site")?.minutes, 150);
    assert.equal(resolveDuration(entries, "exterior", "suv", "detailcenter"), null);

    await expectDomainError(
      scheduleAndConfirm(t.db, { id, expectedVersion: 2, startAt, staffMemberId: staffId }),
      "CONFIRMATION_BLOCKED",
    );
    await recordFinalPrice(t.db, {
      id,
      expectedVersion: 2,
      finalPriceCents: 30800,
      customerAgreedAt: null,
      staffMemberId: staffId,
    });
    await expectDomainError(
      scheduleAndConfirm(t.db, { id, expectedVersion: 3, startAt, staffMemberId: staffId }),
      "CONFIRMATION_BLOCKED",
    );
    await recordFinalPrice(t.db, {
      id,
      expectedVersion: 3,
      finalPriceCents: 30800,
      customerAgreedAt: new Date(),
      staffMemberId: staffId,
    });
    await expectDomainError(
      scheduleAndConfirm(t.db, {
        id,
        expectedVersion: 4,
        startAt: new Date(Date.now() - 3600000),
        staffMemberId: staffId,
      }),
      "CONFIRMATION_BLOCKED",
    );

    const confirmed = await scheduleAndConfirm(t.db, {
      id,
      expectedVersion: 4,
      startAt,
      staffMemberId: staffId,
    });
    assert.equal(confirmed?.status, "confirmed");
    assert.equal(
      confirmed?.scheduledEndAt?.getTime(),
      startAt.getTime() + 270 * 60000,
      "sum of the treatments: 180 + 90",
    );
    const stored = await getBookingRequest(t.db, id);
    assert.deepEqual(
      stored?.items.map((i) => i.durationMinutes),
      [180, 90],
    );
    assert.equal(stored?.request.totalDurationMinutes, 270);
    assert.deepEqual(
      stored?.events.map((e) => e.toStatus),
      ["requested", "accepted", "confirmed"],
    );
    const audits = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, id))
      .orderBy(auditLog.id);
    // F2.4: status changes and the confirmation are audited too, not only the price changes.
    assert.deepEqual(
      audits.map((a) => [a.action, (a.after as { change: string }).change, a.staffMemberId]),
      [
        ["transition", "status", staffId],
        ["update", "final_price", staffId],
        ["update", "final_price", staffId],
        ["transition", "schedule_confirm", staffId],
      ],
    );
    await rejectsWith(
      t.pool.query(`DELETE FROM app.audit_log WHERE entity_id = $1`, [id]),
      "23001",
    );

    // Customers cannot cancel a confirmed appointment, not even their own.
    const [owner] = await t.db
      .insert(customers)
      .values({ firstName: "Kim", lastName: "Claes", email: "kim@example.be", phone: "0472" })
      .returning();
    await t.db
      .update(bookingRequests)
      .set({ customerId: owner!.id })
      .where(eq(bookingRequests.id, id));
    await expectDomainError(
      transitionBookingRequest(t.db, {
        id,
        expectedVersion: 5,
        to: "cancelled",
        actor: { type: "customer", customerId: owner!.id },
      }),
      "INVALID_TRANSITION",
    );
  });

  test("confirmed appointments never overlap, also under concurrency", async () => {
    const staff = { type: "staff" as const, staffMemberId: staffId };
    const prepare = async () => {
      const { id } = await createBookingRequest(
        t.db,
        guestRequest({ services: ["interior", "exterior"] }),
      );
      await transitionBookingRequest(t.db, {
        id,
        expectedVersion: 1,
        to: "accepted",
        actor: staff,
      });
      await recordFinalPrice(t.db, {
        id,
        expectedVersion: 2,
        finalPriceCents: 30800,
        customerAgreedAt: new Date(),
        staffMemberId: staffId,
      });
      return id;
    };
    const day = new Date(Date.now() + 20 * 86400000);
    day.setUTCHours(7, 0, 0, 0);
    const a = await prepare();
    const b = await prepare();
    const c = await prepare();
    await scheduleAndConfirm(t.db, {
      id: a,
      expectedVersion: 3,
      startAt: day,
      staffMemberId: staffId,
    });
    // 270 minutes: 07:00–11:30. Starting at 10:00 overlaps.
    await expectDomainError(
      scheduleAndConfirm(t.db, {
        id: b,
        expectedVersion: 3,
        startAt: new Date(day.getTime() + 180 * 60000),
        staffMemberId: staffId,
      }),
      "SCHEDULE_CONFLICT",
    );
    // Exactly at the end of the previous appointment is allowed (half-open ranges).
    await scheduleAndConfirm(t.db, {
      id: b,
      expectedVersion: 3,
      startAt: new Date(day.getTime() + 270 * 60000),
      staffMemberId: staffId,
    });

    // Two staff members confirm the same slot at the same time: exactly one wins.
    const nextDay = new Date(day.getTime() + 86400000);
    const d = await prepare();
    const results = await Promise.allSettled([
      scheduleAndConfirm(t.db, {
        id: c,
        expectedVersion: 3,
        startAt: nextDay,
        staffMemberId: staffId,
      }),
      scheduleAndConfirm(t.db, {
        id: d,
        expectedVersion: 3,
        startAt: new Date(nextDay.getTime() + 60 * 60000),
        staffMemberId: staffId,
      }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.equal((rejected.reason as DomainError).code, "SCHEDULE_CONFLICT");

    // Even a direct write cannot create an overlap.
    const loser = results[0]?.status === "rejected" ? c : d;
    await rejectsWith(
      t.pool.query(
        `UPDATE app.booking_requests SET status = 'confirmed', scheduled_start_at = $2, scheduled_end_at = $3, total_duration_minutes = 60
         WHERE id = $1`,
        [loser, nextDay.toISOString(), new Date(nextDay.getTime() + 3600000).toISOString()],
      ),
      "23P01",
      "booking_requests_no_overlap",
    );

    // Rescheduling (confirmed → accepted) frees the slot; cancelled appointments do not block.
    const [rowA] = await t.db.select().from(bookingRequests).where(eq(bookingRequests.id, a));
    await transitionBookingRequest(t.db, {
      id: a,
      expectedVersion: rowA!.version,
      to: "accepted",
      actor: staff,
    });
    const [freed] = await t.db.select().from(bookingRequests).where(eq(bookingRequests.id, a));
    assert.equal(freed?.scheduledStartAt, null);
    await scheduleAndConfirm(t.db, {
      id: loser,
      expectedVersion: 3,
      startAt: day,
      staffMemberId: staffId,
    });
  });

  test("confirmation respects closed detailing days and blocked periods", async () => {
    const staff = { type: "staff" as const, staffMemberId: staffId };
    const { id } = await createBookingRequest(
      t.db,
      guestRequest({ services: ["interior", "exterior"] }),
    );
    await transitionBookingRequest(t.db, { id, expectedVersion: 1, to: "accepted", actor: staff });
    await recordFinalPrice(t.db, {
      id,
      expectedVersion: 2,
      finalPriceCents: 30800,
      customerAgreedAt: new Date(),
      staffMemberId: staffId,
    });
    const start = new Date(Date.now() + 40 * 86400000);
    start.setUTCHours(9, 0, 0, 0);
    const localDay = start.toISOString().slice(0, 10);
    const weekday = ((start.getUTCDay() + 6) % 7) + 1;
    await t.db
      .update(detailingWorkHours)
      .set({ closed: true, opensAt: null, closesAt: null })
      .where(eq(detailingWorkHours.weekday, weekday));
    await expectDomainError(
      scheduleAndConfirm(t.db, { id, expectedVersion: 3, startAt: start, staffMemberId: staffId }),
      "SCHEDULE_CLOSED_DAY",
    );
    await t.db
      .update(detailingWorkHours)
      .set({ closed: false, opensAt: "00:00", closesAt: "23:59:59" })
      .where(eq(detailingWorkHours.weekday, weekday));
    await t.db.insert(blockedPeriods).values({
      startsOn: localDay,
      endsOn: localDay,
      startTime: "12:00",
      endTime: "13:00",
      reason: "Levering",
    });
    await expectDomainError(
      scheduleAndConfirm(t.db, { id, expectedVersion: 3, startAt: start, staffMemberId: staffId }),
      "SCHEDULE_BLOCKED",
    );
    await t.db.delete(blockedPeriods);
    const done = await scheduleAndConfirm(t.db, {
      id,
      expectedVersion: 3,
      startAt: start,
      staffMemberId: staffId,
    });
    assert.equal(done?.status, "confirmed");
  });
});

describe("least privilege", () => {
  test("the application role reads and writes data but cannot change the schema or history", async () => {
    const role = `aw_test_app_${randomBytes(4).toString("hex")}`;
    const password = randomBytes(18).toString("hex");
    const admin = new pg.Client({ connectionString: adminUrl() });
    await admin.connect();
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
    try {
      await grantApplicationRole(t.pool, role);
      const app = new pg.Client({
        connectionString: withDatabase(adminUrl(), t.name, { user: role, password }),
      });
      await app.connect();
      try {
        const offers = await app.query(`SELECT count(*)::int AS n FROM app.service_offers`);
        assert.equal(offers.rows[0].n, 112);
        await app.query(`UPDATE app.travel_zones SET sort_order = sort_order WHERE slug = 'local'`);
        await app.query(`SELECT nextval('app.booking_reference_seq')`);
        await rejectsWith(app.query(`CREATE TABLE app.evil (id int)`), "42501");
        await rejectsWith(app.query(`CREATE TABLE public.evil (id int)`), "42501");
        await rejectsWith(app.query(`DROP TABLE app.service_offers`), "42501");
        await rejectsWith(app.query(`TRUNCATE app.service_offers`), "42501");
        await rejectsWith(app.query(`DELETE FROM app.booking_status_events`), "42501");
        // F2.4: requests and their items are never deleted by the application.
        await rejectsWith(app.query(`DELETE FROM app.booking_requests`), "42501");
        await rejectsWith(app.query(`DELETE FROM app.booking_request_items`), "42501");
        await app.query(
          `INSERT INTO app.request_quotas (scope, subject, day, count) VALUES ('test', 'x', current_date, 1)
           ON CONFLICT (scope, subject, day) DO UPDATE SET count = app.request_quotas.count + 1`,
        );
        await rejectsWith(app.query(`UPDATE app.audit_log SET action = 'update'`), "42501");
        await rejectsWith(app.query(`SELECT * FROM drizzle.__drizzle_migrations`), "42501");
      } finally {
        await app.end();
      }
    } finally {
      // Privileges live in the temporary database; remove them there, then the cluster-wide role.
      await t.pool.query(`DROP OWNED BY ${role}`);
      await admin.query(`DROP ROLE ${role}`);
      await admin.end();
    }
  });
});
