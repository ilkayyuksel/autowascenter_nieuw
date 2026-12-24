import { useClerk } from "@clerk/tanstack-react-start";
import { useLocation } from "@tanstack/react-router";
import { useCallback } from "react";

import { safeReturnPath } from "@/lib/admin-access";

/**
 * Sign-in and sign-up in Clerk's own modal over the current page (no separate page in the normal
 * flow). One modal holds both: `withSignUp` lets "Registreren" continue inside it. Clerk handles
 * focus, Escape, the close button and the backdrop. After success Clerk navigates to `returnPath`
 * (default: the page the visitor is on); closing the modal changes nothing.
 *
 * `returnPath` is untrusted and only survives `safeReturnPath` (internal paths, no open
 * redirect). Where the visitor lands is never authorisation: /admin and the API check again.
 * /sign-in and /sign-up stay as technical fallback routes (ClerkProvider's signInUrl/signUpUrl),
 * so Clerk never falls back to its hosted Account Portal.
 */
export type AuthModalMode = "sign-in" | "sign-up";

export interface OpenAuthModalOptions {
  mode?: AuthModalMode | undefined;
  returnPath?: string | null | undefined;
}

export function useAuthModal() {
  const clerk = useClerk();
  const location = useLocation();
  return useCallback(
    ({ mode = "sign-in", returnPath }: OpenAuthModalOptions = {}) => {
      const target = safeReturnPath(returnPath ?? location.href) ?? "/";
      if (mode === "sign-up") {
        clerk.openSignUp({ forceRedirectUrl: target, signInForceRedirectUrl: target });
      } else {
        clerk.openSignIn({
          withSignUp: true,
          forceRedirectUrl: target,
          signUpForceRedirectUrl: target,
        });
      }
    },
    [clerk, location.href],
  );
}
