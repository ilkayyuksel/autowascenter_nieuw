import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { brand, logoSize, media } from "@/lib/autowas";

const root = resolve(__dirname, "../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === "assets" || name === "test" ? [] : sourceFiles(path);
    return /\.(ts|tsx|css)$/.test(name) ? [path] : [];
  });
}

describe("self-hosted assets", () => {
  it("serves every site image from public/media as a hashed WebP file", () => {
    for (const url of Object.values(media)) {
      expect(url).toMatch(/^\/media\/[a-z-]+\.[0-9a-f]{8}\.webp$/);
      expect(existsSync(join(root, "public", url))).toBe(true);
    }
  });

  it("names every media file after the SHA-256 of its content", () => {
    for (const url of Object.values(media)) {
      const hash = url.match(/\.([0-9a-f]{8})\.webp$/)?.[1];
      const digest = createHash("sha256")
        .update(readFileSync(join(root, "public", url)))
        .digest("hex");
      expect(digest.startsWith(hash ?? "-"), url).toBe(true);
    }
  });

  it("serves the logo and icons from public/media, named after the SHA-256 of their content", () => {
    for (const url of Object.values(brand)) {
      expect(url).toMatch(/^\/media\/autowascenter-[a-z0-9-]+\.[0-9a-f]{8}\.(webp|png)$/);
      const hash = url.match(/\.([0-9a-f]{8})\.(webp|png)$/)?.[1];
      const digest = createHash("sha256")
        .update(readFileSync(join(root, "public", url)))
        .digest("hex");
      expect(digest.startsWith(hash ?? "-"), url).toBe(true);
    }
    expect(logoSize.width / logoSize.height).toBeCloseTo(640 / 322, 2);
  });

  it("links the favicon, apple-touch icon and manifest to files that exist", () => {
    expect(existsSync(join(root, "public", "favicon.ico"))).toBe(true);
    expect(existsSync(join(root, "public", "favicon.svg"))).toBe(false);
    const manifest = JSON.parse(readFileSync(join(root, "public", "site.webmanifest"), "utf8")) as {
      icons: { src: string; sizes: string }[];
    };
    expect(manifest.icons.map((i) => i.src)).toEqual([brand.icon192, brand.icon512]);
    const rootRoute = readFileSync(join(root, "src", "routes", "__root.tsx"), "utf8");
    for (const href of ['"/favicon.ico"', "brand.icon32", "brand.icon180", '"/site.webmanifest"'])
      expect(rootRoute).toContain(href);
  });

  it("has a local copy for every Lovable upload in src/assets", () => {
    const uploads = readdirSync(join(root, "src", "assets"))
      .filter((name) => name.endsWith(".asset.json"))
      .map((name) => name.replace(".asset.json", ""))
      .sort();
    expect(Object.keys(media).sort()).toEqual(uploads);
  });

  it("has no Lovable-only asset paths in application code", () => {
    for (const file of sourceFiles(join(root, "src"))) {
      expect(readFileSync(file, "utf8"), file).not.toContain("/__l5e/");
    }
  });

  it("marks /media as immutable only because the file names are content-hashed", () => {
    const config = readFileSync(join(root, "nitro.config.ts"), "utf8");
    expect(config).toContain('"/media/**"');
    expect(config).toContain("immutable");
    expect(config).not.toMatch(/preset\s*:/);
  });
});
