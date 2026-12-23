import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getRouteApi, Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useClerk } from "@clerk/tanstack-react-start";
import {
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarCheck,
  CalendarDays,
  ClipboardList,
  LogOut,
  UserRound,
} from "lucide-react";

import {
  AdminApiError,
  adminErrorMessage,
  createAdminClient,
  formatCents,
  locationLabel,
  periodLabel,
  type AdminClient,
} from "@/lib/admin-api";
import { safeReturnPath } from "@/lib/admin-access";
import {
  ACCOUNT_API_PREFIX,
  confirmedCancelMessage,
  customerCanCancel,
  ownPrice,
  ownStatuses,
  ownStatusLabel,
  ownStatusText,
  ownSummary,
  type OwnBooking,
  type OwnBookingDetail,
  type OwnProfile,
  type OwnStatus,
} from "@/lib/account-api";
import { clearAdminAccess, useAdminAccess, useSiteAuth } from "./admin-access";
import {
  ActionDialog,
  Badge,
  Empty,
  ErrorState,
  Field,
  FlashMessage,
  Loading,
  type Flash,
} from "./admin/ui";

/**
 * Customer portal (F4.9): "Mijn account". Everything comes from /api/v1/me for the signed-in
 * Clerk user; the server decides which customer that is and which requests are theirs. Nothing is
 * kept in the browser beyond react-query's memory, which is dropped on sign-out. A change is shown
 * as done only after the API confirmed it, and the data is then fetched again.
 */

const route = getRouteApi("/account");
const TZ = "Europe/Brussels";
const ACCOUNT_DATA = "account-data";

type Tab = "dashboard" | "afspraken" | "profiel";
const tabs: [Tab, string][] = [
  ["dashboard", "Overzicht"],
  ["afspraken", "Mijn afspraken"],
  ["profiel", "Profiel"],
];

const statusTone: Record<OwnStatus, string> = {
  requested: "request",
  under_review: "progress",
  accepted: "progress",
  confirmed: "confirmed",
  completed: "done",
  cancelled: "cancelled",
};

export function OwnStatusBadge({ status }: { status: OwnStatus }) {
  return <Badge tone={statusTone[status]}>{ownStatusLabel[status] ?? status}</Badge>;
}

// ---- Formatting ----------------------------------------------------------------------------------

