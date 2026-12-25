import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Clock3,
  Mail,
  MapPin,
  Menu,
  MessageCircle,
  Phone,
  X,
} from "lucide-react";
import { navigation } from "@/lib/site";
import { brand, logoSize } from "@/lib/autowas";
import { hoursText, shortHours } from "@/lib/site-info";
import { useSiteInfo } from "./site-data";
import { AccountMenu, MobileAccountMenu } from "@/components/autowas/auth";

/**
 * The Autowascenter logo (src/assets/logo.png, served as brand.logo / brand.logoLight). `light` is the
 * variant with white lettering for dark backgrounds (footer, admin sidebar, gift card).
 */
export function Brand({ tone = "dark" }: { tone?: "dark" | "light" }) {
  return (
    <span className="brand">
      <img
        src={tone === "light" ? brand.logoLight : brand.logo}
        alt="Autowascenter"
        width={logoSize.width}
        height={logoSize.height}
        decoding="async"
      />
    </span>
  );
}

export function Header() {
  const { business, links, addressLine, openingHours } = useSiteInfo();
  const [open, setOpen] = useState(false);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", close);
    document.documentElement.classList.add("aw-locked");
    menuRef.current?.querySelector("a")?.focus();
    return () => {
      document.removeEventListener("keydown", close);
      document.documentElement.classList.remove("aw-locked");
    };
  }, [open]);

  return (
    <>
      <a href="#main" className="skip-link">
        Naar de inhoud
      </a>
      <div className="aw-topbar">
        <div className="aw-container">
          <span>
            <MapPin size={14} aria-hidden="true" /> {addressLine}
          </span>
          <span className="aw-topbar__hours">
            <Clock3 size={14} aria-hidden="true" /> {shortHours(openingHours)} · Carwash zonder
            afspraak
          </span>
          <a href={links.tel}>
            <Phone size={14} aria-hidden="true" /> {business.phone.display}
          </a>
        </div>
      </div>
      <header className="aw-header">
        <div className="aw-container aw-header__inner">
          <Link to="/" aria-label="Autowascenter, naar de homepagina" className="aw-header__brand">
            <Brand />
          </Link>
          <nav className="aw-nav" aria-label="Hoofdnavigatie">
            {navigation.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                activeProps={{ className: "is-active", "aria-current": "page" }}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="aw-header__actions">
            <AccountMenu />
            <Link
              to="/exclusieve-detailing"
              hash="boeken"
              className="aw-btn aw-btn--primary aw-btn--sm aw-header__cta"
            >
              Afspraak detailing <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
            <button
              type="button"
              className="aw-burger"
              aria-label={open ? "Menu sluiten" : "Menu openen"}
              aria-expanded={open}
              aria-controls="aw-mobile-menu"
              onClick={() => setOpen(!open)}
            >
              {open ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
            </button>
          </div>
        </div>
        <div
          id="aw-mobile-menu"
          ref={menuRef}
          className={`aw-mobile ${open ? "is-open" : ""}`}
          hidden={!open}
        >
          <nav aria-label="Mobiele navigatie" className="aw-container">
            <Link to="/" activeProps={{ "aria-current": "page" }} activeOptions={{ exact: true }}>
              Home <ArrowRight size={18} aria-hidden="true" />
            </Link>
            {navigation.map((item) => (
              <Link key={item.to} to={item.to} activeProps={{ "aria-current": "page" }}>
                {item.label} <ArrowRight size={18} aria-hidden="true" />
              </Link>
            ))}
            <div className="aw-mobile__contact">
              <Link to="/exclusieve-detailing" hash="boeken" className="aw-btn aw-btn--primary">
                Afspraak exclusieve detailing
              </Link>
              <a href={links.tel} className="aw-btn aw-btn--outline">
                <Phone size={17} aria-hidden="true" /> {business.phone.display}
              </a>
              <MobileAccountMenu onOpenAccount={() => setOpen(false)} />
              <OpeningHours compact />
            </div>
          </nav>
        </div>
      </header>
    </>
  );
}

export function OpeningHours({
  compact = false,
  dark = false,
}: {
  compact?: boolean;
  dark?: boolean;
}) {
  const { openingHours } = useSiteInfo();
  return (
    <dl
      className={`aw-hours ${compact ? "aw-hours--compact" : ""} ${dark ? "aw-hours--dark" : ""}`}
    >
      {openingHours.map((h) => (
        <div key={h.label}>
          <dt>{h.label}</dt>
          <dd>{hoursText(h)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Address, phone, WhatsApp, e-mail and Instagram as working links. */
export function ContactList({ dark = false }: { dark?: boolean }) {
  const { business, links } = useSiteInfo();
  return (
    <ul className={`aw-contact ${dark ? "aw-contact--dark" : ""}`}>
      <li>
        <MapPin size={19} aria-hidden="true" />
        <span>
          <small>Adres</small>
          <a href={links.maps} target="_blank" rel="noreferrer">
            {business.street}, {business.postcode} {business.city}
          </a>
        </span>
      </li>
      <li>
        <Phone size={19} aria-hidden="true" />
        <span>
          <small>Telefoon</small>
          <a href={links.tel}>{business.phone.display}</a>
        </span>
      </li>
      <li>
        <MessageCircle size={19} aria-hidden="true" />
        <span>
          <small>WhatsApp</small>
          <a href={links.whatsapp} target="_blank" rel="noreferrer">
            {business.whatsapp.display}
          </a>
        </span>
      </li>
      <li>
        <Mail size={19} aria-hidden="true" />
        <span>
          <small>E-mail</small>
          <a href={links.mail}>{business.email}</a>
        </span>
      </li>
    </ul>
  );
}

export function SectionHeading({
  label,
  title,
  children,
  id,
}: {
  label: string;
  title: ReactNode;
  children?: ReactNode;
  id?: string;
}) {
  return (
    <div className="aw-heading">
      <div>
        <span className="aw-label">{label}</span>
        <h2 className="aw-h2" id={id}>
          {title}
        </h2>
      </div>
      {children && <div className="aw-heading__aside">{children}</div>}
    </div>
  );
}

/** Address, opening hours and route: the "come and visit" block shared by several pages. */
export function Visit({ title = "Kom langs in Sint-Niklaas." }: { title?: string }) {
  const { links } = useSiteInfo();
  return (
    <section className="aw-section aw-section--dark aw-visit" aria-labelledby="visit-title">
      <div className="aw-container aw-visit__grid">
        <div>
          <span className="aw-label">Bezoek & contact</span>
          <h2 className="aw-h2" id="visit-title">
            {title}
          </h2>
          <p className="aw-text">
            Voor de carwash rijd je zonder afspraak binnen. Exclusieve detailing plannen we op
            afspraak, in het detailcenter of bij jou op locatie.
          </p>
          <div className="aw-actions">
            <a className="aw-btn aw-btn--light" href={links.maps} target="_blank" rel="noreferrer">
              Plan je route <ArrowUpRight size={17} aria-hidden="true" />
            </a>
            <Link to="/contact" className="aw-btn aw-btn--ghost">
              Alle contactgegevens
            </Link>
          </div>
        </div>
        <div className="aw-visit__info">
          <ContactList dark />
          <div>
            <h3 className="aw-h4">Openingsuren</h3>
            <OpeningHours dark />
          </div>
        </div>
      </div>
    </section>
  );
}

export function CtaBand({
  label = "Exclusieve detailing",
  title = "Plan een behandeling voor jouw wagen.",
  text = "Kies je behandeling en vraag je afspraak aan. We bevestigen tijdstip en prijs persoonlijk.",
  actions,
}: {
  label?: string;
  title?: string;
  text?: string;
  /** Replaces the default "book detailing" and WhatsApp buttons. */
  actions?: ReactNode;
}) {
  const { links } = useSiteInfo();
  return (
    <section className="aw-cta">
      <div className="aw-container aw-cta__inner">
        <div>
          <span className="aw-label">{label}</span>
          <h2 className="aw-h2">{title}</h2>
          <p className="aw-text">{text}</p>
        </div>
        <div className="aw-actions">
          {actions ?? (
            <>
              <Link to="/exclusieve-detailing" hash="boeken" className="aw-btn aw-btn--light">
                Afspraak aanvragen <ArrowRight size={18} aria-hidden="true" />
              </Link>
              <a
                href={links.whatsapp}
                target="_blank"
                rel="noreferrer"
                className="aw-btn aw-btn--ghost"
              >
                <MessageCircle size={18} aria-hidden="true" /> WhatsApp
              </a>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export function Footer() {
  const { business, links } = useSiteInfo();
  return (
    <footer className="aw-footer">
      <div className="aw-container aw-footer__grid">
        <div className="aw-footer__brand">
          <Link to="/" aria-label="Autowascenter, naar de homepagina">
            <Brand tone="light" />
          </Link>
          <p>
            Premium carwash zonder afspraak en exclusieve detailing op afspraak, in Sint-Niklaas en
            bij jou op locatie.
          </p>
          <a
            href={business.instagram.url}
            target="_blank"
            rel="noreferrer"
            className="aw-link aw-link--light"
          >
            Instagram {business.instagram.handle} <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </div>
        <nav aria-label="Diensten">
          <h2 className="aw-footer__title">Diensten</h2>
          <Link to="/carwash">Carwash</Link>
          <Link to="/exclusieve-detailing">Exclusieve detailing</Link>
          <Link to="/detailing">Detailing op locatie</Link>
          <Link to="/bedrijven">Bedrijven</Link>
          <Link to="/cadeaubon">Cadeaubon</Link>
        </nav>
        <nav aria-label="Autowascenter">
          <h2 className="aw-footer__title">Autowascenter</h2>
          <Link to="/galerij">Galerij</Link>
          <Link to="/over-ons">Over ons</Link>
          <Link to="/contact">Contact & route</Link>
          <Link to="/detailing/$stad" params={{ stad: "sint-niklaas" }}>
            Sint-Niklaas
          </Link>
          <Link to="/detailing/$stad" params={{ stad: "antwerpen" }}>
            Antwerpen
          </Link>
          <Link to="/detailing/$stad" params={{ stad: "gent" }}>
            Gent
          </Link>
        </nav>
        <div>
          <h2 className="aw-footer__title">Contact</h2>
          <ContactList dark />
        </div>
        <div>
          <h2 className="aw-footer__title">Openingsuren</h2>
          <OpeningHours dark />
          <p className="aw-footer__note">Carwash zonder afspraak. Detailing op afspraak.</p>
        </div>
      </div>
      <div className="aw-container aw-footer__bottom">
        <span>
          © {new Date().getFullYear()} {business.name} · BTW {business.vat}
        </span>
        <span>Alle prijzen inclusief btw. Afbeeldingen zijn sfeerbeelden.</span>
      </div>
      <nav className="aw-quickbar" aria-label="Snel contact">
        <a href={links.tel}>
          <Phone size={18} aria-hidden="true" /> Bellen
        </a>
        <a href={links.whatsapp} target="_blank" rel="noreferrer">
          <MessageCircle size={18} aria-hidden="true" /> WhatsApp
        </a>
        <Link to="/exclusieve-detailing" hash="boeken">
          <ArrowUpRight size={18} aria-hidden="true" /> Afspraak
        </Link>
      </nav>
    </footer>
  );
}
