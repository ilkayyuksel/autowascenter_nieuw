import { useMemo, useState } from "react";
import {
  centsToInput,
  formatCents,
  locationLabel,
  parseEuroInput,
  priceKindLabel,
  type PriceChange,
  type PriceMatrix,
  type PriceRow,
  type ServiceRow,
  type VehicleCategoryRow,
} from "@/lib/admin-api";
import { fetchPublicResource } from "@/lib/public-site";
import { useSiteAuth } from "../admin-access";
import { useAdminSearch } from "../admin";
import {
  ActionDialog,
  Badge,
  Empty,
  Field,
  FlashMessage,
  Loaded,
  Panel,
  useAdminAction,
  useAdminClient,
  useAdminData,
  type Flash,
} from "./ui";

const locations = ["detailcenter", "on_site"] as const;
type Location = (typeof locations)[number];
type Kind = PriceChange["priceKind"];

/** One cell of the matrix as edited: amount as typed in euros. */
type Draft = { available: boolean; priceKind: Kind; amount: string };

const keyOf = (service: string, vehicle: string, location: string) =>
  `${service}|${vehicle}|${location}`;

function draftOf(row: PriceRow | undefined): Draft {
  return row
    ? { available: row.available, priceKind: row.priceKind, amount: centsToInput(row.amountCents) }
    : { available: false, priceKind: "exact", amount: "" };
}

/** A draft as the API expects it, or an error text. */
function toChange(
  service: string,
  vehicle: string,
  location: Location,
  draft: Draft,
  row: PriceRow | undefined,
): PriceChange | string {
  // Not offered without an amount: stored as "on request" without amount (never as € 0).
  const onRequest =
    draft.priceKind === "on_request" || (!draft.available && parseEuroInput(draft.amount) === null);
  const cents = onRequest ? null : parseEuroInput(draft.amount);
  if (!onRequest && cents === null) return "Geef een bedrag in euro, bv. 79 of 79,50.";
  return {
    service,
    vehicle,
    location,
    available: draft.available,
    priceKind: onRequest ? "on_request" : draft.priceKind,
    amountCents: cents,
    expectedVersion: row?.version ?? null,
  };
}

const sameAsRow = (change: PriceChange, row: PriceRow | undefined) =>
  row
    ? row.available === change.available &&
      row.priceKind === change.priceKind &&
      row.amountCents === change.amountCents
    : !change.available;

const describe = (c: { available: boolean; priceKind: string; amountCents: number | null }) =>
  !c.available
    ? "niet aangeboden"
    : c.priceKind === "on_request"
      ? "op aanvraag"
      : `${c.priceKind === "from" ? "vanaf " : ""}${formatCents(c.amountCents)}`;

/**
 * The price matrix of one service: every vehicle category × location. Changes are collected and
 * saved in one `PUT /prices` (all or nothing), then read back from the admin API and checked
 * against the public catalogue the website uses.
 */
