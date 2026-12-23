import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { Account } from "@/components/autowas/account";
import { pageHead } from "@/lib/autowas";

// Search params are untrusted: anything unexpected is dropped, never an error page.
const param = z.string().max(200).optional().catch(undefined);

export const Route = createFileRoute("/account")({
  validateSearch: z.object({ tab: param, status: param, ref: param }),
  head: () =>
    pageHead("Mijn account", "Je aanvragen en afspraken bij Autowascenter.", {
      path: "/account",
      noindex: true,
    }),
  component: Account,
});
