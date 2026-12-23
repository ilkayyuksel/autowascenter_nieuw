import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ownerPermissions } from "./admin-fixtures";
import { isAccessProbe } from "./access-probe";

/**
 * F4.11: the gallery tab against an in-memory stand-in of the admin API. Uploads go through a fake
 * XMLHttpRequest, so progress, cancel and failures can be driven step by step. Success is only
 * shown after the API answered; nothing is stored in the browser.
 */

vi.mock("@clerk/tanstack-react-start", async () => {
  const pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  const state = { isLoaded: true, isSignedIn: true, userId: "user_x", sessionId: "sess_x" };
  return {
    useAuth: () => ({ ...state, getToken: async () => "session-token" }),
    useUser: () => ({
      isLoaded: true,
      user: { fullName: "Test Eigenaar", primaryEmailAddress: null },
    }),
    useClerk: () => ({ signOut: vi.fn() }),
    ClerkProvider: pass,
    ClerkLoaded: pass,
    ClerkLoading: () => null,
    Show: ({ when, children }: { when: string; children?: ReactNode }) =>
      when === "signed-in" ? <>{children}</> : null,
    SignIn: () => null,
    SignUp: () => null,
    UserButton: () => null,
    SignOutButton: pass,
  };
});

const { AuthProvider } = await import("@/components/autowas/auth");
const { AdminGuard } = await import("@/components/autowas/admin-access");
const { Admin } = await import("@/components/autowas/admin");
const { precheckFile } = await import("@/lib/gallery-upload");

const API = "http://api.test";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = { method: string; path: string; body: unknown };
let calls: Call[];
let gallery: Record<string, unknown>[];
let queryClient: QueryClient;
let createGallery: (body: Record<string, unknown>) => Response;

class FakeXhr {
  static all: FakeXhr[] = [];
  upload: {
    onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null;
  } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = "";
  timeout = 0;
  withCredentials = true;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: FormData | null = null;
  aborted = false;
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name.toLowerCase()] = value;
  }
  send(body: FormData) {
    this.body = body;
    FakeXhr.all.push(this);
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total });
  }
  respond(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

const asset = (id: string) => ({
  id,
  status: "active",
  sourceFormat: "jpeg",
  sourceBytes: 2_400_000,
  mimeType: "image/webp",
  width: 4000,
  height: 3000,
  createdAt: "2027-03-01T10:00:00Z",
  variants: [
    { variant: "thumb", width: 480, height: 360, bytes: 20_000 },
    { variant: "standard", width: 1280, height: 960, bytes: 90_000 },
    { variant: "large", width: 2048, height: 1536, bytes: 200_000 },
  ],
  previewPath: `/api/v1/admin/media/${id}/thumb`,
});

const item = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  title: `Foto ${id}`,
  description: null,
  category: "detailing",
  kind: "atmosphere",
  imagePath: null,
  imageAssetId: `asset-${id}`,
  asset: asset(`asset-${id}`),
  afterImagePath: null,
  alt: `Alt ${id}`,
  resultConsent: false,
  published: true,
  sortOrder: 10,
  version: 1,
  ...overrides,
});

