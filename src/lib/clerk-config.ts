import { createServerFn } from "@tanstack/react-start";

/**
 * Clerk's publishable key, read on the server at runtime (F3.1). It is public by design and is the
 * only Clerk value the website ever receives: the secret key and the JWT key belong to the API
 * alone. Reading it at runtime keeps it out of the image and out of Docker build arguments.
 * Without a valid key the site renders as before, without sign-in.
 */
const publishableKey = /^pk_(test|live)_[A-Za-z0-9+/=_-]{10,}$/;

export function validPublishableKey(value: string | undefined | null): string | null {
  const trimmed = value?.trim() ?? "";
  return publishableKey.test(trimmed) ? trimmed : null;
}

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Where the browser reaches the API (F4.1). "" = the same origin, as in production where Caddy
 * routes /api/* to the API. A local stack sets e.g. http://127.0.0.1:3101. Only a bare origin is
 * accepted: https, or http on a loopback host; anything else falls back to the same origin.
 */
export function validApiOrigin(value: string | undefined | null): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "";
  }
  const secure = url.protocol === "https:";
  const loopback = url.protocol === "http:" && loopbackHosts.has(url.hostname);
  if (!secure && !loopback) return "";
  if (url.username || url.password || url.search || url.hash) return "";
  if (url.pathname !== "/" || !/^https?:\/\/[^/]+\/?$/.test(trimmed)) return "";
  return url.origin;
}

export const getClerkPublicConfig = createServerFn({ method: "GET" }).handler(async () => {
  const env = typeof process === "undefined" ? undefined : process.env;
  return {
    publishableKey: validPublishableKey(
      // Self-hosted: runtime variable. Lovable preview: the Vite variable of the build.
      env?.["CLERK_PUBLISHABLE_KEY"] ?? import.meta.env["VITE_CLERK_PUBLISHABLE_KEY"],
    ),
    apiOrigin: validApiOrigin(
      env?.["PUBLIC_API_ORIGIN"] ?? import.meta.env["VITE_PUBLIC_API_ORIGIN"],
    ),
  };
});
