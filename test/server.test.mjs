import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { unzipSync } from "fflate";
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
  // Keep reading stdout after start-up: the server logs every request there (FCV-043).
  let output = "";
  const port = await new Promise((resolve, reject) => {
    child.once("exit", () => reject(new Error("test server did not start")));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/listening on 127\.0\.0\.1:(\d+)/);
      if (match) resolve(match[1]);
    });
  });
  return { child, base: `http://127.0.0.1:${port}/api/projects` };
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

// Every stored file of a project, as { relative path: bytes }, with canvas folders named by canvas name.
async function storedTree(projectId) {
  const root = join(dataDir, "projects", projectId);
  const detail = await (await request(`/${projectId}`)).json();
  const tree = {};
  for (const name of await readdir(join(root, "files"))) tree[`files/${name}`] = await readFile(join(root, "files", name));
  for (const canvas of [...detail.canvases, ...detail.archivedCanvases]) {
    const dir = join(root, "canvases", canvas.id);
    tree[`${canvas.name}/board.json`] = await readFile(join(dir, "board.json"));
    for (const name of await readdir(join(dir, "images")).catch(() => [])) tree[`${canvas.name}/images/${name}`] = await readFile(join(dir, "images", name));
  }
  return tree;
}

test("a zip backup restores boards, candidate sets, files and metadata as they were, archived canvases included", async () => {
  const project = await created("", { name: "영화/백업", description: "# 메모\n사진과 이야기" });
  const story = await created(`/${project.id}/canvases`, { name: "현재" });
  const old = await created(`/${project.id}/canvases`, { name: "지난 작업" });
  await created(`/${project.id}/canvases`, { name: "다음 장" });
  const finalPng = await noisePng(64, 48);
  const generation = { model: "gpt-image-1", provider: "OpenAI", seed: 42, prompt: "눈 덮인 산장", createdAt: "2026-12-14T09:30:00Z" };
  const upload = async (png, fields = {}) =>
    (await created(`/${project.id}/files`, { data: png.toString("base64"), mimeType: "image/png", ...fields })).id;
  const finalId = await upload(finalPng, { name: "final.png", generation, extra: { 장면: "산장" } });
  assert.equal((await request(`/${project.id}/files/${finalId}/meta`, "PATCH", { extra: { 메모: "고침" } })).status, 200);
  const decoration = await upload(await noisePng(30, 30));
  const save = async (canvas, board) => {
    const path = `/${project.id}/canvases/${canvas.id}`;
    const tag = (await request(path)).headers.get("etag");
    assert.equal((await request(path, "PUT", board, { "If-Match": tag })).status, 204);
  };
  await save(story, { ...emptyBoard(), nodes: [
    { id: "cabin", title: "산장", body: "", props: [], image: finalId },
    { id: "road", title: "길", body: "", props: [] },
  ] });
  await save(old, { ...emptyBoard(), decorations: [{ id: "pic", type: "image", x: 0, y: 0, width: 30, height: 30, fileId: decoration }] });
  // Candidates: three drafts on one node, two of them with Refine images, and a draft on another.
  const sets = `/${project.id}/canvases/${story.id}/images`;
  const add = async (path, png) => (await (await request(path, "POST", { data: png.toString("base64"), mimeType: "image/png", generation: { tool: "Codex CLI" } })).json());
  await request(`${sets}/cabin/retrieval`, "POST", { file: finalId });
  const second = (await add(`${sets}/cabin/retrieval`, await noisePng(40, 40))).set.retrieval[1].file;
  await add(`${sets}/cabin/retrieval`, await noisePng(41, 40));
  await add(`${sets}/cabin/refine/${finalId}`, await noisePng(50, 30));
  await add(`${sets}/cabin/refine/${second}`, await noisePng(51, 30));
  await add(`${sets}/road/retrieval`, await noisePng(42, 40));
  assert.equal((await request(`/${project.id}/canvases/${old.id}/archive`, "PUT", { archived: true })).status, 200);

  const response = await request(`/${project.id}/backup`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/zip");
  assert.match(response.headers.get("content-disposition"), /filename="[^"]*\.fronycanvas-project\.zip"/);
  assert.match(decodeURIComponent(response.headers.get("content-disposition")), /영화_백업\.fronycanvas-project\.zip/);
  const zip = Buffer.from(await response.arrayBuffer());
  assert.equal(zip.subarray(0, 4).toString("latin1"), "PK\x03\x04");

  const restoring = await fetch(base + "/import", { method: "POST", headers: { "Content-Type": "application/zip" }, body: zip });
  assert.equal(restoring.status, 201, await restoring.clone().text());
  const restored = await restoring.json();
  assert.notEqual(restored.id, project.id);
  assert.equal(restored.name, "영화/백업");
  assert.equal(restored.description, "# 메모\n사진과 이야기");
  assert.deepEqual(restored.canvases.map((canvas) => canvas.name), ["현재", "다음 장"]);
  assert.deepEqual(restored.archivedCanvases.map((canvas) => canvas.name), ["지난 작업"]);
  const before = await storedTree(project.id);
  const after = await storedTree(restored.id);
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
  for (const [name, bytes] of Object.entries(before)) assert.ok(bytes.equals(after[name]), `${name} differs`);
  const meta = await (await request(`/${restored.id}/files/${finalId}/meta`)).json();
  assert.deepEqual(meta.generation, generation);
  assert.deepEqual(meta.extra, { 장면: "산장", 메모: "고침" });
  assert.equal(meta.history.length, 1);
  const set = (await (await request(`/${restored.id}/canvases/${restored.canvases[0].id}/images/cabin`)).json()).set;
  assert.deepEqual(set.retrieval.slice(0, 2).map((item) => item.file), [finalId, second]);
  assert.deepEqual(Object.keys(set.refine).sort(), [finalId, second].sort());
  assert.equal((await request(`/${restored.id}/files/${finalId}`)).status, 200);
});

test("node templates save, replace by name, rename and delete one at a time, and a zip backup restores them (FCV-077)", async () => {
  const project = await created("", { name: "Templates" });
  assert.deepEqual(project.templates, []);
  const path = `/${project.id}/templates`;
  const scene = {
    name: "Scene", title: "Scene title", type: "scene", body: "## Overview\n- place:", props: [{ key: "mood", value: "" }],
    layout: { width: 874, height: 1150, fill: "#fff8d6" },
  };
  const first = await request(path, "POST", scene);
  assert.equal(first.status, 201);
  const { templates: [saved], replaced } = await first.json();
  assert.equal(replaced, false);
  assert.deepEqual({ ...saved, id: undefined }, { ...scene, id: undefined });

  // The same name replaces the template and keeps its id.
  const again = await request(path, "POST", { ...scene, body: "## Overview\n- place:\n- time:" });
  assert.equal(again.status, 200);
  const replacedList = (await again.json()).templates;
  assert.equal(replacedList.length, 1);
  assert.equal(replacedList[0].id, saved.id);
  assert.match(replacedList[0].body, /time:/);
  const line = (await created(path, { name: "Line", title: "Line", body: "- speaker:", props: [], layout: {} })).templates[1];

  // A place, an image or a body past the app's limit is no part of a template.
  for (const bad of [
    { ...scene, name: "Placed", layout: { x: 10, y: 20 } },
    { ...scene, name: "Pictured", image: "a".repeat(64) },
    { ...scene, name: "Long", body: "x".repeat(20_001) },
    { ...scene, name: " " },
  ]) {
    const response = await request(path, "POST", bad);
    if (bad.image) assert.equal(response.status, 201, "an unknown field is left out, not stored");
    else assert.equal(response.status, 400, bad.name);
  }
  let list = (await (await request(`/${project.id}`)).json()).templates;
  assert.deepEqual(list.map((item) => item.name), ["Scene", "Line", "Pictured"]);
  assert.equal(list[2].image, undefined);

  const rename = (id, name) => request(`${path}/${id}/name`, "PUT", { name });
  assert.equal((await rename(line.id, "Scene")).status, 409);
  assert.equal((await rename("missing", "Other")).status, 404);
  assert.equal((await rename(line.id, "Dialogue")).status, 200);
  assert.equal((await request(`${path}/${list[2].id}`, "DELETE")).status, 200);
  list = (await (await request(`/${project.id}`)).json()).templates;
  assert.deepEqual(list.map((item) => item.name), ["Scene", "Dialogue"]);

  // Five at most: a sixth is refused, while saving over one of the five still works.
  for (const name of ["Third", "Fourth", "Fifth"]) await created(path, { ...scene, name });
  const sixth = await request(path, "POST", { ...scene, name: "Sixth" });
  assert.equal(sixth.status, 409);
  assert.equal((await sixth.json()).code, "too_many_templates");
  assert.equal((await request(path, "POST", { ...scene, name: "Fifth", body: "new" })).status, 200);
  list = (await (await request(`/${project.id}`)).json()).templates;
  assert.equal(list.length, 5);

  const zip = Buffer.from(await (await request(`/${project.id}/backup`)).arrayBuffer());
  assert.ok(unzipSync(zip)["templates.json"]);
  const restored = await (await fetch(base + "/import", { method: "POST", headers: { "Content-Type": "application/zip" }, body: zip })).json();
  assert.deepEqual(restored.templates, list);
  // A project without templates backs up without the file.
  const plain = await created("", { name: "No templates" });
  assert.equal(unzipSync(Buffer.from(await (await request(`/${plain.id}/backup`)).arrayBuffer()))["templates.json"], undefined);
});

test("a zip backup keeps Excalidraw originals, with or without a saved board", async () => {
  const project = await created("", { name: "옛 그림" });
  const scene = { type: "excalidraw", version: 2, elements: [], appState: {}, files: {} };
  const saved = await created(`/${project.id}/canvases`, { name: "저장한 그림", scene, board: emptyBoard() });
  const unsaved = await created(`/${project.id}/canvases`, { name: "원본만", scene });
  const original = async (projectId, canvasId) => (await request(`/${projectId}/canvases/${canvasId}/original`)).text();
  const zip = Buffer.from(await (await request(`/${project.id}/backup`)).arrayBuffer());
  const restoring = await fetch(base + "/import", { method: "POST", headers: { "Content-Type": "application/zip" }, body: zip });
  assert.equal(restoring.status, 201, await restoring.clone().text());
  const restored = await restoring.json();
  assert.deepEqual(restored.canvases.map((canvas) => canvas.name), ["저장한 그림", "원본만"]);
  assert.equal(await original(restored.id, restored.canvases[0].id), await original(project.id, saved.id));
  assert.equal(await original(restored.id, restored.canvases[1].id), await original(project.id, unsaved.id));
  assert.deepEqual(await (await request(`/${restored.id}/canvases/${restored.canvases[0].id}`)).json(), emptyBoard());
});

test("an uploaded zip is checked before anything is written", async () => {
  const before = await readdir(join(dataDir, "projects"));
  const refused = await request("/import", "POST", undefined, { "Content-Type": "application/zip" });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).code, "invalid_archive");
  const notZip = await fetch(base + "/import", { method: "POST", headers: { "Content-Type": "application/zip" }, body: "PK not really" });
  assert.equal(notZip.status, 400);
  const plain = await fetch(base + "/import", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "x" });
  assert.equal(plain.status, 415);
  assert.deepEqual(await readdir(join(dataDir, "projects")), before);
});

