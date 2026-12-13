import type { LocationType } from "./catalog.ts";

/** One configured duration. A missing row means "not configured"; there is no default. */
export interface DurationEntry {
  service: string;
  /** null = every vehicle category. */
  vehicle: string | null;
  /** null = both locations. */
  location: LocationType | null;
  minutes: number;
}

export const MIN_DURATION_MINUTES = 1;
export const MAX_DURATION_MINUTES = 1440;

export const isValidDuration = (minutes: number) =>
  Number.isInteger(minutes) && minutes >= MIN_DURATION_MINUTES && minutes <= MAX_DURATION_MINUTES;

/** Precedence ranks: 1 vehicle + location, 2 vehicle, 3 location, 4 service default. */
export type DurationSource = "vehicle_location" | "vehicle" | "location" | "service_default";

export interface ResolvedDuration {
  minutes: number;
  source: DurationSource;
}

const ranks: readonly { source: DurationSource; vehicle: boolean; location: boolean }[] = [
  { source: "vehicle_location", vehicle: true, location: true },
  { source: "vehicle", vehicle: true, location: false },
  { source: "location", vehicle: false, location: true },
  { source: "service_default", vehicle: false, location: false },
];

/**
 * The first configured entry in precedence order, or null. An invalid value at the winning rank
 * is treated as not configured: a lower rank never silently replaces it.
 */
export function resolveDuration(
  entries: readonly DurationEntry[],
  service: string,
  vehicle: string,
  location: LocationType,
): ResolvedDuration | null {
  for (const rank of ranks) {
    const entry = entries.find(
      (e) =>
        e.service === service &&
        e.vehicle === (rank.vehicle ? vehicle : null) &&
        e.location === (rank.location ? location : null),
    );
    if (entry)
      return isValidDuration(entry.minutes)
        ? { minutes: entry.minutes, source: rank.source }
        : null;
  }
  return null;
}

export interface TotalDuration {
  /** Sum of all services, or null when any service has no duration (or nothing is selected). */
  minutes: number | null;
  /** Services without a configured duration. */
  missing: string[];
}

/** Total duration = sum of the selected treatments, performed one after another by one team. */
export function totalDuration(
  entries: readonly DurationEntry[],
  services: readonly string[],
  vehicle: string,
  location: LocationType,
): TotalDuration {
  let sum = 0;
  const missing: string[] = [];
  for (const service of services) {
    const resolved = resolveDuration(entries, service, vehicle, location);
    if (resolved === null) missing.push(service);
    else sum += resolved.minutes;
  }
  return { minutes: services.length > 0 && missing.length === 0 ? sum : null, missing };
}
