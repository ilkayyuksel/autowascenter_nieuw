/**
 * Test-only planning configuration (F4.16). Real installations start without durations, work hours
 * or slot interval; these values exist only in throwaway test databases so that booking requests
 * with a chosen start time can be stored. They are fixtures, never defaults of the application.
 */
import type pg from "pg";
import { addCalendarDays, zonedParts, zonedTimeToUtc } from "../../packages/domain/src/index.ts";

export const TEST_TZ = "Europe/Brussels";

export interface PlanningFixture {
  /** Minutes per service (service default for every vehicle and location). */
  minutesPerService?: number;
  intervalMinutes?: number;
  opens?: string;
  closes?: string;
  /**
   * F4.17 travel buffer; default 0 (explicitly no buffer), which keeps the F4.16 behaviour of
   * these fixtures. `null` leaves it not configured.
   */
  travelBufferMinutes?: number | null;
}

/** Work hours every day, one interval and one duration per service, in a test database. */
export async function configurePlanning(pool: pg.Pool, fixture: PlanningFixture = {}) {
  const minutes = fixture.minutesPerService ?? 30;
  await pool.query(
    `UPDATE app.business_settings SET slot_interval_minutes = $1, travel_buffer_minutes = $2
     WHERE id = 1`,
    [
      fixture.intervalMinutes ?? 15,
      fixture.travelBufferMinutes === undefined ? 0 : fixture.travelBufferMinutes,
    ],
  );
  for (let weekday = 1; weekday <= 7; weekday++) {
    await pool.query(
      `INSERT INTO app.detailing_work_hours (weekday, opens_at, closes_at, closed)
       VALUES ($1, $2, $3, false)
       ON CONFLICT (weekday) DO UPDATE SET opens_at = $2, closes_at = $3, closed = false`,
      [weekday, fixture.opens ?? "07:00", fixture.closes ?? "21:00"],
    );
  }
  await pool.query(
    `INSERT INTO app.service_durations (service_id, vehicle_category_id, location, duration_minutes)
     SELECT id, NULL, NULL, $1 FROM app.services
     ON CONFLICT ON CONSTRAINT service_durations_scope_unique DO UPDATE SET duration_minutes = $1`,
    [minutes],
  );
}

/** Removes the fixture again (back to "nothing configured"). */
export async function clearPlanning(pool: pg.Pool) {
  await pool.query(
    `UPDATE app.business_settings
     SET slot_interval_minutes = NULL, travel_buffer_minutes = NULL WHERE id = 1`,
  );
  await pool.query(`DELETE FROM app.detailing_work_hours`);
  await pool.query(`DELETE FROM app.service_durations`);
}

/** Today's calendar date in the business time zone. */
export const localToday = (now = new Date()) => zonedParts(now.getTime(), TEST_TZ).date;

/** The UTC moment of a local date and "HH:MM" in Brussels, as ISO string. */
export function localStart(date: string, time: string): string {
  const [h, m] = time.split(":").map(Number);
  const moment = zonedTimeToUtc(date, (h ?? 0) * 60 + (m ?? 0), TEST_TZ);
  if (moment === null) throw new Error(`${date} ${time} does not exist in ${TEST_TZ}`);
  return new Date(moment).toISOString();
}

/**
 * Hands out distinct, non-overlapping start times (one per day at 09:00, from `firstDay` days
 * ahead), so that every booking of a test file gets a free slot of its own.
 */
export function slotSequence(firstDay = 2) {
  let day = firstDay;
  return () => localStart(addCalendarDays(localToday(), day++), "09:00");
}
