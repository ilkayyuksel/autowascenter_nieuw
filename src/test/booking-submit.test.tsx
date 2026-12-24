import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Booking } from "@/components/autowas/booking";
import { storedNotice } from "@/lib/public-api";
import { WithSite } from "./site-fixtures";
import {
  availabilityData,
  availabilityResponse,
  availabilityBodies,
  isAvailabilityUrl,
  pickSlot,
  SLOT_0900,
  SLOT_1330,
  SLOT_DAY,
} from "./availability-fixtures";
import type { Availability } from "@/lib/availability";

/** F4.5: sending the detailing wizard to POST /api/v1/booking-requests. */
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const next = () => click(/^Verder/);

async function completeRequest() {
  const rootRoute = createRootRoute({
    component: () => (
      <WithSite>
        <Booking />
      </WithSite>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
  await screen.findByRole("heading", { name: "Waar mogen we je wagen verzorgen?" });
  click(/In ons detailcenter/);
  next();
  click(/SUV \/ crossover/);
  next();
  click(/Diep clean interieur/);
  next();
  await pickSlot("09:00");
  next();
  fireEvent.change(screen.getByLabelText("Voornaam"), { target: { value: "Alex" } });
  fireEvent.change(screen.getByLabelText("Familienaam"), { target: { value: "Voorbeeld" } });
  fireEvent.change(screen.getByLabelText("E-mailadres"), { target: { value: "alex@example.be" } });
  fireEvent.change(screen.getByLabelText("Telefoonnummer"), {
    target: { value: "0470 00 00 00" },
  });
  next();
  expect(screen.getByRole("heading", { name: "Controleer je aanvraag." })).toBeInTheDocument();
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
let answers: (() => Promise<Response>)[];
/** What GET /availability answers now (tests change it to simulate a slot taken meanwhile). */
let currentAvailability: Availability;
const availability = () => availabilityResponse(currentAvailability);
let fetchMock: ReturnType<typeof vi.fn>;
const bookingCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/booking-requests")) as [
    string,
    RequestInit,
  ][];
const sentBody = (index: number) => JSON.parse(String(bookingCalls()[index]![1].body));
const sentKey = (index: number) =>
  (bookingCalls()[index]![1].headers as Record<string, string>)["idempotency-key"];
const sendButton = () =>
  screen.getByRole("button", { name: /Aanvraag versturen|Bezig met versturen/ });

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => {
  sessionStorage.clear();
  answers = [];
  currentAvailability = availabilityData();
  fetchMock = vi.fn(async (url: string) => {
    if (isAvailabilityUrl(url)) return availability();
    if (String(url).endsWith("/form-tokens")) return json(201, { data: { formToken: "tok" } });
    const answer = answers.shift();
    return answer ? answer() : json(201, { data: { reference: "AF-2027-00001" } });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Detailcenter, SUV, interior: up to the "Moment" step. */
async function toMoment() {
  const rootRoute = createRootRoute({
    component: () => (
      <WithSite>
        <Booking />
      </WithSite>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
  await screen.findByRole("heading", { name: "Waar mogen we je wagen verzorgen?" });
  click(/In ons detailcenter/);
  next();
  click(/SUV \/ crossover/);
  next();
  click(/Diep clean interieur/);
  next();
  await screen.findByRole("heading", { name: "Kies een datum en startuur." });
}

// Full six-step flows through the real router; under a parallel suite run they can pass 5 s.
describe("booking wizard → API", { timeout: 20_000 }, () => {
  it("on 409 PRICE_CHANGED shows the server price and resends only after explicit agreement", async () => {
    answers.push(async () =>
      json(409, {
        error: {
          code: "PRICE_CHANGED",
          message: "De prijs is gewijzigd.",
          expectedTotalCents: 17900,
          quote: { priceKind: "exact", totalCents: 18900, travelFeeCents: 0, lines: [] },
        },
      }),
    );
    await completeRequest();
    await act(async () => click(/Aanvraag versturen/));
    const notice = await screen.findByTestId("price-changed");
    expect(notice).toHaveTextContent("€ 189");
    expect(notice).toHaveTextContent("nog niet verstuurd");
    expect(screen.queryByTestId("booking-sent")).toBeNull();
    expect(bookingCalls()).toHaveLength(1);
    expect(sentBody(0).expectedTotalCents).toBe(17900);
    // No automatic resend, and sending again is blocked until the customer agrees.
    expect(sendButton()).toBeDisabled();

    fireEvent.click(within(notice).getByRole("button", { name: /akkoord/i }));
    expect(sendButton()).toBeEnabled();
    await act(async () => click(/Aanvraag versturen/));
    const sent = await screen.findByTestId("booking-sent");
    expect(sent).toHaveTextContent("AF-2027-00001");
    // F4.14: stored, not "a mail was sent".
    expect(within(sent).getByTestId("stored-reference")).toHaveTextContent(storedNotice);
    expect(sent).not.toHaveTextContent(/ontvangstbevestiging per e-mail|mail is verstuurd|SMTP/i);
    expect(bookingCalls()).toHaveLength(2);
    expect(sentBody(1).expectedTotalCents).toBe(18900);
  });

  it("shows no success when the API is unreachable, and retries with the same Idempotency-Key", async () => {
    answers.push(async () => Promise.reject(new TypeError("Failed to fetch")));
    await completeRequest();
    await act(async () => click(/Aanvraag versturen/));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("niet verstuurd");
    expect(alert).toHaveTextContent("niet opgeslagen");
    expect(screen.queryByTestId("booking-sent")).toBeNull();
    expect(screen.getByRole("heading", { name: "Controleer je aanvraag." })).toBeInTheDocument();

    await act(async () => click(/Aanvraag versturen/));
    expect(await screen.findByTestId("booking-sent")).toBeInTheDocument();
    expect(sentKey(1)).toBe(sentKey(0));
  });

  it("treats a server error as not stored", async () => {
    answers.push(async () => json(500, { error: { code: "INTERNAL", message: "smtp down" } }));
    await completeRequest();
    await act(async () => click(/Aanvraag versturen/));
    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent("smtp");
    expect(screen.queryByTestId("booking-sent")).toBeNull();
  });

  it("sends once on a double click", async () => {
    let release!: () => void;
    answers.push(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(json(201, { data: { reference: "AF-2027-00002" } }));
        }),
    );
    await completeRequest();
    await act(async () => {
      fireEvent.click(sendButton());
      fireEvent.click(sendButton());
    });
    expect(sendButton()).toBeDisabled();
    expect(sendButton()).toHaveTextContent("Bezig met versturen");
    await act(async () => release());
    expect(await screen.findByTestId("booking-sent")).toHaveTextContent("AF-2027-00002");
    expect(bookingCalls()).toHaveLength(1);
  });

  it("shows the server's field messages on 400", async () => {
    answers.push(async () =>
      json(400, {
        error: {
          code: "VALIDATION_ERROR",
          message: "Controleer de ingevulde gegevens.",
          fields: { "customer.phone": "Kies een ander nummer." },
        },
      }),
    );
    await completeRequest();
    await act(async () => click(/Aanvraag versturen/));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Kies een ander nummer.");
    expect(screen.queryByTestId("booking-sent")).toBeNull();
  });
});

// F4.16: real start times only, from the API.
describe("booking wizard: date and start time", { timeout: 20_000 }, () => {
  const availabilityCalls = () => availabilityBodies(fetchMock.mock.calls as unknown[][]);

  it("loads the dates and shows the start times of the chosen date", async () => {
    await toMoment();
    const picker = await screen.findByTestId("slot-picker");
    expect(picker).toHaveTextContent("Behandelingsduur: 120 minuten");
    expect(availabilityCalls()[0]).toMatchObject({
      services: ["interior"],
      vehicle: "suv",
      location: "detailcenter",
    });
    expect(availabilityCalls()[0]).not.toHaveProperty("address");
    expect(screen.queryByTestId("slot-times")).toBeNull();
    expect(picker.querySelector(".aw-bk-date")).toHaveTextContent("2 starturen");
    await pickSlot("13:30");
    const times = screen.getByTestId("slot-times");
    expect(
      within(times)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["09:00 tot 11:00", "13:30 tot 15:30"]);
    expect(within(times).getByRole("button", { name: /^13:30/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("no free start time: says so, offers nothing to pick, and cannot continue", async () => {
    currentAvailability = availabilityData({ dates: [] });
    await toMoment();
    expect(await screen.findByTestId("no-slots")).toHaveTextContent("geen enkel startuur vrij");
    expect(screen.queryByTestId("slot-times")).toBeNull();
    next();
    expect(
      await screen.findByText("Kies een datum en een beschikbaar startuur."),
    ).toBeInTheDocument();
  });

  it("a missing treatment duration: a clear status instead of hours", async () => {
    currentAvailability = availabilityData({
      status: "duration_not_configured",
      message: "Voor deze behandeling is de behandelingsduur nog niet ingesteld.",
      durationMinutes: null,
      dates: [],
      missingServices: ["interior"],
    });
    await toMoment();
    const status = await screen.findByTestId("planning-unavailable");
    expect(status).toHaveTextContent("nog niet mogelijk");
    expect(status).toHaveTextContent("behandelingsduur nog niet ingesteld");
    expect(screen.queryByRole("button", { name: /^\d{2}:\d{2}/ })).toBeNull();
  });

  it("the API is unreachable: an error, no invented hours, and a retry", async () => {
    let down = true;
    fetchMock.mockImplementation(async (url: string) => {
      if (isAvailabilityUrl(url)) {
        if (down) throw new TypeError("offline");
        return availability();
      }
      return json(201, { data: { formToken: "tok" } });
    });
    await toMoment();
    const error = await screen.findByTestId("availability-error");
    expect(error).toHaveTextContent("konden niet geladen worden");
    expect(error).toHaveTextContent("blijven bewaard");
    expect(screen.queryByRole("button", { name: /^\d{2}:\d{2}/ })).toBeNull();
    down = false;
    await act(async () => click(/Opnieuw proberen/));
    expect(await screen.findByTestId("slot-picker")).toBeInTheDocument();
  });

  it("a changed treatment drops the chosen start time and asks the API again", async () => {
    await toMoment();
    await pickSlot("09:00");
    click(/^Terug/);
    click(/Diep clean exterieur/);
    next();
    await screen.findByTestId("slot-picker");
    expect(screen.queryByTestId("slot-times")).toBeNull();
    expect(availabilityCalls().at(-1)).toMatchObject({ services: ["exterior", "interior"] });
    next();
    expect(
      await screen.findByText("Kies een datum en een beschikbaar startuur."),
    ).toBeInTheDocument();
  });

  it("a start time the API no longer offers is dropped with a notice", async () => {
    await toMoment();
    await pickSlot("09:00");
    next();
    // Meanwhile 09:00 was taken; coming back to the step loads the current answer.
    currentAvailability = availabilityData({
      dates: [{ date: SLOT_DAY, slots: [{ startAt: SLOT_1330, time: "13:30" }] }],
    });
    click(/^Terug/);
    expect(await screen.findByTestId("slot-notice")).toHaveTextContent("niet meer beschikbaar");
    const times = await screen.findByTestId("slot-times");
    expect(within(times).queryByRole("button", { name: /^09:00/ })).toBeNull();
  });

  it("409 SLOT_UNAVAILABLE: nothing stored, new start times loaded, data kept, a new choice sends", async () => {
    answers.push(async () =>
      json(409, {
        error: {
          code: "SLOT_UNAVAILABLE",
          message:
            "Dit tijdstip is net niet meer beschikbaar. Kies een ander startuur; je gegevens blijven bewaard.",
        },
      }),
    );
    await completeRequest();
    currentAvailability = availabilityData({
      dates: [{ date: SLOT_DAY, slots: [{ startAt: SLOT_1330, time: "13:30" }] }],
    });
    const before = availabilityCalls().length;
    await act(async () => click(/Aanvraag versturen/));
    expect(
      await screen.findByRole("heading", { name: "Kies een datum en startuur." }),
    ).toBeInTheDocument();
    expect(await screen.findByTestId("slot-notice")).toHaveTextContent("niet meer beschikbaar");
    expect(screen.queryByTestId("booking-sent")).toBeNull();
    expect(availabilityCalls().length).toBeGreaterThan(before);
    expect(sentBody(0).slot).toEqual({ startAt: SLOT_0900 });

    await pickSlot("13:30");
    next();
    expect(screen.getByLabelText("Voornaam")).toHaveValue("Alex");
    expect(screen.getByLabelText("Telefoonnummer")).toHaveValue("0470 00 00 00");
    next();
    await act(async () => click(/Aanvraag versturen/));
    expect(await screen.findByTestId("booking-sent")).toBeInTheDocument();
    expect(bookingCalls()).toHaveLength(2);
    expect(sentBody(1).slot).toEqual({ startAt: SLOT_1330 });
  });
});

describe("booking wizard: travel buffer (F4.17)", { timeout: 20_000 }, () => {
  const availabilityCalls = () => availabilityBodies(fetchMock.mock.calls as unknown[][]);

  it("409 TRAVEL_BUFFER_CONFLICT: like a taken slot — notice, fresh start times, data kept", async () => {
    answers.push(async () =>
      json(409, {
        error: {
          code: "TRAVEL_BUFFER_CONFLICT",
          message:
            "Dit tijdstip is net niet meer beschikbaar. Kies een ander startuur; je gegevens blijven bewaard.",
        },
      }),
    );
    await completeRequest();
    // Meanwhile the owner set a travel buffer: the API no longer offers 09:00.
    currentAvailability = availabilityData({
      dates: [{ date: SLOT_DAY, slots: [{ startAt: SLOT_1330, time: "13:30" }] }],
    });
    const before = availabilityCalls().length;
    await act(async () => click(/Aanvraag versturen/));
    expect(
      await screen.findByRole("heading", { name: "Kies een datum en startuur." }),
    ).toBeInTheDocument();
    expect(await screen.findByTestId("slot-notice")).toHaveTextContent("niet meer beschikbaar");
    expect(screen.queryByTestId("booking-sent")).toBeNull();
    expect(availabilityCalls().length).toBeGreaterThan(before);
    const times = await screen.findByTestId("slot-times").catch(() => null);
    if (times) expect(within(times).queryByRole("button", { name: /^09:00/ })).toBeNull();
    await pickSlot("13:30");
    next();
    expect(screen.getByLabelText("Voornaam")).toHaveValue("Alex");
    next();
    await act(async () => click(/Aanvraag versturen/));
    expect(await screen.findByTestId("booking-sent")).toBeInTheDocument();
    expect(sentBody(1).slot).toEqual({ startAt: SLOT_1330 });
  });

  it("after a buffer change the next answer counts: an old start time is never kept", async () => {
    await toMoment();
    await pickSlot("09:00");
    next();
    currentAvailability = availabilityData({
      dates: [{ date: SLOT_DAY, slots: [{ startAt: SLOT_1330, time: "13:30" }] }],
    });
    const before = availabilityCalls().length;
    click(/^Terug/);
    expect(await screen.findByTestId("slot-notice")).toHaveTextContent("niet meer beschikbaar");
    expect(availabilityCalls().length).toBeGreaterThan(before);
    const times = await screen.findByTestId("slot-times");
    expect(within(times).queryByRole("button", { name: /^09:00/ })).toBeNull();
    expect(within(times).getByRole("button", { name: /^13:30/ })).toBeInTheDocument();
  });

  it("travel buffer not configured: the API's notice, no start times, nothing invented", async () => {
    currentAvailability = availabilityData({
      status: "travel_buffer_not_configured",
      message:
        "Online een tijdstip op locatie kiezen is nog niet mogelijk: de planning is nog niet volledig ingesteld. Kies het Detailcenter of neem contact met ons op.",
      dates: [],
    });
    await toMoment();
    const notice = await screen.findByTestId("planning-unavailable");
    expect(notice).toHaveTextContent("de planning is nog niet volledig ingesteld");
    expect(screen.queryByTestId("slot-picker")).toBeNull();
    expect(document.querySelector(".aw-bk-date")).toBeNull();
    expect(screen.queryByTestId("slot-times")).toBeNull();
    // Without a start time the customer cannot continue to the contact step.
    next();
    expect(
      screen.getByRole("heading", { name: "Kies een datum en startuur." }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Hoe bereiken we je?" })).toBeNull();
  });

  it("the Detailcenter keeps its start times when the API offers them (no buffer needed)", async () => {
    await toMoment();
    expect(availabilityCalls().at(-1)).toMatchObject({ location: "detailcenter" });
    expect(availabilityCalls().at(-1)).not.toHaveProperty("postcode");
    await pickSlot("09:00");
    expect(screen.getByTestId("slot-times")).toBeInTheDocument();
  });
});
