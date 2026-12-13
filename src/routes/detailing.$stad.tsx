import { createFileRoute, notFound, Link } from '@tanstack/react-router';
import { RegionPage } from '@/components/autowas/regions';
import { getRegion, regionHead } from '@/lib/regions';
export const Route = createFileRoute('/detailing/$stad')({
 loader:({params})=>{const region=getRegion(params.stad);if(!region)throw notFound();return region;},
 head:({loaderData})=>loaderData?regionHead(loaderData):{meta:[{title:'Regio niet gevonden | Autowascenter'},{name:'robots',content:'noindex'}]},
 component:CityPage,
 notFoundComponent:()=> <section className="aw-notfound"><div className="aw-container"><span className="aw-label">Regio niet gevonden</span><h1 className="aw-h1">Deze regio bestaat niet.</h1><p className="aw-lead">Bekijk de regio’s waar we exclusieve detailing op locatie uitvoeren.</p><div className="aw-actions"><Link to="/detailing" className="aw-btn aw-btn--primary">Bekijk alle regio’s</Link><Link to="/contact" className="aw-btn aw-btn--outline">Vraag het ons</Link></div></div></section>,
 errorComponent:()=> <section className="aw-notfound"><div className="aw-container"><h1 className="aw-h1">De regio kon niet worden geladen.</h1><div className="aw-actions"><Link to="/detailing" className="aw-btn aw-btn--primary">Terug naar de regio’s</Link></div></div></section>,
});
function CityPage(){const region=Route.useLoaderData();return <RegionPage region={region}/>}
