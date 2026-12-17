/** Pure domain rules (packages/domain), no database needed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allowedFromStatuses,
  allowedSelection,
  availableOffer,
  bookingStatuses,
  canTransition,
  catalogProblems,
  confirmationProblems,
  initialCatalog,
  isoWeekday,
  preferredDateProblem,
  quote,
  resolveDuration,
  resolveZone,
  selectionBlock,
  selectionViolations,
  toggleSelection,
  totalDuration,
  type Catalog,
  type DurationEntry,
  actorTypes,
  priceBasis,
  samePriceBasis,
  scheduleWindowProblem,
  workDayMinutes,
  type BookingStatus,
} from "../../packages/domain/src/index.ts";

const catalog = initialCatalog;

test("initial catalogue is consistent: 14 services × 4 vehicles × 2 locations = 112 offers", () => {
  assert.deepEqual(catalogProblems(catalog), []);
  assert.equal(catalog.services.length, 14);
  assert.equal(catalog.vehicles.length, 4);
  assert.equal(catalog.offers.length, 112);
  const keys = new Set(catalog.offers.map((o) => `${o.service}/${o.vehicle}/${o.location}`));
  assert.equal(keys.size, 112, "no duplicate offers");
  for (const s of catalog.services)
    for (const v of catalog.vehicles)
      for (const l of ["detailcenter", "on_site"] as const)
        assert.ok(availableOffer(catalog, s.slug, v.slug, l));
});

test("prices are whole cents incl. VAT with the right price kinds", () => {
  const count = (kind: string) => catalog.offers.filter((o) => o.priceKind === kind).length;
  assert.equal(count("exact"), 30);
  assert.equal(count("from"), 48);
  assert.equal(count("on_request"), 34);
  for (const o of catalog.offers) {
    if (o.priceKind === "on_request") assert.equal(o.amountCents, null);
    else
      assert.ok(
        Number.isInteger(o.amountCents) && (o.amountCents ?? -1) > 0,
        `${o.service} ${o.vehicle}`,
      );
  }
  // Spot checks against the price board.
  const price = (s: string, v: string, l: "detailcenter" | "on_site") =>
    availableOffer(catalog, s, v, l)?.amountCents;
  assert.equal(price("interior", "compact", "detailcenter"), 14900);
  assert.equal(price("interior", "suv", "on_site"), 19900);
  assert.equal(price("interior", "large", "detailcenter"), 20900);
  assert.equal(price("polish-3-coat", "large", "on_site"), 109900);
  assert.equal(price("glass", "suv", "detailcenter"), 5900);
  assert.equal(price("residue", "compact", "detailcenter"), null);
  assert.equal(price("exterior", "camper", "detailcenter"), null);
  assert.equal(catalog.onSiteMinimumCents, 15000);
  assert.deepEqual(
    catalog.zones.map((z) => [z.slug, z.feeCents]),
    [
      ["local", 0],
      ["waasland", 1500],
      ["cities", 3000],
      ["central", 4500],
      ["coast", 6000],
    ],
  );
});

test("catalogProblems rejects floats, contradicting kinds and dangling references", () => {
  const broken: Catalog = {
    ...catalog,
    offers: [
      {
        service: "interior",
        vehicle: "compact",
        location: "detailcenter",
        available: true,
        priceKind: "exact",
        amountCents: 149.5,
      },
      {
        service: "interior",
        vehicle: "compact",
        location: "detailcenter",
        available: true,
        priceKind: "on_request",
        amountCents: 100,
      },
      {
        service: "ghost",
        vehicle: "tank",
        location: "on_site",
        available: true,
        priceKind: "exact",
        amountCents: 100,
      },
    ],
  };
  const problems = catalogProblems(broken).join("\n");
  assert.match(problems, /not whole cents/);
  assert.match(problems, /contradicts on_request/);
  assert.match(problems, /duplicate offer/);
  assert.match(problems, /unknown service/);
  assert.match(problems, /unknown vehicle/);
});

/** The zone logic of the website before F2.2, kept here as an independent reference. */
function legacySuggestZone(postcode: string): string {
  const fixed: Record<string, string> = {
    "9200": "cities",
    "9830": "cities",
    "9840": "cities",
    "2930": "cities",
    "2900": "cities",
    "2950": "cities",
    "3080": "cities",
    "1640": "cities",
    "1180": "cities",
  };
  if (!/^\d{4}$/.test(postcode)) return "";
  if (fixed[postcode]) return fixed[postcode];
  const n = Number(postcode);
  if (n === 9100) return "local";
  if (n >= 9100 && n <= 9190) return "waasland";
  if (
    (n >= 2000 && n < 2200) ||
    (n >= 2800 && n < 2900) ||
    (n >= 9000 && n < 9100) ||
    (n >= 9300 && n < 9400)
  )
    return "cities";
  if ((n >= 1000 && n < 1300) || (n >= 3000 && n < 3100)) return "central";
  if (n >= 8000 && n < 9000) return "coast";
  return "";
}