export function Prices() {
  const [search, setSearch] = useAdminSearch();
  const services = useAdminData(["services", ""], (c) => c.get<ServiceRow[]>("/services"));
  const vehicles = useAdminData(["/vehicle-categories"], (c) =>
    c.get<VehicleCategoryRow[]>("/vehicle-categories"),
  );
  const service = search.type ?? services.data?.[0]?.slug;

  return (
    <Panel
      title="Prijsmatrix · inclusief btw"
      description="Bedragen in euro inclusief btw; ze worden als hele centen opgeslagen. ‘Vanaf’ toont “vanaf” op de website, ‘Op aanvraag’ toont geen bedrag."
    >
      <Loaded query={services}>
        {(list) =>
          list.length === 0 ? (
            <Empty>Nog geen diensten. Maak eerst een dienst aan.</Empty>
          ) : (
            <>
              <div className="adm-filters">
                <Field label="Dienst">
                  <select value={service} onChange={(e) => setSearch({ type: e.target.value })}>
                    {list.map((s) => (
                      <option key={s.slug} value={s.slug}>
                        {s.name}
                        {s.active ? "" : " (inactief)"}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <Loaded query={vehicles}>
                {(vehicleList) =>
                  service ? (
                    <ServiceMatrix
                      key={service}
                      service={list.find((s) => s.slug === service) ?? list[0]!}
                      vehicles={vehicleList}
                    />
                  ) : null
                }
              </Loaded>
            </>
          )
        }
      </Loaded>
    </Panel>
  );
}

function ServiceMatrix({
  service,
  vehicles,
}: {
  service: ServiceRow;
  vehicles: VehicleCategoryRow[];
}) {
  const api = useAdminClient();
  const { apiOrigin } = useSiteAuth();
  const action = useAdminAction();
  const matrix = useAdminData(["prices", service.slug], (c) =>
    c.get<PriceMatrix>("/prices", { service: service.slug }),
  );
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [confirming, setConfirming] = useState(false);
  const [verify, setVerify] = useState<Flash>(null);

  const rows = useMemo(() => {
    const byKey = new Map<string, PriceRow>();
    for (const row of matrix.data?.prices ?? [])
      byKey.set(keyOf(row.service, row.vehicle, row.location), row);
    return byKey;
  }, [matrix.data]);

  const cells = vehicles.flatMap((v) =>
    locations.map((location) => {
      const key = keyOf(service.slug, v.slug, location);
      const row = rows.get(key);
      const draft = drafts[key] ?? draftOf(row);
      return {
        key,
        vehicle: v,
        location,
        row,
        draft,
        change: toChange(service.slug, v.slug, location, draft, row),
      };
    }),
  );
  const pending = cells.filter(
    (c) => drafts[c.key] && (typeof c.change === "string" || !sameAsRow(c.change, c.row)),
  );
  const invalid = pending.filter((c) => typeof c.change === "string");
  const edit = (key: string, current: Draft, patch: Partial<Draft>) =>
    setDrafts((d) => ({ ...d, [key]: { ...current, ...patch } }));

  /** Reads the public catalogue and reports whether it shows what was saved. */
  async function verifyPublic(changes: PriceChange[]) {
    const vehicleActive = new Map(vehicles.map((v) => [v.slug, v.active]));
    const visible = changes.filter((c) => service.active && vehicleActive.get(c.vehicle));
    if (!visible.length) {
      setVerify({
        kind: "ok",
        text: "Opgeslagen. Deze dienst of voertuigcategorie is inactief, dus de website toont deze prijzen nog niet.",
      });
      return;
    }
    try {
      const catalog = await fetchPublicResource(apiOrigin, "catalog", {
        fetchImpl: (input, init) => fetch(input, { ...init, cache: "no-store" }),
        timeoutMs: 10_000,
      });
      const mismatches = visible.filter((c) => {
        const live = catalog.prices.find(
          (p) => p.service === c.service && p.vehicle === c.vehicle && p.location === c.location,
        );
        return c.available
          ? !live ||
              !live.available ||
              live.priceKind !== c.priceKind ||
              live.amountCents !== c.amountCents
          : Boolean(live?.available);
      });
      setVerify(
        mismatches.length
          ? {
              kind: "error",
              text: `De publieke catalogus toont ${mismatches.length} van de gewijzigde prijzen nog anders. Vernieuw over enkele seconden.`,
            }
          : {
              kind: "ok",
              text: "Gecontroleerd: de publieke catalogus toont de nieuwe prijzen. De website neemt ze binnen ongeveer 30 seconden over.",
            },
      );
    } catch {
      setVerify({
        kind: "error",
        text: "Opgeslagen, maar de publieke catalogus kon niet gecontroleerd worden.",
      });
    }
  }

  const save = async () => {
    const changes = pending
      .map((c) => c.change)
      .filter((c): c is PriceChange => typeof c !== "string");
    const result = await action.run(
      () => api.put<PriceMatrix>("/prices", { changes }),
      `${changes.length} ${changes.length === 1 ? "prijs" : "prijzen"} opgeslagen.`,
    );
    if (!result.ok) return false;
    setDrafts({});
    void verifyPublic(changes);
    return true;
  };

  return (
    <>
      <FlashMessage flash={confirming ? null : action.flash} />
      <FlashMessage flash={verify} />
      {!service.active && (
        <p className="adm-note">
          Deze dienst is inactief: prijzen zijn pas zichtbaar op de website na activeren.
        </p>
      )}
      <Loaded query={matrix}>
        {() => (
          <div className="portal-table">
            <table className="adm-price-table">
              <thead>
                <tr>
                  <th scope="col">Voertuig</th>
                  <th scope="col">Locatie</th>
                  <th scope="col">Aangeboden</th>
                  <th scope="col">Soort</th>
                  <th scope="col">Bedrag (€)</th>
                  <th scope="col">Nu opgeslagen</th>
                </tr>
              </thead>
              <tbody>
                {cells.map(({ key, vehicle, location, row, draft, change }) => (
                  <tr key={key} className={drafts[key] ? "adm-changed" : undefined}>
                    <td>
                      {vehicle.name}
                      {!vehicle.active && <small>inactief</small>}
                    </td>
                    <td>{locationLabel[location]}</td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`${vehicle.name} ${locationLabel[location]} aangeboden`}
                        checked={draft.available}
                        onChange={(e) => edit(key, draft, { available: e.target.checked })}
                      />
                    </td>
                    <td>
                      <select
                        aria-label={`Soort prijs ${vehicle.name} ${locationLabel[location]}`}
                        value={draft.priceKind}
                        disabled={!draft.available}
                        onChange={(e) => edit(key, draft, { priceKind: e.target.value as Kind })}
                      >
                        {(["exact", "from", "on_request"] as const).map((k) => (
                          <option key={k} value={k}>
                            {priceKindLabel[k]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        inputMode="decimal"
                        aria-label={`Bedrag ${vehicle.name} ${locationLabel[location]}`}
                        className="adm-money"
                        value={draft.priceKind === "on_request" ? "" : draft.amount}
                        disabled={draft.priceKind === "on_request"}
                        placeholder={draft.priceKind === "on_request" ? "—" : "0,00"}
                        onChange={(e) => edit(key, draft, { amount: e.target.value })}
                        aria-invalid={drafts[key] && typeof change === "string" ? true : undefined}
                      />
                      {drafts[key] && typeof change === "string" && (
                        <small className="adm-field__error">{change}</small>
                      )}
                    </td>
                    <td>{row ? describe(row) : <Badge tone="neutral">Geen prijs</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Loaded>
      <div className="adm-savebar">
        <span>
          {pending.length === 0
            ? "Geen niet-opgeslagen wijzigingen."
            : `${pending.length} niet-opgeslagen ${pending.length === 1 ? "wijziging" : "wijzigingen"}.`}
        </span>
        <button
          type="button"
          className="button small light"
          disabled={!pending.length}
          onClick={() => setDrafts({})}
        >
          Wijzigingen ongedaan maken
        </button>
        <button
          type="button"
          className="button small"
          disabled={!pending.length || invalid.length > 0}
          onClick={() => {
            action.clear();
            setVerify(null);
            setConfirming(true);
          }}
        >
          Prijzen opslaan
        </button>
      </div>
      {confirming && (
        <ActionDialog
          title="Prijzen opslaan"
          description={`${service.name}: ${pending.length} ${pending.length === 1 ? "wijziging" : "wijzigingen"}.`}
          warning="Nieuwe prijzen gelden meteen op de website en voor nieuwe aanvragen. Bestaande aanvragen behouden hun prijs van het moment van aanvragen."
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setConfirming(false)}
          onSubmit={save}
        >
          <ul className="adm-change-list">
            {pending.map(({ key, vehicle, location, row, change }) =>
              typeof change === "string" ? null : (
                <li key={key}>
                  {vehicle.name} · {locationLabel[location]}: {row ? describe(row) : "geen prijs"} →{" "}
                  <strong>{describe(change)}</strong>
                </li>
              ),
            )}
          </ul>
        </ActionDialog>
      )}
    </>
  );
}
