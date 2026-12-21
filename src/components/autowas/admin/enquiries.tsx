import { useState, type FormEvent } from "react";
import { ArrowLeft, Search } from "lucide-react";
import {
  enquiryStatusLabel,
  enquiryTypeLabel,
  formatDateTime,
  type EnquiryDetail,
  type EnquirySummary,
  type Paged,
  type StaffRow,
} from "@/lib/admin-api";
import { useAdminSession } from "../admin-access";
import { useAdminSearch } from "../admin";
import {
  ActionDialog,
  Badge,
  Empty,
  Field,
  FlashMessage,
  Loaded,
  Pager,
  Panel,
  useAdminAction,
  useAdminClient,
  useAdminData,
} from "./ui";

const statusTone: Record<string, string> = {
  new: "request",
  in_progress: "progress",
  answered: "confirmed",
  archived: "cancelled",
};

/** Active staff for the handler choice; only the owner may read the staff list. */
function useStaffChoices() {
  const session = useAdminSession();
  const allowed = session.permissions.includes("staff:manage");
  const staff = useAdminData(["staff"], (c) => c.get<StaffRow[]>("/staff"), { enabled: allowed });
  return (staff.data ?? []).filter((s) => s.active);
}

export function Enquiries() {
  const [search] = useAdminSearch();
  return search.id ? <EnquiryView id={search.id} /> : <EnquiryList />;
}