/** "2026-12-24" → "do 24 december 2026" (a calendar date, no time zone shift). */
function formatPreferredDate(value: string | null) {
  if (!value) return "—";
  const [y, m, d] = value.split("-").map(Number);
  if (!y || !m || !d) return value;
  return new Intl.DateTimeFormat("nl-BE", {
    weekday: "short",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

const formatMoment = (value: string) =>
  new Intl.DateTimeFormat("nl-BE", {
    weekday: "short",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: TZ,
  }).format(new Date(value));

const formatTime = (value: string) =>
  new Intl.DateTimeFormat("nl-BE", { hour: "2-digit", minute: "2-digit", timeZone: TZ }).format(
    new Date(value),
  );

const formatCreated = (value: string) =>
  new Intl.DateTimeFormat("nl-BE", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: TZ,
  }).format(new Date(value));

/** The definitive appointment, only when the server gave a confirmed slot. */
function definitiveSlot(b: OwnBooking) {
  if (!b.scheduledStartAt || (b.status !== "confirmed" && b.status !== "completed")) return null;
  return `${formatMoment(b.scheduledStartAt)}${b.scheduledEndAt ? ` – ${formatTime(b.scheduledEndAt)}` : ""}`;
}

function PriceText({ booking }: { booking: OwnBooking }) {
  const price = ownPrice(booking);
  return (
    <>
      {price.cents === null
        ? "Op aanvraag"
        : `${price.from ? "vanaf " : ""}${formatCents(price.cents)}`}
    </>
  );
}

// ---- Data ----------------------------------------------------------------------------------------

function useAccountClient(): AdminClient {
  const { apiOrigin, sessionToken } = useSiteAuth();
  const queryClient = useQueryClient();
  return useMemo(
    () =>
      createAdminClient({
        apiOrigin,
        prefix: ACCOUNT_API_PREFIX,
        getToken: sessionToken ?? (async () => null),
        // The API no longer accepts the session: forget everything, the guard asks to sign in.
        onUnauthenticated: () => {
          queryClient.removeQueries({ queryKey: [ACCOUNT_DATA] });
          clearAdminAccess(queryClient);
        },
      }),
    [apiOrigin, sessionToken, queryClient],
  );
}

function useAccountData<T>(
  key: QueryKey,
  load: (api: AdminClient) => Promise<T>,
  options: { enabled?: boolean } = {},
): UseQueryResult<T, AdminApiError> {
  const api = useAccountClient();
  return useQuery<T, AdminApiError>({
    queryKey: [ACCOUNT_DATA, ...key],
    queryFn: () => load(api),
    enabled: options.enabled ?? true,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** One change against the API: success only after the API answered, then a refetch. */
function useAccountAction() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [flash, setFlash] = useState<Flash>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [ACCOUNT_DATA] });
  async function run<T>(action: () => Promise<T>, success: string | ((value: T) => string)) {
    if (pending) return { ok: false as const, error: new AdminApiError(0, "BUSY", "Even geduld…") };
    setPending(true);
    setFlash(null);
    try {
      const value = await action();
      setFlash({ kind: "ok", text: typeof success === "function" ? success(value) : success });
      await refresh();
      return { ok: true as const, value };
    } catch (caught) {
      const failure =
        caught instanceof AdminApiError ? caught : new AdminApiError(0, "UNKNOWN", "");
      setFlash({ kind: "error", text: accountErrorMessage(failure) });
      if (failure.code === "VERSION_CONFLICT" || failure.status === 409) await refresh();
      return { ok: false as const, error: failure };
    } finally {
      setPending(false);
    }
  }
  return { run, pending, flash, setFlash };
}

function accountErrorMessage(error: unknown) {
  if (error instanceof AdminApiError) {
    if (error.code === "CONFIRMED_NOT_CANCELLABLE") return confirmedCancelMessage;
    if (error.code === "INVALID_TRANSITION")
      return "Deze aanvraag kan niet meer online geannuleerd worden. De actuele status is opnieuw geladen.";
    if (error.code === "VERSION_CONFLICT")
      return "Deze aanvraag werd intussen gewijzigd. De actuele gegevens zijn opnieuw geladen; controleer en probeer opnieuw.";
    if (error.code === "EMAIL_NOT_VERIFIED")
      return "Bevestig eerst je e-mailadres bij je account voor je verder gaat.";
  }
  return adminErrorMessage(error);
}

const isNotFound = (error: unknown) =>
  error instanceof AdminApiError && (error.status === 404 || error.code === "VALIDATION_ERROR");

// ---- Guard -----------------------------------------------------------------------------------------

function Gate({
  title,
  text,
  busy,
  children,
}: {
  title: string;
  text: string;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className="aw-notfound admin-gate" aria-busy={busy} data-testid="account-gate">
      <div className="aw-container">
        <span className="aw-label">Mijn account</span>
        <h1 className="aw-h1">{title}</h1>
        <p className="aw-lead" role={busy ? "status" : undefined}>
          {text}
        </p>
        {children && <div className="aw-actions">{children}</div>}
      </div>
    </section>
  );
}

/** Signs out of Clerk after dropping every account and admin answer held in memory. */
function AccountSignOutButton({
  className,
  redirectUrl = "/",
  children,
}: {
  className?: string;
  redirectUrl?: string;
  children: ReactNode;
}) {
  const { signOut } = useClerk();
  const queryClient = useQueryClient();
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        queryClient.removeQueries({ queryKey: [ACCOUNT_DATA] });
        clearAdminAccess(queryClient);
        void signOut({ redirectUrl });
      }}
    >
      {children}
    </button>
  );
}

/**
 * Every account page needs a Clerk session. A guest is sent once to /sign-in with this page as
 * the (allowlisted) return path. Which data belongs to whom is decided by the API alone.
 */
