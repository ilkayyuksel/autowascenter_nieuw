/** F4.16: pure availability rules (packages/domain/src/availability.ts), no database needed. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  addCalendarDays,
  dayAvailability,
  isAvailableStart,
  isValidSlotInterval,
  isValidTravelBuffer,
  neighbours,
  requiredGapMinutes,
  sameLocation,
  serviceAddressKey,
  slotProblem,
  travelBufferConflicts,
  travelProblem,
  zonedParts,
  zonedTimeToUtc,
  type BusyPeriod,
  type PhysicalLocation,
  type ScheduledVisit,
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

// ---- F4.17: fixed travel buffer between appointments at different physical places ------------

const CENTER: PhysicalLocation = { kind: "detailcenter" };
const addr = (street: string, postcode = "9000", city = "Gent"): PhysicalLocation => ({
  kind: "on_site",
  addressKey: serviceAddressKey({ street, postcode, city }),
});
const A = addr("Kerkstraat 1");
const B = addr("Molenweg 22");
const visit = (
  date: string,
  from: string,
  to: string,
  location: PhysicalLocation,
): ScheduledVisit => ({
  ...busy(date, from, to),
  location,
});
/** Start times of a day with the travel check: visits are also busy. */
const withTravel = (
  visits: ScheduledVisit[],
  location: PhysicalLocation,
  bufferMinutes: number | null,
  extra: Partial<typeof base> = {},
) =>
  times(
    dayAvailability({
      ...base,
      durationMinutes: 60,
      intervalMinutes: 30,
      ...extra,
      date: DAY,
      busy: [...visits, ...(extra.busy ?? [])],
      travel: { location, visits, bufferMinutes },
    }),
  );

describe("travel buffer (F4.17): which moves need it", () => {
  test("Detailcenter → Detailcenter needs no buffer", () => {
    assert.equal(requiredGapMinutes(CENTER, CENTER, 30), 0);
    const v = [visit(DAY, "09:00", "10:00", CENTER)];
    assert.ok(withTravel(v, CENTER, 30).includes("10:00"));
  });

  test("Detailcenter → on site needs the buffer", () => {
    assert.equal(requiredGapMinutes(CENTER, A, 30), 30);
    const v = [visit(DAY, "09:00", "10:00", CENTER)];
    const r = withTravel(v, A, 30);
    assert.ok(!r.includes("10:00"));
    assert.ok(r.includes("10:30"), "the brief's example: 10:30 is the first start");
  });

  test("on site → Detailcenter needs the buffer (both directions)", () => {
    assert.equal(requiredGapMinutes(A, CENTER, 30), 30);
    const v = [visit(DAY, "09:00", "10:00", A)];
    const r = withTravel(v, CENTER, 30);
    assert.ok(!r.includes("10:00"));
    assert.ok(r.includes("10:30"));
    // And before an appointment: a Detailcenter treatment must end 30 minutes before on site.
    const later = [visit(DAY, "12:00", "13:00", A)];
    const r2 = withTravel(later, CENTER, 30);
    assert.ok(!r2.includes("11:00"), "11:00–12:00 leaves no travel time");
    assert.ok(r2.includes("10:30"), "10:30–11:30 leaves exactly 30 minutes");
  });

  test("on-site address A → address B needs the buffer", () => {
    assert.equal(sameLocation(A, B), false);
    const v = [visit(DAY, "09:00", "10:00", A)];
    assert.deepEqual(withTravel(v, B, 30).slice(0, 1), ["10:30"]);
  });

  test("the same normalised on-site address needs no buffer", () => {
    assert.equal(sameLocation(A, addr("Kerkstraat 1")), true);
    const v = [visit(DAY, "09:00", "10:00", A)];
    assert.ok(withTravel(v, addr("Kerkstraat 1"), 30).includes("10:00"));
  });

  test("case, extra spaces and separators in the same structured address do not matter", () => {
    const key = serviceAddressKey({
      street: "Kerkstraat 1, bus 2",
      postcode: "9000",
      city: "Gent",
    });
    assert.equal(
      serviceAddressKey({ street: "  KERKSTRAAT   1 bus 2 ", postcode: " 9000", city: "GENT  " }),
      key,
    );
    assert.equal(
      serviceAddressKey({ street: "Kerkstraat 1. Bus 2", postcode: "9000", city: "gent" }),
      key,
    );
    assert.notEqual(
      serviceAddressKey({ street: "Kerkstraat 3 bus 2", postcode: "9000", city: "Gent" }),
      key,
      "another house number is another place",
    );
    assert.notEqual(
      serviceAddressKey({ street: "Kerkstraat 1 bus 2", postcode: "9050", city: "Gent" }),
      key,
    );
  });

  test("an incomplete address is conservatively another place, even compared with itself", () => {
    assert.equal(serviceAddressKey({ street: "Kerkstraat", postcode: "9000", city: "Gent" }), null);
    assert.equal(serviceAddressKey({ street: "Kerkstraat 1", postcode: "9000", city: "" }), null);
    assert.equal(serviceAddressKey({ street: "Kerkstraat 1", postcode: null, city: "Gent" }), null);
    assert.equal(serviceAddressKey({ street: null, postcode: "9000", city: "Gent" }), null);
    const unknown: PhysicalLocation = { kind: "on_site", addressKey: null };
    assert.equal(sameLocation(unknown, unknown), false);
    assert.equal(sameLocation(unknown, A), false);
    const v = [visit(DAY, "09:00", "10:00", unknown)];
    assert.ok(!withTravel(v, unknown, 30).includes("10:00"));
  });
});

