import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Search } from "lucide-react";
import {
  formatDateTime,
  formatDay,
  locationLabel,
  type CustomerDetail,
  type CustomerSummary,
  type Paged,
} from "@/lib/admin-api";
import { useAdminSearch } from "../admin";
import { StatusBadge } from "./bookings";
import { Badge, Empty, Field, Loaded, Pager, Panel, useAdminData } from "./ui";

const fullName = (c: { firstName: string | null; lastName: string | null }) =>
  [c.firstName, c.lastName].filter(Boolean).join(" ") || "—";

export function Customers() {
  const [search] = useAdminSearch();
  return search.id ? <CustomerView id={search.id} /> : <CustomerList />;
}

function CustomerList() {
  const [search, setSearch] = useAdminSearch();
  const [q, setQ] = useState(search.q ?? "");
  const query = { page: search.page ?? 1, pageSize: 25, q: search.q };
  const list = useAdminData(["customers", query], (c) =>
    c.get<Paged<CustomerSummary>>("/customers", query),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = q.trim();
    setSearch({ q: value.length >= 2 ? value : undefined, page: undefined });
  };
  return (
    <Panel>
      <form className="adm-filters" role="search" aria-label="Klanten zoeken" onSubmit={submit}>
        <Field label="Zoeken" hint="Minstens 2 tekens: naam of e-mail.">
          <span className="adm-search">
            <Search size={15} aria-hidden="true" />
            <input value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} />
          </span>
        </Field>
        <button type="submit" className="button small">
          Zoeken
        </button>
      </form>
      <Loaded query={list}>
        {({ data, page }) =>
          data.length === 0 ? (
            <Empty>Geen klanten gevonden.</Empty>
          ) : (
            <>
              <div className="portal-table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Naam</th>
                      <th scope="col">E-mail</th>
                      <th scope="col">Account</th>
                      <th scope="col">Aanvragen</th>
                      <th scope="col">Sinds</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <button
                            type="button"
                            className="text-link"
                            onClick={() => setSearch({ id: c.id }, false)}
                          >
                            {c.anonymized ? "Geanonimiseerd" : fullName(c)}
                          </button>
                        </td>
                        <td>{c.anonymized ? "—" : c.email}</td>
                        <td>
                          {c.hasAccount ? (
                            <Badge tone="confirmed">Account</Badge>
                          ) : (
                            <Badge>Gast</Badge>
                          )}
                        </td>
                        <td>{c.bookingRequestCount}</td>
                        <td>{formatDateTime(c.createdAt)}</td>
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

function CustomerView({ id }: { id: string }) {
  const [, setSearch] = useAdminSearch();
  const customer = useAdminData(["customer", id], (c) => c.get<CustomerDetail>(`/customers/${id}`));
  return (
    <>
      <button
        type="button"
        className="text-link adm-back"
        onClick={() => setSearch({ id: undefined })}
      >
        <ArrowLeft size={15} aria-hidden="true" /> Terug naar alle klanten
      </button>
      <Loaded query={customer}>
        {(c) => (
          <Panel title={fullName(c)} description={`Klant sinds ${formatDateTime(c.createdAt)}`}>
            <dl className="adm-dl adm-dl--inline">
              <dt>E-mail</dt>
              <dd>
                <a href={`mailto:${c.email}`}>{c.email}</a>
              </dd>
              <dt>Telefoon</dt>
              <dd>{c.phone ? <a href={`tel:${c.phone}`}>{c.phone}</a> : "—"}</dd>
              <dt>Account</dt>
              <dd>
                {c.hasAccount
                  ? `Ja${c.emailVerified ? " · e-mail bevestigd" : ""}`
                  : "Geen account (gast)"}
              </dd>
            </dl>
            <h3 className="adm-subhead">Voertuigen</h3>
            {c.vehicles.length === 0 ? (
              <Empty>Geen voertuigen opgeslagen.</Empty>
            ) : (
              <ul className="adm-list">
                {c.vehicles.map((v) => (
                  <li key={v.id}>
                    {v.label || v.makeModel || v.vehicleCategory}
                    <small>
                      {v.vehicleCategory}
                      {v.makeModel ? ` · ${v.makeModel}` : ""}
                      {v.active ? "" : " · inactief"}
                    </small>
                  </li>
                ))}
              </ul>
            )}
            <h3 className="adm-subhead">Aanvragen</h3>
            {c.bookingRequests.length === 0 ? (
              <Empty>Nog geen aanvragen.</Empty>
            ) : (
              <div className="portal-table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Referentie</th>
                      <th scope="col">Status</th>
                      <th scope="col">Locatie</th>
                      <th scope="col">Voorkeur</th>
                      <th scope="col">Gepland</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.bookingRequests.map((b) => (
                      <tr key={b.id}>
                        <td>
                          <Link
                            to="/admin"
                            search={{ tab: "reservaties", id: b.id }}
                            className="text-link"
                          >
                            {b.reference}
                          </Link>
                        </td>
                        <td>
                          <StatusBadge status={b.status} />
                        </td>
                        <td>{locationLabel[b.location]}</td>
                        <td>{formatDay(b.preferredDate)}</td>
                        <td>{b.scheduledStartAt ? formatDateTime(b.scheduledStartAt) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}
      </Loaded>
    </>
  );
}
