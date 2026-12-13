import { createFileRoute } from '@tanstack/react-router';
import { About } from '@/components/autowas/pages';
import { media, pageHead } from '@/lib/autowas';

export const Route = createFileRoute('/over-ons')({
  head: () =>
    pageHead(
      'Over Autowascenter',
      'Maak kennis met Autowascenter in Sint-Niklaas: persoonlijke aanpak, handwerk met zorg en een eerlijke visie op carwash en detailing.',
      { path: '/over-ons', image: media.detail },
    ),
  component: About,
});