describe("travel buffer (F4.17): the arithmetic rule", () => {
  test("previous end + buffer exactly equal to the next start is valid", () => {
    const v = [visit(DAY, "09:00", "10:00", A)];
    const candidate = visit(DAY, "10:30", "11:30", CENTER);
    assert.equal(travelProblem(candidate, v, 30), null);
  });

  test("one minute too little is invalid, on either side", () => {
    const v = [visit(DAY, "09:00", "10:00", A)];
    const early = visit(DAY, "10:29", "11:29", CENTER);
    assert.deepEqual(travelProblem(early, v, 30), {
      side: "before",
      gapMinutes: 29,
      requiredMinutes: 30,
    });
    const next = [visit(DAY, "12:00", "13:00", A)];
    const late = visit(DAY, "10:31", "11:31", CENTER);
    assert.deepEqual(travelProblem(late, next, 30), {
      side: "after",
      gapMinutes: 29,
      requiredMinutes: 30,
    });
  });

  test("a buffer of 0 lets different places follow each other directly", () => {
    assert.equal(isValidTravelBuffer(0), true);
    const v = [visit(DAY, "09:00", "10:00", A)];
    assert.ok(withTravel(v, B, 0).includes("10:00"));
    assert.ok(withTravel(v, CENTER, 0).includes("10:00"));
  });

  test("not configured (null): a move between places is never offered, and null is not 0", () => {
    const v = [visit(DAY, "09:00", "10:00", A)];
    const r = withTravel(v, CENTER, null);
    assert.equal(requiredGapMinutes(A, CENTER, null), null);
    assert.ok(!r.includes("10:00"), "not offered right after");
    assert.ok(!r.includes("13:30"), "nor 210 minutes later: a buffer of 240 could still be chosen");
    assert.ok(r.includes("14:00"), "240 minutes later fits every buffer the owner can choose");
    assert.ok(!r.includes("09:00"), "overlap");
    // Overnight: yesterday's on-site appointment never blocks today's first Detailcenter start.
    assert.equal(withTravel([visit("2027-03-02", "16:00", "17:00", A)], CENTER, null)[0], "09:00");
    // Without a neighbour no move is needed, so the Detailcenter keeps working.
    assert.equal(withTravel([], CENTER, null).length, 15);
    // Same place needs no buffer even when none is configured.
    assert.ok(withTravel([visit(DAY, "09:00", "10:00", CENTER)], CENTER, null).includes("10:00"));
  });

  test("no invented default: only whole multiples of 5 from 0 to 240 are a buffer", () => {
    for (const ok of [0, 5, 30, 240]) assert.equal(isValidTravelBuffer(ok), true, String(ok));
    for (const bad of [-5, 1, 7.5, 241, 245, Number.NaN])
      assert.equal(isValidTravelBuffer(bad), false, String(bad));
    // Omitting the travel input changes nothing (F4.16 behaviour); there is no hidden buffer.
    const plain = dayAvailability({
      ...base,
      durationMinutes: 60,
      intervalMinutes: 30,
      date: DAY,
      busy: [busy(DAY, "09:00", "10:00")],
    });
    assert.ok(times(plain).includes("10:00"));
  });
});

