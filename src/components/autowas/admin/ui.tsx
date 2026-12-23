import { useMemo, useState, type ReactNode } from "react";
import {
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import { AlertTriangle, Check, Loader2, RotateCcw } from "lucide-react";
import {
  AdminApiError,
  adminErrorMessage,
  createAdminClient,
  type AdminClient,
  type PageInfo,
} from "@/lib/admin-api";
import { clearAdminAccess, useSiteAuth } from "../admin-access";
import * as Dialog from "@radix-ui/react-dialog";

/**
 * Shared building blocks of the admin panel (F4.8). Data comes only from the admin API: a query
 * per screen, refetched after every confirmed change. Nothing is stored in the browser.
 */

export const ADMIN_DATA = "admin-data";

/** The admin client for the signed-in staff member (fresh Clerk token on every request). */
export function useAdminClient(): AdminClient {
  const { apiOrigin, sessionToken } = useSiteAuth();
  const queryClient = useQueryClient();
  return useMemo(
    () =>
      createAdminClient({
        apiOrigin,
        getToken: sessionToken ?? (async () => null),
        // A session the API no longer accepts: forget the admin state, the guard asks to sign in.
        onUnauthenticated: () => clearAdminAccess(queryClient),
      }),
    [apiOrigin, sessionToken, queryClient],
  );
}

export function useAdminData<T>(
  key: QueryKey,
  load: (api: AdminClient) => Promise<T>,
  options: { enabled?: boolean } = {},
): UseQueryResult<T, AdminApiError> {
  const api = useAdminClient();
  return useQuery<T, AdminApiError>({
    queryKey: [ADMIN_DATA, ...key],
    queryFn: () => load(api),
    enabled: options.enabled ?? true,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** Refetch every admin screen's data (after a change, or a version conflict). */
export function useRefreshAdmin() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: [ADMIN_DATA] });
}

export type Flash = { kind: "ok" | "error"; text: string } | null;

/**
 * Runs one change against the API. Success is shown only after the API answered; then the data
 * is fetched again. A 409 VERSION_CONFLICT also refetches, so the next try uses the current
 * version. Form fields stay as they are on any error.
 */
export function useAdminAction() {
  const refresh = useRefreshAdmin();
  const [pending, setPending] = useState(false);
  const [flash, setFlash] = useState<Flash>(null);
  const [error, setError] = useState<AdminApiError | null>(null);
  async function run<T>(
    action: () => Promise<T>,
    success: string,
  ): Promise<{ ok: true; value: T } | { ok: false; error: AdminApiError }> {
    if (pending) return { ok: false, error: new AdminApiError(0, "BUSY", "Even geduld…") };
    setPending(true);
    setFlash(null);
    setError(null);
    try {
      const value = await action();
      setFlash({ kind: "ok", text: success });
      await refresh();
      return { ok: true, value };
    } catch (caught) {
      const failure =
        caught instanceof AdminApiError ? caught : new AdminApiError(0, "UNKNOWN", "");
      setError(failure);
      setFlash({ kind: "error", text: adminErrorMessage(failure) });
      if (failure.code === "VERSION_CONFLICT") await refresh();
      return { ok: false, error: failure };
    } finally {
      setPending(false);
    }
  }
  return { run, pending, flash, error, clear: () => (setFlash(null), setError(null)) };
}

export function FlashMessage({ flash }: { flash: Flash }) {
  if (!flash) return null;
  return (
    <p
      className={`adm-flash adm-flash--${flash.kind}`}
      role={flash.kind === "error" ? "alert" : "status"}
    >
      {flash.kind === "ok" ? <Check size={15} aria-hidden="true" /> : null}
      {flash.text}
    </p>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const forbidden = error instanceof AdminApiError && error.kind === "forbidden";
  return (
    <div className="adm-state adm-state--error" role="alert" data-testid="admin-error">
      <AlertTriangle size={20} aria-hidden="true" />
      <div>
        <strong>{forbidden ? "Geen toestemming." : "Gegevens konden niet geladen worden."}</strong>
        <p>{adminErrorMessage(error)}</p>
        {onRetry && !forbidden && (
          <button type="button" className="button small light" onClick={onRetry}>
            <RotateCcw size={14} aria-hidden="true" /> Opnieuw proberen
          </button>
        )}
      </div>
    </div>
  );
}

export function Loading({ label = "Gegevens laden…" }: { label?: string }) {
  return (
    <p className="adm-state" role="status">
      <Loader2 size={16} className="adm-spin" aria-hidden="true" /> {label}
    </p>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="adm-state adm-state--empty">{children}</p>;
}

/** Loading → error with retry → content. */
export function Loaded<T>({
  query,
  children,
}: {
  query: UseQueryResult<T, AdminApiError>;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return <>{children(query.data)}</>;
}

export function Panel({
  title,
  description,
  actions,
  children,
}: {
  title?: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="portal-panel adm-panel">
      {(title || actions) && (
        <header className="adm-panel__head">
          <div>
            {title && <h2>{title}</h2>}
            {description && <p>{description}</p>}
          </div>
          {actions && <div className="adm-panel__actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | undefined;
  children: ReactNode;
}) {
  return (
    <label className="booking-field adm-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
      {error && <small className="adm-field__error">{error}</small>}
    </label>
  );
}

export function Toggle({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="booking-checkbox adm-toggle">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: string | undefined;
  children: ReactNode;
}) {
  return <span className={`status-badge adm-badge adm-badge--${tone}`}>{children}</span>;
}

export function Pager({ page, onPage }: { page: PageInfo; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(page.total / page.pageSize));
  return (
    <nav className="adm-pager" aria-label="Paginering">
      <button
        type="button"
        className="button small light"
        disabled={page.page <= 1}
        onClick={() => onPage(page.page - 1)}
      >
        Vorige
      </button>
      <span>
        Pagina {page.page} van {pages} · {page.total} resultaten
      </span>
      <button
        type="button"
        className="button small light"
        disabled={page.page >= pages}
        onClick={() => onPage(page.page + 1)}
      >
        Volgende
      </button>
    </nav>
  );
}

/** A modal for small actions; `onSubmit` returns true to close after the API confirmed. */
export function ActionDialog({
  title,
  description,
  warning,
  confirmLabel,
  danger,
  pending,
  flash,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  description: string;
  warning?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  pending: boolean;
  flash?: Flash;
  onSubmit: () => Promise<boolean> | boolean;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="booking-dialog-overlay" />
        <Dialog.Content className="portal-modal adm-modal">
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description>{description}</Dialog.Description>
          <form
            className="adm-dialog"
            onSubmit={async (event) => {
              event.preventDefault();
              // React bubbles submit through the portal; never submit a surrounding form.
              event.stopPropagation();
              if (await onSubmit()) onClose();
            }}
          >
            {warning && (
              <p className="adm-warning" role="note">
                <AlertTriangle size={16} aria-hidden="true" /> {warning}
              </p>
            )}
            {children}
            {flash?.kind === "error" && <FlashMessage flash={flash} />}
            <div className="adm-dialog__actions">
              <button type="button" className="button light" onClick={onClose}>
                Annuleren
              </button>
              <button
                type="submit"
                className={`button${danger ? " adm-danger" : ""}`}
                disabled={pending}
                aria-busy={pending}
              >
                {pending ? "Bezig…" : confirmLabel}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Field error from a 400 VALIDATION_ERROR, by field name. */
export const fieldError = (error: AdminApiError | null, field: string) =>
  error?.fields[field] ?? error?.fields[`changes.0.${field}`];
