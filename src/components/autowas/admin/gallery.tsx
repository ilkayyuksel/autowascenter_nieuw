import { useState } from "react";
import { Plus } from "lucide-react";
import type { GalleryRow } from "@/lib/admin-api";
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

type Form = Omit<GalleryRow, "id" | "version" | "afterImagePath" | "sortOrder"> & {
  afterImagePath: string;
  sortOrder: string;
};

const emptyForm = (): Form => ({
  title: "",
  category: "detailing",
  kind: "atmosphere",
  imagePath: "",
  afterImagePath: "",
  alt: "",
  resultConsent: false,
  published: false,
  sortOrder: "0",
});

/** Gallery metadata for images that already exist under /media/. Uploading comes later (F4.11). */
export function Gallery() {
  const api = useAdminClient();
  const action = useAdminAction();
  const items = useAdminData(["gallery"], (c) => c.get<GalleryRow[]>("/gallery"));
  const [editing, setEditing] = useState<{ row: GalleryRow | null } | null>(null);
  const [removing, setRemoving] = useState<GalleryRow | null>(null);
  const [form, setForm] = useState<Form>(emptyForm());
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));

  const open = (row: GalleryRow | null) => {
    action.clear();
    setForm(
      row
        ? { ...row, afterImagePath: row.afterImagePath ?? "", sortOrder: String(row.sortOrder) }
        : emptyForm(),
    );
    setEditing({ row });
  };

  return (
    <Panel
      title="Galerij"
      description="Alleen gegevens van beelden die al op de server staan (pad onder /media/). Beelden uploaden is nog niet mogelijk."
      actions={
        <button type="button" className="button small" onClick={() => open(null)}>
          <Plus size={15} aria-hidden="true" /> Item toevoegen
        </button>
      }
    >
      <FlashMessage flash={editing || removing ? null : action.flash} />
      <Loaded query={items}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>Nog geen galerij-items.</Empty>
          ) : (
            <div className="portal-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Volgorde</th>
                    <th scope="col">Beeld</th>
                    <th scope="col">Titel</th>
                    <th scope="col">Soort</th>
                    <th scope="col">Status</th>
                    <th scope="col">Acties</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((g) => (
                    <tr key={g.id}>
                      <td>{g.sortOrder}</td>
                      <td>
                        <img src={g.imagePath} alt={g.alt} className="adm-thumb" loading="lazy" />
                      </td>
                      <td>
                        {g.title}
                        <small>{g.imagePath}</small>
                      </td>
                      <td>
                        {g.category === "carwash" ? "Carwash" : "Detailing"} ·{" "}
                        {g.kind === "result" ? "Klantresultaat" : "Sfeerbeeld"}
                        {g.kind === "result" && !g.resultConsent && (
                          <small>Geen toestemming geregistreerd</small>
                        )}
                      </td>
                      <td>
                        <Badge tone={g.published ? "confirmed" : "cancelled"}>
                          {g.published ? "Gepubliceerd" : "Niet gepubliceerd"}
                        </Badge>
                      </td>
                      <td className="adm-row-actions">
                        <button
                          type="button"
                          className="button small light"
                          onClick={() => open(g)}
                        >
                          Wijzigen
                        </button>
                        <button
                          type="button"
                          className="button small light adm-danger-text"
                          onClick={() => {
                            action.clear();
                            setRemoving(g);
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
          title={editing.row ? "Galerij-item wijzigen" : "Galerij-item toevoegen"}
          description="Gebruik een bestaand pad met contenthash, bv. /media/naam.1a2b3c4d.webp."
          warning={
            form.kind === "result" && form.published && !form.resultConsent
              ? "Een klantresultaat mag alleen gepubliceerd worden met toestemming van de klant."
              : undefined
          }
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setEditing(null)}
          onSubmit={async () => {
            const fields = {
              title: form.title,
              category: form.category,
              kind: form.kind,
              imagePath: form.imagePath.trim(),
              afterImagePath: form.afterImagePath.trim() || null,
              alt: form.alt,
              resultConsent: form.resultConsent,
              published: form.published,
              sortOrder: Number.parseInt(form.sortOrder, 10) || 0,
            };
            return (
              await action.run(
                () =>
                  editing.row
                    ? api.patch(`/gallery/${editing.row.id}`, {
                        ...fields,
                        expectedVersion: editing.row.version,
                      })
                    : api.post("/gallery", fields),
                editing.row ? "Het item is gewijzigd." : "Het item is toegevoegd.",
              )
            ).ok;
          }}
        >
          <Field label="Titel" error={fieldError(action.error, "title")}>
            <input
              required
              maxLength={80}
              value={form.title}
              onChange={(e) => set({ title: e.target.value })}
            />
          </Field>
          <div className="form-row">
            <Field label="Categorie">
              <select
                value={form.category}
                onChange={(e) => set({ category: e.target.value as Form["category"] })}
              >
                <option value="detailing">Detailing</option>
                <option value="carwash">Carwash</option>
              </select>
            </Field>
            <Field label="Soort">
              <select
                value={form.kind}
                onChange={(e) => set({ kind: e.target.value as Form["kind"] })}
              >
                <option value="atmosphere">Sfeerbeeld</option>
                <option value="result">Klantresultaat</option>
              </select>
            </Field>
            <Field label="Volgorde">
              <input
                type="number"
                min={0}
                max={10000}
                value={form.sortOrder}
                onChange={(e) => set({ sortOrder: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Beeldpad" error={fieldError(action.error, "imagePath")}>
            <input
              required
              value={form.imagePath}
              onChange={(e) => set({ imagePath: e.target.value })}
            />
          </Field>
          <Field
            label="Beeldpad ‘na’ (optioneel)"
            error={fieldError(action.error, "afterImagePath")}
          >
            <input
              value={form.afterImagePath}
              onChange={(e) => set({ afterImagePath: e.target.value })}
            />
          </Field>
          <Field label="Alternatieve tekst" error={fieldError(action.error, "alt")}>
            <input
              required
              maxLength={200}
              value={form.alt}
              onChange={(e) => set({ alt: e.target.value })}
            />
          </Field>
          {form.kind === "result" && (
            <Toggle
              label="Klant gaf toestemming"
              checked={form.resultConsent}
              onChange={(v) => set({ resultConsent: v })}
            />
          )}
          <Toggle
            label="Gepubliceerd"
            checked={form.published}
            onChange={(v) => set({ published: v })}
          />
        </ActionDialog>
      )}
      {removing && (
        <ActionDialog
          title="Galerij-item verwijderen"
          description={`${removing.title}. Het beeldbestand zelf blijft op de server.`}
          confirmLabel="Verwijderen"
          danger
          pending={action.pending}
          flash={action.flash}
          onClose={() => setRemoving(null)}
          onSubmit={async () =>
            (
              await action.run(
                () => api.delete(`/gallery/${removing.id}`, { expectedVersion: removing.version }),
                "Het item is verwijderd.",
              )
            ).ok
          }
        />
      )}
    </Panel>
  );
}
