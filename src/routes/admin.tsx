import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Admin } from "@/components/autowas/admin";
import { AdminGuard } from "@/components/autowas/admin-access";
import { pageHead } from "@/lib/autowas";

/**
 * Every admin section is /admin?tab=…; the one AdminGuard checks the API before anything renders.
 * Filters, the open record and the agenda view live in optional search params, so a view can be
 * shared and survives a page refresh (the data itself always comes from the API).
 */
const optionalText = z.string().max(200).optional().catch(undefined);
export const Route = createFileRoute("/admin")({
  validateSearch: z.object({
    tab: optionalText,
    q: optionalText,
    status: optionalText,
    location: optionalText,
    type: optionalText,
    sort: optionalText,
    order: optionalText,
    view: optionalText,
    date: optionalText,
    from: optionalText,
    to: optionalText,
    dateField: optionalText,
    id: optionalText,
    page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
  }),
  head: () =>
    pageHead(
      "Beheeromgeving",
      "Beveiligde beheeromgeving van Autowascenter, alleen voor medewerkers.",
      { path: "/admin", noindex: true },
    ),
  component: AdminRoute,
});

function AdminRoute() {
  return (
    <AdminGuard>
      <Admin />
    </AdminGuard>
  );
}
