import { useState, type ComponentType } from "react";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useUser } from "@clerk/tanstack-react-start";
import {
  CalendarDays,
  ClipboardList,
  Clock,
  Euro,
  History,
  Images,
  Inbox,
  LayoutDashboard,
  LockKeyhole,
  MapPinned,
  Menu,
  Settings,
  Sparkles,
  Tag,
  Timer,
  UserCog,
  Users,
  X,
} from "lucide-react";
import { canOpenTab, roleLabel, type AdminTab } from "@/lib/admin-access";
import { AdminSignOutButton, useAdminSession } from "./admin-access";
import { Brand } from "./layout";
import { Dashboard } from "./admin/dashboard";
import { Bookings } from "./admin/bookings";
import { Agenda, BlockedPeriods } from "./admin/agenda";
import { Services } from "./admin/services";
import { Prices } from "./admin/prices";
import { Durations } from "./admin/durations";
import { Hours } from "./admin/hours";
import { Zones } from "./admin/zones";
import { BusinessSettingsPanel } from "./admin/settings";
import { Customers } from "./admin/customers";
import { Enquiries } from "./admin/enquiries";
import { Staff } from "./admin/staff";
import { Promotions } from "./admin/promotions";
import { Gallery } from "./admin/gallery";
import { AuditLog } from "./admin/audit";

/**
 * The admin panel (F4.8): one layout, one section per `?tab=`. Every section reads and writes
 * PostgreSQL through the admin API only. Which sections show follows the role the API confirmed
 * (`adminTabPermissions`); the API checks the permission again on every request.
 */

const routeApi = getRouteApi("/admin");

export type AdminSearch = ReturnType<typeof routeApi.useSearch>;

/** The current search params and a setter that merges a patch (undefined/"" removes a key). */
export function useAdminSearch() {
  const search = routeApi.useSearch();
  const navigate = useNavigate();
  const set = (patch: Partial<AdminSearch>, replace = true) =>
    void navigate({
      to: "/admin",
      search: (previous: AdminSearch) => {
        const next: Record<string, unknown> = { ...previous, ...patch };
        for (const key of Object.keys(next))
          if (next[key] === undefined || next[key] === "") delete next[key];
        return next as AdminSearch;
      },
      replace,
    });
  return [search, set] as const;
}

type Section = {
  id: AdminTab;
  label: string;
  group: string;
  icon: ComponentType<{ size?: number; "aria-hidden"?: boolean }>;
  title: string;
  intro: string;
  component: ComponentType;
};

const daily = "Dagelijks werk";
const catalogue = "Catalogus en planning";
const management = "Beheer";

const sections: Section[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    group: daily,
    icon: LayoutDashboard,
    title: "Vandaag in één oogopslag.",
    intro: "Open aanvragen, de afspraken van vandaag en wat nog aandacht vraagt.",
    component: Dashboard,
  },
  {
    id: "reservaties",
    label: "Boekingen",
    group: daily,
    icon: ClipboardList,
    title: "Boekingsaanvragen",
    intro: "Zoeken, filteren en elke aanvraag door de levenscyclus begeleiden.",
    component: Bookings,
  },
  {
    id: "agenda",
    label: "Agenda",
    group: daily,
    icon: CalendarDays,
    title: "Agenda",
    intro:
      "Bevestigde afspraken, open voorkeuren en blokkades. Eén team voor detailcenter en locatie.",
    component: Agenda,
  },
  {
    id: "blokkades",
    label: "Blokkades",
    group: daily,
    icon: LockKeyhole,
    title: "Geblokkeerde periodes",
    intro: "Verlof, onderhoud of andere momenten waarop niet gepland kan worden.",
    component: BlockedPeriods,
  },
  {
    id: "aanvragen",
    label: "Inbox",
    group: daily,
    icon: Inbox,
    title: "Inbox",
    intro: "Contact-, bedrijfsofferte- en cadeaubonaanvragen.",
    component: Enquiries,
  },
  {
    id: "klanten",
    label: "Klanten",
    group: daily,
    icon: Users,
    title: "Klanten",
    intro: "Contactgegevens en boekingshistoriek.",
    component: Customers,
  },
  {
    id: "diensten",
    label: "Diensten",
    group: catalogue,
    icon: Sparkles,
    title: "Diensten en categorieën",
    intro: "Wat er op de website en in de aanvraagwizard verschijnt.",
    component: Services,
  },
  {
    id: "prijzen",
    label: "Prijzen",
    group: catalogue,
    icon: Euro,
    title: "Prijzen",
    intro: "Per dienst, voertuigcategorie en locatie. Alle bedragen inclusief btw.",
    component: Prices,
  },
  {
    id: "duur",
    label: "Behandelingsduur",
    group: catalogue,
    icon: Timer,
    title: "Behandelingsduur",
    intro: "De duur die de planning gebruikt. Niet ingesteld = geen bevestiging mogelijk.",
    component: Durations,
  },
  {
    id: "uren",
    label: "Openings- en werkuren",
    group: catalogue,
    icon: Clock,
    title: "Openings- en werkuren",
    intro: "Publieke carwash-openingsuren en de werkuren voor detailing, afzonderlijk.",
    component: Hours,
  },
  {
    id: "zones",
    label: "Zones en postcodes",
    group: catalogue,
    icon: MapPinned,
    title: "Verplaatsingszones en postcodes",
    intro: "Toeslag per zone en de postcoderegels die de zone bepalen.",
    component: Zones,
  },
  {
    id: "promoties",
    label: "Promoties",
    group: catalogue,
    icon: Tag,
    title: "Promoties",
    intro: "Promoties worden nog niet automatisch in prijzen verrekend.",
    component: Promotions,
  },
  {
    id: "galerij",
    label: "Galerij",
    group: catalogue,
    icon: Images,
    title: "Galerij",
    intro: "Foto's uploaden, ordenen en publiceren voor de galerij op de website.",
    component: Gallery,
  },
  {
    id: "instellingen",
    label: "Bedrijfsgegevens",
    group: management,
    icon: Settings,
    title: "Bedrijfsgegevens en instellingen",
    intro: "Publieke contactgegevens, adres en het minimum op locatie.",
    component: BusinessSettingsPanel,
  },
  {
    id: "medewerkers",
    label: "Medewerkers",
    group: management,
    icon: UserCog,
    title: "Medewerkers",
    intro: "Wie toegang heeft tot dit beheer, en met welke rol.",
    component: Staff,
  },
  {
    id: "audit",
    label: "Auditlog",
    group: management,
    icon: History,
    title: "Auditlog",
    intro: "Alle wijzigingen, alleen-lezen.",
    component: AuditLog,
  },
];