function EnquiryList() {
  const session = useAdminSession();
  const [search, setSearch] = useAdminSearch();
  const [q, setQ] = useState(search.q ?? "");
  const staff = useStaffChoices();
  const query = {
    page: search.page ?? 1,
    pageSize: 25,
    type: search.type,
    status: search.status,
    q: search.q,
  };
  const list = useAdminData(["enquiries", query], (c) =>
    c.get<Paged<EnquirySummary>>("/enquiries", query),
  );
  const handler = (id: string | null) =>
    !id
      ? "—"
      : id === session.staffMemberId
        ? "Jij"
        : (staff.find((s) => s.id === id)?.displayName ?? "Medewerker");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSearch({ q: q.trim() || undefined, page: undefined });
  };
  return (
    <Panel>
      <form className="adm-filters" role="search" aria-label="Berichten zoeken" onSubmit={submit}>
        <Field label="Zoeken">
          <span className="adm-search">
            <Search size={15} aria-hidden="true" />
            <input
              value={q}
              maxLength={100}
              placeholder="Referentie, naam, e-mail"
              onChange={(e) => setQ(e.target.value)}
            />
          </span>
        </Field>
        <Field label="Soort">
          <select
            value={search.type ?? ""}
            onChange={(e) => setSearch({ type: e.target.value || undefined, page: undefined })}
          >
            <option value="">Alle soorten</option>
            {Object.entries(enquiryTypeLabel).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Status">
          <select
            value={search.status ?? ""}
            onChange={(e) => setSearch({ status: e.target.value || undefined, page: undefined })}
          >
            <option value="">Alle statussen</option>
            <option value="new,in_progress">Open (nieuw of in behandeling)</option>
            {Object.entries(enquiryStatusLabel).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <button type="submit" className="button small">
          Zoeken
        </button>
      </form>
      <Loaded query={list}>
        {({ data, page }) =>
          data.length === 0 ? (
            <Empty>Geen berichten voor deze filters.</Empty>
          ) : (
            <>
              <div className="portal-table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Referentie</th>
                      <th scope="col">Soort</th>
                      <th scope="col">Van</th>
                      <th scope="col">Onderwerp</th>
                      <th scope="col">Status</th>
                      <th scope="col">Behandelaar</th>
                      <th scope="col">Ontvangen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.map((e) => (
                      <tr key={e.id}>
                        <td>
                          <button
                            type="button"
                            className="text-link"
                            onClick={() => setSearch({ id: e.id }, false)}
                          >
                            {e.reference}
                          </button>
                        </td>
                        <td>{enquiryTypeLabel[e.type]}</td>
                        <td>{e.name}</td>
                        <td>{e.subject || "—"}</td>
                        <td>
                          <Badge tone={statusTone[e.status]}>{enquiryStatusLabel[e.status]}</Badge>
                        </td>
                        <td>{handler(e.handledBy)}</td>
                        <td>{formatDateTime(e.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager page={page} onPage={(p) => setSearch({ page: p })} />
            </>
          )
        }
      </Loaded>
    </Panel>
  );
}

const detailLabels: Record<string, string> = {
  company: "Bedrijf",
  vatNumber: "Btw-nummer",
  fleetSize: "Aantal voertuigen",
  amountCents: "Bedrag (centen)",
  amount: "Bedrag",
  recipient: "Ontvanger",
  recipientName: "Ontvanger",
  delivery: "Levering",
};

function EnquiryView({ id }: { id: string }) {
  const [, setSearch] = useAdminSearch();
  const enquiry = useAdminData(["enquiry", id], (c) => c.get<EnquiryDetail>(`/enquiries/${id}`));
  return (
    <>
      <button
        type="button"
        className="text-link adm-back"
        onClick={() => setSearch({ id: undefined })}
      >
        <ArrowLeft size={15} aria-hidden="true" /> Terug naar de inbox
      </button>
      <Loaded query={enquiry}>{(e) => <EnquiryPanel enquiry={e} />}</Loaded>
    </>
  );
}

function EnquiryPanel({ enquiry }: { enquiry: EnquiryDetail }) {
  const session = useAdminSession();
  const canManage = session.permissions.includes("enquiries:manage");
  const staff = useStaffChoices();
  const api = useAdminClient();
  const action = useAdminAction();
  const [change, setChange] = useState<{
    status?: string;
    handledBy?: string | null;
    label: string;
  } | null>(null);

  const open = (next: NonNullable<typeof change>) => {
    action.clear();
    setChange(next);
  };

  return (
    <Panel
      title={`${enquiryTypeLabel[enquiry.type]} ${enquiry.reference}`}
      description={
        <>
          <Badge tone={statusTone[enquiry.status]}>{enquiryStatusLabel[enquiry.status]}</Badge> ·
          ontvangen {formatDateTime(enquiry.createdAt)}
          {enquiry.answeredAt ? ` · beantwoord ${formatDateTime(enquiry.answeredAt)}` : ""}
        </>
      }
      actions={
        canManage && (
          <div className="adm-actions">
            {enquiry.status !== "in_progress" && enquiry.status !== "archived" && (
              <button
                type="button"
                className="button small light"
                onClick={() => open({ status: "in_progress", label: "In behandeling nemen" })}
              >
                In behandeling
              </button>
            )}
            {enquiry.status !== "answered" && (
              <button
                type="button"
                className="button small light"
                onClick={() => open({ status: "answered", label: "Als beantwoord markeren" })}
              >
                Beantwoord
              </button>
            )}
            {enquiry.status !== "archived" && (
              <button
                type="button"
                className="button small light"
                onClick={() => open({ status: "archived", label: "Archiveren" })}
              >
                Archiveren
              </button>
            )}
          </div>
        )
      }
    >
      <FlashMessage flash={change ? null : action.flash} />
      <div className="adm-detail-grid">
        <dl className="adm-dl">
          <h3>Afzender</h3>
          <dt>Naam</dt>
          <dd>{enquiry.name}</dd>
          <dt>E-mail</dt>
          <dd>
            <a href={`mailto:${enquiry.email}`}>{enquiry.email}</a>
          </dd>
          <dt>Telefoon</dt>
          <dd>{enquiry.phone ? <a href={`tel:${enquiry.phone}`}>{enquiry.phone}</a> : "—"}</dd>
        </dl>
        <dl className="adm-dl">
          <h3>Behandeling</h3>
          <dt>Behandelaar</dt>
          <dd>{enquiry.handledBy?.displayName ?? "Niemand"}</dd>
          {canManage && (
            <dd className="adm-actions">
              {session.staffMemberId && enquiry.handledBy?.id !== session.staffMemberId && (
                <button
                  type="button"
                  className="button small light"
                  onClick={() =>
                    open({ handledBy: session.staffMemberId ?? null, label: "Aan mij toewijzen" })
                  }
                >
                  Aan mij toewijzen
                </button>
              )}
              {staff.length > 0 && (
                <select
                  aria-label="Behandelaar kiezen"
                  value=""
                  onChange={(e) => {
                    const pick = staff.find((s) => s.id === e.target.value);
                    if (pick)
                      open({ handledBy: pick.id, label: `Toewijzen aan ${pick.displayName}` });
                  }}
                >
                  <option value="">Toewijzen aan…</option>
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.displayName}
                    </option>
                  ))}
                </select>
              )}
              {enquiry.handledBy && (
                <button
                  type="button"
                  className="button small light"
                  onClick={() => open({ handledBy: null, label: "Toewijzing wissen" })}
                >
                  Toewijzing wissen
                </button>
              )}
            </dd>
          )}
        </dl>
      </div>
      {enquiry.subject && <h3 className="adm-subhead">{enquiry.subject}</h3>}
      <p className="adm-pre">{enquiry.message || "Geen bericht."}</p>
      {enquiry.details && Object.keys(enquiry.details).length > 0 && (
        <dl className="adm-dl adm-dl--inline">
          {Object.entries(enquiry.details).map(([key, value]) => (
            <div key={key}>
              <dt>{detailLabels[key] ?? key}</dt>
              <dd>
                {typeof value === "string" || typeof value === "number"
                  ? String(value)
                  : JSON.stringify(value)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {change && (
        <ActionDialog
          title={change.label}
          description={`${enquiryTypeLabel[enquiry.type]} ${enquiry.reference} van ${enquiry.name}.`}
          warning={
            change.status === "answered"
              ? "Dit registreert alleen dat het bericht beantwoord is; er wordt geen e-mail verstuurd vanuit dit paneel."
              : undefined
          }
          confirmLabel="Bevestigen"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setChange(null)}
          onSubmit={async () =>
            (
              await action.run(
                () =>
                  api.patch(`/enquiries/${enquiry.id}`, {
                    expectedVersion: enquiry.version,
                    ...(change.status ? { status: change.status } : {}),
                    ...(change.handledBy !== undefined ? { handledBy: change.handledBy } : {}),
                  }),
                "Het bericht is bijgewerkt.",
              )
            ).ok
          }
        />
      )}
    </Panel>
  );
}
