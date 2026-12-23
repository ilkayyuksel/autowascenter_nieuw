import { useEffect, useRef, useState, type DragEvent } from "react";
import { ArrowDown, ArrowUp, ImageUp, Plus } from "lucide-react";
import type { GalleryAsset, GalleryRow } from "@/lib/admin-api";
import { precheckFile, uploadRules } from "@/lib/gallery-upload";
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

/**
 * Gallery management (F4.11): photos are uploaded to the API, which checks and re-encodes them
 * (WebP, no EXIF/GPS) into the media volume. Nothing is kept in the browser: the preview is an
 * object URL of the chosen file, and the list is refetched after every confirmed change.
 */

type Form = {
  title: string;
  description: string;
  category: GalleryRow["category"];
  kind: GalleryRow["kind"];
  alt: string;
  resultConsent: boolean;
  published: boolean;
};

const emptyForm = (): Form => ({
  title: "",
  description: "",
  category: "detailing",
  kind: "atmosphere",
  alt: "",
  resultConsent: false,
  published: true,
});

const sizeLabel = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} kB`;

/** The thumbnail of an uploaded photo, fetched with the admin session (also when unpublished). */
function AssetPreview({ asset, alt }: { asset: GalleryAsset; alt: string }) {
  const api = useAdminClient();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);
    api.blob(`/media/${asset.id}/thumb`).then(
      (blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      },
      () => active && setFailed(true),
    );
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, asset.id]);
  if (failed) return <span className="adm-thumb adm-thumb--missing">Geen voorbeeld</span>;
  if (!url) return <span className="adm-thumb adm-thumb--loading" aria-label="Voorbeeld laden" />;
  return <img src={url} alt={alt} className="adm-thumb" />;
}

function RowImage({ row }: { row: GalleryRow }) {
  if (row.asset) return <AssetPreview asset={row.asset} alt={row.alt} />;
  if (row.imagePath)
    return <img src={row.imagePath} alt={row.alt} className="adm-thumb" loading="lazy" />;
  return <span className="adm-thumb adm-thumb--missing">Geen beeld</span>;
}

/** Drag-and-drop plus a normal file picker; shows the chosen file and a local preview. */
function PhotoPicker({
  file,
  onFile,
  error,
  current,
}: {
  file: File | null;
  onFile: (file: File | null, error: string | null) => void;
  error: string | null;
  current: GalleryRow | null;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const choose = (chosen: File | undefined) => {
    if (!chosen) return;
    const problem = precheckFile(chosen);
    onFile(problem ? null : chosen, problem);
  };
  const drop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    choose(event.dataTransfer.files[0]);
  };

  return (
    <div className="adm-photo">
      <div
        className={`adm-dropzone${dragging ? " is-dragging" : ""}`}
        data-testid="gallery-dropzone"
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        {preview ? (
          <img src={preview} alt="Voorbeeld van de gekozen foto" className="adm-photo__preview" />
        ) : current ? (
          <RowImage row={current} />
        ) : (
          <ImageUp size={28} aria-hidden="true" />
        )}
        <p>
          {file ? (
            <>
              <strong>{file.name}</strong> · {sizeLabel(file.size)}
            </>
          ) : current ? (
            "Sleep een nieuwe foto hierheen om de huidige te vervangen, of"
          ) : (
            "Sleep een foto hierheen, of"
          )}
        </p>
        <button type="button" className="button small light" onClick={() => input.current?.click()}>
          {file ? "Andere foto kiezen" : "Bestand kiezen"}
        </button>
        {file && (
          <button type="button" className="button small light" onClick={() => onFile(null, null)}>
            Keuze wissen
          </button>
        )}
        <input
          ref={input}
          type="file"
          accept={uploadRules.types.join(",")}
          className="sr-only"
          aria-label="Foto kiezen"
          data-testid="gallery-file"
          onChange={(event) => {
            choose(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>
      <small>
        JPEG, PNG of WebP, maximaal 15 MB. De server zet de foto om naar WebP en verwijdert EXIF- en
        GPS-gegevens.
      </small>
      {error && (
        <small className="adm-field__error" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}

export function Gallery() {
  const api = useAdminClient();
  const action = useAdminAction();
  const items = useAdminData(["gallery"], (c) => c.get<GalleryRow[]>("/gallery"));
  const [editing, setEditing] = useState<{ row: GalleryRow | null } | null>(null);
  const [removing, setRemoving] = useState<GalleryRow | null>(null);
  const [form, setForm] = useState<Form>(emptyForm());
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  // A photo that was uploaded but whose item could not be saved yet: a retry does not re-send it.
  const uploaded = useRef<{ file: File; assetId: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));

  const open = (row: GalleryRow | null) => {
    action.clear();
    setFile(null);
    setFileError(null);
    setProgress(null);
    uploaded.current = null;
    setForm(
      row
        ? {
            title: row.title,
            description: row.description ?? "",
            category: row.category,
            kind: row.kind,
            alt: row.alt,
            resultConsent: row.resultConsent,
            published: row.published,
          }
        : emptyForm(),
    );
    setEditing({ row });
  };

  const close = () => {
    // Cancelling during the upload stops the transfer: the API then stores nothing.
    abort.current?.abort();
    abort.current = null;
    setEditing(null);
    setProgress(null);
  };

  async function save(row: GalleryRow | null) {
    if (!row && !file) {
      setFileError("Kies eerst een foto.");
      return false;
    }
    const result = await action.run(
      async () => {
        let assetId: string | null = null;
        if (file) {
          if (uploaded.current?.file === file) assetId = uploaded.current.assetId;
          else {
            abort.current = new AbortController();
            setProgress(0);
            const asset = await api.upload<GalleryAsset>("/media", file, {
              onProgress: setProgress,
              signal: abort.current.signal,
            });
            setProgress(1);
            assetId = asset.id;
            uploaded.current = { file, assetId };
          }
        }
        const fields = {
          title: form.title,
          description: form.description.trim() || null,
          category: form.category,
          kind: form.kind,
          alt: form.alt,
          resultConsent: form.kind === "result" && form.resultConsent,
          published: form.published,
          ...(assetId ? { imageAssetId: assetId, imagePath: null } : {}),
        };
        return row
          ? api.patch(`/gallery/${row.id}`, { ...fields, expectedVersion: row.version })
          : api.post("/gallery", { ...fields, sortOrder: nextPosition(items.data ?? []) });
      },
      row
        ? file
          ? "De foto is vervangen. De vorige foto staat niet meer op de website."
          : "Het item is gewijzigd."
        : form.published
          ? "De foto is opgeslagen en staat op de website."
          : "De foto is opgeslagen (nog niet gepubliceerd).",
    );
    abort.current = null;
    if (!result.ok) setProgress(null);
    return result.ok;
  }

  async function move(rows: GalleryRow[], index: number, by: -1 | 1) {
    const next = [...rows];
    const [row] = next.splice(index, 1);
    next.splice(index + by, 0, row!);
    await action.run(
      () =>
        api.put("/gallery/order", {
          items: next.map((r) => ({ id: r.id, expectedVersion: r.version })),
        }),
      "De volgorde is aangepast.",
    );
  }

  const togglePublished = (row: GalleryRow) =>
    action.run(
      () =>
        api.patch(`/gallery/${row.id}`, {
          published: !row.published,
          expectedVersion: row.version,
        }),
      row.published ? "De foto staat niet meer op de website." : "De foto staat op de website.",
    );

  const busyText =
    progress === null
      ? null
      : progress < 1
        ? `Uploaden… ${Math.round(progress * 100)}%`
        : "Foto wordt verwerkt en opgeslagen…";

  return (
    <Panel
      title="Galerij"
      description="Upload foto's voor de galerij op de website. Alleen gepubliceerde items zijn zichtbaar voor bezoekers; de volgorde hier is de volgorde op de website."
      actions={
        <button type="button" className="button small" onClick={() => open(null)}>
          <Plus size={15} aria-hidden="true" /> Foto toevoegen
        </button>
      }
    >
      <FlashMessage flash={editing || removing ? null : action.flash} />
      <Loaded query={items}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>Nog geen foto's. Kies “Foto toevoegen” om de eerste te uploaden.</Empty>
          ) : (
            <div className="portal-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Volgorde</th>
                    <th scope="col">Foto</th>
                    <th scope="col">Titel</th>
                    <th scope="col">Soort</th>
                    <th scope="col">Status</th>
                    <th scope="col">Acties</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((g, index) => (
                    <tr key={g.id} data-testid="gallery-row">
                      <td className="adm-order">
                        <button
                          type="button"
                          className="button small light"
                          aria-label={`${g.title} omhoog`}
                          disabled={index === 0 || action.pending}
                          onClick={() => move(rows, index, -1)}
                        >
                          <ArrowUp size={14} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="button small light"
                          aria-label={`${g.title} omlaag`}
                          disabled={index === rows.length - 1 || action.pending}
                          onClick={() => move(rows, index, 1)}
                        >
                          <ArrowDown size={14} aria-hidden="true" />
                        </button>
                      </td>
                      <td>
                        <RowImage row={g} />
                      </td>
                      <td>
                        {g.title}
                        {g.description && <small>{g.description}</small>}
                        <small>
                          {g.asset
                            ? `Geüpload · ${g.asset.width} × ${g.asset.height} px · ${sizeLabel(g.asset.sourceBytes)}`
                            : "Vast beeld van de website"}
                        </small>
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
                          {g.published ? "Gepubliceerd" : "Verborgen"}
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
                          className="button small light"
                          disabled={action.pending}
                          onClick={() => togglePublished(g)}
                        >
                          {g.published ? "Verbergen" : "Publiceren"}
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
          title={editing.row ? "Foto wijzigen of vervangen" : "Foto toevoegen"}
          description={
            editing.row
              ? "Pas de gegevens aan of kies een nieuwe foto om de huidige te vervangen."
              : "Kies een foto en vul de gegevens in. De foto wordt pas opgeslagen als je op Uploaden klikt."
          }
          warning={
            form.kind === "result" && form.published && !form.resultConsent
              ? "Een klantresultaat mag alleen gepubliceerd worden met toestemming van de klant."
              : undefined
          }
          confirmLabel={file ? "Uploaden en opslaan" : "Opslaan"}
          pending={action.pending}
          flash={action.flash}
          onClose={close}
          onSubmit={() => save(editing.row)}
        >
          <PhotoPicker
            file={file}
            current={editing.row}
            error={fileError ?? fieldError(action.error, "imageAssetId") ?? null}
            onFile={(chosen, problem) => {
              setFile(chosen);
              setFileError(problem);
              setProgress(null);
            }}
          />
          {busyText && (
            <div className="adm-progress" data-testid="upload-progress">
              <progress
                max={100}
                value={Math.round((progress ?? 0) * 100)}
                aria-label="Uploadvoortgang"
              />
              <span aria-live="polite">{busyText}</span>
            </div>
          )}
          <Field label="Titel" error={fieldError(action.error, "title")}>
            <input
              required
              maxLength={80}
              value={form.title}
              onChange={(e) => set({ title: e.target.value })}
            />
          </Field>
          <Field label="Beschrijving (optioneel)" error={fieldError(action.error, "description")}>
            <textarea
              maxLength={500}
              rows={2}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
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
          </div>
          <Field
            label="Alternatieve tekst"
            hint="Beschrijf wat op de foto staat, voor schermlezers en zoekmachines."
            error={fieldError(action.error, "alt")}
          >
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
            label="Gepubliceerd (zichtbaar op de website)"
            checked={form.published}
            onChange={(v) => set({ published: v })}
          />
        </ActionDialog>
      )}
      {removing && (
        <ActionDialog
          title="Foto verwijderen"
          description={
            removing.asset
              ? `${removing.title}. Het item verdwijnt meteen van de website. De foto wordt gearchiveerd en na de bewaartermijn definitief verwijderd.`
              : `${removing.title}. Het item verdwijnt van de website; het vaste beeld zelf blijft deel van de website.`
          }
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

/** A new item goes to the end of the gallery. */
function nextPosition(rows: GalleryRow[]) {
  return Math.min(10_000, rows.reduce((max, r) => Math.max(max, r.sortOrder), 0) + 10);
}
