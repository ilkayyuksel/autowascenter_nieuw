import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CalendarDays,
  Car,
  Caravan,
  Check,
  Info,
  MapPin,
  Pencil,
  RotateCcw,
  Truck,
} from "lucide-react";
import {
  euros,
  linePrice,
  totalDuration,
  type BookingModel,
  type BookingQuote,
} from "@/lib/booking";
import {
  bookingSteps,
  emptyDraft,
  firstIncompleteStep,
  formatDate,
  LAST_STEP,
  latestPreferredDate,
  locationLabel,
  municipalityFor,
  preferredPeriods,
  prefillCustomer,
  quoteForDraft,
  restoreDraft,
  stepErrors,
  totalLabel,
  travelLabel,
  zoneFor,
  type BookingDraft,
  type StepErrors,
  type StepField,
} from "@/lib/booking-request";
import { normalizedPostcode, type BookingCustomer } from "@/lib/demo-validation";
import {
  bookingPayload,
  expectedTotalCents,
  serverTotalLabel,
  type SubmitResult,
} from "@/lib/public-api";
import { useFormSubmission } from "./form-submit";
import { detailSectionsFor } from "./detail-prices";
import { CatalogUnavailable, useBookingModel, useSiteInfo } from "./site-data";

/** Kept in sessionStorage only, so a later sign-in redirect (Clerk) does not lose the request. */
const DRAFT_KEY = "autowas-booking-request";

/** Icons for the seeded vehicle categories; a category the owner adds later gets the car icon. */
const vehicleIcons: Partial<Record<string, typeof Car>> = {
  compact: Car,
  suv: Car,
  large: Truck,
  camper: Caravan,
};

function dateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function Choice({
  selected,
  disabled,
  onSelect,
  icon,
  title,
  meta,
  children,
  id,
}: {
  selected: boolean;
  disabled?: boolean | undefined;
  onSelect: () => void;
  icon?: ReactNode;
  title: string;
  meta?: ReactNode | undefined;
  children?: ReactNode | undefined;
  id?: string | undefined;
}) {
  return (
    <button
      type="button"
      id={id}
      className={`aw-bk-choice${selected ? " is-selected" : ""}`}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
    >
      {icon && <span className="aw-bk-choice__icon">{icon}</span>}
      <span className="aw-bk-choice__body">
        <span className="aw-bk-choice__title">
          <strong>{title}</strong>
          {meta && <span className="aw-bk-choice__meta">{meta}</span>}
        </span>
        {children && <small>{children}</small>}
      </span>
      <span className="aw-bk-choice__check" aria-hidden="true">
        {selected && <Check size={14} />}
      </span>
    </button>
  );
}

function FieldError({ errors, field }: { errors: StepErrors; field: StepField }) {
  const message = errors[field];
  return message ? (
    <span className="aw-error" id={`bk-${field}-error`}>
      {message}
    </span>
  ) : null;
}

function errorProps(errors: StepErrors, field: StepField) {
  return errors[field]
    ? { "aria-invalid": true as const, "aria-describedby": `bk-${field}-error` }
    : {};
}

