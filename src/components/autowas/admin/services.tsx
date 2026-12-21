import { useState } from "react";
import { Plus } from "lucide-react";
import type {
  AdminApiError,
  ServiceCategoryRow,
  ServiceRow,
  VehicleCategoryRow,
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
  Toggle,
  fieldError,
  useAdminAction,
  useAdminClient,
  useAdminData,
} from "./ui";

/** What a 409 RESOURCE_IN_USE says still refers to the row. */
export function UsageNote({ error }: { error: AdminApiError | null }) {
  const usage = error?.code === "RESOURCE_IN_USE" ? error.details["usage"] : null;
  if (!usage || typeof usage !== "object") return null;
  const labels: Record<string, string> = {
    bookingRequestItems: "regels in boekingsaanvragen",
    bookingRequests: "boekingsaanvragen",
    services: "diensten",
    offers: "prijzen",
    customerVehicles: "klantvoertuigen",
    promotions: "promoties",
  };
  return (
    <p className="adm-warning" role="note">
      Nog in gebruik:{" "}
      {Object.entries(usage as Record<string, number>)
        .map(([key, count]) => `${count} ${labels[key] ?? key}`)
        .join(", ")}
      . Zet het op inactief in plaats van te verwijderen.
    </p>
  );
}

type Editing<T> = { row: T | null } | null;

const slugHint = "Kleine letters, cijfers en koppeltekens; later niet meer te wijzigen.";

export function Services() {
  return (
    <>
      <ServiceList />
      <ServiceCategories />
      <VehicleCategories />
    </>
  );
}

// ---- Services ----------------------------------------------------------------------------------

type ServiceForm = {
  slug: string;
  categoryId: string;
  name: string;
  description: string;
  role: "main" | "extra";
  exclusiveGroup: string;
  requiresCoveredGarageOnSite: boolean;
  bookable: boolean;
  visible: boolean;
  active: boolean;
  sortOrder: string;
  imagePath: string;
};

