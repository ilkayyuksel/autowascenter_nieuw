import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Booking } from "@/components/autowas/booking";
import { WithSite } from "./site-fixtures";
import type { BookingCustomer } from "@/lib/demo-validation";
import {
  availabilityResponse,
  availabilityBodies,
  isAvailabilityUrl,
  pickSlot,
  SLOT_0900,
  SLOT_DAY,
} from "./availability-fixtures";

async function renderWizard(customer?: Partial<BookingCustomer>) {
  const rootRoute = createRootRoute({
    component: () => (
      <WithSite>
        <Booking customer={customer} />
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
  return screen.findByRole("heading", { name: "Waar mogen we je wagen verzorgen?" });
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const next = () => click(/^Verder/);
const total = () => screen.getByTestId("booking-total");

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
// F4.5: the wizard sends to the API. A stand-in answers like the real endpoints.
let fetchMock: ReturnType<typeof vi.fn>;
const bookingCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/v1/booking-requests")) as [
    string,
    RequestInit,
  ][];
beforeEach(() => {
  sessionStorage.clear();
  fetchMock = vi.fn(async (url: string) =>
    isAvailabilityUrl(url)
      ? availabilityResponse()
      : String(url).endsWith("/form-tokens")
        ? new Response(JSON.stringify({ data: { formToken: "signed-token" } }), { status: 201 })
        : new Response(
            JSON.stringify({ data: { reference: "AF-2027-00042", status: "requested" } }),
            {
              status: 201,
            },
          ),
  );
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());
afterEach(cleanup);

// Full six-step flows through the real router; under a parallel suite run they can pass 5 s.
describe("booking wizard UI", { timeout: 20_000 }, () => {
  it("shows errors instead of continuing when a step is incomplete", async () => {
    await renderWizard();
    next();
    expect(await screen.findByText("Kies waar de behandeling plaatsvindt.")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Waar mogen we je wagen verzorgen?" }),
    ).toBeInTheDocument();
  });

  it("completes a Detailcenter request and sends it to the API without claiming an appointment", async () => {
    await renderWizard();
    click(/In ons detailcenter/);
    next();
    click(/SUV \/ crossover/);
    next();
    click(/Diep clean interieur/);
    expect(within(total()).getByText("€ 179")).toBeInTheDocument();
    click(/1 stap polijsten\b(?! \+)/);
    expect(within(total()).getByText("Vanaf € 478")).toBeInTheDocument();
    next();

    // F4.16: only the start times the API answered; nothing is chosen until the customer does.
    expect(screen.getByText(/pas een/)).toHaveTextContent("bevestigde afspraak");
    next();
    expect(
      await screen.findByText("Kies een datum en een beschikbaar startuur."),
    ).toBeInTheDocument();
    await pickSlot("09:00");
    next();

    fireEvent.change(screen.getByLabelText("Voornaam"), { target: { value: "Alex" } });
    fireEvent.change(screen.getByLabelText("Familienaam"), { target: { value: "Voorbeeld" } });
    fireEvent.change(screen.getByLabelText("E-mailadres"), {
      target: { value: "alex@example.be" },
    });
    fireEvent.change(screen.getByLabelText("Telefoonnummer"), {
      target: { value: "0470 00 00 00" },
    });
    next();

    expect(screen.getByRole("heading", { name: "Controleer je aanvraag." })).toBeInTheDocument();
    expect(screen.getByText(/Detailcenter · Raapstraat 34/)).toBeInTheDocument();
    expect(screen.getByText(/09:00–11:00 \(nog niet bevestigd\)/)).toBeInTheDocument();
    expect(screen.getByText(/ligt pas\s+vast na onze bevestiging/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /e-mail|WhatsApp/ })).toBeNull();
    click(/Aanvraag versturen/);

    const sent = await screen.findByTestId("booking-sent");
    expect(sent).toHaveTextContent("Je afspraak is nog niet definitief bevestigd");
    expect(sent).toHaveTextContent("gekozen tijdstip voor je gereserveerd");
    expect(sent).toHaveTextContent("AF-2027-00042");
    const calls = bookingCalls();
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0]!;
    expect(url).toBe("/api/v1/booking-requests");
    const headers = init.headers as Record<string, string>;
    expect(headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      location: "detailcenter",
      coveredGarage: null,
      vehicle: { category: "suv" },
      slot: { startAt: SLOT_0900 },
      customer: {
        firstName: "Alex",
        lastName: "Voorbeeld",
        email: "alex@example.be",
        phone: "0470 00 00 00",
      },
      expectedTotalCents: 47800,
      website: "",
      formToken: "signed-token",
    });
    expect(body.services).toEqual(["interior", "polish-1"]);
    expect(body).not.toHaveProperty("address");
    expect(body).not.toHaveProperty("preference");
    expect(document.body.textContent).not.toMatch(/afspraak is bevestigd|geboekt/i);
    expect(sessionStorage.getItem("autowas-booking-request") ?? "").not.toContain(
      "alex@example.be",
    );
  });

  it("applies the travel zone on location and enforces the minimum and coating rules", async () => {
    await renderWizard();
    click(/Bij jou op locatie/);
    fireEvent.change(screen.getByLabelText("Postcode"), { target: { value: "2000" } });
    expect(screen.getByText(/valt in zone/)).toHaveTextContent("+ € 30 verplaatsing");
    // F4.17: the service address helps the server compare places (fictitious test address).
    fireEvent.change(screen.getByLabelText(/Straat en huisnummer/), {
      target: { value: "Teststraat 1" },
    });
    fireEvent.change(screen.getByLabelText(/Gemeente/), { target: { value: "Antwerpen" } });
    next();
    click(/Stadswagen \/ compact/);
    next();

    expect(screen.getByRole("button", { name: /Zetels dieptereiniging/ })).toBeDisabled();
    click(/Diep clean exterieur/);
    expect(screen.getByText(/Nog € 61 aan behandelingen nodig/)).toBeInTheDocument();
    next();
    expect(screen.getByRole("alert")).toHaveTextContent("Minimumopdracht op locatie");

    click("Nee");
    expect(screen.getByRole("button", { name: /Velgen coating/ })).toBeDisabled();
    click("Ja, die is er");
    click(/Velgen coating/);
    expect(within(total()).getByText("€ 394")).toBeInTheDocument();
    next();
    expect(
      screen.getByRole("heading", { name: "Kies een datum en startuur." }),
    ).toBeInTheDocument();
    // On location the postcode and garage answer go to the availability API as well.
    await screen.findByTestId("slot-picker");
    const asked = availabilityBodies(fetchMock.mock.calls as unknown[][])[0]!;
    expect(asked).toMatchObject({
      location: "on_site",
      postcode: "2000",
      coveredGarage: true,
      vehicle: "compact",
    });
    expect(asked["address"]).toEqual({ street: "Teststraat 1", city: "Antwerpen" });
    // F4.17: POST, and nothing about the address in a URL.
    const urls = fetchMock.mock.calls.map(([url]) => String(url)).filter(isAvailabilityUrl);
    expect(urls.every((url) => url.endsWith("/api/v1/availability"))).toBe(true);
    expect(urls.some((url) => url.includes("Teststraat"))).toBe(false);
    expect(fetchMock.mock.calls.find(([url]) => isAvailabilityUrl(url))![1]?.method).toBe("POST");
  });

  it("prefills contact details from a signed-in profile", async () => {
    await renderWizard({ firstName: "Robin", email: "robin@example.be" });
    click(/In ons detailcenter/);
    next();
    click(/Stadswagen/);
    next();
    click(/Diep clean interieur/);
    next();
    await pickSlot("13:30");
    next();
    expect(screen.getByLabelText("Voornaam")).toHaveValue("Robin");
    expect(screen.getByLabelText("E-mailadres")).toHaveValue("robin@example.be");
  });
});
