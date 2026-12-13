import { createFileRoute } from '@tanstack/react-router';
import { Account } from '@/components/autowas/account';
import { z } from 'zod';
import { pageHead } from '@/lib/autowas';
export const Route = createFileRoute('/account')({ validateSearch:z.object({tab:z.string().optional()}), head:()=>pageHead('Mijn account — demo','Tijdelijke voorbeeldomgeving van Autowascenter, zonder echte aanmelding of opslag.',{path:'/account',noindex:true}),component:Account });
