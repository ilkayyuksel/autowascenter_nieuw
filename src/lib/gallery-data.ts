import { createServerFn } from "@tanstack/react-start";
import { fetchGallery, type GalleryResult, type GalleryValidator } from "./public-gallery";
import { serverApiOrigin } from "./site-data";

/**
 * The public gallery, loaded on the web server (SSR and client navigations) from the API's
 * internal address (src/lib/site-data.ts). F4.14: no time-based cache any more. Every request asks
 * the API, conditionally with the ETag of the last answer, so a replaced, hidden or new photo is
 * shown at once while an unchanged gallery costs only a 304. A failure is never cached.
 */
let last: { origin: string; validator: GalleryValidator } | null = null;

export async function loadPublicGallery(
  env: Record<string, string | undefined>,
  fetchImpl?: typeof fetch,
): Promise<GalleryResult> {
  const origin = serverApiOrigin(env);
  const previous = last && last.origin === origin ? last.validator : null;
  const { etag, ...result } = await fetchGallery(origin, {
    previous,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  if (result.status === "ok") {
    last = origin && etag ? { origin, validator: { etag, items: result.items } } : null;
  } else {
    console.warn(
      JSON.stringify({ msg: "public_api.unavailable", resource: "gallery", reason: result.reason }),
    );
  }
  return result;
}

/** Forget the stored validator (tests). */
export function resetGalleryValidator() {
  last = null;
}

export const getPublicGallery = createServerFn({ method: "POST" }).handler(
  async (): Promise<GalleryResult> =>
    loadPublicGallery(typeof process === "undefined" ? {} : process.env),
);
