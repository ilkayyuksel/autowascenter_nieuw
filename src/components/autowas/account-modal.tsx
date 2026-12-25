import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Link, useRouterState } from "@tanstack/react-router";
import { useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarCheck,
  CalendarClock,
  ChevronRight,
  History,
  LayoutDashboard,
  LogOut,
  UserRound,
  X,
} from "lucide-react";

import { AdminApiError, locationLabel, periodLabel, type PageInfo } from "@/lib/admin-api";
import {
  accountTypeLabel,
  customerCanCancel,
  formatAddress,
  formatVat,
  missingLabel,
  ownStatusLabel,
  type OwnBooking,
  type OwnProfile,
  type OwnStatus,
} from "@/lib/account-api";
import { addressCountries } from "@/lib/demo-validation";
import { useAdminAccess } from "./admin-access";
import { AuthModalButton } from "./auth-modal";
import {
  AccountError,
  AccountSignOutButton,
  BookingDetail,
  definitiveSlot,
  formatDuration,
  formatPreferredDate,
  PriceText,
  reservedSlot,
} from "./account";
import { OnboardingForm, ProfileEditor } from "./account-profile";
import { ACCOUNT_DATA, useAccountClient, useAccountData } from "./account-data";
import { Badge, Empty, Loading } from "./admin/ui";

/**
 * Account popup: the signed-in customer's own account over the current page (no navigation to
 * /account, which stays as a technical fallback). Overview, the full appointment history in pages
 * and the profile, all from /api/v1/me; the server decides which customer that is and what is
 * theirs. Radix Dialog handles focus (trapped inside, back to the account button on close),
 * Escape, the backdrop and makes the page behind it inert. Nothing is stored in the browser.
 */

export type AccountSection = "overzicht" | "afspraken" | "gegevens";

interface AccountModalApi {
  open: (section?: AccountSection, reference?: string) => void;
}

const AccountModalContext = createContext<AccountModalApi | null>(null);

/** null outside the provider (no Clerk configured): callers then render nothing. */
export const useAccountModal = () => useContext(AccountModalContext);

export function AccountModalProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{
    open: boolean;
    section: AccountSection;
    reference: string | null;
  }>({ open: false, section: "overzicht", reference: null });
  // The element that opened the popup gets the focus back on close (Radix does this only for its
  // own trigger); when it is gone (the closed mobile menu), the header's account button.
  const opener = useRef<HTMLElement | null>(null);
  const open = useCallback((section: AccountSection = "overzicht", reference?: string) => {
    const active = typeof document === "undefined" ? null : document.activeElement;
    // Safari does not focus a clicked button: then the body is active, and the header button counts.
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setState({ open: true, section, reference: reference ?? null });
  }, []);
  const restoreFocus = useCallback(() => {
    const target = opener.current;
    opener.current = null;
    const visible = target?.isConnected && !target.closest("[hidden]") ? target : null;
    (visible ?? document.querySelector<HTMLElement>("[data-testid='account-button']"))?.focus();
  }, []);
  const api = useMemo(() => ({ open }), [open]);
  // Following a link inside the popup (new request, contact) closes it: the page changed.
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const shownOn = useRef(pathname);
  useEffect(() => {
    if (pathname !== shownOn.current) {
      shownOn.current = pathname;
      setState((s) => (s.open ? { ...s, open: false } : s));
    }
  }, [pathname]);

  return (
    <AccountModalContext.Provider value={api}>
      {children}
      <Dialog.Root
        open={state.open}
        onOpenChange={(next) => !next && setState((s) => ({ ...s, open: false }))}
      >
        {state.open && (
          <AccountDialog
            section={state.section}
            reference={state.reference}
            onClosed={restoreFocus}
            onNavigate={(section, reference = null) =>
              setState((s) => ({ ...s, section, reference }))
            }
          />
        )}
      </Dialog.Root>
    </AccountModalContext.Provider>
  );
}

/**
 * "Mijn account" inside another flow (the booking wizard): opens the popup over it, so nothing the
 * visitor chose is lost. Without the popup (no Clerk) the /account fallback page.
 */
export function AccountLink({
  section = "gegevens",
  className = "aw-link-button",
  fallback,
  testId,
  children,
}: {
  section?: AccountSection;
  className?: string;
  fallback: { tab?: string; terug?: "boeken" };
  testId?: string;
  children: ReactNode;
}) {
  const modal = useAccountModal();
  if (!modal)
    return (
      <Link to="/account" search={fallback} className={className} data-testid={testId}>
        {children}
      </Link>
    );
  return (
    <button
      type="button"
      className={className}
      aria-haspopup="dialog"
      data-testid={testId}
      onClick={() => modal.open(section)}
    >
      {children}
    </button>
  );
}

