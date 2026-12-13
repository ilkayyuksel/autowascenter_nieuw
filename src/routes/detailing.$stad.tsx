import { createFileRoute, notFound, Link } from '@tanstack/react-router';
import { RegionPage } from '@/components/autowas/regions';
import { getRegion, regionHead } from '@/lib/regions';
export const Route = createFileRoute('/detailing/$stad')({
 loader:({params})=>{const region=getRegion(params.stad);if(!region)throw notFound();return region;},
 head:({loaderData})=>loaderData?regionHead(loaderData):{meta:[{title:'Regio niet gevonden | Autowascenter'},{name:'robots',content:'noindex'}]},
 component:CityPage,
 notFoundComponent:()=> <section className="section container"><h1>Deze regio bestaat niet.</h1><Link to="/detailing" className="button">Bekijk alle regio’s</Link></section>,
 errorComponent:()=> <section className="section container"><h1>De regio kon niet worden geladen.</h1><Link to="/detailing" className="button">Terug naar de regio’s</Link></section>,
});
function CityPage(){const region=Route.useLoaderData();return <RegionPage region={region}/>}
