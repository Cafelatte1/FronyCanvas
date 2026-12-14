import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { emptyBoard, validateBoard } from "../shared/board.mjs";

// A procedurally made noise PNG, so every image check runs on real, decodable bytes.
const noisePng = (width, height) => sharp({
  create: { width, height, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 50 } },
}).png().toBuffer();
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

// A v1 board in the shape saved before FCV-017; saves and restores migrate it to v2.
const v1Board = (fields) => ({
  type: "fronycanvas-board", version: 1, items: [], links: [], files: {}, startSceneId: null,
  viewport: { x: 0, y: 0, zoom: 1 }, ...fields,
});

let processHandle;
let dataDir;
let base;

async function startServer(env) {
  const child = spawn(process.execPath, ["backend/index.mjs"], {
    cwd: process.cwd(),
    env: { ...env, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  let output = "";
  for await (const chunk of child.stdout) {
    output += chunk.toString();
    const match = output.match(/listening on 127\.0\.0\.1:(\d+)/);
    if (match) return { child, base: `http://127.0.0.1:${match[1]}/api/projects` };
  }
  assert.fail("test server did not start");
}

async function stopServer(child) {
  if (child?.exitCode === null) {
    child.kill("SIGTERM");
    await once(child, "exit");
  }
}

function withoutNameVariables() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(FRONY|MY)CANVAS_/.test(name)));
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "fronycanvas-api-test-"));
  ({ child: processHandle, base } = await startServer({
    ...withoutNameVariables(), FRONYCANVAS_DATA_DIR: dataDir, FRONYCANVAS_HOST: "127.0.0.1",
  }));
});