export function AccountGuard({ children }: { children: ReactNode }) {
  const state = useAdminAccess();
  const navigate = useNavigate();
  const location = useLocation();
  const returnPath = safeReturnPath(location.href) ?? "/account";
  const redirected = useRef(false);
  useEffect(() => {
    if (state.phase !== "signed-out") {
      redirected.current = false;
      return;
    }
    if (redirected.current) return;
    redirected.current = true;
    void navigate({
      to: "/sign-in/$",
      params: { _splat: "" },
      search: { redirect: returnPath },
      replace: true,
    });
  }, [state.phase, navigate, returnPath]);

  if (state.phase === "disabled")
    return (
      <Gate
        title="Mijn account is niet beschikbaar."
        text="Aanmelden is op deze omgeving niet ingesteld. Je kan wel een aanvraag versturen; we nemen dan contact met je op."
      >
        <Link to="/" className="aw-btn aw-btn--primary">
          Naar de homepagina
        </Link>
      </Gate>
    );
  if (state.phase === "loading")
    return (
      <Gate
        busy
        title="Aanmelding controleren…"
        text="Even geduld, we controleren je aanmelding."
      />
    );
  if (state.phase === "signed-out")
    return (
      <Gate busy title="Aanmelden vereist." text="Je wordt doorgestuurd naar de aanmeldpagina…">
        <Link
          to="/sign-in/$"
          params={{ _splat: "" }}
          search={{ redirect: returnPath }}
          className="aw-btn aw-btn--primary"
        >
          Naar aanmelden
        </Link>
      </Gate>
    );
  if (state.access.status === "unauthenticated")
    return (
      <Gate
        title="Meld je opnieuw aan."
        text="Je sessie is verlopen of kon niet bevestigd worden. Meld je af en opnieuw aan om verder te gaan."
      >
        <AccountSignOutButton
          className="aw-btn aw-btn--primary"
          redirectUrl={`/sign-in?redirect=${encodeURIComponent(returnPath)}`}
        >
          Opnieuw aanmelden
        </AccountSignOutButton>
      </Gate>
    );
  // Signed in (customer, owner or staff): the portal shows only the signed-in person's own data.
  return <>{children}</>;
}

// ---- Portal ------------------------------------------------------------------------------------------

export function Account() {
  return (
    <AccountGuard>
      <Portal />
    </AccountGuard>
  );
}

function Portal() {
  const search = route.useSearch();
  const tab: Tab = tabs.some(([id]) => id === search.tab) ? (search.tab as Tab) : "dashboard";
  const ref = search.ref;
  // GET /me first: it creates or links the customer record (verified e-mail only) before the
  // request list is read.
  const profile = useAccountData<OwnProfile>(["me"], (api) => api.get<OwnProfile>(""));
  const bookings = useAccountData<OwnBooking[]>(
    ["bookings"],
    (api) => api.get<OwnBooking[]>("/booking-requests"),
    { enabled: profile.isSuccess },
  );

  return (
    <div className="customer-portal account-portal">
      <div className="container">
        <header className="portal-intro account-intro">
          <span className="eyebrow">MIJN AUTOWASCENTER</span>
          <h1>Mijn account</h1>
          <p>
            {profile.data
              ? `Welkom${profile.data.firstName ? `, ${profile.data.firstName}` : ""}. Hier volg je je aanvragen en afspraken voor exclusieve detailing.`
              : "Hier volg je je aanvragen en afspraken voor exclusieve detailing."}
          </p>
          <AccountSignOutButton className="button light small account-signout">
            <LogOut size={15} aria-hidden="true" /> Afmelden
          </AccountSignOutButton>
        </header>
        <nav className="customer-tabs" aria-label="Mijn account">
          {tabs.map(([id, label]) => (
            <Link
              key={id}
              to="/account"
              search={{ tab: id }}
              className={tab === id ? "active" : ""}
              aria-current={tab === id ? "page" : undefined}
            >
              {label}
            </Link>
          ))}
        </nav>
        {profile.isPending ? (
          <Loading label="Je account laden…" />
        ) : profile.isError ? (
          <AccountError error={profile.error} onRetry={() => void profile.refetch()} />
        ) : tab === "profiel" ? (
          <ProfileForm profile={profile.data} />
        ) : tab === "afspraken" && ref ? (
          <BookingDetail reference={ref} />
        ) : (
          <BookingsState query={bookings}>
            {(rows) =>
              tab === "afspraken" ? (
                <BookingList rows={rows} status={search.status} />
              ) : (
                <Dashboard rows={rows} />
              )
            }
          </BookingsState>
        )}
      </div>
    </div>
  );
}

function AccountError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error instanceof AdminApiError && error.code === "EMAIL_NOT_VERIFIED")
    return (
      <div className="adm-state adm-state--error" role="alert" data-testid="account-error">
        <div>
          <strong>Bevestig eerst je e-mailadres.</strong>
          <p>
            Je account wordt pas gekoppeld aan je aanvragen nadat je e-mailadres bevestigd is.
            Bevestig het via de link in je mailbox en meld je opnieuw aan.
          </p>
        </div>
      </div>
    );
  return (
    <div data-testid="account-error">
      <ErrorState error={error} onRetry={onRetry} />
    </div>
  );
}

