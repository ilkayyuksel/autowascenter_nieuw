import { auditSummary, formatDateTime, type AuditRow, type Paged } from "@/lib/admin-api";
import { useAdminSearch } from "../admin";
import { Empty, Field, Loaded, Pager, Panel, useAdminData } from "./ui";

const entities: Record<string, string> = {
  booking_request: "Boekingsaanvraag",
  blocked_period: "Blokkade",
  business_settings: "Bedrijfsgegevens",
  detailing_work_hours: "Werkuren detailing",
  enquiry: "Bericht",
  gallery_item: "Galerij",
  opening_hours: "Openingsuren",
  postcode_zone_rule: "Postcoderegel",
  promotion: "Promotie",
  service: "Dienst",
  service_category: "Dienstcategorie",
  service_duration: "Behandelingsduur",
  service_offer: "Prijs",
  staff_member: "Medewerker",
  travel_zone: "Zone",
  vehicle_category: "Voertuigcategorie",
};

/** Read-only audit trail. Personal data in before/after values is never shown. */
export function AuditLog() {
  const [search, setSearch] = useAdminSearch();
  const query = {
    page: search.page ?? 1,
    pageSize: 50,
    entity: search.type,
    entityId: search.q,
    from: search.from,
    to: search.to,
  };
  const log = useAdminData(["audit", query], (c) => c.get<Paged<AuditRow>>("/audit-log", query));
  return (
    <Panel>
      <div className="adm-filters">
        <Field label="Onderdeel">
          <select
            value={search.type ?? ""}
            onChange={(e) => setSearch({ type: e.target.value || undefined, page: undefined })}
          >
            <option value="">Alle onderdelen</option>
            {Object.entries(entities).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Entiteit-ID">
          <input
            defaultValue={search.q ?? ""}
            maxLength={100}
            onBlur={(e) => setSearch({ q: e.target.value.trim() || undefined, page: undefined })}
          />
        </Field>
        <Field label="Van">
          <input
            type="date"
            value={search.from ?? ""}
            onChange={(e) => setSearch({ from: e.target.value || undefined, page: undefined })}
          />
        </Field>
        <Field label="Tot en met">
          <input
            type="date"
            value={search.to ?? ""}
            onChange={(e) => setSearch({ to: e.target.value || undefined, page: undefined })}
          />
        </Field>
      </div>
      <Loaded query={log}>
        {({ data, page }) =>
          data.length === 0 ? (
            <Empty>Geen auditregels voor deze filters.</Empty>
          ) : (
            <>
              <div className="portal-table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Datum</th>
                      <th scope="col">Door</th>
                      <th scope="col">Actie</th>
                      <th scope="col">Onderdeel</th>
                      <th scope="col">Entiteit-ID</th>
                      <th scope="col">Request-ID</th>
                      <th scope="col">Samenvatting</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.map((row) => (
                      <tr key={row.id}>
                        <td>{formatDateTime(row.createdAt)}</td>
                        <td>{row.staffMember.displayName ?? "Systeem"}</td>
                        <td>{row.action}</td>
                        <td>{entities[row.entity] ?? row.entity}</td>
                        <td>
                          <code>{row.entityId}</code>
                        </td>
                        <td>
                          <code>{row.requestId ?? "—"}</code>
                        </td>
                        <td className="adm-summary">{auditSummary(row)}</td>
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
