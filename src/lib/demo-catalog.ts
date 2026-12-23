import { initialCatalog } from "../../packages/domain/src/index.ts";
import { createBookingModel } from "./booking";
import { catalogFromDomain } from "./public-site";

/**
 * The booking model of the seeded price board, for tests only (the admin panel and the customer
 * portal read the API since F4.8/F4.9). Public pages and the wizard never use it: they read
 * the live catalogue from the API and show no price when it is unavailable.
 * A guard test keeps `initialCatalog` out of every public module.
 */
export const demoBooking = createBookingModel(catalogFromDomain(initialCatalog, "demo"));
