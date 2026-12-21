import { Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Clock3, MapPin, ShieldCheck } from "lucide-react";
import { media } from "@/lib/autowas";
import { openEveryDay, shortHours } from "@/lib/site-info";
import { useSiteInfo } from "./site-data";
import { CtaBand, SectionHeading, Visit } from "./layout";
import { FormulaCards } from "./formulas";
import { Reviews } from "./commercial";
import { RegionLinks } from "./regions";
import { Reasons, ServiceOverview, ServicePaths } from "./showcase";
import { LocationComparison } from "./detail-prices";

export function Home() {
  const { addressLine, openingHours } = useSiteInfo();
  return (
    <>
      <section className="aw-hero" aria-labelledby="hero-title">
        <img
          className="aw-hero__image"
          src={media.hero}
          alt="Sfeerbeeld van een glanzende sportwagen in een detailingcenter"
          fetchPriority="high"
          width={1792}
          height={1008}
        />
        <div className="aw-container aw-hero__content">
          <span className="aw-label">Premium carwash & detailing · Sint-Niklaas</span>
          <h1 className="aw-hero__title" id="hero-title">
            Je wagen verdient meer dan een gewone wasbeurt.
          </h1>
          <p className="aw-lead">
            Carwash zonder afspraak in Sint-Niklaas. Exclusieve detailing in ons detailcenter of bij
            jou op locatie.
          </p>
          <div className="aw-actions">
            <Link to="/carwash" className="aw-btn aw-btn--primary">
              Naar de carwash <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <Link to="/exclusieve-detailing" className="aw-btn aw-btn--ghost">
              Exclusieve detailing <ArrowUpRight size={18} aria-hidden="true" />
            </Link>
          </div>
        </div>
        <div className="aw-hero__facts">
          <ul className="aw-container">
            <li>
              <Clock3 size={18} aria-hidden="true" />
              <span>
                <strong>{openEveryDay(openingHours) ? "Elke dag open" : "Openingsuren"}</strong>{" "}
                {shortHours(openingHours)}
              </span>
            </li>
            <li>
              <MapPin size={18} aria-hidden="true" />
              <span>
                <strong>Carwash zonder afspraak</strong> {addressLine}
              </span>
            </li>
            <li>
              <ShieldCheck size={18} aria-hidden="true" />
              <span>
                <strong>Heldere prijzen</strong> Alle prijzen inclusief btw
              </span>
            </li>
          </ul>
        </div>
      </section>

      <section className="aw-section" aria-labelledby="paths-title">
        <div className="aw-container">
          <SectionHeading
            label="Welkom bij Autowascenter"
            title="Wat heeft jouw wagen nodig?"
            id="paths-title"
          >
            <p>
              Een snelle, verzorgde wasbeurt of een grondige behandeling op afspraak. Twee diensten,
              één adres in Sint-Niklaas.
            </p>
          </SectionHeading>
          <ServicePaths />
        </div>
      </section>

      <section className="aw-section aw-section--tint" aria-labelledby="services-title">
        <div className="aw-container aw-story">
          <div>
            <span className="aw-label">Onze diensten</span>
            <h2 className="aw-h2" id="services-title">
              Van wasbeurt tot coating.
            </h2>
            <p className="aw-text">
              Alles voor de verzorging van je wagen, met de hand uitgevoerd en met heldere prijzen.
            </p>
          </div>
          <ServiceOverview />
        </div>
      </section>

      <section className="aw-section aw-section--dark" aria-labelledby="reasons-title">
        <div className="aw-container">
          <SectionHeading
            label="Waarom Autowascenter"
            title="Vakwerk, zonder omwegen."
            id="reasons-title"
          />
          <Reasons />
        </div>
      </section>

      <section className="aw-section" aria-labelledby="formulas-title">
        <div className="aw-container">
          <SectionHeading
            label="Carwash · zonder afspraak"
            title="Drie formules. Eén verzorgde wagen."
            id="formulas-title"
          >
            <p>
              Elke wasbeurt met wax en gereinigde deurstijlen. Bij elke 11de exterieurwasbeurt is de
              wasbeurt gratis.
            </p>
            <Link to="/carwash" hash="prijzen" className="aw-link">
              Alle prijzen per voertuig <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          </SectionHeading>
          <FormulaCards />
        </div>
      </section>

      <section className="aw-feature" aria-labelledby="detailing-title">
        <img
          src={media.coating}
          alt="Sfeerbeeld van een coating op glanzende lak"
          loading="lazy"
          width={1536}
          height={1024}
        />
        <div className="aw-feature__body">
          <span className="aw-label">Exclusieve detailing · op afspraak</span>
          <h2 className="aw-h2" id="detailing-title">
            Voor wie het verschil ziet.
          </h2>
          <p className="aw-text">
            Dieptereiniging van interieur en exterieur, polijsten in één tot drie stappen en coating
            voor langdurige bescherming. Afgestemd op de staat van jouw wagen.
          </p>
          <LocationComparison />
          <div className="aw-actions">
            <Link to="/exclusieve-detailing" hash="boeken" className="aw-btn aw-btn--light">
              Afspraak aanvragen <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <Link to="/exclusieve-detailing" hash="prijzen" className="aw-btn aw-btn--ghost">
              Prijzen detailing
            </Link>
          </div>
        </div>
      </section>

      <Reviews />
      <RegionLinks />
      <Visit />
      <CtaBand
        label="Cadeaubon"
        title="Geef glans cadeau."
        text="Een cadeaubon van Autowascenter: voor iedereen die van zijn wagen houdt. Kies een bedrag en maak hem persoonlijk."
        actions={
          <Link to="/cadeaubon" className="aw-btn aw-btn--light">
            Stel je cadeaubon samen <ArrowRight size={18} aria-hidden="true" />
          </Link>
        }
      />
    </>
  );
}