test("a JSON backup from before FCV-026 still restores its boards, inline images, originals and archived canvases", async () => {
  const png = await noisePng(40, 30);
  const board = v1Board({
    items: [{ id: "pic", type: "image", x: 10, y: 20, width: 80, height: 60, fileId: "file1" }],
    files: { file1: { mimeType: "image/png", dataURL: "data:image/png;base64," + png.toString("base64") } },
  });
  const original = JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }, null, 2) + "\n";
  const restored = await created("/import", {
    type: "fronycanvas-project", version: 1,
    project: { name: "옛 백업", description: "# 메모" },
    canvases: [{ name: "현재", board, legacy: original }, { name: "지난 작업", board: emptyBoard(), archived: true }],
  });
  assert.equal(restored.description, "# 메모");
  assert.equal(restored.canvases.length, 1);
  assert.equal(restored.archivedCanvases.length, 1);
  const restoredPath = `/${restored.id}/canvases/${restored.canvases[0].id}`;
  // The v1 image item restores as a node holding the stored image (FCV-033).
  const migrated = validateBoard(board);
  assert.deepEqual(await (await request(restoredPath)).json(), {
    ...migrated, files: {}, nodes: [{ id: "pic", title: "", body: "", image: sha(png), props: [] }],
  });
  assert.equal((await request(`/${restored.id}/files/${sha(png)}`)).status, 200);
  assert.equal(await (await request(restoredPath + "/original")).text(), original);
  assert.equal((await request(`/${restored.id}/canvases/${restored.archivedCanvases[0].id}/archive`, "PUT", { archived: false })).status, 200);
  assert.equal((await (await request(`/${restored.id}`)).json()).canvases.length, 2);
  assert.equal((await request(`/${restored.id}/archive`, "PUT", { archived: true })).status, 200);
  const projects = await (await request("")).json();
  const trash = await (await request("/trash")).json();
  assert.equal(projects.some((p) => p.id === restored.id), false);
  assert.equal(trash.some((p) => p.id === restored.id), true);
  assert.equal((await request(`/${restored.id}/description`, "PUT", { description: "overwrite" })).status, 409);
  assert.equal((await request(`/${restored.id}/archive`, "PUT", { archived: false })).status, 200);
  assert.equal((await (await request(`/${restored.id}`)).json()).description, "# 메모");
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
  assert.match(backupResponse.headers.get("content-disposition"), /Old backup\.fronycanvas-project\.zip/);
  const manifest = unzipSync(new Uint8Array(await backupResponse.arrayBuffer()))["manifest.json"];
  assert.equal(JSON.parse(new TextDecoder().decode(manifest)).type, "fronycanvas-project-archive");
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

