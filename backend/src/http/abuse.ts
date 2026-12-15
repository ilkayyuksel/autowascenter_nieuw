/**
 * Abuse protection beyond the per-route rate limits (F2.4, docs/AUTHENTICATION_AND_SECURITY.md §5.2):
 * a pseudonymous client key for the daily limit of booking requests, and signed form start tokens
 * for the minimum fill time. Both use an HMAC with REQUEST_SIGNING_SECRET; the browser cannot forge
 * a start time, and the database never stores a client address.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";

export const formNames = ["booking-request", "contact", "business-quote", "gift-card"] as const;
export type FormName = (typeof formNames)[number];

const hmac = (secret: string, purpose: string, value: string) =>
  createHmac("sha256", secret).update(`${purpose}\n${value}`).digest("base64url");

/** Eight 16-bit groups of an IPv6 address, lower-case hex without leading zeros. */
function ipv6Groups(address: string): string[] {
  let rest = address.split("%")[0] ?? "";
  const embedded: string[] = [];
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(rest);
  if (v4?.[1]) {
    const [a = 0, b = 0, c = 0, d = 0] = v4[1].split(".").map(Number);
    embedded.push(((a << 8) | b).toString(16), ((c << 8) | d).toString(16));
    rest = rest.slice(0, -v4[1].length);
    if (rest.endsWith(":") && !rest.endsWith("::")) rest = rest.slice(0, -1);
  }
  const halves = rest.split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length > 1 ? 8 - head.length - tail.length - embedded.length : 0;
  return [...head, ...Array<string>(Math.max(0, fill)).fill("0"), ...tail, ...embedded].map((g) =>
    parseInt(g || "0", 16).toString(16),
  );
}

/**
 * The address a limit applies to. IPv4 (also IPv4-mapped IPv6) as is; IPv6 per /64, because one
 * connection usually owns a whole /64 and could otherwise rotate addresses to escape the limit.
 * Request headers never change this value: Fastify only honours X-Forwarded-For from TRUST_PROXY.
 */
export function clientAddressKey(ip: string): string {
  const address = ip.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (mapped?.[1]) return mapped[1];
  if (isIPv4(address)) return address;
  if (isIPv6(address)) return `${ipv6Groups(address).slice(0, 4).join(":")}::/64`;
  return address;
}

/** Pseudonymous key stored in request_quotas: an HMAC, never the address itself. */
export const clientSubject = (secret: string, ip: string) =>
  hmac(secret, "client", clientAddressKey(ip)).slice(0, 32);

export function issueFormToken(secret: string, form: FormName, now = new Date()) {
  const payload = `${form}.${now.getTime()}.${randomBytes(9).toString("base64url")}`;
  return `${Buffer.from(payload).toString("base64url")}.${hmac(secret, "form", payload)}`;
}

export type FormTiming =
  "ok" | "disabled" | "missing" | "invalid" | "wrong_form" | "expired" | "too_fast";

/**
 * Checks a start token: signed by this server, for this form, not older than `maxAgeSeconds`,
 * and at least `minFillSeconds` old. The token proves when the server handed out the form; a
 * client-side `startedAt` would be trivial to fake.
 */
export function checkFormToken(
  secret: string,
  token: unknown,
  form: FormName,
  options: { minFillSeconds: number; maxAgeSeconds: number; now?: Date },
): { result: FormTiming; elapsedSeconds: number | null } {
  if (options.minFillSeconds === 0) return { result: "disabled", elapsedSeconds: null };
  if (typeof token !== "string" || token === "") return { result: "missing", elapsedSeconds: null };
  const [encoded, signature, extra] = token.split(".");
  if (!encoded || !signature || extra !== undefined)
    return { result: "invalid", elapsedSeconds: null };
  const payload = Buffer.from(encoded, "base64url").toString("utf8");
  const expected = Buffer.from(hmac(secret, "form", payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given))
    return { result: "invalid", elapsedSeconds: null };
  const [tokenForm, issuedAt] = payload.split(".");
  if (tokenForm !== form) return { result: "wrong_form", elapsedSeconds: null };
  const elapsedMs = (options.now ?? new Date()).getTime() - Number(issuedAt);
  if (!Number.isFinite(elapsedMs) || elapsedMs < -5_000)
    return { result: "invalid", elapsedSeconds: null };
  const elapsedSeconds = Math.max(0, Math.round(elapsedMs / 100) / 10);
  if (elapsedMs > options.maxAgeSeconds * 1000) return { result: "expired", elapsedSeconds };
  if (elapsedMs < options.minFillSeconds * 1000) return { result: "too_fast", elapsedSeconds };
  return { result: "ok", elapsedSeconds };
}
