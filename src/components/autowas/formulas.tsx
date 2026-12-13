import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Check } from "lucide-react";
import { carwashPrices, carwashTerms, formulas } from "@/lib/autowas";
import { euros } from "@/lib/booking";

/** Lowest listed price per formula across all vehicle groups. */
export function formulaFromPrice(index: number) {
  const prices = carwashPrices
    .map((v) => v.prices[index])
    .filter((p): p is number => typeof p === "number");
  return Math.min(...prices);
}

export function FormulaCards({ linkToPrices = true }: { linkToPrices?: boolean }) {
  return (
    <div className="aw-formulas">
      {formulas.map((f, i) => (
        <article key={f.name} className={`aw-formula ${i === 2 ? "aw-formula--featured" : ""}`}>
          <header>
            <span className="aw-formula__index">0{i + 1}</span>
            {i === 2 && <span className="aw-tag">Meest volledig</span>}
          </header>
          <h3>{f.name}</h3>
          <p>{f.subtitle}</p>
          <div className="aw-formula__price">
            <small>vanaf</small>
            <strong>{euros(formulaFromPrice(i))}</strong>
          </div>
          <ul>
            {f.items.map((item) => (
              <li key={item}>
                <Check size={16} aria-hidden="true" />
                {item}
              </li>
            ))}
          </ul>
          {linkToPrices && (
            <Link to="/carwash" hash="prijzen" className="aw-link">
              Prijs per voertuig <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          )}
        </article>
      ))}
    </div>
  );
}

export function CarwashPriceTable() {
  return (
    <div className="aw-table-wrap">
      <table className="aw-table">
        <caption className="sr-only">
          Carwashprijzen per voertuigtype en formule, inclusief btw
        </caption>
        <thead>
          <tr>
            <th scope="col">Voertuig</th>
            {formulas.map((f) => (
              <th scope="col" key={f.name}>
                {f.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {carwashPrices.map((v) => (
            <tr key={v.name}>
              <th scope="row">
                {v.name}
                <small>{v.example}</small>
              </th>
              {v.prices.map((price, i) => (
                <td key={formulas[i]?.name} data-label={formulas[i]?.name}>
                  {price === null ? (
                    <span className="aw-muted">Op aanvraag</span>
                  ) : (
                    `${v.from ? "vanaf " : ""}${euros(price)}`
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CarwashTerms() {
  const terms = [
    [
      "Zonder reservatie",
      "Kom gewoon langs tijdens de openingsuren. Je hoeft geen afspraak te maken.",
    ],
    [
      "Wax en deurstijlen",
      "Elke wasbeurt bevat wax, en de deurstijlen worden altijd mee gereinigd.",
    ],
    [
      `${carwashTerms.freeExteriorWash}de wasbeurt gratis`,
      `Bij elke ${carwashTerms.freeExteriorWash}de exterieurwasbeurt is de wasbeurt gratis. Vraag ernaar bij je bezoek.`,
    ],
    [
      "6 of 7 zitplaatsen",
      `Toeslag van ${euros(carwashTerms.sevenSeatSurcharge)} op de gekozen formule.`,
    ],
    [
      "Zware vervuiling",
      `Vanaf ${euros(carwashTerms.heavySoilingFrom)} extra, altijd pas na jouw akkoord.`,
    ],
    ["Kofferruimte reinigen", "Een grondige reiniging van de kofferruimte doen we op aanvraag."],
  ] as const;
  return (
    <dl className="aw-terms">
      {terms.map(([title, text]) => (
        <div key={title}>
          <dt>{title}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  );
}
