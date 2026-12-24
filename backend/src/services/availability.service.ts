/**
 * Public availability (F4.16): the free start times of the one detailing team for a selection.
 * The calculation lives once in repositories/availability.ts; this file only shapes the answer.
 * It holds dates, start times, the total duration, the time zone and a planning status, and never
 * a name, a reference or any detail of another booking.
 */
import type { Executor } from "../db/client.ts";
import { computeAvailability } from "../repositories/availability.ts";
import type { AvailabilityQuery } from "../schemas/public.ts";

/** Dutch explanation per planning status, safe to show to a customer. */
export const planningMessages = {
  available: null,
  duration_not_configured:
    "Voor deze behandeling is de behandelingsduur nog niet ingesteld. Online een tijdstip kiezen is daarom nog niet mogelijk; neem contact met ons op.",
  slot_interval_not_configured:
    "Online een tijdstip kiezen is nog niet mogelijk: de planning is nog niet ingesteld. Neem contact met ons op.",
  work_hours_not_configured:
    "Online een tijdstip kiezen is nog niet mogelijk: de werkuren voor detailing zijn nog niet ingesteld. Neem contact met ons op.",
} as const;

export async function publicAvailability(
  db: Executor,
  query: AvailabilityQuery,
  now: Date = new Date(),
) {
  const result = await computeAvailability(
    db,
    {
      services: query.services,
      vehicle: query.vehicle,
      location: query.location,
      postcode: query.postcode,
      coveredGarage: query.coveredGarage === undefined ? null : query.coveredGarage === "true",
      from: query.from,
      to: query.to,
    },
    now,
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