test("image candidate endpoints add, refine and remove, and answer { set, meta }", async () => {
  const { project, canvas, sets, set } = await canvasWithNode("Candidates");
  const empty = await (await request(set)).json();
  assert.deepEqual(empty, { set: { schema: 1, node: "scene-1", retrieval: [], refine: {}, next: 1 }, meta: {} });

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
  assert.deepEqual(first.set.retrieval.map((item) => Object.keys(item)), [["file", "addedAt", "n", "nextRefine"]]);
  assert.equal(first.set.retrieval[0].file, sha(a));
  assert.deepEqual(first.meta[sha(a)].generation, generation);
  assert.deepEqual(first.meta[sha(a)].extra, { 장면: 3 });

  // Or add a file already in the store by its id.
  const stored = await (await request(`/${project.id}/files`, "POST", { data: b.toString("base64"), mimeType: "image/png" })).json();
  const byId = await (await request(`${set}/retrieval`, "POST", { file: stored.id })).json();
  assert.equal(byId.set.retrieval[1].file, sha(b));
  await refusedWith(await request(`${set}/retrieval`, "POST", { file: sha(b) }), 409, "duplicate");
  await refusedWith(await request(`${set}/retrieval`, "POST", { file: "f".repeat(64) }), 404, "file_not_found");
  await refusedWith(await request(`${set}/retrieval`, "POST", { file: "nope" }), 400, "unknown_file");

  await refusedWith(await request(`${set}/refine/${"e".repeat(64)}`, "POST", { data: c.toString("base64"), mimeType: "image/png" }), 400, "unknown_file");
  // The refused upload was not stored.
  assert.equal((await request(`/${project.id}/files/${sha(c)}/meta`)).status, 404);
  // Any draft takes refined images (FCV-070).
  const refined = await (await request(`${set}/refine/${sha(a)}`, "POST", { data: c.toString("base64"), mimeType: "image/png", generation: { upscale: 2 } })).json();
  assert.deepEqual(refined.set.refine, { [sha(a)]: [{ file: sha(c), addedAt: refined.set.refine[sha(a)][0].addedAt, n: 1 }] });
  assert.equal(refined.meta[sha(c)].generation.upscale, 2);
  // Drafts are no longer focused, so the focus route is gone (FCV-072).
  assert.equal((await request(`${set}/retrieval/${sha(a)}/picked`, "PUT", { picked: true })).status, 404);

  const removing = await refusedWith(await request(`${set}/retrieval/${sha(a)}`, "DELETE"), 409, "has_refines");
  assert.equal(removing.message, "다듬은 이미지를 먼저 빼세요");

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

test("image candidates take any number through the API: 21 parallel drafts and a 5th Refine all land (FCV-079)", async () => {
  const { project, set } = await canvasWithNode("Candidate counts");
  const ids = [];
  for (let n = 0; n < 21; n += 1) {
    const png = await noisePng(8 + n, 8);
    ids.push((await (await request(`/${project.id}/files`, "POST", { data: png.toString("base64"), mimeType: "image/png" })).json()).id);
  }
  // Twenty-one parallel adds: the queue takes them one at a time, each with its own number.
  const responses = await Promise.all(ids.map((file) => request(`${set}/retrieval`, "POST", { file })));
  assert.ok(responses.every((response) => response.status === 200));
  const { set: stored } = await (await request(set)).json();
  assert.equal(stored.retrieval.length, 21);
  assert.deepEqual(stored.retrieval.map((item) => item.n).toSorted((x, y) => x - y), Array.from({ length: 21 }, (_, n) => n + 1));

  const [first] = stored.retrieval.map((item) => item.file);
  for (let n = 0; n < 5; n += 1) {
    const png = await noisePng(30, 10 + n);
    assert.equal((await request(`${set}/refine/${first}`, "POST", { data: png.toString("base64"), mimeType: "image/png" })).status, 200);
  }
  assert.equal((await (await request(set)).json()).set.refine[first].length, 5);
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

// Edit history, change events and shutdown (FCV-025).
async function readJSONFile(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

// Opens a canvas's event stream; `next(name)` resolves with the data of the next event of that name.
async function events(url) {
  const controller = new AbortController();
  const response = await fetch(url, { signal: controller.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  const blocks = [];
  async function next(name) {
    for (;;) {
      const index = blocks.findIndex((block) => block.event === name);
      if (index >= 0) return blocks.splice(index, 1)[0].data;
      const { value, done } = await reader.read();
      if (done) assert.fail(`stream ended before a ${name} event`);
      buffer += value;
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const lines = buffer.slice(0, end).split("\n");
        buffer = buffer.slice(end + 2);
        const field = (key) => lines.find((line) => line.startsWith(key + ": "))?.slice(key.length + 2);
        blocks.push({ event: field("event") ?? (field("retry") ? "retry" : undefined), data: field("data") && JSON.parse(field("data")), retry: field("retry") });
      }
    }
  }
  return { next, close: () => controller.abort(), raw: () => blocks };
}

test("a PUT records its source, keeps the earlier board, and a restore keeps the current one and changes the ETag", async () => {
  const project = await created("", { name: "History" });
  const node = (title) => ({ id: "n1", title, body: "", props: [] });
  const canvas = await created(`/${project.id}/canvases`, { name: "Board", board: { ...emptyBoard(), nodes: [node("처음")] } });
  const path = `/${project.id}/canvases/${canvas.id}`;
  const dir = join(dataDir, "projects", project.id, "canvases", canvas.id);
  let tag = (await request(path)).headers.get("etag");
  const put = async (title, source) => {
    const response = await request(path, "PUT", { ...emptyBoard(), nodes: [node(title)] },
      { "If-Match": tag, ...(source && { "X-FronyCanvas-Source": source }) });
    assert.equal(response.status, 204);
    tag = response.headers.get("etag");
  };
  await put("브라우저", "browser");
  assert.deepEqual((await readJSONFile(join(dir, "history", "index.json"))).current, { source: "browser", etag: tag });
  await put("AI", "mcp");
  assert.equal((await readJSONFile(join(dir, "history", "index.json"))).current.source, "mcp");
  await put("도구", "anything-else");
  assert.equal((await readJSONFile(join(dir, "history", "index.json"))).current.source, "api");

  const { entries } = await (await request(`${path}/history`)).json();
  // Before 브라우저 (the first snapshot), before AI and before 도구 (each a change of source).
  assert.deepEqual(entries.map((entry) => entry.source), ["mcp", "browser", null]);
  assert.ok(entries.every((entry) => entry.nodes === 1 && entry.bytes > 0));
  const beforeAi = entries[1];
  assert.equal((await (await request(`${path}/history/${beforeAi.id}`)).json()).nodes[0].title, "브라우저");
  await refusedWith(await request(`${path}/history/2026-01-01T00-00-00.000Z-000000000000`), 404, "snapshot_not_found");
  await refusedWith(await request(`${path}/history/..%2Fboard`), 404, "snapshot_not_found");

  const restored = await request(`${path}/history/${beforeAi.id}/restore`, "POST", {});
  assert.equal(restored.status, 200);
  const { etag } = await restored.json();
  assert.equal(restored.headers.get("etag"), etag);
  assert.notEqual(etag, tag);
  const now = await request(path);
  assert.equal(now.headers.get("etag"), etag);
  assert.equal((await now.json()).nodes[0].title, "브라우저");
  const after = (await (await request(`${path}/history`)).json()).entries;
  assert.equal(after.length, entries.length + 1, "the restore kept the board it replaced");
  assert.equal(after[0].source, "api");
  assert.equal((await (await request(`${path}/history/${after[0].id}`)).json()).nodes[0].title, "도구");
  assert.equal((await readJSONFile(join(dir, "history", "index.json"))).current.source, "browser");
  // The old revision no longer saves.
  assert.equal((await request(path, "PUT", emptyBoard(), { "If-Match": tag })).status, 412);
});

test("the event stream gets board after a PUT and images after a candidate change", async () => {
  const { project, canvas, set } = await canvasWithNode("Events");
  const path = `/${project.id}/canvases/${canvas.id}`;
  const stream = await events(base + path + "/events");
  try {
    const response = await request(path);
    const board = await response.json();
    const saved = await request(path, "PUT", { ...board, nodes: [{ ...board.nodes[0], title: "바뀜" }] },
      { "If-Match": response.headers.get("etag"), "X-FronyCanvas-Source": "mcp" });
    assert.equal(saved.status, 204);
    assert.deepEqual(await stream.next("board"), { etag: saved.headers.get("etag"), source: "mcp" });
    const added = await request(`${set}/retrieval`, "POST", { data: (await noisePng(20, 14)).toString("base64"), mimeType: "image/png" });
    assert.equal(added.status, 200);
    assert.deepEqual(await stream.next("images"), { node: "scene-1" });
    assert.equal(stream.raw().find((block) => block.event === "retry")?.retry, "3000");
  } finally {
    stream.close();
  }
  await refusedWith(await request(`/${project.id}/canvases/00000000-0000-4000-8000-000000000000/events`), 404, "not_found");
});

test("renaming an image answers its metadata, tells every open canvas of the project and refuses a bad name (FCV-099)", async () => {
  const { project, canvas, set } = await canvasWithNode("Image names");
  const other = await (await request(`/${project.id}/canvases`, "POST", { name: "다른 캔버스" })).json();
  const added = await (await request(`${set}/retrieval`, "POST", {
    data: (await noisePng(20, 14)).toString("base64"), mimeType: "image/png", name: "부두.png", generation: { prompt: "새벽" },
  })).json();
  const file = added.set.retrieval[0].file;
  assert.equal(added.meta[file].original.name, "부두.png");
  const streams = await Promise.all([canvas.id, other.id].map((id) => events(`${base}/${project.id}/canvases/${id}/events`)));
  try {
    const renamed = await request(`/${project.id}/files/${file}/meta`, "PATCH", { name: " 새벽 부두 " });
    assert.equal(renamed.status, 200);
    const info = await renamed.json();
    assert.deepEqual([info.original.name, info.generation, info.history], ["새벽 부두", { prompt: "새벽" }, undefined]);
    for (const stream of streams) assert.deepEqual(await stream.next("file"), { file });
  } finally {
    for (const stream of streams) stream.close();
  }
  const cleared = await (await request(`/${project.id}/files/${file}/meta`, "PATCH", { name: "" })).json();
  assert.equal("name" in cleared.original, false);
  await refusedWith(await request(`/${project.id}/files/${file}/meta`, "PATCH", { name: "가".repeat(101) }), 400, "invalid_name");
  await refusedWith(await request(`/${project.id}/files/${"0".repeat(64)}/meta`, "PATCH", { name: "x" }), 404, "not_found");
  // A bad name beside extra writes neither.
  await refusedWith(await request(`/${project.id}/files/${file}/meta`, "PATCH", { name: "두\n줄", extra: { 메모: "안 씀" } }), 400, "invalid_name");
  assert.deepEqual((await (await request(`/${project.id}/files/${file}/meta`)).json()).extra, {});
  // generation and extra still merge, with or without a name beside them.
  const both = await (await request(`/${project.id}/files/${file}/meta`, "PATCH", { name: "둘 다", extra: { 메모: "x" } })).json();
  assert.deepEqual([both.original.name, both.extra], ["둘 다", { 메모: "x" }]);
});

test("a download is the stored WebP under the image's name, a fallback or its id, never cached for good (FCV-100)", async () => {
  const { project, set } = await canvasWithNode("Downloads");
  const upload = async (name, width) => (await (await request(`${set}/retrieval`, "POST", {
    data: (await noisePng(width, 14)).toString("base64"), mimeType: "image/png", ...(name !== undefined && { name }),
  })).json()).set.retrieval.at(-1).file;
  const named = await upload("새벽/부두:01.PNG", 20);
  const download = (file, query = "") => fetch(`${base}/${project.id}/files/${file}/download${query}`);
  const response = await download(named);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/webp");
  assert.equal(response.headers.get("cache-control"), "no-cache");
  const disposition = response.headers.get("content-disposition");
  assert.match(disposition, /^attachment; filename="[^"]*\.webp"; filename\*=UTF-8''/);
  const stored = await (await fetch(`${base}/${project.id}/files/${named}`)).arrayBuffer();
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(stored));
  const nameOf = async (file, query) => {
    const header = (await download(file, query)).headers.get("content-disposition");
    const encoded = header.match(/filename\*=UTF-8''([^;]+)/);
    return encoded ? decodeURIComponent(encoded[1]) : header.match(/filename="?([^";]+)"?/)[1];
  };
  // The name wins over the fallback; without a name the fallback, and without either the id.
  assert.equal(await nameOf(named), "새벽_부두_01.webp");
  assert.equal(await nameOf(named, "?fallback=산장-Draft-01"), "새벽_부두_01.webp");
  const unnamed = await upload(undefined, 24);
  assert.equal(await nameOf(unnamed, `?fallback=${encodeURIComponent("산장 발견-Draft-02")}`), "산장 발견-Draft-02.webp");
  assert.equal(await nameOf(unnamed), `image-${unnamed.slice(0, 8)}.webp`);
  await refusedWith(await request(`/${project.id}/files/${"0".repeat(64)}/download`), 404, "not_found");
});

test("SIGTERM with an event stream open ends it and exits within 2 s", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fronycanvas-shutdown-"));
  let server;
  try {
    server = await startServer({ ...withoutNameVariables(), FRONYCANVAS_DATA_DIR: dir, FRONYCANVAS_HOST: "127.0.0.1" });
    const post = (path, data) => fetch(server.base + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    }).then((response) => response.json());
    const project = await post("", { name: "Shutdown" });
    const canvas = await post(`/${project.id}/canvases`, { name: "Board" });
    const stream = await events(`${server.base}/${project.id}/canvases/${canvas.id}/events`);
    const started = Date.now();
    const exited = once(server.child, "exit");
    server.child.kill("SIGTERM");
    const [code] = await exited;
    assert.ok(Date.now() - started < 2000, `exited after ${Date.now() - started} ms`);
    assert.equal(code, 0);
    stream.close();
  } finally {
    await stopServer(server?.child);
    await rm(dir, { recursive: true, force: true });
  }
});

// fetch cannot set Host, so these requests go through node:http.
function withHost(url, host, { method = "GET", origin } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host, ...(origin && { Origin: origin }), ...(method === "POST" && { "Content-Type": "application/json" }) };
    const req = httpRequest(url, { method, headers }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });
    req.on("error", reject);
    req.end(method === "POST" ? JSON.stringify({ name: "via tailnet" }) : undefined);
  });
}

