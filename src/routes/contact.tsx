import { createFileRoute } from '@tanstack/react-router';
import { Contact } from '@/components/autowas/commercial';
import { media, pageHead } from '@/lib/autowas';
import { localBusinessJsonLd } from '@/lib/site';

export const Route = createFileRoute('/contact')({
  head: () =>
    pageHead(
      'Contact, route en openingsuren',
      'Autowascenter, Raapstraat 34, 9100 Sint-Niklaas. Bel 0484 46 11 66, WhatsApp 0470 56 40 63 of mail info@autowascenter.be. Elke dag open.',
      { path: '/contact', image: media.hero, jsonLd: [localBusinessJsonLd(media.hero)] },
    ),
  component: Contact,
});
