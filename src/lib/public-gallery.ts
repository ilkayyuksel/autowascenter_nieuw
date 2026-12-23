/**
 * Public gallery (F4.11): published items from GET /api/v1/gallery. PostgreSQL is the source;
 * uploaded photos are served by the API (`/api/v1/media/<id>/<variant>`), built-in images by the
 * website (`/media/…`). Every response is validated; a failure never shows stale or demo photos.
 */
import { z } from "zod";

export const galleryPath = "/api/v1/gallery";

const relativeUrl = z
  .string()
  .max(300)
  .regex(/^\/(api\/v1\/media\/[0-9a-f-]{36}\/(thumb|standard|large)|media\/[a-z0-9.-]+)$/);

export const galleryItemSchema = z.object({
  id: z.string().uuid(),
  title: z.string().max(200),
  description: z.string().max(1000).nullable(),
  category: z.enum(["carwash", "detailing"]),
  kind: z.enum(["atmosphere", "result"]),
  alt: z.string().max(300),
  position: z.number().int(),
  image: z.object({
    src: relativeUrl,
    thumb: relativeUrl,
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
    srcset: z.array(z.object({ src: relativeUrl, width: z.number().int().positive() })),
  }),
  afterImage: relativeUrl.nullable(),
});
export type GalleryItem = z.infer<typeof galleryItemSchema>;
export const galleryResponseSchema = z.object({ data: z.array(galleryItemSchema) });

export type GalleryResult =
  | { status: "ok"; items: GalleryItem[] }
  | { status: "unavailable"; reason: "not_configured" | "network" | "http" | "invalid" };

/** A stored answer of GET /api/v1/gallery, revalidated with its ETag (F4.14). */
export type GalleryValidator = { etag: string; items: GalleryItem[] };

/**
 * Fetches the published gallery. With `previous` the request is conditional (If-None-Match): a
 * 304 reuses those items, anything else replaces them. `etag` is the validator of the answer.
 */
export async function fetchGallery(
  origin: string | null,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    previous?: GalleryValidator | null;
  } = {},
): Promise<GalleryResult & { etag?: string }> {
  if (!origin) return { status: "unavailable", reason: "not_configured" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000);
  try {
    const previous = options.previous ?? null;
    const response = await (options.fetchImpl ?? fetch)(`${origin}${galleryPath}`, {
      headers: {
        accept: "application/json",
        ...(previous ? { "if-none-match": previous.etag } : {}),
      },
      cache: "no-store",
      signal: controller.signal,
    });
    if (response.status === 304 && previous)
      return { status: "ok", items: previous.items, etag: previous.etag };
    if (!response.ok) return { status: "unavailable", reason: "http" };
    const parsed = galleryResponseSchema.safeParse(await response.json());
    if (!parsed.success) return { status: "unavailable", reason: "invalid" };
    const etag = response.headers.get("etag");
    return { status: "ok", items: parsed.data.data, ...(etag ? { etag } : {}) };
  } catch {
    return { status: "unavailable", reason: "network" };
  } finally {
    clearTimeout(timer);
  }
}

/** Uploaded photos live on the API: prefix them with the API origin the browser uses. */
export function imageUrl(src: string, apiOrigin: string): string {
  return src.startsWith("/api/") ? `${apiOrigin}${src}` : src;
}

export function srcSet(item: GalleryItem, apiOrigin: string): string | undefined {
  if (item.image.srcset.length === 0) return undefined;
  return item.image.srcset.map((s) => `${imageUrl(s.src, apiOrigin)} ${s.width}w`).join(", ");
}

export const galleryCategories = [
  { value: "alles", label: "Alles" },
  { value: "detailing", label: "Detailing" },
  { value: "carwash", label: "Carwash" },
] as const;
export type GalleryFilter = (typeof galleryCategories)[number]["value"];