test("only loopback and the configured private-network hosts can open the UI", async () => {
  assert.equal(await withHost(base, "canvas-box:8690"), 403);
  const dir = await mkdtemp(join(tmpdir(), "fronycanvas-hosts-"));
  let server;
  try {
    server = await startServer({
      ...withoutNameVariables(), FRONYCANVAS_DATA_DIR: dir, FRONYCANVAS_HOST: "127.0.0.1",
      FRONYCANVAS_ALLOWED_HOSTS: " Canvas-Box:8690, 100.64.0.7:8690 ",
    });
    assert.equal(await withHost(server.base, "canvas-box:8690"), 200);
    assert.equal(await withHost(server.base, "100.64.0.7:8690"), 200);
    assert.equal(await withHost(server.base, "127.0.0.1:8690"), 200);
    assert.equal(await withHost(server.base, "canvas-box:9999"), 403);
    assert.equal(await withHost(server.base, "canvas.frony.app"), 403);
    assert.equal(await withHost(server.base, "canvas-box:8690", { method: "POST", origin: "http://canvas-box:8690" }), 201);
    assert.equal(await withHost(server.base, "canvas-box:8690", { method: "POST", origin: "http://attacker.example" }), 403);
  } finally {
    await stopServer(server?.child);
    await rm(dir, { recursive: true, force: true });
  }
});

