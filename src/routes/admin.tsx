import { createFileRoute } from '@tanstack/react-router';
import { Admin } from '@/components/autowas/admin';
import { AdminGuard } from '@/components/autowas/admin-access';
import { z } from 'zod';
import { pageHead } from '@/lib/autowas';
// Every admin section is /admin?tab=…; the one AdminGuard checks the API before anything renders.
export const Route = createFileRoute('/admin')({ validateSearch:z.object({tab:z.string().optional(),q:z.string().optional(),status:z.string().optional(),sort:z.string().optional(),view:z.string().optional(),date:z.string().optional()}), head:()=>pageHead('Beheeromgeving','Beveiligde beheeromgeving van Autowascenter, alleen voor medewerkers.',{path:'/admin',noindex:true}),component:AdminRoute });
function AdminRoute(){return <AdminGuard><Admin/></AdminGuard>;}