/** The header button: icon (and "Account" on wide screens), opens the popup. */
export function AccountButton({ className = "" }: { className?: string }) {
  const modal = useAccountModal();
  if (!modal) return null;
  return (
    <button
      type="button"
      className={`aw-account-btn ${className}`.trim()}
      aria-haspopup="dialog"
      aria-label="Mijn account openen"
      data-testid="account-button"
      onClick={() => modal.open("overzicht")}
    >
      <UserRound size={18} strokeWidth={2} aria-hidden="true" />
      <span className="aw-account-btn__label" aria-hidden="true">
        Account
      </span>
    </button>
  );
}

const sections: [AccountSection, string, typeof LayoutDashboard][] = [
  ["overzicht", "Overzicht", LayoutDashboard],
  ["afspraken", "Mijn afspraken", CalendarCheck],
  ["gegevens", "Mijn gegevens", UserRound],
];

function AccountDialog({
  section,
  reference,
  onNavigate,
  onClosed,
}: {
  section: AccountSection;
  reference: string | null;
  onNavigate: (section: AccountSection, reference?: string | null) => void;
  onClosed: () => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  // A new section starts at the top, also on a small screen.
  useEffect(() => {
    body.current?.scrollTo?.({ top: 0 });
  }, [section, reference]);
  return (
    <Dialog.Portal>
      <Dialog.Overlay className="aw-acc-overlay" />
      <Dialog.Content
        className="aw-acc"
        data-testid="account-modal"
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          // Focus the heading, not the first button: screen readers start at the title.
          event.preventDefault();
          document.getElementById("aw-acc-title")?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <header className="aw-acc__head">
          <div>
            <span className="aw-acc__eyebrow">Autowascenter</span>
            <Dialog.Title id="aw-acc-title" tabIndex={-1}>
              Mijn account
            </Dialog.Title>
          </div>
          <Dialog.Close className="aw-acc__close" aria-label="Sluiten" data-testid="account-close">
            <X size={20} aria-hidden="true" />
          </Dialog.Close>
        </header>
        <AccountGate>
          {(profile) => (
            <div
              className={`aw-acc__layout${profile.onboardingCompleted ? "" : " aw-acc__layout--single"}`}
              data-testid="account-layout"
            >
              {profile.onboardingCompleted && (
                <nav className="aw-acc__nav" aria-label="Onderdelen van mijn account">
                  {sections.map(([id, label, Icon]) => (
                    <button
                      key={id}
                      type="button"
                      className={section === id ? "is-active" : ""}
                      aria-current={section === id ? "page" : undefined}
                      data-testid={`account-nav-${id}`}
                      onClick={() => onNavigate(id)}
                    >
                      <Icon size={17} aria-hidden="true" /> <span>{label}</span>
                    </button>
                  ))}
                  <AccountSignOutButton className="aw-acc__signout">
                    <LogOut size={16} aria-hidden="true" /> <span>Afmelden</span>
                  </AccountSignOutButton>
                </nav>
              )}
              <div className="aw-acc__body" ref={body}>
                {!profile.onboardingCompleted ? (
                  <OnboardingForm profile={profile} />
                ) : section === "afspraken" && reference ? (
                  <BookingDetail
                    reference={reference}
                    back={
                      <button
                        type="button"
                        className="text-link account-back"
                        data-testid="account-detail-back"
                        onClick={() => onNavigate("afspraken")}
                      >
                        <ArrowLeft size={15} aria-hidden="true" /> Terug naar mijn afspraken
                      </button>
                    }
                  />
                ) : section === "afspraken" ? (
                  <Appointments onOpen={(ref) => onNavigate("afspraken", ref)} />
                ) : section === "gegevens" ? (
                  <MyDetails profile={profile} />
                ) : (
                  <Overview profile={profile} onNavigate={onNavigate} />
                )}
              </div>
            </div>
          )}
        </AccountGate>
      </Dialog.Content>
    </Dialog.Portal>
  );
}

/** The session state inside the popup; the profile (GET /me) is loaded once and shared. */
function AccountGate({ children }: { children: (profile: OwnProfile) => ReactNode }) {
  const state = useAdminAccess();
  const signedIn = state.phase === "checked" && state.access.status !== "unauthenticated";
  const profile = useAccountData<OwnProfile>(["me"], (api) => api.get<OwnProfile>(""), {
    enabled: signedIn,
  });
  if (state.phase === "loading" || state.phase === "disabled")
    return <Loading label="Aanmelding controleren…" />;
  if (state.phase === "signed-out")
    return (
      <div className="aw-acc__state" role="status">
        <p>Meld je aan om je account te bekijken.</p>
        <AuthModalButton className="aw-btn aw-btn--primary">Inloggen</AuthModalButton>
      </div>
    );
  if (state.access.status === "unauthenticated")
    return (
      <div className="aw-acc__state" role="alert">
        <p>Je sessie is verlopen of kon niet bevestigd worden. Meld je opnieuw aan.</p>
        <AccountSignOutButton className="aw-btn aw-btn--primary">
          Opnieuw aanmelden
        </AccountSignOutButton>
      </div>
    );
  if (profile.isPending) return <Loading label="Je account laden…" />;
  if (profile.isError)
    return <AccountError error={profile.error} onRetry={() => void profile.refetch()} />;
  return <>{children(profile.data)}</>;
}

// ---- Appointments ---------------------------------------------------------------------------------

type Group = "upcoming" | "past";
type AppointmentPage = { data: OwnBooking[]; page: PageInfo };
const PAGE_SIZE = 10;

/**
 * One group of the history, page by page from GET /me/appointments (sorted and filtered by the
 * server). Kept fresh for 30 seconds so switching sections does not ask again; every change made
 * in the popup invalidates it (useAccountAction).
 */
function useAppointments(group: Group, enabled = true) {
  const api = useAccountClient();
  return useInfiniteQuery<
    AppointmentPage,
    AdminApiError,
    InfiniteData<AppointmentPage, number>,
    readonly unknown[],
    number
  >({
    queryKey: [ACCOUNT_DATA, "appointments", group],
    queryFn: ({ pageParam }) =>
      api.get<AppointmentPage>("/appointments", { group, page: pageParam, pageSize: PAGE_SIZE }),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page.page * last.page.pageSize < last.page.total ? last.page.page + 1 : undefined,
    enabled,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

/**
 * What the customer sees as the state: the lifecycle's own status, plus whether an open request
 * holds a chosen start time (reserved, not confirmed). No other status is invented.
 */
const statusTone: Record<OwnStatus, string> = {
  requested: "request",
  under_review: "progress",
  accepted: "progress",
  confirmed: "confirmed",
  completed: "done",
  cancelled: "cancelled",
};

export function AppointmentStatus({ booking }: { booking: OwnBooking }) {
  return (
    <span className="aw-acc__status" data-testid="appointment-status">
      <Badge tone={statusTone[booking.status]}>
        {ownStatusLabel[booking.status] ?? booking.status}
      </Badge>
      {reservedSlot(booking) && (
        <Badge tone="reserved">Tijdstip gereserveerd, nog niet bevestigd</Badge>
      )}
    </span>
  );
}

/** Date and times: the definitive or reserved slot, else the preference — never a made-up time. */
function When({ booking }: { booking: OwnBooking }) {
  const slot = definitiveSlot(booking) ?? reservedSlot(booking);
  if (slot) return <>{slot}</>;
  return (
    <>
      Voorkeur: {formatPreferredDate(booking.preferredDate)} ·{" "}
      {periodLabel[booking.preferredPeriod] ?? booking.preferredPeriod}
      {customerCanCancel(booking.status) && (
        <span className="aw-acc__muted"> (nog geen tijdstip)</span>
      )}
    </>
  );
}

function AppointmentRow({ booking, onOpen }: { booking: OwnBooking; onOpen: () => void }) {
  const duration = formatDuration(booking.totalDurationMinutes);
  const treatments = [...(booking.services ?? []), ...(booking.extras ?? []).map((e) => `+ ${e}`)];
  return (
    <li>
      <button
        type="button"
        className="aw-acc__row"
        data-testid="account-appointment"
        data-reference={booking.reference}
        onClick={onOpen}
      >
        <span className="aw-acc__row-main">
          <span className="aw-acc__row-ref">{booking.reference}</span>
          <strong>
            <When booking={booking} />
          </strong>
          <span>{treatments.join(" ")}</span>
          <span className="aw-acc__muted">
            {booking.vehicleCategoryName} · {locationLabel[booking.location]}
            {duration ? ` · ${duration}` : ""}
          </span>
        </span>
        <span className="aw-acc__row-side">
          <AppointmentStatus booking={booking} />
          <strong>
            <PriceText booking={booking} />
          </strong>
          <ChevronRight size={18} aria-hidden="true" className="aw-acc__chevron" />
        </span>
      </button>
    </li>
  );
}

function AppointmentGroup({
  group,
  title,
  empty,
  onOpen,
}: {
  group: Group;
  title: string;
  empty: string;
  onOpen: (reference: string) => void;
}) {
  const query = useAppointments(group);
  const rows = query.data?.pages.flatMap((p) => p.data) ?? [];
  const total = query.data?.pages[0]?.page.total ?? 0;
  return (
    <section
      className="aw-acc__group"
      aria-labelledby={`aw-acc-${group}`}
      data-testid={`appointments-${group}`}
    >
      <h3 id={`aw-acc-${group}`}>
        {title}
        {query.isSuccess && <span className="aw-acc__count">{total}</span>}
      </h3>
      {query.isPending ? (
        <Loading label="Afspraken laden…" />
      ) : query.isError && rows.length === 0 ? (
        <AccountError error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        <>
          <ul className="aw-acc__list">
            {rows.map((b) => (
              <AppointmentRow key={b.reference} booking={b} onOpen={() => onOpen(b.reference)} />
            ))}
          </ul>
          {query.isError && (
            <p className="adm-flash adm-flash--error" role="alert">
              Meer afspraken laden lukte niet. Wat je al zag, blijft staan; probeer opnieuw.
            </p>
          )}
          {query.hasNextPage && (
            <button
              type="button"
              className="button light small aw-acc__more"
              data-testid={`appointments-${group}-more`}
              disabled={query.isFetchingNextPage}
              aria-busy={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {query.isFetchingNextPage
                ? "Laden…"
                : `${group === "past" ? "Oudere" : "Meer"} afspraken laden (${rows.length} van ${total})`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function NewRequestLink({ className = "aw-btn aw-btn--primary" }: { className?: string }) {
  return (
    <Link to="/exclusieve-detailing" hash="boeken" className={className}>
      Afspraak aanvragen <ArrowUpRight size={16} aria-hidden="true" />
    </Link>
  );
}

function Appointments({ onOpen }: { onOpen: (reference: string) => void }) {
  return (
    <div className="aw-acc__section" data-testid="account-appointments">
      <div className="aw-acc__section-head">
        <h2>Mijn afspraken</h2>
        <NewRequestLink className="button small" />
      </div>
      <AppointmentGroup
        group="upcoming"
        title="Komend en lopend"
        empty="Geen komende afspraken of lopende aanvragen."
        onOpen={onOpen}
      />
      <AppointmentGroup
        group="past"
        title="Verleden"
        empty="Nog geen afgeronde of geannuleerde afspraken."
        onOpen={onOpen}
      />
    </div>
  );
}

// ---- Overview -------------------------------------------------------------------------------------

function Overview({
  profile,
  onNavigate,
}: {
  profile: OwnProfile;
  onNavigate: (section: AccountSection, reference?: string | null) => void;
}) {
  const upcoming = useAppointments("upcoming");
  const past = useAppointments("past");
  const next = upcoming.data?.pages[0]?.data[0];
  const upcomingTotal = upcoming.data?.pages[0]?.page.total ?? 0;
  const pastTotal = past.data?.pages[0]?.page.total ?? 0;
  const name = [profile.firstName, profile.lastName].filter(Boolean).join(" ");
  return (
    <div className="aw-acc__section" data-testid="account-overview">
      <h2>Welkom{profile.firstName ? `, ${profile.firstName}` : ""}</h2>
      <dl className="aw-acc__facts">
        <div>
          <dt>Naam</dt>
          <dd>{name || "—"}</dd>
        </div>
        <div>
          <dt>E-mailadres</dt>
          <dd>{profile.email}</dd>
        </div>
        <div>
          <dt>Telefoon</dt>
          <dd>{profile.phone || "—"}</dd>
        </div>
        <div>
          <dt>Account</dt>
          <dd data-testid="account-type">
            {profile.accountType ? accountTypeLabel[profile.accountType] : "—"}
            {profile.companyActive && profile.company ? ` · ${profile.company.companyName}` : ""}
          </dd>
        </div>
      </dl>
      {profile.missing.length > 0 && (
        <p className="adm-warning" role="note" data-testid="account-missing">
          Nog aan te vullen: {profile.missing.map((m) => missingLabel[m] ?? m).join(", ")}.{" "}
          <button type="button" className="text-link" onClick={() => onNavigate("gegevens")}>
            Gegevens aanvullen
          </button>
        </p>
      )}

      <section className="aw-acc__next" aria-labelledby="aw-acc-next" data-testid="account-next">
        <span className="aw-acc__eyebrow" id="aw-acc-next">
          <CalendarClock size={15} aria-hidden="true" /> Eerstvolgende afspraak
        </span>
        {upcoming.isPending ? (
          <Loading label="Afspraken laden…" />
        ) : upcoming.isError ? (
          <AccountError error={upcoming.error} onRetry={() => void upcoming.refetch()} />
        ) : next ? (
          <>
            <strong className="aw-acc__next-when">
              <When booking={next} />
            </strong>
            <p>
              {next.reference} · {next.services?.join(" + ")} · {next.vehicleCategoryName} ·{" "}
              {locationLabel[next.location]}
            </p>
            <AppointmentStatus booking={next} />
            <button
              type="button"
              className="button light small"
              onClick={() => onNavigate("afspraken", next.reference)}
            >
              Details bekijken
            </button>
          </>
        ) : (
          <div data-testid="account-no-appointments">
            <p>
              {pastTotal > 0
                ? "Je hebt geen komende afspraken of lopende aanvragen."
                : "Je hebt nog geen afspraken."}
            </p>
            <NewRequestLink />
          </div>
        )}
      </section>

      <div className="aw-acc__actions">
        <button
          type="button"
          className="aw-btn aw-btn--primary"
          data-testid="account-all-appointments"
          onClick={() => onNavigate("afspraken")}
        >
          <History size={16} aria-hidden="true" /> Alle afspraken bekijken
          {upcoming.isSuccess && past.isSuccess ? ` (${upcomingTotal + pastTotal})` : ""}
        </button>
        <button
          type="button"
          className="aw-btn aw-btn--outline"
          onClick={() => onNavigate("gegevens")}
        >
          <UserRound size={16} aria-hidden="true" /> Mijn gegevens bekijken
        </button>
      </div>
    </div>
  );
}

// ---- My details -----------------------------------------------------------------------------------

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children || "—"}</dd>
    </div>
  );
}

/** The stored profile, only the fields of the account type; editing uses the portal's editor. */
function MyDetails({ profile }: { profile: OwnProfile }) {
  const [editing, setEditing] = useState(false);
  const business = profile.accountType === "business";
  return (
    <div className="aw-acc__section" data-testid="account-details">
      <div className="aw-acc__section-head">
        <h2>Mijn gegevens</h2>
        {!editing && (
          <button
            type="button"
            className="button small"
            data-testid="account-edit"
            onClick={() => setEditing(true)}
          >
            Gegevens aanpassen
          </button>
        )}
      </div>
      {editing ? (
        <>
          {/* The editor keeps its own success message across the refetch after saving. */}
          <ProfileEditor profile={profile} />
          <button
            type="button"
            className="text-link"
            data-testid="account-edit-done"
            onClick={() => setEditing(false)}
          >
            <ArrowLeft size={15} aria-hidden="true" /> Terug naar het overzicht van mijn gegevens
          </button>
        </>
      ) : (
        <>
          <dl className="aw-acc__facts" data-testid="account-facts">
            <Fact label="Accounttype">
              {profile.accountType ? accountTypeLabel[profile.accountType] : null}
            </Fact>
            <Fact label="Voornaam">{profile.firstName}</Fact>
            <Fact label={business ? "Achternaam contactpersoon" : "Achternaam"}>
              {profile.lastName}
            </Fact>
            <Fact label="E-mailadres">{profile.email}</Fact>
            <Fact label="Telefoonnummer">{profile.phone}</Fact>
            {business && (
              <>
                <Fact label="Bedrijfsnaam">{profile.company?.companyName}</Fact>
                <Fact label="Btw-nummer">{formatVat(profile.company?.vatNumber ?? null)}</Fact>
                <Fact label="Ondernemingsnummer">{profile.company?.enterpriseNumber}</Fact>
                <Fact label="Facturatie-e-mailadres">{profile.company?.billingEmail}</Fact>
              </>
            )}
            <Fact label="Facturatieadres">
              {formatAddress(profile.billingAddress, addressCountries)}
            </Fact>
            <Fact label="Standaard serviceadres">
              {formatAddress(profile.serviceAddress, addressCountries)}
            </Fact>
          </dl>
          <p className="aw-acc__muted aw-acc__note">
            Je e-mailadres is het adres waarmee je aanmeldt; je wijzigt het via je aanmeldgegevens.
            Wijzigingen in je profiel passen eerdere aanvragen niet aan.
          </p>
        </>
      )}
    </div>
  );
}
