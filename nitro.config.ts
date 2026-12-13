// Nitro settings that apply to every build target (Lovable's own build and the self-hosted
// Node build alike). The build TARGET is not set here: @lovable.dev/vite-tanstack-config picks it
// (Cloudflare inside Lovable; NITRO_PRESET=node-server for the self-hosted image, see
// deploy/web.Dockerfile). Keep this file to response headers only.
import { defineConfig } from "nitro";

export default defineConfig({
  routeRules: {
    // public/media files carry a content hash in their name (src/lib/autowas.ts), so they never
    // change under the same URL and can be cached for a year.
    "/media/**": {
      headers: { "cache-control": "public, max-age=31536000, immutable" },
    },
  },
});
