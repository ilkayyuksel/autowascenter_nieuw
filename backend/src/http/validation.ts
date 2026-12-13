import type { z } from "zod";
import { ApiError, issueFields } from "./errors.ts";

/** Parses untrusted input; a failure becomes 400 VALIDATION_ERROR with per-field messages. */
export function parseInput<S extends z.ZodType>(
  schema: S,
  input: unknown,
  code = "VALIDATION_ERROR",
): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ApiError(400, code, "Controleer de ingevulde gegevens.", {
      fields: issueFields(result.error.issues),
    });
  }
  return result.data;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The Idempotency-Key header: required, a UUID. */
export function idempotencyKey(headers: Record<string, string | string[] | undefined>): string {
  const value = headers["idempotency-key"];
  const key = Array.isArray(value) ? value[0] : value;
  if (!key || !uuid.test(key.trim())) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      "Een geldige Idempotency-Key (UUID) is verplicht.",
      {
        fields: { "Idempotency-Key": "Stuur een UUID in de header Idempotency-Key." },
      },
    );
  }
  return key.trim().toLowerCase();
}

/** True when a honeypot field holds anything; such requests are accepted silently and not stored. */
export function honeypotTriggered(body: unknown, field = "website"): boolean {
  if (!body || typeof body !== "object") return false;
  const value = (body as Record<string, unknown>)[field];
  return value !== undefined && value !== null && value !== "";
}