export function Admin() {
  const session = useAdminSession();
  const { user } = useUser();
  const [search, setSearch] = useAdminSearch();
  const [menu, setMenu] = useState(false);
  const role = roleLabel(session.role);
  const displayName =
    user?.fullName ||
    session.displayName ||
    user?.primaryEmailAddress?.emailAddress ||
    "Medewerker";
  const initials = displayName
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  const visible = sections.filter((s) => canOpenTab(session, s.id));
  const requested = search.tab ?? "dashboard";
  const section = sections.find((s) => s.id === requested);
  const allowed = section ? canOpenTab(session, section.id) : false;
  const groups = [...new Set(visible.map((s) => s.group))];
  const Content = section?.component;

  return (
    <div className="admin-app">
      <aside className={`admin-sidebar ${menu ? "open" : ""}`}>
        <Link to="/admin" search={{ tab: "dashboard" }} onClick={() => setMenu(false)}>
          <Brand tone="light" />
        </Link>
        <span className="admin-workspace-label">Beheer · {role}</span>
        <nav aria-label="Beheernavigatie">
          {groups.map((group) => (
            <div key={group} className="adm-nav-group">
              <span className="adm-nav-group__label">{group}</span>
              {visible
                .filter((s) => s.group === group)
                .map((s) => {
                  const Icon = s.icon;
                  return (
                    <Link
                      key={s.id}
                      to="/admin"
                      search={{ tab: s.id }}
                      className={s.id === requested ? "active" : undefined}
                      aria-current={s.id === requested ? "page" : undefined}
                      onClick={() => setMenu(false)}
                    >
                      <Icon size={17} aria-hidden={true} /> {s.label}
                    </Link>
                  );
                })}
            </div>
          ))}
        </nav>
        <div className="admin-sidebar-bottom" data-testid="admin-identity">
          <span className="avatar" aria-hidden="true">
            {initials}
          </span>
          <div>
            <strong>{displayName}</strong>
            <small>Admin · {role}</small>
          </div>
        </div>
        <AdminSignOutButton className="admin-back admin-signout">Afmelden</AdminSignOutButton>
        <Link to="/" className="admin-back">
          ← Terug naar de website
        </Link>
      </aside>
      <div className="admin-body">
        <header className="admin-header">
          <div className="adm-header-start">
            <button
              type="button"
              className="admin-menu"
              aria-label={menu ? "Beheermenu sluiten" : "Beheermenu openen"}
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              {menu ? <X size={20} /> : <Menu size={20} />}
            </button>
            <nav aria-label="Kruimelpad" className="adm-crumbs">
              <Link to="/admin" search={{ tab: "dashboard" }}>
                Beheer
              </Link>
              {section && section.id !== "dashboard" && (
                <>
                  <span aria-hidden="true">/</span>
                  <span>{section.label}</span>
                </>
              )}
            </nav>
          </div>
          <div className="admin-header-actions">
            <span className="status-badge adm-role">{role}</span>
          </div>
        </header>
        <main className="admin-content">
          {!section || !allowed ? (
            <div className="portal-panel" data-testid="admin-tab-denied">
              <h2>Geen toegang tot deze sectie</h2>
              <p>
                Je rol ({role}) heeft geen rechten voor dit onderdeel. Ook de server weigert deze
                acties.
              </p>
              <Link to="/admin" search={{ tab: "dashboard" }} onClick={() => setSearch({})}>
                Naar het dashboard
              </Link>
            </div>
          ) : (
            <>
              <div className="admin-page-heading">
                <div>
                  <span className="eyebrow">AUTOWASCENTER · BEHEER</span>
                  <h1>{section.title}</h1>
                  <p>{section.intro}</p>
                </div>
              </div>
              {Content && <Content key={section.id} />}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
