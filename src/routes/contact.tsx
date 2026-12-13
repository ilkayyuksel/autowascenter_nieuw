import { createFileRoute } from '@tanstack/react-router';
import { Contact } from '@/components/autowas/commercial';
import { pageHead } from '@/lib/autowas';
export const Route = createFileRoute('/contact')({ head:()=>({...pageHead('Contact en openingsuren','Autowascenter, Raapstraat 34, 9100 Sint-Niklaas. Bel 0484 46 11 66 of stuur een WhatsApp. Ontdek onze openingsuren.'),links:[{rel:'canonical',href:'/contact'}]}),component:Contact });
