import { Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Lightbulb, MessageCircle } from "lucide-react";
import { carwashNearby, regionDirectory, regionFee, regionsFor, type Region } from "@/lib/regions";
import { media } from "@/lib/autowas";
import { euros, type BookingModel } from "@/lib/booking";
import { whatsappLink } from "@/lib/site-info";
import { PageIntro } from "./page-intro";
import { CtaBand, SectionHeading } from "./layout";
import {
  LocationComparison,
  ServiceDescription,
  ZoneList,
  detailSectionsFor,
} from "./detail-prices";
import { CatalogUnavailable, useBookingModel, useSiteInfo } from "./site-data";
import { CarwashTerms, FormulaCards } from "./formulas";

export function RegionLinks() {
  return (
    <section className="aw-section aw-section--tint" aria-labelledby="regions-title">
      <div className="aw-container">
        <SectionHeading
          label="Exclusieve detailing op locatie"
          title="Ook bij jou in de buurt."
          id="regions-title"
        >
          <p>
            We komen naar je thuis of je werk, onder meer in het Waasland, Gent, Antwerpen,
            Mechelen, Brussel, Leuven en aan de kust.
          </p>
          <Link to="/detailing" className="aw-link">
            Alle regio’s en verplaatsingskosten <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        </SectionHeading>
        <ul className="aw-cities">
          {regionDirectory.map((r) => (
            <li key={r.slug}>
              <Link to="/detailing/$stad" params={{ stad: r.slug }}>
                {r.name}
                <ArrowUpRight size={15} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** Travel cost for a region from the live zones; "unknown" when the catalogue is unavailable. */
function feeText(region: Region, model: BookingModel | null) {
  if (region.zone === undefined) return "Nu niet beschikbaar";
  const fee = regionFee(region);
  if (fee === null) return "Op aanvraag";
  const zone = model?.zones.find((z) => z.id === region.zone);
  return fee === 0 ? `${euros(0)}${zone ? ` · ${zone.name}` : ""}` : `+ ${euros(fee)}`;
}

export function RegionIndex() {
  const { business, links } = useSiteInfo();
  const model = useBookingModel();
  const regions = regionsFor(model?.catalog ?? null);
  return (
    <>
      <PageIntro
        label="Exclusieve detailing op locatie"
        title="Wij komen naar jou."
        text="Dieptereiniging, polijsten en coating bij jou thuis of op het werk. Kies je regio en bekijk meteen de verplaatsingskost en de voorwaarden."
        image={media.interior}
        crumbs={[{ label: "Detailing op locatie" }]}
      >
        <Link to="/exclusieve-detailing" hash="boeken" className="aw-btn aw-btn--primary">
          Afspraak aanvragen <ArrowRight size={17} aria-hidden="true" />
        </Link>
      </PageIntro>
      <section className="aw-section" aria-labelledby="zones-title">
        <div className="aw-container">
          <SectionHeading label="Regio’s & verplaatsing" title="Kies je regio." id="zones-title">
            <p>
              De verplaatsingskost is vast per zone en komt bovenop je behandeling. Je exacte adres
              bepaalt de zone.
            </p>
          </SectionHeading>
          {!model && (
            <CatalogUnavailable compact>
              De actuele zones en verplaatsingskosten kunnen we nu niet laden.
            </CatalogUnavailable>
          )}
          <div className="aw-zonegroups">
            {(model?.zones ?? []).map((z) => {
              const inZone = regions.filter((r) => r.zone === z.id);
              if (!inZone.length) return null;
              return (
                <section key={z.id} aria-labelledby={`zone-${z.id}`}>
                  <header>
                    <h3 id={`zone-${z.id}`}>{z.name}</h3>
                    <strong>
                      {z.fee === 0 ? `${euros(0)} verplaatsing` : `+ ${euros(z.fee)}`}
                    </strong>
                  </header>
                  <ul>
                    {inZone.map((r) => (
                      <li key={r.slug}>
                        <Link to="/detailing/$stad" params={{ stad: r.slug }}>
                          Detailing {r.name} <ArrowUpRight size={15} aria-hidden="true" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          <p className="aw-note">
            Staat je gemeente er niet bij? Vraag de verplaatsingskost even na via{" "}
            <a href={links.whatsapp} target="_blank" rel="noreferrer">
              WhatsApp
            </a>{" "}
            of <a href={links.tel}>{business.phone.display}</a>.
          </p>
        </div>
      </section>
      <section className="aw-section aw-section--tint" aria-labelledby="compare-title">
        <div className="aw-container">
          <SectionHeading
            label="Detailcenter of op locatie"
            title="Wat je moet weten."
            id="compare-title"
          />
          <LocationComparison />
        </div>
      </section>
      <CtaBand />
    </>
  );
}

/** On-location prices per category from the live catalogue; extras are shown separately. */
function RegionPrices({ model }: { model: BookingModel }) {
  const sections = detailSectionsFor(model);
  const groups = sections.filter((s) => !s.items.every(model.isExtra));
  const extras = sections.filter((s) => s.items.every(model.isExtra)).flatMap((s) => s.items);
  const boardVehicle = model.vehicles[0]?.id ?? "";
  const label = (service: BookingModel["services"][number], vehicle = boardVehicle) =>
    model.priceLabel(service, vehicle, "Op locatie");
  return (
    <div className="aw-pricecols">
      {groups.map((g) => (
        <section key={g.id} aria-label={g.title}>
          <h3>{g.title}</h3>
          {g.perVehicle && <ServiceDescription text={g.items[0]?.description} />}
          <dl>
            {g.perVehicle && g.items[0]
              ? model.vehicles.map((v) => (
                  <div key={v.id}>
                    <dt>{v.name}</dt>
                    <dd>{label(g.items[0]!, v.id)}</dd>
                  </div>
                ))
              : g.items.map((s) => (
                  <div key={s.id}>
                    <dt>
                      {s.name}
                      <ServiceDescription text={s.description} />
                    </dt>
                    <dd>{label(s)}</dd>
                  </div>
                ))}
          </dl>
        </section>
      ))}
      {extras.length > 0 && (
        <section aria-label="Extra behandelingen">
          <h3>Extra behandelingen</h3>
          <dl>
            {extras.map((s) => (
              <div key={s.id}>
                <dt>
                  {s.name}
                  <ServiceDescription text={s.description} />
                </dt>
                <dd>{label(s)}</dd>
              </div>
            ))}
          </dl>
          <p className="aw-note">Op locatie alleen samen met een andere exclusieve behandeling.</p>
        </section>
      )}
    </div>
  );
}

export function RegionPage({ region: loaded }: { region: Region }) {
  const { business, links } = useSiteInfo();
  const model = useBookingModel();
  const regions = regionsFor(model?.catalog ?? null);
  // The live zone wins over the one resolved in the loader (same catalogue, or a newer one).
  const region = regions.find((r) => r.slug === loaded.slug) ?? loaded;
  const fee = regionFee(region);
  const zoneName = model?.zones.find((z) => z.id === region.zone)?.name;
  const minimum = model ? euros(model.ON_LOCATION_MINIMUM) : null;
  const nearbyCarwash = carwashNearby(region);
  const neighbours = regions
    .filter((r) => r.slug !== region.slug && r.zone === region.zone)
    .slice(0, 6);
  const others = neighbours.length
    ? neighbours
    : regions.filter((r) => r.slug !== region.slug).slice(0, 6);
  return (
    <>
      <PageIntro
        label={`Exclusieve detailing op locatie · ${region.name}`}
        title={
          <>
            Detailing in {region.name}
            <span>
              {region.zone === "local"
                ? "in ons detailcenter of bij jou."
                : "aan huis of op het werk."}
            </span>
          </>
        }
        text={region.intro}
        image={region.zone === "local" ? media.detail : media.interior}
        crumbs={[{ label: "Detailing op locatie", to: "/detailing" }, { label: region.name }]}
      >
        <Link to="/exclusieve-detailing" hash="boeken" className="aw-btn aw-btn--primary">
          Afspraak aanvragen <ArrowRight size={17} aria-hidden="true" />
        </Link>
        <a
          href={whatsappLink(
            links,
            `Hallo Autowascenter, ik heb een vraag over detailing op locatie in ${region.name}.`,
          )}
          target="_blank"
          rel="noreferrer"
          className="aw-btn aw-btn--ghost"
        >
          <MessageCircle size={17} aria-hidden="true" /> Vraag via WhatsApp
        </a>
      </PageIntro>
      <div className="aw-facts">
        <dl className="aw-container">
          <div>
            <dt>Verplaatsing naar {region.name}</dt>
            <dd>{feeText(region, model)}</dd>
          </div>
          <div>
            <dt>Minimum op locatie</dt>
            <dd>{minimum ? `${minimum} aan behandelingen` : "Nu niet beschikbaar"}</dd>
          </div>
          <div>
            <dt>Coating op locatie</dt>
            <dd>In een overdekte, stofvrije garage</dd>
          </div>
          {nearbyCarwash && (
            <div>
              <dt>Carwash</dt>
              <dd>Zonder afspraak, {business.street}</dd>
            </div>
          )}
        </dl>
      </div>
      <section className="aw-section" aria-labelledby="region-story">
        <div className="aw-container aw-story">
          <div>
            <span className="aw-label">{region.focus}</span>
            <h2 className="aw-h2" id="region-story">
              {region.heading}
            </h2>
          </div>
          <div>
            <p className="aw-lead">{region.story}</p>
            <aside className="aw-tip">
              <Lightbulb size={20} aria-hidden="true" />
              <p>
                <strong>Tip voor je afspraak in {region.name}.</strong> {region.advice}
              </p>
            </aside>
          </div>
        </div>
      </section>
      <section className="aw-section aw-section--tint" aria-labelledby="region-prices">
        <div className="aw-container">
          <SectionHeading
            label={`Prijzen op locatie in ${region.name}`}
            title="Heldere tarieven, vooraf gekend."
            id="region-prices"
          >
            <p>
              Prijzen inclusief btw, voor behandelingen bij jou op locatie
              {model?.vehicles[0] ? ` (${model.vehicles[0].name.toLowerCase()})` : ""}. De
              verplaatsing ({feeText(region, model).toLowerCase()}) komt er apart bij.
            </p>
          </SectionHeading>
          {model ? <RegionPrices model={model} /> : <CatalogUnavailable />}
          <div className="aw-actions">
            <Link to="/exclusieve-detailing" hash="boeken" className="aw-btn aw-btn--primary">
              Stel je behandeling samen <ArrowRight size={17} aria-hidden="true" />
            </Link>
            <Link to="/exclusieve-detailing" hash="prijzen" className="aw-link">
              Vergelijk met de prijzen in het detailcenter{" "}
              <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </section>
      <section className="aw-section" aria-labelledby="region-faq">
        <div className="aw-container aw-story">
          <div>
            <span className="aw-label">Veelgestelde vragen</span>
            <h2 className="aw-h2" id="region-faq">
              Detailing op locatie in {region.name}.
            </h2>
            <ZoneList highlight={region.zone ?? null} />
          </div>
          <div className="aw-faq">
            <details open>
              <summary>Wat kost de verplaatsing naar {region.name}?</summary>
              <p>
                {region.zone === undefined
                  ? `De actuele verplaatsingskost voor ${region.name} kunnen we nu niet tonen. Probeer het later opnieuw of vraag het ons.`
                  : fee === null
                    ? `Voor ${region.name} bevestigen we de verplaatsingskost persoonlijk.`
                    : fee === 0
                      ? `In zone ${zoneName ?? region.name} rekenen we geen verplaatsingskost. Je exacte adres bepaalt of je binnen die zone valt.`
                      : `Voor ${region.name} rekenen we ${euros(fee)} verplaatsingskost, bovenop je behandeling. Je exacte adres bepaalt de zone.`}
              </p>
            </details>
            <details>
              <summary>Is er een minimumbedrag?</summary>
              <p>
                Op locatie geldt {minimum ? `een minimum van ${minimum}` : "een minimumbedrag"} aan
                behandelingen. De verplaatsingskost telt daar niet voor mee. In het detailcenter in{" "}
                {business.city} is er geen minimum.
              </p>
            </details>
            <details>
              <summary>Kan ik ook een coating laten aanbrengen bij mij thuis?</summary>
              <p>
                Ja, maar uitsluitend in een overdekte, stofvrije garage. Heb je die niet, dan voeren
                we de coating uit in ons detailcenter aan de {business.street} in {business.city}.
              </p>
            </details>
            <details>
              <summary>Kan ik alleen een extra behandeling boeken?</summary>
              <p>
                Op locatie kunnen extra behandelingen zoals zetelreiniging of ontgeuren alleen samen
                met een andere exclusieve behandeling.
              </p>
            </details>
            {!nearbyCarwash && (
              <details>
                <summary>Doen jullie ook een gewone wasbeurt aan huis?</summary>
                <p>
                  Nee. Op locatie voeren we uitsluitend exclusieve detailing uit: dieptereiniging,
                  polijsten en coating.
                </p>
              </details>
            )}
          </div>
        </div>
      </section>
      {nearbyCarwash && (
        <section className="aw-section aw-section--tint" aria-labelledby="region-carwash">
          <div className="aw-container">
            <SectionHeading
              label={
                region.zone === "local"
                  ? "Carwash in Sint-Niklaas"
                  : `Carwash vlakbij ${region.name}`
              }
              title="Carwash zonder afspraak."
              id="region-carwash"
            >
              <p>
                {region.zone === "local"
                  ? `Onze carwash vind je aan de ${business.street} in ${business.city}. Rijd binnen tijdens de openingsuren, een afspraak is niet nodig.`
                  : `Vanuit ${region.name} rijd je zo naar onze carwash aan de ${business.street} in ${business.city}. Kom langs zonder afspraak.`}
              </p>
              <Link to="/carwash" className="aw-link">
                Alle carwashprijzen <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
            </SectionHeading>
            <FormulaCards />
            <CarwashTerms />
          </div>
        </section>
      )}
      <section className="aw-section" aria-labelledby="region-more">
        <div className="aw-container">
          <SectionHeading
            label="Andere regio’s"
            title={neighbours.length ? "Ook in dezelfde zone." : "Andere regio’s."}
            id="region-more"
          >
            <Link to="/detailing" className="aw-link">
              Alle regio’s <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          </SectionHeading>
          <ul className="aw-cities">
            {others.map((r) => (
              <li key={r.slug}>
                <Link to="/detailing/$stad" params={{ stad: r.slug }}>
                  {r.name}
                  <ArrowUpRight size={15} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>
      <CtaBand title={`Plan je detailing in ${region.name}.`} />
    </>
  );
}
