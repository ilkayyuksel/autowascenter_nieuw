import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** The sign-in modal is Clerk's UI; the wizard only has to open it (auth-modal.tsx). */
const clerkModal = vi.hoisted(() => ({
  openSignIn: (() => {}) as unknown as import("vitest").Mock,
  openSignUp: (() => {}) as unknown as import("vitest").Mock,
}));
vi.mock("@clerk/tanstack-react-start", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clerk/tanstack-react-start")>()),
  useClerk: () => ({
    openSignIn: (options: unknown) => clerkModal.openSignIn(options),
    openSignUp: (options: unknown) => clerkModal.openSignUp(options),
  }),
}));

import { Booking } from "@/components/autowas/booking";
import { SiteAuthProvider, type SiteAuth } from "@/components/autowas/admin-access";
import { serializeDraft, emptyDraft, type BookingDraft } from "@/lib/booking-request";
import type { OwnProfile } from "@/lib/account-api";
import { WithSite } from "./site-fixtures";
import {
  availabilityResponse,
  isAvailabilityUrl,
  SLOT_0900,
  SLOT_DAY,
} from "./availability-fixtures";

/** F4.12: the booking wizard with a signed-in Clerk user and their profile from GET /api/v1/me. */
const API = "http://api.test";
const DRAFT_KEY = "autowas-booking-request";
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const next = () => click(/^Verder/);

const billing = {
  street: "Facturatiestraat",
  houseNumber: "1",
  box: null,
  postcode: "9100",
  city: "Sint-Niklaas",
  country: "BE",
};
const service = {
  street: "Werfstraat",
  houseNumber: "8",
  box: null,
  postcode: "9000",
  city: "Gent",
  country: "BE",
};

function ownProfile(overrides: Partial<OwnProfile> = {}): OwnProfile {
  return {
    firstName: "Lien",
    lastName: "Peeters",
    email: "lien@example.be",
    emailVerified: true,
    phone: "0470 12 34 56",
    accountType: "individual",
    onboardingCompleted: true,
    company: null,
    companyActive: false,
    billingAddress: billing,
    serviceAddress: null,
    missing: [],
    version: 3,
    createdAt: "2026-12-01T10:00:00.000Z",
    staffRole: null,
    ...overrides,
  };
}

const business = (overrides: Partial<OwnProfile> = {}) =>
  ownProfile({
    accountType: "business",
    companyActive: true,
    company: {
      companyName: "Glans BV",
      vatNumber: "BE0403170701",
      enterpriseNumber: "0403170701",
      billingEmail: "facturen@glans.be",
    },
    ...overrides,
  });

/** Steps 1–4 complete (detailcenter, SUV, interior, a date): the wizard resumes at "Gegevens". */
const readyForDetails = (patch: Partial<BookingDraft> = {}): BookingDraft => ({
  ...emptyDraft,
  location: "Detailcenter",
  vehicle: "suv",
  serviceIds: ["interior"],
  // F4.16: a start time chosen from the availability stand-in below.
  date: SLOT_DAY,
  slotStart: SLOT_0900,
  slotDuration: 120,
  ...patch,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
let profiles: Record<string, () => Promise<Response>>;
let bookingAnswers: (() => Promise<Response>)[];
let fetchMock: ReturnType<typeof vi.fn>;
let tokens: string[];
const authAs: { set?: (userId: string | null) => void } = {};
let queryClient: QueryClient;

const meCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url) === `${API}/api/v1/me`) as [
    string,
    RequestInit,
  ][];
const bookingCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/booking-requests")) as [
    string,
    RequestInit,
  ][];
const header = (init: RequestInit, name: string) =>
  (init.headers as Record<string, string>)[name] ??
  new Headers(init.headers as HeadersInit).get(name);

function Auth({ initial, children }: { initial: string | null; children: React.ReactNode }) {
  const [userId, setUserId] = useState(initial);
  authAs.set = setUserId;
  const value: SiteAuth = {
    enabled: true,
    apiOrigin: API,
    ready: true,
    userId,
    sessionToken: async (fresh) =>
      userId ? (fresh ? "fresh-token" : (tokens.shift() ?? "token")) : null,
  };
  return <SiteAuthProvider value={value}>{children}</SiteAuthProvider>;
}

