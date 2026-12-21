import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { AuthPage } from "@/components/autowas/auth";
import { safeReturnPath } from "@/lib/admin-access";
import { pageHead } from "@/lib/autowas";

// Catch-all: Clerk's sign-in steps (factor-one, sso-callback, …) live under /sign-in/*.
// `redirect` is untrusted input: only an allowlisted internal path survives (no open redirect).
export const Route = createFileRoute("/sign-in/$")({
  validateSearch: z.object({ redirect: z.string().optional().catch(undefined) }),
  head: () =>
    pageHead("Inloggen", "Meld je aan bij Autowascenter.", { path: "/sign-in", noindex: true }),
  component: SignInRoute,
});

function SignInRoute() {
  const { redirect } = Route.useSearch();
  return <AuthPage mode="sign-in" returnPath={safeReturnPath(redirect)} />;
}
