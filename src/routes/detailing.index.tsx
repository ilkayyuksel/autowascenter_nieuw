import { createFileRoute } from '@tanstack/react-router';
import { RegionIndex } from '@/components/autowas/regions';
import { media, pageHead } from '@/lib/autowas';

export const Route = createFileRoute('/detailing/')({
  head: () =>
    pageHead(
      'Detailing op locatie – alle regio’s',
      'Exclusieve detailing aan huis of op het werk, van het Waasland tot Brussel en de kust. Bekijk de verplaatsingskost per regio en de voorwaarden op locatie.',
      { path: '/detailing', image: media.interior },
    ),
  component: RegionIndex,
});