test("postcode rules resolve exactly like the website for every postcode", () => {
  for (let n = 0; n <= 9999; n++) {
    const postcode = String(n).padStart(4, "0");
    assert.equal(resolveZone(catalog, postcode)?.slug ?? "", legacySuggestZone(postcode), postcode);
  }
  for (const invalid of ["", "910", "91000", "abcd", " 9100"])
    assert.equal(resolveZone(catalog, invalid), null);
});

test("zone resolution: lowest priority wins, then the narrowest range; rules are configurable", () => {
  const custom: Catalog = {
    ...catalog,
    zoneRules: [
      { zone: "waasland", postcodeFrom: 9100, postcodeTo: 9190, priority: 30, note: "" },
      { zone: "cities", postcodeFrom: 9000, postcodeTo: 9999, priority: 30, note: "" },
      { zone: "coast", postcodeFrom: 9150, postcodeTo: 9150, priority: 50, note: "" },
    ],
  };
  assert.equal(
    resolveZone(custom, "9100")?.slug,
    "waasland",
    "9100 is only what the rules say, not a distance",
  );
  assert.equal(resolveZone(custom, "9150")?.slug, "waasland");
  assert.equal(resolveZone(custom, "9500")?.slug, "cities");
  assert.equal(resolveZone(custom, "1000"), null);
});

test("quote: exact, from, on request, zone missing, minimum and not offered", () => {
  const q = (
    services: string[],
    vehicle: string,
    location: "detailcenter" | "on_site",
    zone: string | null,
  ) => quote(catalog, { services, vehicle, location, zone });

  const exact = q(["interior", "exterior", "seats"], "suv", "on_site", "cities");
  assert.equal(exact.kind, "exact");
  assert.equal(exact.servicesSubtotalCents, 19900 + 8900 + 7900);
  assert.equal(exact.totalCents, 36700 + 3000);
  assert.equal(exact.priceKind, "exact");

  const from = q(["polish-1"], "compact", "detailcenter", null);
  assert.equal(from.kind, "from");
  assert.equal(from.totalCents, 29900);
  assert.equal(from.travelFeeCents, 0);

  const onRequest = q(["interior", "residue"], "compact", "on_site", "local");
  assert.equal(onRequest.kind, "on_request");
  assert.equal(onRequest.totalCents, null);
  assert.equal(onRequest.minimum.met, null);

  assert.equal(q(["interior"], "compact", "on_site", null).kind, "zone_missing");
  assert.equal(q([], "compact", "detailcenter", null).kind, "empty");

  const short = q(["exterior"], "compact", "on_site", "waasland");
  assert.deepEqual(short.minimum, {
    applies: true,
    minimumCents: 15000,
    met: false,
    shortfallCents: 6100,
  });
  assert.equal(short.totalCents, 8900 + 1500, "minimum is a rule, travel is never part of it");

  const camper = q(["polish-1"], "camper", "detailcenter", null);
  assert.equal(camper.kind, "on_request");

  const unavailable: Catalog = {
    ...catalog,
    offers: catalog.offers.map((o) =>
      o.service === "wheels" && o.vehicle === "compact" ? { ...o, available: false } : o,
    ),
  };
  const notOffered = quote(unavailable, {
    services: ["wheels"],
    vehicle: "compact",
    location: "detailcenter",
    zone: null,
  });
  assert.equal(notOffered.kind, "not_offered");
  assert.equal(notOffered.totalCents, null, "a service that is not offered is never priced at €0");
  assert.deepEqual(notOffered.notOffered, ["wheels"]);
});

