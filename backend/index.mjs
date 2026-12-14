import express from "express";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { emptyBoard, validateBoard } from "../shared/board.mjs";
import { externalize, inline } from "./externalize.mjs";
import { isFileId, meta as fileMeta, patchMeta, put, read as readFileBytes } from "./file-store.mjs";

const app = express();
// MYCANVAS_* names from before the rename still work when the new name is unset.
const setting = (name) => process.env[`FRONYCANVAS_${name}`] || process.env[`MYCANVAS_${name}`];
const dataDir = resolve(setting("DATA_DIR") || "data");
const projects = join(dataDir, "projects");
const port = Number(process.env.PORT ?? 5001);
const host = setting("HOST") || "127.0.0.1";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const base64 = /^[A-Za-z0-9+/]*={0,2}$/;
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
  if (typeof id !== "string" || !uuid.test(id)) fail(404, "프로젝트 또는 캔버스를 찾을 수 없습니다.");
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
    typeof value.appState !== "object" || value.appState === null || Array.isArray(value.appState) ||
    typeof value.files !== "object" || value.files === null || Array.isArray(value.files)
  ) {
    fail(400, "올바른 Excalidraw 캔버스가 아닙니다.");
  }
  return value;
}

function legacyText(value) {
  if (typeof value !== "string") fail(400, "올바른 Excalidraw 원본이 아닙니다.");
  try {
    scene(JSON.parse(value));
  } catch {
    fail(400, "올바른 Excalidraw 원본이 아닙니다.");
  }
  return value;
}

const readJSON = async (path) => JSON.parse(await readFile(path, "utf8"));
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const isArchived = (item) => Boolean(item.archivedAt);
const revision = (content) => '"' + createHash("sha256").update(content).digest("hex") + '"';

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

