import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyBoard, validateBoard } from "../shared/board.mjs";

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
  const dataURL = "data:image/png;base64,iVBORw0KGgo=";
  const board = v1Board({
    items: [{ id: "pic", type: "image", x: 10, y: 20, width: 80, height: 60, fileId: "file1" }],
    files: { file1: { mimeType: "image/png", dataURL } },
  });
  const canvas = await created(`/${project.id}/canvases`, {
    name: "현재", board,
    legacy: { type: "excalidraw", version: 2, elements: [], appState: {}, files: {} },
  });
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
  assert.equal(backup.canvases.find((c) => c.name === "현재").board.files.file1.dataURL, dataURL);
  assert.equal(backup.canvases.find((c) => c.name === "지난 작업").archived, true);
  const restored = await created("/import", backup);
  assert.notEqual(restored.id, project.id);
  assert.equal(restored.canvases.length, 1);
  assert.equal(restored.archivedCanvases.length, 1);
  const restoredPath = `/${restored.id}/canvases/${restored.canvases[0].id}`;
  const migrated = validateBoard(board);
  assert.deepEqual(migrated.decorations, board.items);
  assert.deepEqual(await (await request(restoredPath)).json(), migrated);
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