function BookingsState({
  query,
  children,
}: {
  query: UseQueryResult<OwnBooking[], AdminApiError>;
  children: (rows: OwnBooking[]) => ReactNode;
}) {
  if (query.isPending) return <Loading label="Je aanvragen laden…" />;
  if (query.isError)
    return <AccountError error={query.error} onRetry={() => void query.refetch()} />;
  return <>{children(query.data)}</>;
}

function NewRequestLink({ className = "button" }: { className?: string }) {
  return (
    <Link to="/exclusieve-detailing" hash="boeken" className={className}>
      Nieuwe aanvraag <ArrowUpRight size={16} aria-hidden="true" />
    </Link>
  );
}

function Dashboard({ rows }: { rows: OwnBooking[] }) {
  const summary = ownSummary(rows);
  const latest = rows[0];
  const next = rows
    .filter(
      (r) =>
        r.status === "confirmed" &&
        r.scheduledStartAt &&
        new Date(r.scheduledStartAt) >= new Date(),
    )
    .sort((a, b) => (a.scheduledStartAt ?? "").localeCompare(b.scheduledStartAt ?? ""))[0];
  return (
    <>
      <div className="account-stats" data-testid="account-stats">
        <Link to="/account" search={{ tab: "afspraken" }} className="account-stat">
          <ClipboardList size={22} aria-hidden="true" />
          <strong data-testid="stat-total">{summary.total}</strong>
          <span>Aanvragen in totaal</span>
        </Link>
        <Link to="/account" search={{ tab: "afspraken", status: "open" }} className="account-stat">
          <CalendarDays size={22} aria-hidden="true" />
          <strong data-testid="stat-open">{summary.open}</strong>
          <span>Open aanvragen</span>
        </Link>
        <Link
          to="/account"
          search={{ tab: "afspraken", status: "confirmed" }}
          className="account-stat"
        >
          <CalendarCheck size={22} aria-hidden="true" />
          <strong data-testid="stat-confirmed">{summary.confirmed}</strong>
          <span>Bevestigde afspraken</span>
        </Link>
      </div>
      <div className="customer-dashboard">
        <div className="portal-panel">
          <CalendarCheck size={27} aria-hidden="true" />
          <span className="eyebrow">EERSTVOLGENDE BEVESTIGDE AFSPRAAK</span>
          {next ? (
            <>
              <h2>{definitiveSlot(next)}</h2>
              <p>
                {next.services?.join(" + ")} · {next.vehicleCategoryName} ·{" "}
                {locationLabel[next.location]}
              </p>
              <Link
                to="/account"
                search={{ tab: "afspraken", ref: next.reference }}
                className="button light"
              >
                Afspraak bekijken <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
            </>
          ) : (
            <>
              <h2>Nog geen bevestigde afspraak.</h2>
              <p>
                Een aanvraag is nog geen afspraak. Zodra we een definitief tijdstip met je
                afspreken, verschijnt het hier.
              </p>
            </>
          )}
        </div>
        <div className="portal-panel">
          <ClipboardList size={27} aria-hidden="true" />
          <span className="eyebrow">LAATSTE AANVRAAG</span>
          {latest ? (
            <>
              <h2>{latest.reference}</h2>
              <p>
                <OwnStatusBadge status={latest.status} /> · ingediend op{" "}
                {formatCreated(latest.createdAt)}
              </p>
              <Link
                to="/account"
                search={{ tab: "afspraken", ref: latest.reference }}
                className="button light"
              >
                Aanvraag bekijken <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
            </>
          ) : (
            <>
              <h2>Nog geen aanvragen.</h2>
              <p>Vraag exclusieve detailing aan in het Detailcenter of bij jou op locatie.</p>
              <NewRequestLink />
            </>
          )}
        </div>
      </div>
      {rows.length > 0 && (
        <>
          <div className="portal-section-heading">
            <h2>Recente aanvragen</h2>
            <Link to="/account" search={{ tab: "afspraken" }} className="text-link">
              Alle aanvragen <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          </div>
          <BookingCards rows={rows.slice(0, 3)} />
        </>
      )}
    </>
  );
}

