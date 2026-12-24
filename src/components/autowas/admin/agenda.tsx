import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import {
  addDays,
  formatDateTime,
  formatDay,
  formatMinutes,
  locationLabel,
  periodLabel,
  zonedParts,
  type AdminApiError,
  type BlockedPeriod,
  type Paged,
  type ScheduleView,
} from "@/lib/admin-api";
import { useAdminSession } from "../admin-access";
import { useAdminSearch } from "../admin";
import { BUSINESS_TZ, StatusBadge } from "./bookings";
import {
  ActionDialog,
  Badge,
  Empty,
  Field,
  FlashMessage,
  Loaded,
  Pager,
  Panel,
  fieldError,
  useAdminAction,
  useAdminClient,
  useAdminData,
} from "./ui";

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const today = () => zonedParts(new Date(), BUSINESS_TZ).date;

/** ISO weekday (1 = Monday) of a calendar date. */
const isoWeekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

function range(view: string, date: string) {
  if (view === "day") return { from: date, to: date, step: 1 };
  if (view === "list") return { from: date, to: addDays(date, 13), step: 14 };
  const monday = addDays(date, 1 - isoWeekday(date));
  return { from: monday, to: addDays(monday, 6), step: 7 };
}

const blockLabel = (b: BlockedPeriod) =>
  `${formatDay(b.startsOn)}${b.endsOn !== b.startsOn ? ` – ${formatDay(b.endsOn)}` : ""}${
    b.wholeDays ? " · hele dag" : ` · ${b.startTime}–${b.endTime}`
  }`;

/**
 * Day, week and list views of what the API has planned. Confirmed appointments and reservations
 * (an open request with the start time the customer chose, F4.16) occupy the one team's time;
 * requests without a chosen time are shown as the customer's preference. Free start times are
 * only calculated by the API for the booking wizard; this view shows what exists.
 */