async function renderGallery() {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider publishableKey="pk_test_YXV0b3dhc2NlbnRlci50ZXN0JA==" apiOrigin={API}>
          <Outlet />
        </AuthProvider>
      </QueryClientProvider>
    ),
  });
  const adminRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin",
    validateSearch: z.object({ tab: z.string().optional() }).passthrough(),
    component: () => (
      <AdminGuard>
        <Admin />
      </AdminGuard>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([adminRoute]),
    history: createMemoryHistory({ initialEntries: ["/admin?tab=galerij"] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
  await screen.findByRole("button", { name: /Foto toevoegen/ });
}

const photo = (name = "auto.jpg", type = "image/jpeg", size = 2_400_000) => {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
};

function choose(file: File) {
  fireEvent.change(screen.getByTestId("gallery-file"), { target: { files: [file] } });
}

async function fillAndSubmit(dialog: HTMLElement, label = "Uploaden en opslaan") {
  fireEvent.change(within(dialog).getByLabelText("Titel"), { target: { value: "Nieuwe glans" } });
  fireEvent.change(within(dialog).getByLabelText(/Alternatieve tekst/), {
    target: { value: "Glanzende zwarte motorkap" },
  });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: label }));
  });
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  calls = [];
  gallery = [item("a", { sortOrder: 10 }), item("b", { sortOrder: 20, version: 3 })];
  FakeXhr.all = [];
  createGallery = () => json(201, { data: item("new") });
  queryClient = new QueryClient();
  let objectUrls = 0;
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: vi.fn(() => `blob:preview-${++objectUrls}`),
      revokeObjectURL: vi.fn(),
    }),
  );
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (isAccessProbe(input)) return json(200, { data: { staffRole: "owner" } });
    const path = url.pathname.replace("/api/v1/admin", "");
    const method = init?.method ?? "GET";
    if (path === "/session") {
      return json(200, {
        data: {
          role: "owner",
          permissions: ownerPermissions,
          staffMemberId: "s",
          displayName: "E",
        },
      });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    if (method === "GET" && path === "/gallery") return json(200, { data: gallery });
    if (method === "GET" && path.startsWith("/media/"))
      return new Response(new Blob(["webp"], { type: "image/webp" }), { status: 200 });
    if (method === "POST" && path === "/gallery") return createGallery(body);
    if (method === "PATCH" || method === "PUT") return json(200, { data: gallery[0] });
    if (method === "DELETE") return new Response(null, { status: 204 });
    return json(200, { data: [] });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("gallery tab (F4.11)", () => {
  it("lists items with an authenticated preview of uploaded photos", async () => {
    await renderGallery();
    expect(await screen.findAllByTestId("gallery-row")).toHaveLength(2);
    await waitFor(() => expect(calls.some((c) => c.path === "/media/asset-a/thumb")).toBe(true));
    expect(screen.getAllByText(/Geüpload · 4000 × 3000 px/)).toHaveLength(2);
  });

  it("uploads with progress, then creates the item; success only after both API answers", async () => {
    await renderGallery();
    fireEvent.click(screen.getByRole("button", { name: /Foto toevoegen/ }));
    const dialog = await screen.findByRole("dialog");
    choose(photo());
    expect(within(dialog).getByAltText("Voorbeeld van de gekozen foto")).toHaveAttribute(
      "src",
      expect.stringMatching(/^blob:preview-/),
    );
    await fillAndSubmit(dialog);
    const xhr = FakeXhr.all[0]!;
    expect(xhr.method).toBe("POST");
    expect(xhr.url).toBe(`${API}/api/v1/admin/media`);
    expect(xhr.headers["authorization"]).toBe("Bearer session-token");
    expect(xhr.withCredentials).toBe(false);
    const sentFile = xhr.body!.get("file") as File;
    expect(sentFile.name).toBe("foto"); // the owner's own file name is not sent
    expect(screen.queryByText("De foto is opgeslagen en staat op de website.")).toBeNull();

    act(() => xhr.progress(600_000, 2_400_000));
    expect(within(dialog).getByTestId("upload-progress")).toHaveTextContent("Uploaden… 25%");
    expect(sent("POST", "/gallery")).toHaveLength(0);

    await act(async () => xhr.respond(201, { data: asset("asset-new"), duplicate: false }));
    await screen.findByText("De foto is opgeslagen en staat op de website.");
    const [created] = sent("POST", "/gallery");
    expect(created!.body).toMatchObject({
      title: "Nieuwe glans",
      alt: "Glanzende zwarte motorkap",
      imageAssetId: "asset-new",
      imagePath: null,
      category: "detailing",
      published: true,
      sortOrder: 30,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    // The list is refetched from the API after the change.
    expect(sent("GET", "/gallery").length).toBeGreaterThanOrEqual(2);
  });

  it("refuses unsupported or too large files in the browser before any upload", async () => {
    expect(precheckFile(photo("logo.svg", "image/svg+xml", 1_000))).toMatch(/JPEG-, PNG- of WebP/);
    expect(precheckFile(photo("scan.pdf", "application/pdf", 1_000))).toMatch(/niet aanvaard/);
    expect(precheckFile(photo("groot.jpg", "image/jpeg", 16 * 1024 * 1024))).toMatch(/15 MB/);
    expect(precheckFile(photo())).toBeNull();
    await renderGallery();
    fireEvent.click(screen.getByRole("button", { name: /Foto toevoegen/ }));
    const dialog = await screen.findByRole("dialog");
    choose(photo("logo.svg", "image/svg+xml", 1_000));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/niet aanvaard/);
    await fillAndSubmit(dialog, "Opslaan");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Kies eerst een foto.");
    expect(FakeXhr.all).toHaveLength(0);
    expect(sent("POST", "/gallery")).toHaveLength(0);
  });

  it("cancelling during the upload aborts the transfer and saves nothing", async () => {
    await renderGallery();
    fireEvent.click(screen.getByRole("button", { name: /Foto toevoegen/ }));
    const dialog = await screen.findByRole("dialog");
    choose(photo());
    await fillAndSubmit(dialog);
    const xhr = FakeXhr.all[0]!;
    act(() => xhr.progress(100, 1000));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Annuleren" }));
    });
    expect(xhr.aborted).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent("POST", "/gallery")).toHaveLength(0);
  });

  it("shows the API's refusal and keeps the form; a retry after a failed save does not re-upload", async () => {
    await renderGallery();
    fireEvent.click(screen.getByRole("button", { name: /Foto toevoegen/ }));
    const dialog = await screen.findByRole("dialog");
    choose(photo());
    await fillAndSubmit(dialog);
    await act(async () =>
      FakeXhr.all[0]!.respond(415, {
        error: {
          code: "MEDIA_UNSUPPORTED_TYPE",
          message: "Dit bestandstype wordt niet aanvaard. Kies een JPEG-, PNG- of WebP-foto.",
        },
      }),
    );
    expect(await within(dialog).findByText(/Dit bestandstype wordt niet aanvaard/)).toBeVisible();
    expect(within(dialog).getByLabelText("Titel")).toHaveValue("Nieuwe glans");
    expect(sent("POST", "/gallery")).toHaveLength(0);

    // Second try: the upload succeeds, saving the item fails once, the third try only saves.
    createGallery = () =>
      json(422, { error: { code: "MEDIA_NOT_FOUND", message: "Tijdelijk probleem." } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Uploaden en opslaan" }));
    });
    await act(async () =>
      FakeXhr.all[1]!.respond(201, { data: asset("asset-2"), duplicate: false }),
    );
    expect(await within(dialog).findByText("Tijdelijk probleem.")).toBeVisible();
    createGallery = () => json(201, { data: item("new") });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Uploaden en opslaan" }));
    });
    await screen.findByText("De foto is opgeslagen en staat op de website.");
    expect(FakeXhr.all).toHaveLength(2);
    expect(sent("POST", "/gallery").at(-1)!.body).toMatchObject({ imageAssetId: "asset-2" });
  });

  it("replaces the photo of an existing item", async () => {
    await renderGallery();
    const first = (await screen.findAllByTestId("gallery-row"))[0]!;
    fireEvent.click(within(first).getByRole("button", { name: "Wijzigen" }));
    const dialog = await screen.findByRole("dialog");
    choose(photo("nieuw.png", "image/png"));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Uploaden en opslaan" }));
    });
    await act(async () =>
      FakeXhr.all[0]!.respond(201, { data: asset("asset-z"), duplicate: false }),
    );
    await screen.findByText(/De foto is vervangen/);
    expect(sent("PATCH", "/gallery/a")[0]!.body).toMatchObject({
      imageAssetId: "asset-z",
      imagePath: null,
      expectedVersion: 1,
    });
  });

  it("orders, hides and deletes through the API", async () => {
    await renderGallery();
    await screen.findAllByTestId("gallery-row");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Foto a omlaag" }));
    });
    await screen.findByText("De volgorde is aangepast.");
    expect(sent("PUT", "/gallery/order")[0]!.body).toEqual({
      items: [
        { id: "b", expectedVersion: 3 },
        { id: "a", expectedVersion: 1 },
      ],
    });
    expect(screen.getByRole("button", { name: "Foto a omhoog" })).toBeDisabled();

    const first = screen.getAllByTestId("gallery-row")[0]!;
    await act(async () => {
      fireEvent.click(within(first).getByRole("button", { name: "Verbergen" }));
    });
    expect(sent("PATCH", "/gallery/a")[0]!.body).toEqual({ published: false, expectedVersion: 1 });

    fireEvent.click(within(first).getByRole("button", { name: "Verwijderen" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/gearchiveerd/);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Verwijderen" }));
    });
    expect(calls.some((c) => c.method === "DELETE" && c.path === "/gallery/a")).toBe(true);
  });
});

const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);
