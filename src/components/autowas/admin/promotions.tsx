import { useState } from "react";
import { Plus } from "lucide-react";
import {
  centsToInput,
  formatCents,
  formatDay,
  parseEuroInput,
  type PromotionRow,
  type ServiceRow,
} from "@/lib/admin-api";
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

type Form = {
  name: string;
  discountPercent: string;
  startsOn: string;
  endsOn: string;
  referencePrice: string;
  services: string[];
  active: boolean;
};

const emptyForm = (): Form => ({
  name: "",
  discountPercent: "",
  startsOn: "",
  endsOn: "",
  referencePrice: "",
  services: [],
  active: false,
});

/**
 * Promotions are stored and managed, but not applied: prices on the website and in requests stay
 * the catalogue prices (`appliedToPrices: false` from the API).
 */
export function Promotions() {
  const api = useAdminClient();
  const action = useAdminAction();
  const promotions = useAdminData(["promotions"], (c) => c.get<PromotionRow[]>("/promotions"));
  const services = useAdminData(["services", ""], (c) => c.get<ServiceRow[]>("/services"));
  const [editing, setEditing] = useState<{ row: PromotionRow | null } | null>(null);
  const [removing, setRemoving] = useState<PromotionRow | null>(null);
  const [form, setForm] = useState<Form>(emptyForm());
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const serviceName = (slug: string) => services.data?.find((s) => s.slug === slug)?.name ?? slug;

  const percent = /^\d{1,3}$/.test(form.discountPercent) ? Number(form.discountPercent) : null;
  const reference = parseEuroInput(form.referencePrice);
  const invalid =
    percent === null || percent < 1 || percent > 100 || reference === null || !form.services.length;

  const open = (row: PromotionRow | null) => {
    action.clear();
    setForm(
      row
        ? {
            name: row.name,
            discountPercent: String(row.discountPercent),
            startsOn: row.startsOn,
            endsOn: row.endsOn,
            referencePrice: centsToInput(row.referencePriceCents),
            services: row.services,
            active: row.active,
          }
        : emptyForm(),
    );
    setEditing({ row });
  };

  return (
    <Panel
      title="Promoties"
      description="Promoties worden nog niet automatisch in de prijsberekening verwerkt: de website en nieuwe aanvragen gebruiken altijd de gewone prijzen."
      actions={
        <button type="button" className="button small" onClick={() => open(null)}>
          <Plus size={15} aria-hidden="true" /> Promotie toevoegen
        </button>
      }
    >
      <p className="adm-warning" role="note">
        Niet toegepast op prijzen. Een actieve promotie verandert geen enkel bedrag op de website of
        in aanvragen.
      </p>
      <FlashMessage flash={editing || removing ? null : action.flash} />
      <Loaded query={promotions}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>Nog geen promoties.</Empty>
          ) : (
            <div className="portal-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Naam</th>
                    <th scope="col">Korting</th>
                    <th scope="col">Periode</th>
                    <th scope="col">Referentieprijs</th>
                    <th scope="col">Diensten</th>
                    <th scope="col">Status</th>
                    <th scope="col">Acties</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id}>
                      <td>{p.name}</td>
                      <td>{p.discountPercent}%</td>
                      <td>
                        {formatDay(p.startsOn)} – {formatDay(p.endsOn)}
                      </td>
                      <td>{formatCents(p.referencePriceCents)}</td>
                      <td>{p.services.map(serviceName).join(", ")}</td>
                      <td>
                        <Badge tone={p.active ? "confirmed" : "cancelled"}>
                          {p.active ? "Actief" : "Inactief"}
                        </Badge>
                        {!p.appliedToPrices && <small>Niet toegepast op prijzen</small>}
                      </td>
                      <td className="adm-row-actions">
                        <button
                          type="button"
                          className="button small light"
                          onClick={() => open(p)}
                        >
                          Wijzigen
                        </button>
                        <button
                          type="button"
                          className="button small light adm-danger-text"
                          onClick={() => {
                            action.clear();
                            setRemoving(p);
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
          )
        }
      </Loaded>
      {editing && (
        <ActionDialog
          title={editing.row ? "Promotie wijzigen" : "Promotie toevoegen"}
          description="Alleen opgeslagen; nog niet verrekend in prijzen."
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setEditing(null)}
          onSubmit={async () => {
            if (invalid) return false;
            const fields = {
              name: form.name,
              discountPercent: percent,
              startsOn: form.startsOn,
              endsOn: form.endsOn,
              referencePriceCents: reference,
              services: form.services,
              active: form.active,
            };
            return (
              await action.run(
                () =>
                  editing.row
                    ? api.patch(`/promotions/${editing.row.id}`, {
                        ...fields,
                        expectedVersion: editing.row.version,
                      })
                    : api.post("/promotions", fields),
                editing.row ? "De promotie is gewijzigd." : "De promotie is opgeslagen.",
              )
            ).ok;
          }}
        >
          <Field label="Naam" error={fieldError(action.error, "name")}>
            <input
              required
              maxLength={80}
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <div className="form-row">
            <Field
              label="Korting (%)"
              error={
                form.discountPercent && invalid && percent === null
                  ? "1 tot 100."
                  : fieldError(action.error, "discountPercent")
              }
            >
              <input
                required
                inputMode="numeric"
                value={form.discountPercent}
                onChange={(e) => set({ discountPercent: e.target.value })}
              />
            </Field>
            <Field
              label="Referentieprijs (€)"
              hint="Laagste prijs van de voorbije 30 dagen."
              error={
                form.referencePrice && reference === null
                  ? "Gebruik een bedrag zoals 99,00."
                  : fieldError(action.error, "referencePriceCents")
              }
            >
              <input
                required
                inputMode="decimal"
                value={form.referencePrice}
                onChange={(e) => set({ referencePrice: e.target.value })}
              />
            </Field>
          </div>
          <div className="form-row">
            <Field label="Van" error={fieldError(action.error, "startsOn")}>
              <input
                type="date"
                required
                value={form.startsOn}
                onChange={(e) => set({ startsOn: e.target.value })}
              />
            </Field>
            <Field label="Tot en met" error={fieldError(action.error, "endsOn")}>
              <input
                type="date"
                required
                value={form.endsOn}
                onChange={(e) => set({ endsOn: e.target.value })}
              />
            </Field>
          </div>
          <fieldset className="adm-checklist">
            <legend>Diensten</legend>
            {services.data?.map((s) => (
              <label key={s.slug} className="booking-checkbox">
                <input
                  type="checkbox"
                  checked={form.services.includes(s.slug)}
                  onChange={(e) =>
                    set({
                      services: e.target.checked
                        ? [...form.services, s.slug]
                        : form.services.filter((x) => x !== s.slug),
                    })
                  }
                />
                {s.name}
              </label>
            ))}
            {fieldError(action.error, "services") && (
              <small className="adm-field__error">{fieldError(action.error, "services")}</small>
            )}
          </fieldset>
          <Toggle
            label="Actief (nog steeds niet toegepast op prijzen)"
            checked={form.active}
            onChange={(v) => set({ active: v })}
          />
        </ActionDialog>
      )}
      {removing && (
        <ActionDialog
          title="Promotie verwijderen"
          description={removing.name}
          confirmLabel="Verwijderen"
          danger
          pending={action.pending}
          flash={action.flash}
          onClose={() => setRemoving(null)}
          onSubmit={async () =>
            (
              await action.run(
                () =>
                  api.delete(`/promotions/${removing.id}`, { expectedVersion: removing.version }),
                "De promotie is verwijderd.",
              )
            ).ok
          }
        />
      )}
    </Panel>
  );
}
