/**
 * F4.11: sends one stored WebP variant. The type is fixed (every stored file is a WebP that sharp
 * wrote), never derived from the file or the request; `nosniff` (helmet) stops MIME sniffing and
 * the API's CSP `default-src 'none'` applies to the image response too.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Readable } from "node:stream";

export function sendMediaFile(
  request: FastifyRequest,
  reply: FastifyReply,
  file: { stream: Readable; bytes: number; etag: string },
  cacheControl: string,
) {
  reply.header("cache-control", cacheControl);
  reply.header("etag", file.etag);
  if (request.headers["if-none-match"] === file.etag) {
    file.stream.destroy();
    return reply.status(304).send();
  }
  reply.header("content-type", "image/webp");
  reply.header("content-length", String(file.bytes));
  reply.header("content-disposition", "inline");
  reply.header("x-content-type-options", "nosniff");
  return reply.send(file.stream);
}
