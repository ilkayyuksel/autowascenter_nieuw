/**
 * API error model: `{ error: { code, message, fields?, ... } }`. Codes are stable English
 * identifiers; messages are Dutch and safe to show to end users. Internal details (SQL,
 * stack traces, connection strings) never reach a response.
 */
import type { SelectionViolation } from "../../../packages/domain/src/index.ts";
import { DomainError, sqlState } from "../repositories/errors.ts";

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly fields: Record<string, string> | undefined;
  readonly extra: Record<string, unknown> | undefined;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    options: { fields?: Record<string, string>; extra?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
    this.fields = options.fields;
    this.extra = options.extra;
  }
}

export interface ApiViolation {
  code: string;
  /** The rule in packages/domain that produced this violation. */
  rule: SelectionViolation["code"];
  message: string;
  services?: string[];
  shortfallCents?: number;
  minimumCents?: number;
}

const euros = (cents: number) => String(cents / 100).replace(".", ",");

/** Domain violations as API codes with the same Dutch wording as the website. */
export function toApiViolation(
  violation: SelectionViolation,
  postcodeGiven: boolean,
): ApiViolation {
  switch (violation.code) {
    case "no_services":
      return {
        code: "VALIDATION_ERROR",
        rule: violation.code,
        message: "Kies minstens één exclusieve dienst.",
      };
    case "not_offered":
      return {
        code: "SERVICE_NOT_OFFERED",
        rule: violation.code,
        message: "Deze behandeling wordt niet aangeboden voor dit voertuig of op deze locatie.",
        services: violation.services,
      };
    case "exclusive_group_conflict":
      return {
        code: "INVALID_SERVICE_COMBINATION",
        rule: violation.code,
        message: "Kies maximaal één polijstbehandeling.",
        services: violation.services,
      };
    case "extra_requires_main_on_site":
      return {
        code: "INVALID_SERVICE_COMBINATION",
        rule: violation.code,
        message:
          "Extra behandelingen op locatie kunnen alleen samen met een andere exclusieve dienst.",
      };
    case "covered_garage_required":
      return {
        code: "INVALID_SERVICE_COMBINATION",
        rule: violation.code,
        message:
          "Coating op locatie vereist een overdekte, stofvrije garage. Bevestig dat deze beschikbaar is.",
        services: violation.services,
      };
    case "on_site_minimum_not_met":
      return {
        code: "MINIMUM_NOT_MET",
        rule: violation.code,
        message: `Minimumopdracht op locatie: €${euros(violation.minimumCents)} aan diensten, exclusief verplaatsing. Voeg nog €${euros(violation.shortfallCents)} aan diensten toe.`,
        minimumCents: violation.minimumCents,
        shortfallCents: violation.shortfallCents,
      };
    case "zone_required":
      return postcodeGiven
        ? {
            code: "OUTSIDE_SERVICE_AREA",
            rule: violation.code,
            message:
              "Voor deze postcode komen we niet op locatie. Kies het Detailcenter of neem contact op.",
          }
        : { code: "POSTCODE_REQUIRED", rule: violation.code, message: "Vul je postcode in." };
  }
}

/** Order in which a rejected request reports its main error code. */
const precedence = [
  "VALIDATION_ERROR",
  "POSTCODE_REQUIRED",
  "OUTSIDE_SERVICE_AREA",
  "SERVICE_NOT_OFFERED",
  "INVALID_SERVICE_COMBINATION",
  "MINIMUM_NOT_MET",
];

const dateFields: Record<string, string> = {
  preferredDate: "preference.date",
  alternativeDate: "preference.alternativeDate",
};