test("combination rules: one polish, extras on site need a main service, coating needs a garage", () => {
  assert.deepEqual(toggleSelection(catalog, ["interior", "polish-1"], "polish-2-coat"), [
    "interior",
    "polish-2-coat",
  ]);
  assert.deepEqual(toggleSelection(catalog, ["interior"], "interior"), []);

  const violations = (
    services: string[],
    location: "detailcenter" | "on_site",
    coveredGarage: boolean | null,
  ) =>
    selectionViolations(catalog, {
      services,
      vehicle: "compact",
      location,
      zone: location === "on_site" ? "local" : null,
      coveredGarage,
    }).map((v) => v.code);
  assert.deepEqual(violations(["interior", "exterior"], "on_site", null), []);
  assert.deepEqual(violations(["seats"], "detailcenter", null), []);
  assert.deepEqual(violations(["seats", "odour", "engine"], "on_site", null), [
    "extra_requires_main_on_site",
  ]);
  assert.deepEqual(violations(["wheels"], "on_site", null), ["covered_garage_required"]);
  assert.deepEqual(violations(["wheels"], "on_site", false), ["covered_garage_required"]);
  assert.deepEqual(violations(["wheels"], "on_site", true), []);
  assert.deepEqual(violations(["polish-1", "polish-2"], "detailcenter", null), [
    "exclusive_group_conflict",
  ]);
  assert.deepEqual(violations([], "detailcenter", null), ["no_services"]);
  assert.deepEqual(violations(["exterior"], "on_site", null), ["on_site_minimum_not_met"]);
  assert.deepEqual(violations(["nope"], "detailcenter", null), ["not_offered"]);
  assert.ok(
    selectionViolations(catalog, {
      services: ["interior"],
      vehicle: "compact",
      location: "on_site",
      zone: null,
      coveredGarage: null,
    }).some((v) => v.code === "zone_required"),
  );

  assert.equal(
    selectionBlock(catalog, "glass", [], "on_site", false),
    "coating_requires_covered_garage",
  );
  assert.equal(selectionBlock(catalog, "glass", [], "on_site", null), null);
  assert.equal(
    selectionBlock(catalog, "seats", [], "on_site", null),
    "extra_requires_main_on_site",
  );
  assert.equal(selectionBlock(catalog, "seats", ["interior"], "on_site", null), null);
  assert.deepEqual(
    allowedSelection(catalog, ["interior", "glass", "seats", "x"], "on_site", false),
    ["interior", "seats"],
  );
  assert.deepEqual(allowedSelection(catalog, ["seats", "glass"], "on_site", false), []);
});

test("durations: NULL until configured, precedence vehicle+location > vehicle > location > default", () => {
  assert.equal(resolveDuration([], "interior", "suv", "on_site"), null);
  const entries: DurationEntry[] = [
    { service: "interior", vehicle: null, location: null, minutes: 120 },
    { service: "interior", vehicle: null, location: "on_site", minutes: 150 },
    { service: "interior", vehicle: "suv", location: null, minutes: 180 },
    { service: "interior", vehicle: "suv", location: "on_site", minutes: 200 },
  ];
  assert.deepEqual(resolveDuration(entries, "interior", "suv", "on_site"), {
    minutes: 200,
    source: "vehicle_location",
  });
  assert.deepEqual(resolveDuration(entries, "interior", "suv", "detailcenter"), {
    minutes: 180,
    source: "vehicle",
  });
  assert.deepEqual(resolveDuration(entries, "interior", "compact", "on_site"), {
    minutes: 150,
    source: "location",
  });
  assert.deepEqual(resolveDuration(entries, "interior", "compact", "detailcenter"), {
    minutes: 120,
    source: "service_default",
  });
  assert.equal(resolveDuration(entries, "exterior", "compact", "detailcenter"), null);
  // An invalid value at the winning rank is "not configured"; a lower rank never replaces it.
  assert.equal(
    resolveDuration(
      [
        ...entries.slice(0, 3),
        { service: "interior", vehicle: "suv", location: "on_site", minutes: 0 },
      ],
      "interior",
      "suv",
      "on_site",
    ),
    null,
  );

  assert.deepEqual(totalDuration(entries, ["interior"], "suv", "on_site"), {
    minutes: 200,
    missing: [],
  });
  assert.deepEqual(totalDuration(entries, ["interior", "exterior"], "suv", "on_site"), {
    minutes: null,
    missing: ["exterior"],
  });
  assert.deepEqual(totalDuration(entries, [], "suv", "on_site"), { minutes: null, missing: [] });
  assert.deepEqual(
    totalDuration(
      [...entries, { service: "exterior", vehicle: null, location: null, minutes: 60 }],
      ["interior", "exterior"],
      "suv",
      "on_site",
    ),
    { minutes: 260, missing: [] },
  );
});

