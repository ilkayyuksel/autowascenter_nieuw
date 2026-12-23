import { ACCESS_PATH } from "@/lib/admin-access";

/**
 * F4.14 test helper: the website asks GET /api/v1/me/access before the admin session. Tests that
 * mock the admin session answer the probe from that same answer: a 200 session with a role gives
 * that role, a 403 gives `staffRole: null` (200, as the API does for a customer), every other
 * answer (401, 5xx, malformed) is passed on unchanged.
 */
export const isAccessProbe = (input: RequestInfo | URL) =>
  new URL(String(input)).pathname === ACCESS_PATH;

export async function asAccessProbe(session: Response): Promise<Response> {
  const json = (data: unknown) =>
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  if (session.status === 403) return json({ staffRole: null });
  if (session.status !== 200) return session;
  const body = (await session
    .clone()
    .json()
    .catch(() => null)) as { data?: { role?: unknown } } | null;
  const role = body?.data?.role;
  return typeof role === "string" ? json({ staffRole: role }) : session;
}
