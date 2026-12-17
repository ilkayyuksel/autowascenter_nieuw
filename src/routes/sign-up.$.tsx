import { createFileRoute } from "@tanstack/react-router";

import { AuthPage } from "@/components/autowas/auth";
import { pageHead } from "@/lib/autowas";

// Catch-all: Clerk's sign-up steps (verify-email-address, …) live under /sign-up/*.
export const Route = createFileRoute("/sign-up/$")({
  head: () =>
    pageHead("Account aanmaken", "Maak een account aan bij Autowascenter.", {
      path: "/sign-up",
      noindex: true,
    }),
  component: () => <AuthPage mode="sign-up" />,
});
