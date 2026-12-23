import { describe, expect, it } from "vitest";

import {
  addressSchema,
  belgianCompanyDigits,
  companySchema,
  normalizeVatNumber,
  onboardingSchema,
  profileUpdateSchema,
} from "@/lib/demo-validation";

/** F4.10: the profile rules the website and the API share (syntax only, no VIES). */
describe("VAT and enterprise numbers", () => {
  it.each([
    ["BE0403170701", "BE0403170701"],
    ["BE 0403.170.701", "BE0403170701"],
    ["be0403-170-701", "BE0403170701"],
    ["0403.170.701", "BE0403170701"],
    ["403170701", "BE0403170701"],
    ["NL123456789B01", "NL123456789B01"],
  ])("normalises %s", (input, expected) => expect(normalizeVatNumber(input)).toBe(expected));

  it.each(["BE0403170702", "BE2403170701", "BE04031707", "US123456789", "ABC", ""])(
    "rejects %s",
    (input) => expect(normalizeVatNumber(input)).toBeNull(),
  );

  it("checks the Belgian mod-97 check digits for the enterprise number", () => {
    expect(belgianCompanyDigits("0403.170.701")).toBe("0403170701");
    expect(belgianCompanyDigits("0403.170.702")).toBeNull();
  });
});

describe("address", () => {
  const base = { street: "Kerkstraat", houseNumber: "12A", postcode: "9100", city: "Sint-Niklaas" };
  it("defaults to Belgium and stores an empty box as null", () => {
    expect(addressSchema.parse({ ...base, box: "" })).toEqual({
      ...base,
      box: null,
      country: "BE",
    });
  });
  it("validates the postcode per country and normalises a Dutch one", () => {
    expect(addressSchema.safeParse({ ...base, postcode: "0100" }).success).toBe(false);
    expect(addressSchema.parse({ ...base, postcode: "1234ab", country: "NL" }).postcode).toBe(
      "1234 AB",
    );
    expect(addressSchema.safeParse({ ...base, postcode: "75001", country: "FR" }).success).toBe(
      true,
    );
    expect(addressSchema.safeParse({ ...base, country: "US" }).success).toBe(false);
  });
  it("needs street, house number, postcode and city; no free text field", () => {
    expect(addressSchema.safeParse({ street: "Kerkstraat 12, 9100 Sint-Niklaas" }).success).toBe(
      false,
    );
    expect(addressSchema.safeParse({ ...base, houseNumber: "twaalf" }).success).toBe(false);
    expect(addressSchema.safeParse({ ...base, extra: "x" }).success).toBe(false);
  });
});

describe("onboarding and profile", () => {
  const person = { firstName: "Lien", lastName: "Peeters", phone: "0470 12 34 56" };
  it("requires names, gsm and account type; a business also its company name", () => {
    expect(onboardingSchema.safeParse({ ...person, accountType: "individual" }).success).toBe(true);
    expect(onboardingSchema.safeParse({ ...person }).success).toBe(false);
    expect(onboardingSchema.safeParse({ ...person, phone: "" }).success).toBe(false);
    expect(onboardingSchema.safeParse({ ...person, accountType: "business" }).success).toBe(false);
    expect(
      onboardingSchema.safeParse({
        ...person,
        accountType: "business",
        company: { companyName: "Glans BV" },
      }).success,
    ).toBe(true);
  });
  it("accepts no role, e-mail or customer id", () => {
    for (const extra of [{ role: "owner" }, { email: "x@example.be" }, { customerId: "x" }])
      expect(
        onboardingSchema.safeParse({ ...person, accountType: "individual", ...extra }).success,
      ).toBe(false);
    expect(profileUpdateSchema.safeParse({ role: "owner" }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ accountType: "admin" }).success).toBe(false);
  });
  it("normalises the company fields", () => {
    expect(
      companySchema.parse({
        companyName: " Glans BV ",
        vatNumber: "0403.170.701",
        billingEmail: " Facturen@Glans.BE ",
      }),
    ).toEqual({
      companyName: "Glans BV",
      vatNumber: "BE0403170701",
      enterpriseNumber: null,
      billingEmail: "facturen@glans.be",
    });
    expect(companySchema.safeParse({ companyName: "X", billingEmail: "geen-mail" }).success).toBe(
      false,
    );
  });
});
