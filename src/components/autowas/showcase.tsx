import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Check } from "lucide-react";
import { media } from "@/lib/autowas";
import { euros } from "@/lib/booking";
import { formulaFromPrice } from "./formulas";

/** The two customer journeys: drive-in carwash or exclusive detailing by appointment. */
export function ServicePaths() {
  return (
    <div className="aw-paths">
      <article className="aw-path">
        <img src={media.wash} alt="" loading="lazy" width={1536} height={1024} />
        <div className="aw-path__body">
          <span className="aw-label">01 · Carwash</span>
          <h3>Snel proper, zonder afspraak.</h3>
          <p>
            Rijd binnen tijdens de openingsuren en kies Exterieur, Compleet of Premium. Handwas met
            wax, deurstijlen inbegrepen.
          </p>
          <ul>
            <li>
              <Check size={16} aria-hidden="true" /> Vanaf {euros(formulaFromPrice(0))}
            </li>
            <li>
              <Check size={16} aria-hidden="true" /> Elke dag open
            </li>
          </ul>
          <Link to="/carwash" className="aw-btn aw-btn--light">
            Bekijk de carwash <ArrowUpRight size={17} aria-hidden="true" />
          </Link>
        </div>
      </article>
      <article className="aw-path">
        <img src={media.detail} alt="" loading="lazy" width={1536} height={1024} />
        <div className="aw-path__body">
          <span className="aw-label">02 · Exclusieve detailing</span>
          <h3>Grondig, op afspraak.</h3>
          <p>
            Dieptereiniging, polijsten en coating. In ons detailcenter in Sint-Niklaas of bij jou
            thuis of op het werk.
          </p>
          <ul>
            <li>
              <Check size={16} aria-hidden="true" /> Detailcenter of op locatie
            </li>
            <li>
              <Check size={16} aria-hidden="true" /> Heldere prijzen vooraf
            </li>
          </ul>
          <Link to="/exclusieve-detailing" className="aw-btn aw-btn--light">
            Ontdek exclusieve detailing <ArrowUpRight size={17} aria-hidden="true" />
          </Link>
        </div>
      </article>
    </div>
  );
}

const overview = [
  {
    title: "Carwash",
    text: "Exterieur, Compleet of Premium. Handwas met wax, zonder afspraak.",
    to: "/carwash" as const,
    hash: undefined,
  },
  {
    title: "Dieptereiniging interieur",
    text: "Zetels, tapijten en naden grondig gereinigd.",
    to: "/exclusieve-detailing" as const,
    hash: "interieur",
  },
  {
    title: "Dieptereiniging exterieur",
    text: "Teer, vliegroest en een kleibehandeling van de lak.",
    to: "/exclusieve-detailing" as const,
    hash: "exterieur",
  },
  {
    title: "Polijsten",
    text: "Meer glans en minder fijne krasjes, in één tot drie stappen.",
    to: "/exclusieve-detailing" as const,
    hash: "polijsten",
  },
  {
    title: "Coating",
    text: "Langdurige bescherming voor lak, velgen en ruiten.",
    to: "/exclusieve-detailing" as const,
    hash: "coating",
  },
  {
    title: "Bedrijven",
    text: "Wagenparkreiniging aan een vaste prijs per wagen.",
    to: "/bedrijven" as const,
    hash: undefined,
  },
];

export function ServiceOverview() {
  return (
    <ul className="aw-overview">
      {overview.map((item, i) => (
        <li key={item.title}>
          <Link to={item.to} {...(item.hash ? { hash: item.hash } : {})}>
            <span className="aw-overview__index">0{i + 1}</span>
            <span>
              <strong>{item.title}</strong>
              <span>{item.text}</span>
            </span>
            <ArrowUpRight size={18} aria-hidden="true" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

const reasons = [
  [
    "Handwerk met aandacht",
    "Voorwas, handwas met shampoo, wax en met de hand gedroogd. De deurstijlen reinigen we bij elke wasbeurt.",
  ],
  [
    "Zonder afspraak of op afspraak",
    "Voor de carwash kom je gewoon langs. Voor detailing nemen we de tijd die je wagen nodig heeft.",
  ],
  [
    "In ons detailcenter of bij jou",
    "Exclusieve detailing in Sint-Niklaas of op locatie, met een vaste verplaatsingskost per regio.",
  ],
  [
    "Heldere prijzen",
    "Alle prijzen inclusief btw en vooraf gekend. Extra’s zoals zware vervuiling bespreken we altijd eerst met jou.",
  ],
] as const;

export function Reasons() {
  return (
    <ol className="aw-reasons">
      {reasons.map(([title, text], i) => (
        <li key={title}>
          <span>0{i + 1}</span>
          <h3>{title}</h3>
          <p>{text}</p>
        </li>
      ))}
    </ol>
  );
}
