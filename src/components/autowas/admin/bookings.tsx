import { useState, type FormEvent } from "react";
import { ArrowLeft, Search } from "lucide-react";
import {
  bookingActions,
  bookingStatuses,
  bookingStatusLabel,
  centsToInput,
  formatCents,
  formatDateTime,
  formatDay,
  formatMinutes,
  locationLabel,
  parseEuroInput,
  periodLabel,
  priceKindLabel,
  zonedIso,
  zonedParts,
  type AdminApiError,
  type BookingDetail,
  type BookingSummary,
  type Paged,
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

/** Business time zone of the API (`business_settings.timezone`, not editable). */
export const BUSINESS_TZ = "Europe/Brussels";

export const statusTone: Record<string, string> = {
  requested: "request",
  under_review: "progress",
  accepted: "progress",
  confirmed: "confirmed",
  completed: "done",
  cancelled: "cancelled",
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <Badge tone={statusTone[status] ?? "neutral"}>{bookingStatusLabel[status] ?? status}</Badge>
  );
}

export function Bookings() {
  const [search] = useAdminSearch();
  return search.id ? <BookingDetailView id={search.id} /> : <BookingList />;
}

function BookingList() {
  const [search, setSearch] = useAdminSearch();
  const [q, setQ] = useState(search.q ?? "");
  const query = {
    page: search.page ?? 1,
    pageSize: 25,
    q: search.q,
    status: search.status,
    location: search.location,
    dateField: search.dateField ?? "preferred",
    from: search.from,
    to: search.to,
    sort: search.sort ?? "created",
    order: search.order ?? "desc",
  };
  const list = useAdminData(["bookings", query], (api) =>
    api.get<Paged<BookingSummary>>("/booking-requests", query),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSearch({ q: q.trim() || undefined, page: undefined });
  };
  return (
    <Panel>
      <form className="adm-filters" onSubmit={submit} role="search" aria-label="Boekingen zoeken">
        <Field label="Zoeken">
          <span className="adm-search">
            <Search size={15} aria-hidden="true" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Referentie, naam of e-mail"
              maxLength={100}
            />
          </span>
        </Field>
        <Field label="Status">
          <select
            value={search.status ?? ""}
            onChange={(e) => setSearch({ status: e.target.value || undefined, page: undefined })}
          >
            <option value="">Alle statussen</option>
            <option value="requested,under_review,accepted">Open (te behandelen)</option>
            {bookingStatuses.map((s) => (
              <option key={s} value={s}>
                {bookingStatusLabel[s]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Locatie">
          <select
            value={search.location ?? ""}
            onChange={(e) => setSearch({ location: e.target.value || undefined, page: undefined })}
          >
            <option value="">Beide</option>
            <option value="detailcenter">Detailcenter</option>
            <option value="on_site">Op locatie</option>
          </select>
        </Field>
        <Field label="Datum">
          <select
            value={search.dateField ?? "preferred"}
            onChange={(e) => setSearch({ dateField: e.target.value, page: undefined })}
          >
            <option value="preferred">Voorkeursdatum</option>
            <option value="scheduled">Geplande datum</option>
            <option value="created">Aangevraagd op</option>
          </select>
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
        <Field label="Sorteren">
          <select
            value={`${search.sort ?? "created"}:${search.order ?? "desc"}`}
            onChange={(e) => {
              const [sort, order] = e.target.value.split(":");
              setSearch({ sort, order, page: undefined });
            }}
          >
            <option value="created:desc">Nieuwste aanvraag eerst</option>
            <option value="created:asc">Oudste aanvraag eerst</option>
            <option value="preferred:asc">Voorkeursdatum oplopend</option>
            <option value="scheduled:asc">Geplande datum oplopend</option>
            <option value="reference:asc">Referentie</option>
          </select>
        </Field>
        <button type="submit" className="button small">
          Zoeken
        </button>
      </form>
      <Loaded query={list}>
        {({ data, page }) =>
          data.length === 0 ? (
            <Empty>Geen aanvragen gevonden voor deze filters.</Empty>
          ) : (
            <>
              <div className="portal-table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Referentie</th>
                      <th scope="col">Klant</th>
                      <th scope="col">Status</th>
                      <th scope="col">Locatie</th>
                      <th scope="col">Voorkeur</th>
                      <th scope="col">Gepland</th>
                      <th scope="col">Prijs (incl. btw)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.map((b) => (
                      <tr key={b.id}>
                        <td>
                          <button
                            type="button"
                            className="text-link"
                            onClick={() => setSearch({ id: b.id }, false)}
                          >
                            {b.reference}
                          </button>
                        </td>
                        <td>
                          {b.contactFirstName} {b.contactLastName}
                          <small>
                            {b.vehicleCategoryName}
                            {b.linkedCustomer ? " · klantaccount" : ""}
                          </small>
                        </td>
                        <td>
                          <StatusBadge status={b.status} />
                        </td>
                        <td>
                          {locationLabel[b.location]}
                          {b.travelZoneName && <small>{b.travelZoneName}</small>}
                        </td>
                        <td>
                          {formatDay(b.preferredDate)}
                          <small>{periodLabel[b.preferredPeriod]}</small>
                        </td>
                        <td>{b.scheduledStartAt ? formatDateTime(b.scheduledStartAt) : "—"}</td>
                        <td>
                          {b.finalPriceCents !== null
                            ? formatCents(b.finalPriceCents)
                            : b.totalCents !== null
                              ? `${b.priceKind === "from" ? "vanaf " : ""}${formatCents(b.totalCents)}`
                              : "Op aanvraag"}
                          <small>
                            {b.finalPriceCents !== null
                              ? b.customerAgreed
                                ? "Eindprijs · klant akkoord"
                                : "Eindprijs · akkoord ontbreekt"
                              : "Indicatie bij aanvraag"}
                          </small>
                        </td>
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

type Dialog =
  | "review"
  | "accept"
  | "final-price"
  | "customer-agreement"
  | "schedule"
  | "reschedule"
  | "release"
  | "complete"
  | "cancel"
  | "notes"
  | null;

function BookingDetailView({ id }: { id: string }) {
  const [, setSearch] = useAdminSearch();
  const detail = useAdminData(["booking", id], (api) =>
    api.get<BookingDetail>(`/booking-requests/${id}`),
  );
  return (
    <>
      <button
        type="button"
        className="text-link adm-back"
        onClick={() => setSearch({ id: undefined })}
      >
        <ArrowLeft size={15} aria-hidden="true" /> Terug naar alle aanvragen
      </button>
      <Loaded query={detail}>{(booking) => <BookingDetailPanel booking={booking} />}</Loaded>
    </>
  );
}

function ConflictDetails({ error }: { error: AdminApiError | null }) {
  const list = error?.details["appointments"];
  if (!Array.isArray(list) || list.length === 0) return null;
  return (
    <div className="adm-warning" role="note">
      <strong>Conflicterende afspraken:</strong>
      <ul>
        {(list as { reference?: string; scheduledStartAt?: string }[]).map((a) => (
          <li key={`${a.reference}-${a.scheduledStartAt}`}>
            {a.reference} · {formatDateTime(a.scheduledStartAt)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function BookingDetailPanel({ booking }: { booking: BookingDetail }) {
  const session = useAdminSession();
  const canManage = session.permissions.includes("bookings:manage");
  const api = useAdminClient();
  const action = useAdminAction();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [note, setNote] = useState("");
  const [price, setPrice] = useState(centsToInput(booking.finalPriceCents ?? booking.totalCents));
  const scheduled = booking.scheduledStartAt
    ? zonedParts(booking.scheduledStartAt, BUSINESS_TZ)
    : null;
  const [date, setDate] = useState(scheduled?.date ?? booking.preferredDate);
  const [time, setTime] = useState(scheduled?.time ?? "09:00");
  const [notes, setNotes] = useState(booking.adminNotes ?? "");
  const allowed = bookingActions(booking.status);
  const path = `/booking-requests/${booking.id}`;
  const open = (next: Dialog) => {
    action.clear();
    setNote("");
    setDialog(next);
  };

  const act = async (endpoint: string, body: Record<string, unknown>, success: string) =>
    (
      await action.run(
        () =>
          api.post<BookingDetail>(`${path}/${endpoint}`, {
            expectedVersion: booking.version,
            ...body,
          }),
        success,
      )
    ).ok;

  const extras = booking.items.filter((i) => i.role === "extra");
  const mains = booking.items.filter((i) => i.role !== "extra");

  return (
    <div className="adm-detail">
      <FlashMessage flash={dialog ? null : action.flash} />
      <ConflictDetails error={dialog ? null : action.error} />
      <Panel
        title={`Aanvraag ${booking.reference}`}
        description={
          <>
            <StatusBadge status={booking.status} /> · aangevraagd op{" "}
            {formatDateTime(booking.createdAt)} · versie {booking.version}
          </>
        }
        actions={
          canManage && (
            <div className="adm-actions">
              {allowed.review && (
                <button type="button" className="button small light" onClick={() => open("review")}>
                  In behandeling nemen
                </button>
              )}
              {allowed.accept && (
                <button type="button" className="button small light" onClick={() => open("accept")}>
                  Aanvaarden
                </button>
              )}
              {allowed.finalPrice && (
                <button
                  type="button"
                  className="button small light"
                  onClick={() => open("final-price")}
                >
                  Eindprijs vastleggen
                </button>
              )}
              {allowed.agreement && booking.finalPriceCents !== null && (
                <button
                  type="button"
                  className="button small light"
                  onClick={() => open("customer-agreement")}
                >
                  Klantakkoord registreren
                </button>
              )}
              {allowed.schedule && (
                <button type="button" className="button small" onClick={() => open("schedule")}>
                  Definitief inplannen
                </button>
              )}
              {allowed.reschedule && (
                <button
                  type="button"
                  className="button small light"
                  onClick={() => open("reschedule")}
                >
                  Herplannen
                </button>
              )}
              {allowed.release && (
                <button
                  type="button"
                  className="button small light"
                  onClick={() => open("release")}
                >
                  Tijdslot vrijgeven
                </button>
              )}
              {allowed.complete && (
                <button
                  type="button"
                  className="button small light"
                  onClick={() => open("complete")}
                >
                  Afwerken
                </button>
              )}
              {allowed.cancel && (
                <button
                  type="button"
                  className="button small light adm-danger-text"
                  onClick={() => open("cancel")}
                >
                  Annuleren
                </button>
              )}
            </div>
          )
        }
      >
        {booking.status !== "confirmed" && booking.status !== "completed" && (
          <p className="adm-note">
            Dit is (nog) geen bevestigde afspraak. Alleen de status “Ingepland (bevestigd)” betekent
            dat datum en uur vastliggen.
            {booking.scheduledStartAt && booking.status !== "cancelled"
              ? " Het door de klant gekozen tijdstip is wel gereserveerd: het houdt de capaciteit vast tot de aanvraag wordt geannuleerd."
              : ""}
          </p>
        )}
        <div className="adm-detail-grid">
          <dl className="adm-dl">
            <h3>Klant</h3>
            <dt>Naam</dt>
            <dd>
              {booking.contactFirstName} {booking.contactLastName}
            </dd>
            <dt>E-mail</dt>
            <dd>
              <a href={`mailto:${booking.contactEmail}`}>{booking.contactEmail}</a>
            </dd>
            <dt>Telefoon</dt>
            <dd>
              <a href={`tel:${booking.contactPhone}`}>{booking.contactPhone}</a>
            </dd>
            <dt>Klantaccount</dt>
            <dd>{booking.customerId ? "Gekoppeld" : "Gast"}</dd>
            {booking.notes && (
              <>
                <dt>Opmerkingen klant</dt>
                <dd className="adm-pre">{booking.notes}</dd>
              </>
            )}
          </dl>
          <dl className="adm-dl">
            <h3>Voertuig en locatie</h3>
            <dt>Voertuig</dt>
            <dd>
              {booking.vehicleCategoryName}
              {booking.vehicleMakeModel ? ` · ${booking.vehicleMakeModel}` : ""}
            </dd>
            <dt>Locatie</dt>
            <dd>{locationLabel[booking.location]}</dd>
            {booking.location === "on_site" && (
              <>
                <dt>Adres</dt>
                <dd>
                  {[booking.street, [booking.postcode, booking.city].filter(Boolean).join(" ")]
                    .filter(Boolean)
                    .join(", ") || "—"}
                </dd>
                <dt>Zone</dt>
                <dd>{booking.travelZoneName ?? "—"}</dd>
                <dt>Overdekte garage</dt>
                <dd>
                  {booking.coveredGarage === null
                    ? "Niet gevraagd"
                    : booking.coveredGarage
                      ? "Ja"
                      : "Nee"}
                </dd>
              </>
            )}
          </dl>
          <dl className="adm-dl">
            <h3>Voorkeur van de klant</h3>
            <dt>Voorkeursdatum</dt>
            <dd>{formatDay(booking.preferredDate)}</dd>
            <dt>Alternatieve datum</dt>
            <dd>{formatDay(booking.alternativeDate)}</dd>
            <dt>Periode</dt>
            <dd>{periodLabel[booking.preferredPeriod]}</dd>
            <dt>
              {booking.status === "confirmed" || booking.status === "completed"
                ? "Gepland"
                : "Gekozen tijdstip"}
            </dt>
            <dd>
              {booking.scheduledStartAt
                ? `${formatDateTime(booking.scheduledStartAt)} – ${formatDateTime(booking.scheduledEndAt)}${
                    booking.status === "confirmed" || booking.status === "completed"
                      ? ""
                      : booking.status === "cancelled"
                        ? " (vrijgegeven)"
                        : " (gereserveerd, nog niet bevestigd)"
                  }`
                : "Nog niet ingepland"}
            </dd>
          </dl>
        </div>

        <h3 className="adm-subhead">Behandelingen</h3>
        <div className="portal-table">
          <table>
            <thead>
              <tr>
                <th scope="col">Dienst</th>
                <th scope="col">Soort</th>
                <th scope="col">Prijs bij aanvraag</th>
                <th scope="col">Duur (snapshot)</th>
                <th scope="col">Duur volgens huidige instelling</th>
              </tr>
            </thead>
            <tbody>
              {[...mains, ...extras].map((item) => (
                <tr key={item.serviceSlug}>
                  <td>{item.serviceName}</td>
                  <td>{item.role === "extra" ? "Extra behandeling" : "Behandeling"}</td>
                  <td>
                    {item.amountCents === null
                      ? "Op aanvraag"
                      : `${item.priceKind === "from" ? "vanaf " : ""}${formatCents(item.amountCents)}`}
                  </td>
                  <td>
                    {item.snapshotDurationMinutes === null
                      ? "—"
                      : formatMinutes(item.snapshotDurationMinutes)}
                  </td>
                  <td>
                    {item.currentDuration.status === "configured" ? (
                      formatMinutes(item.currentDuration.minutes)
                    ) : (
                      <Badge tone="cancelled">Niet ingesteld</Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {booking.durationsMissing.length > 0 && (
          <p className="adm-warning" role="note">
            Voor {booking.durationsMissing.join(", ")} is geen behandelingsduur ingesteld. Deze
            aanvraag kan pas ingepland worden nadat de eigenaar de duur instelt (Behandelingsduur).
          </p>
        )}

        <div className="adm-detail-grid">
          <dl className="adm-dl">
            <h3>Prijssnapshot bij aanvraag (historisch)</h3>
            <dt>Behandelingen</dt>
            <dd>{formatCents(booking.servicesSubtotalCents)}</dd>
            <dt>Verplaatsing</dt>
            <dd>{formatCents(booking.travelFeeCents)}</dd>
            <dt>Totaal</dt>
            <dd>
              {booking.totalCents === null
                ? "Op aanvraag"
                : `${booking.priceKind === "from" ? "vanaf " : ""}${formatCents(booking.totalCents)}`}{" "}
              <small>({priceKindLabel[booking.priceKind]})</small>
            </dd>
          </dl>
          <dl className="adm-dl">
            <h3>Duur</h3>
            <dt>Totale duur nu</dt>
            <dd>{formatMinutes(booking.currentTotalDurationMinutes)}</dd>
            <dt>Duur bij inplanning (snapshot)</dt>
            <dd>
              {booking.totalDurationMinutes === null
                ? "—"
                : formatMinutes(booking.totalDurationMinutes)}
            </dd>
          </dl>
          <dl className="adm-dl">
            <h3>Eindprijs en akkoord</h3>
            <dt>Overeengekomen eindprijs</dt>
            <dd>
              {booking.finalPriceCents === null
                ? "Nog niet vastgelegd"
                : formatCents(booking.finalPriceCents)}
            </dd>
            <dt>Klantakkoord</dt>
            <dd>
              {booking.customerAgreedAt
                ? `Ja, ${formatCents(booking.customerAgreedPriceCents)} op ${formatDateTime(booking.customerAgreedAt)}`
                : booking.finalPriceCents === null
                  ? "—"
                  : "Nog geen akkoord op deze eindprijs"}
            </dd>
            {booking.cancellationReason && (
              <>
                <dt>Reden annulering</dt>
                <dd>{booking.cancellationReason}</dd>
              </>
            )}
          </dl>
        </div>

        <h3 className="adm-subhead">Statusgeschiedenis</h3>
        <ol className="adm-history">
          {booking.history.map((event, index) => (
            <li key={`${event.createdAt}-${index}`}>
              <strong>
                {event.fromStatus
                  ? `${bookingStatusLabel[event.fromStatus] ?? event.fromStatus} → `
                  : ""}
                {bookingStatusLabel[event.toStatus] ?? event.toStatus}
              </strong>
              <small>
                {formatDateTime(event.createdAt)} ·{" "}
                {event.staffMember?.displayName ??
                  (event.actor === "customer"
                    ? "Klant"
                    : event.actor === "system"
                      ? "Systeem"
                      : event.actor)}
              </small>
              {event.note && <p>{event.note}</p>}
            </li>
          ))}
        </ol>

        <h3 className="adm-subhead">Interne notitie</h3>
        <p className="adm-pre">{booking.adminNotes || "Geen notitie."}</p>
        {canManage && (
          <button type="button" className="button small light" onClick={() => open("notes")}>
            Notitie wijzigen
          </button>
        )}
      </Panel>

      {dialog === "review" && (
        <ActionDialog
          title="In behandeling nemen"
          description={`Aanvraag ${booking.reference} krijgt de status “In behandeling”.`}
          confirmLabel="In behandeling nemen"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setDialog(null)}
          onSubmit={() => act("review", note ? { note } : {}, "De aanvraag is in behandeling.")}
        >
          <NoteField value={note} onChange={setNote} />
        </ActionDialog>
      )}
      {dialog === "accept" && (
        <ActionDialog
          title="Aanvraag aanvaarden"
          description="De aanvraag is aanvaard maar nog niet ingepland: datum en uur liggen pas vast na ‘Definitief inplannen’."
          confirmLabel="Aanvaarden"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setDialog(null)}
          onSubmit={() => act("accept", note ? { note } : {}, "De aanvraag is aanvaard.")}
        >
          <NoteField value={note} onChange={setNote} />
        </ActionDialog>
      )}
      {dialog === "final-price" && (
        <ActionDialog
          title="Eindprijs vastleggen"
          description="Bedrag inclusief btw."
          warning="Na een nieuwe of gewijzigde eindprijs moet de klant opnieuw akkoord geven voor je kan inplannen."
          confirmLabel="Eindprijs opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setDialog(null)}
          onSubmit={() => {
            const cents = parseEuroInput(price);
            if (cents === null) {
              action.clear();
              return false;
            }
            return act(
              "final-price",
              { finalPriceCents: cents, ...(note ? { note } : {}) },
              "De eindprijs is opgeslagen. Registreer nu het akkoord van de klant.",
            );
          }}
        >
          <Field
            label="Eindprijs (€, incl. btw)"
            error={
              price && parseEuroInput(price) === null
                ? "Gebruik een bedrag zoals 149 of 149,50."
                : undefined
            }
          >
            <input
              inputMode="decimal"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              required
            />
          </Field>
          <NoteField value={note} onChange={setNote} />
        </ActionDialog>
      )}
      {dialog === "customer-agreement" && (
        <ActionDialog
          title="Klantakkoord registreren"
          description={`De klant gaat akkoord met de eindprijs van ${formatCents(booking.finalPriceCents)}.`}
          confirmLabel="Akkoord registreren"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setDialog(null)}
          onSubmit={() =>
            act(
              "customer-agreement",
              { agreedPriceCents: booking.finalPriceCents, note },
              "Het akkoord van de klant is geregistreerd.",
            )
          }
        >
          <Field label="Hoe ging de klant akkoord? (verplicht)">
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              required
              maxLength={500}
              placeholder="Bijvoorbeeld: telefonisch bevestigd op 12/3"
            />
          </Field>
        </ActionDialog>
      )}
      {(dialog === "schedule" || dialog === "reschedule") && (
        <ActionDialog
          title={dialog === "schedule" ? "Definitief inplannen" : "Herplannen"}
          description="De server controleert werkuren, blokkades, overlap met andere afspraken (één team) en de ingestelde duur."
          warning={
            dialog === "reschedule"
              ? "Wordt het nieuwe tijdstip geweigerd, dan blijft de afspraak op haar huidige tijdstip."
              : undefined
          }
          confirmLabel={dialog === "schedule" ? "Inplannen" : "Herplannen"}
          pending={action.pending}
          flash={action.flash}
          onClose={() => setDialog(null)}
          onSubmit={() =>
            act(
              dialog,
              { startAt: zonedIso(date, time, BUSINESS_TZ), ...(note ? { note } : {}) },
              dialog === "schedule"
                ? "De afspraak is ingepland en bevestigd door de server."
                : "De afspraak is verplaatst.",
            )
          }
        >
          <div className="form-row">
            <Field label="Datum">
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </Field>
            <Field label="Startuur">
              <input
                type="time"
                step={300}
                value={time}
                onChange={(e) => setTime(e.target.value)}
                required
              />
            </Field>
          </div>
          <p className="adm-note">
            Duur: {formatMinutes(booking.currentTotalDurationMinutes)}. Er worden geen tijdsloten
            voorgesteld; kies zelf een tijdstip binnen de detailing-werkuren.
          </p>
          <ConflictDetails error={action.error} />
          <NoteField value={note} onChange={setNote} />
        </ActionDialog>
      )}
      {dialog === "release" && (
        <ActionDialog
          title="Tijdslot vrijgeven"
          description="De afspraak gaat terug naar ‘Aanvaard’; het tijdslot komt vrij."
          confirmLabel="Vrijgeven"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setDialog(null)}
          onSubmit={() => act("release", note ? { note } : {}, "Het tijdslot is vrijgegeven.")}
        >
          <NoteField value={note} onChange={setNote} />
        </ActionDialog>
      )}
      {dialog === "complete" && (
        <ActionDialog
          title="Afspraak afwerken"
          description="Kan vanaf het starttijdstip van de afspraak."
          confirmLabel="Afgewerkt"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setDialog(null)}
          onSubmit={() => act("complete", note ? { note } : {}, "De afspraak is afgewerkt.")}
        >
          <NoteField value={note} onChange={setNote} />
        </ActionDialog>
      )}
      {dialog === "cancel" && (
        <ActionDialog
          title="Aanvraag annuleren"
          description={`Aanvraag ${booking.reference} wordt geannuleerd. Dit kan niet ongedaan gemaakt worden.`}
          warning="Laat de klant zelf weten dat de aanvraag geannuleerd is."
          confirmLabel="Annuleren bevestigen"
          danger
          pending={action.pending}
          flash={action.flash}
          onClose={() => setDialog(null)}
          onSubmit={() =>
            note.trim()
              ? act("cancel", { reason: note.trim() }, "De aanvraag is geannuleerd.")
              : false
          }
        >
          <Field label="Reden (verplicht)">
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              required
              maxLength={500}
              rows={3}
            />
          </Field>
        </ActionDialog>
      )}
      {dialog === "notes" && (
        <ActionDialog
          title="Interne notitie"
          description="Alleen zichtbaar voor medewerkers."
          confirmLabel="Opslaan"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setDialog(null)}
          onSubmit={async () =>
            (
              await action.run(
                () =>
                  api.patch<BookingDetail>(path, {
                    expectedVersion: booking.version,
                    adminNotes: notes.trim() ? notes : null,
                  }),
                "De notitie is opgeslagen.",
              )
            ).ok
          }
        >
          <Field label="Notitie">
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={2000}
              rows={5}
            />
          </Field>
        </ActionDialog>
      )}
    </div>
  );
}

function NoteField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Notitie (optioneel, komt in de statusgeschiedenis)">
      <input value={value} onChange={(e) => onChange(e.target.value)} maxLength={500} />
    </Field>
  );
}
