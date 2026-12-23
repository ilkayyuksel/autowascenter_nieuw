/**
 * Customer identity (F3.1): GET/PATCH /api/v1/me and the customer's own booking requests.
 *
 * Linking rules (docs/AUTHENTICATION_AND_SECURITY.md §11):
 * 1. A customer record with this Clerk user id → that record.
 * 2. Otherwise the server asks Clerk (secret key, Backend API) for the user's primary e-mail
 *    address; only a verified address counts. Nothing from the browser is used.
 * 3. Unlinked customer records with exactly that normalised address: one → linked; none → new
 *    record; several → new record, nothing linked automatically (staff resolve).
 * 4. Guest booking requests with the address move to the customer, except in the ambiguous case.
 * 5. Never by name or phone.
 */
import { bookingCustomerSchema } from "../../../src/lib/demo-validation.ts";
import type { IdentityProvider } from "../auth/identity.ts";
import { IdentityUnavailableError, normalizeEmail } from "../auth/identity.ts";
import type { Database } from "../db/client.ts";
import type { Principal } from "../plugins/request-context.ts";
import { DomainError } from "../repositories/errors.ts";
import { cancelBookingRequest } from "./booking-lifecycle.service.ts";
import {
  findCustomerByClerkUserId,
  findCustomerById,
  getCustomerBookingRequest,
  linkOrCreateCustomer,
  listCustomerBookingRequests,
  updateCustomerProfile,
  type Customer,
  type LinkResult,
} from "../repositories/customers.ts";

const emailShape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clerkUserIdOf(principal: Principal): string {
  switch (principal.kind) {
    case "guest":
      throw new DomainError("UNAUTHENTICATED", "Sign in first");
    case "staff":
      if (!principal.clerkUserId) throw new DomainError("UNAUTHENTICATED", "Sign in first");
      return principal.clerkUserId;
    default:
      return principal.clerkUserId;
  }
}

/**
 * The customer record of the signed-in user, linked or created on first use. Only a verified
 * Clerk session reaches this function (plugins/auth.ts); it never takes an id from the request.
 */
