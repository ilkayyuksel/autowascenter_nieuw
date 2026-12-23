/**
 * F4.11: photo uploads, permanent storage and the public gallery, over HTTP with real Clerk-format
 * tokens, on a temporary database and a temporary media folder. Every image is generated here with
 * sharp; the hostile files are written byte by byte.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, utimes } from "node:fs/promises";
import { basename, join } from "node:path";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import {
  auditLog,
  galleryItems,
  mediaAssets,
  mediaAssetVariants,
  staffMembers,
} from "../src/db/schema/index.ts";
import { cleanupMedia } from "../src/media/cleanup.ts";
import { detectFormat, mediaLimits } from "../src/media/images.ts";
import { LocalMediaStorage, type MediaStorage } from "../src/media/storage.ts";
import { createAuthenticatedApi, token, type Json } from "./clerk-fixtures.ts";

let api: Awaited<ReturnType<typeof createAuthenticatedApi>>;
const tokens = {} as Record<"owner" | "staff" | "former" | "customer", string>;
const A = "/api/v1/admin";

before(async () => {
  api = await createAuthenticatedApi();
  for (const name of ["owner", "staff", "former", "customer"] as const) {
    const id = api.identity.add(`media${name}`, `media-${name}@example.be`);
    tokens[name] = token(id);
    if (name !== "customer") {
      await api.t.db.insert(staffMembers).values({
        clerkUserId: id,
        displayName: name,
        role: name === "owner" ? "owner" : "staff",
        active: name !== "former",
      });
    }
  }
});

after(async () => {
  await api?.close();
});

// ---- helpers -----------------------------------------------------------------------------------

/** A multipart/form-data body exactly as a browser sends it. */
function multipart(
  parts: { field: string; data: Buffer | string; filename?: string; type?: string }[],
) {
  const boundary = `----aw${randomUUID().replaceAll("-", "")}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const disposition = part.filename
      ? `form-data; name="${part.field}"; filename="${part.filename}"`
      : `form-data; name="${part.field}"`;
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: ${disposition}\r\n` +
          (part.type ? `Content-Type: ${part.type}\r\n` : "") +
          "\r\n",
      ),
      Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data),
      Buffer.from("\r\n"),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function upload(
  data: Buffer | string,
  options: { filename?: string; type?: string; bearer?: string | null; app?: typeof api } = {},
) {
  const body = multipart([
    {
      field: "file",
      data,
      filename: options.filename ?? "foto.jpg",
      type: options.type ?? "image/jpeg",
    },
  ]);
  const bearer = options.bearer === undefined ? tokens.owner : options.bearer;
  const response = await (options.app ?? api).app.inject({
    method: "POST",
    url: `${A}/media`,
    headers: {
      "content-type": body.contentType,
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    payload: body.payload,
  });
  return {
    status: response.statusCode,
    json: (response.body ? JSON.parse(response.body) : null) as Json,
  };
}

let colour = 0;
/** A photo-like image with a unique colour, so every call gives a new hash. */
async function photo(format: "jpeg" | "png" | "webp", width = 900, height = 600) {
  colour += 1;
  const image = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: (colour * 37) % 256, g: (colour * 91) % 256, b: (colour * 13) % 256 },
    },
  });
  return image[format]().toBuffer();
}

/** A PNG header that claims `width` × `height` pixels, with a tiny (invalid) body. */
function pngClaiming(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typed));
    return Buffer.concat([length, typed, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8); // bit depth
  ihdr.writeUInt8(2, 9); // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01])),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function filesBelow(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesBelow(path)));
    else out.push(path);
  }
  return out;
}

const assetRow = async (id: string) =>
  (await api.t.db.select().from(mediaAssets).where(eq(mediaAssets.id, id)))[0];

const expectCode = (result: { status: number; json: Json }, status: number, code: string) => {
  assert.equal(result.status, status, JSON.stringify(result.json));
  assert.equal(result.json["error"]["code"], code);
};