export function Agenda() {
  const [search, setSearch] = useAdminSearch();
  const view = search.view === "day" || search.view === "list" ? search.view : "week";
  const date = search.date && isoDate.test(search.date) ? search.date : today();
  const { from, to, step } = range(view, date);
  const schedule = useAdminData(["schedule", from, to], (api) =>
    api.get<ScheduleView>("/schedule", { from, to }),
  );
  const days = Array.from(
    { length: (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 },
    (_, i) => addDays(from, i),
  );

  return (
    <Panel>
      <div className="adm-toolbar-row">
        <div className="adm-segmented" role="group" aria-label="Weergave">
          {(["day", "week", "list"] as const).map((v) => (
            <button
              key={v}
              type="button"
              className={`button small ${view === v ? "" : "light"}`}
              aria-pressed={view === v}
              onClick={() => setSearch({ view: v })}
            >
              {v === "day" ? "Dag" : v === "week" ? "Week" : "Lijst (14 dagen)"}
            </button>
          ))}
        </div>
        <div className="adm-date-nav">
          <button
            type="button"
            className="button small light"
            aria-label="Vorige periode"
            onClick={() => setSearch({ date: addDays(date, -step) })}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="button small light"
            onClick={() => setSearch({ date: undefined })}
          >
            Vandaag
          </button>
          <input
            type="date"
            aria-label="Datum"
            value={date}
            onChange={(e) => isoDate.test(e.target.value) && setSearch({ date: e.target.value })}
          />
          <button
            type="button"
            className="button small light"
            aria-label="Volgende periode"
            onClick={() => setSearch({ date: addDays(date, step) })}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
        <strong className="adm-range">
          {formatDay(from)}
          {from !== to ? ` – ${formatDay(to)}` : ""}
        </strong>
      </div>
      <p className="adm-note">
        Bevestigde afspraken en gereserveerde aanvragen (door de klant gekozen startuur, nog niet
        bevestigd) nemen tijd in van het ene detailingteam, in het Detailcenter en op locatie.
        Annuleren geeft het tijdstip vrij. Aanvragen zonder gekozen tijdstip tonen de voorkeur.
      </p>
      <Loaded query={schedule}>
        {(data) => (
          <>
            <TravelBufferNote data={data} />
            <div className={`adm-agenda adm-agenda--${view}`}>
              {days.map((day) => {
                const weekday = isoWeekday(day);
                const hours = data.detailingWorkHours.find((h) => h.weekday === weekday);
                const appointments = data.appointments.filter(
                  (a) => zonedParts(a.scheduledStartAt, BUSINESS_TZ).date === day,
                );
                const requests = data.requests.filter(
                  (r) => r.preferredDate === day || r.alternativeDate === day,
                );
                const blocks = data.blockedPeriods.filter(
                  (b) => b.startsOn <= day && b.endsOn >= day,
                );
                const empty = !appointments.length && !requests.length && !blocks.length;
                if (view === "list" && empty) return null;
                return (
                  <section key={day} className="adm-day" aria-label={formatDay(day)}>
                    <header>
                      <strong>{formatDay(day)}</strong>
                      <small>
                        Werkuren detailing:{" "}
                        {!hours || hours.status === "not_configured"
                          ? "niet ingesteld"
                          : hours.status === "closed"
                            ? "gesloten"
                            : `${hours.opensAt}–${hours.closesAt}`}
                      </small>
                    </header>
                    {blocks.map((b) => (
                      <div key={b.id} className="adm-slot adm-slot--block">
                        <Badge tone="cancelled">Geblokkeerd</Badge>{" "}
                        {b.wholeDays ? "Hele dag" : `${b.startTime}–${b.endTime}`} · {b.reason}
                      </div>
                    ))}
                    {appointments.map((a) => (
                      <div
                        key={a.id}
                        className={`adm-slot ${a.blocksCapacity ? "adm-slot--confirmed" : "adm-slot--muted"}`}
                      >
                        <strong>
                          {zonedParts(a.scheduledStartAt, BUSINESS_TZ).time}–
                          {zonedParts(a.scheduledEndAt, BUSINESS_TZ).time}
                        </strong>{" "}
                        <StatusBadge status={a.status} />
                        {a.kind === "reservation" && (
                          <Badge tone="request">Gereserveerd · nog niet bevestigd</Badge>
                        )}
                        <span>
                          <Link
                            to="/admin"
                            search={{ tab: "reservaties", id: a.id }}
                            className="text-link"
                          >
                            {a.reference}
                          </Link>{" "}
                          · {a.contactFirstName} {a.contactLastName} · {a.vehicleCategoryName}
                        </span>
                        <small>
                          {locationLabel[a.location]}
                          {a.travelZoneName ? ` (${a.travelZoneName})` : ""} · duur{" "}
                          {formatMinutes(a.totalDurationMinutes)}
                          {a.services?.length ? ` · ${a.services.join(", ")}` : ""}
                        </small>
                      </div>
                    ))}
                    {requests.map((r) => (
                      <div key={`${r.id}-${day}`} className="adm-slot adm-slot--request">
                        <Badge tone="request">
                          {r.preferredDate === day ? "Voorkeur" : "Alternatief"} ·{" "}
                          {periodLabel[r.preferredPeriod]}
                        </Badge>
                        <span>
                          <Link
                            to="/admin"
                            search={{ tab: "reservaties", id: r.id }}
                            className="text-link"
                          >
                            {r.reference}
                          </Link>{" "}
                          · {r.contactFirstName} {r.contactLastName} ·{" "}
                          <StatusBadge status={r.status} />
                        </span>
                        <small>{locationLabel[r.location]} · nog niet ingepland</small>
                      </div>
                    ))}
                    {empty && <p className="adm-muted">Niets gepland.</p>}
                  </section>
                );
              })}
              {view === "list" &&
                !data.appointments.length &&
                !data.requests.length &&
                !data.blockedPeriods.length && <Empty>Niets gepland in deze 14 dagen.</Empty>}
            </div>
          </>
        )}
      </Loaded>
    </Panel>
  );
}

type BlockForm = {
  startsOn: string;
  endsOn: string;
  wholeDays: boolean;
  startTime: string;
  endTime: string;
  reason: string;
};

/**
 * F4.17: the owner's travel buffer and any consecutive appointments at different places in this
 * period that lie closer together than it (detected only; nothing is moved). The buffer is extra
 * space between appointments, never part of an appointment's duration.
 */
function TravelBufferNote({ data }: { data: ScheduleView }) {
  const buffer = data.travelBufferMinutes;
  const conflicts = data.travelConflicts ?? [];
  return (
    <>
      <p className="adm-note" data-testid="agenda-travel-buffer">
        {buffer === null || buffer === undefined
          ? "Reistijdbuffer tussen verschillende locaties: nog niet ingesteld (Bedrijfsgegevens). Online zijn er dan geen starturen op locatie."
          : buffer === 0
            ? "Reistijdbuffer tussen verschillende locaties: 0 minuten (bewust geen buffer)."
            : `Reistijdbuffer tussen verschillende locaties: ${buffer} minuten. Die tijd zit tussen de afspraken, niet in de duur ervan.`}
      </p>
      {conflicts.length > 0 && (
        <div className="adm-warning" role="note" data-testid="agenda-travel-conflicts">
          <strong>Te weinig reistijd tussen deze opeenvolgende afspraken:</strong>
          <ul>
            {conflicts.map((c) => (
              <li key={`${c.earlierReference}-${c.laterReference}`}>
                {c.earlierReference} → {c.laterReference}: {c.gapMinutes} min ertussen,{" "}
                {c.missingMinutes} min tekort
              </li>
            ))}
          </ul>
          <small>
            Plan een van beide om of annuleer ze; er wordt niets automatisch verplaatst.
          </small>
        </div>
      )}
    </>
  );
}

function ConflictList({ error }: { error: AdminApiError | null }) {
  const list = error?.details["appointments"];
  if (!Array.isArray(list) || !list.length) return null;
  return (
    <div className="adm-warning" role="note">
      <strong>Deze afspraken of gereserveerde aanvragen vallen in de blokkade:</strong>
      <ul>
        {(list as { reference?: string; scheduledStartAt?: string }[]).map((a) => (
          <li key={`${a.reference}`}>
            {a.reference} · {formatDateTime(a.scheduledStartAt)}
          </li>
        ))}
      </ul>
      <small>
        Plan die afspraken eerst om of annuleer ze; de blokkade verandert niets automatisch.
      </small>
    </div>
  );
}

/** Blocked periods: list from today on, create, edit and delete (with version check). */
export function BlockedPeriods() {
  const session = useAdminSession();
  const canManage = session.permissions.includes("schedule:blocks:manage");
  const [search, setSearch] = useAdminSearch();
  const api = useAdminClient();
  const action = useAdminAction();
  const from = search.from && isoDate.test(search.from) ? search.from : today();
  const query = { page: search.page ?? 1, pageSize: 25, from };
  const list = useAdminData(["blocked-periods", query], (client) =>
    client.get<Paged<BlockedPeriod>>("/blocked-periods", query),
  );
  const [editing, setEditing] = useState<BlockedPeriod | "new" | null>(null);
  const [removing, setRemoving] = useState<BlockedPeriod | null>(null);
  const [form, setForm] = useState<BlockForm>(emptyBlock());

  const open = (block: BlockedPeriod | "new") => {
    action.clear();
    setForm(
      block === "new"
        ? emptyBlock()
        : {
            startsOn: block.startsOn,
            endsOn: block.endsOn,
            wholeDays: block.wholeDays,
            startTime: block.startTime ?? "08:00",
            endTime: block.endTime ?? "12:00",
            reason: block.reason,
          },
    );
    setEditing(block);
  };
  const body = () => ({
    startsOn: form.startsOn,
    endsOn: form.endsOn,
    startTime: form.wholeDays ? null : form.startTime,
    endTime: form.wholeDays ? null : form.endTime,
    reason: form.reason.trim(),
  });
  const set = (patch: Partial<BlockForm>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <Panel
      title="Blokkades"
      description="Een blokkade verhindert nieuwe inplanningen in die periode. Bestaande bevestigde afspraken moeten eerst verplaatst worden."
      actions={
        canManage && (
          <button type="button" className="button small" onClick={() => open("new")}>
            <Plus size={15} aria-hidden="true" /> Blokkade toevoegen
          </button>
        )
      }
    >
      <FlashMessage flash={editing || removing ? null : action.flash} />
      <div className="adm-filters">
        <Field label="Vanaf">
          <input
            type="date"
            value={from}
            onChange={(e) => setSearch({ from: e.target.value || undefined, page: undefined })}
          />
        </Field>
      </div>
      <Loaded query={list}>
        {({ data, page }) =>
          data.length === 0 ? (
            <Empty>Geen blokkades vanaf deze datum.</Empty>
          ) : (
            <>
              <div className="portal-table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Periode</th>
                      <th scope="col">Reden</th>
                      {canManage && <th scope="col">Acties</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {data.map((b) => (
                      <tr key={b.id}>
                        <td>{blockLabel(b)}</td>
                        <td>{b.reason}</td>
                        {canManage && (
                          <td className="adm-row-actions">
                            <button
                              type="button"
                              className="button small light"
                              onClick={() => open(b)}
                            >
                              Wijzigen
                            </button>
                            <button
                              type="button"
                              className="button small light adm-danger-text"
                              onClick={() => {
                                action.clear();
                                setRemoving(b);
                              }}
                            >
                              Verwijderen
                            </button>
                          </td>
                        )}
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

      {editing && (
        <ActionDialog
          title={editing === "new" ? "Blokkade toevoegen" : "Blokkade wijzigen"}
          description="De server weigert de blokkade als er een bevestigde afspraak in valt."
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setEditing(null)}
          onSubmit={async () =>
            (
              await action.run(
                () =>
                  editing === "new"
                    ? api.post<BlockedPeriod>("/blocked-periods", body())
                    : api.patch<BlockedPeriod>(`/blocked-periods/${editing.id}`, {
                        ...body(),
                        expectedVersion: editing.version,
                      }),
                editing === "new" ? "De blokkade is toegevoegd." : "De blokkade is gewijzigd.",
              )
            ).ok
          }
        >
          <div className="form-row">
            <Field label="Van" error={fieldError(action.error, "startsOn")}>
              <input
                type="date"
                required
                value={form.startsOn}
                onChange={(e) =>
                  set({
                    startsOn: e.target.value,
                    endsOn: form.endsOn < e.target.value ? e.target.value : form.endsOn,
                  })
                }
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
          <label className="booking-checkbox">
            <input
              type="checkbox"
              checked={form.wholeDays}
              onChange={(e) => set({ wholeDays: e.target.checked })}
            />
            Hele dag(en)
          </label>
          {!form.wholeDays && (
            <div className="form-row">
              <Field label="Van uur" error={fieldError(action.error, "startTime")}>
                <input
                  type="time"
                  required
                  value={form.startTime}
                  onChange={(e) => set({ startTime: e.target.value })}
                />
              </Field>
              <Field label="Tot uur" error={fieldError(action.error, "endTime")}>
                <input
                  type="time"
                  required
                  value={form.endTime}
                  onChange={(e) => set({ endTime: e.target.value })}
                />
              </Field>
            </div>
          )}
          <Field label="Reden (intern)" error={fieldError(action.error, "reason")}>
            <input
              required
              maxLength={100}
              value={form.reason}
              onChange={(e) => set({ reason: e.target.value })}
            />
          </Field>
          <ConflictList error={action.error} />
        </ActionDialog>
      )}
      {removing && (
        <ActionDialog
          title="Blokkade verwijderen"
          description={`${blockLabel(removing)} · ${removing.reason}`}
          warning="Na verwijderen kan in deze periode opnieuw ingepland worden."
          confirmLabel="Verwijderen"
          danger
          pending={action.pending}
          flash={action.flash}
          onClose={() => setRemoving(null)}
          onSubmit={async () =>
            (
              await action.run(
                () =>
                  api.delete(`/blocked-periods/${removing.id}`, {
                    expectedVersion: removing.version,
                  }),
                "De blokkade is verwijderd.",
              )
            ).ok
          }
        />
      )}
    </Panel>
  );
}

function emptyBlock(): BlockForm {
  const day = today();
  return {
    startsOn: day,
    endsOn: day,
    wholeDays: true,
    startTime: "08:00",
    endTime: "12:00",
    reason: "",
  };
}