export async function resolveCustomerAccount(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
  options: { requestId?: string; now?: Date } = {},
): Promise<LinkResult> {
  if (principal.kind === "customer") {
    const customer = await findCustomerById(db, principal.customerId);
    if (customer && customer.clerkUserId === principal.clerkUserId) {
      return { customer, outcome: "existing", claimedRequests: 0 };
    }
  }
  const clerkUserId = clerkUserIdOf(principal);
  const existing = await findCustomerByClerkUserId(db, clerkUserId);
  if (existing) return { customer: existing, outcome: "existing", claimedRequests: 0 };

  if (!identity) throw new DomainError("IDENTITY_UNAVAILABLE", "CLERK_SECRET_KEY is not set");
  let user;
  try {
    user = await identity.getUser(clerkUserId);
  } catch (error) {
    if (error instanceof IdentityUnavailableError) {
      throw new DomainError("IDENTITY_UNAVAILABLE", error.message);
    }
    throw error;
  }
  // A valid token for a user Clerk no longer knows (deleted meanwhile): not signed in.
  if (!user || user.clerkUserId !== clerkUserId) {
    throw new DomainError("UNAUTHENTICATED", "Unknown Clerk user");
  }
  if (user.disabled) throw new DomainError("ACCOUNT_DISABLED", "Clerk account banned or locked");
  if (!user.primaryEmail || !user.primaryEmailVerified) {
    throw new DomainError("EMAIL_NOT_VERIFIED", "Primary e-mail address is not verified");
  }
  const email = normalizeEmail(user.primaryEmail);
  if (email.length < 3 || email.length > 254 || !emailShape.test(email)) {
    throw new DomainError("EMAIL_NOT_VERIFIED", "Primary e-mail address is not usable");
  }
  return linkOrCreateCustomer(db, {
    clerkUserId,
    email,
    firstName: user.firstName,
    lastName: user.lastName,
    ...(options.requestId ? { requestId: options.requestId } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
}

/** What GET /me returns: no internal ids, no Clerk ids, no audit data. */
export function publicProfile(customer: Customer, staffRole: "owner" | "staff" | null) {
  return {
    firstName: customer.firstName,
    lastName: customer.lastName,
    email: customer.email,
    emailVerified: customer.emailVerifiedAt !== null,
    phone: customer.phone,
    version: customer.version,
    createdAt: customer.createdAt.toISOString(),
    staffRole,
  };
}

export interface ProfileChanges {
  firstName?: string;
  lastName?: string;
  phone?: string | null;
}

/** Content rules for the editable fields: the website's own schema (src/lib/demo-validation.ts). */
const editableFields = bookingCustomerSchema.pick({ firstName: true, lastName: true, phone: true });

export async function updateOwnProfile(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
  input: ProfileChanges & { expectedVersion: number; requestId?: string },
): Promise<Customer> {
  const changes: ProfileChanges = {};
  const toCheck: Record<string, string> = {};
  for (const key of ["firstName", "lastName", "phone"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (value === null) {
      if (key !== "phone")
        throw new DomainError("PROFILE_INVALID", "Required", [
          { path: [key], message: "Vul dit veld in." },
        ]);
      changes.phone = null;
    } else {
      toCheck[key] = value;
    }
  }
  const parsed = editableFields.partial().strict().safeParse(toCheck);
  if (!parsed.success)
    throw new DomainError("PROFILE_INVALID", "Invalid profile", parsed.error.issues);
  Object.assign(changes, parsed.data);
  if (Object.keys(changes).length === 0) {
    throw new DomainError("PROFILE_INVALID", "Nothing to change", [
      { path: ["firstName"], message: "Geef minstens één veld om te wijzigen." },
    ]);
  }
  const { customer } = await resolveCustomerAccount(db, identity, principal, {
    ...(input.requestId ? { requestId: input.requestId } : {}),
  });
  return updateCustomerProfile(db, {
    customerId: customer.id,
    expectedVersion: input.expectedVersion,
    changes,
    ...(input.requestId ? { requestId: input.requestId } : {}),
  });
}

export async function listOwnBookingRequests(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
) {
  const { customer } = await resolveCustomerAccount(db, identity, principal);
  return listCustomerBookingRequests(db, customer.id);
}

/** Someone else's request and an unknown reference look the same: NOT_FOUND. */
export async function getOwnBookingRequest(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
  reference: string,
) {
  const { customer } = await resolveCustomerAccount(db, identity, principal);
  const found = await getCustomerBookingRequest(db, customer.id, reference);
  if (!found) throw new DomainError("NOT_FOUND", "Booking request not found");
  return found;
}

/**
 * F4.9: a customer cancels their own request. Always as the customer record of the signed-in
 * Clerk user, also when that user is staff: the portal never acts with staff rights. Ownership,
 * the allowed statuses (requested, under review, accepted), the version check, history and audit
 * are those of the booking lifecycle (cancelBookingRequest), in one transaction.
 */
export async function cancelOwnBookingRequest(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
  input: { reference: string; expectedVersion: number; reason?: string; requestId?: string },
) {
  const { customer } = await resolveCustomerAccount(db, identity, principal);
  const own = await getCustomerBookingRequest(db, customer.id, input.reference);
  if (!own) throw new DomainError("NOT_FOUND", "Booking request not found");
  const asCustomer: Principal = {
    kind: "customer",
    customerId: customer.id,
    clerkUserId: customer.clerkUserId ?? clerkUserIdOf(principal),
  };
  try {
    await cancelBookingRequest(db, asCustomer, {
      id: own.id,
      expectedVersion: input.expectedVersion,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
    });
  } catch (error) {
    // A confirmed appointment is cancelled by the business only (decision B7).
    if (
      error instanceof DomainError &&
      error.code === "INVALID_TRANSITION" &&
      (error.details as { from?: string } | undefined)?.from === "confirmed"
    ) {
      throw new DomainError("CONFIRMED_NOT_CANCELLABLE", "Confirmed appointment");
    }
    throw error;
  }
  const updated = await getCustomerBookingRequest(db, customer.id, input.reference);
  if (!updated) throw new DomainError("NOT_FOUND", "Booking request not found");
  return updated;
}
