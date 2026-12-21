import { useState } from "react";
import {
  durationSourceLabel,
  formatMinutes,
  locationLabel,
  parseMinutesInput,
  type DurationChange,
  type DurationOverview,
  type DurationSetting,
  type ServiceRow,
  type VehicleCategoryRow,
} from "@/lib/admin-api";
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
} from "./ui";

type Scope = { vehicle: string | null; location: "detailcenter" | "on_site" | null };
const scopeKey = (s: Scope) => `${s.vehicle ?? "*"}|${s.location ?? "*"}`;
const columns: Scope["location"][] = [null, "detailcenter", "on_site"];

const scopeLabel = (s: Scope, vehicles: VehicleCategoryRow[]) =>
  `${s.vehicle ? (vehicles.find((v) => v.slug === s.vehicle)?.name ?? s.vehicle) : "Alle voertuigen"} · ${
    s.location ? locationLabel[s.location] : "beide locaties"
  }`;

/**
 * Treatment durations per service. A setting applies to a scope (all vehicles or one, both
 * locations or one); the most specific one wins. An empty field means "not set": nothing is
 * filled in automatically, and a combination without a duration cannot be scheduled.
 */
export function Durations() {
  const [search, setSearch] = useAdminSearch();
  const services = useAdminData(["services", ""], (c) => c.get<ServiceRow[]>("/services"));
  const vehicles = useAdminData(["/vehicle-categories"], (c) =>
    c.get<VehicleCategoryRow[]>("/vehicle-categories"),
  );
  const all = useAdminData(["service-durations", ""], (c) =>
    c.get<DurationOverview>("/service-durations"),
  );
  const service = search.type ?? services.data?.[0]?.slug;

  return (
    <Panel
      title="Behandelingsduur"
      description="In hele minuten. Volgorde: voertuig + locatie, dan voertuig, dan locatie, dan algemeen. Een leeg veld is ‘niet ingesteld’."
    >
      {all.data && (
        <p className={all.data.notConfiguredCount ? "adm-warning" : "adm-note"} role="note">
          {all.data.notConfiguredCount
            ? `${all.data.notConfiguredCount} aangeboden combinaties (dienst × voertuig × locatie) hebben nog geen duur. Aanvragen daarvoor kunnen niet ingepland worden.`
            : "Elke aangeboden combinatie heeft een duur."}
        </p>
      )}
      <Loaded query={services}>
        {(list) =>
          list.length === 0 ? (
            <Empty>Nog geen diensten.</Empty>
          ) : (
            <>
              <div className="adm-filters">
                <Field label="Dienst">
                  <select value={service} onChange={(e) => setSearch({ type: e.target.value })}>
                    {list.map((s) => {
                      const missing = all.data?.effective.filter(
                        (e) => e.service === s.slug && e.offered && e.status === "not_configured",
                      ).length;
                      return (
                        <option key={s.slug} value={s.slug}>
                          {s.name}
                          {missing ? ` — ${missing} zonder duur` : ""}
                        </option>
                      );
                    })}
                  </select>
                </Field>
              </div>
              <Loaded query={vehicles}>
                {(vehicleList) =>
                  service ? (
                    <ServiceDurations key={service} service={service} vehicles={vehicleList} />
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

function ServiceDurations({
  service,
  vehicles,
}: {
  service: string;
  vehicles: VehicleCategoryRow[];
}) {
  const api = useAdminClient();
  const action = useAdminAction();
  const overview = useAdminData(["service-durations", service], (c) =>
    c.get<DurationOverview>("/service-durations", { service }),
  );
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);

  const settings = new Map<string, DurationSetting>();
  for (const s of overview.data?.settings ?? []) settings.set(scopeKey(s), s);
  const scopes: Scope[] = [null, ...vehicles.map((v) => v.slug)].flatMap((vehicle) =>
    columns.map((location) => ({ vehicle, location })),
  );
  const changes = scopes.flatMap((scope) => {
    const key = scopeKey(scope);
    if (!(key in drafts)) return [];
    const current = settings.get(key);
    const text = drafts[key]!.trim();
    const minutes = text === "" ? null : parseMinutesInput(text);
    const invalid = text !== "" && minutes === null;
    if (!invalid && (current?.durationMinutes ?? null) === minutes) return [];
    return [
      {
        scope,
        current,
        invalid,
        change: {
          service,
          vehicle: scope.vehicle,
          location: scope.location,
          durationMinutes: minutes,
          expectedVersion: current?.version ?? null,
        } satisfies DurationChange,
      },
    ];
  });
  const invalid = changes.some((c) => c.invalid);

  const cell = (scope: Scope) => {
    const key = scopeKey(scope);
    const value = drafts[key] ?? settings.get(key)?.durationMinutes?.toString() ?? "";
    const bad =
      key in drafts && drafts[key]!.trim() !== "" && parseMinutesInput(drafts[key]!) === null;
    return (
      <td key={key} className={key in drafts ? "adm-changed" : undefined}>
        <input
          inputMode="numeric"
          className="adm-minutes"
          aria-label={`Minuten ${scopeLabel(scope, vehicles)}`}
          placeholder="niet ingesteld"
          value={value}
          aria-invalid={bad || undefined}
          onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
        />
        {bad && <small className="adm-field__error">Hele minuten, 1 tot 1440.</small>}
      </td>
    );
  };

  return (
    <>
      <FlashMessage flash={confirming ? null : action.flash} />
      <Loaded query={overview}>
        {(data) => (
          <>
            <h3 className="adm-subhead">Instellingen (minuten)</h3>
            <div className="portal-table">
              <table className="adm-duration-table">
                <thead>
                  <tr>
                    <th scope="col">Voertuig</th>
                    <th scope="col">Beide locaties</th>
                    <th scope="col">Detailcenter</th>
                    <th scope="col">Op locatie</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Algemeen (alle voertuigen)</th>
                    {columns.map((location) => cell({ vehicle: null, location }))}
                  </tr>
                  {vehicles.map((v) => (
                    <tr key={v.slug}>
                      <th scope="row">
                        {v.name}
                        {!v.active && <small>inactief</small>}
                      </th>
                      {columns.map((location) => cell({ vehicle: v.slug, location }))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="adm-savebar">
              <span>
                {changes.length
                  ? `${changes.length} niet-opgeslagen ${changes.length === 1 ? "wijziging" : "wijzigingen"}.`
                  : "Geen niet-opgeslagen wijzigingen."}
              </span>
              <button
                type="button"
                className="button small light"
                disabled={!changes.length}
                onClick={() => setDrafts({})}
              >
                Ongedaan maken
              </button>
              <button
                type="button"
                className="button small"
                disabled={!changes.length || invalid}
                onClick={() => {
                  action.clear();
                  setConfirming(true);
                }}
              >
                Duur opslaan
              </button>
            </div>

            <h3 className="adm-subhead">Effectieve duur per combinatie</h3>
            <div className="portal-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Voertuig</th>
                    <th scope="col">Locatie</th>
                    <th scope="col">Duur</th>
                    <th scope="col">Bron</th>
                  </tr>
                </thead>
                <tbody>
                  {data.effective
                    .filter((e) => e.service === service)
                    .map((e) => (
                      <tr key={`${e.vehicle}|${e.location}`}>
                        <td>{vehicles.find((v) => v.slug === e.vehicle)?.name ?? e.vehicle}</td>
                        <td>{locationLabel[e.location]}</td>
                        <td>
                          {e.status === "configured" ? (
                            formatMinutes(e.minutes)
                          ) : e.offered ? (
                            <Badge tone="cancelled">Niet ingesteld</Badge>
                          ) : (
                            <span className="adm-muted">Niet ingesteld (niet aangeboden)</span>
                          )}
                        </td>
                        <td>{e.source ? (durationSourceLabel[e.source] ?? e.source) : "—"}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Loaded>
      {confirming && (
        <ActionDialog
          title="Behandelingsduur opslaan"
          description={`${changes.length} ${changes.length === 1 ? "wijziging" : "wijzigingen"}.`}
          warning="De duur bepaalt hoe lang nieuwe afspraken de agenda bezetten. Al ingeplande afspraken behouden hun duur; een leeg veld maakt de combinatie weer ‘niet ingesteld’, waarna die niet meer ingepland kan worden."
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setConfirming(false)}
          onSubmit={async () => {
            const result = await action.run(
              () => api.put("/service-durations", { changes: changes.map((c) => c.change) }),
              "De behandelingsduur is opgeslagen.",
            );
            if (result.ok) setDrafts({});
            return result.ok;
          }}
        >
          <ul className="adm-change-list">
            {changes.map((c) => (
              <li key={scopeKey(c.scope)}>
                {scopeLabel(c.scope, vehicles)}: {formatMinutes(c.current?.durationMinutes ?? null)}{" "}
                →{" "}
                <strong>
                  {c.change.durationMinutes === null
                    ? "niet ingesteld"
                    : formatMinutes(c.change.durationMinutes)}
                </strong>
              </li>
            ))}
          </ul>
        </ActionDialog>
      )}
    </>
  );
}
