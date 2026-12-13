import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { carwashPrices, carwashTerms, media, pageHead } from "@/lib/autowas";
import { suggestZone, zones } from "@/lib/booking";
import { carwashNearby, regionFee, regionHead, regions } from "@/lib/regions";
import {
  SITE_URL,
  business,
  links,
  localBusinessJsonLd,
  mailtoUrl,
  messageBody,
  openingHours,
  whatsappUrl,
} from "@/lib/site";

const root = resolve(__dirname, "../..");

describe("business information", () => {
  it("uses the published contact details and opening hours", () => {
    expect(`${business.street}, ${business.postcode} ${business.city}`).toBe(
      "Raapstraat 34, 9100 Sint-Niklaas",
    );
    expect(links.tel).toBe("tel:+32484461166");
    expect(links.whatsapp).toBe("https://wa.me/32470564063");
    expect(business.instagram.handle).toBe("@autowascenter");
    expect(openingHours.map((h) => [h.label, h.opens, h.closes])).toEqual([
      ["Maandag – zaterdag", "09:00", "19:00"],
      ["Zondag", "09:00", "18:00"],
    ]);
  });

  it("describes the business as structured data with every day of the week", () => {
    const data = localBusinessJsonLd(media.hero);
    expect(data.address.streetAddress).toBe("Raapstraat 34");
    expect(data.openingHoursSpecification.flatMap((h) => h.dayOfWeek)).toHaveLength(7);
    expect(data.image).toBe(`${SITE_URL}${media.hero}`);
  });
});

describe("contact hand-off without a backend", () => {
  it("skips empty fields and keeps the labels", () => {
    expect(
      messageBody("Hallo", [
        ["Naam", "Jan"],
        ["Telefoon", " "],
        ["Bericht", "Vraag"],
      ]),
    ).toBe("Hallo\n\nNaam: Jan\nBericht: Vraag");
  });

  it("encodes subject and body so user input cannot add mail headers", () => {
    const url = mailtoUrl("Vraag & info", "Regel 1\nRegel 2&cc=x@y.z");
    expect(url.startsWith(`mailto:${business.email}?subject=`)).toBe(true);
    expect(url).toContain("subject=Vraag%20%26%20info");
    expect(url).not.toContain("&cc=");
    expect(new URL(url).searchParams.get("body")).toBe("Regel 1\nRegel 2&cc=x@y.z");
  });

  it("prefills WhatsApp messages", () => {
    expect(whatsappUrl("Hallo & tot straks")).toBe(
      "https://wa.me/32470564063?text=Hallo%20%26%20tot%20straks",
    );
  });
});

describe("page metadata", () => {
  it("builds an absolute canonical URL, social image and optional structured data", () => {
    const head = pageHead("Carwash", "Beschrijving", {
      path: "/carwash",
      image: media.wash,
      jsonLd: [{ a: 1 }],
    });
    expect(head.links).toEqual([{ rel: "canonical", href: `${SITE_URL}/carwash` }]);
    expect(head.meta).toContainEqual({ property: "og:image", content: `${SITE_URL}${media.wash}` });
    expect(head.meta).toContainEqual({ property: "og:url", content: `${SITE_URL}/carwash` });
    expect(head.meta.some((m) => "name" in m && m.name === "robots")).toBe(false);
    expect(head.scripts).toEqual([{ type: "application/ld+json", children: '{"a":1}' }]);
  });

  it("marks demo areas as noindex", () => {
    expect(pageHead("Admin", "Demo", { path: "/admin", noindex: true }).meta).toContainEqual({
      name: "robots",
      content: "noindex,nofollow",
    });
  });
});

describe("carwash rules", () => {
  it("keeps the owner’s surcharges and loyalty rule", () => {
    expect(carwashTerms).toEqual({
      sevenSeatSurcharge: 5,
      heavySoilingFrom: 25,
      freeExteriorWash: 11,
    });
    expect(
      Math.min(...carwashPrices.map((v) => v.prices[0]).filter((p): p is number => p !== null)),
    ).toBe(20);
  });
});

