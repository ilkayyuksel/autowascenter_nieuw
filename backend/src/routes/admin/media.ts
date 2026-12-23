/**
 * /api/v1/admin/media (F4.11, owner only via `gallery:manage`; the admin guard in routes/admin.ts
 * runs before any byte of the body is read).
 *
 * POST /media   multipart/form-data with exactly one part, the file field `file`. The upload is
 *               streamed to tmp/ in the media volume (never fully into memory), counted, limited
 *               to 15 MB and hashed on the way; then validated and re-encoded by the service. The
 *               client's file name and MIME type are ignored. The temporary file is always removed.
 * GET  /media/:assetId/:variant   admin preview of any stored asset, never cached.
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import multipart from "@fastify/multipart";
import type { FastifyPluginAsync } from "fastify";
import { ApiError } from "../../http/errors.ts";
import { parseInput } from "../../http/validation.ts";
import { mediaLimits } from "../../media/images.ts";
import type { MediaStorage } from "../../media/storage.ts";
import type { RateLimits } from "../../plugins/rate-limit.ts";
import { mediaParams } from "../../schemas/admin.ts";
import { adminMediaFile, storeUpload } from "../../services/media.service.ts";
import { sendMediaFile } from "../media-file.ts";

const tooLarge = () =>
  new ApiError(
    413,
    "MEDIA_TOO_LARGE",
    `Dit bestand is te groot. Een foto mag maximaal ${mediaLimits.maxUploadBytes / 1024 / 1024} MB zijn.`,
  );
const missing = () =>
  new ApiError(400, "MEDIA_MISSING", 'Kies één foto om te uploaden (veld "file").');
const unavailable = () =>
  new ApiError(503, "MEDIA_UNAVAILABLE", "Foto's uploaden is op deze server niet ingesteld.");

/** Errors of @fastify/multipart, mapped to the API's own codes. */
function multipartError(error: unknown): ApiError {
  const code = (error as { code?: unknown }).code;
  if (code === "FST_REQ_FILE_TOO_LARGE") return tooLarge();
  if (code === "FST_FILES_LIMIT" || code === "FST_PARTS_LIMIT" || code === "FST_FIELDS_LIMIT") {
    return new ApiError(400, "MEDIA_MISSING", "Upload één foto per keer, zonder andere velden.");
  }
  return new ApiError(400, "MEDIA_MISSING", "De upload kon niet gelezen worden. Probeer opnieuw.");
}

export function mediaRoutes(limits: RateLimits, media: MediaStorage | null): FastifyPluginAsync {
  return async (app) => {
    // Multipart only in this plugin: every other admin route keeps accepting JSON only.
    await app.register(multipart, {
      throwFileSizeLimit: true,
      limits: {
        fileSize: mediaLimits.maxUploadBytes,
        files: 1,
        fields: 0,
        parts: 1,
        headerPairs: 20,
        fieldNameSize: 20,
      },
    });

    app.post("/media", { config: { rateLimit: limits.mediaUploads } }, async (request, reply) => {
      if (!media) throw unavailable();
      if (!request.isMultipart()) throw missing();

      const path = await media.tempPath();
      const hash = createHash("sha256");
      let bytes = 0;
      let header = Buffer.alloc(0);
      let received = false;
      try {
        // Every part is read, so a second file or any field is noticed (limits: 1 part, 0
        // fields) before anything is processed.
        try {
          for await (const part of request.parts()) {
            if (received || part.type !== "file" || part.fieldname !== "file") {
              if (part.type === "file") part.file.resume();
              throw missing();
            }
            received = true;
            const inspect = new Transform({
              transform(chunk: Buffer, _encoding, done) {
                hash.update(chunk);
                bytes += chunk.length;
                if (header.length < 16) header = Buffer.concat([header, chunk]).subarray(0, 16);
                done(null, chunk);
              },
            });
            // `wx`: a fresh file; 0600: readable by the API user only.
            await pipeline(
              part.file,
              inspect,
              createWriteStream(path, { flags: "wx", mode: 0o600 }),
            );
            if (part.file.truncated) throw tooLarge();
          }
        } catch (error) {
          if (error instanceof ApiError) throw error;
          const code = (error as { code?: unknown }).code;
          if (typeof code === "string" && code.startsWith("FST_")) throw multipartError(error);
          throw new ApiError(
            503,
            "MEDIA_STORAGE_FAILED",
            "De foto kon niet bewaard worden. Er is niets opgeslagen; probeer het later opnieuw.",
          );
        }
        if (!received || bytes === 0) throw missing();
        const result = await storeUpload(app.db, media, request.principal, {
          path,
          header,
          sha256: hash.digest("hex"),
          bytes,
          requestId: request.id,
        });
        request.log.info(
          { assetId: result.asset.id, duplicate: result.duplicate, bytes },
          "media.uploaded",
        );
        return reply
          .status(result.duplicate ? 200 : 201)
          .send({ data: result.asset, duplicate: result.duplicate });
      } finally {
        await media.removeFile(path).catch(() => undefined);
      }
    });

    app.get("/media/:assetId/:variant", async (request, reply) => {
      const { assetId, variant } = parseInput(mediaParams, request.params);
      const file = media
        ? await adminMediaFile(app.db, media, request.principal, assetId, variant)
        : null;
      if (!file) throw new ApiError(404, "NOT_FOUND", "Deze afbeelding bestaat niet.");
      return sendMediaFile(request, reply, file, "private, no-store");
    });
  };
}
