/**
 * Request schemas of /api/v1/me (F3.1). Strict: an e-mail address, Clerk id, customer id, role or
 * staff flag in the body is rejected, never ignored. The content of the names and the phone number
 * is validated afterwards with the website's schema (services/customer-account.service.ts).
 */
import { z } from "zod";

export const profilePatchInput = z
  .object({
    firstName: z.string().max(200).optional(),
    lastName: z.string().max(200).optional(),
    phone: z.string().max(200).nullable().optional(),
    /** The `version` from GET /me: a stale update gets 409 VERSION_CONFLICT. */
    expectedVersion: z.number().int().min(1),
  })
  .strict();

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