describe("travel buffer (F4.17): only directly consecutive appointments", () => {
  test("the brief's example: A 09–10, A 10–11, Detailcenter 11:30 — only 2 → 3 is a move", () => {
    const one = visit(DAY, "09:00", "10:00", A);
    const two = visit(DAY, "10:00", "11:00", addr("kerkstraat  1"));
    const three = visit(DAY, "11:30", "12:30", CENTER);
    assert.deepEqual(travelBufferConflicts([one, two, three], 30), []);
    assert.equal(travelBufferConflicts([one, two, three], 45).length, 1);
    const [c] = travelBufferConflicts([three, one, two], 45);
    assert.equal(c!.earlier, two, "sorted in time order; the earlier one is appointment 2");
    assert.equal(c!.missingMinutes, 15);
  });

  test("an appointment at the same place in between causes no extra buffer", () => {
    // A 09–10, (candidate A 10–11), Detailcenter 11:30: the candidate is checked against A and
    // the Detailcenter only; the first A appointment does not count against the Detailcenter.
    const v = [visit(DAY, "09:00", "10:00", A), visit(DAY, "11:30", "12:30", CENTER)];
    assert.equal(travelProblem(visit(DAY, "10:00", "11:00", A), v, 30), null);
    const { previous, next } = neighbours(busy(DAY, "10:00", "11:00"), v);
    assert.equal(previous, v[0]);
    assert.equal(next, v[1]);
  });

  test("a candidate placed between two appointments checks both new moves", () => {
    const v = [visit(DAY, "09:00", "10:00", A), visit(DAY, "13:00", "14:00", B)];
    // Detailcenter 10:30–12:30 leaves 30 before and 30 after.
    assert.equal(travelProblem(visit(DAY, "10:30", "12:30", CENTER), v, 30), null);
    assert.equal(travelProblem(visit(DAY, "10:30", "12:31", CENTER), v, 30)?.side, "after");
    assert.equal(travelProblem(visit(DAY, "10:29", "12:29", CENTER), v, 30)?.side, "before");
    // At address B itself, only the move from A counts.
    assert.equal(travelProblem(visit(DAY, "10:30", "13:00", B), v, 30), null);
    const offered = withTravel(v, CENTER, 30, { durationMinutes: 120 } as Partial<typeof base>);
    assert.ok(offered.includes("10:30"));
    assert.ok(!offered.includes("11:00"), "11:00–13:00 leaves no time to reach B");
  });

  test("candidates at the start and end of a work day need no travel from or to elsewhere", () => {
    // Nothing before the first or after the last appointment: no buffer at the day's edges.
    const r = withTravel([], A, 30, { workHours: allWeek("09:00", "17:00") });
    assert.equal(r[0], "09:00");
    assert.equal(r.at(-1), "16:00");
    // Yesterday's last on-site appointment is far away: no effect on today's first start.
    const yesterday = visit("2027-03-02", "16:00", "17:00", B);
    assert.equal(withTravel([yesterday], CENTER, 240)[0], "09:00");
  });

  test("a blocked period is no place: no travel time around it", () => {
    const block = busy(DAY, "10:00", "11:00");
    const r = withTravel([visit(DAY, "09:00", "10:00", CENTER)], CENTER, 60, { busy: [block] });
    assert.ok(r.includes("11:00"), "Detailcenter after a block in the Detailcenter");
    const r2 = withTravel([], A, 60, { busy: [block] });
    assert.ok(r2.includes("11:00"), "on site right after a block: the block is not a place");
  });

  test("slotProblem tells a taken slot from a travel shortfall", () => {
    const visits = [visit(DAY, "09:00", "10:00", A)];
    const input = {
      ...base,
      durationMinutes: 60,
      intervalMinutes: 30,
      busy: visits,
      travel: { location: CENTER, visits, bufferMinutes: 30 },
    };
    assert.equal(slotProblem(new Date(at(DAY, "09:30")), input), "unavailable");
    assert.equal(slotProblem(new Date(at(DAY, "10:00")), input), "travel_buffer");
    assert.equal(slotProblem(new Date(at(DAY, "10:30")), input), null);
    assert.equal(isAvailableStart(new Date(at(DAY, "10:00")), input), false);
  });
});

describe("travel buffer (F4.17): Europe/Brussels and clock changes", () => {
  test("the buffer is real time in the business time zone", () => {
    // 10:00 local in winter is 09:00 UTC; the next start is 10:30 local, 09:30 UTC.
    const v = [visit(DAY, "09:00", "10:00", A)];
    const day = dayAvailability({
      ...base,
      date: DAY,
      durationMinutes: 60,
      intervalMinutes: 30,
      busy: v,
      travel: { location: CENTER, visits: v, bufferMinutes: 30 },
    });
    const first = day.slots.find((s) => s.time >= "10:00")!;
    assert.equal(first.time, "10:30");
    assert.equal(first.startAt, "2027-03-03T09:30:00.000Z");
  });

  test("summer time starts: a night across the skipped hour counts real minutes", () => {
    // 29 March 2026: local 02:00–03:00 does not exist. An appointment ending 01:45 local (00:45
    // UTC) plus a 30-minute buffer ends at 01:15 UTC = 03:15 local; local 03:00 (01:00 UTC) is
    // only 15 real minutes later, although the wall clock shows 75.
    const day = "2026-03-29";
    const v = [visit(day, "01:00", "01:45", A)];
    const r = dayAvailability({
      ...base,
      date: day,
      workHours: allWeek("01:00", "06:00"),
      durationMinutes: 30,
      intervalMinutes: 15,
      busy: v,
      travel: { location: CENTER, visits: v, bufferMinutes: 30 },
    });
    assert.ok(!times(r).includes("03:00"), "03:00 local is only 15 real minutes after 01:45");
    assert.equal(
      times(r).find((x) => x > "01:45"),
      "03:15",
    );
  });

  test("summer time ends: the repeated hour makes a local gap longer in real time", () => {
    // 25 October 2026: an appointment ending 02:30 (first occurrence, 00:30 UTC). Local 03:00 is
    // 02:00 UTC, 90 real minutes later: a 60-minute buffer is met.
    const day = "2026-10-25";
    const v = [visit(day, "01:30", "02:30", A)];
    const r = dayAvailability({
      ...base,
      date: day,
      workHours: allWeek("01:00", "06:00"),
      durationMinutes: 30,
      intervalMinutes: 30,
      busy: v,
      travel: { location: CENTER, visits: v, bufferMinutes: 60 },
    });
    assert.ok(times(r).includes("03:00"));
  });
});
