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
import type { Onboarding, ProfileUpdate } from "../../../src/lib/demo-validation.ts";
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
  listCustomerAppointments,
  listCustomerBookingRequests,
  type AppointmentGroup,
  type Customer,
  type LinkResult,
} from "../repositories/customers.ts";
import {
  completeOnboarding,
  loadCustomerProfile,
  missingProfileFields,
  syncCustomerEmail,
  updateCustomerFullProfile,
  type AddressRow,
  type CustomerProfile,
  type ProfileWrite,
} from "../repositories/customer-profile.ts";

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

/** How the stored e-mail copy relates to Clerk after this request (F4.10). */
export type EmailSync = "unchanged" | "synced" | "unverified" | "unavailable";

/**
 * Brings the copy of the primary e-mail address in line with Clerk. Only Clerk's verified primary
 * address is taken over; an unverified one leaves the copy as it is. Clerk being unreachable does
 * not block the portal: the stored copy is used and `unavailable` is reported.
 */
async function syncEmailWithClerk(
  db: Database,
  identity: IdentityProvider | null,
  customer: Customer,
  requestId?: string,
): Promise<{ customer: Customer; emailSync: EmailSync }> {
  if (!identity || !customer.clerkUserId) return { customer, emailSync: "unavailable" };
  let user;
  try {
    user = await identity.getUser(customer.clerkUserId);
  } catch (error) {
    if (error instanceof IdentityUnavailableError) return { customer, emailSync: "unavailable" };
    throw error;
  }
  if (!user || user.clerkUserId !== customer.clerkUserId)
    throw new DomainError("UNAUTHENTICATED", "Unknown Clerk user");
  if (user.disabled) throw new DomainError("ACCOUNT_DISABLED", "Clerk account banned or locked");
  if (!user.primaryEmail || !user.primaryEmailVerified)
    return { customer, emailSync: "unverified" };
  const email = normalizeEmail(user.primaryEmail);
  if (email.length < 3 || email.length > 254 || !emailShape.test(email))
    return { customer, emailSync: "unverified" };
  if (email === customer.email) return { customer, emailSync: "unchanged" };
  const updated = await syncCustomerEmail(db, {
    customerId: customer.id,
    email,
    ...(requestId ? { requestId } : {}),
  });
  return { customer: updated, emailSync: "synced" };
}

const presentAddress = (a: AddressRow | null) =>
  a
    ? {
        street: a.street,
        houseNumber: a.houseNumber,
        box: a.box,
        postcode: a.postcode,
        city: a.city,
        country: a.country,
      }
    : null;

/** What GET/PATCH /me and the onboarding return: no internal ids, no Clerk ids, no audit data. */
export function publicProfile(profile: CustomerProfile, staffRole: "owner" | "staff" | null) {
  const { customer, company } = profile;
  return {
    firstName: customer.firstName,
    lastName: customer.lastName,
    email: customer.email,
    emailVerified: customer.emailVerifiedAt !== null,
    phone: customer.phone,
    accountType: customer.accountType,
    onboardingCompleted: customer.onboardingCompletedAt !== null,
    company: company
      ? {
          companyName: company.companyName,
          vatNumber: company.vatNumber,
          enterpriseNumber: company.enterpriseNumber,
          billingEmail: company.billingEmail,
        }
      : null,
    /** Stored company details count only for a business account (kept after a switch back). */
    companyActive: customer.accountType === "business" && company !== null,
    billingAddress: presentAddress(profile.billingAddress),
    serviceAddress: presentAddress(profile.serviceAddress),
    missing: missingProfileFields(profile),
    version: customer.version,
    createdAt: customer.createdAt.toISOString(),
    staffRole,
  };
}

async function loadOwn(db: Database, customerId: string) {
  const profile = await loadCustomerProfile(db, customerId);
  if (!profile) throw new DomainError("NOT_FOUND", "No customer");
  return profile;
}

/** GET /me: link or create, sync the e-mail copy with Clerk, return the full profile. */
export async function getOwnProfile(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
  options: { requestId?: string } = {},
) {
  const linked = await resolveCustomerAccount(db, identity, principal, options);
  const { emailSync } =
    linked.outcome === "existing"
      ? await syncEmailWithClerk(db, identity, linked.customer, options.requestId)
      : { emailSync: "unchanged" as const };
  return { link: linked, emailSync, profile: await loadOwn(db, linked.customer.id) };
}

/**
 * POST /me/onboarding: completes the registration once. Creates or links the customer record of
 * the signed-in Clerk user (verified e-mail only) and stores person, account type, company and
 * addresses in one transaction. It never touches staff_members: a public registration only ever
 * makes a customer.
 */
export async function completeOwnOnboarding(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
  input: Onboarding & { requestId?: string },
) {
  const { requestId, ...data } = input;
  const linked = await resolveCustomerAccount(db, identity, principal, {
    ...(requestId ? { requestId } : {}),
  });
  await syncEmailWithClerk(db, identity, linked.customer, requestId);
  return completeOnboarding(db, {
    customerId: linked.customer.id,
    data: {
      firstName: data.firstName,
      lastName: data.lastName,
      phone: data.phone,
      accountType: data.accountType,
      ...(data.company ? { company: data.company } : {}),
      ...(data.billingAddress !== undefined ? { billingAddress: data.billingAddress } : {}),
      ...(data.serviceAddress !== undefined ? { serviceAddress: data.serviceAddress } : {}),
    },
    ...(requestId ? { requestId } : {}),
  });
}

/** PATCH /me: the signed-in customer's own profile, with the version they saw. */
export async function updateOwnProfile(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
  input: ProfileUpdate & { expectedVersion: number; requestId?: string },
) {
  const { expectedVersion, requestId, ...changes } = input;
  const present = Object.entries(changes).filter(([, v]) => v !== undefined);
  if (present.length === 0) {
    throw new DomainError("PROFILE_INVALID", "Nothing to change", [
      { path: ["firstName"], message: "Geef minstens één veld om te wijzigen." },
    ]);
  }
  const { customer } = await resolveCustomerAccount(db, identity, principal, {
    ...(requestId ? { requestId } : {}),
  });
  const write: ProfileWrite = Object.fromEntries(present) as ProfileWrite;
  return updateCustomerFullProfile(db, {
    customerId: customer.id,
    expectedVersion,
    changes: write,
    ...(requestId ? { requestId } : {}),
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

/**
 * Account popup: one page of the signed-in customer's own appointments (upcoming or past), filtered,
 * sorted and counted in PostgreSQL, so no request is ever missing from the history.
 */
export async function listOwnAppointments(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
  query: { group: AppointmentGroup; page: number; pageSize: number },
) {
  const { customer } = await resolveCustomerAccount(db, identity, principal);
  return listCustomerAppointments(db, customer.id, query);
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
