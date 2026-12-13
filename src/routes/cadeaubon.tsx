import { createFileRoute } from '@tanstack/react-router';
import { Gift } from '@/components/autowas/commercial';
import { media, pageHead } from '@/lib/autowas';

export const Route = createFileRoute('/cadeaubon')({
  head: () =>
    pageHead(
      'Cadeaubon',
      'Geef een cadeaubon van Autowascenter in Sint-Niklaas. Kies een bedrag, maak hem persoonlijk en vraag hem eenvoudig aan via e-mail of WhatsApp.',
      { path: '/cadeaubon', image: media.coating },
    ),
  component: Gift,
});
