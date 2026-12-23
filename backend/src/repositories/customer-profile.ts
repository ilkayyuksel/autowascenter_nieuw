/**
 * The customer profile (F4.10): person, account type, company details and the default billing and
 * service address. The customer row's `version` is the lock for the whole profile: every change,
 * also to the company or an address, raises it, in one transaction with one audit row that lists
 * field names only (values are personal data).
 *
 * Booking requests never read from here afterwards: they keep their own snapshot
 * (booking_requests.contact_*, company_name, vat_number, billing_*), protected by a trigger (0008).
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import type { AccountType, Address, Company } from "../../../src/lib/demo-validation.ts";
import type { Database, Executor } from "../db/client.ts";
import { customerAddresses, customerCompanies, customers } from "../db/schema/index.ts";
import { DomainError } from "./errors.ts";
import { auditCustomer, findCustomerById, type Customer } from "./customers.ts";

export type CompanyRow = typeof customerCompanies.$inferSelect;
export type AddressRow = typeof customerAddresses.$inferSelect;

export interface CustomerProfile {
  customer: Customer;
  /** Stored company details; active only when `customer.accountType` is business. */
  company: CompanyRow | null;
  billingAddress: AddressRow | null;
  serviceAddress: AddressRow | null;
}

export async function loadCustomerProfile(
  db: Executor,
  customerId: string,
): Promise<CustomerProfile | null> {
  const customer = await findCustomerById(db, customerId);
  if (!customer) return null;
  const [company] = await db
    .select()
    .from(customerCompanies)
    .where(eq(customerCompanies.customerId, customerId));
  const addresses = await db
    .select()
    .from(customerAddresses)
    .where(
      and(eq(customerAddresses.customerId, customerId), eq(customerAddresses.isDefault, true)),
    );
  return {
    customer,
    company: company ?? null,
    billingAddress: addresses.find((a) => a.kind === "billing") ?? null,
    serviceAddress: addresses.find((a) => a.kind === "service") ?? null,
  };
}

/** The profile fields that are still missing for a complete registration and for invoicing. */
export function missingProfileFields(profile: CustomerProfile): string[] {
  const { customer, company } = profile;
  const missing: string[] = [];
  if (!customer.firstName) missing.push("firstName");
  if (!customer.lastName) missing.push("lastName");
  if (!customer.phone) missing.push("phone");
  if (!customer.accountType) missing.push("accountType");
  if (customer.accountType === "business") {
    if (!company) missing.push("companyName");
    else if (!company.vatNumber) missing.push("vatNumber");
    if (!profile.billingAddress) missing.push("billingAddress");
  }
  return missing;
}

async function lockCustomer(tx: Executor, customerId: string): Promise<Customer> {
  const [row] = await tx
    .select()
    .from(customers)
    .where(and(eq(customers.id, customerId), isNull(customers.anonymizedAt)))
    .for("update");
  if (!row) throw new DomainError("NOT_FOUND", "No customer");
  return row;
}

async function saveCompany(tx: Executor, customerId: string, company: Company) {
  await tx
    .insert(customerCompanies)
    .values({ customerId, ...company })
    .onConflictDoUpdate({ target: customerCompanies.customerId, set: { ...company } });
}

/** Replaces the default address of one kind; null removes it. */
async function saveAddress(
  tx: Executor,
  customerId: string,
  kind: "billing" | "service",
  address: Address | null,
) {
  const where = and(
    eq(customerAddresses.customerId, customerId),
    eq(customerAddresses.kind, kind),
    eq(customerAddresses.isDefault, true),
  );
  if (address === null) {
    await tx.delete(customerAddresses).where(where);
    return;
  }
  const [existing] = await tx
    .select({ id: customerAddresses.id })
    .from(customerAddresses)
    .where(where);
  if (existing) {
    await tx
      .update(customerAddresses)
      .set({ ...address })
      .where(eq(customerAddresses.id, existing.id));
  } else {
    await tx.insert(customerAddresses).values({ customerId, kind, isDefault: true, ...address });
  }
}

export interface ProfileWrite {
  firstName?: string;
  lastName?: string;
  phone?: string;
  accountType?: AccountType;
  company?: Company;
  billingAddress?: Address | null;
  serviceAddress?: Address | null;
}

async function applyProfile(tx: Executor, customer: Customer, changes: ProfileWrite) {
  // A business account needs company details: given now, or stored from an earlier time.
  const type = changes.accountType ?? customer.accountType;
  if (changes.company && type !== "business") {
    throw new DomainError("PROFILE_INVALID", "Company details for an individual account", [
      {
        path: ["company", "companyName"],
        message: "Bedrijfsgegevens horen alleen bij een bedrijfsaccount.",
      },
    ]);
  }
  if (type === "business" && !changes.company) {
    const [stored] = await tx
      .select({ id: customerCompanies.customerId })
      .from(customerCompanies)
      .where(eq(customerCompanies.customerId, customer.id));
    if (!stored)
      throw new DomainError("PROFILE_INVALID", "Business account without company", [
        { path: ["company", "companyName"], message: "Vul de bedrijfsnaam in." },
      ]);
  }
  if (changes.company) await saveCompany(tx, customer.id, changes.company);
  if (changes.billingAddress !== undefined)
    await saveAddress(tx, customer.id, "billing", changes.billingAddress);
  if (changes.serviceAddress !== undefined)
    await saveAddress(tx, customer.id, "service", changes.serviceAddress);
}

