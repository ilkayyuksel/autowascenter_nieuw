import { useState } from "react";
import {
  formatDateTime,
  weekdayLabel,
  type AdminApiError,
  type HoursDay,
  type HoursWeek,
} from "@/lib/admin-api";
import {
  ActionDialog,
  FlashMessage,
  Loaded,
  Panel,
  useAdminAction,
  useAdminClient,
  useAdminData,
} from "./ui";

type Kind = "opening" | "detailing";
const paths: Record<Kind, string> = {
  opening: "/opening-hours",
  detailing: "/detailing-work-hours",
};

export function Hours() {
  return (
    <>
      <HoursPanel kind="opening" />
      <HoursPanel kind="detailing" />
    </>
  );
}

const describe = (d: HoursDay) =>
  d.status === "open"
    ? `${d.opensAt}–${d.closesAt}`
    : d.status === "closed"
      ? "gesloten"
      : "niet ingesteld";

const valid = (d: HoursDay) =>
  d.status !== "open" || Boolean(d.opensAt && d.closesAt && d.opensAt < d.closesAt);

function WorkHoursConflict({ error }: { error: AdminApiError | null }) {
  const list = error?.code === "WORK_HOURS_CONFLICT" ? error.details["appointments"] : null;
  if (!Array.isArray(list) || !list.length) return null;
  return (
    <div className="adm-warning" role="note">
      <strong>Deze afspraken of gereserveerde aanvragen vallen buiten de nieuwe werkuren:</strong>
      <ul>
        {(list as { reference?: string; scheduledStartAt?: string }[]).map((a) => (
          <li key={a.reference}>
            {a.reference} · {formatDateTime(a.scheduledStartAt)}
          </li>
        ))}
      </ul>
      <small>
        Er is niets gewijzigd. Herplan of annuleer deze afspraken eerst; afspraken worden nooit
        automatisch verplaatst.
      </small>
    </div>
  );
}

/**
 * One week of hours. Opening hours are the public carwash hours (open or closed); detailing work
 * hours limit planning and may also be "not set". Nothing is pre-filled.
 */
function HoursPanel({ kind }: { kind: Kind }) {
  const api = useAdminClient();
  const action = useAdminAction();
  const week = useAdminData(["hours", kind], (c) => c.get<HoursWeek>(paths[kind]));
  const [draft, setDraft] = useState<Record<number, HoursDay>>({});
  const [confirming, setConfirming] = useState(false);
  const detailing = kind === "detailing";

  const days = (week.data?.days ?? []).map((d) => draft[d.weekday] ?? d);
  const changed = days.filter(
    (d) => draft[d.weekday] && describe(d) !== describe(week.data!.days[d.weekday - 1]!),
  );
  const invalid = changed.some((d) => !valid(d));
  const edit = (day: HoursDay, patch: Partial<HoursDay>) =>
    setDraft((all) => ({ ...all, [day.weekday]: { ...day, ...patch } }));

  const body = () => ({
    revision: week.data!.revision,
    days: changed.map((d) =>
      d.status === "open"
        ? { weekday: d.weekday, status: "open", opensAt: d.opensAt, closesAt: d.closesAt }
        : { weekday: d.weekday, status: d.status },
    ),
  });

  return (
    <Panel
      title={detailing ? "Werkuren detailing" : "Openingsuren carwash"}
      description={
        detailing
          ? "Binnen deze uren kan het team detailing-afspraken inplannen. ‘Niet ingesteld’ betekent: op die dag kan niet ingepland worden."
          : "Zoals getoond op de website. De carwash blijft walk-in: er worden geen reservaties gemaakt."
      }
    >
      <FlashMessage flash={confirming ? null : action.flash} />
      {!confirming && <WorkHoursConflict error={action.error} />}
      <Loaded query={week}>
        {() => (
          <>
            <div className="portal-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Dag</th>
                    <th scope="col">Status</th>
                    <th scope="col">Van</th>
                    <th scope="col">Tot</th>
                  </tr>
                </thead>
                <tbody>
                  {days.map((d) => (
                    <tr key={d.weekday} className={draft[d.weekday] ? "adm-changed" : undefined}>
                      <th scope="row">{weekdayLabel[d.weekday]}</th>
                      <td>
                        <select
                          aria-label={`Status ${weekdayLabel[d.weekday]}`}
                          value={d.status}
                          onChange={(e) =>
                            edit(d, {
                              status: e.target.value as HoursDay["status"],
                              ...(e.target.value === "open"
                                ? {}
                                : { opensAt: null, closesAt: null }),
                            })
                          }
                        >
                          <option value="open">Open</option>
                          <option value="closed">Gesloten</option>
                          {(detailing || d.status === "not_configured") && (
                            <option value="not_configured" disabled={!detailing}>
                              Niet ingesteld
                            </option>
                          )}
                        </select>
                      </td>
                      <td>
                        <input
                          type="time"
                          aria-label={`Van ${weekdayLabel[d.weekday]}`}
                          disabled={d.status !== "open"}
                          value={d.opensAt ?? ""}
                          onChange={(e) => edit(d, { opensAt: e.target.value || null })}
                        />
                      </td>
                      <td>
                        <input
                          type="time"
                          aria-label={`Tot ${weekdayLabel[d.weekday]}`}
                          disabled={d.status !== "open"}
                          value={d.closesAt ?? ""}
                          onChange={(e) => edit(d, { closesAt: e.target.value || null })}
                        />
                        {draft[d.weekday] && !valid(d) && (
                          <small className="adm-field__error">
                            Vul van en tot in; tot ligt na van.
                          </small>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="adm-savebar">
              <span>
                {changed.length
                  ? `${changed.length} ${changed.length === 1 ? "dag" : "dagen"} gewijzigd, nog niet opgeslagen.`
                  : "Geen niet-opgeslagen wijzigingen."}
              </span>
              <button
                type="button"
                className="button small light"
                disabled={!changed.length}
                onClick={() => setDraft({})}
              >
                Ongedaan maken
              </button>
              <button
                type="button"
                className="button small"
                disabled={!changed.length || invalid}
                onClick={() => {
                  action.clear();
                  setConfirming(true);
                }}
              >
                {detailing ? "Werkuren opslaan" : "Openingsuren opslaan"}
              </button>
            </div>
          </>
        )}
      </Loaded>
      {confirming && week.data && (
        <ActionDialog
          title={detailing ? "Werkuren detailing opslaan" : "Openingsuren opslaan"}
          description={changed.map((d) => `${weekdayLabel[d.weekday]}: ${describe(d)}`).join(" · ")}
          warning={
            detailing
              ? "De server controleert of alle toekomstige afspraken en gereserveerde aanvragen binnen de nieuwe werkuren blijven. Is dat niet zo, dan wordt niets gewijzigd."
              : "De nieuwe openingsuren verschijnen binnen enkele minuten op de website."
          }
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setConfirming(false)}
          onSubmit={async () => {
            const result = await action.run(
              () => api.put<HoursWeek>(paths[kind], body()),
              detailing ? "De werkuren zijn opgeslagen." : "De openingsuren zijn opgeslagen.",
            );
            if (result.ok) setDraft({});
            return result.ok;
          }}
        >
          <WorkHoursConflict error={action.error} />
        </ActionDialog>
      )}
    </Panel>
  );
}
