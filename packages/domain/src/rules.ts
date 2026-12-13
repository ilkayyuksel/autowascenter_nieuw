import { findService, type Catalog, type LocationType, type ServiceDefinition } from "./catalog.ts";
import { quote, type SelectionInput } from "./pricing.ts";

/** Why a service cannot be picked right now. */
export type SelectionBlock = "coating_requires_covered_garage" | "extra_requires_main_on_site";

const isExtra = (service: ServiceDefinition | undefined) => service?.role === "extra";

/**
 * Whether a service can be picked given the current selection. `coveredGarage` null means the
 * garage question is not answered yet: picking stays possible, submitting does not.
 */
export function selectionBlock(
  catalog: Catalog,
  serviceSlug: string,
  selected: readonly string[],
  location: LocationType,
  coveredGarage: boolean | null,
): SelectionBlock | null {
  if (location !== "on_site") return null;
  const service = findService(catalog, serviceSlug);
  if (service?.requiresCoveredGarageOnSite && coveredGarage === false)
    return "coating_requires_covered_garage";
  if (
    isExtra(service) &&
    !selected.some((slug) => findService(catalog, slug) && !isExtra(findService(catalog, slug)))
  ) {
    return "extra_requires_main_on_site";
  }
  return null;
}

/** Drops choices that a later change (location, garage answer) made impossible, and unknown slugs. */
export function allowedSelection(
  catalog: Catalog,
  selected: readonly string[],
  location: LocationType,
  coveredGarage: boolean | null,
): string[] {
  const known = selected.filter((slug) => findService(catalog, slug));
  const withoutCoating = known.filter(
    (slug) =>
      !(
        location === "on_site" &&
        coveredGarage === false &&
        findService(catalog, slug)?.requiresCoveredGarageOnSite
      ),
  );
  return withoutCoating.filter(
    (slug) => selectionBlock(catalog, slug, withoutCoating, location, coveredGarage) === null,
  );
}

/** Adds or removes a service; a service of an exclusive group replaces the other member of that group. */
export function toggleSelection(
  catalog: Catalog,
  selected: readonly string[],
  slug: string,
): string[] {
  if (selected.includes(slug)) return selected.filter((s) => s !== slug);
  const group = findService(catalog, slug)?.exclusiveGroup ?? null;
  const kept =
    group === null
      ? selected
      : selected.filter((s) => findService(catalog, s)?.exclusiveGroup !== group);
  return [...kept, slug];
}

export type SelectionViolation =
  | { code: "no_services" }
  | { code: "not_offered"; services: string[] }
  | { code: "exclusive_group_conflict"; group: string; services: string[] }
  | { code: "extra_requires_main_on_site" }
  | { code: "covered_garage_required"; services: string[] }
  | { code: "on_site_minimum_not_met"; minimumCents: number; shortfallCents: number }
  | { code: "zone_required" };

/**
 * Every rule a request must satisfy before it can be submitted. The website shows the subset it
 * needs; the backend rejects any request with a violation.
 */
export function selectionViolations(
  catalog: Catalog,
  input: SelectionInput & { coveredGarage: boolean | null },
): SelectionViolation[] {
  const result = quote(catalog, input);
  const violations: SelectionViolation[] = [];
  if (result.lines.length === 0 && result.notOffered.length === 0)
    violations.push({ code: "no_services" });
  if (result.notOffered.length > 0)
    violations.push({ code: "not_offered", services: result.notOffered });

  const groups = new Map<string, string[]>();
  for (const line of result.lines) {
    const group = line.service.exclusiveGroup;
    if (group !== null) groups.set(group, [...(groups.get(group) ?? []), line.service.slug]);
  }
  for (const [group, services] of groups) {
    if (services.length > 1) violations.push({ code: "exclusive_group_conflict", group, services });
  }

  if (input.location === "on_site") {
    if (result.lines.length > 0 && result.lines.every((line) => isExtra(line.service))) {
      violations.push({ code: "extra_requires_main_on_site" });
    }
    const needsGarage = result.lines.filter((line) => line.service.requiresCoveredGarageOnSite);
    if (needsGarage.length > 0 && input.coveredGarage !== true) {
      violations.push({
        code: "covered_garage_required",
        services: needsGarage.map((line) => line.service.slug),
      });
    }
    if (result.minimum.met === false) {
      violations.push({
        code: "on_site_minimum_not_met",
        minimumCents: result.minimum.minimumCents,
        shortfallCents: result.minimum.shortfallCents,
      });
    }
    if (result.zone === null) violations.push({ code: "zone_required" });
  }
  return violations;
}
