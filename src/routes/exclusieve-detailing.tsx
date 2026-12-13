import { createFileRoute } from '@tanstack/react-router';
import { Detailing } from '@/components/autowas/pages';
import { pageHead, media } from '@/lib/autowas';
export const Route = createFileRoute('/exclusieve-detailing')({ head:()=>pageHead('Exclusieve detailing op afspraak','Dieptereiniging, polijsten en coating volgens het prijsbord. Stel je behandeling samen in het Detailcenter of op locatie; boeking voorlopig als demonstratie.',media.detail),component:Detailing });
