import type { Catalog, PostcodeZoneRule, TravelZone } from "./catalog.ts";

export const isBelgianPostcode = (value: string) => /^\d{4}$/.test(value);

/**
 * The rule that decides the zone of a postcode: lowest priority wins, then the narrowest range.
 * No rule means outside the service area. Rules are configuration, not distance calculations.
 */
export function matchingZoneRule(
  rules: readonly PostcodeZoneRule[],
  postcode: number,
): PostcodeZoneRule | undefined {
  let best: PostcodeZoneRule | undefined;
  for (const rule of rules) {
    if (postcode < rule.postcodeFrom || postcode > rule.postcodeTo) continue;
    if (
      !best ||
      rule.priority < best.priority ||
      (rule.priority === best.priority &&
        rule.postcodeTo - rule.postcodeFrom < best.postcodeTo - best.postcodeFrom)
    ) {
      best = rule;
    }
  }
  return best;
}

/** Travel zone for a Belgian postcode, or null when the postcode is invalid or outside the service area. */
export function resolveZone(
  catalog: Pick<Catalog, "zones" | "zoneRules">,
  postcode: string,
): TravelZone | null {
  if (!isBelgianPostcode(postcode)) return null;
  const rule = matchingZoneRule(catalog.zoneRules, Number(postcode));
  if (!rule) return null;
  return catalog.zones.find((zone) => zone.slug === rule.zone) ?? null;
}
