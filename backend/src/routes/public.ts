import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { honeypotTriggered, idempotencyKey, parseInput } from "../http/validation.ts";
import { ApiError } from "../http/errors.ts";
import type { RateLimits } from "../plugins/rate-limit.ts";
import type { AbuseConfig } from "../config/env.ts";
import { checkFormToken, clientSubject, issueFormToken, type FormName } from "../http/abuse.ts";
import {
  availabilityQuery,
  availabilitySearch,
  bookingRequestInput,
  formTokenInput,
  postcodeQuery,
  pricesQuery,
  quoteInput,
  servicesQuery,
} from "../schemas/public.ts";
import {
  combinationRules,
  etagOf,
  fullCatalog,
  listPrices,
  listServiceCategories,
  listServices,
  listTravelZones,
  listVehicleCategories,
  locations,
  lookupPostcode,
  publicBusiness,
  publicOpeningHours,
} from "../services/catalog.service.ts";
import { calculateQuote } from "../services/quote.service.ts";
import { planningViewer, publicAvailability } from "../services/availability.service.ts";
import { submitBookingRequest } from "../services/booking-requests.service.ts";
import { submitEnquiry, type EnquiryKind } from "../services/enquiries.service.ts";
import { publicGallery, publicMediaFile } from "../services/media.service.ts";
import { mediaParams } from "../schemas/admin.ts";
import type { MediaStorage } from "../media/storage.ts";
import type { IdentityProvider } from "../auth/identity.ts";
import { sendMediaFile } from "./media-file.ts";

/**
 * Cacheable public GET: short public cache plus a weak ETag (304 when unchanged). maxAge 0 means
 * "no-cache": a cache may keep the body but must revalidate it with the ETag on every use.
 */
function cached(request: FastifyRequest, reply: FastifyReply, data: unknown, maxAge = 60) {
  const body = { data };
  const etag = etagOf(body);
  reply.header("cache-control", maxAge === 0 ? "public, no-cache" : `public, max-age=${maxAge}`);
  reply.header("etag", etag);
  if (request.headers["if-none-match"] === etag) return reply.status(304).send();
  return reply.send(body);
}

/** Postcode errors get their own code, so the wizard can point at the postcode field. */
function postcodeAware<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.fields &&
      Object.keys(error.fields).some((f) => f.endsWith("postcode"))
    ) {
      throw new ApiError(
        400,
        "INVALID_POSTCODE",
        "Vul een geldige Belgische postcode van vier cijfers in.",
        {
          fields: error.fields,
        },
      );
    }
    throw error;
  }
}

/** Honeypot hit: answer like a success, store nothing, log without personal data. */
function honeypotResponse(request: FastifyRequest, reply: FastifyReply, kind: string) {
  request.log.info({ kind }, "spam.honeypot");
  return reply
    .status(201)
    .send({ data: { reference: null, message: "Bedankt, we hebben je aanvraag ontvangen." } });
}

/**
 * Minimum fill time (F2.1 §5.2, F2.4): a submission without a valid, old enough start token is
 * logged as suspicious. With FORM_TIMING_ACTION=reject it is refused with 422 instead; the
 * default follows F2.1 ("gelogd en niet geweigerd"). Never personal data in the log line.
 */
function enforceFormTiming(
  request: FastifyRequest,
  abuse: AbuseConfig & { signingSecret: string },
  form: FormName,
  token: unknown,
) {
  const { result, elapsedSeconds } = checkFormToken(abuse.signingSecret, token, form, {
    minFillSeconds: abuse.minFillSeconds,
    maxAgeSeconds: abuse.formTokenMaxAgeSeconds,
  });
  if (result === "ok" || result === "disabled") return;
  request.log.warn({ form, result, elapsedSeconds }, "spam.form_timing");
  if (abuse.timingAction === "reject") {
    throw new ApiError(
      422,
      "FORM_CHECK_FAILED",
      "We konden je formulier niet verwerken. Laad de pagina opnieuw en probeer het nog eens.",
      { extra: { reason: result } },
    );
  }
}

