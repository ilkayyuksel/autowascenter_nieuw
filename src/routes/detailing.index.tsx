import { createFileRoute } from '@tanstack/react-router';
import { RegionIndex } from '@/components/autowas/regions';
import { pageHead } from '@/lib/autowas';
export const Route = createFileRoute('/detailing/')({head:()=>({...pageHead('Detailing op locatie – alle regio’s','Exclusieve detailing aan huis of op het werk. Ontdek de regionale pagina’s, voorbeeldprijzen en verplaatsingskosten.'),links:[{rel:'canonical',href:'/detailing'}]}),component:RegionIndex});
