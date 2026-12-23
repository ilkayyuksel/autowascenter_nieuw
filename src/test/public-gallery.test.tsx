import { act, cleanup, render, screen, within } from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, describe, expect, it } from "vitest";
import { SiteAuthProvider } from "@/components/autowas/admin-access";
import { GalleryPage } from "@/components/autowas/gallery";
import {
  fetchGallery,
  imageUrl,
  srcSet,
  type GalleryItem,
  type GalleryResult,
} from "@/lib/public-gallery";

/** F4.11: the public gallery reads only the API's published items; no demo or stale photos. */

const asset = "0b5f6b2e-3c1d-4a8e-9f00-1234567890ab";
const uploaded: GalleryItem = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Coating op zwarte lak",
  description: "Keramische coating, één laag.",
  category: "detailing",
  kind: "atmosphere",
  alt: "Zwarte motorkap met diepe glans",
  position: 10,
  image: {
    src: `/api/v1/media/${asset}/standard`,
    thumb: `/api/v1/media/${asset}/thumb`,
    width: 1280,
    height: 853,
    srcset: [
      { src: `/api/v1/media/${asset}/thumb`, width: 480 },
      { src: `/api/v1/media/${asset}/standard`, width: 1280 },
      { src: `/api/v1/media/${asset}/large`, width: 2048 },
    ],
  },
  afterImage: null,
};
const builtIn: GalleryItem = {
  ...uploaded,
  id: "22222222-2222-4222-8222-222222222222",
  title: "Handwas",
  description: null,
  category: "carwash",
  alt: "Handwas met schuim",
  position: 20,
  image: {
    src: "/media/autowas-wash.8e85e69d.webp",
    thumb: "/media/autowas-wash.8e85e69d.webp",
    width: null,
    height: null,
    srcset: [],
  },
};

const respond = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("fetchGallery", () => {
  it("returns validated items", async () => {
    const result = await fetchGallery("http://api", {
      fetchImpl: respond(200, { data: [uploaded, builtIn] }) as typeof fetch,
    });
    expect(result).toEqual({ status: "ok", items: [uploaded, builtIn] });
  });

  it("is unavailable when not configured, on errors and on unexpected answers", async () => {
    expect(await fetchGallery(null)).toEqual({ status: "unavailable", reason: "not_configured" });
    expect(
      await fetchGallery("http://api", { fetchImpl: respond(503, {}) as typeof fetch }),
    ).toEqual({ status: "unavailable", reason: "http" });
    expect(
      await fetchGallery("http://api", {
        fetchImpl: (async () => {
          throw new Error("down");
        }) as typeof fetch,
      }),
    ).toEqual({ status: "unavailable", reason: "network" });
    // A URL that is not one of the API's own media paths is refused (no foreign or script URLs).
    const hostile = {
      ...uploaded,
      image: { ...uploaded.image, src: "https://evil.example/x.svg" },
    };
    expect(
      await fetchGallery("http://api", {
        fetchImpl: respond(200, { data: [hostile] }) as typeof fetch,
      }),
    ).toEqual({ status: "unavailable", reason: "invalid" });
    const traversal = { ...uploaded, image: { ...uploaded.image, src: "/api/v1/media/../../x" } };
    expect(
      (
        await fetchGallery("http://api", {
          fetchImpl: respond(200, { data: [traversal] }) as typeof fetch,
        })
      ).status,
    ).toBe("unavailable");
  });

  it("prefixes uploaded photos with the API origin, never built-in images", () => {
    expect(imageUrl(uploaded.image.src, "http://127.0.0.1:3101")).toBe(
      `http://127.0.0.1:3101/api/v1/media/${asset}/standard`,
    );
    expect(imageUrl(builtIn.image.src, "http://127.0.0.1:3101")).toBe(builtIn.image.src);
    expect(srcSet(uploaded, "")).toBe(
      `/api/v1/media/${asset}/thumb 480w, /api/v1/media/${asset}/standard 1280w, /api/v1/media/${asset}/large 2048w`,
    );
    expect(srcSet(builtIn, "")).toBeUndefined();
  });
});

async function renderPage(result: GalleryResult, filter: "alles" | "detailing" | "carwash") {
  const rootRoute = createRootRoute({
    component: () => (
      <SiteAuthProvider value={{ enabled: false, apiOrigin: "http://api.test" }}>
        <Outlet />
      </SiteAuthProvider>
    ),
  });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/galerij",
    component: () => <GalleryPage result={result} filter={filter} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/galerij"] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
}

afterEach(cleanup);

describe("GalleryPage", () => {
  it("shows the published photos in order with responsive images and alt text", async () => {
    await renderPage({ status: "ok", items: [uploaded, builtIn] }, "alles");
    const list = await screen.findByTestId("public-gallery");
    const images = within(list).getAllByRole("img");
    expect(images.map((i) => i.getAttribute("alt"))).toEqual([
      "Zwarte motorkap met diepe glans",
      "Handwas met schuim",
    ]);
    expect(images[0]).toHaveAttribute("src", `http://api.test/api/v1/media/${asset}/standard`);
    expect(images[0]!.getAttribute("srcset")).toContain("2048w");
    expect(images[0]).toHaveAttribute("width", "1280");
    expect(images[1]).toHaveAttribute("src", builtIn.image.src);
    expect(list).toHaveTextContent("Keramische coating, één laag.");
    expect(screen.getByRole("link", { name: "Carwash" })).toBeInTheDocument();
  });

  it("filters by category", async () => {
    await renderPage({ status: "ok", items: [uploaded, builtIn] }, "carwash");
    const list = await screen.findByTestId("public-gallery");
    expect(within(list).getAllByRole("img")).toHaveLength(1);
    expect(list).toHaveTextContent("Handwas");
    expect(screen.getByRole("link", { name: "Carwash" })).toHaveAttribute("aria-current", "page");
  });

  it("shows an honest empty state and an error state, never placeholder photos", async () => {
    await renderPage({ status: "ok", items: [] }, "alles");
    expect(await screen.findByText(/Hier staan nog geen foto's/)).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
    cleanup();
    await renderPage({ status: "unavailable", reason: "network" }, "alles");
    expect(await screen.findByTestId("gallery-unavailable")).toHaveTextContent(
      "De galerij is tijdelijk niet beschikbaar.",
    );
    expect(screen.getByRole("button", { name: /Opnieuw proberen/ })).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
  });
});
