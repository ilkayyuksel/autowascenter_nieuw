import { createFileRoute } from "@tanstack/react-router";
import { Home } from "@/components/autowas/home";
import { media, pageHead } from "@/lib/autowas";
import { localBusinessJsonLd, siteInfoFromMatches } from "@/lib/site-info";

export const Route = createFileRoute("/")({
  // Structured data from the live business details and opening hours (F4.7, root loader).
  head: ({ matches }) =>
    pageHead(
      "Premium carwash & detailing in Sint-Niklaas",
      "Carwash zonder afspraak en exclusieve detailing op afspraak in Sint-Niklaas: handwas met wax, dieptereiniging, polijsten en coating. Ook bij jou op locatie.",
      {
        path: "/",
        image: media.hero,
        jsonLd: [localBusinessJsonLd(siteInfoFromMatches(matches), media.hero)],
      },
    ),
  component: Home,
});
