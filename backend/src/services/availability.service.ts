/**
 * Public availability (F4.16): the free start times of the one detailing team for a selection.
 * The calculation lives once in repositories/availability.ts; this file only shapes the answer.
 * It holds dates, start times, the total duration, the time zone and a planning status, and never
 * a name, a reference or any detail of another booking.
 */
import { eq } from "drizzle-orm";
import type { Executor } from "../db/client.ts";
import { customers } from "../db/schema/index.ts";
import type { Principal } from "../plugins/request-context.ts";
import { computeAvailability, type PlanningViewer } from "../repositories/availability.ts";
import type { AvailabilityQuery, AvailabilitySearch } from "../schemas/public.ts";

/** Dutch explanation per planning status, safe to show to a customer. */
export const planningMessages = {
  available: null,
  duration_not_configured:
    "Voor deze behandeling is de behandelingsduur nog niet ingesteld. Online een tijdstip kiezen is daarom nog niet mogelijk; neem contact met ons op.",
  slot_interval_not_configured:
    "Online een tijdstip kiezen is nog niet mogelijk: de planning is nog niet ingesteld. Neem contact met ons op.",
  work_hours_not_configured:
    "Online een tijdstip kiezen is nog niet mogelijk: de werkuren voor detailing zijn nog niet ingesteld. Neem contact met ons op.",
  travel_buffer_not_configured:
    "Online een tijdstip op locatie kiezen is nog niet mogelijk: de planning is nog niet volledig ingesteld. Kies het Detailcenter of neem contact met ons op.",
} as const;

/**
 * Who asks, read-only (F4.17): the customer record of a signed-in visitor, so that their own
 * on-site appointments at the same address count as the same place. Never creates or links a
 * record (that only happens when a booking is submitted).
 */
export async function planningViewer(db: Executor, principal: Principal): Promise<PlanningViewer> {
  if (principal.kind === "customer") return { kind: "public", customerId: principal.customerId };
  if (principal.kind === "staff" && principal.clerkUserId) {
    const [row] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.clerkUserId, principal.clerkUserId));
    return { kind: "public", customerId: row?.id ?? null };
  }
  return { kind: "public", customerId: null };
}

export async function publicAvailability(
  db: Executor,
  query: AvailabilityQuery | AvailabilitySearch,
  now: Date = new Date(),
  viewer: PlanningViewer = { kind: "public", customerId: null },
) {
  const coveredGarage =
    typeof query.coveredGarage === "string"
      ? query.coveredGarage === "true"
      : (query.coveredGarage ?? null);
  const address = "address" in query ? query.address : undefined;
  const result = await computeAvailability(
    db,
    {
      services: query.services,
      vehicle: query.vehicle,
      location: query.location,
      postcode: query.postcode,
      street: address?.street ?? null,
      city: address?.city ?? null,
      coveredGarage,
      from: query.from,
      to: query.to,
    },
    now,
    viewer,
  );
  return {
    status: result.status,
    message: planningMessages[result.status],
    timezone: result.timezone,
    durationMinutes: result.durationMinutes,
    slotIntervalMinutes: result.slotIntervalMinutes,
    missingServices: result.missingServices,
    from: result.from,
    to: result.to,
    latestDate: result.latestDate,
    dates: result.dates,
  };
}
