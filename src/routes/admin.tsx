import { createFileRoute } from '@tanstack/react-router';
import { Admin } from '@/components/autowas/admin';
import { z } from 'zod';
import { pageHead } from '@/lib/autowas';
export const Route = createFileRoute('/admin')({ validateSearch:z.object({tab:z.string().optional(),q:z.string().optional(),status:z.string().optional(),sort:z.string().optional(),view:z.string().optional(),date:z.string().optional()}), head:()=>{const head=pageHead('Beheeromgeving — demo','Tijdelijke voorbeeldomgeving van Autowascenter, zonder echte aanmelding of opslag.');return {...head,meta:[...head.meta,{name:'robots',content:'noindex,nofollow'}]}},component:Admin });