test("status transitions: staff workflow, customers only cancel unconfirmed requests, final states", () => {
  assert.ok(canTransition("requested", "under_review", "staff"));
  assert.ok(canTransition("accepted", "confirmed", "staff"));
  assert.ok(canTransition("confirmed", "accepted", "staff"));
  assert.ok(canTransition("confirmed", "cancelled", "staff"));
  assert.ok(!canTransition("requested", "confirmed", "staff"));
  assert.deepEqual(allowedFromStatuses("cancelled", "customer"), [
    "requested",
    "under_review",
    "accepted",
  ]);
  assert.ok(
    !canTransition("confirmed", "cancelled", "customer"),
    "customers cannot cancel a confirmed appointment",
  );
  assert.ok(!canTransition("requested", "accepted", "customer"));
  for (const to of bookingStatuses) {
    assert.ok(!canTransition("completed", to, "staff"));
    assert.ok(!canTransition("cancelled", to, "staff"));
    assert.ok(!canTransition("requested", to, "guest"));
  }
});

test("preferred dates follow the separate detailing work hours and full-day blocks", () => {
  assert.equal(isoWeekday("2027-01-04"), 1);
  assert.equal(isoWeekday("2027-01-10"), 7);
  assert.equal(
    preferredDateProblem("2027-01-10", []),
    null,
    "unconfigured work hours never invent closed days",
  );
  const hours = [{ weekday: 7, closed: true, startsAt: null, endsAt: null }];
  assert.equal(preferredDateProblem("2027-01-10", hours), "closed_day");
  assert.equal(preferredDateProblem("2027-01-11", hours), null);
  const blocked = [
    { startsOn: "2027-01-11", endsOn: "2027-01-12", fullDay: true },
    { startsOn: "2027-01-13", endsOn: "2027-01-13", fullDay: false },
  ];
  assert.equal(preferredDateProblem("2027-01-12", hours, blocked), "blocked_day");
  assert.equal(preferredDateProblem("2027-01-13", hours, blocked), null);
});

test("confirmation needs durations, a final price, customer agreement and a future start", () => {
  const now = new Date("2027-03-01T10:00:00Z");
  const ok = {
    missingDurations: [],
    finalPriceCents: 39700,
    customerAgreedAt: now,
    startAt: new Date("2027-03-02T08:00:00Z"),
    now,
  };
  assert.deepEqual(confirmationProblems(ok), []);
  assert.deepEqual(
    confirmationProblems({
      ...ok,
      missingDurations: ["interior"],
      finalPriceCents: null,
      customerAgreedAt: null,
      startAt: now,
    }).map((p) => p.code),
    [
      "duration_not_configured",
      "final_price_missing",
      "customer_agreement_missing",
      "start_in_past",
    ],
  );
});

// ---- F2.4 -------------------------------------------------------------------------------------

test("status transitions: the complete matrix per actor (BOOKING_DOMAIN_RULES §5)", () => {
  const staff: Record<BookingStatus, BookingStatus[]> = {
    requested: ["under_review", "accepted", "cancelled"],
    under_review: ["accepted", "cancelled"],
    accepted: ["confirmed", "cancelled"],
    confirmed: ["accepted", "completed", "cancelled"],
    completed: [],
    cancelled: [],
  };
  const customer: Record<BookingStatus, BookingStatus[]> = {
    requested: ["cancelled"],
    under_review: ["cancelled"],
    accepted: ["cancelled"],
    confirmed: [],
    completed: [],
    cancelled: [],
  };
  for (const actor of actorTypes) {
    for (const from of bookingStatuses) {
      for (const to of bookingStatuses) {
        const expected =
          actor === "staff"
            ? staff[from].includes(to)
            : actor === "customer"
              ? customer[from].includes(to)
              : false; // guests and the system never change a status
        assert.equal(canTransition(from, to, actor), expected, `${actor}: ${from} → ${to}`);
      }
    }
  }
  for (const status of bookingStatuses) {
    assert.equal(canTransition(status, status, "staff"), false, "no transition to the same status");
  }
});