export const publicRoutes =
  (
    limits: RateLimits,
    abuse: AbuseConfig & { signingSecret: string },
    media: MediaStorage | null = null,
    /** F4.12: links a signed-in booker (customer, owner or staff) to their customer record. */
    identity: IdentityProvider | null = null,
  ): FastifyPluginAsync =>
  async (app) => {
    app.addHook("onSend", async (request, reply, payload) => {
      if (request.method !== "GET" && !reply.hasHeader("cache-control"))
        reply.header("cache-control", "no-store");
      return payload;
    });

    // ---- Catalogue -------------------------------------------------------------------------
    // Prices change through the admin: a short browser cache, always revalidated with the ETag.
    app.get("/catalog", async (request, reply) =>
      cached(request, reply, await fullCatalog(app.db), 30),
    );
    app.get("/business", async (request, reply) =>
      cached(request, reply, await publicBusiness(app.db), 120),
    );
    app.get("/vehicle-categories", async (request, reply) =>
      cached(request, reply, await listVehicleCategories(app.db)),
    );
    app.get("/service-categories", async (request, reply) =>
      cached(request, reply, await listServiceCategories(app.db)),
    );
    app.get("/services", async (request, reply) => {
      const query = parseInput(servicesQuery, request.query);
      return cached(request, reply, await listServices(app.db, query.category));
    });
    app.get("/prices", async (request, reply) => {
      const query = parseInput(pricesQuery, request.query);
      return cached(request, reply, await listPrices(app.db, query));
    });
    app.get("/combination-rules", async (request, reply) =>
      cached(request, reply, await combinationRules(app.db)),
    );
    app.get("/locations", async (request, reply) =>
      cached(request, reply, await locations(app.db)),
    );
    app.get("/travel-zones", async (request, reply) =>
      cached(request, reply, await listTravelZones(app.db)),
    );
    app.get("/opening-hours", async (request, reply) =>
      cached(request, reply, await publicOpeningHours(app.db), 120),
    );

    app.get(
      "/travel-zones/lookup",
      { config: { rateLimit: limits.postcodeLookup } },
      async (request, reply) => {
        const query = postcodeAware(() => parseInput(postcodeQuery, request.query));
        reply.header("cache-control", "no-store");
        return { data: await lookupPostcode(app.db, query.postcode) };
      },
    );

    // ---- Price calculation -----------------------------------------------------------------
    app.post("/quotes", { config: { rateLimit: limits.quotes } }, async (request) => {
      const input = postcodeAware(() => parseInput(quoteInput, request.body));
      return { data: await calculateQuote(app.db, input) };
    });

    // ---- Availability (F4.16) ----------------------------------------------------------------
    // Free start times of the one detailing team for a selection. Never cached: a slot can be
    // taken at any moment. Only dates and times leave the server, never anything about bookings.
    app.get(
      "/availability",
      { config: { rateLimit: limits.availability } },
      async (request, reply) => {
        const query = postcodeAware(() => parseInput(availabilityQuery, request.query));
        reply.header("cache-control", "no-store");
        const viewer = await planningViewer(app.db, request.principal);
        return { data: await publicAvailability(app.db, query, new Date(), viewer) };
      },
    );
    // F4.17: the same answer for a JSON body, which may carry the on-site service address (never
    // in a URL). A signed-in customer's own appointments at that address need no travel buffer.
    app.post(
      "/availability",
      { config: { rateLimit: limits.availability } },
      async (request, reply) => {
        const query = postcodeAware(() => parseInput(availabilitySearch, request.body));
        reply.header("cache-control", "no-store");
        const viewer = await planningViewer(app.db, request.principal);
        return { data: await publicAvailability(app.db, query, new Date(), viewer) };
      },
    );

    // ---- Form start tokens (minimum fill time) ----------------------------------------------
    app.post("/form-tokens", { config: { rateLimit: limits.quotes } }, async (request) => {
      const { form } = parseInput(formTokenInput, request.body);
      const issuedAt = new Date();
      return {
        data: {
          form,
          formToken: issueFormToken(abuse.signingSecret, form, issuedAt),
          issuedAt: issuedAt.toISOString(),
          expiresAt: new Date(
            issuedAt.getTime() + abuse.formTokenMaxAgeSeconds * 1000,
          ).toISOString(),
        },
      };
    });

    // ---- Booking requests ------------------------------------------------------------------
    app.post(
      "/booking-requests",
      { config: { rateLimit: limits.bookingRequests } },
      async (request, reply) => {
        if (honeypotTriggered(request.body))
          return honeypotResponse(request, reply, "booking_request");
        const key = idempotencyKey(request.headers);
        const input = postcodeAware(() => parseInput(bookingRequestInput, request.body));
        enforceFormTiming(request, abuse, "booking-request", input.formToken);
        const { created, view } = await submitBookingRequest(app.db, input, {
          principal: request.principal,
          identity,
          requestId: request.id,
          idempotencyKey: key,
          // request.ip honours X-Forwarded-For only from TRUST_PROXY; a client cannot pick it.
          dailyQuota: {
            subject: clientSubject(abuse.signingSecret, request.ip),
            max: abuse.bookingRequestsPerDay,
          },
        });
        request.log.info(
          {
            reference: created.reference,
            priceKind: view.pricing.priceKind,
            replayed: created.replayed,
          },
          created.replayed ? "booking.replayed" : "booking.created",
        );
        return reply.status(created.replayed ? 200 : 201).send({ data: view });
      },
    );

    // ---- Enquiries -------------------------------------------------------------------------
    const enquiryRoute = (path: string, kind: EnquiryKind) =>
      app.post(path, { config: { rateLimit: limits.enquiries } }, async (request, reply) => {
        if (honeypotTriggered(request.body)) return honeypotResponse(request, reply, kind);
        const key = idempotencyKey(request.headers);
        if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) {
          throw new ApiError(400, "VALIDATION_ERROR", "Stuur de gegevens als JSON-object.");
        }
        const { website: _honeypot, formToken, ...body } = request.body as Record<string, unknown>;
        enforceFormTiming(request, abuse, enquiryForms[kind], formToken);
        const result = await submitEnquiry(app.db, kind, body, {
          idempotencyKey: key,
          principal: request.principal,
        });
        request.log.info(
          { reference: result.data["reference"], kind, replayed: result.replayed },
          "enquiry.created",
        );
        return reply.status(result.replayed ? 200 : 201).send({ data: result.data });
      });
    const enquiryForms: Record<EnquiryKind, FormName> = {
      contact: "contact",
      business_quote: "business-quote",
      gift_card: "gift-card",
    };
    enquiryRoute("/enquiries/contact", "contact");
    enquiryRoute("/enquiries/business-quote", "business_quote");
    enquiryRoute("/enquiries/gift-card", "gift_card");

    // ---- Gallery (F4.11) --------------------------------------------------------------------
    // Published items only. Short cache with ETag: a new or deactivated photo shows within a minute.
    // F4.14: always revalidated (ETag → 304), so a replaced or hidden photo is never listed from
    // a cache while its old image URL already answers 404.
    app.get("/gallery", async (request, reply) =>
      cached(request, reply, await publicGallery(app.db), 0),
    );
    // One stored WebP of a photo that a published item shows; any other id gives 404. The id and
    // variant are validated; the file path comes from the database, never from the request.
    app.get(
      "/media/:assetId/:variant",
      { config: { rateLimit: limits.mediaFiles } },
      async (request, reply) => {
        const { assetId, variant } = parseInput(mediaParams, request.params);
        const file = media ? await publicMediaFile(app.db, media, assetId, variant) : null;
        if (!file) {
          // Never cache a miss: an id may become visible later (publishing) and must then load.
          reply.header("cache-control", "no-store");
          throw new ApiError(404, "NOT_FOUND", "Deze afbeelding bestaat niet.");
        }
        // Public photos may be shown by the website on another origin (local test: :3100 → :3101).
        reply.header("cross-origin-resource-policy", "cross-origin");
        // A photo never changes under its id (replacing creates a new asset); one day, so that a
        // deactivated photo also leaves browser caches.
        return sendMediaFile(request, reply, file, "public, max-age=86400");
      },
    );
  };
