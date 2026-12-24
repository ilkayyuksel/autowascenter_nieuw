import fp from "fastify-plugin";
import rateLimit from "@fastify/rate-limit";
import { ApiError } from "../http/errors.ts";

/** Limits per IP (docs/AUTHENTICATION_AND_SECURITY.md §5.1). In-memory: one API process. */
export interface RateLimits {
  default: { max: number; timeWindow: string };
  quotes: { max: number; timeWindow: string };
  postcodeLookup: { max: number; timeWindow: string };
  bookingRequests: { max: number; timeWindow: string };
  enquiries: { max: number; timeWindow: string };
  /** F4.11: photo uploads (owner only). */
  mediaUploads: { max: number; timeWindow: string };
  /** F4.11: public image files; a gallery page loads many at once. */
  mediaFiles: { max: number; timeWindow: string };
  /** F4.16: free start times; the wizard asks again after every change of the selection. */
  availability: { max: number; timeWindow: string };
}

export const defaultRateLimits: RateLimits = {
  default: { max: 120, timeWindow: "1 minute" },
  quotes: { max: 60, timeWindow: "1 minute" },
  postcodeLookup: { max: 60, timeWindow: "1 minute" },
  bookingRequests: { max: 5, timeWindow: "10 minutes" },
  enquiries: { max: 5, timeWindow: "10 minutes" },
  mediaUploads: { max: 30, timeWindow: "10 minutes" },
  mediaFiles: { max: 600, timeWindow: "1 minute" },
  availability: { max: 60, timeWindow: "1 minute" },
};

export const rateLimitPlugin = fp<{ limits: RateLimits }>(
  async (app, options) => {
    await app.register(rateLimit, {
      global: true,
      max: options.limits.default.max,
      timeWindow: options.limits.default.timeWindow,
      errorResponseBuilder: (request, context) => {
        request.log.warn({ route: request.routeOptions.url }, "rate_limited");
        return new ApiError(429, "RATE_LIMITED", "Te veel aanvragen. Probeer het later opnieuw.", {
          extra: { retryAfterSeconds: Math.ceil(context.ttl / 1000) },
        });
      },
    });
  },
  { name: "rate-limit" },
);
