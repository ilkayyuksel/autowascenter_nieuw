/**
 * F4.16 test stand-in for the availability API: answers exactly like the real endpoint, so
 * the wizard tests can choose a date and start time. These start times are fixtures of the
 * tests, never shown on the real website (which only shows what the API calculated).
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { zonedTimeToUtc } from "../../packages/domain/src/availability.ts";
import type { Availability } from "@/lib/availability";

/** Local calendar date `days` from today (YYYY-MM-DD). */
export function futureDay(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** ISO UTC moment of a Brussels wall-clock time. */
export function brussels(date: string, time: string) {
  const [h, m] = time.split(":").map(Number);
  return new Date(zonedTimeToUtc(date, (h ?? 0) * 60 + (m ?? 0), "Europe/Brussels")!).toISOString();
}

export const SLOT_DAY = futureDay(5);
export const SLOT_0900 = brussels(SLOT_DAY, "09:00");
export const SLOT_1330 = brussels(SLOT_DAY, "13:30");

export function availabilityData(overrides: Partial<Availability> = {}): Availability {
  return {
    status: "available",
    message: null,
    timezone: "Europe/Brussels",
    durationMinutes: 120,
    slotIntervalMinutes: 30,
    missingServices: [],
    from: futureDay(0),
    to: futureDay(27),
    latestDate: futureDay(365),
    dates: [
      {
        date: SLOT_DAY,
        slots: [
          { startAt: SLOT_0900, time: "09:00" },
          { startAt: SLOT_1330, time: "13:30" },
        ],
      },
    ],
    ...overrides,
  };
}

/** F4.17: the wizard asks POST /api/v1/availability (the address travels in the body). */
export const isAvailabilityUrl = (url: unknown) =>
  /\/api\/v1\/availability(\?|$)/.test(String(url));

/** The JSON body of each availability request a fetch mock received, in order. */
export const availabilityBodies = (calls: unknown[][]) =>
  calls
    .filter(([url]) => isAvailabilityUrl(url))
    .map(
      ([, init]) =>
        JSON.parse(String((init as RequestInit | undefined)?.body ?? "{}")) as Record<
          string,
          unknown
        >,
    );

export const availabilityResponse = (data: Availability = availabilityData()) =>
  new Response(JSON.stringify({ data }), { status: 200 });

/** On the "Moment" step: choose the fixture day and a start time ("09:00" by default). */
export async function pickSlot(time = "09:00") {
  const picker = await screen.findByTestId("slot-picker");
  await act(async () => {
    fireEvent.click(
      within(picker)
        .getAllByRole("button")
        .find((b) => b.classList.contains("aw-bk-date"))!,
    );
  });
  const times = await screen.findByTestId("slot-times");
  await act(async () => {
    fireEvent.click(within(times).getByRole("button", { name: new RegExp(`^${time}`) }));
  });
}
