import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Booking } from "@/components/autowas/booking";
import type { BookingCustomer } from "@/lib/demo-validation";

async function renderWizard(customer?: Partial<BookingCustomer>) {
  const rootRoute = createRootRoute({ component: () => <Booking customer={customer} /> });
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

function futureDate(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

describe("booking wizard UI", () => {
  it("shows errors instead of continuing when a step is incomplete", async () => {
    await renderWizard();
    next();
    expect(await screen.findByText("Kies waar de behandeling plaatsvindt.")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Waar mogen we je wagen verzorgen?" }),
    ).toBeInTheDocument();
  });

  it("completes a Detailcenter request and hands it off without claiming it was sent", async () => {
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

    expect(screen.getByText(/geen vast tijdslot/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^\d{2}:\d{2}$/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Voorkeursdatum"), { target: { value: futureDate(5) } });
    click(/Namiddag/);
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
    expect(screen.getByText("Namiddag")).toBeInTheDocument();
    expect(screen.getByText(/ligt pas\s+vast na onze bevestiging/)).toBeInTheDocument();
    click(/Aanvraag klaarzetten/);

    const handoff = screen.getByRole("status");
    expect(handoff).toHaveTextContent("Er is nog niets verzonden");
    const mail = within(handoff).getByRole("link", { name: /e-mail/ });
    expect(mail.getAttribute("href")).toMatch(/^mailto:/);
    expect(
      decodeURIComponent(mail.getAttribute("href") ?? "").replace(/[\u00a0\u202f]/g, " "),
    ).toContain("Prijsindicatie (incl. btw): Vanaf € 478");
    expect(
      within(handoff)
        .getByRole("link", { name: /WhatsApp/ })
        .getAttribute("href"),
    ).toMatch(/^https:\/\/wa\.me\/32470564063\?text=/);
    expect(document.body.textContent).not.toMatch(/bevestigd|geboekt|succesvol/i);
  });

  it("applies the travel zone on location and enforces the minimum and coating rules", async () => {
    await renderWizard();
    click(/Bij jou op locatie/);
    fireEvent.change(screen.getByLabelText("Postcode"), { target: { value: "2000" } });
    expect(screen.getByText(/valt in zone/)).toHaveTextContent("+ € 30 verplaatsing");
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
    expect(screen.getByRole("heading", { name: "Wanneer past het jou?" })).toBeInTheDocument();
  });

  it("prefills contact details from a signed-in profile", async () => {
    await renderWizard({ firstName: "Robin", email: "robin@example.be" });
    click(/In ons detailcenter/);
    next();
    click(/Stadswagen/);
    next();
    click(/Diep clean interieur/);
    next();
    fireEvent.change(screen.getByLabelText("Voorkeursdatum"), { target: { value: futureDate(3) } });
    next();
    expect(screen.getByLabelText("Voornaam")).toHaveValue("Robin");
    expect(screen.getByLabelText("E-mailadres")).toHaveValue("robin@example.be");
  });
});