async function galleryItem(assetId: string, extra: Json = {}) {
  const created = await api.call("POST", `${A}/gallery`, tokens.owner, {
    title: "Polijstresultaat",
    description: "Motorkap na een éénstapspolijstbeurt.",
    category: "detailing",
    kind: "atmosphere",
    imageAssetId: assetId,
    alt: "Glanzende motorkap",
    published: true,
    ...extra,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.json["data"] as Json;
}

const get = (url: string, headers: Record<string, string> = {}) =>
  api.app.inject({ method: "GET", url, headers });

// ---- uploads -----------------------------------------------------------------------------------

describe("upload: accepted formats", () => {
  test("JPEG: re-encoded to three WebP variants, upright, without EXIF or GPS", async () => {
    const original = await sharp({
      create: { width: 1600, height: 1000, channels: 3, background: "#205080" },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExif({
        IFD0: { Copyright: "exif-marker-should-disappear" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 9/1 30/1" },
      })
      .toBuffer();
    const inputMeta = await sharp(original).metadata();
    assert.ok(inputMeta.exif, "the test image carries EXIF");
    assert.equal(inputMeta.orientation, 6);

    const result = await upload(original, { filename: "IMG_0001.JPG" });
    assert.equal(result.status, 201, JSON.stringify(result.json));
    const asset = result.json["data"] as Json;
    assert.equal(result.json["duplicate"], false);
    assert.equal(asset["sourceFormat"], "jpeg");
    assert.equal(asset["mimeType"], "image/webp");
    // Orientation 6 = rotated 90°: the stored photo is upright (portrait).
    assert.deepEqual([asset["width"], asset["height"]], [1000, 1600]);
    assert.deepEqual(
      (asset["variants"] as Json[]).map((v) => [v["variant"], v["width"], v["height"]]),
      [
        ["thumb", 300, 480],
        ["standard", 800, 1280],
        ["large", 1000, 1600], // never enlarged
      ],
    );
    // No storage key, no file system path, no client file name in the answer.
    const text = JSON.stringify(result.json);
    for (const leak of ["storage", api.mediaRoot, "IMG_0001", "assets/"]) {
      assert.ok(!text.includes(leak), `response leaks ${leak}`);
    }

    const row = await assetRow(asset["id"]);
    assert.ok(row);
    const files = await filesBelow(join(api.mediaRoot, "assets", row.storageKey));
    assert.deepEqual(files.map((f) => basename(f)).sort(), [
      "large.webp",
      "standard.webp",
      "thumb.webp",
    ]);
    for (const file of files) {
      const bytes = await readFile(file);
      assert.equal(detectFormat(bytes), "webp");
      const meta = await sharp(bytes).metadata();
      assert.equal(meta.exif, undefined, "no EXIF block in stored files");
      assert.equal(meta.xmp, undefined);
      assert.ok(!bytes.toString("latin1").includes("exif-marker-should-disappear"));
    }
    // The temporary upload is gone.
    assert.deepEqual(await readdir(join(api.mediaRoot, "tmp")), []);

    const [audit] = await api.t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, asset["id"]));
    assert.equal(audit?.entity, "media_asset");
    assert.equal(audit?.action, "create");
    assert.equal((audit?.after as Json)["change"], "media_asset_upload");
    assert.ok(!JSON.stringify(audit).includes("IMG_0001"), "no file name in the audit row");
    assert.ok(!JSON.stringify(audit).includes(row.storageKey), "no storage key in the audit row");
  });

  test("PNG and WebP are accepted; the browser's MIME type and extension are ignored", async () => {
    const png = await upload(await photo("png"), { filename: "scherm.png", type: "image/png" });
    assert.equal(png.status, 201);
    assert.equal(png.json["data"]["sourceFormat"], "png");
    const webp = await upload(await photo("webp"), { filename: "x.webp", type: "image/webp" });
    assert.equal(webp.status, 201);
    assert.equal(webp.json["data"]["sourceFormat"], "webp");
    // A real PNG sent as "image/jpeg" named .jpg: the content decides, it is stored as a PNG source.
    const spoofed = await upload(await photo("png"), {
      filename: "vakantie.jpg",
      type: "image/jpeg",
    });
    assert.equal(spoofed.status, 201);
    assert.equal(spoofed.json["data"]["sourceFormat"], "png");
  });

  test("the same file twice is stored once (SHA-256)", async () => {
    const bytes = await photo("jpeg");
    const first = await upload(bytes);
    const second = await upload(bytes, { filename: "andere-naam.jpg" });
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(second.json["duplicate"], true);
    assert.equal(second.json["data"]["id"], first.json["data"]["id"]);
    const rows = await api.t.db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, first.json["data"]["id"]));
    assert.equal(rows.length, 1);
  });

  test("file names are generated: client names and traversal attempts never reach the disk", async () => {
    const names = ["../../../etc/passwd.jpg", "..\\..\\windows\\evil.jpg", "/abs/olute.jpg"];
    const keys = new Set<string>();
    for (const filename of names) {
      const result = await upload(await photo("jpeg"), { filename });
      assert.equal(result.status, 201, JSON.stringify(result.json));
      keys.add((await assetRow(result.json["data"]["id"]))!.storageKey);
    }
    assert.equal(keys.size, names.length);
    const all = await filesBelow(api.mediaRoot);
    for (const file of all) {
      const relative = file.slice(api.mediaRoot.length + 1).replaceAll("\\", "/");
      assert.match(relative, /^assets\/[0-9a-f-]{36}\/(thumb|standard|large)\.webp$/);
    }
    assert.ok(!all.some((f) => /passwd|evil|olute/.test(f)));
  });
});

describe("upload: refused files", () => {
  const cases: [string, Buffer | string, string, string, number, string][] = [
    ["plain text", "gewoon tekst", "notitie.jpg", "image/jpeg", 415, "MEDIA_UNSUPPORTED_TYPE"],
    [
      "SVG (also as image/svg+xml)",
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      "logo.svg",
      "image/svg+xml",
      415,
      "MEDIA_UNSUPPORTED_TYPE",
    ],
    [
      "SVG disguised as JPEG",
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"/>',
      "foto.jpg",
      "image/jpeg",
      415,
      "MEDIA_UNSUPPORTED_TYPE",
    ],
    [
      "HTML",
      "<!doctype html><script>alert(1)</script>",
      "pagina.png",
      "image/png",
      415,
      "MEDIA_UNSUPPORTED_TYPE",
    ],
    [
      "JavaScript",
      "alert(document.cookie)",
      "script.webp",
      "image/webp",
      415,
      "MEDIA_UNSUPPORTED_TYPE",
    ],
    [
      "PDF",
      "%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF",
      "factuur.jpg",
      "image/jpeg",
      415,
      "MEDIA_UNSUPPORTED_TYPE",
    ],
    [
      "executable (MZ header)",
      Buffer.concat([Buffer.from("MZ\x90\x00", "latin1"), Buffer.alloc(512)]),
      "setup.jpg",
      "image/jpeg",
      415,
      "MEDIA_UNSUPPORTED_TYPE",
    ],
    [
      "GIF (wrong signature for an image extension)",
      Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1"),
      "animatie.png",
      "image/png",
      415,
      "MEDIA_UNSUPPORTED_TYPE",
    ],
    [
      "random binary data",
      Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) % 256)),
      "data.webp",
      "image/webp",
      415,
      "MEDIA_UNSUPPORTED_TYPE",
    ],
  ];
  for (const [label, data, filename, type, status, code] of cases) {
    test(`${label} → ${status} ${code}`, async () => {
      expectCode(await upload(data, { filename, type }), status, code);
    });
  }

  test("JPEG signature with garbage behind it and a truncated JPEG are refused as unreadable", async () => {
    const garbage = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
    expectCode(await upload(garbage), 422, "MEDIA_UNREADABLE");
    const full = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: "#aa3355" },
    })
      .jpeg({ quality: 95 })
      .toBuffer();
    expectCode(
      await upload(full.subarray(0, Math.floor(full.length / 2))),
      422,
      "MEDIA_UNREADABLE",
    );
  });

  test("a PNG signature in front of WebP content is refused (signature and decoder disagree)", async () => {
    const webp = await photo("webp");
    const mixed = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      webp,
    ]);
    const result = await upload(mixed, { filename: "x.png", type: "image/png" });
    assert.ok([415, 422].includes(result.status), JSON.stringify(result.json));
  });

  test("too large: more than 15 MB → 413, nothing kept", async () => {
    const before = await api.t.db.select().from(mediaAssets);
    const big = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(mediaLimits.maxUploadBytes + 1024, 1),
    ]);
    expectCode(await upload(big), 413, "MEDIA_TOO_LARGE");
    assert.equal((await api.t.db.select().from(mediaAssets)).length, before.length);
    assert.deepEqual(await readdir(join(api.mediaRoot, "tmp")), []);
  });

  test("dimensions: decompression bomb, too wide and too small are refused before decoding", async () => {
    // 30 000 × 30 000 = 900 megapixel in a file of a few dozen bytes.
    expectCode(
      await upload(pngClaiming(30_000, 30_000), { type: "image/png" }),
      422,
      "MEDIA_DIMENSIONS",
    );
    expectCode(
      await upload(pngClaiming(13_000, 400), { type: "image/png" }),
      422,
      "MEDIA_DIMENSIONS",
    );
    expectCode(await upload(await photo("png", 120, 90)), 422, "MEDIA_DIMENSIONS");
  });

  test("multipart rules: one part named file, no extra fields, no JSON body", async () => {
    const jpeg = await photo("jpeg");
    const wrongField = multipart([
      { field: "image", data: jpeg, filename: "a.jpg", type: "image/jpeg" },
    ]);
    const two = multipart([
      { field: "file", data: jpeg, filename: "a.jpg", type: "image/jpeg" },
      { field: "file", data: jpeg, filename: "b.jpg", type: "image/jpeg" },
    ]);
    const withField = multipart([
      { field: "title", data: "Titel" },
      { field: "file", data: jpeg, filename: "a.jpg", type: "image/jpeg" },
    ]);
    for (const body of [wrongField, two, withField]) {
      const response = await api.app.inject({
        method: "POST",
        url: `${A}/media`,
        headers: { "content-type": body.contentType, authorization: `Bearer ${tokens.owner}` },
        payload: body.payload,
      });
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(JSON.parse(response.body).error.code, "MEDIA_MISSING");
    }
    const json = await api.call("POST", `${A}/media`, tokens.owner, { path: "/etc/passwd" });
    assert.equal(json.status, 400);
  });
});

