import { describe, expect, it } from "vitest";
import { durationFor, linePrice, serviceDurations, totalDuration } from "@/lib/booking";
import { demoBooking } from "@/lib/demo-catalog";
import {
  bookingSteps,
  emptyDraft,
  firstIncompleteStep,
  locationLabel,
  prefillCustomer,
  quoteForDraft,
  requestFields,
  restoreDraft,
  stepErrors,
  totalLabel,
  travelLabel,
  withChange,
  type BookingDraft,
} from "@/lib/booking-request";
import { bookingCustomerSchema } from "@/lib/demo-validation";
import { regionsFor } from "@/lib/regions";
import { publishedSiteInfo } from "@/lib/site-info";

/** The seeded price board through the same model the website builds from the API catalogue. */
const model = demoBooking;
const {
  allowedSelection,
  bookingQuote,
  ON_LOCATION_MINIMUM,
  selectionBlock,
  services,
  suggestZone,
  vehicleHints,
  vehicles,
  zones,
} = model;
const center = publishedSiteInfo.business;
const regions = regionsFor(model.catalog);

const TODAY = "2026-12-13";
/** euros() uses a non-breaking space between € and the amount. */
const plain = (value: string | undefined) => (value ?? "").replace(/[\u00a0\u202f]/g, " ");
const service = (id: string) => {
  const found = services.find((s) => s.id === id);
  if (!found) throw new Error(`Missing service ${id}`);
  return found;
};

const complete: BookingDraft = {
  ...emptyDraft,
  location: "Op locatie",
  postcode: "9000",
  street: "Voorbeeldstraat 1",
  vehicle: "suv",
  serviceIds: ["interior", "exterior"],
  date: "2026-12-20",
  // 09:00 in Brussels (winter time), exactly as the availability API offers it.
  slotStart: "2026-12-20T08:00:00.000Z",
  slotDuration: 120,
  customer: {
    firstName: "Alex",
    lastName: "Voorbeeld",
    email: "alex@example.be",
    phone: "0470 00 00 00",
    notes: "",
  },
};

describe("booking wizard: location and travel zones", () => {
  it("offers exactly the two locations and six compact steps", () => {
    expect(bookingSteps.map((s) => s.label)).toEqual([
      "Locatie",
      "Voertuig",
      "Behandeling",
      "Moment",
      "Gegevens",
      "Overzicht",
    ]);
    expect(stepErrors(model, emptyDraft, 0, TODAY).location).toBeTruthy();
    expect(stepErrors(model, { ...emptyDraft, location: "Detailcenter" }, 0, TODAY)).toEqual({});
  });

  it("requires a valid postcode on location, but no address at the Detailcenter", () => {
    const onSite = { ...emptyDraft, location: "Op locatie" as const };
    expect(stepErrors(model, onSite, 0, TODAY).postcode).toContain("postcode");
    expect(stepErrors(model, { ...onSite, postcode: "91" }, 0, TODAY).postcode).toBeTruthy();
    expect(stepErrors(model, { ...onSite, postcode: "9100" }, 0, TODAY)).toEqual({});
    expect(
      stepErrors(model, { ...emptyDraft, location: "Detailcenter", postcode: "" }, 0, TODAY),
    ).toEqual({});
  });

  it("blocks postcodes outside the five zones instead of charging nothing", () => {
    const errors = stepErrors(
      model,
      { ...emptyDraft, location: "Op locatie", postcode: "3500" },
      0,
      TODAY,
    );
    expect(errors.postcode).toContain("buiten onze vaste zones");
  });

  it.each([
    ["9100", "local", 0],
    ["9160", "waasland", 15],
    ["2000", "cities", 30],
    ["9000", "cities", 30],
    ["9300", "cities", 30],
    ["2800", "cities", 30],
    ["1000", "central", 45],
    ["3000", "central", 45],
    ["8000", "coast", 60],
    ["8400", "coast", 60],
  ] as const)("postcode %s is zone %s with a %i euro travel fee", (postcode, zone, fee) => {
    expect(suggestZone(postcode)).toBe(zone);
    const quote = quoteForDraft(model, { ...complete, postcode });
    expect(quote?.travelFee).toBe(fee);
    expect(quote?.zone?.id).toBe(zone);
  });

  it("uses the same zone as every regional page (one zone calculation)", () => {
    for (const region of regions) {
      if (!region.zone) continue;
      expect(
        quoteForDraft(model, { ...complete, postcode: region.postcode })?.zone?.id,
        region.slug,
      ).toBe(region.zone);
    }
  });

  it("never charges travel at the Detailcenter", () => {
    const quote = quoteForDraft(model, { ...complete, location: "Detailcenter", postcode: "8400" });
    expect(quote?.travelFee).toBe(0);
    expect(quote?.minimum.applies).toBe(false);
    expect(plain(travelLabel(model, { ...complete, location: "Detailcenter" }, quote))).toBe(
      "Geen verplaatsing",
    );
  });

  it("shows the applied zone and fee in plain words", () => {
    expect(
      plain(
        travelLabel(
          model,
          { ...complete, postcode: "8400" },
          quoteForDraft(model, { ...complete, postcode: "8400" }),
        ),
      ),
    ).toBe("Kust, Brugge, Knokke-Heist en Oostende · + € 60");
    expect(
      plain(
        travelLabel(
          model,
          { ...complete, postcode: "9100" },
          quoteForDraft(model, { ...complete, postcode: "9100" }),
        ),
      ),
    ).toContain("geen toeslag");
    expect(zones.map((z) => z.fee)).toEqual([0, 15, 30, 45, 60]);
  });
});

