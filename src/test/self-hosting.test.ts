import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { media } from "@/lib/autowas";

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
