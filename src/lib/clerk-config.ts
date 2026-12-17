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

export const getClerkPublicConfig = createServerFn({ method: "GET" }).handler(async () => {
  const env = typeof process === "undefined" ? undefined : process.env;
  return {
    publishableKey: validPublishableKey(
      // Self-hosted: runtime variable. Lovable preview: the Vite variable of the build.
      env?.["CLERK_PUBLISHABLE_KEY"] ?? import.meta.env["VITE_CLERK_PUBLISHABLE_KEY"],
    ),
  };
});