after(async () => {
  await stopServer(processHandle);
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

async function request(path, method = "GET", data, headers = {}) {
  return fetch(base + path, {
    method,
    headers: { ...(data === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}

async function created(path, data) {
  const response = await request(path, "POST", data);
  assert.equal(response.status, 201, await response.clone().text());
  return response.json();
}

test("conflicting parallel saves cannot overwrite the newer canvas", async () => {
  const project = await created("", { name: "Concurrent" });
  const canvas = await created(`/${project.id}/canvases`, { name: "Board" });
  const path = `/${project.id}/canvases/${canvas.id}`;
  const initial = await request(path);
  const tag = initial.headers.get("etag");
  assert.match(tag, /^"[a-f0-9]{64}"$/);
  assert.equal((await request(path, "PUT", emptyBoard())).status, 428);
  const first = { ...emptyBoard(), viewport: { x: 10, y: 0, zoom: 1 } };
  const second = { ...emptyBoard(), viewport: { x: 20, y: 0, zoom: 1 } };
  const responses = await Promise.all([
    request(path, "PUT", first, { "If-Match": tag }),
    request(path, "PUT", second, { "If-Match": tag }),
  ]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [204, 412]);
  const storedResponse = await request(path);
  const stored = await storedResponse.json();
  const successful = responses[0].status === 204 ? first : second;
  assert.deepEqual(stored, successful);
  assert.equal(storedResponse.headers.get("etag"), responses.find((response) => response.status === 204).headers.get("etag"));
  assert.notEqual(storedResponse.headers.get("etag"), tag);
});

test("backup and restore preserve scenes, images, legacy bytes and archived canvases", async () => {
  const project = await created("", { name: "영화", description: "# 메모\n사진과 이야기" });
  const png = await noisePng(40, 30);
  const dataURL = "data:image/png;base64," + png.toString("base64");
  const board = v1Board({
    items: [{ id: "pic", type: "image", x: 10, y: 20, width: 80, height: 60, fileId: "file1" }],
    files: { file1: { mimeType: "image/png", dataURL } },
  });
  const canvas = await created(`/${project.id}/canvases`, {
    name: "현재", board,
    legacy: { type: "excalidraw", version: 2, elements: [], appState: {}, files: {} },
  });
  // Stored boards hold a ref to the converted file, not the inline image (FCV-023).
  const stored = await (await request(`/${project.id}/canvases/${canvas.id}`)).json();
  assert.equal(stored.decorations[0].fileId, sha(png));
  assert.deepEqual(stored.files, {});
  const archived = await created(`/${project.id}/canvases`, { name: "지난 작업" });
  const originalPath = `/${project.id}/canvases/${canvas.id}/original`;
  const original = await (await request(originalPath)).text();
  const archivedPath = `/${project.id}/canvases/${archived.id}/archive`;
  assert.equal((await request(archivedPath, "PUT", { archived: true })).status, 200);
  const detail = await (await request(`/${project.id}`)).json();
  assert.deepEqual(detail.canvases.map((row) => row.id), [canvas.id]);
  assert.deepEqual(detail.archivedCanvases.map((row) => row.id), [archived.id]);
  assert.equal((await request(`/${project.id}/canvases/${archived.id}`)).status, 409);
  const backupResponse = await request(`/${project.id}/backup`);
  assert.equal(backupResponse.status, 200);
  const backup = await backupResponse.json();
  assert.equal(backup.project.description, "# 메모\n사진과 이야기");
  assert.equal(backup.canvases.find((c) => c.name === "현재").legacy, original);
  assert.equal(backup.canvases.find((c) => c.name === "현재").board.version, 2);
  // A backup inlines the stored WebP under its id, so it is self-contained.
  const backedUp = backup.canvases.find((c) => c.name === "현재").board;
  assert.equal(backedUp.decorations[0].fileId, sha(png));
  assert.match(backedUp.files[sha(png)].dataURL, /^data:image\/webp;base64,/);
  assert.equal(backup.canvases.find((c) => c.name === "지난 작업").archived, true);
  const restored = await created("/import", backup);
  assert.notEqual(restored.id, project.id);
  assert.equal(restored.canvases.length, 1);
  assert.equal(restored.archivedCanvases.length, 1);
  const restoredPath = `/${restored.id}/canvases/${restored.canvases[0].id}`;
  // The restored project stores the backup's WebP again, under the sha256 of those bytes.
  const webp = Buffer.from(backedUp.files[sha(png)].dataURL.split(",")[1], "base64");
  const migrated = validateBoard(board);
  assert.deepEqual(migrated.decorations, board.items);
  assert.deepEqual(await (await request(restoredPath)).json(), {
    ...migrated, files: {}, decorations: [{ ...board.items[0], fileId: sha(webp) }],
  });
  assert.equal((await request(`/${restored.id}/files/${sha(webp)}`)).status, 200);
  assert.equal(await (await request(restoredPath + "/original")).text(), original);
  assert.equal((await request(`/${restored.id}/canvases/${restored.archivedCanvases[0].id}/archive`, "PUT", { archived: false })).status, 200);
  assert.equal((await (await request(`/${restored.id}`)).json()).canvases.length, 2);
  assert.equal((await request(`/${project.id}/archive`, "PUT", { archived: true })).status, 200);
  const projects = await (await request("")).json();
  const trash = await (await request("/trash")).json();
  assert.equal(projects.some((p) => p.id === project.id), false);
  assert.equal(trash.some((p) => p.id === project.id), true);
  assert.equal((await request(`/${project.id}/description`, "PUT", { description: "overwrite" })).status, 409);
  assert.equal((await request(`/${project.id}/archive`, "PUT", { archived: false })).status, 200);
  assert.equal((await (await request(`/${project.id}`)).json()).description, "# 메모\n사진과 이야기");
});

test("bad project imports and cross-origin requests leave no partial projects", async () => {
  const before = await readdir(join(dataDir, "projects"));
  const response = await request("/import", "POST", {
    type: "fronycanvas-project", version: 1,
    project: { name: "Invalid", description: "test" },
    canvases: [{ name: "valid", board: emptyBoard() }, { name: "invalid", board: { type: "bad" } }],
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await readdir(join(dataDir, "projects")), before);
  assert.equal((await request("", "POST", { name: "cross origin" }, { Origin: "https://attacker.example" })).status, 403);
});

test("project and canvas renaming and archive transitions reject invalid mutations", async () => {
  const project = await created("", { name: "Before" });
  const canvas = await created(`/${project.id}/canvases`, { name: "Canvas" });
  const namePath = `/${project.id}/name`;
  assert.equal((await request(namePath, "PUT", { name: "After" })).status, 200);
  assert.equal((await (await request(`/${project.id}`)).json()).name, "After");
  const canvasPath = `/${project.id}/canvases/${canvas.id}`;
  assert.equal((await request(canvasPath + "/archive", "PUT", { archived: true })).status, 200);
  assert.equal((await request(canvasPath + "/name", "PUT", { name: "Not allowed" })).status, 409);
  assert.equal((await request(canvasPath + "/archive", "PUT", { archived: false })).status, 200);
  assert.equal((await request(canvasPath + "/name", "PUT", { name: "Restored" })).status, 200);
});

test("boards and backups saved as MyCanvas still load and are written under the new names", async () => {
  assert.equal(emptyBoard().type, "fronycanvas-board");
  assert.equal(emptyBoard().version, 2);
  const legacyBoard = v1Board({
    type: "mycanvas-board", viewport: { x: 5, y: 0, zoom: 1 }, startSceneId: "a",
    items: [
      { id: "a", type: "scene", x: 0, y: 0, width: 244, height: 165, title: "옛 장면", markdown: "본문", name: "이름표" },
      { id: "b", type: "scene", x: 300, y: 0, width: 244, height: 165, title: "다음" },
    ],
    links: [{ id: "ab", from: "a", to: "b", kind: "story", label: "간다", order: 1 }],
  });
  const project = await created("", { name: "Legacy" });
  const canvas = await created(`/${project.id}/canvases`, { name: "Old board" });
  const path = `/${project.id}/canvases/${canvas.id}`;
  const tag = (await request(path)).headers.get("etag");
  assert.equal((await request(path, "PUT", legacyBoard, { "If-Match": tag })).status, 204);
  const stored = await (await request(path)).json();
  assert.deepEqual(stored, validateBoard(legacyBoard));
  assert.equal(stored.type, "fronycanvas-board");
  assert.equal(stored.start, "a");
  assert.deepEqual(stored.nodes[0], { id: "a", title: "옛 장면", body: "본문", props: [{ key: "이름", value: "이름표" }] });
  assert.deepEqual(stored.edges.map(({ from, to, title }) => [from, to, title]), [["a", "b", "간다"]]);

  const restored = await created("/import", {
    type: "mycanvas-project", version: 1,
    project: { name: "Old backup", description: "" },
    canvases: [{ name: "Old canvas", board: legacyBoard }],
  });
  const restoredBoard = await (await request(`/${restored.id}/canvases/${restored.canvases[0].id}`)).json();
  assert.equal(restoredBoard.type, "fronycanvas-board");
  assert.equal(restoredBoard.version, 2);
  assert.equal(restoredBoard.nodes.length, 2);
  const backupResponse = await request(`/${restored.id}/backup`);
  assert.match(backupResponse.headers.get("content-disposition"), /fronycanvas-project\.json/);
  assert.equal((await backupResponse.json()).type, "fronycanvas-project");
});

test("MYCANVAS_ environment variables still configure the server", async () => {
  const legacyDir = await mkdtemp(join(tmpdir(), "fronycanvas-legacy-env-"));
  let legacy;
  try {
    legacy = await startServer({ ...withoutNameVariables(), MYCANVAS_DATA_DIR: legacyDir, MYCANVAS_HOST: "127.0.0.1" });
    const response = await fetch(legacy.base, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Legacy env" }),
    });
    assert.equal(response.status, 201);
    assert.equal((await readdir(join(legacyDir, "projects"))).length, 1);
  } finally {
    await stopServer(legacy?.child);
    await rm(legacyDir, { recursive: true, force: true });
  }
});

test("images upload, convert to WebP with a thumbnail and carry metadata", async () => {
  const project = await created("", { name: "Images" });
  const files = `/${project.id}/files`;
  const png = await noisePng(1200, 600);
  const generation = {
    model: "gpt-image-1", provider: "OpenAI", tool: "Codex CLI", toolVersion: "0.171.0",
    createdAt: "2026-12-14T09:30:00Z", prompt: "눈 덮인 산장", negativePrompt: "text", seed: 48213,
    size: "1200x600", quality: "high", style: "watercolor", upscale: 2, references: ["a".repeat(64)],
  };
  const upload = { data: png.toString("base64"), mimeType: "image/png", name: "cabin.png", generation, extra: { scene: 3 } };
  const first = await request(files, "POST", upload);
  assert.equal(first.status, 201, await first.clone().text());
  const { id, meta } = await first.json();
  assert.equal(id, sha(png));
  assert.equal(meta.schema, 1);
  assert.deepEqual({ ...meta.stored, bytes: 0, storedAt: "" }, {
    mimeType: "image/webp", width: 1200, height: 600, bytes: 0, quality: 90, storedAt: "",
  });
  assert.deepEqual({ ...meta.thumb, bytes: 0 }, { mimeType: "image/webp", width: 480, height: 240, bytes: 0 });
  assert.deepEqual(meta.original, { mimeType: "image/png", bytes: png.length, name: "cabin.png" });
  assert.deepEqual(meta.generation, generation);
  assert.deepEqual(meta.extra, { scene: 3 });

  for (const [path, width] of [[`${files}/${id}`, 1200], [`${files}/${id}/thumb`, 480]]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/webp");
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    const info = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    assert.deepEqual([info.format, info.width], ["webp", width]);
  }
  assert.deepEqual(await (await request(`${files}/${id}/meta`)).json(), meta);

  const patched = await request(`${files}/${id}/meta`, "PATCH", { extra: { approved: true } });
  assert.equal(patched.status, 200);
  assert.deepEqual((await patched.json()).extra, { scene: 3, approved: true });

  const again = await request(files, "POST", { ...upload, generation: { seed: 7 } });
  assert.equal(again.status, 200);
  const merged = (await again.json()).meta;
  assert.equal(merged.generation.seed, 7);
  assert.equal(merged.generation.model, "gpt-image-1");
  assert.equal(merged.history.length, 2);
  assert.equal(merged.history[1].generation.seed, 48213);
  const names = await readdir(join(dataDir, "projects", project.id, "files"));
  assert.deepEqual(names.toSorted(), [`${id}.json`, `${id}.thumb.webp`, `${id}.webp`]);
});

test("image requests answer 400, 404 and 415 with a reason", async () => {
  const project = await created("", { name: "Image errors" });
  const files = `/${project.id}/files`;
  const png = (await noisePng(8, 8)).toString("base64");
  const status = async (...args) => (await request(...args)).status;
  assert.equal(await status(`${files}/${"0".repeat(64)}`), 404);
  assert.equal(await status(`${files}/${"0".repeat(64)}/thumb`), 404);
  assert.equal(await status(`${files}/${"0".repeat(64)}/meta`), 404);
  assert.equal(await status(`${files}/${"0".repeat(64)}/meta`, "PATCH", { extra: {} }), 404);
  assert.equal(await status(`${files}/not-a-sha`), 400);
  assert.equal(await status(`${files}/${"A".repeat(64)}/meta`), 400);
  assert.equal(await status(files, "POST", { data: png, mimeType: "image/jpeg" }), 400);
  assert.equal(await status(files, "POST", { data: png, mimeType: "image/svg+xml" }), 400);
  assert.equal(await status(files, "POST", { data: "not base64!", mimeType: "image/png" }), 400);
  assert.equal(await status(files, "POST", { data: png, mimeType: "image/png", generation: { seed: 1.5 } }), 400);
  const unknown = await request(files, "POST", { data: png, mimeType: "image/png", generation: { mood: "calm" } });
  assert.equal(unknown.status, 400);
  assert.match((await unknown.json()).error, /"mood".*extra/);
  assert.equal(await status(`/${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}/files`, "POST", { data: png, mimeType: "image/png" }), 404);
  const patch = await fetch(`${base}${files}/${"0".repeat(64)}/meta`, { method: "PATCH", body: "{}" });
  assert.equal(patch.status, 415);
});

test("a saved board stores its inline images and refuses a ref the store does not have", async () => {
  const project = await created("", { name: "Refs" });
  const canvas = await created(`/${project.id}/canvases`, { name: "Board" });
  const path = `/${project.id}/canvases/${canvas.id}`;
  const png = await noisePng(20, 10);
  const node = { id: "a", title: "가", body: "", props: [], image: "local" };
  const board = { ...emptyBoard(), nodes: [node], files: { local: { mimeType: "image/png", dataURL: "data:image/png;base64," + png.toString("base64") } } };
  let tag = (await request(path)).headers.get("etag");
  const saved = await request(path, "PUT", board, { "If-Match": tag });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { files: { local: sha(png) } });
  const stored = await (await request(path)).json();
  assert.deepEqual(stored, { ...board, nodes: [{ ...node, image: sha(png) }], files: {} });
  tag = saved.headers.get("etag");
  // Saving the ref form again changes nothing in the store.
  const plain = await request(path, "PUT", stored, { "If-Match": tag });
  assert.equal(plain.status, 204);
  tag = plain.headers.get("etag");
  const missing = await request(path, "PUT", { ...stored, nodes: [{ ...node, image: "f".repeat(64) }] }, { "If-Match": tag });
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).error, /이미지 1개/);
  assert.deepEqual(await (await request(path)).json(), stored);
});

// FCV-024: a node's image candidates.
async function canvasWithNode(name) {
  const project = await created("", { name });
  const node = { id: "scene-1", title: "산장", body: "", props: [] };
  const canvas = await created(`/${project.id}/canvases`, { name: "Board", board: { ...emptyBoard(), nodes: [node] } });
  const sets = `/${project.id}/canvases/${canvas.id}/images`;
  return { project, canvas, sets, set: `${sets}/scene-1` };
}

async function refusedWith(response, status, code) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(body.code, code);
  assert.match(body.message, /[가-힣]/);
  assert.equal(body.error, body.message);
  return body;
}

test("image candidate endpoints add, pick, refine and remove, and answer { set, meta }", async () => {
  const { project, canvas, sets, set } = await canvasWithNode("Candidates");
  const empty = await (await request(set)).json();
  assert.deepEqual(empty, { set: { schema: 1, node: "scene-1", retrieval: [], refine: {} }, meta: {} });

  // Upload and add in one call, with a full generation block.
  const generation = {
    model: "gpt-image-1", provider: "OpenAI", tool: "Codex CLI", toolVersion: "0.171.0", createdAt: "2026-12-14T09:30:00Z",
    prompt: "눈 덮인 산장", negativePrompt: "text", seed: 1, size: "64x48", quality: "high", style: "watercolor",
    upscale: 1, references: [],
  };
  const [a, b, c] = await Promise.all([[64, 48], [40, 60], [50, 50]].map(([w, h]) => noisePng(w, h)));
  const uploaded = await request(`${set}/retrieval`, "POST", { data: a.toString("base64"), mimeType: "image/png", name: "a.png", generation, extra: { 장면: 3 } });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const first = await uploaded.json();
  assert.deepEqual(first.set.retrieval.map((item) => [item.file, item.picked]), [[sha(a), false]]);
  assert.deepEqual(first.meta[sha(a)].generation, generation);
  assert.deepEqual(first.meta[sha(a)].extra, { 장면: 3 });

  // Or add a file already in the store by its id.
  const stored = await (await request(`/${project.id}/files`, "POST", { data: b.toString("base64"), mimeType: "image/png" })).json();
  const byId = await (await request(`${set}/retrieval`, "POST", { file: stored.id })).json();
  assert.equal(byId.set.retrieval[1].file, sha(b));
  await refusedWith(await request(`${set}/retrieval`, "POST", { file: sha(b) }), 409, "duplicate");
  await refusedWith(await request(`${set}/retrieval`, "POST", { file: "f".repeat(64) }), 404, "file_not_found");
  await refusedWith(await request(`${set}/retrieval`, "POST", { file: "nope" }), 400, "unknown_file");

  await refusedWith(await request(`${set}/refine/${sha(a)}`, "POST", { data: c.toString("base64"), mimeType: "image/png" }), 409, "not_picked");
  // The refused upload was not stored.
  assert.equal((await request(`/${project.id}/files/${sha(c)}/meta`)).status, 404);
  const picked = await (await request(`${set}/retrieval/${sha(a)}/picked`, "PUT", { picked: true })).json();
  assert.equal(picked.set.retrieval[0].picked, true);
  const refined = await (await request(`${set}/refine/${sha(a)}`, "POST", { data: c.toString("base64"), mimeType: "image/png", generation: { upscale: 2 } })).json();
  assert.deepEqual(refined.set.refine, { [sha(a)]: [{ file: sha(c), addedAt: refined.set.refine[sha(a)][0].addedAt }] });
  assert.equal(refined.meta[sha(c)].generation.upscale, 2);

  const unpick = await refusedWith(await request(`${set}/retrieval/${sha(a)}/picked`, "PUT", { picked: false }), 409, "has_refines");
  assert.equal(unpick.message, "Refine 이미지를 먼저 빼세요");
  await refusedWith(await request(`${set}/retrieval/${sha(a)}`, "DELETE"), 409, "has_refines");

  const listed = await (await request(sets)).json();
  assert.deepEqual(Object.keys(listed.sets), ["scene-1"]);
  assert.equal(listed.sets["scene-1"].retrieval.length, 2);

  const sidecar = join(dataDir, "projects", project.id, "canvases", canvas.id, "images", "scene-1.json");
  assert.deepEqual(JSON.parse(await readFile(sidecar, "utf8")), refined.set);

  assert.deepEqual((await (await request(`${set}/refine/${sha(a)}/${sha(c)}`, "DELETE")).json()).set.refine, {});
  await refusedWith(await request(`${set}/refine/${sha(a)}/${sha(c)}`, "DELETE"), 400, "unknown_file");
  const removed = await (await request(`${set}/retrieval/${sha(a)}`, "DELETE")).json();
  assert.deepEqual(removed.set.retrieval.map((item) => item.file), [sha(b)]);
  // Removing from the set keeps the stored file.
  assert.equal((await request(`/${project.id}/files/${sha(a)}/meta`)).status, 200);
});

test("image candidate limits hold through the API: the 21st file, a 3rd pick and a 6th Refine are refused", async () => {
  const { project, set } = await canvasWithNode("Candidate limits");
  const ids = [];
  for (let n = 0; n < 21; n += 1) {
    const png = await noisePng(8 + n, 8);
    ids.push((await (await request(`/${project.id}/files`, "POST", { data: png.toString("base64"), mimeType: "image/png" })).json()).id);
  }
  // Twenty-one parallel adds: the queue lets exactly twenty in.
  const responses = await Promise.all(ids.map((file) => request(`${set}/retrieval`, "POST", { file })));
  assert.equal(responses.filter((response) => response.status === 200).length, 20);
  await refusedWith(responses.find((response) => response.status !== 200), 409, "retrieval_full");
  const { set: full } = await (await request(set)).json();
  assert.equal(full.retrieval.length, 20);

  const [first, second, third] = full.retrieval.map((item) => item.file);
  for (const file of [first, second]) assert.equal((await request(`${set}/retrieval/${file}/picked`, "PUT", { picked: true })).status, 200);
  await refusedWith(await request(`${set}/retrieval/${third}/picked`, "PUT", { picked: true }), 409, "picks_full");
  await refusedWith(await request(`${set}/retrieval/${third}/picked`, "PUT", { picked: "yes" }), 400, "invalid_request");

  for (let n = 0; n < 5; n += 1) {
    const png = await noisePng(30, 10 + n);
    assert.equal((await request(`${set}/refine/${first}`, "POST", { data: png.toString("base64"), mimeType: "image/png" })).status, 200);
  }
  const sixth = await noisePng(31, 31);
  await refusedWith(await request(`${set}/refine/${first}`, "POST", { data: sixth.toString("base64"), mimeType: "image/png" }), 409, "refine_full");
  assert.equal((await request(`/${project.id}/files/${sha(sixth)}/meta`)).status, 404);
});

test("image candidates need a node in the stored board, and every API error carries a code", async () => {
  const { project, canvas, sets } = await canvasWithNode("Candidate errors");
  await refusedWith(await request(`${sets}/missing-node`), 404, "node_not_found");
  await refusedWith(await request(`${sets}/missing-node/retrieval`, "POST", { file: "a".repeat(64) }), 404, "node_not_found");
  await refusedWith(await request(`${sets}/bad%20id`), 404, "node_not_found");
  await refusedWith(await request(`/${project.id}/canvases/${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}/images/scene-1`), 404, "not_found");
  await refusedWith(await request(`${sets}/scene-1/retrieval`, "POST", { data: "", mimeType: "image/png" }), 400, "bad_request");
  await refusedWith(await request("/nowhere/at/all"), 404, "not_found");
  await refusedWith(await fetch(`${base}/${project.id}/name`, { method: "PUT", body: "{}" }), 415, "json_required");
  await refusedWith(await request(`/${project.id}/canvases/${canvas.id}`, "PUT", emptyBoard()), 428, "revision_required");
  await refusedWith(await request("", "POST", { name: "x" }, { Origin: "https://attacker.example" }), 403, "forbidden");
  const broken = await fetch(`${base}/${project.id}/name`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{" });
  await refusedWith(broken, 400, "invalid_json");
});