describe("regional pages", () => {
  it("asks the booking postcode check for the same zone the region page shows", () => {
    for (const region of regions)
      expect(suggestZone(region.postcode), region.name).toBe(region.zone);
  });

  it("keeps the on-location travel fees from the price board", () => {
    expect(zones.map((z) => z.fee)).toEqual([0, 15, 30, 45, 60]);
    for (const region of regions) expect(regionFee(region), region.name).not.toBeNull();
  });

  it("promotes the carwash only for Sint-Niklaas and the Waasland", () => {
    expect(
      regions
        .filter(carwashNearby)
        .map((r) => r.slug)
        .sort(),
    ).toEqual(["beveren", "lokeren", "sint-niklaas", "temse"]);
    for (const region of regions.filter((r) => !carwashNearby(r))) {
      const head = regionHead(region);
      const description = head.meta.find((m) => "name" in m && m.name === "description");
      expect(head.meta[0]).not.toHaveProperty("title", expect.stringMatching(/carwash/i));
      expect(description?.content).not.toMatch(/carwash/i);
      expect(`${region.intro} ${region.story} ${region.advice}`).not.toMatch(/carwash/i);
    }
  });

  it("has unique descriptions and no demo wording in public region copy", () => {
    const descriptions = regions.map(
      (r) => regionHead(r).meta.find((m) => "name" in m && m.name === "description")?.content,
    );
    expect(new Set(descriptions).size).toBe(regions.length);
    for (const region of regions)
      expect(`${region.intro} ${region.story} ${region.advice}`).not.toMatch(/demo|demonstratie/i);
  });
});

describe("sitemap", () => {
  it("lists every public page and every region exactly once", () => {
    const xml = readFileSync(join(root, "public", "sitemap.xml"), "utf8");
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    const routes = [
      "/",
      "/carwash",
      "/exclusieve-detailing",
      "/detailing",
      "/bedrijven",
      "/cadeaubon",
      "/over-ons",
      "/contact",
    ];
    const expected = [...routes, ...regions.map((r) => `/detailing/${r.slug}`)].map(
      (p) => `${SITE_URL}${p}`,
    );
    expect(locs.sort()).toEqual(expected.sort());
    expect(readFileSync(join(root, "public", "robots.txt"), "utf8")).toContain(
      `Sitemap: ${SITE_URL}/sitemap.xml`,
    );
  });
});

describe("public components", () => {
  const dir = join(root, "src", "components", "autowas");
  const publicFiles = [
    "home.tsx",
    "pages.tsx",
    "commercial.tsx",
    "regions.tsx",
    "layout.tsx",
    "showcase.tsx",
    "formulas.tsx",
    "detail-prices.tsx",
  ];

  it("contain no fake reviews, star ratings or before/after claims", () => {
    for (const file of publicFiles) {
      const source = readFileSync(join(dir, file), "utf8");
      expect(source, file).not.toMatch(
        /★|4[.,]\d ?\/ ?5|ratingValue|reviewCount|vóór en na|voor en na/i,
      );
    }
  });

  it("do not link to the admin demo from the public layout", () => {
    expect(readFileSync(join(dir, "layout.tsx"), "utf8")).not.toContain("/admin");
  });

  it("are all checked by this test", () => {
    const present = readdirSync(dir).filter((f) => publicFiles.includes(f));
    expect(present.sort()).toEqual([...publicFiles].sort());
  });
});

describe("price notation", () => {
  it("shows whole euro amounts without cents and other amounts with two decimals", async () => {
    const { euros } = await import("@/lib/booking");
    expect(euros(20).replace(/\s/g, " ")).toBe("€ 20");
    expect(euros(72.5).replace(/\s/g, " ")).toBe("€ 72,50");
  });
});
