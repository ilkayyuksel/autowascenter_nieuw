import { createServerFn } from "@tanstack/react-start";
import { fetchGallery, type GalleryResult } from "./public-gallery";
import { serverApiOrigin } from "./site-data";

/**
 * The public gallery, loaded on the web server (SSR and client navigations) from the API's
 * internal address (src/lib/site-data.ts). A short in-process cache keeps the API from being asked
 * on every page view; a failure is never cached. A new or hidden photo shows within ~30 seconds
 * plus the API's own 60-second cache.
 */
const ttlMs = 30_000;
let cached: { origin: string | null; expires: number; result: GalleryResult } | null = null;

export const getPublicGallery = createServerFn({ method: "POST" }).handler(
  async (): Promise<GalleryResult> => {
    const env = typeof process === "undefined" ? {} : process.env;
    const origin = serverApiOrigin(env);
    if (cached && cached.origin === origin && cached.expires > Date.now()) return cached.result;
    const result = await fetchGallery(origin);
    if (result.status === "ok") cached = { origin, expires: Date.now() + ttlMs, result };
    else
      console.warn(
        JSON.stringify({
          msg: "public_api.unavailable",
          resource: "gallery",
          reason: result.reason,
        }),
      );
    return result;
  },
);
