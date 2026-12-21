import { useState } from "react";
import { Plus } from "lucide-react";
import { formatDateTime, type StaffRow } from "@/lib/admin-api";
import { roleLabel } from "@/lib/admin-access";
import { useAdminSession } from "../admin-access";
import {
  ActionDialog,
  Badge,
  Empty,
  Field,
  FlashMessage,
  Loaded,
  Panel,
  fieldError,
  useAdminAction,
  useAdminClient,
  useAdminData,
} from "./ui";

type Change = {
  row: StaffRow;
  patch: { role?: "owner" | "staff"; active?: boolean };
  label: string;
  warning: string;
};

/**
 * Who may open this panel. Access is granted only here (owner), by Clerk user ID; the server keeps
 * at least one active owner and refuses changes to one's own role or access.
 */
export function Staff() {
  const session = useAdminSession();
  const api = useAdminClient();
  const action = useAdminAction();
  const staff = useAdminData(["staff"], (c) => c.get<StaffRow[]>("/staff"));
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({
    clerkUserId: "",
    displayName: "",
    role: "staff" as "owner" | "staff",
  });
  const [change, setChange] = useState<Change | null>(null);

  return (
    <Panel
      title="Medewerkers"
      description="Rollen komen alleen uit deze lijst, nooit uit het Clerk-account zelf. Een gedeactiveerde medewerker verliest meteen de toegang."
      actions={
        <button
          type="button"
          className="button small"
          onClick={() => {
            action.clear();
            setForm({ clerkUserId: "", displayName: "", role: "staff" });
            setAdding(true);
          }}
        >
          <Plus size={15} aria-hidden="true" /> Medewerker toevoegen
        </button>
      }
    >
      <FlashMessage flash={adding || change ? null : action.flash} />
      <Loaded query={staff}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>Nog geen medewerkers.</Empty>
          ) : (
            <div className="portal-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Naam</th>
                    <th scope="col">Rol</th>
                    <th scope="col">Status</th>
                    <th scope="col">Clerk-user-ID</th>
                    <th scope="col">Toegevoegd</th>
                    <th scope="col">Acties</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const self = row.id === session.staffMemberId;
                    return (
                      <tr key={row.id}>
                        <td>
                          {row.displayName}
                          {self && <small>Jij</small>}
                        </td>
                        <td>{roleLabel(row.role)}</td>
                        <td>
                          <Badge tone={row.active ? "confirmed" : "cancelled"}>
                            {row.active ? "Actief" : "Gedeactiveerd"}
                          </Badge>
                        </td>
                        <td>
                          <code>{row.clerkUserId}</code>
                        </td>
                        <td>{formatDateTime(row.createdAt)}</td>
                        <td className="adm-row-actions">
                          {self ? (
                            <span className="adm-muted">
                              Je eigen rol en toegang wijzig je niet zelf.
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="button small light"
                                onClick={() => {
                                  action.clear();
                                  const role = row.role === "owner" ? "staff" : "owner";
                                  setChange({
                                    row,
                                    patch: { role },
                                    label: role === "owner" ? "Eigenaar maken" : "Medewerker maken",
                                    warning:
                                      role === "owner"
                                        ? "Een eigenaar beheert ook prijzen, uren, medewerkers en ziet het auditlog."
                                        : "De rechten worden meteen beperkt tot boekingen, agenda, inbox en klanten.",
                                  });
                                }}
                              >
                                {row.role === "owner" ? "Medewerker maken" : "Eigenaar maken"}
                              </button>
                              <button
                                type="button"
                                className="button small light adm-danger-text"
                                onClick={() => {
                                  action.clear();
                                  setChange({
                                    row,
                                    patch: { active: !row.active },
                                    label: row.active ? "Deactiveren" : "Opnieuw activeren",
                                    warning: row.active
                                      ? "De toegang tot het beheer stopt meteen; het Clerk-account zelf blijft bestaan."
                                      : "Deze persoon krijgt opnieuw toegang met de getoonde rol.",
                                  });
                                }}
                              >
                                {row.active ? "Deactiveren" : "Activeren"}
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
      {adding && (
        <ActionDialog
          title="Medewerker toevoegen"
          description="De persoon moet al een account hebben in Clerk. Kopieer de user-ID (begint met user_) uit het Clerk-dashboard."
          confirmLabel="Toevoegen"
          pending={action.pending}
          flash={action.flash}
          onClose={() => setAdding(false)}
          onSubmit={async () =>
            (
              await action.run(
                () =>
                  api.post("/staff", {
                    clerkUserId: form.clerkUserId.trim(),
                    displayName: form.displayName.trim(),
                    role: form.role,
                  }),
                "De medewerker is toegevoegd.",
              )
            ).ok
          }
        >
          <Field label="Clerk-user-ID" error={fieldError(action.error, "clerkUserId")}>
            <input
              required
              pattern="user_[A-Za-z0-9]{10,64}"
              value={form.clerkUserId}
              onChange={(e) => setForm((f) => ({ ...f, clerkUserId: e.target.value }))}
            />
          </Field>
          <Field label="Weergavenaam" error={fieldError(action.error, "displayName")}>
            <input
              required
              maxLength={80}
              value={form.displayName}
              onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))}
            />
          </Field>
          <Field label="Rol">
            <select
              value={form.role}
              onChange={(e) =>
                setForm((f) => ({ ...f, role: e.target.value as "owner" | "staff" }))
              }
            >
              <option value="staff">Medewerker</option>
              <option value="owner">Eigenaar</option>
            </select>
          </Field>
        </ActionDialog>
      )}
      {change && (
        <ActionDialog
          title={`${change.label}: ${change.row.displayName}`}
          description="De server bewaakt dat er altijd minstens één actieve eigenaar blijft."
          warning={change.warning}
          confirmLabel={change.label}
          danger={change.patch.active === false}
          pending={action.pending}
          flash={action.flash}
          onClose={() => setChange(null)}
          onSubmit={async () =>
            (
              await action.run(
                () =>
                  api.patch(`/staff/${change.row.id}`, {
                    ...change.patch,
                    expectedVersion: change.row.version,
                  }),
                "De medewerker is bijgewerkt.",
              )
            ).ok
          }
        />
      )}
    </Panel>
  );
}