async function renderWizard(userId: string | null) {
  const rootRoute = createRootRoute({
    component: () => (
      <WithSite>
        <QueryClientProvider client={queryClient}>
          <Auth initial={userId}>
            <Booking />
          </Auth>
        </QueryClientProvider>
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
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const storedDraft = () => JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null");

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => {
  sessionStorage.clear();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  profiles = {};
  bookingAnswers = [];
  tokens = [];
  fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const target = String(url);
    if (isAvailabilityUrl(target)) return availabilityResponse();
    if (target.endsWith("/form-tokens")) return json(201, { data: { formToken: "tok" } });
    if (target === `${API}/api/v1/me`) {
      const auth = header(init, "authorization") ?? "";
      const who = Object.keys(profiles).find((id) => auth.includes(id)) ?? Object.keys(profiles)[0];
      const answer = who ? profiles[who] : undefined;
      return answer ? answer() : json(401, { error: { code: "UNAUTHENTICATED" } });
    }
    const answer = bookingAnswers.shift();
    return answer ? answer() : json(201, { data: { reference: "AF-2027-00042" } });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("booking wizard with a signed-in customer", { timeout: 20_000 }, () => {
  it("fills the details from the account, marks them and sends with the session token", async () => {
    profiles["user_a"] = async () => json(200, { data: ownProfile() });
    sessionStorage.setItem(DRAFT_KEY, serializeDraft(readyForDetails(), "user_a"));
    await renderWizard("user_a");
    await screen.findByText("Gegevens overgenomen uit je account.");
    expect(field("Voornaam").value).toBe("Lien");
    expect(field("Familienaam").value).toBe("Peeters");
    expect(field("Telefoonnummer").value).toBe("0470 12 34 56");
    expect(field("E-mailadres").value).toBe("lien@example.be");
    expect(field("E-mailadres").readOnly).toBe(true);
    expect(screen.getByTestId("booking-account-type")).toHaveTextContent("Particulier");
    expect(screen.getByTestId("booking-account")).toHaveTextContent(
      "Deze wijzigingen gelden alleen voor deze aanvraag. Je vaste profiel wordt niet aangepast.",
    );
    expect(screen.queryByTestId("booking-company")).toBeNull();
    expect(meCalls()).toHaveLength(1);

    // A change for this request only, then send.
    fireEvent.change(field("Telefoonnummer"), { target: { value: "0499 99 99 99" } });
    next();
    expect(screen.getByTestId("booking-account-summary")).toHaveTextContent(
      "Aanvraag als Particulier",
    );
    await act(async () => click(/Aanvraag versturen/));
    expect(await screen.findByTestId("booking-sent")).toHaveTextContent("AF-2027-00042");
    const [, init] = bookingCalls()[0]!;
    expect(header(init, "authorization")).toBe("Bearer token");
    // F4.17: the availability question carries the session too (own appointments, same address).
    const asked = fetchMock.mock.calls.find(([url]) => isAvailabilityUrl(url)) as
      | [string, RequestInit]
      | undefined;
    expect(asked?.[1].method).toBe("POST");
    expect(header(asked![1], "authorization")).toMatch(/^Bearer /);
    const body = JSON.parse(String(init.body));
    expect(body.customer).toEqual({
      firstName: "Lien",
      lastName: "Peeters",
      email: "lien@example.be",
      phone: "0499 99 99 99",
    });
    // No identity, customer id or company data from the browser: the API reads them itself.
    expect(JSON.stringify(body)).not.toMatch(/customerId|clerkUserId|user_a|Glans|Facturatie/);
    // The profile was loaded once; no profile update was sent.
    expect(meCalls()).toHaveLength(1);
    expect(fetchMock.mock.calls.some(([, i]) => (i as RequestInit)?.method === "PATCH")).toBe(
      false,
    );
  });

  it("never overwrites typed or restored values when the profile arrives later", async () => {
    let release: (value: Response) => void = () => {};
    profiles["user_a"] = () => new Promise<Response>((resolve) => (release = resolve));
    sessionStorage.setItem(
      DRAFT_KEY,
      serializeDraft(
        readyForDetails({
          customer: { firstName: "Hersteld", lastName: "", email: "", phone: "", notes: "Krassen" },
        }),
        "user_a",
      ),
    );
    await renderWizard("user_a");
    await screen.findByTestId("booking-account-loading");
    expect(screen.getByRole("button", { name: /^Verder/ })).toBeInTheDocument();
    fireEvent.change(field("Telefoonnummer"), { target: { value: "0499 11 22 33" } });
    await act(async () => release(json(200, { data: ownProfile() })));
    await screen.findByText("Gegevens overgenomen uit je account.");
    expect(field("Voornaam").value).toBe("Hersteld");
    expect(field("Telefoonnummer").value).toBe("0499 11 22 33");
    expect(field("Familienaam").value).toBe("Peeters");
    expect((screen.getByLabelText(/Opmerkingen/) as HTMLTextAreaElement).value).toBe("Krassen");
  });

  it("shows a business request with company and billing details from the account", async () => {
    profiles["user_b"] = async () =>
      json(200, {
        data: business({
          company: {
            companyName: "Glans BV",
            vatNumber: null,
            enterpriseNumber: null,
            billingEmail: null,
          },
          billingAddress: null,
          missing: ["vatNumber", "billingAddress"],
        }),
      });
    sessionStorage.setItem(DRAFT_KEY, serializeDraft(readyForDetails(), "user_b"));
    await renderWizard("user_b");
    const account = await screen.findByTestId("booking-account");
    expect(screen.getByTestId("booking-account-type")).toHaveTextContent("Bedrijf");
    expect(screen.getByTestId("booking-company")).toHaveTextContent("Glans BV");
    const missing = screen.getByTestId("booking-company-missing");
    expect(missing).toHaveTextContent("btw-nummer, facturatieadres");
    expect(
      within(missing).getByRole("link", { name: "Aanvullen in Mijn account" }),
    ).toHaveAttribute("href", "/account?tab=profiel&terug=boeken");
    expect(account).not.toHaveTextContent("Nep");
    next();
    expect(screen.getByTestId("booking-account-summary")).toHaveTextContent(
      "Aanvraag als Bedrijf · Glans BV",
    );
  });

  it("lists VAT, enterprise number, billing e-mail and address of a complete business", async () => {
    profiles["user_b"] = async () => json(200, { data: business() });
    sessionStorage.setItem(DRAFT_KEY, serializeDraft(readyForDetails(), "user_b"));
    await renderWizard("user_b");
    const company = await screen.findByTestId("booking-company");
    expect(company).toHaveTextContent("BE 0403.170.701");
    expect(company).toHaveTextContent("0403170701");
    expect(company).toHaveTextContent("facturen@glans.be");
    expect(company).toHaveTextContent("Facturatiestraat 1, 9100 Sint-Niklaas");
    expect(screen.queryByTestId("booking-company-missing")).toBeNull();
  });

  it("asks for the registration first and keeps the draft", async () => {
    profiles["user_c"] = async () =>
      json(200, {
        data: ownProfile({ onboardingCompleted: false, phone: null, accountType: null }),
      });
    sessionStorage.setItem(DRAFT_KEY, serializeDraft(readyForDetails(), "user_c"));
    await renderWizard("user_c");
    const notice = await screen.findByTestId("profile-incomplete");
    expect(notice).toHaveTextContent("Vervolledig eerst je profiel.");
    expect(within(notice).getByRole("link", { name: /Profiel vervolledigen/ })).toHaveAttribute(
      "href",
      "/account?terug=boeken",
    );
    fireEvent.change(field("Telefoonnummer"), { target: { value: "0470 00 00 00" } });
    next();
    expect(screen.getByRole("button", { name: /Aanvraag versturen/ })).toBeDisabled();
    expect(bookingCalls()).toHaveLength(0);
    const stored = storedDraft();
    expect(stored.owner).toBe("user_c");
    expect(stored.draft.serviceIds).toEqual(["interior"]);
  });

  it("after the registration step, fills from the current profile, not from an outdated cached one", async () => {
    let complete = false;
    profiles["user_c"] = async () =>
      json(200, {
        data: complete
          ? ownProfile()
          : ownProfile({
              firstName: null,
              lastName: null,
              phone: null,
              onboardingCompleted: false,
            }),
      });
    sessionStorage.setItem(DRAFT_KEY, serializeDraft(readyForDetails(), "user_c"));
    await renderWizard("user_c");
    await screen.findByTestId("profile-incomplete");
    cleanup();
    // Registration completed in the portal: every account query is invalidated, the wizard returns.
    complete = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["account-data"] });
    });
    await renderWizard("user_c");
    await screen.findByText("Gegevens overgenomen uit je account.");
    expect(field("Voornaam").value).toBe("Lien");
    expect(field("Telefoonnummer").value).toBe("0470 12 34 56");
    expect(screen.queryByTestId("profile-changed")).toBeNull();
    expect(storedDraft().draft.serviceIds).toEqual(["interior"]);
  });

  it("handles 409 PROFILE_INCOMPLETE from the API without success", async () => {
    let complete = true;
    profiles["user_a"] = async () =>
      json(200, { data: ownProfile({ onboardingCompleted: complete }) });
    bookingAnswers.push(async () => {
      complete = false;
      return json(409, {
        error: {
          code: "PROFILE_INCOMPLETE",
          message: "Vervolledig eerst je profiel in Mijn account. Je aanvraag blijft bewaard.",
        },
      });
    });
    sessionStorage.setItem(DRAFT_KEY, serializeDraft(readyForDetails(), "user_a"));
    await renderWizard("user_a");
    await screen.findByText("Gegevens overgenomen uit je account.");
    next();
    await act(async () => click(/Aanvraag versturen/));
    expect(await screen.findAllByTestId("profile-incomplete")).not.toHaveLength(0);
    expect(screen.queryByTestId("booking-sent")).toBeNull();
    await waitFor(() => expect(meCalls()).toHaveLength(2));
  });

  it("retries once with a fresh token and the same idempotency key when the token expired", async () => {
    profiles["user_a"] = async () => json(200, { data: ownProfile() });
    bookingAnswers.push(async () =>
      json(401, { error: { code: "UNAUTHENTICATED", message: "Sessie verlopen" } }),
    );
    sessionStorage.setItem(DRAFT_KEY, serializeDraft(readyForDetails(), "user_a"));
    await renderWizard("user_a");
    await screen.findByText("Gegevens overgenomen uit je account.");
    next();
    await act(async () => click(/Aanvraag versturen/));
    expect(await screen.findByTestId("booking-sent")).toBeInTheDocument();
    const [first, second] = bookingCalls();
    expect(header(first![1], "authorization")).toBe("Bearer token");
    expect(header(second![1], "authorization")).toBe("Bearer fresh-token");
    expect(header(second![1], "idempotency-key")).toBe(header(first![1], "idempotency-key"));
    expect(bookingCalls()).toHaveLength(2);
  });

  it("offers a changed profile, but only takes it over on request", async () => {
    let phone = "0470 12 34 56";
    profiles["user_a"] = async () => json(200, { data: ownProfile({ phone }) });
    sessionStorage.setItem(DRAFT_KEY, serializeDraft(readyForDetails(), "user_a"));
    await renderWizard("user_a");
    await screen.findByText("Gegevens overgenomen uit je account.");
    expect(field("Telefoonnummer").value).toBe("0470 12 34 56");
    phone = "0471 99 88 77";
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["account-data"] });
    });
    const changed = await screen.findByTestId("profile-changed");
    expect(field("Telefoonnummer").value).toBe("0470 12 34 56");
    fireEvent.click(within(changed).getByRole("button", { name: "Nieuwe gegevens overnemen" }));
    expect(field("Telefoonnummer").value).toBe("0471 99 88 77");
    expect(screen.queryByTestId("profile-changed")).toBeNull();
  });
});