function ServiceList() {
  const [search, setSearch] = useAdminSearch();
  const api = useAdminClient();
  const action = useAdminAction();
  const categories = useAdminData(["service-categories"], (c) =>
    c.get<ServiceCategoryRow[]>("/service-categories"),
  );
  const services = useAdminData(["services", search.type ?? ""], (c) =>
    c.get<ServiceRow[]>("/services", search.type ? { category: search.type } : undefined),
  );
  const [editing, setEditing] = useState<Editing<ServiceRow>>(null);
  const [toggling, setToggling] = useState<ServiceRow | null>(null);
  const [removing, setRemoving] = useState<ServiceRow | null>(null);
  const [form, setForm] = useState<ServiceForm | null>(null);
  const set = (patch: Partial<ServiceForm>) => setForm((f) => (f ? { ...f, ...patch } : f));

  const open = (row: ServiceRow | null) => {
    action.clear();
    setForm({
      slug: row?.slug ?? "",
      categoryId: row?.categoryId ?? categories.data?.[0]?.id ?? "",
      name: row?.name ?? "",
      description: row?.description ?? "",
      role: row?.role ?? "main",
      exclusiveGroup: row?.exclusiveGroup ?? "",
      requiresCoveredGarageOnSite: row?.requiresCoveredGarageOnSite ?? false,
      bookable: row?.bookable ?? true,
      visible: row?.visible ?? true,
      active: row?.active ?? false,
      sortOrder: String(row?.sortOrder ?? 0),
      imagePath: row?.imagePath ?? "",
    });
    setEditing({ row });
  };

  const save = async () => {
    if (!form || !editing) return false;
    const fields = {
      categoryId: form.categoryId,
      name: form.name,
      description: form.description,
      role: form.role,
      exclusiveGroup: form.exclusiveGroup.trim() || null,
      requiresCoveredGarageOnSite: form.requiresCoveredGarageOnSite,
      bookable: form.bookable,
      visible: form.visible,
      active: form.active,
      sortOrder: Number.parseInt(form.sortOrder, 10) || 0,
      imagePath: form.imagePath.trim() || null,
    };
    const result = await action.run(
      () =>
        editing.row
          ? api.patch<ServiceRow>(`/services/${editing.row.id}`, {
              ...fields,
              expectedVersion: editing.row.version,
            })
          : api.post<ServiceRow>("/services", { slug: form.slug.trim(), ...fields }),
      editing.row ? "De dienst is gewijzigd." : "De dienst is aangemaakt.",
    );
    return result.ok;
  };

  const categoryName = (id: string) => categories.data?.find((c) => c.id === id)?.name ?? "—";

  return (
    <Panel
      title="Diensten"
      description="Een nieuwe dienst staat standaard op inactief: vul eerst prijzen en duur in, activeer daarna."
      actions={
        <button
          type="button"
          className="button small"
          onClick={() => open(null)}
          disabled={!categories.data?.length}
        >
          <Plus size={15} aria-hidden="true" /> Dienst toevoegen
        </button>
      }
    >
      <FlashMessage flash={editing || toggling || removing ? null : action.flash} />
      <div className="adm-filters">
        <Field label="Categorie">
          <select
            value={search.type ?? ""}
            onChange={(e) => setSearch({ type: e.target.value || undefined })}
          >
            <option value="">Alle categorieën</option>
            {categories.data?.map((c) => (
              <option key={c.id} value={c.slug}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Loaded query={services}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>Geen diensten in deze categorie.</Empty>
          ) : (
            <div className="portal-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Volgorde</th>
                    <th scope="col">Dienst</th>
                    <th scope="col">Categorie</th>
                    <th scope="col">Soort</th>
                    <th scope="col">Status</th>
                    <th scope="col">Acties</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => (
                    <tr key={s.id}>
                      <td>{s.sortOrder}</td>
                      <td>
                        {s.name}
                        <small>{s.slug}</small>
                      </td>
                      <td>{categoryName(s.categoryId)}</td>
                      <td>{s.role === "extra" ? "Extra" : "Behandeling"}</td>
                      <td>
                        <Badge tone={s.active ? "confirmed" : "cancelled"}>
                          {s.active ? "Actief" : "Inactief"}
                        </Badge>
                        {!s.visible && <small>Verborgen op de website</small>}
                        {!s.bookable && <small>Niet online aan te vragen</small>}
                      </td>
                      <td className="adm-row-actions">
                        <button
                          type="button"
                          className="button small light"
                          onClick={() => open(s)}
                        >
                          Wijzigen
                        </button>
                        <button
                          type="button"
                          className="button small light"
                          onClick={() => {
                            action.clear();
                            setToggling(s);
                          }}
                        >
                          {s.active ? "Deactiveren" : "Activeren"}
                        </button>
                        <button
                          type="button"
                          className="button small light adm-danger-text"
                          onClick={() => {
                            action.clear();
                            setRemoving(s);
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

      {editing && form && (
        <ActionDialog
          title={editing.row ? `Dienst wijzigen: ${editing.row.name}` : "Dienst toevoegen"}
          description="Wijzigingen zijn na opslaan meteen zichtbaar op de website (indien actief en zichtbaar)."
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setEditing(null)}
          onSubmit={save}
        >
          {!editing.row && (
            <Field label="Slug" hint={slugHint} error={fieldError(action.error, "slug")}>
              <input
                required
                value={form.slug}
                onChange={(e) => set({ slug: e.target.value })}
                maxLength={60}
              />
            </Field>
          )}
          <Field label="Naam" error={fieldError(action.error, "name")}>
            <input
              required
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
              maxLength={120}
            />
          </Field>
          <div className="form-row">
            <Field label="Categorie" error={fieldError(action.error, "categoryId")}>
              <select value={form.categoryId} onChange={(e) => set({ categoryId: e.target.value })}>
                {categories.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Soort">
              <select
                value={form.role}
                onChange={(e) => set({ role: e.target.value as "main" | "extra" })}
              >
                <option value="main">Behandeling</option>
                <option value="extra">Extra behandeling</option>
              </select>
            </Field>
            <Field label="Volgorde" error={fieldError(action.error, "sortOrder")}>
              <input
                type="number"
                min={0}
                max={10000}
                value={form.sortOrder}
                onChange={(e) => set({ sortOrder: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Beschrijving" error={fieldError(action.error, "description")}>
            <textarea
              rows={4}
              maxLength={2000}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </Field>
          <div className="form-row">
            <Field
              label="Uitsluitingsgroep (optioneel)"
              hint="Diensten met dezelfde groep kunnen niet samen aangevraagd worden."
              error={fieldError(action.error, "exclusiveGroup")}
            >
              <input
                value={form.exclusiveGroup}
                onChange={(e) => set({ exclusiveGroup: e.target.value })}
              />
            </Field>
            <Field
              label="Beeld (optioneel)"
              hint="Bestaand pad onder /media/, bv. /media/naam.1a2b3c4d.webp. Uploaden kan nog niet."
              error={fieldError(action.error, "imagePath")}
            >
              <input value={form.imagePath} onChange={(e) => set({ imagePath: e.target.value })} />
            </Field>
          </div>
          <Toggle label="Actief" checked={form.active} onChange={(v) => set({ active: v })} />
          <Toggle
            label="Zichtbaar op de website"
            checked={form.visible}
            onChange={(v) => set({ visible: v })}
          />
          <Toggle
            label="Online aan te vragen"
            checked={form.bookable}
            onChange={(v) => set({ bookable: v })}
          />
          <Toggle
            label="Op locatie alleen met overdekte garage"
            checked={form.requiresCoveredGarageOnSite}
            onChange={(v) => set({ requiresCoveredGarageOnSite: v })}
          />
        </ActionDialog>
      )}
      {toggling && (
        <ActionDialog
          title={toggling.active ? "Dienst deactiveren" : "Dienst activeren"}
          description={toggling.name}
          warning={
            toggling.active
              ? "De dienst verdwijnt van de website en uit de aanvraagwizard. Bestaande aanvragen blijven ongewijzigd."
              : "De dienst verschijnt op de website met de prijzen die je ingesteld hebt. Controleer eerst prijzen en duur."
          }
          confirmLabel={toggling.active ? "Deactiveren" : "Activeren"}
          pending={action.pending}
          flash={action.flash}
          onClose={() => setToggling(null)}
          onSubmit={async () =>
            (
              await action.run(
                () =>
                  api.patch(`/services/${toggling.id}`, {
                    active: !toggling.active,
                    expectedVersion: toggling.version,
                  }),
                toggling.active ? "De dienst is gedeactiveerd." : "De dienst is geactiveerd.",
              )
            ).ok
          }
        />
      )}
      {removing && (
        <ActionDialog
          title="Dienst verwijderen"
          description={removing.name}
          warning="Een dienst die al in aanvragen voorkomt, kan niet verwijderd worden; deactiveer hem dan."
          confirmLabel="Verwijderen"
          danger
          pending={action.pending}
          flash={action.flash}
          onClose={() => setRemoving(null)}
          onSubmit={async () =>
            (
              await action.run(
                () => api.delete(`/services/${removing.id}`, { expectedVersion: removing.version }),
                "De dienst is verwijderd.",
              )
            ).ok
          }
        >
          <UsageNote error={action.error} />
        </ActionDialog>
      )}
    </Panel>
  );
}

// ---- Categories (service and vehicle) ----------------------------------------------------------

type CategoryForm = {
  slug: string;
  name: string;
  description: string;
  examples: string;
  sortOrder: string;
  active: boolean;
};

function CategoryPanel<T extends ServiceCategoryRow | VehicleCategoryRow>({
  kind,
}: {
  kind: "service" | "vehicle";
}) {
  const api = useAdminClient();
  const action = useAdminAction();
  const path = kind === "service" ? "/service-categories" : "/vehicle-categories";
  const rows = useAdminData([path], (c) => c.get<T[]>(path));
  const [editing, setEditing] = useState<Editing<T>>(null);
  const [removing, setRemoving] = useState<T | null>(null);
  const [form, setForm] = useState<CategoryForm>({
    slug: "",
    name: "",
    description: "",
    examples: "",
    sortOrder: "0",
    active: kind === "service",
  });
  const set = (patch: Partial<CategoryForm>) => setForm((f) => ({ ...f, ...patch }));
  const vehicle = kind === "vehicle";
  const label = vehicle ? "Voertuigcategorie" : "Dienstcategorie";

  const open = (row: T | null) => {
    action.clear();
    setForm({
      slug: row?.slug ?? "",
      name: row?.name ?? "",
      description: row?.description ?? "",
      examples: row && "examples" in row ? row.examples : "",
      sortOrder: String(row?.sortOrder ?? 0),
      active: row?.active ?? !vehicle,
    });
    setEditing({ row });
  };
  const save = async () => {
    if (!editing) return false;
    const fields = {
      name: form.name,
      description: form.description,
      ...(vehicle ? { examples: form.examples } : {}),
      sortOrder: Number.parseInt(form.sortOrder, 10) || 0,
      active: form.active,
    };
    return (
      await action.run(
        () =>
          editing.row
            ? api.patch(`${path}/${editing.row.id}`, {
                ...fields,
                expectedVersion: editing.row.version,
              })
            : api.post(path, { slug: form.slug.trim(), ...fields }),
        editing.row ? `${label} gewijzigd.` : `${label} aangemaakt.`,
      )
    ).ok;
  };

  return (
    <Panel
      title={vehicle ? "Voertuigcategorieën" : "Dienstcategorieën"}
      description={
        vehicle
          ? "Een nieuwe voertuigcategorie staat standaard op inactief: vul eerst de prijzen in."
          : "Groeperen de diensten op de website."
      }
      actions={
        <button type="button" className="button small light" onClick={() => open(null)}>
          <Plus size={15} aria-hidden="true" />{" "}
          {vehicle ? "Voertuig toevoegen" : "Categorie toevoegen"}
        </button>
      }
    >
      <FlashMessage flash={editing || removing ? null : action.flash} />
      <Loaded query={rows}>
        {(list) =>
          list.length === 0 ? (
            <Empty>Nog geen categorieën.</Empty>
          ) : (
            <div className="portal-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Volgorde</th>
                    <th scope="col">Naam</th>
                    <th scope="col">{vehicle ? "Prijzen" : "Diensten"}</th>
                    <th scope="col">Status</th>
                    <th scope="col">Acties</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((row) => (
                    <tr key={row.id}>
                      <td>{row.sortOrder}</td>
                      <td>
                        {row.name}
                        <small>{row.description || row.slug}</small>
                      </td>
                      <td>{"offerCount" in row ? row.offerCount : row.serviceCount}</td>
                      <td>
                        <Badge tone={row.active ? "confirmed" : "cancelled"}>
                          {row.active ? "Actief" : "Inactief"}
                        </Badge>
                      </td>
                      <td className="adm-row-actions">
                        <button
                          type="button"
                          className="button small light"
                          onClick={() => open(row)}
                        >
                          Wijzigen
                        </button>
                        <button
                          type="button"
                          className="button small light adm-danger-text"
                          onClick={() => {
                            action.clear();
                            setRemoving(row);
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
          title={editing.row ? `${label} wijzigen` : `${label} toevoegen`}
          description={
            vehicle
              ? "Een (de)activering verandert meteen welke voertuigen de website toont."
              : "Een inactieve categorie verbergt haar diensten op de website."
          }
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setEditing(null)}
          onSubmit={save}
        >
          {!editing.row && (
            <Field label="Slug" hint={slugHint} error={fieldError(action.error, "slug")}>
              <input
                required
                value={form.slug}
                onChange={(e) => set({ slug: e.target.value })}
                maxLength={60}
              />
            </Field>
          )}
          <Field label="Naam" error={fieldError(action.error, "name")}>
            <input
              required
              maxLength={80}
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <Field label="Beschrijving" error={fieldError(action.error, "description")}>
            <textarea
              rows={3}
              maxLength={1000}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </Field>
          {vehicle && (
            <Field label="Voorbeelden" error={fieldError(action.error, "examples")}>
              <input
                maxLength={300}
                value={form.examples}
                onChange={(e) => set({ examples: e.target.value })}
              />
            </Field>
          )}
          <Field label="Volgorde" error={fieldError(action.error, "sortOrder")}>
            <input
              type="number"
              min={0}
              max={10000}
              value={form.sortOrder}
              onChange={(e) => set({ sortOrder: e.target.value })}
            />
          </Field>
          <Toggle label="Actief" checked={form.active} onChange={(v) => set({ active: v })} />
        </ActionDialog>
      )}
      {removing && (
        <ActionDialog
          title={`${label} verwijderen`}
          description={removing.name}
          warning="Alleen mogelijk als niets meer naar deze categorie verwijst."
          confirmLabel="Verwijderen"
          danger
          pending={action.pending}
          flash={action.flash}
          onClose={() => setRemoving(null)}
          onSubmit={async () =>
            (
              await action.run(
                () => api.delete(`${path}/${removing.id}`, { expectedVersion: removing.version }),
                `${label} verwijderd.`,
              )
            ).ok
          }
        >
          <UsageNote error={action.error} />
        </ActionDialog>
      )}
    </Panel>
  );
}

const ServiceCategories = () => <CategoryPanel<ServiceCategoryRow> kind="service" />;
const VehicleCategories = () => <CategoryPanel<VehicleCategoryRow> kind="vehicle" />;
