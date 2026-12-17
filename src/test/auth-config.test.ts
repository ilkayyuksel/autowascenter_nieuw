import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { validPublishableKey } from "@/lib/clerk-config";
import { routeTree } from "@/routeTree.gen";

describe("Clerk configuration in the website (F3.1)", () => {
  it("accepts only a publishable key, never a secret key or a PEM", () => {
    expect(validPublishableKey(" pk_test_YXV0b3dhc2NlbnRlci50ZXN0JA== ")).toBe(
      "pk_test_YXV0b3dhc2NlbnRlci50ZXN0JA==",
    );
    expect(validPublishableKey("pk_live_YXV0b3dhc2NlbnRlci5iZSQ=")).toBe(
      "pk_live_YXV0b3dhc2NlbnRlci5iZSQ=",
    );
    for (const value of [
      "sk_test_abcdefghijklmnop",
      "sk_live_abcdefghijklmnop",
      "-----BEGIN PUBLIC KEY-----",
      "pk_test_",
      "",
      undefined,
      null,
    ]) {
      expect(validPublishableKey(value)).toBeNull();
    }
  });

  it("matches the sign-in and sign-up pages, including Clerk's sub-steps", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });
    for (const path of [
      "/sign-in",
      "/sign-in/factor-one",
      "/sign-up",
      "/sign-up/verify-email-address",
    ]) {
      const id = router.matchRoutes(path).at(-1)?.routeId;
      expect(id, path).toBe(path.startsWith("/sign-in") ? "/sign-in/$" : "/sign-up/$");
    }
  });
});
