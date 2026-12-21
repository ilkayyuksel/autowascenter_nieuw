import { createFileRoute } from "@tanstack/react-router";
import { Contact } from "@/components/autowas/commercial";
import { media, pageHead } from "@/lib/autowas";
import { localBusinessJsonLd, siteInfoFromMatches } from "@/lib/site-info";

export const Route = createFileRoute("/contact")({
  // Address, numbers and structured data from the live business details (F4.7, root loader).
  head: ({ matches }) => {
    const info = siteInfoFromMatches(matches);
    const { business } = info;
    return pageHead(
      "Contact, route en openingsuren",
      `${business.name}, ${info.addressLine}. Bel ${business.phone.display}, WhatsApp ${business.whatsapp.display} of mail ${business.email}.`,
      { path: "/contact", image: media.hero, jsonLd: [localBusinessJsonLd(info, media.hero)] },
    );
  },
  component: Contact,
});
