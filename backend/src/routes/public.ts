import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { honeypotTriggered, idempotencyKey, parseInput } from "../http/validation.ts";
import { ApiError } from "../http/errors.ts";
import type { RateLimits } from "../plugins/rate-limit.ts";
import {
  bookingRequestInput,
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
  publicOpeningHours,
} from "../services/catalog.service.ts";
import { calculateQuote } from "../services/quote.service.ts";
import { submitBookingRequest } from "../services/booking-requests.service.ts";
import { submitEnquiry, type EnquiryKind } from "../services/enquiries.service.ts";

/** Cacheable public GET: short public cache plus a weak ETag (304 when unchanged). */
function cached(request: FastifyRequest, reply: FastifyReply, data: unknown, maxAge = 60) {
  const body = { data };
  const etag = etagOf(body);
  reply.header("cache-control", `public, max-age=${maxAge}`);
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

export const publicRoutes =
  (limits: RateLimits): FastifyPluginAsync =>
  async (app) => {
    app.addHook("onSend", async (request, reply, payload) => {
      if (request.method !== "GET" && !reply.hasHeader("cache-control"))
        reply.header("cache-control", "no-store");
      return payload;
    });

    // ---- Catalogue -------------------------------------------------------------------------
    app.get("/catalog", async (request, reply) =>
      cached(request, reply, await fullCatalog(app.db)),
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
      cached(request, reply, await publicOpeningHours(app.db), 300),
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

    // ---- Booking requests ------------------------------------------------------------------
    app.post(
      "/booking-requests",
      { config: { rateLimit: limits.bookingRequests } },
      async (request, reply) => {
        if (honeypotTriggered(request.body))
          return honeypotResponse(request, reply, "booking_request");
        const key = idempotencyKey(request.headers);
        const input = postcodeAware(() => parseInput(bookingRequestInput, request.body));
        const { created, view } = await submitBookingRequest(app.db, input, {
          principal: request.principal,
          idempotencyKey: key,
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
        const { website: _honeypot, ...body } = request.body as Record<string, unknown>;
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
    enquiryRoute("/enquiries/contact", "contact");
    enquiryRoute("/enquiries/business-quote", "business_quote");
    enquiryRoute("/enquiries/gift-card", "gift_card");
  };
