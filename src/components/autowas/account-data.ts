/**
 * Data access of the customer portal (F4.9/F4.10): the one API client (prefix /api/v1/me, fresh
 * Clerk token, one retry on 401), queries kept only in react-query's memory, and changes that
 * report success only after the API answered.
 */
import { useMemo, useState } from "react";
import {
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";

import {
  AdminApiError,
  adminErrorMessage,
  createAdminClient,
  type AdminClient,
} from "@/lib/admin-api";
import { ACCOUNT_API_PREFIX, confirmedCancelMessage, type OwnProfile } from "@/lib/account-api";
import { clearAdminAccess, useSiteAuth } from "./admin-access";
import { AVAILABILITY_DATA } from "./slot-picker";
import type { Flash } from "./admin/ui";

export const ACCOUNT_DATA = "account-data";

export function useAccountClient(): AdminClient {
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

export function useAccountData<T>(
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

/**
 * F4.12: the signed-in visitor's own profile for the booking wizard (GET /api/v1/me), keyed per
 * Clerk user so that another account never sees it. Loaded once per user; a later change made in
 * the portal (which invalidates every account query) arrives as new data without overwriting the
 * wizard: the customer chooses whether to take it over.
 */
export function useBookingProfile(
  userId: string | null,
): UseQueryResult<OwnProfile, AdminApiError> {
  const api = useAccountClient();
  return useQuery<OwnProfile, AdminApiError>({
    queryKey: [ACCOUNT_DATA, "me", "booking", userId],
    queryFn: () => api.get<OwnProfile>(""),
    enabled: userId !== null,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

/** One change against the API: success only after the API answered, then a refetch. */
export function useAccountAction() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [flash, setFlash] = useState<Flash>(null);
  // A cancellation releases a reserved start time: the booking wizard asks for free times again.
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: [ACCOUNT_DATA] }),
      queryClient.invalidateQueries({ queryKey: [AVAILABILITY_DATA] }),
    ]);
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

export function accountErrorMessage(error: unknown) {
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

export const isNotFound = (error: unknown) =>
  error instanceof AdminApiError && (error.status === 404 || error.code === "VALIDATION_ERROR");
