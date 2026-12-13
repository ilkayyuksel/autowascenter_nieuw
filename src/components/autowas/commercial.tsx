import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Gift as GiftIcon,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Star,
} from "lucide-react";
import { PageIntro } from "./page-intro";
import { Brand, ContactList, CtaBand, OpeningHours, SectionHeading, Visit } from "./layout";
import { media } from "@/lib/autowas";
import {
  businessServiceDetails,
  businessServices,
  contactSchema,
  formErrors,
  frequencies,
  giftSchema,
  quoteSchema,
} from "@/lib/commercial";
import { euros } from "@/lib/booking";
import {
  business,
  links,
  mailtoUrl,
  messageBody,
  whatsappUrl,
  type MessageField,
} from "@/lib/site";

function FieldError({ id, value }: { id: string; value: string | undefined }) {
  return value ? (
    <span className="aw-error" id={id}>
      {value}
    </span>
  ) : null;
}

/** Props for an input that is described by its error message when invalid. */
function invalid(errors: Record<string, string>, name: string) {
  return errors[name] ? { "aria-invalid": true as const, "aria-describedby": `${name}-error` } : {};
}

/**
 * Shown after a form validates. There is no backend yet, so the website sends nothing itself: the
 * visitor opens the filled-in message in their own e-mail program or WhatsApp and sends it there.
 */
function Handoff({
  subject,
  fields,
  intro,
}: {
  subject: string;
  fields: readonly MessageField[];
  intro: string;
}) {
  const body = messageBody(intro, fields);
  return (
    <div className="aw-handoff" role="status">
      <strong>Je gegevens zijn volledig.</strong>
      <p>
        Online verzenden via de website is nog niet actief. Verstuur je bericht met één klik via je
        eigen e-mailprogramma of WhatsApp; je tekst staat al klaar. Er is nog niets verzonden.
      </p>
      <div className="aw-actions">
        <a className="aw-btn aw-btn--primary" href={mailtoUrl(subject, body)}>
          <Mail size={17} aria-hidden="true" /> Verstuur via e-mail
        </a>
        <a
          className="aw-btn aw-btn--outline"
          href={whatsappUrl(`${subject}\n\n${body}`)}
          target="_blank"
          rel="noreferrer"
        >
          <MessageCircle size={17} aria-hidden="true" /> Verstuur via WhatsApp
        </a>
      </div>
    </div>
  );
}

export function Reviews() {
  return (
    <section className="aw-section aw-reviews" aria-labelledby="reviews-title">
      <div className="aw-container aw-reviews__grid">
        <div>
          <span className="aw-label">Google Reviews</span>
          <h2 className="aw-h2" id="reviews-title">
            Lees wat klanten over ons schrijven.
          </h2>
          <p className="aw-text">
            We tonen hier geen geselecteerde citaten of zelfgekozen scores. Alle beoordelingen van
            Autowascenter lees je rechtstreeks en ongefilterd op Google.
          </p>
        </div>
        <div className="aw-reviews__panel">
          <Star size={28} aria-hidden="true" />
          <h3>Jouw ervaring telt.</h3>
          <p>
            Was je tevreden over je wasbeurt of behandeling? Een review op Google helpt andere
            autobezitters in de regio bij hun keuze.
          </p>
          <div className="aw-actions">
            <a
              className="aw-btn aw-btn--primary"
              href={links.reviews}
              target="_blank"
              rel="noreferrer"
            >
              Bekijk de reviews op Google <ArrowUpRight size={17} aria-hidden="true" />
            </a>
          </div>
          <small>
            Opent Autowascenter op Google Maps. Daar kun je ook zelf een review schrijven.
          </small>
        </div>
      </div>
    </section>
  );
}