function PriceSummary({
  model,
  draft,
  quote,
}: {
  model: BookingModel;
  draft: BookingDraft;
  quote: BookingQuote | null;
}) {
  const vehicle = model.vehicles.find((v) => v.id === draft.vehicle);
  return (
    <div className="aw-bk-summary__inner">
      <span className="aw-label">Jouw prijsindicatie</span>
      <dl className="aw-bk-summary__meta">
        <div>
          <dt>Locatie</dt>
          <dd>{draft.location || "Nog te kiezen"}</dd>
        </div>
        <div>
          <dt>Voertuig</dt>
          <dd>{vehicle?.name ?? "Nog te kiezen"}</dd>
        </div>
      </dl>
      <ul className="aw-bk-lines">
        {quote?.lines.length ? (
          quote.lines.map((line) => (
            <li key={line.service.id}>
              <span>{line.service.name}</span>
              <strong>{linePrice(line)}</strong>
            </li>
          ))
        ) : (
          <li className="aw-bk-lines__empty">Kies een behandeling om je prijs te zien.</li>
        )}
        {draft.location === "Op locatie" && (
          <li>
            <span>Verplaatsing</span>
            <strong>
              {quote?.travelFee === null || quote === null
                ? "Volgt na postcode"
                : quote.travelFee === 0
                  ? "€ 0"
                  : `+ ${euros(quote.travelFee)}`}
            </strong>
          </li>
        )}
      </ul>
      <div className="aw-bk-total" aria-live="polite" data-testid="booking-total">
        <span>
          Totaal
          <small>Inclusief btw</small>
        </span>
        <strong className={quote?.total == null ? "is-text" : undefined}>
          {totalLabel(quote)}
        </strong>
      </div>
      {draft.location === "Op locatie" && quote?.minimum.met === false && (
        <p className="aw-bk-note aw-bk-note--warn">
          Nog {euros(quote.minimum.shortfall)} aan behandelingen nodig voor het minimum van{" "}
          {euros(model.ON_LOCATION_MINIMUM)}. De verplaatsing telt niet mee.
        </p>
      )}
      {quote?.kind === "from" && (
        <p className="aw-bk-note">
          Vanafprijs: de eindprijs hangt af van de grootte en de staat van je wagen. Je hoort de
          exacte prijs vóór we starten.
        </p>
      )}
      {quote?.kind === "on-request" && (
        <p className="aw-bk-note">
          Een of meer onderdelen zijn op aanvraag. We bezorgen je een persoonlijke prijs; we tonen
          daarom geen totaal.
        </p>
      )}
    </div>
  );
}

type BookingProps = { customer?: Partial<BookingCustomer> | undefined };

/**
 * The detailing request wizard (F4.7: vehicles, services, prices, zones and combination rules come
 * from the live API catalogue). Without a catalogue no price is shown at all; the draft stays in
 * sessionStorage, so a retry continues where the customer was.
 */
export function Booking(props: BookingProps = {}) {
  const model = useBookingModel();
  if (!model)
    return (
      <section className="aw-section aw-section--tint aw-bk" id="boeken" aria-labelledby="bk-title">
        <div className="aw-container">
          <header className="aw-bk-head">
            <div>
              <span className="aw-label">Exclusieve detailing · Afspraak aanvragen</span>
              <h2 className="aw-h2" id="bk-title">
                Stel je behandeling samen.
              </h2>
            </div>
          </header>
          <CatalogUnavailable>
            Je aanvraag kan je even niet samenstellen. Wat je al invulde, blijft bewaard.
          </CatalogUnavailable>
        </div>
      </section>
    );
  return <BookingWizard model={model} customer={props.customer} />;
}

