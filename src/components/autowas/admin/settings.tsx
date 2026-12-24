import { useState } from "react";
import {
  centsToInput,
  formatCents,
  parseEuroInput,
  type AdminApiError,
  type BusinessSettings,
} from "@/lib/admin-api";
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
type Form = Record<TextField, string> & {
  minimum: string;
  maxDays: string;
  interval: string;
  buffer: string;
};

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
  interval: s.slotIntervalMinutes == null ? "" : String(s.slotIntervalMinutes),
  buffer: s.travelBufferMinutes == null ? "" : String(s.travelBufferMinutes),
});

/** Empty = null; otherwise a whole number of minutes in [min, 240], a multiple of 5. */
function minutesInput(value: string, min: number) {
  const text = value.trim();
  if (text === "") return { value: null, invalid: false };
  const minutes = Number(text);
  const invalid = !/^\d{1,3}$/.test(text) || minutes < min || minutes > 240 || minutes % 5 !== 0;
  return { value: minutes, invalid };
}

export function BusinessSettingsPanel() {
  const settings = useAdminData(["settings"], (c) => c.get<BusinessSettings>("/settings"));
  // Kept above the form: after saving, the refetched settings remount the form (new version), and
  // the success or error message must stay visible (F4.17, the F4.16 report's open point).
  const action = useAdminAction();
  return (
    <Loaded query={settings}>
      {(data) => <SettingsForm key={data.version} settings={data} action={action} />}
    </Loaded>
  );
}

type Conflict = {
  earlier: { reference: string; endAt: string };
  later: { reference: string; startAt: string };
  date: string;
  gapMinutes: number;
  missingMinutes: number;
};

const clock = (iso: string) =>
  new Intl.DateTimeFormat("nl-BE", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Brussels",
  }).format(new Date(iso));

/** F4.17: the appointments a refused travel buffer would make infeasible, and what is missing. */
function TravelBufferConflicts({ error }: { error: AdminApiError | null }) {
  if (error?.code !== "TRAVEL_BUFFER_SETTING_CONFLICT") return null;
  const conflicts = (error.details["conflicts"] ?? []) as Conflict[];
  if (!conflicts.length) return null;
  return (
    <div className="adm-warning" role="note" data-testid="travel-buffer-conflicts">
      <strong>
        Deze opeenvolgende afspraken of gereserveerde aanvragen op verschillende locaties liggen te
        dicht bij elkaar voor die reistijdbuffer:
      </strong>
      <ul>
        {conflicts.map((c) => (
          <li key={`${c.earlier.reference}-${c.later.reference}`}>
            {c.date}: {c.earlier.reference} eindigt om {clock(c.earlier.endAt)}, {c.later.reference}{" "}
            begint om {clock(c.later.startAt)} ({c.gapMinutes} min ertussen, {c.missingMinutes} min
            tekort)
          </li>
        ))}
      </ul>
      <small>
        Er werd niets opgeslagen en niets verplaatst of geannuleerd. Pas die afspraken eerst aan via
        Afspraken of Agenda en sla daarna opnieuw op.
      </small>
    </div>
  );
}

function SettingsForm({
  settings,
  action,
}: {
  settings: BusinessSettings;
  action: ReturnType<typeof useAdminAction>;
}) {
  const api = useAdminClient();
  const [form, setForm] = useState<Form>(() => toForm(settings));
  const [confirming, setConfirming] = useState(false);
  const original = toForm(settings);
  const minimum = parseEuroInput(form.minimum);
  const maxDays = /^\d{1,3}$/.test(form.maxDays) ? Number(form.maxDays) : null;
  const changed = (Object.keys(form) as (keyof Form)[]).filter((k) => form[k] !== original[k]);
  // F4.16: empty = not configured (no online start times); otherwise 5–240 in steps of 5.
  const { value: interval, invalid: intervalInvalid } = minutesInput(form.interval, 5);
  // F4.17: empty = not configured; 0 = explicitly no buffer; otherwise up to 240 in steps of 5.
  const { value: buffer, invalid: bufferInvalid } = minutesInput(form.buffer, 0);
  const daysInvalid = maxDays === null || maxDays < 1 || maxDays > 730;
  const invalid = minimum === null || daysInvalid || intervalInvalid || bufferInvalid;

  const body = () => {
    const patch: Record<string, unknown> = { expectedVersion: settings.version };
    for (const key of changed) {
      if (key === "minimum") patch["onSiteMinimumCents"] = minimum;
      else if (key === "maxDays") patch["maxPreferenceDaysAhead"] = maxDays;
      else if (key === "interval") patch["slotIntervalMinutes"] = interval;
      else if (key === "buffer") patch["travelBufferMinutes"] = buffer;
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
      {!confirming && <TravelBufferConflicts error={action.error} />}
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
          <Field
            label="Reistijdbuffer tussen verschillende locaties (minuten)"
            hint={`De extra tijd die het detailingteam nodig heeft wanneer het tussen twee verschillende locaties moet verplaatsen. Deze buffer geldt niet tussen afspraken op dezelfde locatie. Leeg = niet ingesteld: dan zijn er online geen starturen op locatie. 0 = bewust geen buffer.${
              settings.travelBufferMinutes == null ? " Momenteel: nog niet ingesteld." : ""
            }`}
            error={
              bufferInvalid
                ? "Een veelvoud van 5, van 0 tot 240 minuten, of leeg."
                : fieldError(action.error, "travelBufferMinutes")
            }
          >
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={240}
              step={5}
              value={form.buffer}
              placeholder="Niet ingesteld"
              data-testid="travel-buffer-input"
              onChange={(e) => setForm((f) => ({ ...f, buffer: e.target.value }))}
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
            changed.includes("buffer")
              ? buffer === null
                ? "Zonder reistijdbuffer zijn er online geen starturen op locatie meer. Bestaande afspraken blijven ongewijzigd."
                : `De reistijdbuffer wordt ${buffer} minuten en geldt meteen voor nieuwe starturen. Botst die met bestaande afspraken, dan wordt niets opgeslagen en zie je welke afspraken te dicht bij elkaar liggen.`
              : changed.includes("minimum")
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
        >
          <TravelBufferConflicts error={action.error} />
        </ActionDialog>
      )}
    </Panel>
  );
}
