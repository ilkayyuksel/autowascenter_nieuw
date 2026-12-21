import { useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import {
  centsToInput,
  formatCents,
  parseEuroInput,
  type PostcodeRule,
  type TravelZoneRow,
  type ZoneLookup,
} from "@/lib/admin-api";
import { regionDirectory } from "@/lib/regions";
import {
  ActionDialog,
  Badge,
  Empty,
  Field,
  FlashMessage,
  Loaded,
  Panel,
  Toggle,
  fieldError,
  useAdminAction,
  useAdminClient,
  useAdminData,
} from "./ui";

/** Cities of the regional pages whose postcode lies in the range (for orientation only). */
const municipalities = (rule: Pick<PostcodeRule, "postcodeFrom" | "postcodeTo">) =>
  regionDirectory
    .filter((r) => Number(r.postcode) >= rule.postcodeFrom && Number(r.postcode) <= rule.postcodeTo)
    .map((r) => r.name);

type ZoneForm = { slug: string; name: string; fee: string; sortOrder: string; active: boolean };
type RuleForm = { from: string; to: string; priority: string; note: string; active: boolean };

/**
 * Travel zones and their postcode rules. Changes apply to the website's postcode check and the
 * travel fee of new requests right away; existing requests keep the fee they were sent with.
 */
export function Zones() {
  const api = useAdminClient();
  const action = useAdminAction();
  const zones = useAdminData(["travel-zones"], (c) => c.get<TravelZoneRow[]>("/travel-zones"));
  const [zoneEdit, setZoneEdit] = useState<{ row: TravelZoneRow | null } | null>(null);
  const [zoneForm, setZoneForm] = useState<ZoneForm>({
    slug: "",
    name: "",
    fee: "",
    sortOrder: "0",
    active: true,
  });
  const [ruleEdit, setRuleEdit] = useState<{
    zone: TravelZoneRow;
    row: PostcodeRule | null;
  } | null>(null);
  const [ruleForm, setRuleForm] = useState<RuleForm>({
    from: "",
    to: "",
    priority: "100",
    note: "",
    active: true,
  });
  const [removing, setRemoving] = useState<PostcodeRule | null>(null);
  const busy = Boolean(zoneEdit || ruleEdit || removing);

  const openZone = (row: TravelZoneRow | null) => {
    action.clear();
    setZoneForm({
      slug: row?.slug ?? "",
      name: row?.name ?? "",
      fee: centsToInput(row?.feeCents ?? null),
      sortOrder: String(row?.sortOrder ?? 0),
      active: row?.active ?? true,
    });
    setZoneEdit({ row });
  };
  const openRule = (zone: TravelZoneRow, row: PostcodeRule | null) => {
    action.clear();
    setRuleForm({
      from: row ? String(row.postcodeFrom) : "",
      to: row ? String(row.postcodeTo) : "",
      priority: String(row?.priority ?? 100),
      note: row?.note ?? "",
      active: row?.active ?? true,
    });
    setRuleEdit({ zone, row });
  };

  const fee = parseEuroInput(zoneForm.fee);
  const saveZone = async () => {
    if (!zoneEdit || fee === null) return false;
    const fields = {
      name: zoneForm.name,
      feeCents: fee,
      sortOrder: Number.parseInt(zoneForm.sortOrder, 10) || 0,
      active: zoneForm.active,
    };
    return (
      await action.run(
        () =>
          zoneEdit.row
            ? api.patch(`/travel-zones/${zoneEdit.row.id}`, {
                ...fields,
                expectedVersion: zoneEdit.row.version,
              })
            : api.post("/travel-zones", { slug: zoneForm.slug.trim(), ...fields }),
        zoneEdit.row ? "De zone is gewijzigd." : "De zone is aangemaakt.",
      )
    ).ok;
  };
  const saveRule = async () => {
    if (!ruleEdit) return false;
    const fields = {
      zoneId: ruleEdit.zone.id,
      postcodeFrom: Number(ruleForm.from),
      postcodeTo: Number(ruleForm.to || ruleForm.from),
      priority: Number.parseInt(ruleForm.priority, 10) || 0,
      note: ruleForm.note,
      active: ruleForm.active,
    };
    return (
      await action.run(
        () =>
          ruleEdit.row
            ? api.patch(`/postcode-rules/${ruleEdit.row.id}`, {
                ...fields,
                expectedVersion: ruleEdit.row.version,
              })
            : api.post("/postcode-rules", fields),
        ruleEdit.row ? "De postcoderegel is gewijzigd." : "De postcoderegel is toegevoegd.",
      )
    ).ok;
  };

  return (
    <>
      <ZoneLookupPanel />
      <Panel
        title="Zones"
        description="Een inactieve zone of regel telt niet mee: postcodes die dan in geen enkele actieve regel vallen, krijgen op de website ‘verplaatsing op aanvraag’ (nooit gratis). Zones worden nooit verwijderd, alleen gedeactiveerd."
        actions={
          <button type="button" className="button small" onClick={() => openZone(null)}>
            <Plus size={15} aria-hidden="true" /> Zone toevoegen
          </button>
        }
      >
        <FlashMessage flash={busy ? null : action.flash} />
        <Loaded query={zones}>
          {(list) =>
            list.length === 0 ? (
              <Empty>Nog geen zones.</Empty>
            ) : (
              list.map((zone) => (
                <article key={zone.id} className="adm-zone">
                  <header className="adm-panel__head">
                    <div>
                      <h3>
                        {zone.name}{" "}
                        <Badge tone={zone.active ? "confirmed" : "cancelled"}>
                          {zone.active ? "Actief" : "Inactief"}
                        </Badge>
                      </h3>
                      <p>
                        Verplaatsingstoeslag {formatCents(zone.feeCents)} · volgorde{" "}
                        {zone.sortOrder} · {zone.slug}
                      </p>
                    </div>
                    <div className="adm-panel__actions">
                      <button
                        type="button"
                        className="button small light"
                        onClick={() => openZone(zone)}
                      >
                        Zone wijzigen
                      </button>
                      <button
                        type="button"
                        className="button small light"
                        onClick={() => openRule(zone, null)}
                      >
                        <Plus size={14} aria-hidden="true" /> Postcoderegel
                      </button>
                    </div>
                  </header>
                  {zone.rules.length === 0 ? (
                    <Empty>Geen postcoderegels: deze zone wordt nooit gekozen.</Empty>
                  ) : (
                    <div className="portal-table">
                      <table>
                        <thead>
                          <tr>
                            <th scope="col">Postcodes</th>
                            <th scope="col">Gemeenten (regiopagina’s)</th>
                            <th scope="col">Prioriteit</th>
                            <th scope="col">Notitie</th>
                            <th scope="col">Status</th>
                            <th scope="col">Acties</th>
                          </tr>
                        </thead>
                        <tbody>
                          {zone.rules.map((rule) => (
                            <tr key={rule.id}>
                              <td>
                                {rule.postcodeFrom === rule.postcodeTo
                                  ? rule.postcodeFrom
                                  : `${rule.postcodeFrom}–${rule.postcodeTo}`}
                              </td>
                              <td>{municipalities(rule).join(", ") || "—"}</td>
                              <td>{rule.priority}</td>
                              <td>{rule.note || "—"}</td>
                              <td>
                                <Badge tone={rule.active ? "confirmed" : "cancelled"}>
                                  {rule.active ? "Actief" : "Inactief"}
                                </Badge>
                              </td>
                              <td className="adm-row-actions">
                                <button
                                  type="button"
                                  className="button small light"
                                  onClick={() => openRule(zone, rule)}
                                >
                                  Wijzigen
                                </button>
                                <button
                                  type="button"
                                  className="button small light adm-danger-text"
                                  onClick={() => {
                                    action.clear();
                                    setRemoving(rule);
                                  }}
                                >
                                  Verwijderen
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </article>
              ))
            )
          }
        </Loaded>
      </Panel>

      {zoneEdit && (
        <ActionDialog
          title={zoneEdit.row ? `Zone wijzigen: ${zoneEdit.row.name}` : "Zone toevoegen"}
          description="De toeslag geldt meteen voor nieuwe aanvragen op locatie in deze zone."
          warning={
            zoneEdit.row?.active && !zoneForm.active
              ? "Na deactiveren krijgen de postcodes van deze zone op de website ‘verplaatsing op aanvraag’, tenzij een andere actieve regel ze dekt."
              : undefined
          }
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setZoneEdit(null)}
          onSubmit={saveZone}
        >
          {!zoneEdit.row && (
            <Field
              label="Slug"
              hint="Kleine letters, cijfers en koppeltekens; later niet te wijzigen."
              error={fieldError(action.error, "slug")}
            >
              <input
                required
                value={zoneForm.slug}
                onChange={(e) => setZoneForm((f) => ({ ...f, slug: e.target.value }))}
              />
            </Field>
          )}
          <Field label="Naam" error={fieldError(action.error, "name")}>
            <input
              required
              maxLength={80}
              value={zoneForm.name}
              onChange={(e) => setZoneForm((f) => ({ ...f, name: e.target.value }))}
            />
          </Field>
          <div className="form-row">
            <Field
              label="Toeslag (€, incl. btw)"
              error={
                zoneForm.fee && fee === null
                  ? "Gebruik een bedrag zoals 15 of 15,50."
                  : fieldError(action.error, "feeCents")
              }
            >
              <input
                required
                inputMode="decimal"
                value={zoneForm.fee}
                onChange={(e) => setZoneForm((f) => ({ ...f, fee: e.target.value }))}
              />
            </Field>
            <Field label="Volgorde">
              <input
                type="number"
                min={0}
                max={10000}
                value={zoneForm.sortOrder}
                onChange={(e) => setZoneForm((f) => ({ ...f, sortOrder: e.target.value }))}
              />
            </Field>
          </div>
          <Toggle
            label="Actief"
            checked={zoneForm.active}
            onChange={(v) => setZoneForm((f) => ({ ...f, active: v }))}
          />
        </ActionDialog>
      )}
      {ruleEdit && (
        <ActionDialog
          title={
            ruleEdit.row ? "Postcoderegel wijzigen" : `Postcoderegel voor ${ruleEdit.zone.name}`
          }
          description="Bij overlap wint de laagste prioriteit, daarna het kleinste bereik."
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setRuleEdit(null)}
          onSubmit={saveRule}
        >
          <div className="form-row">
            <Field label="Van postcode" error={fieldError(action.error, "postcodeFrom")}>
              <input
                required
                inputMode="numeric"
                pattern="\d{4}"
                value={ruleForm.from}
                onChange={(e) => setRuleForm((f) => ({ ...f, from: e.target.value }))}
              />
            </Field>
            <Field
              label="Tot en met postcode"
              hint="Leeg = één postcode."
              error={fieldError(action.error, "postcodeTo")}
            >
              <input
                inputMode="numeric"
                pattern="\d{4}"
                value={ruleForm.to}
                onChange={(e) => setRuleForm((f) => ({ ...f, to: e.target.value }))}
              />
            </Field>
            <Field label="Prioriteit" error={fieldError(action.error, "priority")}>
              <input
                type="number"
                min={0}
                max={10000}
                value={ruleForm.priority}
                onChange={(e) => setRuleForm((f) => ({ ...f, priority: e.target.value }))}
              />
            </Field>
          </div>
          {/^\d{4}$/.test(ruleForm.from) && (
            <p className="adm-note">
              Regiopagina’s in dit bereik:{" "}
              {municipalities({
                postcodeFrom: Number(ruleForm.from),
                postcodeTo: Number(/^\d{4}$/.test(ruleForm.to) ? ruleForm.to : ruleForm.from),
              }).join(", ") || "geen"}
            </p>
          )}
          <Field label="Notitie (bv. gemeenten)" error={fieldError(action.error, "note")}>
            <input
              maxLength={200}
              value={ruleForm.note}
              onChange={(e) => setRuleForm((f) => ({ ...f, note: e.target.value }))}
            />
          </Field>
          <Toggle
            label="Actief"
            checked={ruleForm.active}
            onChange={(v) => setRuleForm((f) => ({ ...f, active: v }))}
          />
        </ActionDialog>
      )}
      {removing && (
        <ActionDialog
          title="Postcoderegel verwijderen"
          description={`${removing.postcodeFrom}–${removing.postcodeTo}`}
          warning="Postcodes die daarna in geen enkele actieve regel vallen, krijgen ‘verplaatsing op aanvraag’."
          confirmLabel="Verwijderen"
          danger
          pending={action.pending}
          flash={action.flash}
          onClose={() => setRemoving(null)}
          onSubmit={async () =>
            (
              await action.run(
                () =>
                  api.delete(`/postcode-rules/${removing.id}`, {
                    expectedVersion: removing.version,
                  }),
                "De postcoderegel is verwijderd.",
              )
            ).ok
          }
        />
      )}
    </>
  );
}

function ZoneLookupPanel() {
  const [postcode, setPostcode] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const lookup = useAdminData(
    ["zone-lookup", asked],
    (c) => c.get<ZoneLookup>("/travel-zones/lookup", { postcode: asked! }),
    { enabled: asked !== null },
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (/^\d{4}$/.test(postcode)) setAsked(postcode);
  };
  return (
    <Panel
      title="Postcode testen"
      description="Welke zone en toeslag de website voor een postcode gebruikt."
    >
      <form className="adm-filters" onSubmit={submit}>
        <Field label="Postcode">
          <input
            inputMode="numeric"
            pattern="\d{4}"
            value={postcode}
            onChange={(e) => setPostcode(e.target.value)}
          />
        </Field>
        <button type="submit" className="button small">
          Testen
        </button>
      </form>
      {asked !== null && (
        <Loaded query={lookup}>
          {(r) => (
            <p className="adm-note" role="status">
              {r.zone
                ? `${r.postcode}: zone ${r.zone.name}, toeslag ${formatCents(r.zone.feeCents)}.`
                : `${r.postcode}: geen actieve zone — op de website ‘verplaatsing op aanvraag’.`}
              {r.matchingActiveRules > 1
                ? ` (${r.matchingActiveRules} actieve regels overlappen.)`
                : ""}
            </p>
          )}
        </Loaded>
      )}
    </Panel>
  );
}