const fieldNames = (changes: ProfileWrite) =>
  Object.entries(changes)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
    .sort();

/**
 * Completes the registration once (POST /me/onboarding). A second call is refused: from then on
 * the profile changes through PATCH /me with the version.
 */
export async function completeOnboarding(
  db: Database,
  input: {
    customerId: string;
    data: Required<Pick<ProfileWrite, "firstName" | "lastName" | "phone" | "accountType">> &
      ProfileWrite;
    requestId?: string;
    now?: Date;
  },
): Promise<CustomerProfile> {
  return db.transaction(async (tx) => {
    const customer = await lockCustomer(tx, input.customerId);
    if (customer.onboardingCompletedAt)
      throw new DomainError("ONBOARDING_COMPLETED", "Onboarding already completed");
    await applyProfile(tx, customer, input.data);
    await tx
      .update(customers)
      .set({
        firstName: input.data.firstName,
        lastName: input.data.lastName,
        phone: input.data.phone,
        accountType: input.data.accountType,
        onboardingCompletedAt: input.now ?? new Date(),
        version: sql`${customers.version} + 1`,
      })
      .where(eq(customers.id, customer.id));
    await auditCustomer(tx, {
      customerId: customer.id,
      action: "update",
      change: "onboarding",
      actor: "customer",
      after: { fields: fieldNames(input.data), accountType: input.data.accountType },
      requestId: input.requestId,
    });
    return (await loadCustomerProfile(tx, customer.id))!;
  });
}

/** PATCH /me: optimistic locking on the customer version for the whole profile. */
export async function updateCustomerFullProfile(
  db: Database,
  input: { customerId: string; expectedVersion: number; changes: ProfileWrite; requestId?: string },
): Promise<CustomerProfile> {
  return db.transaction(async (tx) => {
    const customer = await lockCustomer(tx, input.customerId);
    if (customer.version !== input.expectedVersion)
      throw new DomainError("VERSION_CONFLICT", "Profile changed meanwhile", {
        currentVersion: customer.version,
      });
    await applyProfile(tx, customer, input.changes);
    const { firstName, lastName, phone, accountType } = input.changes;
    await tx
      .update(customers)
      .set({
        ...(firstName !== undefined ? { firstName } : {}),
        ...(lastName !== undefined ? { lastName } : {}),
        ...(phone !== undefined ? { phone } : {}),
        ...(accountType !== undefined ? { accountType } : {}),
        version: sql`${customers.version} + 1`,
      })
      .where(eq(customers.id, customer.id));
    await auditCustomer(tx, {
      customerId: customer.id,
      action: "update",
      change: "profile",
      actor: "customer",
      after: {
        fields: fieldNames(input.changes),
        ...(accountType && accountType !== customer.accountType
          ? { accountType: { from: customer.accountType, to: accountType } }
          : {}),
      },
      requestId: input.requestId,
    });
    return (await loadCustomerProfile(tx, customer.id))!;
  });
}

/**
 * Keeps the copy of the primary e-mail address in step with Clerk (only a verified address is
 * ever passed in). Not a profile edit: the version stays, so an open form is not invalidated.
 * Booking requests keep the address they were submitted with.
 */
export async function syncCustomerEmail(
  db: Database,
  input: { customerId: string; email: string; requestId?: string; now?: Date },
): Promise<Customer> {
  return db.transaction(async (tx) => {
    const customer = await lockCustomer(tx, input.customerId);
    if (customer.email === input.email) return customer;
    const [updated] = await tx
      .update(customers)
      .set({ email: input.email, emailVerifiedAt: input.now ?? new Date() })
      .where(eq(customers.id, customer.id))
      .returning();
    await auditCustomer(tx, {
      customerId: customer.id,
      action: "update",
      change: "email_sync",
      actor: "system",
      after: { fields: ["email"], source: "clerk" },
      requestId: input.requestId,
    });
    return updated!;
  });
}

/** The profile snapshot a new booking request stores (F4.10); null fields for an incomplete profile. */
export async function bookingProfileSnapshot(tx: Executor, customerId: string) {
  const profile = await loadCustomerProfile(tx, customerId);
  if (!profile) return {};
  const { customer, company, billingAddress } = profile;
  const business = customer.accountType === "business" && company !== null;
  return {
    customerAccountType: customer.accountType,
    companyName: business ? company.companyName : null,
    vatNumber: business ? company.vatNumber : null,
    enterpriseNumber: business ? company.enterpriseNumber : null,
    billingEmail: business ? company.billingEmail : null,
    billingStreet: billingAddress?.street ?? null,
    billingHouseNumber: billingAddress?.houseNumber ?? null,
    billingBox: billingAddress?.box ?? null,
    billingPostcode: billingAddress?.postcode ?? null,
    billingCity: billingAddress?.city ?? null,
    billingCountry: billingAddress?.country ?? null,
  };
}