describe("service address", { timeout: 20_000 }, () => {
  it("proposes the default service address on location, editable for this request", async () => {
    profiles["user_a"] = async () => json(200, { data: ownProfile({ serviceAddress: service }) });
    await renderWizard("user_a");
    await waitFor(() => expect(meCalls()).toHaveLength(1));
    click(/Bij jou op locatie/);
    expect(await screen.findByTestId("service-address-note")).toHaveTextContent(
      "Je standaard serviceadres uit je account",
    );
    expect(field("Postcode").value).toBe("9000");
    expect(field(/Straat en huisnummer/ as unknown as string).value).toBe("Werfstraat 8");
    fireEvent.change(field("Postcode"), { target: { value: "9050" } });
    expect(screen.queryByTestId("service-address-note")).toBeNull();
    click(/Mijn standaard serviceadres gebruiken/);
    expect(field("Postcode").value).toBe("9000");
  });

  it("never uses the billing address as service address, and none for the detailcenter", async () => {
    profiles["user_a"] = async () => json(200, { data: ownProfile({ serviceAddress: null }) });
    await renderWizard("user_a");
    await waitFor(() => expect(meCalls()).toHaveLength(1));
    click(/Bij jou op locatie/);
    expect(field("Postcode").value).toBe("");
    expect(field(/Straat en huisnummer/ as unknown as string).value).toBe("");
    expect(screen.queryByRole("button", { name: /standaard serviceadres/ })).toBeNull();
    click(/In ons detailcenter/);
    expect(screen.queryByLabelText("Postcode")).toBeNull();
  });
});