describe("booking wizard: vehicles", () => {
  it("uses the existing vehicle categories with a hint for each", () => {
    expect(vehicles.map((v) => v.id)).toEqual(["compact", "suv", "large", "camper"]);
    for (const v of vehicles) expect(vehicleHints[v.id]?.length).toBeGreaterThan(10);
    expect(
      stepErrors(model, { ...emptyDraft, location: "Detailcenter" }, 1, TODAY).vehicle,
    ).toBeTruthy();
    expect(stepErrors(model, { ...emptyDraft, vehicle: "large" }, 1, TODAY)).toEqual({});
  });

  it.each([
    ["compact", 149, 165],
    ["suv", 179, 199],
    ["large", 209, 229],
  ] as const)("interior price for %s follows the board (%i / %i)", (vehicle, center, onSite) => {
    expect(bookingQuote(["interior"], vehicle, "Detailcenter", "").total).toBe(center);
    expect(bookingQuote(["interior"], vehicle, "Op locatie", "local").total).toBe(onSite);
  });

  it("treats caravans and mobilhomes as on request, without a total", () => {
    const quote = bookingQuote(["interior", "exterior"], "camper", "Detailcenter", "");
    expect(quote.kind).toBe("on-request");
    expect(quote.total).toBeNull();
    expect(totalLabel(quote)).toBe("Op aanvraag");
  });
});

describe("booking wizard: price calculation", () => {
  it("adds board prices and the travel fee without scaling or rounding", () => {
    const quote = bookingQuote(["interior", "exterior"], "suv", "Op locatie", "cities");
    expect(quote.servicesSubtotal).toBe(199 + 89);
    expect(quote.travelFee).toBe(30);
    expect(quote.total).toBe(318);
    expect(quote.kind).toBe("exact");
    expect(plain(totalLabel(quote))).toBe("€ 318");
  });

  it("marks from-prices as an indication", () => {
    const quote = bookingQuote(["polish-1"], "compact", "Detailcenter", "");
    expect(quote.kind).toBe("from");
    expect(plain(totalLabel(quote))).toBe("Vanaf € 299");
    expect(plain(linePrice({ service: service("polish-1"), price: 299 }))).toBe("Vanaf € 299");
  });

  it("gives no exact total for on-request services", () => {
    const quote = bookingQuote(["interior", "residue"], "compact", "Detailcenter", "");
    expect(quote.kind).toBe("on-request");
    expect(quote.total).toBeNull();
    expect(linePrice({ service: service("residue"), price: null })).toBe("Op aanvraag");
  });

  it("does not show a total on location before the zone is known", () => {
    const quote = bookingQuote(["interior"], "compact", "Op locatie", "");
    expect(quote.kind).toBe("zone-missing");
    expect(quote.total).toBeNull();
    expect(quote.travelFee).toBeNull();
  });

  it("starts empty", () => {
    expect(bookingQuote([], "compact", "Detailcenter", "").kind).toBe("empty");
    expect(totalLabel(null)).toBe("Nog geen behandeling gekozen");
  });
});

