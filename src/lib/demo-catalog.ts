import { initialCatalog } from "../../packages/domain/src/index.ts";
import { createBookingModel } from "./booking";
import { catalogFromDomain } from "./public-site";

/**
 * The booking model of the seeded price board, for the visibly marked demo screens only
 * (admin and customer-portal demos with ephemeral records). Public pages and the wizard never
 * use it: they read the live catalogue from the API and show no price when it is unavailable.
 * A guard test keeps `initialCatalog` out of every public module.
 */
export const demoBooking = createBookingModel(catalogFromDomain(initialCatalog, "demo"));
