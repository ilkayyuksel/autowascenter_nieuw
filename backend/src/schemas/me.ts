/**
 * Request schemas of /api/v1/me (F3.1). Strict: an e-mail address, Clerk id, customer id, role or
 * staff flag in the body is rejected, never ignored. The content of the names and the phone number
 * is validated afterwards with the website's schema (services/customer-account.service.ts).
 */
import { z } from "zod";
import { onboardingSchema, profileUpdateSchema } from "../../../src/lib/demo-validation.ts";

/**
 * PATCH /me (F4.10): names, gsm, account type, company and the default billing and service
 * address, with the `version` from GET /me (a stale update gets 409 VERSION_CONFLICT). The rules
 * are the website's own (src/lib/demo-validation.ts). Strict: an e-mail address, Clerk id,
 * customer id, role or staff flag in the body is rejected, never ignored.
 */
export const profilePatchInput = profileUpdateSchema.extend({
  expectedVersion: z.number().int().min(1),
});

/** POST /me/onboarding (F4.10): completes the registration once; same rules as the website. */
export const onboardingInput = onboardingSchema;

/** POST /me/booking-requests/:reference/cancel (F4.9): the version the customer saw; reason optional. */
export const ownCancelInput = z
  .object({
    expectedVersion: z.number().int().min(1),
    reason: z.string().trim().max(500, "Gebruik maximaal 500 tekens.").optional(),
  })
  .strict();

export const referenceParams = z
  .object({ reference: z.string().regex(/^AW-\d{4}-\d{5,}$/, "Ongeldige referentie.") })
  .strict();