/** Translates repository errors into API errors. Unknown codes become a generic 500. */
export function fromDomainError(error: DomainError): ApiError {
  const details = (error.details ?? {}) as Record<string, unknown>;
  switch (error.code) {
    case "VALIDATION_FAILED":
      return new ApiError(400, "VALIDATION_ERROR", "Controleer de ingevulde gegevens.", {
        fields: issueFields(error.details, "customer"),
      });
    case "UNKNOWN_VEHICLE":
      return new ApiError(400, "VALIDATION_ERROR", "Controleer de ingevulde gegevens.", {
        fields: { "vehicle.category": "Kies een geldige voertuigcategorie." },
      });
    case "OUTSIDE_SERVICE_AREA":
      return new ApiError(
        422,
        "OUTSIDE_SERVICE_AREA",
        "Voor deze postcode komen we niet op locatie. Kies het Detailcenter of neem contact op.",
        { fields: { "address.postcode": "Buiten ons werkgebied." } },
      );
    case "SELECTION_INVALID": {
      const violations = Array.isArray(error.details)
        ? (error.details as SelectionViolation[]).map((v) => toApiViolation(v, true))
        : [];
      const main =
        precedence.find((code) => violations.some((v) => v.code === code)) ??
        "INVALID_SERVICE_COMBINATION";
      const first = violations.find((v) => v.code === main);
      return new ApiError(
        main === "VALIDATION_ERROR" ? 400 : 422,
        main,
        first?.message ?? "Deze keuze is niet mogelijk.",
        {
          extra: { violations },
        },
      );
    }
    case "DATE_INVALID": {
      const field = dateFields[String(details["field"])] ?? "preference.date";
      return new ApiError(400, "VALIDATION_ERROR", "Controleer de ingevulde gegevens.", {
        fields: { [field]: "Vul een geldige datum in." },
      });
    }
    case "DATE_OUT_OF_RANGE":
    case "DATE_CLOSED":
    case "DATE_BLOCKED": {
      const field = dateFields[String(details["field"])] ?? "preference.date";
      const message =
        error.code === "DATE_OUT_OF_RANGE"
          ? "Kies een datum vanaf vandaag en binnen het komende jaar."
          : "Op die dag werken we niet. Kies een andere datum.";
      return new ApiError(422, error.code, message, { fields: { [field]: message } });
    }
    case "IDEMPOTENCY_KEY_REUSED":
    case "IDEMPOTENCY_CONFLICT":
      return new ApiError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "Deze Idempotency-Key werd al gebruikt voor een andere aanvraag. Gebruik een nieuwe sleutel.",
      );
    case "DUPLICATE_REQUEST":
      return new ApiError(
        409,
        "DUPLICATE_REQUEST",
        "Deze aanvraag hebben we enkele minuten geleden al ontvangen.",
        { extra: { reference: details["reference"] } },
      );
    case "PRICE_CHANGED":
      return new ApiError(
        409,
        "PRICE_CHANGED",
        "De prijs is gewijzigd sinds je de indicatie bekeek. Controleer de nieuwe prijs en bevestig opnieuw.",
        {
          extra: {
            expectedTotalCents: details["expectedTotalCents"],
            quote: details["publicQuote"] ?? null,
          },
        },
      );
    case "DURATION_NOT_CONFIGURED":
      return new ApiError(
        422,
        "DURATION_NOT_CONFIGURED",
        "De behandelingsduur is nog niet ingesteld; een definitieve afspraak is nog niet mogelijk.",
        { extra: { problems: error.details } },
      );
    case "NOT_FOUND":
      return new ApiError(404, "NOT_FOUND", "Niet gevonden.");
    case "VERSION_CONFLICT":
      return new ApiError(409, "VERSION_CONFLICT", "Deze gegevens werden intussen gewijzigd.");
    case "INVALID_TRANSITION":
      return new ApiError(409, "INVALID_TRANSITION", "Deze statuswijziging is niet toegestaan.");
    case "SCHEDULE_CONFLICT":
      return new ApiError(
        409,
        "SCHEDULE_CONFLICT",
        "Dit tijdvak overlapt met een andere afspraak.",
      );
    default:
      return new ApiError(500, "INTERNAL_ERROR", "Er ging iets mis. Probeer het later opnieuw.");
  }
}

/** Zod issues as `{ "path.to.field": "message" }`, first message per field. */
export function issueFields(issues: unknown, prefix?: string): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!Array.isArray(issues)) return fields;
  for (const issue of issues as { path?: PropertyKey[]; message?: string }[]) {
    const path = (issue.path ?? []).map(String).join(".");
    const key = prefix && path && path !== "notes" ? `${prefix}.${path}` : path || "body";
    if (!fields[key]) fields[key] = issue.message ?? "Ongeldige waarde.";
  }
  return fields;
}

const connectionErrors = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "ETIMEDOUT",
  "ECONNRESET",
  "EAI_AGAIN",
]);

/** Database errors that mean "not available right now" rather than "bad request". */
export function isDatabaseUnavailable(error: unknown): boolean {
  const state = sqlState(error);
  if (
    state &&
    (state.startsWith("08") || state === "57P01" || state === "57P03" || state === "53300")
  )
    return true;
  for (
    let current = error;
    current && typeof current === "object";
    current = (current as { cause?: unknown }).cause
  ) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && connectionErrors.has(code)) return true;
    const message = (current as { message?: unknown }).message;
    if (
      typeof message === "string" &&
      /Connection terminated|timeout exceeded when trying to connect/i.test(message)
    ) {
      return true;
    }
  }
  return false;
}

/** Generic translation of integrity errors that a handler did not anticipate. */
export function fromDatabaseError(error: unknown): ApiError | null {
  if (isDatabaseUnavailable(error)) {
    return new ApiError(
      503,
      "SERVICE_UNAVAILABLE",
      "De dienst is tijdelijk niet beschikbaar. Probeer het later opnieuw.",
    );
  }
  switch (sqlState(error)) {
    case "23P01":
      return new ApiError(
        409,
        "SCHEDULE_CONFLICT",
        "Dit tijdvak overlapt met een andere afspraak.",
      );
    case "23505":
      return new ApiError(409, "CONFLICT", "Deze gegevens bestaan al.");
    case "23503":
    case "23001":
      return new ApiError(409, "RESOURCE_IN_USE", "Deze gegevens worden nog gebruikt.");
    case "23514":
    case "23502":
    case "22P02":
      return new ApiError(400, "VALIDATION_ERROR", "Controleer de ingevulde gegevens.");
    default:
      return null;
  }
}

export { DomainError };