describe("booking wizard: €150 minimum on location", () => {
  it("is 150 and excludes the travel fee", () => {
    expect(ON_LOCATION_MINIMUM).toBe(150);
    const quote = bookingQuote(["exterior"], "compact", "Op locatie", "coast");
    expect(quote.servicesSubtotal).toBe(89);
    expect(quote.total).toBe(149);
    expect(quote.minimum).toEqual({ applies: true, met: false, shortfall: 61 });
  });

  it("blocks the service step below the minimum and passes at or above it", () => {
    const below = { ...complete, serviceIds: ["exterior"] };
    expect(stepErrors(model, below, 2, TODAY).services).toContain("€150");
    expect(stepErrors(model, { ...complete, serviceIds: ["interior"] }, 2, TODAY)).toEqual({});
  });

  it("does not apply at the Detailcenter", () => {
    expect(
      stepErrors(model, { ...complete, location: "Detailcenter", serviceIds: ["glass"] }, 2, TODAY),
    ).toEqual({});
  });

  it("cannot be judged for on-request work and is then confirmed personally", () => {
    expect(
      bookingQuote(["interior", "residue"], "compact", "Op locatie", "local").minimum.met,
    ).toBeNull();
  });
});

describe("booking wizard: extras, coating and invalid combinations", () => {
  it("disables extras on location until a main treatment is chosen", () => {
    expect(selectionBlock(service("seats"), [], "Op locatie", null)).toContain("alleen samen");
    expect(selectionBlock(service("seats"), ["interior"], "Op locatie", null)).toBeNull();
    expect(selectionBlock(service("seats"), [], "Detailcenter", null)).toBeNull();
  });

  it("drops on-location extras once the last main treatment is removed", () => {
    expect(allowedSelection(["seats", "odour"], "Op locatie", null)).toEqual([]);
    expect(allowedSelection(["interior", "seats"], "Op locatie", null)).toEqual([
      "interior",
      "seats",
    ]);
    expect(allowedSelection(["seats"], "Detailcenter", null)).toEqual(["seats"]);
  });

  it("rejects an extras-only request on location", () => {
    const errors = stepErrors(model, { ...complete, serviceIds: ["seats", "odour"] }, 2, TODAY);
    expect(errors.services).toContain("alleen samen");
  });

  it("allows coating on location only with a covered, dust-free garage", () => {
    for (const coating of services.filter((s) => s.coating)) {
      expect(selectionBlock(coating, ["interior"], "Op locatie", false)).toContain(
        "stofvrije garage",
      );
      expect(selectionBlock(coating, ["interior"], "Op locatie", true)).toBeNull();
      expect(selectionBlock(coating, [], "Detailcenter", false)).toBeNull();
    }
    expect(allowedSelection(["interior", "polish-2-coat", "wheels"], "Op locatie", false)).toEqual([
      "interior",
    ]);
  });

  it("asks about the garage when coating is chosen on location", () => {
    const withCoating = { ...complete, serviceIds: ["polish-1-coat"], garage: null };
    const errors = stepErrors(model, withCoating, 2, TODAY);
    expect(errors.garage).toContain("garage");
    expect(stepErrors(model, { ...withCoating, garage: true }, 2, TODAY)).toEqual({});
    expect(stepErrors(model, { ...complete, garage: null }, 2, TODAY).garage).toBeUndefined();
  });

  it("requires at least one treatment and a known location and vehicle", () => {
    expect(stepErrors(model, { ...complete, serviceIds: [] }, 2, TODAY).services).toContain(
      "minstens één",
    );
    expect(stepErrors(model, { ...complete, vehicle: "" }, 2, TODAY).services).toContain(
      "locatie en het voertuig",
    );
  });

  it("ignores unknown service ids from a tampered draft", () => {
    expect(allowedSelection(["interior", "free-gold-coating"], "Detailcenter", null)).toEqual([
      "interior",
    ]);
  });
});