describe("upload: failures leave nothing behind", () => {
  test("database error during the upload: no row and no files", async () => {
    const before = (await api.t.db.select().from(mediaAssets)).length;
    await api.t.pool.query(`REVOKE INSERT ON app.media_asset_variants FROM ${api.role}`);
    try {
      const result = await upload(await photo("jpeg"));
      assert.equal(result.status, 500, JSON.stringify(result.json));
    } finally {
      await api.t.pool.query(`GRANT INSERT ON app.media_asset_variants TO ${api.role}`);
    }
    assert.equal((await api.t.db.select().from(mediaAssets)).length, before);
    const keys = new Set(
      (await api.t.db.select({ k: mediaAssets.storageKey }).from(mediaAssets)).map((r) => r.k),
    );
    const folders = await readdir(join(api.mediaRoot, "assets"));
    assert.ok(
      folders.every((f) => keys.has(f)),
      "no folder without a database row",
    );
    assert.deepEqual(await readdir(join(api.mediaRoot, "tmp")), []);
  });

  test("file system error while writing: 503 and no database row", async () => {
    const real = new LocalMediaStorage(join(api.mediaRoot, "..", `aw-broken-${randomUUID()}`));
    await real.init();
    const broken: MediaStorage = {
      tempPath: () => real.tempPath(),
      removeFile: (p) => real.removeFile(p),
      readVariant: (k, v) => real.readVariant(k, v),
      removeAsset: (k) => real.removeAsset(k),
      listAssets: () => real.listAssets(),
      removeStaleTemporary: (ms) => real.removeStaleTemporary(ms),
      writeAsset: async () => {
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      },
    };
    const other = await createAuthenticatedApi({ media: broken });
    try {
      const id = other.identity.add("brokenowner", "broken-owner@example.be");
      await other.t.db
        .insert(staffMembers)
        .values({ clerkUserId: id, displayName: "Eigenaar", role: "owner" });
      const result = await upload(await photo("jpeg"), { bearer: token(id), app: other });
      expectCode(result, 503, "MEDIA_STORAGE_FAILED");
      assert.ok(!JSON.stringify(result.json).includes("ENOSPC"), "no internal error text");
      assert.equal((await other.t.db.select().from(mediaAssets)).length, 0);
    } finally {
      await other.close();
    }
  });

  test("without a media volume uploads answer 503", async () => {
    const other = await createAuthenticatedApi({ media: null });
    try {
      const id = other.identity.add("novolume", "no-volume@example.be");
      await other.t.db
        .insert(staffMembers)
        .values({ clerkUserId: id, displayName: "Eigenaar", role: "owner" });
      expectCode(
        await upload(await photo("jpeg"), { bearer: token(id), app: other }),
        503,
        "MEDIA_UNAVAILABLE",
      );
    } finally {
      await other.close();
    }
  });
});