export function Companies() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<MessageField[] | null>(null);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const result = quoteSchema.safeParse({
      ...Object.fromEntries(form),
      services: form.getAll("services"),
    });
    if (!result.success) {
      setErrors(formErrors(result.error));
      setFields(null);
      return;
    }
    const q = result.data;
    setErrors({});
    setFields([
      ["Bedrijf", q.company],
      ["Contactpersoon", q.contact],
      ["E-mail", q.email],
      ["Telefoon", q.phone],
      ["Aantal voertuigen", String(q.count)],
      ["Type voertuigen", q.vehicle],
      ["Gewenste dienstverlening", q.services.join(", ")],
      ["Frequentie", q.frequency],
      ["Extra informatie", q.information],
    ]);
  }
  return (
    <>
      <PageIntro
        label="Autowascenter voor bedrijven"
        title="Een verzorgd wagenpark. Een sterke indruk."
        text="Van bedrijfswagens die elke dag de baan op gaan tot occasions in je showroom: een vaste aanpak en een offerte op maat van jouw voertuigen."
        image={media.hero}
        crumbs={[{ label: "Bedrijven" }]}
      >
        <a href="#offerte" className="aw-btn aw-btn--primary">
          Vraag een offerte aan <ArrowRight size={17} aria-hidden="true" />
        </a>
        <a href={links.tel} className="aw-btn aw-btn--ghost">
          <Phone size={17} aria-hidden="true" /> {business.phone.display}
        </a>
      </PageIntro>
      <section className="aw-section" aria-labelledby="business-services">
        <div className="aw-container">
          <SectionHeading
            label="Diensten voor bedrijven"
            title="Wat we voor je wagenpark doen."
            id="business-services"
          >
            <p>
              Prijs, frequentie en inhoud leggen we samen vast in een offerte op maat. Zo weet je
              vooraf exact waar je aan toe bent.
            </p>
          </SectionHeading>
          <ol className="aw-features">
            {businessServices.map((title, i) => (
              <li key={title}>
                <span>0{i + 1}</span>
                <h3>{title}</h3>
                <p>{businessServiceDetails[i]}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>
      <section className="aw-section aw-section--tint">
        <div className="aw-container aw-split">
          <img src={media.wash} alt="" loading="lazy" width={1536} height={1024} />
          <div>
            <span className="aw-label">Zo werken we samen</span>
            <h2 className="aw-h2">Eén aanspreekpunt. Vaste afspraken.</h2>
            <ol className="aw-steps">
              <li>
                <strong>Vertel ons over je vloot</strong>
                <span>Aantal en type voertuigen, de gewenste verzorging en hoe vaak.</span>
              </li>
              <li>
                <strong>Je ontvangt een offerte op maat</strong>
                <span>Met een vaste prijs per wagen of een maandelijkse formule.</span>
              </li>
              <li>
                <strong>Wij houden je wagens verzorgd</strong>
                <span>Carwash in onze vestiging, detailing in het detailcenter of op locatie.</span>
              </li>
            </ol>
          </div>
        </div>
      </section>
      <section className="aw-section" id="offerte" aria-labelledby="quote-title">
        <div className="aw-container aw-form-layout">
          <div>
            <span className="aw-label">Offerte op maat</span>
            <h2 className="aw-h2" id="quote-title">
              Vraag je offerte aan.
            </h2>
            <p className="aw-text">
              Vul je gegevens in. Liever eerst even overleggen? Bel of stuur ons een bericht.
            </p>
            <ContactList />
          </div>
          <form
            className="aw-form"
            onSubmit={submit}
            onChange={() => setFields(null)}
            noValidate
            aria-labelledby="quote-title"
          >
            <div className="aw-form__row">
              <label className="aw-field">
                <span>Bedrijfsnaam</span>
                <input
                  name="company"
                  autoComplete="organization"
                  required
                  maxLength={100}
                  {...invalid(errors, "company")}
                />
                <FieldError id="company-error" value={errors["company"]} />
              </label>
              <label className="aw-field">
                <span>Contactpersoon</span>
                <input
                  name="contact"
                  autoComplete="name"
                  required
                  maxLength={100}
                  {...invalid(errors, "contact")}
                />
                <FieldError id="contact-error" value={errors["contact"]} />
              </label>
            </div>
            <div className="aw-form__row">
              <label className="aw-field">
                <span>E-mail</span>
                <input
                  type="email"
                  name="email"
                  autoComplete="email"
                  required
                  maxLength={255}
                  {...invalid(errors, "email")}
                />
                <FieldError id="email-error" value={errors["email"]} />
              </label>
              <label className="aw-field">
                <span>Telefoon</span>
                <input
                  type="tel"
                  name="phone"
                  autoComplete="tel"
                  required
                  maxLength={30}
                  {...invalid(errors, "phone")}
                />
                <FieldError id="phone-error" value={errors["phone"]} />
              </label>
            </div>
            <div className="aw-form__row">
              <label className="aw-field">
                <span>Aantal voertuigen</span>
                <input
                  type="number"
                  name="count"
                  min={1}
                  max={100000}
                  step={1}
                  inputMode="numeric"
                  required
                  {...invalid(errors, "count")}
                />
                <FieldError id="count-error" value={errors["count"]} />
              </label>
              <label className="aw-field">
                <span>Type voertuigen</span>
                <input
                  name="vehicle"
                  placeholder="Bv. bestelwagens en personenwagens"
                  maxLength={100}
                  required
                  {...invalid(errors, "vehicle")}
                />
                <FieldError id="vehicle-error" value={errors["vehicle"]} />
              </label>
            </div>
            <fieldset className="aw-fieldset" {...invalid(errors, "services")}>
              <legend>Gewenste dienstverlening</legend>
              {businessServices.map((s) => (
                <label className="aw-check" key={s}>
                  <input type="checkbox" name="services" value={s} />
                  <span>{s}</span>
                </label>
              ))}
              <FieldError id="services-error" value={errors["services"]} />
            </fieldset>
            <label className="aw-field">
              <span>Frequentie</span>
              <select name="frequency" defaultValue={frequencies[0]}>
                {frequencies.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </label>
            <label className="aw-field">
              <span>
                Extra informatie <em>optioneel</em>
              </span>
              <textarea
                name="information"
                rows={4}
                maxLength={2000}
                {...invalid(errors, "information")}
              />
              <FieldError id="information-error" value={errors["information"]} />
            </label>
            <button className="aw-btn aw-btn--primary" type="submit">
              Offerteaanvraag controleren <ArrowRight size={17} aria-hidden="true" />
            </button>
            {fields && (
              <Handoff
                subject="Offerteaanvraag bedrijven"
                intro="Beste Autowascenter, graag ontvang ik een offerte voor ons wagenpark."
                fields={fields}
              />
            )}
          </form>
        </div>
      </section>
      <Visit />
    </>
  );
}

const giftAmounts = [25, 50, 75, 100, 150] as const;

export function Gift() {
  const [amount, setAmount] = useState("50");
  const [custom, setCustom] = useState(false);
  const [recipient, setRecipient] = useState("");
  const [sender, setSender] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string>();
  const [ready, setReady] = useState<MessageField[] | null>(null);
  const value = Number(amount.replace(",", "."));
  const shown = Number.isFinite(value) && value > 0 ? euros(value) : "€ …";

  function submit(e: FormEvent) {
    e.preventDefault();
    const result = giftSchema.shape.amount.safeParse(amount.replace(",", "."));
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? "Kies een geldig bedrag.");
      setReady(null);
      return;
    }
    setError(undefined);
    setReady([
      ["Bedrag", euros(result.data)],
      ["Voor", recipient],
      ["Van", sender],
      ["Boodschap", message],
    ]);
  }
  const resetReady = (fn: () => void) => () => {
    fn();
    setReady(null);
  };

  return (
    <>
      <PageIntro
        label="Cadeaubon"
        title="Geef glans cadeau."
        text="Een cadeaubon van Autowascenter is een geschenk voor iedereen die van zijn wagen houdt. Voor een verjaardag, een bedankje of zomaar."
        crumbs={[{ label: "Cadeaubon" }]}
      >
        <a href="#samenstellen" className="aw-btn aw-btn--primary">
          Stel je cadeaubon samen <ArrowRight size={17} aria-hidden="true" />
        </a>
      </PageIntro>
      <section className="aw-section">
        <div className="aw-container">
          <ol className="aw-features aw-features--three">
            <li>
              <span>01</span>
              <h3>Kies een bedrag</h3>
              <p>Een vast bedrag of een eigen bedrag dat past bij de gelegenheid.</p>
            </li>
            <li>
              <span>02</span>
              <h3>Maak het persoonlijk</h3>
              <p>
                Voeg de naam van de ontvanger en een korte boodschap toe en bekijk meteen het
                resultaat.
              </p>
            </li>
            <li>
              <span>03</span>
              <h3>Vraag je bon aan</h3>
              <p>
                Je stuurt je aanvraag via e-mail of WhatsApp. Betaling en levering spreken we
                persoonlijk met je af.
              </p>
            </li>
          </ol>
        </div>
      </section>
      <section
        className="aw-section aw-section--tint"
        id="samenstellen"
        aria-labelledby="gift-title"
      >
        <div className="aw-container aw-gift">
          <div className="aw-gift__preview">
            <article
              className="aw-giftcard"
              aria-label={`Voorbeeld van een cadeaubon van ${shown}`}
            >
              <div className="aw-giftcard__top">
                <Brand />
                <GiftIcon size={26} aria-hidden="true" />
              </div>
              <span className="aw-giftcard__label">Cadeaubon</span>
              <strong className="aw-giftcard__value">{shown}</strong>
              <p className="aw-giftcard__message">
                {message || "Jouw persoonlijke boodschap verschijnt hier."}
              </p>
              <div className="aw-giftcard__names">
                <span>Voor {recipient || "…"}</span>
                <span>Van {sender || "…"}</span>
              </div>
            </article>
            <p className="aw-note">Voorbeeldweergave. Dit is nog geen geldige cadeaubon.</p>
          </div>
          <form className="aw-form" onSubmit={submit} noValidate aria-labelledby="gift-title">
            <span className="aw-label">Jouw cadeaubon</span>
            <h2 className="aw-h3" id="gift-title">
              Stel je cadeaubon samen.
            </h2>
            <fieldset className="aw-fieldset">
              <legend>Bedrag</legend>
              <div className="aw-amounts">
                {giftAmounts.map((a) => (
                  <button
                    type="button"
                    key={a}
                    aria-pressed={!custom && amount === String(a)}
                    onClick={resetReady(() => {
                      setCustom(false);
                      setAmount(String(a));
                    })}
                  >
                    {euros(a)}
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={custom}
                  onClick={resetReady(() => {
                    setCustom(true);
                    setAmount("");
                  })}
                >
                  Eigen bedrag
                </button>
              </div>
            </fieldset>
            {custom && (
              <label className="aw-field">
                <span>Eigen bedrag in euro</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={amount}
                  maxLength={12}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setReady(null);
                  }}
                  {...(error ? { "aria-invalid": true, "aria-describedby": "amount-error" } : {})}
                />
              </label>
            )}
            <FieldError id="amount-error" value={error} />
            <div className="aw-form__row">
              <label className="aw-field">
                <span>
                  Voor <em>optioneel</em>
                </span>
                <input
                  value={recipient}
                  onChange={(e) => resetReady(() => setRecipient(e.target.value))()}
                  maxLength={100}
                />
              </label>
              <label className="aw-field">
                <span>
                  Van <em>optioneel</em>
                </span>
                <input
                  value={sender}
                  onChange={(e) => resetReady(() => setSender(e.target.value))()}
                  maxLength={100}
                />
              </label>
            </div>
            <label className="aw-field">
              <span>
                Persoonlijke boodschap <em>optioneel</em>
              </span>
              <textarea
                value={message}
                onChange={(e) => resetReady(() => setMessage(e.target.value))()}
                rows={3}
                maxLength={300}
              />
            </label>
            <button type="submit" className="aw-btn aw-btn--primary">
              Cadeaubon aanvragen <ArrowRight size={17} aria-hidden="true" />
            </button>
            <p className="aw-note">
              Online betalen is nog niet mogelijk. Je aanvraag gaat via e-mail of WhatsApp; wij
              nemen contact op voor betaling en levering.
            </p>
            {ready && (
              <Handoff
                subject="Aanvraag cadeaubon"
                intro="Beste Autowascenter, ik wil graag een cadeaubon aanvragen."
                fields={ready}
              />
            )}
          </form>
        </div>
      </section>
      <CtaBand
        label="Liever persoonlijk?"
        title="Kom langs of bel ons voor je cadeaubon."
        text={`Bel ${business.phone.display} of spring binnen aan de ${business.street} in ${business.city}.`}
        actions={
          <>
            <a href={links.tel} className="aw-btn aw-btn--light">
              <Phone size={18} aria-hidden="true" /> {business.phone.display}
            </a>
            <a href={links.maps} target="_blank" rel="noreferrer" className="aw-btn aw-btn--ghost">
              <MapPin size={18} aria-hidden="true" /> Plan je route
            </a>
          </>
        }
      />
    </>
  );
}

/** Loads the Google Maps iframe only after a click, so no third-party request happens before consent. */
function MapEmbed() {
  const [shown, setShown] = useState(false);
  return (
    <div className="aw-map">
      {shown ? (
        <iframe
          title="Autowascenter op Google Maps"
          src={links.mapsEmbed}
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
        />
      ) : (
        <div className="aw-map__placeholder">
          <MapPin size={30} aria-hidden="true" />
          <p>
            {business.street}, {business.postcode} {business.city}
          </p>
          <div className="aw-actions">
            <button type="button" className="aw-btn aw-btn--primary" onClick={() => setShown(true)}>
              Kaart tonen
            </button>
            <a
              href={links.maps}
              target="_blank"
              rel="noreferrer"
              className="aw-btn aw-btn--outline"
            >
              Open in Google Maps <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
          <small>
            De kaart wordt pas geladen als je erop klikt; Google kan dan gegevens verwerken.
          </small>
        </div>
      )}
    </div>
  );
}

function ContactCard({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="aw-contactcard">
      {icon}
      <h3>{title}</h3>
      {children}
    </div>
  );
}

export function Contact() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<MessageField[] | null>(null);
  const [subject, setSubject] = useState("Vraag via de website");
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const result = contactSchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    if (!result.success) {
      setErrors(formErrors(result.error));
      setFields(null);
      return;
    }
    const c = result.data;
    setErrors({});
    setSubject(c.subject);
    setFields([
      ["Naam", c.name],
      ["E-mail", c.email],
      ["Telefoon", c.phone],
      ["Bericht", c.message],
    ]);
  }
  return (
    <>
      <PageIntro
        label="Contact & route"
        title="We helpen je graag verder."
        text="Een vraag over de carwash, een detailingbehandeling of je bedrijfswagens? Bel, stuur een WhatsApp of mail. Of kom gewoon langs."
        crumbs={[{ label: "Contact" }]}
      />
      <section className="aw-section" aria-label="Contactgegevens">
        <div className="aw-container">
          <div className="aw-contactcards">
            <ContactCard icon={<Phone size={24} aria-hidden="true" />} title="Bellen">
              <a href={links.tel} className="aw-big-link">
                {business.phone.display}
              </a>
              <p>Tijdens de openingsuren.</p>
            </ContactCard>
            <ContactCard icon={<MessageCircle size={24} aria-hidden="true" />} title="WhatsApp">
              <a href={links.whatsapp} target="_blank" rel="noreferrer" className="aw-big-link">
                {business.whatsapp.display}
              </a>
              <p>Stuur gerust foto’s van je wagen mee.</p>
            </ContactCard>
            <ContactCard icon={<Mail size={24} aria-hidden="true" />} title="E-mail">
              <a href={links.mail} className="aw-big-link">
                {business.email}
              </a>
              <p>Voor offertes en uitgebreide vragen.</p>
            </ContactCard>
            <ContactCard icon={<MapPin size={24} aria-hidden="true" />} title="Adres">
              <a href={links.maps} target="_blank" rel="noreferrer" className="aw-big-link">
                {business.street}
              </a>
              <p>
                {business.postcode} {business.city}, {business.country}
              </p>
            </ContactCard>
          </div>
          <div className="aw-contact-layout">
            <MapEmbed />
            <div className="aw-contact-side">
              <h2 className="aw-h3">Openingsuren</h2>
              <OpeningHours />
              <p className="aw-text">
                Carwash zonder afspraak tijdens de openingsuren. Exclusieve detailing op afspraak.
              </p>
              <a href={business.instagram.url} target="_blank" rel="noreferrer" className="aw-link">
                Instagram {business.instagram.handle} <ArrowUpRight size={16} aria-hidden="true" />
              </a>
              <p className="aw-note">BTW {business.vat}</p>
            </div>
          </div>
        </div>
      </section>
      <section className="aw-section aw-section--tint" aria-labelledby="contact-form-title">
        <div className="aw-container aw-form-layout">
          <div>
            <span className="aw-label">Contactformulier</span>
            <h2 className="aw-h2" id="contact-form-title">
              Stel je vraag.
            </h2>
            <p className="aw-text">
              We antwoorden zo snel mogelijk. Wil je een afspraak voor detailing? Dan kun je ook
              meteen je behandeling samenstellen.
            </p>
            <Link to="/exclusieve-detailing" hash="boeken" className="aw-link">
              Naar afspraak detailing <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          </div>
          <form
            className="aw-form"
            onSubmit={submit}
            onChange={() => setFields(null)}
            noValidate
            aria-labelledby="contact-form-title"
          >
            <div className="aw-form__row">
              <label className="aw-field">
                <span>Naam</span>
                <input
                  name="name"
                  autoComplete="name"
                  required
                  maxLength={100}
                  {...invalid(errors, "name")}
                />
                <FieldError id="name-error" value={errors["name"]} />
              </label>
              <label className="aw-field">
                <span>E-mail</span>
                <input
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={255}
                  {...invalid(errors, "email")}
                />
                <FieldError id="email-error" value={errors["email"]} />
              </label>
            </div>
            <label className="aw-field">
              <span>
                Telefoon <em>optioneel</em>
              </span>
              <input
                name="phone"
                type="tel"
                autoComplete="tel"
                maxLength={30}
                {...invalid(errors, "phone")}
              />
              <FieldError id="phone-error" value={errors["phone"]} />
            </label>
            <label className="aw-field">
              <span>Onderwerp</span>
              <input name="subject" required maxLength={100} {...invalid(errors, "subject")} />
              <FieldError id="subject-error" value={errors["subject"]} />
            </label>
            <label className="aw-field">
              <span>Bericht</span>
              <textarea
                name="message"
                required
                maxLength={2000}
                rows={5}
                {...invalid(errors, "message")}
              />
              <FieldError id="message-error" value={errors["message"]} />
            </label>
            <button className="aw-btn aw-btn--primary" type="submit">
              Bericht controleren <ArrowRight size={17} aria-hidden="true" />
            </button>
            {fields && <Handoff subject={subject} intro="Beste Autowascenter," fields={fields} />}
          </form>
        </div>
      </section>
      <Reviews />
    </>
  );
}

export function CheckList({ items }: { items: readonly string[] }) {
  return (
    <ul className="aw-checklist">
      {items.map((item) => (
        <li key={item}>
          <Check size={16} aria-hidden="true" />
          {item}
        </li>
      ))}
    </ul>
  );
}
