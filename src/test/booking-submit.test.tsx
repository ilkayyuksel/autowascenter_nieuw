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

/** F4.5: sending the detailing wizard to POST /api/v1/booking-requests. */
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const next = () => click(/^Verder/);

function futureDate(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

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
  fireEvent.change(screen.getByLabelText("Voorkeursdatum"), { target: { value: futureDate(6) } });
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
  fetchMock = vi.fn(async (url: string) => {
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
          code: "DATE_CLOSED",
          message: "Op deze dag werken we niet.",
          fields: { "preference.date": "Kies een andere datum." },
        },
      }),
    );
    await completeRequest();
    await act(async () => click(/Aanvraag versturen/));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Kies een andere datum.");
    expect(screen.queryByTestId("booking-sent")).toBeNull();
  });
});
