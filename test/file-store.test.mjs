import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import { has, imageSize, list, meta, patchMeta, put, read, renameFile, unused } from "../backend/file-store.mjs";
import { readSet, updateSet } from "../backend/image-sets.mjs";
import { addRefine, addRetrieval, emptySet } from "../shared/image-set.mjs";

// Header-only fixtures for the header reader. Non-square, so a width/height swap fails. Sizes checked outside this parser: `file` for PNG,
// JPEG, VP8 and GIF; `sips` and `ffprobe` for VP8L. For VP8X, `sips` read 300x200 from this exact file,
// but its canvas equals the VP8L frame, so that check cannot tell the two apart.
const u16be = (n) => [n >> 8, n & 255];
const u16le = (n) => [n & 255, n >> 8];
const u24le = (n) => [n & 255, (n >> 8) & 255, n >> 16];
const u32 = (n, littleEndian) => {
  const bytes = Buffer.alloc(4);
  if (littleEndian) bytes.writeUInt32LE(n);
  else bytes.writeUInt32BE(n);
  return [...bytes];
};

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  return Buffer.concat([Buffer.from(u32(data.length)), body, Buffer.from(u32(crc32(body)))]);
}

// A complete, decodable RGB PNG.
function png(width, height) {
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x80);
  for (let y = 0; y < height; y += 1) rows[y * (width * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", Buffer.from([...u32(width), ...u32(height), 8, 2, 0, 0, 0])),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// APP0, DQT and DHT (0xC4, inside the SOF range but not a frame) come before a progressive SOF2.
function jpeg(width, height) {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
    0xff, 0xdb, 0, 67, 0, ...Array(64).fill(1),
    0xff, 0xc4, 0, 31, 0, 0, 1, 5, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    0xff, 0xc2, 0, 17, 8, ...u16be(height), ...u16be(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
    0xff, 0xd9,
  ]);
}

function webpChunk(fourcc, payload) {
  return Buffer.concat([Buffer.from(fourcc, "latin1"), Buffer.from(u32(payload.length, true)), payload]);
}
function webp(...chunks) {
  const body = Buffer.concat(chunks);
  return Buffer.concat([Buffer.from("RIFF"), Buffer.from(u32(body.length + 4, true)), Buffer.from("WEBP"), body]);
}
const vp8 = (width, height) =>
  webpChunk("VP8 ", Buffer.from([0x50, 0x01, 0x00, 0x9d, 0x01, 0x2a, ...u16le(width), ...u16le(height), 0, 0]));
const vp8l = (width, height) =>
  webpChunk("VP8L", Buffer.from([0x2f, ...u32((width - 1) | ((height - 1) << 14), true), 0, 0, 0]));
const vp8x = (width, height) => webpChunk("VP8X", Buffer.from([0, 0, 0, 0, ...u24le(width - 1), ...u24le(height - 1)]));

const gif = (width, height) => Buffer.from([...Buffer.from("GIF89a"), ...u16le(width), ...u16le(height), 0, 0, 0, 0x3b]);

const fixtures = [
  { name: "PNG", mimeType: "image/png", ext: "png", bytes: png(3, 2), width: 3, height: 2 },
  { name: "JPEG", mimeType: "image/jpeg", ext: "jpg", bytes: jpeg(5, 3), width: 5, height: 3 },
  { name: "WebP VP8", mimeType: "image/webp", ext: "webp", bytes: webp(vp8(7, 4)), width: 7, height: 4 },
  { name: "WebP VP8L", mimeType: "image/webp", ext: "webp", bytes: webp(vp8l(6, 5)), width: 6, height: 5 },
  { name: "WebP VP8X", mimeType: "image/webp", ext: "webp", bytes: webp(vp8x(300, 200), vp8l(300, 200)), width: 300, height: 200 },
  { name: "GIF", mimeType: "image/gif", ext: "gif", bytes: gif(4, 3), width: 4, height: 3 },
];

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const rejects = (promise) => assert.rejects(promise, (error) => error.status === 400);

async function withProject(run) {
  const dir = await mkdtemp(join(tmpdir(), "fronycanvas-files-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Decodable noise images made with sharp; nothing comes from outside the test.
const noise = (width, height) => sharp({
  create: { width, height, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 50 } },
});
const encoded = {
  "image/png": (width, height) => noise(width, height).png().toBuffer(),
  "image/jpeg": (width, height) => noise(width, height).jpeg().toBuffer(),
  "image/webp": (width, height) => noise(width, height).webp().toBuffer(),
};
// Two frames of different colours, joined into an animated GIF.
async function animatedGif(width, height) {
  const frame = (r) => sharp({ create: { width, height, channels: 3, background: { r, g: 40, b: 90 } } }).png().toBuffer();
  return sharp(await Promise.all([frame(250), frame(10)]), { join: { animated: true } }).gif().toBuffer();
}
const info = async (bytes) => {
  const data = await sharp(bytes, { animated: true }).metadata();
  return { format: data.format, width: data.width, height: data.pageHeight ?? data.height, pages: data.pages ?? 1 };
};

for (const mimeType of Object.keys(encoded)) {
  test(`put converts a ${mimeType} to WebP quality 90 with a thumbnail inside 480×480`, () => withProject(async (dir) => {
    const bytes = await encoded[mimeType](1000, 600);
    const { id, meta: stored, created } = await put(dir, bytes, mimeType, { name: "noise" });
    assert.equal(created, true);
    assert.equal(id, sha(bytes));
    assert.deepEqual(await info(await read(dir, id)), { format: "webp", width: 1000, height: 600, pages: 1 });
    assert.deepEqual(await info(await read(dir, id, { thumb: true })), { format: "webp", width: 480, height: 288, pages: 1 });
    assert.equal(stored.schema, 1);
    assert.equal(stored.stored.quality, 90);
    assert.deepEqual([stored.stored.width, stored.stored.height], [1000, 600]);
    assert.deepEqual([stored.thumb.width, stored.thumb.height], [480, 288]);
    assert.equal(stored.stored.bytes, (await read(dir, id)).length);
    assert.equal(stored.thumb.bytes, (await read(dir, id, { thumb: true })).length);
    assert.deepEqual(stored.original, { mimeType, bytes: bytes.length, name: "noise" });
    assert.deepEqual([stored.generation, stored.extra, stored.history], [{}, {}, undefined]);
    assert.deepEqual(await meta(dir, id), stored);
  }));
}

test("a GIF keeps its frames, and a small image is not enlarged for its thumbnail", () => withProject(async (dir) => {
  const { id } = await put(dir, await animatedGif(30, 20), "image/gif");
  assert.deepEqual(await info(await read(dir, id)), { format: "webp", width: 30, height: 20, pages: 2 });
  assert.deepEqual(await info(await read(dir, id, { thumb: true })), { format: "webp", width: 30, height: 20, pages: 2 });
  assert.deepEqual([(await meta(dir, id)).stored.height, (await meta(dir, id)).thumb.height], [20, 20]);
}));

test("put rotates by EXIF and drops the EXIF block", () => withProject(async (dir) => {
  // Orientation 6: the stored pixels are 40×20, shown rotated as 20×40.
  const bytes = await noise(40, 20).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  assert.equal((await sharp(bytes).metadata()).orientation, 6);
  const { id } = await put(dir, bytes, "image/jpeg");
  const stored = await sharp(await read(dir, id)).metadata();
  assert.deepEqual([stored.width, stored.height, stored.orientation, stored.exif], [20, 40, undefined, undefined]);
}));

test("bytes that do not match the claimed type, or cannot be decoded, are refused and leave nothing", () => withProject(async (dir) => {
  const png = await encoded["image/png"](3, 2);
  await rejects(put(dir, png, "image/jpeg"));
  await rejects(put(dir, png, "image/svg+xml"));
  await rejects(put(dir, png, "toString"));
  await rejects(put(dir, Buffer.alloc(0), "image/png"));
  // A valid header with nothing decodable behind it (the PNG fixture is a complete image).
  for (const fixture of fixtures.filter(({ name }) => name !== "PNG")) await rejects(put(dir, fixture.bytes, fixture.mimeType));
  await rejects(put(dir, png, "image/png", { generation: { prompt: 42 } }));
  await rejects(put(dir, png, "image/png", { name: 7 }));
  assert.deepEqual(await list(dir), []);
  assert.deepEqual(await readdir(join(dir, "files")), []);
}));

test("a bad chunk checksum is tolerated like a browser does, a cut-off file is not", () => withProject(async (dir) => {
  // The 1×1 PNG of the e2e fixtures: its IDAT CRC is wrong, yet browsers show it.
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/pkAAAAASUVORK5CYII=", "base64");
  const { meta: stored } = await put(dir, pixel, "image/png");
  assert.deepEqual([stored.stored.width, stored.stored.height], [1, 1]);
  const png = await encoded["image/png"](200, 100);
  await rejects(put(dir, png.subarray(0, png.length / 2), "image/png"));
}));

test("uploads over 32 MiB are refused before any work", () => withProject(async (dir) => {
  const big = Buffer.alloc(32 * 1024 * 1024 + 1);
  big.set(fixtures[0].bytes);
  await assert.rejects(put(dir, big, "image/png"), (error) => error.status === 400 && /32MiB/.test(error.message));
}));

test("every prefix of every fixture gives a size or a 400, never another error", () => {
  for (const fixture of fixtures) {
    for (let length = 0; length < fixture.bytes.length; length += 1) {
      try {
        imageSize(fixture.bytes.subarray(0, length), fixture.mimeType);
      } catch (error) {
        assert.equal(error.status, 400, `${fixture.name} cut to ${length} bytes: ${error.message}`);
      }
    }
  }
});

test("imageSize reads a JPEG past DHT, JPG and DAC markers to the real frame", () => {
  assert.deepEqual(imageSize(jpeg(5, 3), "image/jpeg"), { width: 5, height: 3 });
  // C4, C8 and CC segments whose bytes would read as a 0x0102 by 0x0304 frame if taken for one.
  const segment = (marker) => [0xff, marker, 0, 9, 8, 1, 2, 3, 4, 3, 1];
  const decoys = Buffer.from([
    0xff, 0xd8, ...segment(0xc4), ...segment(0xc8), ...segment(0xcc),
    0xff, 0xc0, 0, 17, 8, ...u16be(3), ...u16be(5), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9,
  ]);
  assert.deepEqual(imageSize(decoys, "image/jpeg"), { width: 5, height: 3 });
  // Without a frame marker before the scan there is no size.
  const noFrame = Buffer.from([0xff, 0xd8, 0xff, 0xc8, 0, 2, 0xff, 0xcc, 0, 2, 0xff, 0xda, 0, 2]);
  assert.throws(() => imageSize(noFrame, "image/jpeg"), (error) => error.status === 400);
});

test("the same bytes again give the same id, no second file, and merge metadata with history", () => withProject(async (dir) => {
  const bytes = await encoded["image/png"](64, 48);
  const first = await put(dir, bytes, "image/png", { name: "a.png", generation: { model: "m1", seed: 1 }, extra: { take: 1 } });
  const second = await put(dir, Uint8Array.from(bytes), "image/png", { generation: { seed: 2, prompt: "다시" }, extra: { ok: true } });
  assert.equal(second.id, first.id);
  assert.equal(second.created, false);
  assert.deepEqual(second.meta.generation, { model: "m1", seed: 2, prompt: "다시" });
  assert.deepEqual(second.meta.extra, { take: 1, ok: true });
  assert.deepEqual(second.meta.original, first.meta.original);
  assert.deepEqual(second.meta.stored, first.meta.stored);
  assert.deepEqual(second.meta.history.map(({ at, ...entry }) => entry), [{ generation: { model: "m1", seed: 1 }, extra: { take: 1 } }]);
  const patched = await patchMeta(dir, first.id, { extra: { note: "고침" } });
  assert.deepEqual(patched.extra, { take: 1, ok: true, note: "고침" });
  assert.equal(patched.history.length, 2);
  assert.deepEqual(await meta(dir, first.id), patched);
  assert.equal(await patchMeta(dir, "0".repeat(64), { extra: {} }), null);
  await rejects(patchMeta(dir, first.id, { generation: { mood: "x" } }));
  assert.equal((await list(dir)).length, 1);
  // A name is the upload's original.name, replaced or cleared by a rename and kept by a later upload (FCV-099).
  const renamed = await renameFile(dir, first.id, "  새벽 부두  ");
  assert.equal(renamed.original.name, "새벽 부두");
  assert.deepEqual({ ...renamed, original: first.meta.original }, { ...patched, original: first.meta.original });
  assert.equal((await put(dir, bytes, "image/png", { name: "다른 이름.png" })).meta.original.name, "새벽 부두");
  assert.equal("name" in (await renameFile(dir, first.id, "")).original, false);
  assert.equal(await renameFile(dir, "0".repeat(64), "x"), null);
  await rejects(renameFile(dir, first.id, "가".repeat(101)), (error) => error.code === "invalid_name" && error.status === 400);
  await rejects(renameFile(dir, first.id, "두\n줄"), (error) => error.code === "invalid_name");
  await rejects(renameFile(dir, first.id, 7), (error) => error.code === "invalid_name");
}));

test("writes are atomic: no temp files, and a set without its json does not count", () => withProject(async (dir) => {
  const images = await Promise.all([encoded["image/png"](5, 5), encoded["image/jpeg"](6, 5), animatedGif(4, 3)]);
  const ids = [];
  for (const [index, mimeType] of ["image/png", "image/jpeg", "image/gif"].entries()) ids.push((await put(dir, images[index], mimeType)).id);
  await put(dir, images[0], "image/png", { extra: { again: true } });
  const names = (await readdir(join(dir, "files"))).toSorted();
  assert.deepEqual(names, ids.flatMap((id) => [`${id}.json`, `${id}.thumb.webp`, `${id}.webp`]).toSorted());
  // The json is written last; a webp left by an interrupted write is not a stored file.
  await rm(join(dir, "files", `${ids[0]}.json`));
  assert.equal(await has(dir, ids[0]), false);
  assert.equal(await read(dir, ids[0]), null);
  const again = await put(dir, images[0], "image/png");
  assert.equal(again.created, true);
}));

test("read, meta and has answer null or false for a missing file and refuse ids that are not sha256", () => withProject(async (dir) => {
  const missing = "0".repeat(64);
  assert.equal(await meta(dir, missing), null);
  assert.equal(await read(dir, missing), null);
  assert.equal(await has(dir, missing), false);
  for (const bad of ["../board", "A".repeat(64), "abc", 7]) {
    await rejects(meta(dir, bad));
    await rejects(read(dir, bad));
  }
  assert.deepEqual(await list(dir), []);
}));

test("unused lists the files that no board's nodes or decorations refer to", () => withProject(async (dir) => {
  const [image, decoration, orphan] = await Promise.all([[5, 5], [6, 5], [7, 5]].map(async ([w, h]) =>
    (await put(dir, await encoded["image/png"](w, h), "image/png")).id));
  const board = (fields) => ({ type: "fronycanvas-board", version: 2, nodes: [], containers: [], edges: [], decorations: [], ...fields });
  const boards = [
    board({ nodes: [{ id: "a", title: "a", body: "", props: [], image }] }),
    board({ decorations: [{ id: "pic", type: "image", fileId: decoration }, { kind: "link", id: "l", from: "a", to: "pic" }] }),
  ];
  assert.deepEqual(await unused(dir, boards), [orphan]);
  assert.deepEqual((await unused(dir, [boards[0]])).toSorted(), [decoration, orphan].toSorted());
  assert.equal((await unused(dir, [])).length, 3);
  assert.equal((await list(dir)).length, 3);
}));

test("unused counts the files in image candidate sidecars, which outlive their node", () => withProject(async (dir) => {
  const [kept, refined, orphan] = await Promise.all([[5, 5], [6, 5], [7, 5]].map(async ([w, h]) =>
    (await put(dir, await encoded["image/png"](w, h), "image/png")).id));
  const canvas = join(dir, "canvases", "c1");
  await mkdir(canvas, { recursive: true });
  await updateSet(canvas, "gone-node", (set) => addRefine(addRetrieval(set, kept), kept, refined));
  // The node is no longer on any board; its sidecar still holds both files.
  assert.deepEqual(await unused(dir, []), [orphan]);
}));

test("unused counts the files that only an edit history snapshot still refers to", () => withProject(async (dir) => {
  const [earlier, decoration, orphan] = await Promise.all([[5, 5], [6, 5], [7, 5]].map(async ([w, h]) =>
    (await put(dir, await encoded["image/png"](w, h), "image/png")).id));
  const history = join(dir, "canvases", "c1", "history");
  await mkdir(history, { recursive: true });
  const snapshot = {
    type: "fronycanvas-board", version: 2, nodes: [{ id: "a", title: "a", body: "", props: [], image: earlier }],
    containers: [], edges: [], decorations: [{ id: "pic", type: "image", fileId: decoration }],
  };
  await writeFile(join(history, "2026-12-15T09-00-00.000Z-0123456789ab.json"), JSON.stringify(snapshot));
  // The live board no longer shows either image; the snapshot keeps both.
  assert.deepEqual(await unused(dir, []), [orphan]);
}));

test("updateSet runs one change at a time per sidecar, so parallel adds all land, each with its own number", () => withProject(async (dir) => {
  const canvas = join(dir, "canvases", "c1");
  await mkdir(canvas, { recursive: true });
  const id = (n) => n.toString(16).padStart(64, "0");
  const results = await Promise.allSettled(Array.from({ length: 25 }, (_, n) =>
    updateSet(canvas, "node", async (set) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return addRetrieval(set, id(n + 1));
    })));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 25);
  const stored = (await readSet(canvas, "node")).retrieval;
  assert.deepEqual(stored.map((item) => item.n), Array.from({ length: 25 }, (_, n) => n + 1));
  assert.deepEqual(await readSet(canvas, "other"), emptySet("other"));
  assert.deepEqual((await readdir(join(canvas, "images"))).toSorted(), ["node.json"]);
  await assert.rejects(readSet(canvas, "../escape"), (error) => error.status === 404);
}));

test("size check: a 1024×1024 PNG of noise and of a smooth gradient, before and after conversion", (t) => withProject(async (dir) => {
  const size = 1024;
  const raw = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 3;
      raw[at] = (x / size) * 255;
      raw[at + 1] = (y / size) * 255;
      raw[at + 2] = 128 + 127 * Math.sin((x + y) / 160);
    }
  }
  const images = {
    noise: await noise(size, size).png().toBuffer(),
    gradient: await sharp(raw, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer(),
  };
  for (const [name, png] of Object.entries(images)) {
    const { meta: stored } = await put(dir, png, "image/png");
    t.diagnostic(`${name}: PNG ${png.length} B -> WebP ${stored.stored.bytes} B -> thumb ${stored.thumb.bytes} B`);
    assert.ok(stored.stored.bytes < png.length);
    assert.ok(stored.thumb.bytes < stored.stored.bytes);
    assert.deepEqual([stored.stored.width, stored.thumb.width], [1024, 480]);
  }
}));