describe("drafts and users", { timeout: 20_000 }, () => {
  it("never shows another account's draft", async () => {
    sessionStorage.setItem(
      DRAFT_KEY,
      serializeDraft(
        readyForDetails({
          customer: {
            firstName: "Bert",
            lastName: "B",
            email: "bert@example.be",
            phone: "0470",
            notes: "",
          },
        }),
        "user_b",
      ),
    );
    profiles["user_a"] = async () => json(200, { data: ownProfile() });
    await renderWizard("user_a");
    await screen.findByRole("heading", { name: "Waar mogen we je wagen verzorgen?" });
    await waitFor(() => expect(storedDraft()?.owner).toBe("user_a"));
    expect(JSON.stringify(storedDraft())).not.toContain("Bert");
  });

  it("keeps a guest draft when the guest signs in, filling only empty fields", async () => {
    sessionStorage.setItem(
      DRAFT_KEY,
      serializeDraft(
        readyForDetails({
          customer: {
            firstName: "Gast",
            lastName: "",
            email: "gast@example.be",
            phone: "",
            notes: "",
          },
        }),
        null,
      ),
    );
    profiles["user_a"] = async () => json(200, { data: ownProfile() });
    await renderWizard("user_a");
    await screen.findByText("Gegevens overgenomen uit je account.");
    expect(field("Voornaam").value).toBe("Gast");
    expect(field("Familienaam").value).toBe("Peeters");
    expect(field("E-mailadres").value).toBe("lien@example.be");
  });

  it("clears personal data when the user signs out or another user signs in", async () => {
    profiles["user_a"] = async () => json(200, { data: ownProfile() });
    profiles["user_b"] = async () =>
      json(200, {
        data: business({ firstName: "Bert", lastName: "Bos", email: "bert@example.be" }),
      });
    tokens = ["token-user_a"];
    sessionStorage.setItem(DRAFT_KEY, serializeDraft(readyForDetails(), "user_a"));
    await renderWizard("user_a");
    await screen.findByText("Gegevens overgenomen uit je account.");
    expect(field("Voornaam").value).toBe("Lien");

    await act(async () => authAs.set?.(null));
    await screen.findByRole("heading", { name: "Waar mogen we je wagen verzorgen?" });
    expect(JSON.stringify(storedDraft() ?? {})).not.toContain("Lien");
    expect(JSON.stringify(storedDraft() ?? {})).not.toContain("lien@example.be");

    tokens = ["token-user_b"];
    await act(async () => authAs.set?.("user_b"));
    await waitFor(() => expect(storedDraft()?.owner).toBe("user_b"));
    await waitFor(() => expect(storedDraft()?.draft.customer.firstName).toBe("Bert"));
    expect(JSON.stringify(storedDraft())).not.toContain("Lien");
  });

  it("a guest sees an invitation to sign in and can still book without an account", async () => {
    await renderWizard(null);
    sessionStorage.setItem(DRAFT_KEY, serializeDraft(readyForDetails(), null));
    cleanup();
    await renderWizard(null);
    clerkModal.openSignIn = vi.fn();
    const note = await screen.findByTestId("booking-guest-note");
    // The sign-in modal opens over the wizard and brings the visitor back to this same page.
    fireEvent.click(within(note).getByRole("button", { name: "Meld je aan" }));
    expect(clerkModal.openSignIn).toHaveBeenCalledTimes(1);
    const options = clerkModal.openSignIn.mock.calls[0]![0] as Record<string, unknown>;
    expect(options["withSignUp"]).toBe(true);
    expect(options["forceRedirectUrl"]).toBe(options["signUpForceRedirectUrl"]);
    expect(String(options["forceRedirectUrl"])).toMatch(/^\/(?!\/)/);
    expect(field("E-mailadres").readOnly).toBe(false);
    expect(meCalls()).toHaveLength(0);
  });
});
