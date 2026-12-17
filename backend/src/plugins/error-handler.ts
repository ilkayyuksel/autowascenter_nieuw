import fp from "fastify-plugin";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { ApiError, DomainError, fromDatabaseError, fromDomainError } from "../http/errors.ts";

/** Fastify's own client errors (malformed JSON, body too large, wrong content type). */
function fromFastifyError(error: FastifyError): ApiError | null {
  const status = error.statusCode ?? 500;
  if (status >= 500) return null;
  switch (error.code) {
    case "FST_ERR_CTP_BODY_TOO_LARGE":
      return new ApiError(413, "PAYLOAD_TOO_LARGE", "De aanvraag is te groot.");
    case "FST_ERR_CTP_INVALID_MEDIA_TYPE":
      return new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Stuur de gegevens als application/json.");
    case "FST_ERR_CTP_EMPTY_JSON_BODY":
    case "FST_ERR_CTP_INVALID_JSON_BODY":
      return new ApiError(400, "VALIDATION_ERROR", "De aanvraag bevat geen geldige JSON.");
    default:
      if (error.code?.startsWith("FST_ERR_CTP") || error instanceof SyntaxError) {
        return new ApiError(400, "VALIDATION_ERROR", "De aanvraag bevat geen geldige JSON.");
      }
      return new ApiError(
        status,
        status === 404 ? "NOT_FOUND" : "BAD_REQUEST",
        "Ongeldige aanvraag.",
      );
  }
}

function send(reply: FastifyReply, request: FastifyRequest, error: ApiError) {
  return reply.status(error.statusCode).send({
    error: {
      code: error.code,
      message: error.message,
      ...(error.fields && Object.keys(error.fields).length > 0 ? { fields: error.fields } : {}),
      ...error.extra,
      requestId: request.id,
    },
  });
}

/** One error format for every route; unexpected details only go to the log. */
export const errorHandlerPlugin = fp(
  async (app) => {
    app.setErrorHandler((error: FastifyError, request, reply) => {
      let apiError: ApiError | null = null;
      if (error instanceof ApiError) apiError = error;
      else if (error instanceof DomainError) apiError = fromDomainError(error);
      else
        apiError = fromDatabaseError(error) ?? (error.statusCode ? fromFastifyError(error) : null);

      if (!apiError || apiError.statusCode >= 500) {
        const logged = apiError?.statusCode === 503 ? "warn" : "error";
        request.log[logged]({ err: error }, "request.failed");
        apiError ??= new ApiError(
          500,
          "INTERNAL_ERROR",
          "Er ging iets mis. Probeer het later opnieuw.",
        );
      }
      if (apiError.statusCode === 503) reply.header("retry-after", "30");
      // RFC 6750: a 401 names the scheme, never why the token failed.
      if (apiError.statusCode === 401) reply.header("www-authenticate", 'Bearer realm="api"');
      const retryAfter = apiError.extra?.["retryAfterSeconds"];
      if (
        apiError.statusCode === 429 &&
        typeof retryAfter === "number" &&
        !reply.hasHeader("retry-after")
      )
        reply.header("retry-after", String(retryAfter));
      return send(reply, request, apiError);
    });

    app.setNotFoundHandler((request, reply) =>
      send(reply, request, new ApiError(404, "NOT_FOUND", "Deze route bestaat niet.")),
    );
  },
  { name: "error-handler" },
);