test("schedule window: work hours must be configured and contain the whole appointment", () => {
  const week = [
    { weekday: 1, closed: false, startsAt: "08:00:00", endsAt: "18:00:00" },
    { weekday: 2, closed: true, startsAt: null, endsAt: null },
  ];
  const monday = "2027-03-15";
  const tuesday = "2027-03-16";
  const wednesday = "2027-03-17";
  const at = (date: string, time: string) => ({ date, time });
  assert.equal(scheduleWindowProblem(at(monday, "08:00:00"), at(monday, "18:00:00"), week), null);
  assert.equal(scheduleWindowProblem(at(monday, "09:30"), at(monday, "12:00"), week), null);
  assert.equal(
    scheduleWindowProblem(at(monday, "07:59:59"), at(monday, "10:00:00"), week),
    "outside_work_hours",
  );
  assert.equal(
    scheduleWindowProblem(at(monday, "16:00:00"), at(monday, "18:00:01"), week),
    "outside_work_hours",
  );
  assert.equal(
    scheduleWindowProblem(at(monday, "16:00:00"), at(tuesday, "01:00:00"), week),
    "outside_work_hours",
    "an appointment stays within one working day",
  );
  assert.equal(
    scheduleWindowProblem(at(tuesday, "09:00"), at(tuesday, "10:00"), week),
    "closed_day",
  );
  assert.equal(
    scheduleWindowProblem(at(wednesday, "09:00"), at(wednesday, "10:00"), week),
    "work_hours_not_configured",
    "a weekday without configuration is never treated as open",
  );
  assert.equal(
    scheduleWindowProblem(at(monday, "09:00"), at(monday, "10:00"), []),
    "work_hours_not_configured",
  );
  // F3.2: a treatment longer than the work day is refused as such, never split over days.
  assert.equal(
    scheduleWindowProblem(at(monday, "08:00"), at(tuesday, "02:00"), week, 1080),
    "exceeds_work_day",
  );
  assert.equal(
    scheduleWindowProblem(at(monday, "08:00"), at(monday, "18:00"), week, 600),
    null,
    "exactly the work day fits",
  );
  assert.equal(workDayMinutes(week[0]), 600);
  assert.equal(workDayMinutes(week[1]), null);
  assert.equal(workDayMinutes(undefined), null);
});

test("price basis: equal only for the same lines, zone, fee and total", () => {
  const selection = {
    services: ["interior", "exterior"],
    vehicle: "suv",
    location: "on_site" as const,
    zone: "cities",
  };
  const base = priceBasis(quote(catalog, selection));
  assert.deepEqual(base, {
    priceKind: "exact",
    totalCents: 31800,
    servicesSubtotalCents: 28800,
    travelFeeCents: 3000,
    zone: "cities",
    lines: [
      { service: "exterior", priceKind: "exact", amountCents: 8900 },
      { service: "interior", priceKind: "exact", amountCents: 19900 },
    ],
    notOffered: [],
  });
  assert.ok(
    samePriceBasis(
      base,
      priceBasis(quote(catalog, { ...selection, services: ["exterior", "interior"] })),
    ),
  );
  assert.ok(!samePriceBasis(base, priceBasis(quote(catalog, { ...selection, zone: "central" }))));
  const raised: Catalog = {
    ...catalog,
    offers: catalog.offers.map((o) =>
      o.service === "interior" && o.vehicle === "suv" && o.location === "on_site"
        ? { ...o, amountCents: 21900 }
        : o,
    ),
  };
  assert.ok(!samePriceBasis(base, priceBasis(quote(raised, selection))));
  assert.ok(!samePriceBasis(null, base), "a missing stored basis never matches");
  const camper = priceBasis(quote(catalog, { ...selection, vehicle: "camper" }));
  assert.equal(camper.totalCents, null);
  assert.ok(samePriceBasis(camper, camper));
});

test("confirmation: the agreement must be for the current final price", () => {
  const now = new Date("2027-03-01T10:00:00Z");
  const ok = {
    missingDurations: [],
    finalPriceCents: 30000,
    customerAgreedAt: now,
    customerAgreedPriceCents: 30000,
    startAt: new Date("2027-03-02T09:00:00Z"),
    now,
  };
  assert.deepEqual(confirmationProblems(ok), []);
  assert.deepEqual(
    confirmationProblems({ ...ok, customerAgreedPriceCents: 28000 }).map((p) => p.code),
    ["agreement_price_mismatch"],
  );
});