describe("booking wizard: durations are never invented", () => {
  it("leaves every duration unset", () => {
    expect(serviceDurations).toEqual({});
    for (const s of services) {
      expect(s.durationMinutes).toBeNull();
      for (const v of vehicles) {
        expect(durationFor(s.id, v.id)).toBeNull();
        expect(durationFor(s.id, v.id, undefined, "Op locatie")).toBeNull();
      }
    }
    expect(
      totalDuration(["interior", "exterior"], "compact", undefined, "Detailcenter"),
    ).toBeNull();
  });

  it("states the duration only as the API calculated it, never a local guess", () => {
    const fields = Object.fromEntries(requestFields(model, complete, center));
    expect(fields["Behandelingsduur"]).toBe("120 minuten");
    const none = Object.fromEntries(
      requestFields(model, { ...complete, slotStart: "", slotDuration: null }, center),
    );
    expect(none["Behandelingsduur"]).toBe("");
  });

  it("supports per-vehicle and per-location durations once configured", () => {
    const table = { interior: { suv: { Detailcenter: 200, "Op locatie": 230 } } };
    expect(totalDuration(["interior"], "suv", table, "Op locatie")).toBe(230);
    expect(totalDuration(["interior"], "compact", table, "Op locatie")).toBeNull();
  });
});

describe("booking wizard: date and start time (F4.16)", () => {
  it("needs a start time chosen from the API's answer", () => {
    expect(stepErrors(model, complete, 3, TODAY)).toEqual({});
    expect(stepErrors(model, { ...complete, slotStart: "" }, 3, TODAY).slot).toMatch(
      /beschikbaar startuur/,
    );
  });

  it("refuses a chosen time the current answer no longer offers", () => {
    expect(stepErrors(model, complete, 3, TODAY, () => true)).toEqual({});
    expect(stepErrors(model, complete, 3, TODAY, () => false).slot).toMatch(
      /niet meer beschikbaar/,
    );
  });

  it("a changed treatment, vehicle or place drops the chosen date and time; contact data stays", () => {
    for (const patch of [
      { serviceIds: ["interior"] },
      { vehicle: "compact" as const },
      { location: "Detailcenter" as const },
      { postcode: "9100" },
      { garage: true },
    ]) {
      const next = withChange(complete, patch);
      expect(next.slotStart, JSON.stringify(patch)).toBe("");
      expect(next.date).toBe("");
      expect(next.slotDuration).toBeNull();
      expect(next.customer).toEqual(complete.customer);
    }
    const notes = withChange(complete, {
      customer: { ...complete.customer, notes: "Hondenharen" },
    });
    expect(notes.slotStart).toBe(complete.slotStart);
  });
});

