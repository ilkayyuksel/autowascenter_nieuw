import { Building2, Car, Check, MapPin, ShieldCheck, Warehouse } from "lucide-react";
import {
  ON_LOCATION_MINIMUM,
  euros,
  priceFor,
  services,
  vehicles,
  zones,
  type BookingLocation,
  type Service,
} from "@/lib/booking";

export { ON_LOCATION_MINIMUM };

const interior = services.find((s) => s.id === "interior");

export const detailSections: {
  id: string;
  title: string;
  text: string;
  items: Service[];
  perVehicle?: boolean;
}[] = [
  {
    id: "interieur",
    title: "Dieptereiniging interieur",
    text: "Zetels, tapijten, panelen, naden en moeilijk bereikbare plekken grondig gereinigd. De prijs hangt af van de grootte van je wagen.",
    items: interior ? [interior] : [],
    perVehicle: true,
  },
  {
    id: "exterieur",
    title: "Dieptereiniging exterieur",
    text: "Verder dan een wasbeurt: aandacht voor teer, vliegroest en een kleibehandeling van de lak.",
    items: services.filter((s) => s.id === "exterior"),
  },
  {
    id: "extra",
    title: "Extra behandelingen",
    text: "Gerichte behandelingen als aanvulling. Op locatie alleen in combinatie met een andere exclusieve behandeling.",
    items: services.filter((s) => s.category === "Extra behandelingen"),
  },
  {
    id: "polijsten",
    title: "Polijsten",
    text: "Eén, twee of drie stappen, afgestemd op de staat van de lak. Je kiest één polijstbehandeling; de grootte en staat van de lak bepalen de eindprijs.",
    items: services.filter((s) => s.polish && !s.coating),
  },
  {
    id: "coating",
    title: "Coating",
    text: "Langdurige bescherming voor lak, velgen en ruiten. Op locatie uitsluitend in een overdekte, stofvrije garage.",
    items: services.filter((s) => s.coating),
  },
];

function priceLabel(
  service: Service,
  location: BookingLocation,
  vehicle: (typeof vehicles)[number]["id"] = "compact",
) {
  const price = priceFor(service, vehicle, location);
  return price === null ? "Op aanvraag" : `${service.from ? "vanaf " : ""}${euros(price)}`;
}

export function DetailPriceBoard() {
  return (
    <div className="aw-prices">
      <div className="aw-prices__head" aria-hidden="true">
        <span>Behandeling</span>
        <span>
          <Building2 size={16} /> In het detailcenter
        </span>
        <span>
          <MapPin size={16} /> Bij jou op locatie
        </span>
      </div>
      {detailSections.map((section) => (
        <section
          key={section.id}
          id={section.id}
          className="aw-prices__group"
          aria-labelledby={`prijs-${section.id}`}
        >
          <div className="aw-prices__intro">
            <h3 id={`prijs-${section.id}`}>{section.title}</h3>
            <p>{section.text}</p>
          </div>
          <dl>
            {section.perVehicle
              ? vehicles.map((v) => {
                  const service = section.items[0];
                  if (!service) return null;
                  return (
                    <div className="aw-prices__row" key={v.id}>
                      <dt>{v.name}</dt>
                      <dd data-label="Detailcenter">{priceLabel(service, "Detailcenter", v.id)}</dd>
                      <dd data-label="Op locatie">{priceLabel(service, "Op locatie", v.id)}</dd>
                    </div>
                  );
                })
              : section.items.map((s) => (
                  <div className="aw-prices__row" key={s.id}>
                    <dt>{s.name}</dt>
                    <dd data-label="Detailcenter">{priceLabel(s, "Detailcenter")}</dd>
                    <dd data-label="Op locatie">{priceLabel(s, "Op locatie")}</dd>
                  </div>
                ))}
          </dl>
        </section>
      ))}
      <p className="aw-note">
        Alle prijzen inclusief btw. Behalve bij de interieurreiniging geldt één prijs voor
        personenwagens, SUV’s en bestelwagens; voor caravans en mobilhomes maken we een prijs op
        aanvraag. Je betaalt na de behandeling.
      </p>
    </div>
  );
}

/** Detailcenter versus on-location comparison with the on-location rules. */
export function LocationComparison() {
  return (
    <div className="aw-compare">
      <article>
        <Building2 size={26} aria-hidden="true" />
        <h3>In het detailcenter</h3>
        <p>
          Je brengt je wagen naar Raapstraat 34 in Sint-Niklaas. Alle behandelingen zijn mogelijk,
          ook coating, in een gecontroleerde omgeving.
        </p>
        <ul>
          <li>
            <Check size={16} aria-hidden="true" /> Geen verplaatsingskost
          </li>
          <li>
            <Check size={16} aria-hidden="true" /> Geen minimumbedrag
          </li>
          <li>
            <Check size={16} aria-hidden="true" /> Polijsten en coating zonder extra voorwaarden
          </li>
        </ul>
      </article>
      <article>
        <Car size={26} aria-hidden="true" />
        <h3>Bij jou op locatie</h3>
        <p>
          We komen naar je thuis of je werk. Handig voor wie zijn wagen niet kan of wil missen
          tijdens de dag.
        </p>
        <ul>
          <li>
            <Check size={16} aria-hidden="true" /> Minimum {euros(ON_LOCATION_MINIMUM)} aan
            behandelingen, exclusief verplaatsing
          </li>
          <li>
            <Check size={16} aria-hidden="true" /> Verplaatsingskost volgens je regio
          </li>
          <li>
            <Check size={16} aria-hidden="true" /> Extra behandelingen alleen samen met een andere
            exclusieve behandeling
          </li>
          <li>
            <Warehouse size={16} aria-hidden="true" /> Coating alleen in een overdekte, stofvrije
            garage
          </li>
        </ul>
      </article>
    </div>
  );
}

export function ZoneList({ highlight }: { highlight?: string | null }) {
  return (
    <div className="aw-zones">
      <div className="aw-zones__intro">
        <ShieldCheck size={22} aria-hidden="true" />
        <p>
          De verplaatsingskost komt bovenop je behandeling en telt niet mee voor het minimum van{" "}
          {euros(ON_LOCATION_MINIMUM)}. Je exacte adres bepaalt de zone.
        </p>
      </div>
      <dl>
        {zones.map((z) => (
          <div key={z.id} className={highlight === z.id ? "is-highlighted" : ""}>
            <dt>{z.name}</dt>
            <dd>{z.fee === 0 ? `${euros(0)} verplaatsing` : `+ ${euros(z.fee)}`}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
