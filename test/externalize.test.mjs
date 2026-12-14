import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { emptyBoard, validateBoard } from "../shared/board.mjs";
import { imageRefs, withFileRefs } from "../shared/board-graph.js";
import { externalize, inline } from "../backend/externalize.mjs";
import { has, put } from "../backend/file-store.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const noisePng = (width, height) => sharp({
  create: { width, height, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 50 } },
}).png().toBuffer();
const inlineFile = (bytes, name) => ({ mimeType: "image/png", ...(name && { name }), dataURL: "data:image/png;base64," + bytes.toString("base64") });
const node = (id, fields = {}) => ({ id, title: id, body: "", props: [], ...fields });

async function withProject(run) {
  const dir = await mkdtemp(join(tmpdir(), "fronycanvas-externalize-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("withFileRefs rewrites node and decoration refs and drops the mapped files only", () => {
  const board = {
    ...emptyBoard(),
    nodes: [node("a", { image: "k1" }), node("b")],
    decorations: [{ id: "d", type: "image", x: 0, y: 0, width: 1, height: 1, fileId: "k2" }],
    files: { k1: { mimeType: "image/png", dataURL: "data:image/png;base64," }, k2: { mimeType: "image/png", dataURL: "data:image/png;base64," } },
  };
  const next = withFileRefs(board, { k1: "1".repeat(64) });
  assert.equal(next.nodes[0].image, "1".repeat(64));
  assert.equal(next.nodes[1].image, undefined);
  assert.equal(next.decorations[0].fileId, "k2");
  assert.deepEqual(Object.keys(next.files), ["k2"]);
  assert.deepEqual(imageRefs(next).toSorted(), ["1".repeat(64), "k2"].toSorted());
});

test("validateBoard accepts refs to store ids next to inline files, and still refuses a dangling key", () => {
  const ref = "e".repeat(64);
  const board = { ...emptyBoard(), nodes: [node("a", { image: ref }), node("b", { image: "pic" })], files: { pic: inlineFile(Buffer.from("x")) } };
  assert.deepEqual(validateBoard(board).nodes, board.nodes);
  assert.throws(() => validateBoard({ ...board, nodes: [node("a", { image: "nope" })] }), (error) => error.status === 400);
  assert.throws(() => validateBoard({ ...board, nodes: [node("a", { image: "E".repeat(64) })] }), (error) => error.status === 400);
});

test("externalize stores inline files once, rewrites refs to their ids and empties files", () => withProject(async (dir) => {
  const [one, two] = await Promise.all([noisePng(30, 20), noisePng(20, 30)]);
  const board = validateBoard({
    ...emptyBoard(),
    nodes: [node("a", { image: "k1" }), node("b", { image: "k2" }), node("c", { image: "k3" })],
    decorations: [{ id: "d", type: "image", x: 0, y: 0, width: 30, height: 20, fileId: "k1" }],
    // k3 holds the same bytes as k1, so it stores nothing new.
    files: { k1: inlineFile(one, "one.png"), k2: inlineFile(two), k3: inlineFile(one) },
  });
  const result = await externalize(dir, board);
  assert.deepEqual(result.files, { k1: sha(one), k2: sha(two), k3: sha(one) });
  assert.deepEqual(result.stored.toSorted(), [sha(one), sha(two)].toSorted());
  assert.deepEqual(result.board.nodes.map((item) => item.image), [sha(one), sha(two), sha(one)]);
  assert.equal(result.board.decorations[0].fileId, sha(one));
  assert.deepEqual(result.board.files, {});
  assert.equal((await readdir(join(dir, "files"))).length, 6);
  validateBoard(result.board);

  // Saving the ref form again writes nothing and maps nothing.
  const again = await externalize(dir, result.board);
  assert.deepEqual([again.files, again.stored, again.board], [{}, [], result.board]);
}));

test("externalize keeps a stored id that comes back inline, and dry run writes nothing", () => withProject(async (dir) => {
  const png = await noisePng(10, 10);
  const { id } = await put(dir, png, "image/png");
  const pasted = validateBoard({ ...emptyBoard(), nodes: [node("a", { image: id })], files: { [id]: { mimeType: "image/webp", dataURL: "data:image/webp;base64,AAAA" } } });
  const result = await externalize(dir, pasted);
  assert.deepEqual(result.files, { [id]: id });
  assert.deepEqual(result.stored, []);

  const other = await noisePng(12, 10);
  const dry = await externalize(dir, validateBoard({ ...emptyBoard(), nodes: [node("a", { image: "k" })], files: { k: inlineFile(other) } }), { dryRun: true });
  assert.deepEqual(dry.files, { k: sha(other) });
  assert.equal(await has(dir, sha(other)), false);
}));

test("externalize refuses a ref the store does not have, before storing anything", () => withProject(async (dir) => {
  const png = await noisePng(10, 10);
  const board = validateBoard({
    ...emptyBoard(), nodes: [node("a", { image: "f".repeat(64) }), node("b", { image: "k" })], files: { k: inlineFile(png) },
  });
  await assert.rejects(externalize(dir, board), (error) => error.status === 400 && /없는 이미지 1개/.test(error.message));
  assert.equal(await has(dir, sha(png)), false);
}));

test("inline puts each stored image back as a WebP dataURL under its id", () => withProject(async (dir) => {
  const png = await noisePng(10, 10);
  const { id } = await put(dir, png, "image/png");
  const portable = await inline(dir, { ...emptyBoard(), nodes: [node("a", { image: id })] });
  assert.match(portable.files[id].dataURL, /^data:image\/webp;base64,/);
  assert.equal(portable.files[id].mimeType, "image/webp");
  validateBoard(portable);
}));
