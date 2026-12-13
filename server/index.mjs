import express from "express";
import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { emptyBoard, validateBoard } from "./board.mjs";

const app = express();
const dataDir = resolve(process.env.MYCANVAS_DATA_DIR || "data");
const projects = join(dataDir, "projects");
const port = Number(process.env.PORT || 5001);
const host = process.env.MYCANVAS_HOST || "127.0.0.1";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const loopback = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/i;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function title(value) {
  const name = typeof value === "string" && value.trim();
  if (!name || name.length > 120) fail(400, "이름은 1~120자로 입력하세요.");
  return name;
}

function folder(parent, id) {
  if (!uuid.test(id)) fail(404, "프로젝트 또는 캔버스를 찾을 수 없습니다.");
  return join(parent, id);
}

function description(value) {
  if (typeof value !== "string" || value.length > 500_000) {
    fail(400, "프로젝트 설명은 50만 자까지 입력할 수 있습니다.");
  }
  return value;
}

function scene(value) {
  if (
    value?.type !== "excalidraw" ||
    !Number.isInteger(value.version) ||
    !Array.isArray(value.elements) ||
    typeof value.appState !== "object" || value.appState === null ||
    typeof value.files !== "object" || value.files === null
  ) {
    fail(400, "올바른 Excalidraw 캔버스가 아닙니다.");
  }
  return value;
}

const readJSON = async (path) => JSON.parse(await readFile(path, "utf8"));
const json = (value) => JSON.stringify(value, null, 2) + "\n";

