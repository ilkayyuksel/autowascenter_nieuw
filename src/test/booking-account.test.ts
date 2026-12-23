import { describe, expect, it } from "vitest";
import {
  applyProfile,
  emptyDraft,
  overwriteWithProfile,
  profilePrefill,
  restoreStoredDraft,
  serializeDraft,
  usesServiceAddress,
  type BookingDraft,
  type BookingProfile,
} from "@/lib/booking-request";

/** F4.12: pure rules of the wizard on the customer profile (prefill, overwrite, drafts per user). */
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
  box: "2",
  postcode: "9000",
  city: "Gent",
  country: "BE",
};

function profile(overrides: Partial<BookingProfile> = {}): BookingProfile {
  return {
    firstName: "Lien",
    lastName: "Peeters",
    email: "lien@example.be",
    phone: "0470 12 34 56",
    accountType: "individual",
    onboardingCompleted: true,
    company: null,
    companyActive: false,
    billingAddress: billing,
    serviceAddress: service,
    missing: [],
    ...overrides,
  };
}

const draft = (patch: Partial<BookingDraft> = {}): BookingDraft => ({ ...emptyDraft, ...patch });

describe("profile prefill", () => {
  it("takes contact details and the default service address, never the billing address", () => {
    const prefill = profilePrefill(profile());
    expect(prefill.customer).toEqual({
      firstName: "Lien",
      lastName: "Peeters",
      email: "lien@example.be",
      phone: "0470 12 34 56",
    });
    expect(prefill.address).toEqual({
      postcode: "9000",
      street: "Werfstraat 8 bus 2",
      city: "Gent",
    });
    const withoutService = profilePrefill(profile({ serviceAddress: null }));
    expect(withoutService.address).toBeNull();
    expect(JSON.stringify(withoutService)).not.toContain("Facturatiestraat");
  });

  it("uses no foreign service address (the wizard quotes Belgian postcodes only)", () => {
    const foreign = profilePrefill(
      profile({ serviceAddress: { ...service, country: "NL", postcode: "4511AB" } }),
    );
    expect(foreign.address).toBeNull();
  });

  it("an empty profile fills nothing but the account e-mail", () => {
    const empty = profile({
      firstName: null,
      lastName: null,
      phone: null,
      accountType: null,
      onboardingCompleted: false,
      billingAddress: null,
      serviceAddress: null,
    });
    const next = applyProfile(draft(), profilePrefill(empty));
    expect(next.customer).toEqual({ ...emptyDraft.customer, email: "lien@example.be" });
    expect(next.postcode).toBe("");
  });

  it("fills only empty fields: typed and restored values stay", () => {
    const typed = draft({
      customer: {
        firstName: "Eigen",
        lastName: "",
        email: "getypt@example.be",
        phone: "0499 00 00 00",
        notes: "Let op",
      },
    });
    const next = applyProfile(typed, profilePrefill(profile()));
    expect(next.customer.firstName).toBe("Eigen");
    expect(next.customer.phone).toBe("0499 00 00 00");
    expect(next.customer.notes).toBe("Let op");
    expect(next.customer.lastName).toBe("Peeters");
    // The e-mail address is the account's own: the API stores that one for a signed-in booker.
    expect(next.customer.email).toBe("lien@example.be");
  });

  it("proposes the service address only when no address was entered", () => {
    const prefill = profilePrefill(profile());
    expect(applyProfile(draft(), prefill)).toMatchObject({
      postcode: "9000",
      street: "Werfstraat 8 bus 2",
      city: "Gent",
    });
    const own = applyProfile(draft({ postcode: "9050" }), prefill);
    expect(own).toMatchObject({ postcode: "9050", street: "", city: "" });
    expect(usesServiceAddress(applyProfile(draft(), prefill), prefill)).toBe(true);
    expect(usesServiceAddress(own, prefill)).toBe(false);
  });

  it("takes a changed profile over only on request, contact details and service address", () => {
    const changed = profilePrefill(profile({ phone: "0471 11 11 11" }));
    const current = draft({
      postcode: "9050",
      customer: {
        firstName: "Eigen",
        lastName: "X",
        email: "lien@example.be",
        phone: "0499",
        notes: "n",
      },
    });
    const next = overwriteWithProfile(current, changed);
    expect(next.customer).toEqual({
      firstName: "Lien",
      lastName: "Peeters",
      email: "lien@example.be",
      phone: "0471 11 11 11",
      notes: "n",
    });
    expect(next.postcode).toBe("9000");
  });
});

describe("drafts per user", () => {
  const withData = draft({
    location: "Detailcenter",
    serviceIds: ["interior"],
    customer: {
      firstName: "Anna",
      lastName: "A",
      email: "anna@example.be",
      phone: "0470",
      notes: "",
    },
  });

  it("restores the user's own draft", () => {
    const stored = serializeDraft(withData, "user_a");
    const result = restoreStoredDraft(stored, "user_a");
    expect(result).toMatchObject({ restored: true, discarded: false });
    expect(result.draft.customer.firstName).toBe("Anna");
  });

  it("never gives one account's draft to another account or to a guest", () => {
    const stored = serializeDraft(withData, "user_a");
    for (const visitor of ["user_b", null]) {
      const result = restoreStoredDraft(stored, visitor);
      expect(result).toMatchObject({ restored: false, discarded: true });
      expect(result.draft).toEqual(emptyDraft);
    }
  });

  it("keeps a guest draft when the guest signs in (also one stored before F4.12)", () => {
    expect(restoreStoredDraft(serializeDraft(withData, null), "user_a").draft.serviceIds).toEqual([
      "interior",
    ]);
    const legacy = JSON.stringify(withData);
    const result = restoreStoredDraft(legacy, "user_a");
    expect(result.restored).toBe(true);
    expect(result.draft.customer.firstName).toBe("Anna");
  });

  it("drops corrupt storage", () => {
    expect(restoreStoredDraft("{", null)).toMatchObject({ restored: false, discarded: true });
    expect(restoreStoredDraft(null, null)).toMatchObject({ restored: false, discarded: false });
  });
});
