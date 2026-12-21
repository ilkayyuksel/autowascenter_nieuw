import { Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Check, MapPin } from "lucide-react";
import { carwashIncluded, media } from "@/lib/autowas";
import { euros } from "@/lib/booking";
import { useBookingModel, useSiteInfo } from "./site-data";
import { CarwashPriceTable, CarwashTerms, FormulaCards } from "./formulas";
import { CtaBand, SectionHeading, Visit } from "./layout";
import { Booking } from "./booking";
import { RegionLinks } from "./regions";
import { PageIntro } from "./page-intro";
import { DetailPriceBoard, LocationComparison, ZoneList, detailSectionsFor } from "./detail-prices";

function Facts({ items }: { items: readonly string[] }) {
  return (
    <div className="aw-strip">
      <ul className="aw-container">
        {items.map((item) => (
          <li key={item}>
            <Check size={17} aria-hidden="true" />
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Carwash() {
  const { links, business } = useSiteInfo();
  return (
    <>
      <PageIntro
        label="Carwash · zonder afspraak"
        title="Even binnen. Helemaal proper."
        text={`Een zorgvuldige handwas met wax, wanneer het jou past. Kom gewoon langs aan de ${business.street} in ${business.city}, elke dag van de week.`}
        image={media.wash}
        imageAlt="Sfeerbeeld van een handwas met schuim op een donkere wagen"
        crumbs={[{ label: "Carwash" }]}
      >
        <a href="#prijzen" className="aw-btn aw-btn--primary">
          Bekijk de prijzen <ArrowRight size={17} aria-hidden="true" />
        </a>
        <a href={links.maps} target="_blank" rel="noreferrer" className="aw-btn aw-btn--ghost">
          <MapPin size={17} aria-hidden="true" /> Plan je route
        </a>
      </PageIntro>
      <Facts items={carwashIncluded} />
      <section className="aw-section" aria-labelledby="formulas-title">
        <div className="aw-container">
          <SectionHeading
            label="Drie formules"
            title="Kies de verzorging die past."
            id="formulas-title"
          >
            <p>
              Van een verzorgde buitenkant tot een grondig interieur. Elke formule bevat wax en
              gereinigde deurstijlen.
            </p>
          </SectionHeading>
          <FormulaCards linkToPrices={false} />
        </div>
      </section>
      <section className="aw-section aw-section--tint" id="prijzen" aria-labelledby="prices-title">
        <div className="aw-container">
          <SectionHeading
            label="Prijzen per voertuig"
            title="Alle carwashprijzen."
            id="prices-title"
          >
            <p>
              Alle prijzen zijn inclusief btw. De voorbeelden helpen je om je voertuigtype te
              kiezen; bij twijfel helpen we je ter plaatse.
            </p>
          </SectionHeading>
          <CarwashPriceTable />
          <h3 className="aw-h3 aw-terms-title">Goed om te weten</h3>
          <CarwashTerms />
        </div>
      </section>
      <section className="aw-section" aria-labelledby="how-title">
        <div className="aw-container aw-split aw-split--reverse">
          <img src={media.hero} alt="" loading="lazy" width={1792} height={1008} />
          <div>
            <span className="aw-label">Zo werkt het</span>
            <h2 className="aw-h2" id="how-title">
              Geen afspraak. Geen gedoe.
            </h2>
            <ol className="aw-steps">
              <li>
                <strong>Kom langs</strong>
                <span>Rijd binnen tijdens de openingsuren. Een reservatie is niet nodig.</span>
              </li>
              <li>
                <strong>Kies je formule</strong>
                <span>
                  Exterieur, Compleet of Premium. Toeslagen, zoals bij zware vervuiling, bespreken
                  we altijd eerst met jou.
                </span>
              </li>
              <li>
                <strong>Rij verzorgd weg</strong>
                <span>
                  Je betaalt ter plaatse. Bij elke 11de exterieurwasbeurt is de wasbeurt gratis.
                </span>
              </li>
            </ol>
          </div>
        </div>
      </section>
      <Visit title="De carwash in Sint-Niklaas." />
      <CtaBand
        label="Meer nodig dan een wasbeurt?"
        title="Ontdek exclusieve detailing."
        text="Dieptereiniging, polijsten en coating. In ons detailcenter of bij jou op locatie, altijd op afspraak."
      />
    </>
  );
}

export function Detailing() {
  const model = useBookingModel();
  const sections = model ? detailSectionsFor(model) : [];
  return (
    <>
      <PageIntro
        label="Exclusieve detailing · op afspraak"
        title="Perfectie is persoonlijk."
        text="Dieptereiniging, polijsten en coating, afgestemd op de staat van je wagen. In ons detailcenter in Sint-Niklaas of bij jou thuis of op het werk."
        image={media.detail}
        imageAlt="Sfeerbeeld van een polijstmachine op glanzende lak"
        crumbs={[{ label: "Exclusieve detailing" }]}
      >
        <a href="#boeken" className="aw-btn aw-btn--primary">
          Afspraak aanvragen <ArrowRight size={17} aria-hidden="true" />
        </a>
        <a href="#prijzen" className="aw-btn aw-btn--ghost">
          Bekijk de prijzen
        </a>
      </PageIntro>
      <nav className="aw-strip aw-strip--nav" aria-label="Behandelingen">
        <ul className="aw-container">
          {sections.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`}>{s.title}</a>
            </li>
          ))}
          <li>
            <a href="#op-locatie">Op locatie</a>
          </li>
        </ul>
      </nav>
      <section className="aw-section" aria-labelledby="two-ways">
        <div className="aw-container">
          <SectionHeading
            label="Twee manieren"
            title="In het detailcenter of bij jou."
            id="two-ways"
          >
            <p>
              Dezelfde zorg, waar je wagen ook staat. Op locatie gelden een paar extra voorwaarden;
              die zie je hier meteen.
            </p>
          </SectionHeading>
          <LocationComparison />
        </div>
      </section>
      <section className="aw-duo" aria-label="Sfeerbeelden">
        <figure>
          <img
            src={media.interior}
            alt="Sfeerbeeld van een lederen interieur dat gereinigd wordt"
            loading="lazy"
            width={1536}
            height={1024}
          />
          <figcaption>Dieptereiniging interieur</figcaption>
        </figure>
        <figure>
          <img
            src={media.coating}
            alt="Sfeerbeeld van een coating die op de lak wordt aangebracht"
            loading="lazy"
            width={1536}
            height={1024}
          />
          <figcaption>Coating</figcaption>
        </figure>
      </section>
      <section
        className="aw-section aw-section--tint"
        id="prijzen"
        aria-labelledby="detail-prices-title"
      >
        <div className="aw-container">
          <SectionHeading
            label="Prijzen · inclusief btw"
            title="Behandelingen en tarieven."
            id="detail-prices-title"
          >
            <p>
              Vanaf-prijzen hangen af van de grootte en de staat van je wagen. Wat “op aanvraag” is,
              bekijken we eerst samen.
            </p>
          </SectionHeading>
          <DetailPriceBoard />
        </div>
      </section>
      <section className="aw-section" id="op-locatie" aria-labelledby="location-title">
        <div className="aw-container aw-story">
          <div>
            <span className="aw-label">Service op locatie</span>
            <h2 className="aw-h2" id="location-title">
              Verplaatsingskost per regio.
            </h2>
            <ul className="aw-checklist">
              <li>
                <Check size={16} aria-hidden="true" />{" "}
                {model ? `Minimum ${euros(model.ON_LOCATION_MINIMUM)}` : "Een minimumbedrag"} aan
                behandelingen, exclusief verplaatsing
              </li>
              <li>
                <Check size={16} aria-hidden="true" /> Extra behandelingen alleen samen met een
                andere exclusieve behandeling
              </li>
              <li>
                <Check size={16} aria-hidden="true" /> Coating uitsluitend in een overdekte,
                stofvrije garage
              </li>
            </ul>
            <Link to="/detailing" className="aw-link">
              Bekijk je regio <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          </div>
          <ZoneList />
        </div>
      </section>
      <Booking />
      <RegionLinks />
      <Visit />
    </>
  );
}

export function About() {
  return (
    <>
      <PageIntro
        label="Over Autowascenter"
        title="Gedreven door detail."
        text="Autowascenter is een carwash- en detailingzaak aan de Raapstraat in Sint-Niklaas. We verzorgen wagens met de hand, met tijd en met aandacht."
        image={media.detail}
        imageAlt="Sfeerbeeld van een detailingbehandeling"
        crumbs={[{ label: "Over ons" }]}
      />
      <section className="aw-section" aria-labelledby="story-title">
        <div className="aw-container aw-story">
          <div>
            <span className="aw-label">Ons verhaal</span>
            <h2 className="aw-h2" id="story-title">
              Een propere wagen. Een goed gevoel.
            </h2>
          </div>
          <div>
            <p className="aw-lead">
              Een wagen is voor veel mensen meer dan een vervoermiddel. Het is een investering, een
              werkinstrument of gewoon iets waar je graag in rijdt.
            </p>
            <p className="aw-text">
              Daarom combineren we twee dingen onder één dak. Een carwash waar je zonder afspraak
              binnenrijdt voor een zorgvuldige handwas. En exclusieve detailing voor wie meer wil:
              dieptereiniging, polijsten en coating, in ons detailcenter of bij jou op locatie.
            </p>
          </div>
        </div>
      </section>
      <section className="aw-section aw-section--tint" aria-labelledby="values-title">
        <div className="aw-container">
          <SectionHeading label="Waar we voor staan" title="Zo werken we." id="values-title" />
          <ol className="aw-features">
            <li>
              <span>01</span>
              <h3>Persoonlijke aanpak</h3>
              <p>
                We kijken eerst naar je wagen en luisteren naar wat je wil. Pas dan stellen we een
                behandeling voor, zonder standaardpakket op te dringen.
              </p>
            </li>
            <li>
              <span>02</span>
              <h3>Kwaliteit en zorg</h3>
              <p>
                Handwerk met aandacht voor de details die vaak vergeten worden: deurstijlen, velgen,
                naden en roosters.
              </p>
            </li>
            <li>
              <span>03</span>
              <h3>Professionele werkwijze</h3>
              <p>
                Een vaste werkwijze per behandeling, heldere prijzen vooraf en geen extra’s zonder
                jouw akkoord.
              </p>
            </li>
            <li>
              <span>04</span>
              <h3>Eerlijk advies</h3>
              <p>
                Niet elke wagen heeft het grootste pakket nodig. We raden aan wat zinvol is voor de
                staat en het gebruik van jouw wagen.
              </p>
            </li>
          </ol>
        </div>
      </section>
      <section className="aw-section" aria-labelledby="vision-title">
        <div className="aw-container aw-split">
          <img src={media.coating} alt="" loading="lazy" width={1536} height={1024} />
          <div>
            <span className="aw-label">Onze visie</span>
            <h2 className="aw-h2" id="vision-title">
              Carwash en detailing, elk op hun manier.
            </h2>
            <p className="aw-text">
              Een carwash moet snel, toegankelijk en grondig zijn. Daarom kom je bij ons zonder
              afspraak binnen en kies je uit drie heldere formules.
            </p>
            <p className="aw-text">
              Detailing vraagt tijd. Daar werken we op afspraak, met een behandeling op maat van je
              lak en je interieur. Zo krijgt elke wagen de verzorging die hij echt nodig heeft.
            </p>
            <div className="aw-actions">
              <Link to="/carwash" className="aw-btn aw-btn--primary">
                Naar de carwash
              </Link>
              <Link to="/exclusieve-detailing" className="aw-btn aw-btn--outline">
                Exclusieve detailing
              </Link>
            </div>
          </div>
        </div>
      </section>
      <Visit />
    </>
  );
}
