/**
 * Verification of Clerk session tokens (F3.1), networkless with the instance's PEM public key
 * (`CLERK_JWT_KEY`) through the official `verifyToken` of `@clerk/backend`.
 *
 * `verifyToken` checks the RS256 signature, `exp`, `nbf`, `iat` (with clock skew) and, when the
 * options are given, `iss`, `aud` and `azp`. It does NOT check `iss` without an issuer, and it
 * skips the audience check when the token has no `aud`. So this module always passes the issuer
 * and additionally requires: a session token (not a JWT template), an `azp` claim on the
 * allow-list (also checked by the SDK; kept as a second line), a matching `aud` whenever an
 * audience is configured, a session id and a Clerk user id. Any failure is a `TokenRejectedError` with a short reason for the log; the token itself
 * and the claims are never logged.
 */
import { createPublicKey } from "node:crypto";
import { verifyToken } from "@clerk/backend";

/** A verified Clerk session. Nothing else from the token is trusted (no roles, no metadata). */
export interface VerifiedSession {
  clerkUserId: string;
  sessionId: string;
}

export interface TokenVerifier {
  /** Resolves a verified session or throws `TokenRejectedError`. */
  verify(token: string): Promise<VerifiedSession>;
}

export class TokenRejectedError extends Error {
  /** Safe for logs: a Clerk reason code or a short local label. */
  readonly reason: string;

  constructor(reason: string) {
    super(`Token rejected: ${reason}`);
    this.name = "TokenRejectedError";
    this.reason = reason;
  }
}

export interface ClerkVerifierOptions {
  /** PEM public key ("API keys → Show JWT public key → PEM Public Key" in the Clerk Dashboard). */
  jwtKey: string;
  /** Frontend API URL of the instance, e.g. https://example.clerk.accounts.dev (exact `iss`). */
  issuer: string;
  /** Origins of the website allowed in `azp`, e.g. https://autowascenter.be. */
  authorizedParties: string[];
  /** Only when a JWT template sets `aud`; Clerk session tokens have none by default. */
  audience?: string[];
  clockSkewInMs?: number;
}

/** Header category of a Clerk session token (a JWT template token has another category). */
const SESSION_TOKEN_CATEGORY = "cl_B7d4PD111AAA";
const clerkUserId = /^user_[A-Za-z0-9]{10,64}$/;
const sessionId = /^sess_[A-Za-z0-9]{10,64}$/;
/** Well-formed compact JWS; anything else is rejected before the SDK sees it. */
const compactJws = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function isClerkUserId(value: string): boolean {
  return clerkUserId.test(value);
}

/** Throws (with a safe message) when the PEM is not a usable public key; run at start-up. */
export function assertPublicKey(pem: string): void {
  try {
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== "rsa") throw new Error("not an RSA key");
  } catch {
    throw new Error("Invalid environment: CLERK_JWT_KEY: is not a PEM RSA public key");
  }
}

function header(token: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString());
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function createClerkVerifier(options: ClerkVerifierOptions): TokenVerifier {
  assertPublicKey(options.jwtKey);
  if (options.authorizedParties.length === 0) {
    throw new Error("Invalid environment: CLERK_AUTHORIZED_PARTIES: at least one origin");
  }
  return {
    async verify(token) {
      if (token.length > 8192 || !compactJws.test(token)) {
        throw new TokenRejectedError("malformed");
      }
      // verifyToken also accepts JWT template tokens; the API only accepts session tokens.
      if (header(token)["cat"] !== SESSION_TOKEN_CATEGORY) {
        throw new TokenRejectedError("not-a-session-token");
      }
      // The exported verifyToken resolves the payload and throws a TokenVerificationError (with
      // `reason`) on failure; a `{ errors }` result is treated the same way, defensively.
      let payload: Record<string, unknown>;
      try {
        const result = (await verifyToken(token, {
          jwtKey: options.jwtKey,
          issuer: options.issuer,
          authorizedParties: options.authorizedParties,
          ...(options.audience?.length ? { audience: options.audience } : {}),
          clockSkewInMs: options.clockSkewInMs ?? 5_000,
        })) as unknown as Record<string, unknown>;
        if (Array.isArray(result["errors"])) throw (result["errors"] as unknown[])[0] ?? {};
        payload = (result["data"] as Record<string, unknown> | undefined) ?? result;
      } catch (error) {
        const reason = (error as { reason?: unknown } | null)?.reason;
        throw new TokenRejectedError(typeof reason === "string" ? reason : "verification-failed");
      }
      const { sub, sid, azp, aud } = payload;
      if (typeof azp !== "string" || !options.authorizedParties.includes(azp)) {
        throw new TokenRejectedError("azp-missing");
      }
      if (options.audience?.length) {
        const audiences = [aud]
          .flat()
          .filter((value): value is string => typeof value === "string");
        if (!audiences.some((value) => options.audience!.includes(value))) {
          throw new TokenRejectedError("aud-missing");
        }
      }
      if (typeof sub !== "string" || !clerkUserId.test(sub)) {
        throw new TokenRejectedError("sub-invalid");
      }
      if (typeof sid !== "string" || !sessionId.test(sid)) {
        throw new TokenRejectedError("sid-invalid");
      }
      return { clerkUserId: sub, sessionId: sid };
    },
  };
}

/** The token of an `Authorization: Bearer <token>` header; null when there is no header. */
export function bearerToken(header: string | string[] | undefined): string | null {
  if (header === undefined) return null;
  const value = Array.isArray(header) ? header.join(",") : header;
  const match = /^Bearer ([^\s,]+)$/.exec(value.trim());
  if (!match) throw new TokenRejectedError("authorization-header-malformed");
  return match[1]!;
}
