import { createFileRoute } from "@tanstack/react-router";

import { AuthPage } from "@/components/autowas/auth";
import { pageHead } from "@/lib/autowas";

// Catch-all: Clerk's sign-in steps (factor-one, sso-callback, …) live under /sign-in/*.
export const Route = createFileRoute("/sign-in/$")({
  head: () =>
    pageHead("Inloggen", "Meld je aan bij Autowascenter.", { path: "/sign-in", noindex: true }),
  component: () => <AuthPage mode="sign-in" />,
});