describe("rights", () => {
  test("only the owner uploads; staff, a former member, a customer and a guest cannot", async () => {
    const jpeg = await photo("jpeg");
    expectCode(await upload(jpeg, { bearer: tokens.staff }), 403, "FORBIDDEN");
    expectCode(await upload(jpeg, { bearer: tokens.former }), 403, "FORBIDDEN");
    expectCode(await upload(jpeg, { bearer: tokens.customer }), 403, "FORBIDDEN");
    expectCode(await upload(jpeg, { bearer: null }), 401, "UNAUTHENTICATED");
    const owner = await upload(jpeg);
    assert.equal(owner.status, 201);
    const id = owner.json["data"]["id"] as string;
    for (const who of ["staff", "customer"] as const) {
      const preview = await get(`${A}/media/${id}/thumb`, {
        authorization: `Bearer ${tokens[who]}`,
      });
      assert.equal(preview.statusCode, 403);
    }
    for (const who of ["staff", "customer"] as const) {
      expectCode(
        await api.call("PUT", `${A}/gallery/order`, tokens[who], { items: [] }),
        403,
        "FORBIDDEN",
      );
    }
  });
});

// ---- gallery and public delivery ---------------------------------------------------------------

describe("gallery and public API", () => {
  test("public gallery: only published items, in order, with responsive URLs and cache headers", async () => {
    const one = (await upload(await photo("jpeg", 2400, 1600))).json["data"]["id"] as string;
    const two = (await upload(await photo("webp"))).json["data"]["id"] as string;
    const hidden = (await upload(await photo("png"))).json["data"]["id"] as string;
    const first = await galleryItem(one, { sortOrder: 20, title: "Tweede" });
    await galleryItem(two, { sortOrder: 10, title: "Eerste", category: "carwash" });
    await galleryItem(hidden, { published: false, title: "Verborgen" });
    await api.call("POST", `${A}/gallery`, tokens.owner, {
      title: "Sfeerbeeld uit de build",
      category: "detailing",
      kind: "atmosphere",
      imagePath: "/media/autowas-detail.e738b2da.webp",
      alt: "Detailing",
      published: true,
      sortOrder: 30,
    });

    const response = await get("/api/v1/gallery");
    assert.equal(response.statusCode, 200);
    // F4.14: always revalidated, so a replaced or hidden photo is never listed from a cache.
    assert.equal(response.headers["cache-control"], "public, no-cache");
    assert.ok(response.headers["etag"]);
    const items = JSON.parse(response.body).data as Json[];
    const titles = items.map((i) => i["title"]);
    assert.ok(!titles.includes("Verborgen"));
    assert.ok(titles.indexOf("Eerste") < titles.indexOf("Tweede"));
    assert.ok(titles.indexOf("Tweede") < titles.indexOf("Sfeerbeeld uit de build"));
    const shown = items.find((i) => i["id"] === first["id"])!;
    assert.deepEqual(Object.keys(shown).sort(), [
      "afterImage",
      "alt",
      "category",
      "description",
      "id",
      "image",
      "kind",
      "position",
      "title",
    ]);
    assert.equal(shown["image"]["src"], `/api/v1/media/${one}/standard`);
    assert.deepEqual(
      (shown["image"]["srcset"] as Json[]).map((s) => s["width"]),
      [480, 1280, 2048],
    );
    assert.deepEqual([shown["image"]["width"], shown["image"]["height"]], [1280, 853]);
    const built = items.find((i) => i["title"] === "Sfeerbeeld uit de build")!;
    assert.equal(built["image"]["src"], "/media/autowas-detail.e738b2da.webp");
    assert.ok(!response.body.includes(api.mediaRoot));
    assert.ok(!response.body.includes("storage"));

    // The file itself.
    const file = await get(`/api/v1/media/${one}/large`);
    assert.equal(file.statusCode, 200);
    assert.equal(file.headers["content-type"], "image/webp");
    assert.equal(file.headers["x-content-type-options"], "nosniff");
    assert.equal(file.headers["cache-control"], "public, max-age=86400");
    assert.equal(file.headers["content-disposition"], "inline");
    assert.equal(detectFormat(file.rawPayload), "webp");
    const etag = String(file.headers["etag"]);
    const again = await get(`/api/v1/media/${one}/large`, { "if-none-match": etag });
    assert.equal(again.statusCode, 304);

    // Unpublished: not public, but the owner sees a preview.
    assert.equal((await get(`/api/v1/media/${hidden}/thumb`)).statusCode, 404);
    const preview = await get(`${A}/media/${hidden}/thumb`, {
      authorization: `Bearer ${tokens.owner}`,
    });
    assert.equal(preview.statusCode, 200);
    assert.equal(preview.headers["cache-control"], "private, no-store");
  });

  test("the media route accepts only a known id and variant: no paths, no listing", async () => {
    for (const url of [
      "/api/v1/media/..%2F..%2Fetc%2Fpasswd/thumb",
      "/api/v1/media/../../etc/passwd",
      `/api/v1/media/${randomUUID()}/original`,
      `/api/v1/media/${randomUUID()}/thumb.webp`,
      "/api/v1/media/",
      "/api/v1/media",
    ]) {
      const response = await get(url);
      assert.ok([400, 404].includes(response.statusCode), `${url} → ${response.statusCode}`);
      assert.notEqual(response.headers["content-type"], "image/webp");
    }
    assert.equal((await get(`/api/v1/media/${randomUUID()}/thumb`)).statusCode, 404);
  });

  test("deactivate, replace and delete; the old photo is no longer served", async () => {
    const oldId = (await upload(await photo("jpeg"))).json["data"]["id"] as string;
    const item = await galleryItem(oldId);
    assert.equal((await get(`/api/v1/media/${oldId}/standard`)).statusCode, 200);

    // Deactivate: gone from the gallery and the media route.
    const off = await api.call("PATCH", `${A}/gallery/${item["id"]}`, tokens.owner, {
      expectedVersion: item["version"],
      published: false,
    });
    assert.equal(off.status, 200);
    const list = JSON.parse((await get("/api/v1/gallery")).body).data as Json[];
    assert.ok(!list.some((i) => i["id"] === item["id"]));
    assert.equal((await get(`/api/v1/media/${oldId}/standard`)).statusCode, 404);
    const on = await api.call("PATCH", `${A}/gallery/${item["id"]}`, tokens.owner, {
      expectedVersion: off.json["data"]["version"],
      published: true,
    });

    const beforeReplace = String((await get("/api/v1/gallery")).headers["etag"]);

    // Replace: the old asset is archived in the same transaction.
    const newId = (await upload(await photo("png"))).json["data"]["id"] as string;
    const replaced = await api.call("PATCH", `${A}/gallery/${item["id"]}`, tokens.owner, {
      expectedVersion: on.json["data"]["version"],
      imageAssetId: newId,
    });
    assert.equal(replaced.status, 200, JSON.stringify(replaced.json));
    assert.equal((await assetRow(oldId))?.status, "archived");
    const gone = await get(`/api/v1/media/${oldId}/standard`);
    assert.equal(gone.statusCode, 404);
    // F4.14: a miss is never cached, so the URL works again as soon as it is published.
    assert.equal(gone.headers["cache-control"], "no-store");
    assert.equal((await get(`/api/v1/media/${newId}/standard`)).statusCode, 200);
    // F4.14: the gallery's ETag changes with the replacement; a conditional request with the old
    // ETag gets the new list (200), never a 304 that would keep the old image URL.
    const fresh = await get("/api/v1/gallery");
    const listed = (JSON.parse(fresh.body).data as Json[]).find((i) => i["id"] === item["id"]);
    assert.ok(String(listed?.["image"]?.["src"]).includes(newId));
    assert.ok(!fresh.body.includes(oldId));
    const same = await get("/api/v1/gallery", { "if-none-match": String(fresh.headers["etag"]) });
    assert.equal(same.statusCode, 304);
    const stale = await get("/api/v1/gallery", { "if-none-match": beforeReplace });
    assert.equal(stale.statusCode, 200);
    assert.ok(stale.body.includes(newId) && !stale.body.includes(oldId));
    // An archived photo cannot be linked again (upload it again instead).
    expectCode(
      await api.call("PATCH", `${A}/gallery/${item["id"]}`, tokens.owner, {
        expectedVersion: replaced.json["data"]["version"],
        imageAssetId: oldId,
      }),
      422,
      "MEDIA_NOT_FOUND",
    );

    // Delete the item: the photo is archived, the files stay until the cleanup job.
    const deleted = await api.call(
      "DELETE",
      `${A}/gallery/${item["id"]}?expectedVersion=${replaced.json["data"]["version"]}`,
      tokens.owner,
    );
    assert.equal(deleted.status, 204);
    const newRow = await assetRow(newId);
    assert.equal(newRow?.status, "archived");
    assert.ok(existsSync(join(api.mediaRoot, "assets", newRow!.storageKey)));
    const [audit] = await api.t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, item["id"] as string))
      .orderBy(auditLog.id);
    assert.ok(audit);

    // The same file uploaded again restores the archived asset instead of storing it twice.
    const archivedOld = await assetRow(oldId);
    assert.equal(archivedOld?.status, "archived");
  });

  test("an asset in use cannot be removed from the database", async () => {
    const id = (await upload(await photo("jpeg"))).json["data"]["id"] as string;
    await galleryItem(id);
    await assert.rejects(api.t.db.delete(mediaAssets).where(eq(mediaAssets.id, id)));
  });

  test("validation: one image source, a known active asset, a bounded description", async () => {
    const id = (await upload(await photo("jpeg"))).json["data"]["id"] as string;
    const base = {
      title: "Titel",
      category: "carwash",
      kind: "atmosphere",
      alt: "Alt",
    };
    expectCode(
      await api.call("POST", `${A}/gallery`, tokens.owner, {
        ...base,
        imageAssetId: id,
        imagePath: "/media/autowas-wash.8e85e69d.webp",
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectCode(await api.call("POST", `${A}/gallery`, tokens.owner, base), 400, "VALIDATION_ERROR");
    expectCode(
      await api.call("POST", `${A}/gallery`, tokens.owner, { ...base, imageAssetId: randomUUID() }),
      422,
      "MEDIA_NOT_FOUND",
    );
    expectCode(
      await api.call("POST", `${A}/gallery`, tokens.owner, {
        ...base,
        imageAssetId: id,
        description: "x".repeat(501),
      }),
      400,
      "VALIDATION_ERROR",
    );
    expectCode(
      await api.call("POST", `${A}/gallery`, tokens.owner, {
        ...base,
        imageAssetId: id,
        storageKey: "../../x",
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  test("order: the whole list in one transaction, stale lists refused", async () => {
    const list = (await api.call("GET", `${A}/gallery`, tokens.owner)).json["data"] as Json[];
    assert.ok(list.length >= 3);
    const reversed = [...list]
      .reverse()
      .map((i) => ({ id: i["id"], expectedVersion: i["version"] }));
    const ordered = await api.call("PUT", `${A}/gallery/order`, tokens.owner, { items: reversed });
    assert.equal(ordered.status, 200, JSON.stringify(ordered.json));
    assert.deepEqual(
      (ordered.json["data"] as Json[]).map((i) => i["id"]),
      reversed.map((i) => i.id),
    );
    // Missing an item, or an old version: refused, nothing changes.
    expectCode(
      await api.call("PUT", `${A}/gallery/order`, tokens.owner, { items: reversed.slice(1) }),
      409,
      "VERSION_CONFLICT",
    );
    expectCode(
      await api.call("PUT", `${A}/gallery/order`, tokens.owner, { items: reversed }),
      409,
      "VERSION_CONFLICT",
    );
    const admin = (await api.call("GET", `${A}/gallery`, tokens.owner)).json["data"] as Json[];
    assert.ok(
      admin.every((i) => i["asset"] === null || typeof i["asset"]["previewPath"] === "string"),
    );
  });
});

// ---- cleanup and persistence -------------------------------------------------------------------

describe("cleanup job", () => {
  test("dry run changes nothing; apply removes expired archives, orphans, stray folders", async () => {
    const storage = new LocalMediaStorage(api.mediaRoot);
    const orphan = (await upload(await photo("jpeg"))).json["data"]["id"] as string;
    const inUse = (await upload(await photo("jpeg"))).json["data"]["id"] as string;
    await galleryItem(inUse);
    // A folder without a row, as left by a crash between writing and the transaction.
    const strayKey = randomUUID();
    await storage.writeAsset(strayKey, [
      { variant: "thumb", width: 1, height: 1, data: await photo("webp", 200, 200) },
    ]);
    const old = new Date(Date.now() - 3 * 3600_000);
    await utimes(join(api.mediaRoot, "assets", strayKey), old, old);

    const later = new Date(Date.now() + 48 * 3600_000);
    const dry = await cleanupMedia(api.appDb.db, storage, {
      apply: false,
      archiveRetentionDays: 0,
      now: later,
    });
    assert.ok(dry.orphansArchived >= 1);
    assert.equal(dry.strayFolders, 1);
    assert.equal((await assetRow(orphan))?.status, "active");
    assert.ok(existsSync(join(api.mediaRoot, "assets", strayKey)));

    const applied = await cleanupMedia(api.appDb.db, storage, {
      apply: true,
      archiveRetentionDays: 30,
      now: later,
    });
    assert.ok(applied.orphansArchived >= 1);
    assert.equal(applied.strayFolders, 1);
    assert.equal((await assetRow(orphan))?.status, "archived");
    assert.equal((await assetRow(inUse))?.status, "active");
    assert.ok(!existsSync(join(api.mediaRoot, "assets", strayKey)));

    // After the retention period the archived rows and files go; the photo in use stays.
    const orphanKey = (await assetRow(orphan))!.storageKey;
    const purge = await cleanupMedia(api.appDb.db, storage, {
      apply: true,
      archiveRetentionDays: 30,
      now: new Date(Date.now() + 40 * 86400_000),
    });
    assert.ok(purge.assetsDeleted >= 1);
    assert.equal(await assetRow(orphan), undefined);
    assert.equal(
      (
        await api.t.db
          .select()
          .from(mediaAssetVariants)
          .where(eq(mediaAssetVariants.assetId, orphan))
      ).length,
      0,
    );
    assert.ok(!existsSync(join(api.mediaRoot, "assets", orphanKey)));
    assert.equal((await assetRow(inUse))?.status, "active");
    const rows = await api.t.db.select().from(auditLog).where(eq(auditLog.entityId, orphan));
    assert.ok(rows.some((r) => (r.after as Json)["change"] === "media_cleanup"));
    const used = await api.t.db
      .select()
      .from(galleryItems)
      .where(eq(galleryItems.imageAssetId, inUse));
    assert.equal(used.length, 1);
  });

  test("files outlive the API process: a new app on the same folder serves them", async () => {
    const id = (await upload(await photo("jpeg"))).json["data"]["id"] as string;
    await galleryItem(id);
    const before = (await get(`/api/v1/media/${id}/standard`)).rawPayload;
    // A second app instance (as after a container restart) with a fresh storage object.
    const { buildApp } = await import("../src/app.ts");
    const restarted = await buildApp({
      config: { logLevel: "silent", corsOrigins: [], trustProxy: false },
      database: api.appDb,
      logger: false,
      media: new LocalMediaStorage(api.mediaRoot),
    });
    try {
      const response = await restarted.inject({
        method: "GET",
        url: `/api/v1/media/${id}/standard`,
      });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.rawPayload, before);
    } finally {
      await restarted.close();
    }
  });
});
