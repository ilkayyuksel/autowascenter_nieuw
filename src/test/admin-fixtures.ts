/** Test fixtures for F4.1. */
// Mirrors backend/src/auth/permissions.ts (owner = all, staff = daily work).
export const ownerPermissions = [
  "audit:read",
  "bookings:manage",
  "bookings:read",
  "catalog:manage",
  "customers:read",
  "durations:manage",
  "enquiries:manage",
  "enquiries:read",
  "gallery:manage",
  "promotions:manage",
  "schedule:blocks:manage",
  "schedule:read",
  "settings:manage",
  "staff:manage",
  "work_hours:manage",
  "zones:manage",
];
export const staffPermissions = [
  "bookings:manage",
  "bookings:read",
  "customers:read",
  "enquiries:manage",
  "enquiries:read",
  "schedule:blocks:manage",
  "schedule:read",
];
