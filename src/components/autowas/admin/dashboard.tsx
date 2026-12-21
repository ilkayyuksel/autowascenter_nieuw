import { Link } from "@tanstack/react-router";
import {
  addDays,
  formatDateTime,
  formatDay,
  locationLabel,
  periodLabel,
  zonedParts,
  type BookingSummary,
  type EnquirySummary,
  type Paged,
  type ScheduleView,
} from "@/lib/admin-api";
import { useAdminSession } from "../admin-access";
import { BUSINESS_TZ, StatusBadge } from "./bookings";
import { Empty, Loaded, Panel, useAdminData } from "./ui";

/** Today's numbers, straight from the API; nothing is counted or kept in the browser. */
export function Dashboard() {
  const session = useAdminSession();
  const can = (permission: string) => session.permissions.includes(permission);
  const today = zonedParts(new Date(), BUSINESS_TZ).date;
  const open = useAdminData(["dashboard", "open"], (api) =>
    api.get<Paged<BookingSummary>>("/booking-requests", {
      status: "requested,under_review,accepted",
      sort: "created",
      order: "asc",
      pageSize: 8,
    }),
  );
  const schedule = useAdminData(
    ["dashboard", "schedule", today],
    (api) => api.get<ScheduleView>("/schedule", { from: today, to: addDays(today, 6) }),
    { enabled: can("schedule:read") },
  );
  const enquiries = useAdminData(
    ["dashboard", "enquiries"],
    (api) => api.get<Paged<EnquirySummary>>("/enquiries", { status: "new", pageSize: 5 }),
    { enabled: can("enquiries:read") },
  );

  return (
    <>
      <div className="admin-kpis" aria-label="Kerncijfers">
        <article>
          <span>Open aanvragen</span>
          <strong data-testid="kpi-open">{open.data ? open.data.page.total : "—"}</strong>
          <small>Aangevraagd, in behandeling of aanvaard</small>
        </article>
        {can("schedule:read") && (
          <article>
            <span>Afspraken vandaag</span>
            <strong>
              {schedule.data
                ? schedule.data.appointments.filter(
                    (a) =>
                      a.blocksCapacity &&
                      zonedParts(a.scheduledStartAt, BUSINESS_TZ).date === today,
                  ).length
                : "—"}
            </strong>
            <small>Bevestigd door de planning</small>
          </article>
        )}
        {can("schedule:read") && (
          <article>
            <span>Afspraken komende 7 dagen</span>
            <strong>
              {schedule.data
                ? schedule.data.appointments.filter((a) => a.blocksCapacity).length
                : "—"}
            </strong>
            <small>Inclusief vandaag</small>
          </article>
        )}
        {can("enquiries:read") && (
          <article>
            <span>Nieuwe berichten</span>
            <strong>{enquiries.data ? enquiries.data.page.total : "—"}</strong>
            <small>Contact, offertes en cadeaubonnen</small>
          </article>
        )}
      </div>

      <div className="adm-columns">
        <Panel
          title="Oudste open aanvragen"
          actions={
            <Link
              to="/admin"
              search={{ tab: "reservaties", status: "requested,under_review,accepted" }}
              className="text-link"
            >
              Alle open aanvragen
            </Link>
          }
        >
          <Loaded query={open}>
            {({ data }) =>
              data.length === 0 ? (
                <Empty>Geen open aanvragen.</Empty>
              ) : (
                <ul className="adm-list">
                  {data.map((b) => (
                    <li key={b.id}>
                      <Link
                        to="/admin"
                        search={{ tab: "reservaties", id: b.id }}
                        className="text-link"
                      >
                        {b.reference}
                      </Link>{" "}
                      <StatusBadge status={b.status} />
                      <small>
                        {b.contactFirstName} {b.contactLastName} · {locationLabel[b.location]} ·
                        voorkeur {formatDay(b.preferredDate)} ({periodLabel[b.preferredPeriod]})
                      </small>
                    </li>
                  ))}
                </ul>
              )
            }
          </Loaded>
        </Panel>

        {can("schedule:read") && (
          <Panel
            title="Bevestigde afspraken komende 7 dagen"
            actions={
              <Link
                to="/admin"
                search={{ tab: "agenda", view: "week", date: today }}
                className="text-link"
              >
                Naar de agenda
              </Link>
            }
          >
            <Loaded query={schedule}>
              {(view) => {
                const planned = view.appointments.filter((a) => a.blocksCapacity);
                return planned.length === 0 ? (
                  <Empty>Geen bevestigde afspraken in deze periode.</Empty>
                ) : (
                  <ul className="adm-list">
                    {planned.map((a) => (
                      <li key={a.id}>
                        <strong>{formatDateTime(a.scheduledStartAt)}</strong> ·{" "}
                        <Link
                          to="/admin"
                          search={{ tab: "reservaties", id: a.id }}
                          className="text-link"
                        >
                          {a.reference}
                        </Link>
                        <small>
                          {a.contactFirstName} {a.contactLastName} · {a.vehicleCategoryName} ·{" "}
                          {locationLabel[a.location]}
                        </small>
                      </li>
                    ))}
                  </ul>
                );
              }}
            </Loaded>
          </Panel>
        )}
      </div>
    </>
  );
}
