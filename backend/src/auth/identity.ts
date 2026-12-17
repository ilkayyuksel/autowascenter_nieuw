/**
 * Server-side lookup of a Clerk user through the Backend API (needs `CLERK_SECRET_KEY`). Used only
 * when a customer record is linked or created and for the owner bootstrap; never per request. The
 * session token has no e-mail address, and nothing the browser sends is trusted for identity.
 */
import { createClerkClient } from "@clerk/backend";

export interface IdentityUser {
  clerkUserId: string;
  firstName: string | null;
  lastName: string | null;
  /** The primary e-mail address, lower-cased and trimmed; null when there is none. */
  primaryEmail: string | null;
  /** True only when Clerk reports the primary address as verified. */
  primaryEmailVerified: boolean;
  /** Banned or locked in Clerk: no customer link, no owner bootstrap. */
  disabled: boolean;
}

export interface IdentityProvider {
  /** The user, or null when Clerk does not know the id. Throws when Clerk is unreachable. */
  getUser(clerkUserId: string): Promise<IdentityUser | null>;
}

export class IdentityUnavailableError extends Error {
  constructor(reason: string) {
    super(`Identity provider unavailable: ${reason}`);
    this.name = "IdentityUnavailableError";
  }
}

export const normalizeEmail = (value: string) => value.trim().toLowerCase();

interface ClerkEmailAddress {
  id: string;
  emailAddress: string;
  verification: { status: string } | null;
}

interface ClerkUserLike {
  id: string;
  firstName: string | null;
  lastName: string | null;
  primaryEmailAddressId: string | null;
  emailAddresses: ClerkEmailAddress[];
  banned?: boolean;
  locked?: boolean;
}

/** Maps a Backend API user; exported for tests with the SDK's own shape. */
export function toIdentityUser(user: ClerkUserLike): IdentityUser {
  const primary = user.emailAddresses.find((email) => email.id === user.primaryEmailAddressId);
  const trimmed = (value: string | null) => (value && value.trim() ? value.trim() : null);
  return {
    clerkUserId: user.id,
    firstName: trimmed(user.firstName),
    lastName: trimmed(user.lastName),
    primaryEmail: primary ? normalizeEmail(primary.emailAddress) : null,
    primaryEmailVerified: primary?.verification?.status === "verified",
    disabled: user.banned === true || user.locked === true,
  };
}

export function createClerkIdentityProvider(secretKey: string): IdentityProvider {
  const clerk = createClerkClient({ secretKey });
  return {
    async getUser(clerkUserId) {
      try {
        return toIdentityUser((await clerk.users.getUser(clerkUserId)) as ClerkUserLike);
      } catch (error) {
        const status = (error as { status?: unknown }).status;
        if (status === 404) return null;
        // Never log or rethrow the SDK error as-is: it may echo request details.
        throw new IdentityUnavailableError(
          typeof status === "number" ? `http-${status}` : "network",
        );
      }
    },
  };
}
