/** F4.16: pure availability rules (packages/domain/src/availability.ts), no database needed. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  addCalendarDays,
  dayAvailability,
  isAvailableStart,
  isValidSlotInterval,
  zonedParts,
  zonedTimeToUtc,
  type BusyPeriod,
  type WorkHoursDay,
} from "../../packages/domain/src/index.ts";

const TZ = "Europe/Brussels";
const allWeek = (startsAt: string, endsAt: string): WorkHoursDay[] =>
  [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, closed: false, startsAt, endsAt }));
const at = (date: string, time: string) => {
  const [h, m] = time.split(":").map(Number);
  return zonedTimeToUtc(date, (h ?? 0) * 60 + (m ?? 0), TZ)!;
};
const busy = (date: string, from: string, to: string): BusyPeriod => ({
  start: at(date, from),
  end: at(date, to),
});
const DAY = "2027-03-03"; // a Wednesday in winter time
const PAST = Date.parse("2020-01-01T00:00:00Z");
const times = (r: ReturnType<typeof dayAvailability>) => r.slots.map((s) => s.time);
const base = {
  workHours: allWeek("09:00", "17:00"),
  durationMinutes: 120,
  intervalMinutes: 30,
  busy: [] as BusyPeriod[],
  notBefore: PAST,
  timeZone: TZ,
};

describe("availability: start times of one detailing day", () => {
  test("a free work day offers every start whose full treatment fits", () => {
    const r = dayAvailability({ ...base, date: DAY });
    assert.equal(r.status, "available");
    assert.deepEqual(times(r), [
      "09:00",
      "09:30",
      "10:00",
      "10:30",
      "11:00",
      "11:30",
      "12:00",
      "12:30",
      "13:00",
      "13:30",
      "14:00",
      "14:30",
      "15:00",
    ]);
    assert.equal(r.slots[0]!.startAt, "2027-03-03T08:00:00.000Z");
  });

  test("the brief's example: 09:00–17:00, 120 minutes, an appointment 11:00–12:30", () => {
    const r = dayAvailability({ ...base, date: DAY, busy: [busy(DAY, "11:00", "12:30")] });
    // 09:00 ends exactly when the appointment starts (half-open ranges); 12:30 starts as it ends.
    assert.deepEqual(times(r), ["09:00", "12:30", "13:00", "13:30", "14:00", "14:30", "15:00"]);
  });

  test("ending exactly before or starting exactly after a busy period is allowed, overlap is not", () => {
    const r = dayAvailability({
      ...base,
      date: DAY,
      durationMinutes: 60,
      busy: [busy(DAY, "10:00", "11:00")],
    });
    assert.ok(times(r).includes("09:00"), "ends 10:00 exactly");
    assert.ok(times(r).includes("11:00"), "starts 11:00 exactly");
    assert.ok(!times(r).includes("09:30"), "09:30–10:30 overlaps");
    assert.ok(!times(r).includes("10:30"), "10:30–11:30 overlaps");
  });

  test("a blocked period (any busy period) excludes overlapping starts; a full block leaves none", () => {
    const partial = dayAvailability({ ...base, date: DAY, busy: [busy(DAY, "13:00", "17:00")] });
    assert.deepEqual(times(partial), ["09:00", "09:30", "10:00", "10:30", "11:00"]);
    const whole = dayAvailability({
      ...base,
      date: DAY,
      busy: [{ start: at(DAY, "00:00"), end: at(addCalendarDays(DAY, 1), "00:00") }],
    });
    assert.equal(whole.status, "full");
    assert.deepEqual(whole.slots, []);
  });

  test("a treatment longer than the work day, or the rest of it, gets no start", () => {
    const tooLong = dayAvailability({ ...base, date: DAY, durationMinutes: 481 });
    assert.equal(tooLong.status, "too_long");
    const exact = dayAvailability({ ...base, date: DAY, durationMinutes: 480 });
    assert.deepEqual(times(exact), ["09:00"]);
    const rest = dayAvailability({
      ...base,
      date: DAY,
      durationMinutes: 240,
      busy: [busy(DAY, "09:00", "14:00")],
    });
    assert.deepEqual(rest.slots, [], "14:00 + 240 min ends after 17:00");
  });

  test("missing, closed or partial work hours never become open hours", () => {
    assert.equal(dayAvailability({ ...base, date: DAY, workHours: [] }).status, "not_configured");
    const closed = [3].map((weekday) => ({ weekday, closed: true, startsAt: null, endsAt: null }));
    assert.equal(dayAvailability({ ...base, date: DAY, workHours: closed }).status, "closed");
    const half = [{ weekday: 3, closed: false, startsAt: "09:00", endsAt: null }];
    assert.equal(dayAvailability({ ...base, date: DAY, workHours: half }).status, "not_configured");
  });

  test("starts in the past are never offered", () => {
    const now = at(DAY, "10:10");
    const r = dayAvailability({ ...base, date: DAY, notBefore: now });
    assert.equal(r.slots[0]!.time, "10:30");
    const after = dayAvailability({ ...base, date: DAY, notBefore: at(DAY, "18:00") });
    assert.equal(after.status, "past");
  });

  test("Detailcenter and on site are one capacity: any busy period counts, wherever it was", () => {
    // The engine has no location dimension: the busy list holds every active slot of the team.
    const onSite = busy(DAY, "09:00", "11:00");
    const r = dayAvailability({ ...base, date: DAY, busy: [onSite] });
    assert.equal(times(r)[0], "11:00");
  });

  test("the interval grid starts at the opening time", () => {
    const r = dayAvailability({
      ...base,
      date: DAY,
      workHours: allWeek("08:45", "12:00"),
      intervalMinutes: 45,
      durationMinutes: 60,
    });
    assert.deepEqual(times(r), ["08:45", "09:30", "10:15", "11:00"]);
    assert.equal(isValidSlotInterval(15), true);
    for (const bad of [0, 4, 7, 241, 12.5]) assert.equal(isValidSlotInterval(bad), false);
  });

  test("isAvailableStart accepts exactly the offered starts", () => {
    const input = { ...base, busy: [busy(DAY, "11:00", "12:30")] };
    assert.equal(isAvailableStart(new Date(at(DAY, "09:00")), input), true);
    assert.equal(isAvailableStart(new Date(at(DAY, "09:30")), input), false, "overlap");
    assert.equal(isAvailableStart(new Date(at(DAY, "09:10")), input), false, "off the grid");
    assert.equal(isAvailableStart(new Date(at(DAY, "16:00")), input), false, "ends after 17:00");
  });
});

describe("availability: Europe/Brussels and clock changes", () => {
  test("winter time is UTC+1, summer time UTC+2", () => {
    assert.equal(new Date(at("2027-01-15", "09:00")).toISOString(), "2027-01-15T08:00:00.000Z");
    assert.equal(new Date(at("2027-07-15", "09:00")).toISOString(), "2027-07-15T07:00:00.000Z");
  });

  test("summer time starts (29 March 2026): local 09:00 is 07:00 UTC, the skipped hour does not exist", () => {
    const day = "2026-03-29";
    const r = dayAvailability({ ...base, date: day });
    assert.equal(r.slots[0]!.startAt, "2026-03-29T07:00:00.000Z");
    assert.equal(r.slots[0]!.time, "09:00");
    assert.equal(r.slots.at(-1)!.time, "15:00");
    assert.equal(zonedTimeToUtc(day, 2 * 60 + 30, TZ), null);
    // A night shift across the gap is measured in real time: 01:00–04:00 local is 2 real hours.
    const night = dayAvailability({
      ...base,
      date: day,
      workHours: allWeek("01:00", "04:00"),
      durationMinutes: 120,
      intervalMinutes: 60,
    });
    assert.deepEqual(times(night), ["01:00"]);
  });

  test("summer time ends (25 October 2026): local 09:00 is 08:00 UTC", () => {
    const day = "2026-10-25";
    const r = dayAvailability({ ...base, date: day });
    assert.equal(r.slots[0]!.startAt, "2026-10-25T08:00:00.000Z");
    assert.equal(r.slots.at(-1)!.time, "15:00");
    assert.equal(
      new Date(zonedTimeToUtc(day, 2 * 60 + 30, TZ)!).toISOString(),
      "2026-10-25T00:30:00.000Z",
      "the repeated hour resolves to its first occurrence",
    );
  });

  test("date boundaries: local dates, not UTC dates", () => {
    // 00:30 local on 1 January is still 31 December in UTC.
    assert.deepEqual(zonedParts(Date.parse("2026-12-31T23:30:00Z"), TZ), {
      date: "2027-01-01",
      time: "00:30",
    });
    assert.equal(addCalendarDays("2026-12-31", 1), "2027-01-01");
    assert.equal(addCalendarDays("2028-02-28", 1), "2028-02-29");
    const busyYesterday = busy("2027-03-02", "16:00", "23:59");
    const r = dayAvailability({ ...base, date: DAY, busy: [busyYesterday] });
    assert.equal(r.slots.length, 13, "a busy period of another day does not leak");
  });
});
