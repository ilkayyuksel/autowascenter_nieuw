import { createServerFn } from "@tanstack/react-start";
import { validApiOrigin } from "./clerk-config";
import { createPublicDataLoader, type PublicSiteData } from "./public-site";

/**
 * Where the WEB SERVER reaches the API (F4.7). Three different paths exist:
 *
 * - Server side (SSR and this server function): `API_INTERNAL_ORIGIN`, e.g. http://api:3001 on the
 *   Compose network `internal`. The request never leaves the Docker network and needs no CORS.
 * - Browser: forms post to `PUBLIC_API_ORIGIN` ("" = same origin; src/lib/public-api.ts).
 * - Production later: Caddy routes /api/* to the API; the browser keeps using the same origin and
 *   the web container keeps using the internal address.
 *
 * Without API_INTERNAL_ORIGIN an absolute PUBLIC_API_ORIGIN is used (local development with
 * `vite dev`). With neither, the public data is "not configured" and pages show that prices are
 * unavailable instead of an old copy. No secret is involved: the endpoints are public.
 */
export function internalApiOrigin(value: string | undefined | null): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return "";
  return url.origin;
}

export function serverApiOrigin(env: Record<string, string | undefined>): string | null {
  return (
    internalApiOrigin(env["API_INTERNAL_ORIGIN"]) ||
    validApiOrigin(env["PUBLIC_API_ORIGIN"]) ||
    null
  );
}

let loader: ReturnType<typeof createPublicDataLoader> | null = null;
let loaderOrigin: string | null = null;

/**
 * Public catalogue, business details and opening hours, loaded on the web server with a short
 * cache (src/lib/public-site.ts `cacheTtlMs`). POST, so no browser or proxy ever caches the
 * answer of a client-side navigation.
 */
export const getPublicSiteData = createServerFn({ method: "POST" }).handler(
  async (): Promise<PublicSiteData> => {
    const env = typeof process === "undefined" ? {} : process.env;
    const origin = serverApiOrigin(env);
    if (!loader || loaderOrigin !== origin) {
      loaderOrigin = origin;
      loader = createPublicDataLoader({
        origin,
        onError: (resource, error) =>
          console.warn(
            JSON.stringify({ msg: "public_api.unavailable", resource, reason: error.reason }),
          ),
      });
    }
    return loader();
  },
);