// Serialise all project operations within this process, including backups and archiving.
const projectLocks = new Map();
async function withProjectLock(id, action) {
  folder(projects, id);
  const previous = projectLocks.get(id) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => { release = resolve; });
  projectLocks.set(id, next);
  await previous;
  try {
    return await action();
  } finally {
    if (projectLocks.get(id) === next) projectLocks.delete(id);
    release();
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

async function projectMetadata(projectId, allowArchived = false) {
  const path = folder(projects, projectId);
  const project = await readJSON(join(path, "project.json"));
  if (!allowArchived && isArchived(project)) fail(409, "보관된 프로젝트는 먼저 복원해야 합니다.");
  return { path, project };
}

async function canvasMetadata(projectId, canvasId, allowArchived = false) {
  const { path: projectPath } = await projectMetadata(projectId);
  const parent = join(projectPath, "canvases");
  const path = folder(parent, canvasId);
  const canvas = await readJSON(join(path, "canvas.json"));
  if (!allowArchived && isArchived(canvas)) fail(409, "보관된 캔버스는 먼저 복원해야 합니다.");
  return { path, parent, canvas };
}

async function projectDetail(projectId) {
  const { path, project } = await projectMetadata(projectId);
  const parent = join(path, "canvases");
  const [note, canvases] = await Promise.all([
    readFile(join(path, "description.md"), "utf8"),
    listFolders(parent, "canvas.json"),
  ]);
  const detailed = await Promise.all(canvases.map((canvas) => canvasWithOriginal(parent, canvas)));
  return {
    ...project,
    description: note,
    canvases: detailed.filter((canvas) => !isArchived(canvas)),
    archivedCanvases: detailed.filter(isArchived),
  };
}

async function boardDocument(path) {
  try {
    return await readFile(join(path, "board.json"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return readFile(join(path, "drawing.excalidraw"), "utf8");
  }
}

function archiveValue(value) {
  if (typeof value !== "boolean") fail(400, "보관 여부를 선택하세요.");
  return value;
}

function setArchived(metadata, archived) {
  if (archived && !metadata.archivedAt) metadata.archivedAt = new Date().toISOString();
  if (!archived) delete metadata.archivedAt;
}

function parseBackup(value) {
  if (
    !value || !["fronycanvas-project", "mycanvas-project"].includes(value.type) || value.version !== 1 ||
    !value.project || !Array.isArray(value.canvases) || value.canvases.length > 2000
  ) fail(400, "올바른 프로젝트 백업 파일이 아닙니다.");
  const project = { name: title(value.project.name), description: description(value.project.description) };
  const canvases = value.canvases.map((canvas) => {
    if (!canvas || typeof canvas !== "object" ||
      (canvas.archived !== undefined && typeof canvas.archived !== "boolean") ||
      (canvas.board === undefined && canvas.legacy === undefined)) {
      fail(400, "올바른 프로젝트 백업 파일이 아닙니다.");
    }
    const name = title(canvas.name);
    const board = canvas.board === undefined ? undefined : validateBoard(canvas.board);
    const legacy = canvas.legacy === undefined ? undefined : legacyText(canvas.legacy);
    if (board && Buffer.byteLength(JSON.stringify(board), "utf8") > 48 * 1024 * 1024) {
      fail(413, "캔버스 저장 용량을 초과했습니다.");
    }
    return { name, board, legacy, archived: canvas.archived === true };
  });
  return { project, canvases };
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
  if (["POST", "PUT", "PATCH"].includes(req.method) && !req.is("application/json")) {
    return res.status(415).json({ error: "JSON 요청만 허용됩니다." });
  }
  next();
});
// A full project can contain several canvases, so its import limit is higher.
app.use("/api/projects/import", express.json({ limit: "96mb" }));
app.use("/api", express.json({ limit: "48mb" }));

app.get("/api/projects", async (_req, res) => {
  res.json((await listFolders(projects, "project.json")).filter((item) => !isArchived(item)));
});

app.get("/api/projects/trash", async (_req, res) => {
  res.json((await listFolders(projects, "project.json")).filter(isArchived));
});

app.post("/api/projects/import", async (req, res) => {
  const backup = parseBackup(req.body);
  const project = { id: randomUUID(), name: backup.project.name, createdAt: new Date().toISOString() };
  await createFolder(projects, project.id, async (path) => {
    await writeFile(join(path, "project.json"), json(project));
    await writeFile(join(path, "description.md"), backup.project.description);
    const parent = join(path, "canvases");
    await mkdir(parent);
    for (const item of backup.canvases) {
      const canvas = { id: randomUUID(), name: item.name, createdAt: new Date().toISOString() };
      setArchived(canvas, item.archived);
      // Images go into the staging project's store, so a failed restore leaves none behind.
      const board = item.board && (await externalize(path, item.board)).board;
      await createFolder(parent, canvas.id, async (canvasPath) => {
        await writeFile(join(canvasPath, "canvas.json"), json(canvas));
        if (board) await writeFile(join(canvasPath, "board.json"), json(board));
        if (item.legacy !== undefined) await writeFile(join(canvasPath, "drawing.excalidraw"), item.legacy);
      });
    }
  });
  res.status(201).json(await withProjectLock(project.id, () => projectDetail(project.id)));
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
  res.status(201).json({ ...project, description: note, canvases: [], archivedCanvases: [] });
});

app.get("/api/projects/:projectId", async (req, res) => {
  res.json(await withProjectLock(req.params.projectId, () => projectDetail(req.params.projectId)));
});

app.put("/api/projects/:projectId/name", async (req, res) => {
  const name = title(req.body?.name);
  const project = await withProjectLock(req.params.projectId, async () => {
    const { path, project } = await projectMetadata(req.params.projectId);
    project.name = name;
    await writeAtomic(join(path, "project.json"), json(project));
    return project;
  });
  res.json(project);
});

app.put("/api/projects/:projectId/archive", async (req, res) => {
  const archived = archiveValue(req.body?.archived);
  const project = await withProjectLock(req.params.projectId, async () => {
    const { path, project } = await projectMetadata(req.params.projectId, true);
    setArchived(project, archived);
    await writeAtomic(join(path, "project.json"), json(project));
    return project;
  });
  res.json(project);
});

app.get("/api/projects/:projectId/backup", async (req, res) => {
  const backup = await withProjectLock(req.params.projectId, async () => {
    const { path, project } = await projectMetadata(req.params.projectId, true);
    const parent = join(path, "canvases");
    const canvases = await listFolders(parent, "canvas.json");
    const result = [];
    for (const canvas of canvases) {
      const canvasPath = folder(parent, canvas.id);
      const entry = { name: canvas.name, archived: isArchived(canvas) };
      try {
        entry.board = await inline(path, validateBoard(await readJSON(join(canvasPath, "board.json"))));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      try {
        entry.legacy = legacyText(await readFile(join(canvasPath, "drawing.excalidraw"), "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (!entry.board && entry.legacy === undefined) {
        fail(500, "캔버스 백업을 만들지 못했습니다.");
      }
      result.push(entry);
    }
    return {
      type: "fronycanvas-project",
      version: 1,
      project: { name: project.name, description: await readFile(join(path, "description.md"), "utf8") },
      canvases: result,
    };
  });
  // Any backup we download must fit the import endpoint as the same JSON.
  if (Buffer.byteLength(JSON.stringify(backup), "utf8") > 96 * 1024 * 1024) {
    fail(413, "프로젝트가 백업 용량을 초과했습니다.");
  }
  res.attachment("fronycanvas-project.json").json(backup);
});

app.put("/api/projects/:projectId/description", async (req, res) => {
  const note = description(req.body?.description);
  await withProjectLock(req.params.projectId, async () => {
    const { path } = await projectMetadata(req.params.projectId);
    await writeAtomic(join(path, "description.md"), note);
  });
  res.sendStatus(204);
});

app.post("/api/projects/:projectId/canvases", async (req, res) => {
  const canvas = await withProjectLock(req.params.projectId, async () => {
    const { path: projectPath } = await projectMetadata(req.params.projectId);
    const parent = join(projectPath, "canvases");
    const canvas = { id: randomUUID(), name: title(req.body?.name), createdAt: new Date().toISOString() };
    const legacy = req.body?.legacy ?? req.body?.scene;
    const drawing = legacy === undefined ? undefined : scene(legacy);
    const imported = req.body?.board === undefined ? (drawing ? undefined : emptyBoard()) : validateBoard(req.body.board);
    const board = imported && (await externalize(projectPath, imported)).board;
    await createFolder(parent, canvas.id, async (path) => {
      await writeFile(join(path, "canvas.json"), json(canvas));
      if (board) await writeFile(join(path, "board.json"), json(board));
      if (drawing) await writeFile(join(path, "drawing.excalidraw"), json(drawing));
    });
    return { ...canvas, hasOriginal: Boolean(drawing) };
  });
  res.status(201).json(canvas);
});

app.put("/api/projects/:projectId/canvases/:canvasId/name", async (req, res) => {
  const name = title(req.body?.name);
  const updated = await withProjectLock(req.params.projectId, async () => {
    const { path, parent, canvas } = await canvasMetadata(req.params.projectId, req.params.canvasId);
    canvas.name = name;
    await writeAtomic(join(path, "canvas.json"), json(canvas));
    return canvasWithOriginal(parent, canvas);
  });
  res.json(updated);
});

app.put("/api/projects/:projectId/canvases/:canvasId/archive", async (req, res) => {
  const archived = archiveValue(req.body?.archived);
  const updated = await withProjectLock(req.params.projectId, async () => {
    const { path, parent, canvas } = await canvasMetadata(req.params.projectId, req.params.canvasId, true);
    setArchived(canvas, archived);
    await writeAtomic(join(path, "canvas.json"), json(canvas));
    return canvasWithOriginal(parent, canvas);
  });
  res.json(updated);
});

app.get("/api/projects/:projectId/canvases/:canvasId", async (req, res) => {
  const document = await withProjectLock(req.params.projectId, async () => {
    const { path } = await canvasMetadata(req.params.projectId, req.params.canvasId);
    return boardDocument(path);
  });
  res.set("ETag", revision(document)).type("json").send(document);
});

app.get("/api/projects/:projectId/canvases/:canvasId/original", async (req, res) => {
  const drawing = await withProjectLock(req.params.projectId, async () => {
    const { path } = await canvasMetadata(req.params.projectId, req.params.canvasId);
    return readFile(join(path, "drawing.excalidraw"));
  });
  res.attachment("original.excalidraw").type("json").send(drawing);
});

app.put("/api/projects/:projectId/canvases/:canvasId", async (req, res) => {
  const board = validateBoard(req.body);
  const match = req.get("If-Match");
  if (!match) fail(428, "캔버스를 다시 열고 저장해 주세요.");
  const saved = await withProjectLock(req.params.projectId, async () => {
    const { path } = await canvasMetadata(req.params.projectId, req.params.canvasId);
    const current = await boardDocument(path);
    if (match !== revision(current)) fail(412, "다른 탭에서 캔버스가 변경되었습니다.");
    const { board: stored, files } = await externalize(folder(projects, req.params.projectId), board);
    const updated = json(stored);
    await writeAtomic(join(path, "board.json"), updated);
    return { etag: revision(updated), files };
  });
  res.set("ETag", saved.etag);
  // Inline images were stored: tell the client their ids, so it can drop the inline copies.
  if (Object.keys(saved.files).length) res.json({ files: saved.files });
  else res.sendStatus(204);
});

// Image files (FCV-023): uploads from the browser and from outside tools such as curl.
function imageId(value) {
  if (!isFileId(value)) fail(400, "이미지 id는 64자리 16진수(sha256)여야 합니다.");
  return value;
}

function fileNotFound() {
  fail(404, "이미지를 찾을 수 없습니다. 먼저 POST /api/projects/:id/files로 올리세요.");
}

app.post("/api/projects/:projectId/files", async (req, res) => {
  const { data, mimeType, name, generation, extra } = req.body ?? {};
  if (typeof data !== "string" || !data || !base64.test(data)) fail(400, "data에는 이미지 바이트를 base64로 넣으세요.");
  if (typeof mimeType !== "string") fail(400, "mimeType에는 image/png, image/jpeg, image/webp 또는 image/gif를 넣으세요.");
  const bytes = Buffer.from(data, "base64");
  const result = await withProjectLock(req.params.projectId, async () => {
    const { path } = await projectMetadata(req.params.projectId);
    return put(path, bytes, mimeType, { name, generation, extra });
  });
  res.status(result.created ? 201 : 200).json({ id: result.id, meta: result.meta });
});

for (const [suffix, thumb] of [["", false], ["/thumb", true]]) {
  app.get(`/api/projects/:projectId/files/:fileId${suffix}`, async (req, res) => {
    const id = imageId(req.params.fileId);
    const bytes = await readFileBytes(folder(projects, req.params.projectId), id, { thumb });
    if (!bytes) fileNotFound();
    res.set("Cache-Control", "public, max-age=31536000, immutable").type("image/webp").send(bytes);
  });
}

app.get("/api/projects/:projectId/files/:fileId/meta", async (req, res) => {
  const id = imageId(req.params.fileId);
  const info = await fileMeta(folder(projects, req.params.projectId), id);
  if (!info) fileNotFound();
  res.json(info);
});

app.patch("/api/projects/:projectId/files/:fileId/meta", async (req, res) => {
  const id = imageId(req.params.fileId);
  const { generation, extra } = req.body ?? {};
  const info = await withProjectLock(req.params.projectId, async () => {
    const { path } = await projectMetadata(req.params.projectId);
    return patchMeta(path, id, { generation, extra });
  });
  if (!info) fileNotFound();
  res.json(info);
});

app.use("/api", (_req, res) => res.status(404).json({ error: "요청을 찾을 수 없습니다." }));

// Replace the old Excalidraw worker at its original URL so its offline page
// cannot hide FronyCanvas. Leave localStorage, IndexedDB, and caches untouched.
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
    const message = error.type === "entity.too.large" ? "프로젝트 또는 캔버스 용량을 초과했습니다." : error.message;
    return res.status(error.status).json({ error: message });
  }
  console.error(error);
  res.status(500).json({ error: "작업 파일을 읽거나 저장하지 못했습니다." });
});

await mkdir(projects, { recursive: true });
app.listen(port, host, function () {
  console.log(`FronyCanvas is listening on ${host}:${this.address().port}`);
});
