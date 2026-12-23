import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { Account } from "@/components/autowas/account";
import { pageHead } from "@/lib/autowas";

// Search params are untrusted: anything unexpected is dropped, never an error page.
const param = z.string().max(200).optional().catch(undefined);

export const Route = createFileRoute("/account")({
  // F4.12: `terug=boeken` brings the customer back to the booking wizard after the profile step.
  validateSearch: z.object({
    tab: param,
    status: param,
    ref: param,
    terug: z.enum(["boeken"]).optional().catch(undefined),
  }),
  head: () =>
    pageHead("Mijn account", "Je aanvragen en afspraken bij Autowascenter.", {
      path: "/account",
      noindex: true,
    }),
  component: Account,
});