function BookingWizard({ model, customer }: BookingProps & { model: BookingModel }) {
  const { business } = useSiteInfo();
  const [draft, setDraft] = useState<BookingDraft>(emptyDraft);
  const [step, setStep] = useState(0);
  const [furthest, setFurthest] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  // F4.5: the request goes to the API; success only after it was stored.
  const { submit, submitting, result, reset } = useFormSubmission("booking-request");
  /** Server total the customer explicitly agreed to after 409 PRICE_CHANGED. */
  const [acceptedTotal, setAcceptedTotal] = useState<number | null | undefined>(undefined);
  const [sent, setSent] = useState<{ reference: string | null } | null>(null);
  const [today, setToday] = useState("");
  const restored = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = sessionStorage.getItem(DRAFT_KEY);
    } catch {
      stored = null;
    }
    const now = dateKey(new Date());
    const draftFromStorage = restoreDraft(
      stored,
      model.vehicles.map((v) => v.id),
    );
    const next = {
      ...draftFromStorage,
      customer: prefillCustomer(draftFromStorage.customer, customer),
    };
    setToday(now);
    setDraft(next);
    if (stored) {
      const open = firstIncompleteStep(model, next, now);
      const resume = open === -1 ? LAST_STEP : open;
      setStep(resume);
      setFurthest(resume);
    }
    restored.current = true;
    // Only on mount: a profile arriving later must not overwrite what the customer typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!restored.current) return;
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      /* storage unavailable: the request simply is not kept */
    }
  }, [draft]);

  const quote = quoteForDraft(model, draft);
  const errors = stepErrors(model, draft, step, today);
  const sections = detailSectionsFor({ ...model, services: model.bookableServices });
  const visibleErrors = showErrors ? errors : {};
  const current = bookingSteps[step] ?? bookingSteps[0];

  function update(patch: Partial<BookingDraft>) {
    // A changed request needs a new price check and a new agreement.
    reset();
    setAcceptedTotal(undefined);
    setDraft((previous) => {
      const next = { ...previous, ...patch };
      if (next.location)
        next.serviceIds = model.allowedSelection(next.serviceIds, next.location, next.garage);
      return next;
    });
  }

  function updateCustomer(patch: Partial<BookingCustomer>) {
    update({ customer: { ...draft.customer, ...patch } });
  }

  function go(target: number) {
    setSent(null);
    setStep(target);
    setFurthest((value) => Math.max(value, target));
    setShowErrors(false);
    requestAnimationFrame(() => {
      sectionRef.current?.scrollIntoView({ block: "start" });
      headingRef.current?.focus({ preventScroll: true });
    });
  }

  function next() {
    const keys = Object.keys(errors) as StepField[];
    if (keys.length) {
      setShowErrors(true);
      const first = keys[0];
      requestAnimationFrame(() => document.getElementById(`bk-${first}`)?.focus());
      return;
    }
    go(step + 1);
  }

  async function send() {
    if (submitting) return;
    const open = firstIncompleteStep(model, draft, today);
    if (open !== -1) {
      go(open);
      setShowErrors(true);
      return;
    }
    // Never resent automatically with a new price: only a total the customer agreed to.
    const expected = acceptedTotal !== undefined ? acceptedTotal : expectedTotalCents(quote);
    const response = await submit(bookingPayload(draft, expected));
    if (response?.kind === "stored") {
      setSent({ reference: response.reference });
      setAcceptedTotal(undefined);
      setDraft({ ...emptyDraft, customer: prefillCustomer(emptyDraft.customer, customer) });
      try {
        sessionStorage.removeItem(DRAFT_KEY);
      } catch {
        /* storage unavailable */
      }
    }
  }

  function restart() {
    setDraft({ ...emptyDraft, customer: prefillCustomer(emptyDraft.customer, customer) });
    reset();
    setAcceptedTotal(undefined);
    setFurthest(0);
    go(0);
  }

  const zone = model.zones.find((z) => z.id === zoneFor(model, draft));
  /** A vehicle category for which no service has a listed price: everything is on request. */
  const onRequestOnly = (vehicle: string) =>
    model.bookableServices.every(
      (service) =>
        model.priceFor(service, vehicle, "Detailcenter") === null &&
        model.priceFor(service, vehicle, "Op locatie") === null,
    );
  const municipality = municipalityFor(draft.postcode);
  const duration =
    draft.vehicle && draft.location
      ? totalDuration(draft.serviceIds, draft.vehicle, undefined, draft.location)
      : null;

  return (
    <section
      className="aw-section aw-section--tint aw-bk"
      id="boeken"
      ref={sectionRef}
      aria-labelledby="bk-title"
    >
      <div className="aw-container">
        <header className="aw-bk-head">
          <div>
            <span className="aw-label">Exclusieve detailing · Afspraak aanvragen</span>
            <h2 className="aw-h2" id="bk-title">
              Stel je behandeling samen.
            </h2>
            <p>
              In zes korte stappen naar een volledige aanvraag met prijsindicatie. Wij bevestigen
              datum en uur persoonlijk.
            </p>
          </div>
          <p className="aw-bk-head__aside">
            <Info size={18} aria-hidden="true" />
            <span>
              Een gewone wasbeurt? De <Link to="/carwash">carwash</Link> werkt zonder afspraak, elke
              dag tijdens de openingsuren.
            </span>
          </p>
        </header>

        <ol className="aw-bk-progress" aria-label="Stappen van je aanvraag">
          {bookingSteps.map((item, index) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => go(index)}
                disabled={index > furthest}
                aria-current={index === step ? "step" : undefined}
                className={
                  index === step ? "is-current" : index < furthest || index < step ? "is-done" : ""
                }
              >
                <span aria-hidden="true">{index < step ? <Check size={13} /> : index + 1}</span>
                <strong>{item.label}</strong>
              </button>
            </li>
          ))}
        </ol>

        <div className="aw-bk-layout">
          <div className="aw-bk-panel">
            <header className="aw-bk-step-head">
              <span>
                Stap {step + 1} van {bookingSteps.length}
              </span>
              <h3 ref={headingRef} tabIndex={-1}>
                {current.title}
              </h3>
            </header>

            {step === 0 && (
              <div className="aw-bk-step">
                <div className="aw-bk-grid aw-bk-grid--2" role="group" aria-label="Locatie">
                  <Choice
                    id="bk-location"
                    selected={draft.location === "Detailcenter"}
                    onSelect={() => update({ location: "Detailcenter" })}
                    icon={<Building2 size={26} />}
                    title="In ons detailcenter"
                    meta="Geen verplaatsing"
                  >
                    {business.street}, {business.postcode} {business.city}. Geen minimumbedrag.
                  </Choice>
                  <Choice
                    selected={draft.location === "Op locatie"}
                    onSelect={() => update({ location: "Op locatie" })}
                    icon={<MapPin size={26} />}
                    title="Bij jou op locatie"
                    meta="Toeslag per zone"
                  >
                    Thuis of op het werk. Minimum {euros(model.ON_LOCATION_MINIMUM)} aan
                    behandelingen, exclusief verplaatsing.
                  </Choice>
                </div>
                <FieldError errors={visibleErrors} field="location" />

                {draft.location === "Op locatie" && (
                  <div className="aw-bk-reveal">
                    <div className="aw-form__row">
                      <label className="aw-field" htmlFor="bk-postcode">
                        Postcode
                        <input
                          id="bk-postcode"
                          inputMode="numeric"
                          autoComplete="postal-code"
                          maxLength={4}
                          placeholder="Bijvoorbeeld 9100"
                          value={draft.postcode}
                          onChange={(e) => update({ postcode: normalizedPostcode(e.target.value) })}
                          {...errorProps(visibleErrors, "postcode")}
                        />
                        <FieldError errors={visibleErrors} field="postcode" />
                      </label>
                      <label className="aw-field" htmlFor="bk-city">
                        <span>
                          Gemeente <em>optioneel</em>
                        </span>
                        <input
                          id="bk-city"
                          autoComplete="address-level2"
                          maxLength={80}
                          placeholder={municipality || "Gemeente"}
                          value={draft.city}
                          onChange={(e) => update({ city: e.target.value })}
                          {...errorProps(visibleErrors, "city")}
                        />
                        <FieldError errors={visibleErrors} field="city" />
                      </label>
                    </div>
                    <label className="aw-field" htmlFor="bk-street">
                      <span>
                        Straat en huisnummer <em>optioneel, mag ook later</em>
                      </span>
                      <input
                        id="bk-street"
                        autoComplete="street-address"
                        maxLength={120}
                        value={draft.street}
                        onChange={(e) => update({ street: e.target.value })}
                        {...errorProps(visibleErrors, "street")}
                      />
                      <FieldError errors={visibleErrors} field="street" />
                    </label>

                    <div className="aw-bk-zone" aria-live="polite">
                      {zone ? (
                        <p>
                          <Check size={18} aria-hidden="true" />
                          <span>
                            Postcode {draft.postcode}
                            {municipality ? ` (${municipality})` : ""} valt in zone{" "}
                            <strong>{zone.name}</strong>:{" "}
                            <strong>
                              {zone.fee === 0
                                ? "geen verplaatsingskost"
                                : `+ ${euros(zone.fee)} verplaatsing`}
                            </strong>
                            .
                          </span>
                        </p>
                      ) : (
                        <p>
                          <Info size={18} aria-hidden="true" />
                          <span>Vul je postcode in; we tonen meteen de verplaatsingskost.</span>
                        </p>
                      )}
                      <ul aria-label="Verplaatsingszones">
                        {model.zones.map((z) => (
                          <li key={z.id} className={zone?.id === z.id ? "is-active" : undefined}>
                            <span>{z.name}</span>
                            <strong>{z.fee === 0 ? "€ 0" : `+ ${euros(z.fee)}`}</strong>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}
              </div>
            )}

            {step === 1 && (
              <div className="aw-bk-step">
                <div className="aw-bk-grid aw-bk-grid--2" role="group" aria-label="Voertuig">
                  {model.vehicles.map((vehicle, index) => {
                    const Icon = vehicleIcons[vehicle.id] ?? Car;
                    return (
                      <Choice
                        key={vehicle.id}
                        id={index === 0 ? "bk-vehicle" : undefined}
                        selected={draft.vehicle === vehicle.id}
                        onSelect={() => update({ vehicle: vehicle.id })}
                        icon={<Icon size={26} />}
                        title={vehicle.name}
                        meta={onRequestOnly(vehicle.id) ? "Op aanvraag" : undefined}
                      >
                        {model.vehicleHints[vehicle.id]}
                      </Choice>
                    );
                  })}
                </div>
                <FieldError errors={visibleErrors} field="vehicle" />
                <label className="aw-field" htmlFor="bk-vehicleModel">
                  <span>
                    Merk en model <em>optioneel</em>
                  </span>
                  <input
                    id="bk-vehicleModel"
                    maxLength={100}
                    placeholder="Bijvoorbeeld het merk, model en bouwjaar"
                    value={draft.vehicleModel}
                    onChange={(e) => update({ vehicleModel: e.target.value })}
                    {...errorProps(visibleErrors, "vehicleModel")}
                  />
                  <FieldError errors={visibleErrors} field="vehicleModel" />
                </label>
                <p className="aw-bk-note">
                  Sommige prijzen hangen af van de categorie. Twijfel je? Kies de categorie die het
                  best past; we stemmen af bij de bevestiging.
                </p>
              </div>
            )}

            {step === 2 && draft.location && draft.vehicle && (
              <div className="aw-bk-step">
                <p className="aw-bk-note">
                  Prijzen volgens ons prijsbord, inclusief btw
                  {draft.location === "Op locatie" ? ", aan het tarief op locatie" : ""}. Je kiest
                  maximaal één polijstbehandeling, met of zonder coating; een nieuwe keuze vervangt
                  de vorige.
                </p>
                {sections.map((section) => {
                  const coatingOnSite =
                    draft.location === "Op locatie" && section.items.some((s) => s.coating);
                  return (
                    <fieldset className="aw-bk-group" key={section.id}>
                      <legend>{section.title}</legend>
                      {section.items.every(model.isExtra) && draft.location === "Op locatie" && (
                        <p className="aw-bk-group__hint">
                          Op locatie alleen samen met een andere exclusieve behandeling.
                        </p>
                      )}
                      {coatingOnSite && (
                        <div
                          className="aw-bk-garage"
                          role="group"
                          aria-labelledby="bk-garage-label"
                        >
                          <p id="bk-garage-label">
                            Coating op locatie kan alleen in een{" "}
                            <strong>overdekte, stofvrije garage</strong>. Is die er?
                          </p>
                          <div className="aw-bk-segment">
                            <button
                              type="button"
                              id="bk-garage"
                              aria-pressed={draft.garage === true}
                              onClick={() => update({ garage: true })}
                            >
                              Ja, die is er
                            </button>
                            <button
                              type="button"
                              aria-pressed={draft.garage === false}
                              onClick={() => update({ garage: false })}
                            >
                              Nee
                            </button>
                          </div>
                          <FieldError errors={visibleErrors} field="garage" />
                          {draft.garage === false && (
                            <p className="aw-bk-group__hint">
                              Coating is dan mogelijk in ons detailcenter. Kies daarvoor bij stap 1
                              “In ons detailcenter”.
                            </p>
                          )}
                        </div>
                      )}
                      <div className="aw-bk-grid aw-bk-grid--2">
                        {section.items.map((service) => {
                          const block = draft.location
                            ? model.selectionBlock(
                                service,
                                draft.serviceIds,
                                draft.location,
                                draft.garage,
                              )
                            : null;
                          const selected = draft.serviceIds.includes(service.id);
                          const price =
                            draft.vehicle && draft.location
                              ? model.priceFor(service, draft.vehicle, draft.location)
                              : null;
                          return (
                            <Choice
                              key={service.id}
                              selected={selected}
                              disabled={!selected && block !== null}
                              onSelect={() =>
                                update({
                                  serviceIds: model.toggleService(draft.serviceIds, service.id),
                                })
                              }
                              title={service.name}
                              meta={linePrice({
                                service: {
                                  ...service,
                                  from:
                                    draft.vehicle && draft.location
                                      ? model.priceKindFor(
                                          service,
                                          draft.vehicle,
                                          draft.location,
                                        ) === "from"
                                      : service.from,
                                },
                                price,
                              })}
                            >
                              {!selected && block ? block : undefined}
                            </Choice>
                          );
                        })}
                      </div>
                    </fieldset>
                  );
                })}
                {visibleErrors.services && (
                  <p className="aw-error" role="alert" id="bk-services">
                    {visibleErrors.services}
                  </p>
                )}
              </div>
            )}

            {step === 3 && (
              <div className="aw-bk-step">
                <p className="aw-bk-note aw-bk-note--strong">
                  <CalendarDays size={18} aria-hidden="true" />
                  <span>
                    Je kiest een <strong>voorkeur</strong>, geen vast tijdslot. We controleren onze
                    planning en bevestigen datum en uur persoonlijk.
                  </span>
                </p>
                <div className="aw-form__row">
                  <label className="aw-field" htmlFor="bk-date">
                    Voorkeursdatum
                    <input
                      id="bk-date"
                      type="date"
                      min={today || undefined}
                      max={today ? latestPreferredDate(today) : undefined}
                      value={draft.date}
                      onChange={(e) => update({ date: e.target.value })}
                      {...errorProps(visibleErrors, "date")}
                    />
                    <FieldError errors={visibleErrors} field="date" />
                  </label>
                  <label className="aw-field" htmlFor="bk-alternativeDate">
                    <span>
                      Alternatieve datum <em>optioneel</em>
                    </span>
                    <input
                      id="bk-alternativeDate"
                      type="date"
                      min={today || undefined}
                      max={today ? latestPreferredDate(today) : undefined}
                      value={draft.alternativeDate}
                      onChange={(e) => update({ alternativeDate: e.target.value })}
                      {...errorProps(visibleErrors, "alternativeDate")}
                    />
                    <FieldError errors={visibleErrors} field="alternativeDate" />
                  </label>
                </div>
                <fieldset className="aw-fieldset">
                  <legend>Voorkeursperiode</legend>
                  <div className="aw-bk-grid aw-bk-grid--3">
                    {preferredPeriods.map((period, index) => (
                      <Choice
                        key={period.id}
                        id={index === 0 ? "bk-period" : undefined}
                        selected={draft.period === period.id}
                        onSelect={() => update({ period: period.id })}
                        title={period.label}
                      >
                        {period.hint}
                      </Choice>
                    ))}
                  </div>
                </fieldset>
                <p className="aw-bk-note">
                  {duration === null
                    ? "De behandelingsduur stemmen we persoonlijk met je af wanneer we je aanvraag bevestigen."
                    : `Geschatte behandelingsduur: ${duration} minuten.`}
                </p>
              </div>
            )}

            {step === 4 && (
              <div className="aw-bk-step">
                <div className="aw-form__row">
                  <label className="aw-field" htmlFor="bk-firstName">
                    Voornaam
                    <input
                      id="bk-firstName"
                      autoComplete="given-name"
                      maxLength={60}
                      value={draft.customer.firstName}
                      onChange={(e) => updateCustomer({ firstName: e.target.value })}
                      {...errorProps(visibleErrors, "firstName")}
                    />
                    <FieldError errors={visibleErrors} field="firstName" />
                  </label>
                  <label className="aw-field" htmlFor="bk-lastName">
                    Familienaam
                    <input
                      id="bk-lastName"
                      autoComplete="family-name"
                      maxLength={80}
                      value={draft.customer.lastName}
                      onChange={(e) => updateCustomer({ lastName: e.target.value })}
                      {...errorProps(visibleErrors, "lastName")}
                    />
                    <FieldError errors={visibleErrors} field="lastName" />
                  </label>
                </div>
                <div className="aw-form__row">
                  <label className="aw-field" htmlFor="bk-email">
                    E-mailadres
                    <input
                      id="bk-email"
                      type="email"
                      autoComplete="email"
                      maxLength={255}
                      value={draft.customer.email}
                      onChange={(e) => updateCustomer({ email: e.target.value })}
                      {...errorProps(visibleErrors, "email")}
                    />
                    <FieldError errors={visibleErrors} field="email" />
                  </label>
                  <label className="aw-field" htmlFor="bk-phone">
                    Telefoonnummer
                    <input
                      id="bk-phone"
                      type="tel"
                      autoComplete="tel"
                      maxLength={30}
                      value={draft.customer.phone}
                      onChange={(e) => updateCustomer({ phone: e.target.value })}
                      {...errorProps(visibleErrors, "phone")}
                    />
                    <FieldError errors={visibleErrors} field="phone" />
                  </label>
                </div>
                <label className="aw-field" htmlFor="bk-notes">
                  <span>
                    Opmerkingen <em>optioneel</em>
                  </span>
                  <textarea
                    id="bk-notes"
                    rows={4}
                    maxLength={1000}
                    placeholder="Bijvoorbeeld de staat van het interieur, hardnekkige vlekken of praktische info over de locatie."
                    value={draft.customer.notes}
                    onChange={(e) => updateCustomer({ notes: e.target.value })}
                    {...errorProps(visibleErrors, "notes")}
                  />
                  <FieldError errors={visibleErrors} field="notes" />
                </label>
              </div>
            )}

            {sent && (
              <div className="aw-handoff aw-handoff--ok" role="status" data-testid="booking-sent">
                <strong>Je boekingsaanvraag is ontvangen.</strong>
                <p>
                  Wij hebben je boekingsaanvraag ontvangen. Je afspraak is nog niet definitief
                  bevestigd. We nemen contact met je op om de prijs, de datum en het uur samen vast
                  te leggen.
                </p>
                {sent.reference && (
                  <p>
                    Je referentie: <strong>{sent.reference}</strong>. Je ontvangt ook een
                    ontvangstbevestiging per e-mail.
                  </p>
                )}
              </div>
            )}

            {step === 5 && !sent && (
              <div className="aw-bk-step">
                <dl className="aw-bk-review">
                  {[
                    { label: "Locatie", value: locationLabel(draft, business), to: 0 },
                    {
                      label: "Voertuig",
                      value: [
                        model.vehicles.find((v) => v.id === draft.vehicle)?.name,
                        draft.vehicleModel.trim(),
                      ]
                        .filter(Boolean)
                        .join(" · "),
                      to: 1,
                    },
                    {
                      label: "Behandelingen",
                      value:
                        quote?.lines
                          .filter((l) => !model.isExtra(l.service))
                          .map((l) => l.service.name)
                          .join(", ") || "—",
                      to: 2,
                    },
                    {
                      label: "Extra behandelingen",
                      value:
                        quote?.lines
                          .filter((l) => model.isExtra(l.service))
                          .map((l) => l.service.name)
                          .join(", ") || "Geen",
                      to: 2,
                    },
                    {
                      label: "Voorkeursdatum",
                      value: [
                        formatDate(draft.date),
                        draft.alternativeDate ? `of ${formatDate(draft.alternativeDate)}` : "",
                      ]
                        .filter(Boolean)
                        .join(" "),
                      to: 3,
                    },
                    {
                      label: "Voorkeursperiode",
                      value: preferredPeriods.find((p) => p.id === draft.period)?.label ?? "",
                      to: 3,
                    },
                    {
                      label: "Gegevens",
                      value: `${draft.customer.firstName} ${draft.customer.lastName} · ${draft.customer.email} · ${draft.customer.phone}`,
                      to: 4,
                    },
                    { label: "Verplaatsing", value: travelLabel(model, draft, quote), to: 0 },
                  ].map((row) => (
                    <div key={row.label}>
                      <dt>{row.label}</dt>
                      <dd>{row.value || "—"}</dd>
                      <button type="button" className="aw-bk-edit" onClick={() => go(row.to)}>
                        <Pencil size={14} aria-hidden="true" /> Wijzig
                        <span className="aw-sr"> {row.label.toLowerCase()}</span>
                      </button>
                    </div>
                  ))}
                </dl>
                {draft.customer.notes.trim() && (
                  <p className="aw-bk-note">
                    <strong>Opmerkingen:</strong> {draft.customer.notes}
                  </p>
                )}
                <ul className="aw-bk-facts">
                  <li>
                    <Check size={16} aria-hidden="true" /> Dit is een aanvraag. Je afspraak ligt pas
                    vast na onze bevestiging van datum en uur.
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" /> Geen online betaling en geen voorschot.
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" /> Behandelingsduur:{" "}
                    {duration === null
                      ? "stemmen we persoonlijk met je af."
                      : `${duration} minuten.`}
                  </li>
                </ul>

                <BookingSubmitFeedback
                  result={result}
                  acceptedTotal={acceptedTotal}
                  onAccept={setAcceptedTotal}
                />
              </div>
            )}

            {quote?.lines.length ? (
              // Mobile-only repeat of the summary total; the summary below stays the accessible source.
              <div className="aw-bk-mobile-total" aria-hidden="true">
                <span>Totaal</span>
                <strong className={quote.total == null ? "is-text" : undefined}>
                  {totalLabel(quote)}
                </strong>
              </div>
            ) : null}

            <div className="aw-bk-actions">
              {step > 0 ? (
                <button
                  type="button"
                  className="aw-btn aw-btn--outline"
                  onClick={() => go(step - 1)}
                >
                  <ArrowLeft size={17} aria-hidden="true" /> Terug
                </button>
              ) : (
                <span />
              )}
              {step < LAST_STEP ? (
                <button type="button" className="aw-btn aw-btn--primary" onClick={next}>
                  Verder <ArrowRight size={17} aria-hidden="true" />
                </button>
              ) : sent ? (
                <span />
              ) : (
                <button
                  type="button"
                  className="aw-btn aw-btn--primary"
                  onClick={() => void send()}
                  disabled={
                    submitting ||
                    (result?.kind === "price-changed" && acceptedTotal !== result.quote.totalCents)
                  }
                  aria-busy={submitting}
                >
                  {submitting ? "Bezig met versturen…" : "Aanvraag versturen"}{" "}
                  <ArrowRight size={17} aria-hidden="true" />
                </button>
              )}
            </div>
            {furthest > 0 && (
              <button type="button" className="aw-bk-restart" onClick={restart}>
                <RotateCcw size={14} aria-hidden="true" /> Opnieuw beginnen
              </button>
            )}
          </div>

          <aside className="aw-bk-summary" aria-label="Prijsindicatie">
            <PriceSummary model={model} draft={draft} quote={quote} />
          </aside>
        </div>
      </div>
    </section>
  );
}

/**
 * Outcome of sending the wizard (F4.5). On 409 PRICE_CHANGED the server's own price is shown and
 * the customer must agree to it explicitly before sending again; nothing is resent automatically.
 */
function BookingSubmitFeedback({
  result,
  acceptedTotal,
  onAccept,
}: {
  result: SubmitResult | null;
  acceptedTotal: number | null | undefined;
  onAccept: (totalCents: number | null) => void;
}) {
  if (!result || result.kind === "stored") return null;
  if (result.kind === "price-changed") {
    const agreed = acceptedTotal === result.quote.totalCents;
    return (
      <div className="aw-handoff aw-handoff--error" role="alert" data-testid="price-changed">
        <strong>De prijs is gewijzigd.</strong>
        <p>
          Volgens onze actuele tarieven is de prijsindicatie nu{" "}
          <strong>{serverTotalLabel(result.quote, euros)}</strong> (incl. btw). Je aanvraag is nog
          niet verstuurd.
        </p>
        {agreed ? (
          <p>
            Je gaat akkoord met deze prijsindicatie. Klik op Aanvraag versturen om te versturen.
          </p>
        ) : (
          <button
            type="button"
            className="aw-btn aw-btn--outline"
            onClick={() => onAccept(result.quote.totalCents)}
          >
            Ik ga akkoord met deze prijsindicatie
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="aw-handoff aw-handoff--error" role="alert">
      <strong>Je aanvraag is niet verstuurd.</strong>
      <p>
        {result.kind === "duplicate" && result.reference
          ? `${result.message} Je referentie: ${result.reference}.`
          : result.kind === "invalid" && Object.keys(result.fields).length
            ? `${result.message} ${Object.values(result.fields).join(" ")}`
            : result.message}
      </p>
    </div>
  );
}