async function writeAtomic(path, text) {
  const temp = join(dirname(path), "." + randomUUID());
  try {
    await writeFile(temp, text, { flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function createFolder(parent, id, populate) {
  const staging = join(parent, "." + id);
  await mkdir(staging);
  try {
    await populate(staging);
    await rename(staging, join(parent, id));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function listFolders(parent, metadata) {
  const entries = await readdir(parent, { withFileTypes: true });
  const records = await Promise.all(
    entries.filter((entry) => entry.isDirectory() && uuid.test(entry.name))
      .map((entry) => readJSON(join(parent, entry.name, metadata))),
  );
  return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function originalExists(path) {
  try {
    await access(join(path, "drawing.excalidraw"));
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function canvasWithOriginal(parent, canvas) {
  return { ...canvas, hasOriginal: await originalExists(folder(parent, canvas.id)) };
}

app.disable("x-powered-by");
app.use((req, res, next) => {
  const authority = req.get("host") || "";
  if (!loopback.test(authority)) return res.sendStatus(403);
  const origin = req.get("origin");
  if (origin && origin !== "http://" + authority) return res.sendStatus(403);
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Cross-Origin-Resource-Policy", "same-origin");
  next();
});
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (["POST", "PUT"].includes(req.method) && !req.is("application/json")) {
    return res.status(415).json({ error: "JSON 요청만 허용됩니다." });
  }
  next();
});
app.use("/api", express.json({ limit: "48mb" }));

app.get("/api/projects", async (_req, res) => {
  res.json(await listFolders(projects, "project.json"));
});

app.post("/api/projects", async (req, res) => {
  const note = description(req.body?.description ?? "");
  const project = {
    id: randomUUID(),
    name: title(req.body?.name),
    createdAt: new Date().toISOString(),
  };
  await createFolder(projects, project.id, async (path) => {
    await writeFile(join(path, "project.json"), json(project));
    await writeFile(join(path, "description.md"), note);
    await mkdir(join(path, "canvases"));
  });
  res.status(201).json({ ...project, description: note, canvases: [] });
});

app.get("/api/projects/:projectId", async (req, res) => {
  const path = folder(projects, req.params.projectId);
  const [project, note, canvases] = await Promise.all([
    readJSON(join(path, "project.json")),
    readFile(join(path, "description.md"), "utf8"),
    listFolders(join(path, "canvases"), "canvas.json"),
  ]);
  const parent = join(path, "canvases");
  res.json({
    ...project,
    description: note,
    canvases: await Promise.all(canvases.map((canvas) => canvasWithOriginal(parent, canvas))),
  });
});

app.put("/api/projects/:projectId/description", async (req, res) => {
  const path = folder(projects, req.params.projectId);
  const note = description(req.body?.description);
  await writeAtomic(join(path, "description.md"), note);
  res.sendStatus(204);
});

app.post("/api/projects/:projectId/canvases", async (req, res) => {
  const parent = join(folder(projects, req.params.projectId), "canvases");
  const canvas = {
    id: randomUUID(),
    name: title(req.body?.name),
    createdAt: new Date().toISOString(),
  };
  const legacy = req.body?.legacy ?? req.body?.scene;
  const drawing = legacy === undefined ? undefined : scene(legacy);
  const board = req.body?.board === undefined
    ? (drawing ? undefined : emptyBoard())
    : validateBoard(req.body.board);
  await createFolder(parent, canvas.id, async (path) => {
    await writeFile(join(path, "canvas.json"), json(canvas));
    if (board) await writeFile(join(path, "board.json"), json(board));
    if (drawing) await writeFile(join(path, "drawing.excalidraw"), json(drawing));
  });
  res.status(201).json({ ...canvas, hasOriginal: Boolean(drawing) });
});

function canvasFolder({ projectId, canvasId }) {
  return folder(join(folder(projects, projectId), "canvases"), canvasId);
}

app.put("/api/projects/:projectId/canvases/:canvasId/name", async (req, res) => {
  const path = join(canvasFolder(req.params), "canvas.json");
  const canvas = await readJSON(path);
  canvas.name = title(req.body?.name);
  await writeAtomic(path, json(canvas));
  res.json({ ...canvas, hasOriginal: await originalExists(dirname(path)) });
});

app.get("/api/projects/:projectId/canvases/:canvasId", async (req, res) => {
  const path = canvasFolder(req.params);
  let document;
  try {
    document = await readFile(join(path, "board.json"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    document = await readFile(join(path, "drawing.excalidraw"), "utf8");
  }
  res.type("json").send(document);
});

app.get("/api/projects/:projectId/canvases/:canvasId/original", async (req, res) => {
  const drawing = await readFile(join(canvasFolder(req.params), "drawing.excalidraw"));
  res.attachment("original.excalidraw").type("json").send(drawing);
});

app.put("/api/projects/:projectId/canvases/:canvasId", async (req, res) => {
  const board = validateBoard(req.body);
  await writeAtomic(join(canvasFolder(req.params), "board.json"), json(board));
  res.sendStatus(204);
});

app.use("/api", (_req, res) => res.status(404).json({ error: "요청을 찾을 수 없습니다." }));

// Replace the old Excalidraw worker at its original URL so its offline page
// cannot hide MyCanvas. Leave localStorage, IndexedDB, and caches untouched.
app.get(["/sw.js", "/service-worker.js"], (_req, res) => {
  res.set("Cache-Control", "no-store").type("js").send(`
    self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
    self.addEventListener("activate", (event) => {
      event.waitUntil(self.clients.claim().then(() => self.registration.unregister()));
    });
  `);
});

app.use(express.static("dist"));
app.use((error, _req, res, _next) => {
  if (error.code === "ENOENT") {
    return res.status(404).json({ error: "프로젝트 또는 캔버스를 찾을 수 없습니다." });
  }
  if (error.status >= 400 && error.status < 500) {
    const message = error.type === "entity.too.large" ? "캔버스 저장 용량을 초과했습니다." : error.message;
    return res.status(error.status).json({ error: message });
  }
  console.error(error);
  res.status(500).json({ error: "작업 파일을 읽거나 저장하지 못했습니다." });
});

await mkdir(projects, { recursive: true });
app.listen(port, host, () => console.log(`MyCanvas is listening on ${host}:${port}`));
