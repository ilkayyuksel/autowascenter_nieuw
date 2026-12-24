import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Companies, Contact, Gift } from "@/components/autowas/commercial";
import {
  bookingPayload,
  expectedTotalCents,
  storedNotice,
  submitPublicForm,
} from "@/lib/public-api";
import { emptyDraft } from "@/lib/booking-request";
import { demoBooking } from "@/lib/demo-catalog";

const { bookingQuote } = demoBooking;

/** F4.5: contact, business quote and gift card forms send to the API. */
async function renderPage(Page: ComponentType) {
  const rootRoute = createRootRoute({ component: () => <Page /> });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
let answers: (() => Promise<Response>)[];
let fetchMock: ReturnType<typeof vi.fn>;
const calls = (path: string) =>
  fetchMock.mock.calls.filter(([url]) => String(url).endsWith(path)) as [string, RequestInit][];
const body = (path: string, index = 0) => JSON.parse(String(calls(path)[index]![1].body));
const key = (path: string, index: number) =>
  (calls(path)[index]![1].headers as Record<string, string>)["idempotency-key"];
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = (name: RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

beforeEach(() => {
  answers = [];
  fetchMock = vi.fn(async (url: string) => {
    if (String(url).endsWith("/form-tokens")) return json(201, { data: { formToken: "tok" } });
    const answer = answers.shift();
    return answer ? answer() : json(201, { data: { reference: "AV-2027-00007" } });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function fillContact() {
  type("Naam", "Sam Voorbeeld");
  type("E-mail", "sam@example.be");
  type("Onderwerp", "Vraag over polijsten");
  type("Bericht", "Hoe lang duurt het?");
}

describe("contact form", () => {
  it("requests a form token when shown and sends the validated fields with it", async () => {
    await renderPage(Contact);
    expect(calls("/api/v1/form-tokens")).toHaveLength(1);
    expect(JSON.parse(String(calls("/api/v1/form-tokens")[0]![1].body))).toEqual({
      form: "contact",
    });
    fillContact();
    await submit(/Bericht versturen/);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Wij hebben je bericht goed ontvangen en nemen contact met je op.",
    );
    expect(screen.getByRole("status")).toHaveTextContent("AV-2027-00007");
    // F4.14: the API confirms storage, not delivery of a mail (the outbox may still be retrying).
    expect(screen.getByTestId("stored-reference")).toHaveTextContent(storedNotice);
    expect(screen.getByRole("status")).not.toHaveTextContent(
      /ontvangstbevestiging per e-mail|mail is verstuurd|SMTP/i,
    );
    expect(body("/enquiries/contact")).toEqual({
      name: "Sam Voorbeeld",
      email: "sam@example.be",
      phone: "",
      subject: "Vraag over polijsten",
      message: "Hoe lang duurt het?",
      website: "",
      formToken: "tok",
    });
    expect((screen.getByLabelText("Naam") as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("link", { name: /Verstuur via/ })).toBeNull();
  });

  it("validates in the browser first and sends nothing when invalid", async () => {
    await renderPage(Contact);
    await submit(/Bericht versturen/);
    expect(screen.getAllByText("Vul dit veld in.").length).toBeGreaterThan(0);
    expect(calls("/enquiries/contact")).toHaveLength(0);
  });

  it("shows an error and no success when the API is down; the retry reuses the key", async () => {
    answers.push(async () => Promise.reject(new TypeError("Failed to fetch")));
    await renderPage(Contact);
    fillContact();
    await submit(/Bericht versturen/);
    expect(await screen.findByRole("alert")).toHaveTextContent("niet opgeslagen");
    expect(screen.queryByText(/goed ontvangen/)).toBeNull();
    await submit(/Bericht versturen/);
    expect(await screen.findByRole("status")).toHaveTextContent("goed ontvangen");
    expect(key("/enquiries/contact", 1)).toBe(key("/enquiries/contact", 0));
  });

  it("uses a new key after a stored request (a second message is a new request)", async () => {
    await renderPage(Contact);
    fillContact();
    await submit(/Bericht versturen/);
    await screen.findByRole("status");
    fillContact();
    await submit(/Bericht versturen/);
    expect(key("/enquiries/contact", 1)).not.toBe(key("/enquiries/contact", 0));
  });

  it("shows the server's field errors on 400", async () => {
    answers.push(async () =>
      json(400, {
        error: {
          code: "VALIDATION_ERROR",
          message: "Controleer de ingevulde gegevens.",
          fields: { email: "Vul een geldig e-mailadres in." },
        },
      }),
    );
    await renderPage(Contact);
    fillContact();
    await submit(/Bericht versturen/);
    expect(await screen.findByText("Vul een geldig e-mailadres in.")).toBeInTheDocument();
    expect(document.querySelector('input[name="email"]')).toHaveAttribute("aria-invalid", "true");
  });

  it("asks to wait on a failed form-timing check and fetches a fresh token", async () => {
    answers.push(async () => json(422, { error: { code: "FORM_CHECK_FAILED", message: "x" } }));
    await renderPage(Contact);
    fillContact();
    await submit(/Bericht versturen/);
    expect(await screen.findByRole("alert")).toHaveTextContent("Wacht enkele seconden");
    expect(calls("/api/v1/form-tokens").length).toBeGreaterThanOrEqual(2);
  });

  it("has a hidden honeypot that people and screen readers do not see", async () => {
    await renderPage(Contact);
    const trap = document.querySelector<HTMLInputElement>('input[name="website"]')!;
    expect(trap.tabIndex).toBe(-1);
    expect(trap.closest("[aria-hidden='true']")).not.toBeNull();
  });
});

describe("business quote form", () => {
  it("sends every existing field without new required ones", async () => {
    await renderPage(Companies);
    type("Bedrijfsnaam", "Voorbeeld BV");
    type("Contactpersoon", "Kim Voorbeeld");
    type("E-mail", "kim@example.be");
    type("Telefoon", "0470 11 22 33");
    type("Aantal voertuigen", "12");
    type("Type voertuigen", "Bestelwagens");
    fireEvent.click(screen.getByLabelText("Maandelijkse serviceformule"));
    await submit(/Offerteaanvraag versturen/);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Wij hebben je offerteaanvraag ontvangen en bekijken je aanvraag.",
    );
    expect(body("/enquiries/business-quote")).toEqual({
      company: "Voorbeeld BV",
      contact: "Kim Voorbeeld",
      email: "kim@example.be",
      phone: "0470 11 22 33",
      count: 12,
      vehicle: "Bestelwagens",
      services: ["Maandelijkse serviceformule"],
      frequency: "Eenmalig",
      information: "",
      website: "",
      formToken: "tok",
    });
  });
});

describe("gift card form", () => {
  it("sends a request in cents and never claims a paid gift card", async () => {
    await renderPage(Gift);
    type("Voor (naam ontvanger)", "Jo");
    type("Van (jouw naam)", "Kim");
    type("Jouw e-mailadres", "kim@example.be");
    await submit(/Cadeaubon aanvragen/);
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Dit is nog geen betaalde of aangemaakte cadeaubon.");
    expect(document.body.textContent).not.toMatch(
      /gekocht|betaling ontvangen|via e-mail of WhatsApp/i,
    );
    expect(body("/enquiries/gift-card")).toEqual({
      amountCents: 5000,
      recipient: "Jo",
      sender: "Kim",
      email: "kim@example.be",
      message: "",
      website: "",
      formToken: "tok",
    });
  });

  it("requires the e-mail address the API needs for the confirmation", async () => {
    await renderPage(Gift);
    type("Voor (naam ontvanger)", "Jo");
    type("Van (jouw naam)", "Kim");
    await submit(/Cadeaubon aanvragen/);
    expect(screen.getByText("Vul een geldig e-mailadres in.")).toBeInTheDocument();
    expect(calls("/enquiries/gift-card")).toHaveLength(0);
  });
});

describe("public API client", () => {
  it("maps a complete on-site draft to the booking request body", () => {
    const draft = {
      ...emptyDraft,
      location: "Op locatie" as const,
      postcode: "9000",
      street: " Voorbeeldstraat 1 ",
      city: "",
      vehicle: "suv" as const,
      vehicleModel: "",
      serviceIds: ["interior", "exterior", "seats"],
      garage: false,
      date: "2027-03-01",
      slotStart: "2027-03-01T08:00:00.000Z",
      slotDuration: 120,
      customer: { firstName: "A", lastName: "B", email: "a@b.be", phone: "0470000000", notes: " " },
    };
    const quote = bookingQuote(draft.serviceIds, "suv", "Op locatie", "cities");
    expect(expectedTotalCents(quote)).toBe(Math.round((quote.total ?? 0) * 100));
    expect(bookingPayload(draft, 39700)).toEqual({
      location: "on_site",
      address: { postcode: "9000", street: "Voorbeeldstraat 1" },
      coveredGarage: false,
      vehicle: { category: "suv" },
      services: ["interior", "exterior", "seats"],
      slot: { startAt: "2027-03-01T08:00:00.000Z" },
      customer: { firstName: "A", lastName: "B", email: "a@b.be", phone: "0470000000" },
      expectedTotalCents: 39700,
    });
  });

  it("never builds a request without a chosen start time", () => {
    expect(() =>
      bookingPayload({ ...emptyDraft, location: "Detailcenter", vehicle: "suv" }, null),
    ).toThrow();
  });

  it("only a 200/201 with data counts as stored; internal errors never reach the visitor", async () => {
    const send = (response: () => Promise<Response>) =>
      submitPublicForm(
        "",
        "contact",
        {},
        {
          idempotencyKey: "k",
          formToken: null,
          fetchImpl: response as unknown as typeof fetch,
        },
      );
    expect((await send(async () => json(201, { data: { reference: "AV-1" } }))).kind).toBe(
      "stored",
    );
    expect((await send(async () => json(200, { data: { reference: "AV-1" } }))).kind).toBe(
      "stored",
    );
    expect((await send(async () => new Response("<html>", { status: 201 }))).kind).toBe(
      "unavailable",
    );
    const failed = await send(async () =>
      json(503, { error: { code: "DB_UNAVAILABLE", message: "EAUTH smtp.hostinger.com" } }),
    );
    expect(failed.kind).toBe("unavailable");
    expect("message" in failed && failed.message).not.toMatch(/smtp|EAUTH/i);
    expect((await send(async () => json(429, { error: { code: "RATE_LIMITED" } }))).kind).toBe(
      "rate-limited",
    );
    expect(
      (
        await send(async () =>
          json(409, { error: { code: "DUPLICATE_REQUEST", reference: "AF-1" } }),
        )
      ).kind,
    ).toBe("duplicate");
  });
});