const filters: [string, string][] = [
  ["", "Alle"],
  ...ownStatuses.map((s): [string, string] => [s, ownStatusLabel[s]]),
];

function BookingList({ rows, status }: { rows: OwnBooking[]; status: string | undefined }) {
  const active = status === "open" || ownStatuses.includes(status as OwnStatus) ? status! : "";
  const shown = rows.filter((r) =>
    active === "" ? true : active === "open" ? customerCanCancel(r.status) : r.status === active,
  );
  return (
    <>
      <div className="portal-section-heading account-list-head">
        <h2>Mijn afspraken</h2>
        <NewRequestLink className="button small" />
      </div>
      <nav className="account-filters" aria-label="Filter op status">
        {filters.map(([id, label]) => (
          <Link
            key={id || "all"}
            to="/account"
            search={{ tab: "afspraken", ...(id ? { status: id } : {}) }}
            className={active === id ? "active" : ""}
            aria-current={active === id ? "true" : undefined}
          >
            {label}
            <small>{id ? rows.filter((r) => r.status === id).length : rows.length}</small>
          </Link>
        ))}
      </nav>
      {active === "open" && (
        <p className="account-filter-note">
          Open aanvragen: ontvangen, in behandeling of aanvaard.
        </p>
      )}
      {rows.length === 0 ? (
        <Empty>
          Je hebt nog geen aanvragen. <NewRequestLink className="text-link" />
        </Empty>
      ) : shown.length === 0 ? (
        <Empty>Geen aanvragen met deze status.</Empty>
      ) : (
        <BookingCards rows={shown} />
      )}
    </>
  );
}

function BookingCards({ rows }: { rows: OwnBooking[] }) {
  return (
    <div className="customer-appointments" data-testid="account-bookings">
      {rows.map((b) => {
        const slot = definitiveSlot(b);
        return (
          <Link
            key={b.reference}
            to="/account"
            search={{ tab: "afspraken", ref: b.reference }}
            className="customer-appointment"
            data-testid="account-booking"
          >
            <div>
              <small>
                {b.reference} · ingediend op {formatCreated(b.createdAt)}
              </small>
              <strong>
                {slot
                  ? `Afspraak: ${slot}`
                  : `Voorkeur: ${formatPreferredDate(b.preferredDate)} · ${periodLabel[b.preferredPeriod] ?? b.preferredPeriod}`}
              </strong>
              <span>
                {[...(b.services ?? []), ...(b.extras ?? []).map((e) => `+ ${e}`)].join(" ")}
              </span>
              <small>
                {b.vehicleCategoryName}
                {b.vehicleMakeModel ? ` · ${b.vehicleMakeModel}` : ""} · {locationLabel[b.location]}
              </small>
            </div>
            <div>
              <OwnStatusBadge status={b.status} />
              <strong>
                <PriceText booking={b} />
              </strong>
              <small>Details bekijken →</small>
            </div>
          </Link>
        );
      })}
    </div>
  );
}

// ---- Detail and cancellation -------------------------------------------------------------------------

