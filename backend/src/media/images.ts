/**
 * F4.11: validation and re-encoding of uploaded gallery photos (docs/MEDIA_STORAGE.md).
 *
 * An upload is only accepted when three independent checks agree:
 * 1. the file signature (magic bytes) is JPEG, PNG or WebP; the extension and the MIME type the
 *    browser sent are never used;
 * 2. sharp reads the header with the same format, and the dimensions are within the limits
 *    (checked BEFORE decoding: protection against decompression bombs, together with
 *    `limitInputPixels`);
 * 3. the full image decodes without errors (`failOn: "error"`: corrupt and truncated files fail).
 *
 * Every stored file is a NEW WebP encoded by sharp: EXIF, GPS, XMP, ICC comments and any trailing
 * payload of the original never reach the disk. SVG is never decoded: its signature is refused
 * before sharp is called, although libvips could render it.
 */
import sharp, { type Metadata, type Sharp } from "sharp";
import { ApiError } from "../http/errors.ts";

export const mediaLimits = {
  /** Largest accepted original upload. */
  maxUploadBytes: 15 * 1024 * 1024,
  /** Largest accepted width or height of the original. */
  maxSide: 12_000,
  /** Smallest accepted width or height: a gallery photo, not an icon. */
  minSide: 200,
  /** Largest accepted number of pixels (decompression bomb guard; 50 MP covers phone cameras). */
  maxPixels: 50_000_000,
} as const;

export type SourceFormat = "jpeg" | "png" | "webp";
export type Variant = "thumb" | "standard" | "large";
export const variants: readonly Variant[] = ["thumb", "standard", "large"];

/** Longest side of each stored variant; never enlarged. */
export const variantSizes: Record<Variant, { maxSide: number; quality: number }> = {
  thumb: { maxSide: 480, quality: 74 },
  standard: { maxSide: 1280, quality: 80 },
  large: { maxSide: 2048, quality: 82 },
};

// libvips: one image at a time per process and no cache of decoded images, so a few uploads cannot
// exhaust the memory of the small API container.
sharp.concurrency(1);
sharp.cache(false);

/** The real format from the first bytes of the file, or null. */
export function detectFormat(header: Uint8Array): SourceFormat | null {
  const at = (i: number) => header[i];
  if (header.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (header.length >= 8 && png.every((byte, i) => at(i) === byte)) return "png";
  const ascii = (from: number, to: number) => String.fromCharCode(...header.subarray(from, to));
  if (header.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  return null;
}

export interface ProcessedVariant {
  variant: Variant;
  width: number;
  height: number;
  data: Buffer;
}

export interface ProcessedImage {
  format: SourceFormat;
  /** Upright dimensions of the original (EXIF orientation applied). */
  width: number;
  height: number;
  variants: ProcessedVariant[];
}

const refuse = (status: number, code: string, message: string) =>
  new ApiError(status, code, message);

export const unsupportedType = () =>
  refuse(
    415,
    "MEDIA_UNSUPPORTED_TYPE",
    "Dit bestandstype wordt niet aanvaard. Kies een JPEG-, PNG- of WebP-foto.",
  );

/**
 * Checks and re-encodes the file at `path` (already on disk, size already limited).
 * Throws ApiError 415/422 for anything that is not a safe JPEG, PNG or WebP photo.
 */
export async function processImage(path: string, header: Uint8Array): Promise<ProcessedImage> {
  const signature = detectFormat(header);
  if (!signature) throw unsupportedType();

  const input = {
    limitInputPixels: mediaLimits.maxPixels,
    failOn: "error" as const,
    // Only the first frame of an animated WebP/PNG.
    animated: false,
  };
  let meta: Metadata;
  try {
    // Header only (nothing is decoded): the pixel limit is checked below with a clear error; the
    // decode itself keeps `limitInputPixels` as a second guard.
    meta = await sharp(path, { ...input, limitInputPixels: false }).metadata();
  } catch {
    throw refuse(
      422,
      "MEDIA_UNREADABLE",
      "Deze afbeelding is beschadigd of kan niet gelezen worden.",
    );
  }
  if (meta.format !== signature) throw unsupportedType();
  const rawWidth = meta.width ?? 0;
  const rawHeight = meta.height ?? 0;
  if (
    rawWidth > mediaLimits.maxSide ||
    rawHeight > mediaLimits.maxSide ||
    rawWidth * rawHeight > mediaLimits.maxPixels
  ) {
    throw refuse(
      422,
      "MEDIA_DIMENSIONS",
      `Deze afbeelding is te groot: maximaal ${mediaLimits.maxSide} pixels per zijde en ${mediaLimits.maxPixels / 1_000_000} megapixel.`,
    );
  }
  if (rawWidth < mediaLimits.minSide || rawHeight < mediaLimits.minSide) {
    throw refuse(
      422,
      "MEDIA_DIMENSIONS",
      `Deze afbeelding is te klein: minimaal ${mediaLimits.minSide} pixels per zijde.`,
    );
  }
  // EXIF orientation 5–8 swaps width and height.
  const swapped = (meta.orientation ?? 1) >= 5;
  const width = swapped ? rawHeight : rawWidth;
  const height = swapped ? rawWidth : rawHeight;

  try {
    // Decode the original once, into the largest variant; the smaller ones come from that WebP.
    const large = await encode(sharp(path, input).rotate(), "large");
    const standard = await encode(sharp(large.data), "standard");
    const thumb = await encode(sharp(large.data), "thumb");
    return { format: signature, width, height, variants: [thumb, standard, large] };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw refuse(
      422,
      "MEDIA_UNREADABLE",
      "Deze afbeelding is beschadigd of kan niet gelezen worden.",
    );
  }
}

async function encode(image: Sharp, variant: Variant): Promise<ProcessedVariant> {
  const { maxSide, quality } = variantSizes[variant];
  // No withMetadata()/keepMetadata(): the output carries no EXIF, GPS, XMP or IPTC data.
  const { data, info } = await image
    .resize({ width: maxSide, height: maxSide, fit: "inside", withoutEnlargement: true })
    .webp({ quality, effort: 4 })
    .toBuffer({ resolveWithObject: true });
  return { variant, width: info.width, height: info.height, data };
}