test("the tab's reports are taken as a small, plain batch, and anything else is refused (FCV-043)", async () => {
  const post = (body) => fetch(base.replace(/\/projects$/, "/client-log"), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await post({ events: [{ event: "merge", project: "p", local_changes: true }, { event: "unknown" }] })).status, 204);
  assert.equal((await post({ events: Array.from({ length: 51 }, () => ({ event: "error" })) })).status, 400);
  assert.equal((await post({ events: "merge" })).status, 400);
});

test("the owner's text limits are kept across a restart, and a wrong one is refused (FCV-115)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fronycanvas-settings-"));
  const env = { ...withoutNameVariables(), FRONYCANVAS_DATA_DIR: dir };
  let server = await startServer(env);
  const at = () => server.base.replace("/projects", "/settings");
  const put = (value) => fetch(at(), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
  try {
    assert.deepEqual(await (await fetch(at())).json(), { textLimits: { body: 5000, memo: 5000 } });
    for (const bad of [{}, { textLimits: { body: 999, memo: 5000 } }, { textLimits: { body: 5000, memo: 20_001 } }, { textLimits: { body: "3000", memo: 5000 } }]) {
      assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
    }
    assert.deepEqual(await (await put({ textLimits: { body: 3000, memo: 8000 } })).json(), { textLimits: { body: 3000, memo: 8000 } });
    await stopServer(server.child);
    server = await startServer(env);
    assert.deepEqual(await (await fetch(at())).json(), { textLimits: { body: 3000, memo: 8000 } });
  } finally {
    await stopServer(server.child);
    await rm(dir, { recursive: true, force: true });
  }
});
