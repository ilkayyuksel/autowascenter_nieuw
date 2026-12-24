import { useState } from "react";
import { centsToInput, formatCents, parseEuroInput, type BusinessSettings } from "@/lib/admin-api";
import {
  ActionDialog,
  Field,
  FlashMessage,
  Loaded,
  Panel,
  fieldError,
  useAdminAction,
  useAdminClient,
  useAdminData,
} from "./ui";

/** Exactly the fields `PATCH /settings` accepts. Mail server settings are not managed here. */
const textFields = [
  ["phone", "Telefoon", "tel"],
  ["whatsapp", "WhatsApp", "tel"],
  ["email", "Publiek e-mailadres", "email"],
  ["street", "Straat en nummer", "text"],
  ["postcode", "Postcode", "text"],
  ["city", "Gemeente", "text"],
  ["vatNumber", "Btw-nummer", "text"],
] as const;
type TextField = (typeof textFields)[number][0];
type Form = Record<TextField, string> & { minimum: string; maxDays: string; interval: string };

const toForm = (s: BusinessSettings): Form => ({
  phone: s.phone,
  whatsapp: s.whatsapp,
  email: s.email,
  street: s.street,
  postcode: s.postcode,
  city: s.city,
  vatNumber: s.vatNumber,
  minimum: centsToInput(s.onSiteMinimumCents),
  maxDays: String(s.maxPreferenceDaysAhead),
  interval: s.slotIntervalMinutes === null ? "" : String(s.slotIntervalMinutes),
});

export function BusinessSettingsPanel() {
  const settings = useAdminData(["settings"], (c) => c.get<BusinessSettings>("/settings"));
  return (
    <Loaded query={settings}>
      {(data) => <SettingsForm key={data.version} settings={data} />}
    </Loaded>
  );
}

function SettingsForm({ settings }: { settings: BusinessSettings }) {
  const api = useAdminClient();
  const action = useAdminAction();
  const [form, setForm] = useState<Form>(() => toForm(settings));
  const [confirming, setConfirming] = useState(false);
  const original = toForm(settings);
  const minimum = parseEuroInput(form.minimum);
  const maxDays = /^\d{1,3}$/.test(form.maxDays) ? Number(form.maxDays) : null;
  const changed = (Object.keys(form) as (keyof Form)[]).filter((k) => form[k] !== original[k]);
  // F4.16: empty = not configured (no online start times); otherwise 5–240 in steps of 5.
  const interval = form.interval.trim() === "" ? null : Number(form.interval.trim());
  const intervalInvalid =
    interval !== null &&
    (!/^\d{1,3}$/.test(form.interval.trim()) ||
      interval < 5 ||
      interval > 240 ||
      interval % 5 !== 0);
  const daysInvalid = maxDays === null || maxDays < 1 || maxDays > 730;
  const invalid = minimum === null || daysInvalid || intervalInvalid;

  const body = () => {
    const patch: Record<string, unknown> = { expectedVersion: settings.version };
    for (const key of changed) {
      if (key === "minimum") patch["onSiteMinimumCents"] = minimum;
      else if (key === "maxDays") patch["maxPreferenceDaysAhead"] = maxDays;
      else if (key === "interval") patch["slotIntervalMinutes"] = interval;
      else patch[key] = form[key].trim();
    }
    return patch;
  };

  return (
    <Panel
      title="Bedrijfsgegevens"
      description="Deze gegevens verschijnen op de website (contact, voettekst, regiopagina’s). E-mailserver-instellingen staan niet in dit paneel en worden alleen op de server beheerd."
    >
      <FlashMessage flash={confirming ? null : action.flash} />
      <form
        className="adm-form"
        onSubmit={(event) => {
          event.preventDefault();
          action.clear();
          setConfirming(true);
        }}
      >
        <div className="adm-form-grid">
          {textFields.map(([key, label, type]) => (
            <Field key={key} label={label} error={fieldError(action.error, key)}>
              <input
                type={type}
                required={key !== "vatNumber"}
                value={form[key]}
                onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
              />
            </Field>
          ))}
          <Field
            label="Minimum bestelbedrag op locatie (€, incl. btw)"
            error={
              minimum === null
                ? "Gebruik een bedrag zoals 150 of 150,00."
                : fieldError(action.error, "onSiteMinimumCents")
            }
          >
            <input
              inputMode="decimal"
              value={form.minimum}
              onChange={(e) => setForm((f) => ({ ...f, minimum: e.target.value }))}
            />
          </Field>
          <Field
            label="Afspraken boekbaar tot (dagen vooruit)"
            error={
              daysInvalid
                ? "Een geheel getal van 1 tot 730."
                : fieldError(action.error, "maxPreferenceDaysAhead")
            }
          >
            <input
              inputMode="numeric"
              value={form.maxDays}
              onChange={(e) => setForm((f) => ({ ...f, maxDays: e.target.value }))}
            />
          </Field>
          <Field
            label="Startinterval afspraken (minuten)"
            hint="Afstand tussen de startmomenten die klanten online zien, gerekend vanaf het begin van de werkuren. Leeg = niet ingesteld: dan zijn er geen online starturen."
            error={
              intervalInvalid
                ? "Een veelvoud van 5, van 5 tot 240 minuten, of leeg."
                : fieldError(action.error, "slotIntervalMinutes")
            }
          >
            <input
              inputMode="numeric"
              value={form.interval}
              placeholder="Niet ingesteld"
              onChange={(e) => setForm((f) => ({ ...f, interval: e.target.value }))}
            />
          </Field>
          <Field label="Tijdzone" hint="Vast ingesteld; niet te wijzigen.">
            <input value={settings.timezone} readOnly disabled />
          </Field>
        </div>
        <div className="adm-savebar">
          <span>
            {changed.length ? `${changed.length} gewijzigde velden.` : "Geen wijzigingen."}
          </span>
          <button
            type="button"
            className="button small light"
            disabled={!changed.length}
            onClick={() => setForm(original)}
          >
            Ongedaan maken
          </button>
          <button type="submit" className="button small" disabled={!changed.length || invalid}>
            Opslaan
          </button>
        </div>
      </form>
      {confirming && (
        <ActionDialog
          title="Bedrijfsgegevens opslaan"
          description={`${changed.length} gewijzigde velden.`}
          warning={
            changed.includes("minimum")
              ? `Het minimum op locatie wordt ${formatCents(minimum)} en geldt meteen voor nieuwe aanvragen.`
              : "De website toont de nieuwe gegevens binnen enkele minuten."
          }
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setConfirming(false)}
          onSubmit={async () =>
            (
              await action.run(
                () => api.patch("/settings", body()),
                "De bedrijfsgegevens zijn opgeslagen.",
              )
            ).ok
          }
        />
      )}
    </Panel>
  );
}