const actorLabel: Record<string, string> = {
  customer: "door jou",
  staff: "door Autowascenter",
  system: "automatisch",
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="account-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function BookingDetail({ reference }: { reference: string }) {
  const api = useAccountClient();
  const detail = useAccountData<OwnBookingDetail>(["booking", reference], (client) =>
    client.get<OwnBookingDetail>(`/booking-requests/${encodeURIComponent(reference)}`),
  );
  const action = useAccountAction();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");

  const back = (
    <Link to="/account" search={{ tab: "afspraken" }} className="text-link account-back">
      <ArrowLeft size={15} aria-hidden="true" /> Terug naar mijn afspraken
    </Link>
  );
  if (detail.isPending)
    return (
      <>
        {back}
        <Loading label="Aanvraag laden…" />
      </>
    );
  if (detail.isError) {
    if (isNotFound(detail.error))
      return (
        <>
          {back}
          <div className="adm-state adm-state--empty" role="alert" data-testid="account-not-found">
            <div>
              <strong>Deze aanvraag werd niet gevonden.</strong>
              <p>Controleer de referentie. Je ziet hier alleen je eigen aanvragen.</p>
            </div>
          </div>
        </>
      );
    return (
      <>
        {back}
        <AccountError error={detail.error} onRetry={() => void detail.refetch()} />
      </>
    );
  }
  const b = detail.data;
  const price = ownPrice(b);
  const slot = definitiveSlot(b);
  const main = b.items.filter((i) => i.role === "main");
  const extras = b.items.filter((i) => i.role === "extra");
  const address = [b.street, [b.postcode, b.city].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");

  return (
    <>
      {back}
      <FlashMessage flash={action.flash} />
      <article className="portal-panel account-detail" data-testid="account-detail">
        <header className="account-detail__head">
          <div>
            <small>Aanvraag</small>
            <h2>{b.reference}</h2>
            <p>Ingediend op {formatCreated(b.createdAt)}</p>
          </div>
          <OwnStatusBadge status={b.status} />
        </header>
        <p className="account-status-text">{ownStatusText[b.status]}</p>

        <section className={`account-slot${slot ? " account-slot--confirmed" : ""}`}>
          <h3>{slot ? "Definitieve afspraak" : "Je voorkeur (nog geen afspraak)"}</h3>
          {slot ? (
            <p data-testid="account-slot">{slot}</p>
          ) : (
            <p>
              Je voorkeursdatum is geen gereserveerd tijdstip. We bevestigen een definitief tijdstip
              pas nadat we je aanvraag bekeken hebben.
            </p>
          )}
          <dl>
            <Row label="Voorkeursdatum">{formatPreferredDate(b.preferredDate)}</Row>
            <Row label="Alternatieve datum">{formatPreferredDate(b.alternativeDate)}</Row>
            <Row label="Voorkeursperiode">
              {periodLabel[b.preferredPeriod] ?? b.preferredPeriod}
            </Row>
          </dl>
        </section>

        <div className="account-detail__grid">
          <section>
            <h3>Wagen en locatie</h3>
            <dl>
              <Row label="Voertuig">{b.vehicleCategoryName}</Row>
              <Row label="Merk en model">{b.vehicleMakeModel || "—"}</Row>
              <Row label="Locatie">{locationLabel[b.location]}</Row>
              {b.location === "on_site" && (
                <>
                  <Row label="Adres">{address || "—"}</Row>
                  {b.travelZoneName && <Row label="Zone">{b.travelZoneName}</Row>}
                </>
              )}
            </dl>
          </section>
          <section>
            <h3>Behandelingen</h3>
            <ul className="account-items">
              {main.map((i) => (
                <li key={i.service}>
                  <span>{i.name}</span>
                  <span>
                    {i.amountCents === null
                      ? "Op aanvraag"
                      : `${i.priceKind === "from" ? "vanaf " : ""}${formatCents(i.amountCents)}`}
                  </span>
                </li>
              ))}
            </ul>
            {extras.length > 0 && (
              <>
                <h4>Extra's</h4>
                <ul className="account-items">
                  {extras.map((i) => (
                    <li key={i.service}>
                      <span>{i.name}</span>
                      <span>
                        {i.amountCents === null
                          ? "Op aanvraag"
                          : `${i.priceKind === "from" ? "vanaf " : ""}${formatCents(i.amountCents)}`}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
          <section>
            <h3>Prijs</h3>
            <dl>
              {b.travelFeeCents > 0 && (
                <Row label="Verplaatsingskost">{formatCents(b.travelFeeCents)}</Row>
              )}
              <Row label={price.label}>
                <strong>
                  <PriceText booking={b} />
                </strong>
              </Row>
              {b.customerAgreedPriceCents !== null && b.customerAgreedAt && (
                <Row label="Door jou akkoord bevonden">
                  {formatCents(b.customerAgreedPriceCents)} op {formatCreated(b.customerAgreedAt)}
                </Row>
              )}
            </dl>
            <small className="account-note">
              Prijzen inclusief btw. Een prijsindicatie is geen definitieve prijs.
            </small>
          </section>
        </div>

        {b.history.length > 0 && (
          <section className="account-history">
            <h3>Verloop</h3>
            <ol>
              {b.history.map((h, i) => (
                <li key={i}>
                  <span>{formatMoment(h.createdAt)}</span>
                  <span>
                    {ownStatusLabel[h.toStatus] ?? h.toStatus} {actorLabel[h.actor] ?? ""}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        )}

        <footer className="account-detail__actions">
          {customerCanCancel(b.status) ? (
            <button
              type="button"
              className="button light"
              onClick={() => (action.setFlash(null), setConfirming(true))}
            >
              Aanvraag annuleren
            </button>
          ) : b.status === "confirmed" ? (
            <p className="adm-warning" role="note" data-testid="account-confirmed-note">
              {confirmedCancelMessage}
            </p>
          ) : null}
          <Link to="/contact" className="text-link">
            Vraag of wijziging? Neem contact op <ArrowUpRight size={15} aria-hidden="true" />
          </Link>
        </footer>
      </article>

      {confirming && (
        <ActionDialog
          title="Aanvraag annuleren?"
          description={`Wil je aanvraag ${b.reference} annuleren? De aanvraag blijft zichtbaar in je overzicht met de status Geannuleerd. Dit kan je niet ongedaan maken.`}
          confirmLabel="Ja, annuleer mijn aanvraag"
          danger
          pending={action.pending}
          flash={action.flash}
          onClose={() => setConfirming(false)}
          onSubmit={async () => {
            const trimmed = reason.trim();
            const result = await action.run(
              () =>
                api.post<OwnBookingDetail>(
                  `/booking-requests/${encodeURIComponent(b.reference)}/cancel`,
                  {
                    expectedVersion: b.version,
                    ...(trimmed ? { reason: trimmed } : {}),
                  },
                ),
              (updated) => `Je aanvraag ${updated.reference} is geannuleerd.`,
            );
            if (result.ok) setReason("");
            return result.ok;
          }}
        >
          <Field label="Reden (optioneel)" hint="Maximaal 500 tekens.">
            <textarea
              value={reason}
              maxLength={500}
              rows={3}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
        </ActionDialog>
      )}
    </>
  );
}

// ---- Profile -----------------------------------------------------------------------------------------

function ProfileForm({ profile }: { profile: OwnProfile }) {
  const api = useAccountClient();
  const action = useAccountAction();
  const [form, setForm] = useState({
    firstName: profile.firstName ?? "",
    lastName: profile.lastName ?? "",
    phone: profile.phone ?? "",
  });
  const [fields, setFields] = useState<Record<string, string>>({});
  // Take over the server's values after a refetch (e.g. after saving or a conflict).
  useEffect(() => {
    setForm({
      firstName: profile.firstName ?? "",
      lastName: profile.lastName ?? "",
      phone: profile.phone ?? "",
    });
  }, [profile.version, profile.firstName, profile.lastName, profile.phone]);

  return (
    <form
      className="portal-panel profile-form account-profile"
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        setFields({});
        const result = await action.run(
          () =>
            api.patch<OwnProfile>("", {
              firstName: form.firstName,
              lastName: form.lastName,
              phone: form.phone.trim() === "" ? null : form.phone,
              expectedVersion: profile.version,
            }),
          "Je gegevens zijn opgeslagen.",
        );
        if (!result.ok) setFields(result.error.fields);
      }}
    >
      <UserRound size={28} aria-hidden="true" />
      <h2>Jouw gegevens</h2>
      <p>Deze gegevens gebruiken we om je aanvragen op te volgen.</p>
      <FlashMessage flash={action.flash} />
      <div className="form-row">
        <Field label="Voornaam" error={fields["firstName"]}>
          <input
            autoComplete="given-name"
            maxLength={100}
            value={form.firstName}
            onChange={(e) => setForm({ ...form, firstName: e.target.value })}
          />
        </Field>
        <Field label="Achternaam" error={fields["lastName"]}>
          <input
            autoComplete="family-name"
            maxLength={100}
            value={form.lastName}
            onChange={(e) => setForm({ ...form, lastName: e.target.value })}
          />
        </Field>
      </div>
      <div className="form-row">
        <Field
          label="E-mailadres"
          hint={
            profile.emailVerified
              ? "Bevestigd. Je e-mailadres wijzig je via je aanmeldaccount."
              : "Nog niet bevestigd. Je e-mailadres wijzig je via je aanmeldaccount."
          }
        >
          <input type="email" value={profile.email} readOnly aria-readonly="true" />
        </Field>
        <Field label="Telefoonnummer" error={fields["phone"]}>
          <input
            type="tel"
            autoComplete="tel"
            maxLength={30}
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
          />
        </Field>
      </div>
      <button className="button" disabled={action.pending} aria-busy={action.pending}>
        {action.pending ? "Bezig met opslaan…" : "Gegevens opslaan"}
      </button>
    </form>
  );
}
