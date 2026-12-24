/**
 * Request schemas of the public API. All objects are strict: unknown fields such as totalCents,
 * customerId, status or role are rejected instead of ignored. Contact and form fields are
 * validated afterwards with the website's own schemas (src/lib/demo-validation.ts, commercial.ts).
 */
import { z } from "zod";
import { locationTypes } from "../../../packages/domain/src/index.ts";
import { formNames } from "../http/abuse.ts";

export const slug = z.string().regex(/^[a-z0-9-]{2,40}$/, "Ongeldige code.");
export const postcode = z
  .string()
  .regex(/^\d{4}$/, "Vul een Belgische postcode van vier cijfers in.");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Vul een datum in als JJJJ-MM-DD.");
const location = z.enum(locationTypes, "Kies Detailcenter of op locatie.");

export const quoteInput = z
  .object({
    location,
    postcode: postcode.optional(),
    vehicle: slug,
    services: z.array(slug).min(1, "Kies minstens één behandeling.").max(20),
    coveredGarage: z.boolean().nullable().default(null),
  })
  .strict();
export type QuoteInput = z.infer<typeof quoteInput>;

export const bookingRequestInput = z
  .object({
    location,
    address: z
      .object({
        postcode,
        street: z.string().trim().max(120, "Gebruik maximaal 120 tekens.").optional(),
        city: z.string().trim().max(80, "Gebruik maximaal 80 tekens.").optional(),
      })
      .strict()
      .optional(),
    coveredGarage: z.boolean().nullable().default(null),
    vehicle: z
      .object({
        category: slug,
        makeModel: z.string().trim().max(100, "Gebruik maximaal 100 tekens.").optional(),
      })
      .strict(),
    services: z.array(slug).min(1, "Kies minstens één behandeling.").max(20),
    /**
     * F4.16: the start time chosen from GET /availability. The server checks it again, recalculates
     * the duration and reserves the slot atomically; a taken slot gives 409 SLOT_UNAVAILABLE.
     */
    slot: z
      .object({
        startAt: z.iso.datetime({ offset: true, message: "Kies een beschikbaar startuur." }),
      })
      .strict(),
    /** Shape only; the content is validated with bookingCustomerSchema from the website. */
    customer: z
      .object({ firstName: z.string(), lastName: z.string(), email: z.string(), phone: z.string() })
      .strict(),
    notes: z.string().max(1000, "Gebruik maximaal 1000 tekens.").optional(),
    /** The total the customer saw: compared, never used. null when the indication had no total. */
    expectedTotalCents: z.number().int().nonnegative().nullable(),
    /** Honeypot; handled before validation. */
    website: z.string().max(0).optional(),
    /** Signed start token from POST /form-tokens (minimum fill time, F2.4). */
    formToken: z.string().max(512).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.location === "on_site" && !value.address) {
      ctx.addIssue({
        code: "custom",
        path: ["address", "postcode"],
        message: "Vul je postcode in.",
      });
    }
  });
export type BookingRequestInput = z.infer<typeof bookingRequestInput>;

const csvSlugs = z
  .string()
  .max(1000)
  .transform((value) => value.split(",").filter(Boolean))
  .pipe(z.array(slug).min(1, "Kies minstens één behandeling.").max(20));

/**
 * GET /availability (F4.16): the same selection as a booking request, as query parameters
 * (`services` comma-separated), plus a range of calendar dates in the business time zone.
 */
export const availabilityQuery = z
  .object({
    services: csvSlugs,
    vehicle: slug,
    location,
    postcode: postcode.optional(),
    coveredGarage: z.enum(["true", "false"]).optional(),
    from: isoDate,
    to: isoDate,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.location === "on_site" && !value.postcode)
      ctx.addIssue({ code: "custom", path: ["postcode"], message: "Vul je postcode in." });
  });
export type AvailabilityQuery = z.infer<typeof availabilityQuery>;

/**
 * F4.17: the same question as GET /availability, as a JSON body so that an on-site service
 * address (street with number, city) never appears in a URL or an access log. The address only
 * lets a signed-in customer's own appointments at the same address count as the same place.
 */
export const availabilitySearch = z
  .object({
    services: z.array(slug).min(1, "Kies minstens één behandeling.").max(20),
    vehicle: slug,
    location,
    postcode: postcode.optional(),
    address: z
      .object({
        street: z.string().trim().max(120, "Gebruik maximaal 120 tekens.").optional(),
        city: z.string().trim().max(80, "Gebruik maximaal 80 tekens.").optional(),
      })
      .strict()
      .optional(),
    coveredGarage: z.boolean().nullable().default(null),
    from: isoDate,
    to: isoDate,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.location === "on_site" && !value.postcode)
      ctx.addIssue({ code: "custom", path: ["postcode"], message: "Vul je postcode in." });
  });
export type AvailabilitySearch = z.infer<typeof availabilitySearch>;

export const pricesQuery = z
  .object({ vehicle: slug.optional(), location: location.optional() })
  .strict();

export const servicesQuery = z.object({ category: slug.optional() }).strict();

export const postcodeQuery = z.object({ postcode }).strict();

/** Gift card amounts are cents; the website form's euro rules are applied to the converted value. */
export const giftCardInput = z
  .object({
    amountCents: z
      .number()
      .int("Gebruik een bedrag in hele cent.")
      .positive()
      .max(100000, "Maximaal € 1.000."),
    recipient: z.string(),
    sender: z.string(),
    email: z.string(),
    message: z.string().default(""),
    phone: z.string().optional(),
  })
  .strict();

export const formTokenInput = z.object({ form: z.enum(formNames, "Onbekend formulier.") }).strict();
