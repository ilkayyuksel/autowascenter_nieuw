import { Building2, Car, Check, MapPin, ShieldCheck, Warehouse } from "lucide-react";
import {
  euros,
  type BookingLocation,
  type BookingModel,
  type Service,
  type VehicleId,
} from "@/lib/booking";
import { CatalogUnavailable, useBookingModel, useSiteInfo } from "./site-data";

export type DetailSection = {
  id: string;
  title: string;
  text: string;
  items: Service[];
  /** Prices differ per vehicle category: shown per vehicle (interior). */
  perVehicle?: boolean;
};

/**
 * Price board sections from the live catalogue (F4.7): one per service category, in the order and
 * with the names and descriptions the owner manages. A category shows a row per vehicle when its
 * amounts differ between vehicle categories.
 */
export function detailSectionsFor(model: BookingModel): DetailSection[] {
  return model.categories.flatMap((category) => {
    const items = model.services.filter((s) => s.categorySlug === category.id);
    if (!items.length) return [];
    const perVehicle =
      items.length === 1 &&
      new Set(
        model.vehicles
          .map((v) => model.priceFor(items[0]!, v.id, "Detailcenter"))
          .filter((p) => p !== null),
      ).size > 1;
    return [
      {
        id: category.id,
        title: category.name,
        text: category.description,
        items,
        ...(perVehicle ? { perVehicle: true } : {}),
      },
    ];
  });
}

/**
 * F4.14: the owner's description of one service from the live catalogue (admin → Diensten). Empty
 * descriptions render nothing; there is no hard-coded fallback text.
 */
export function ServiceDescription({ text }: { text: string | null | undefined }) {
  const value = text?.trim();
  return value ? (
    <small className="aw-service-desc" data-testid="service-description">
      {value}
    </small>
  ) : null;
}

function priceLabel(
  model: BookingModel,
  service: Service,
  location: BookingLocation,
  vehicle: VehicleId = model.vehicles[0]?.id ?? "",
) {
  return model.priceLabel(service, vehicle, location);
}

export function DetailPriceBoard() {
  const model = useBookingModel();
  if (!model) return <CatalogUnavailable />;
  const sections = detailSectionsFor(model);
  const boardVehicle = model.vehicles[0]?.name.toLowerCase() ?? "personenwagen";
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
      {sections.map((section) => (
        <section
          key={section.id}
          id={section.id}
          className="aw-prices__group"
          aria-labelledby={`prijs-${section.id}`}
        >
          <div className="aw-prices__intro">
            <h3 id={`prijs-${section.id}`}>{section.title}</h3>
            <p>{section.text}</p>
            {section.perVehicle && <ServiceDescription text={section.items[0]?.description} />}
          </div>
          <dl>
            {section.perVehicle
              ? model.vehicles.map((v) => {
                  const service = section.items[0];
                  if (!service) return null;
                  return (
                    <div className="aw-prices__row" key={v.id}>
                      <dt>{v.name}</dt>
                      <dd data-label="Detailcenter">
                        {priceLabel(model, service, "Detailcenter", v.id)}
                      </dd>
                      <dd data-label="Op locatie">
                        {priceLabel(model, service, "Op locatie", v.id)}
                      </dd>
                    </div>
                  );
                })
              : section.items.map((s) => (
                  <div className="aw-prices__row" key={s.id}>
                    <dt>
                      {s.name}
                      <ServiceDescription text={s.description} />
                    </dt>
                    <dd data-label="Detailcenter">{priceLabel(model, s, "Detailcenter")}</dd>
                    <dd data-label="Op locatie">{priceLabel(model, s, "Op locatie")}</dd>
                  </div>
                ))}
          </dl>
        </section>
      ))}
      <p className="aw-note">
        Alle prijzen inclusief btw. Waar geen prijs per voertuig staat, toont het bord de prijs voor
        een {boardVehicle}; je aanvraag toont de prijs voor jouw voertuig. “Op aanvraag” betekent
        dat we de prijs persoonlijk bespreken. Je betaalt na de behandeling.
      </p>
    </div>
  );
}

/** Detailcenter versus on-location comparison with the on-location rules. */
export function LocationComparison() {
  const model = useBookingModel();
  const { business } = useSiteInfo();
  return (
    <div className="aw-compare">
      <article>
        <Building2 size={26} aria-hidden="true" />
        <h3>In het detailcenter</h3>
        <p>
          Je brengt je wagen naar {business.street} in {business.city}. Alle behandelingen zijn
          mogelijk, ook coating, in een gecontroleerde omgeving.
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
            <Check size={16} aria-hidden="true" />{" "}
            {model ? `Minimum ${euros(model.ON_LOCATION_MINIMUM)}` : "Een minimumbedrag"} aan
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
  const model = useBookingModel();
  if (!model)
    return (
      <CatalogUnavailable compact>
        De actuele verplaatsingszones kunnen we nu niet laden.
      </CatalogUnavailable>
    );
  return (
    <div className="aw-zones">
      <div className="aw-zones__intro">
        <ShieldCheck size={22} aria-hidden="true" />
        <p>
          De verplaatsingskost komt bovenop je behandeling en telt niet mee voor het minimum van{" "}
          {euros(model.ON_LOCATION_MINIMUM)}. Je exacte adres bepaalt de zone.
        </p>
      </div>
      <dl>
        {model.zones.map((z) => (
          <div key={z.id} className={highlight === z.id ? "is-highlighted" : ""}>
            <dt>{z.name}</dt>
            <dd>{z.fee === 0 ? `${euros(0)} verplaatsing` : `+ ${euros(z.fee)}`}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