describe("booking wizard: customer details", () => {
  it("validates every required field with its own message", () => {
    const errors = stepErrors(
      model,
      { ...complete, customer: { ...emptyDraft.customer } },
      4,
      TODAY,
    );
    expect(errors).toMatchObject({
      firstName: "Vul je voornaam in.",
      lastName: "Vul je familienaam in.",
      email: "Vul je e-mailadres in.",
      phone: "Vul je telefoonnummer in.",
    });
    expect(errors.notes).toBeUndefined();
  });

  it("rejects malformed e-mail and phone numbers and overly long notes", () => {
    const base = complete.customer;
    expect(bookingCustomerSchema.safeParse({ ...base, email: "alex@" }).success).toBe(false);
    expect(bookingCustomerSchema.safeParse({ ...base, phone: "12" }).success).toBe(false);
    expect(bookingCustomerSchema.safeParse({ ...base, phone: "bel me" }).success).toBe(false);
    expect(bookingCustomerSchema.safeParse({ ...base, notes: "x".repeat(1001) }).success).toBe(
      false,
    );
    expect(bookingCustomerSchema.safeParse(base).success).toBe(true);
  });

  it("prefills empty fields from a signed-in profile without overwriting typed values", () => {
    const typed = { ...emptyDraft.customer, firstName: "Sam" };
    expect(prefillCustomer(typed, { firstName: "Alex", email: "alex@example.be" })).toEqual({
      ...typed,
      email: "alex@example.be",
    });
    expect(prefillCustomer(typed, undefined)).toBe(typed);
  });
});

describe("booking wizard: incomplete requests and stored drafts", () => {
  it("points to the first incomplete step", () => {
    expect(firstIncompleteStep(model, emptyDraft, TODAY)).toBe(0);
    expect(firstIncompleteStep(model, { ...complete, slotStart: "" }, TODAY)).toBe(3);
    expect(
      firstIncompleteStep(
        model,
        { ...complete, customer: { ...complete.customer, email: "" } },
        TODAY,
      ),
    ).toBe(4);
    expect(firstIncompleteStep(model, complete, TODAY)).toBe(-1);
  });

  it("restores only valid values from sessionStorage", () => {
    expect(restoreDraft(null)).toEqual(emptyDraft);
    expect(restoreDraft("{not json")).toEqual(emptyDraft);
    const vehicleIds = vehicles.map((v) => v.id);
    expect(restoreDraft(JSON.stringify(complete), vehicleIds)).toEqual(complete);
    const tampered = restoreDraft(
      JSON.stringify({
        location: "Maan",
        vehicle: "tank",
        postcode: "90a00",
        slotStart: "nooit",
        slotDuration: -5,
        garage: "ja",
      }),
      vehicleIds,
    );
    expect(tampered).toMatchObject({
      location: "",
      vehicle: "",
      postcode: "9000",
      slotStart: "",
      slotDuration: null,
      garage: null,
    });
    // Without the live list only well-formed slugs survive; step 1 then checks the catalogue.
    expect(restoreDraft(JSON.stringify({ vehicle: "<script>" })).vehicle).toBe("");
    expect(stepErrors(model, { ...complete, vehicle: "tank" }, 1, TODAY).vehicle).toMatch(
      /niet meer beschikbaar/,
    );
  });
});

describe("booking wizard: request summary", () => {
  it("summarises every part of the request, the start time marked as not confirmed", () => {
    const fields = Object.fromEntries(requestFields(model, complete, center));
    expect(fields["Locatie"]).toBe("Op locatie · Voorbeeldstraat 1, 9000 Gent");
    expect(fields["Voertuig"]).toBe("SUV / crossover");
    expect(plain(fields["Behandelingen"])).toBe(
      "Diep clean interieur (€ 199); Diep clean exterieur (€ 89)",
    );
    expect(plain(fields["Verplaatsing"])).toContain("+ € 30");
    expect(plain(fields["Prijsindicatie (incl. btw)"])).toBe("€ 318");
    expect(fields["Gekozen startuur (nog niet bevestigd)"]).toBe(
      "zondag 20 december 2026, 09:00–11:00",
    );
    expect(fields["Naam"]).toBe("Alex Voorbeeld");
  });

  it("labels the Detailcenter with its address", () => {
    expect(locationLabel({ ...complete, location: "Detailcenter" }, center)).toBe(
      "Detailcenter · Raapstraat 34, 9100 Sint-Niklaas",
    );
  });
});
