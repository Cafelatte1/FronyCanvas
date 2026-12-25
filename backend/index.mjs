import express from "express";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { exampleProjects } from "../shared/example-projects.mjs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import packageInfo from "../package.json" with { type: "json" };
import { emptyBoard, validateBoard } from "../shared/board.mjs";
import { applyMeasuredHeights } from "../shared/board-graph.js";
import { emptyTemplates, templateLimits, templateName, validateTemplate, validateTemplates } from "../shared/node-template.mjs";
import { isSnapshotId, listHistory, readSnapshot, recordWrite, sourceOf } from "./board-history.mjs";
import { emit, endAll, subscribe } from "./events.mjs";
import { holdElements } from "./element-locks.mjs";
import { showView } from "./owner-views.mjs";
import { errorFields, log, newLogId, shortRevision, withLogContext } from "./log.mjs";
import { externalize } from "./externalize.mjs";
import { loadSettings, saveSettings, settings } from "./settings.mjs";
import { validateImageName } from "../shared/image-meta.mjs";
import { downloadName, fileId, has as hasFile, isFileId, meta as fileMeta, patchMeta, put, read as readFileBytes, renameFile } from "./file-store.mjs";
import { readSet, updateSet } from "./image-sets.mjs";
import { localMcpApp, startMcp } from "./mcp.mjs";
import { authConfig } from "./mcp-auth.mjs";
import { archiveName, buildArchive, description, parseArchive, title } from "./project-archive.mjs";
import {
  addRefine, addRetrieval, isNodeId, removeRefine, removeRetrieval, setFiles,
} from "../shared/image-set.mjs";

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
// Extra Host values the UI answers to, exactly as a browser sends them (`name:port`), for a
// private-network address (FCV-028); every other name stays refused, as a DNS-rebinding guard.
const allowedHosts = new Set((setting("ALLOWED_HOSTS") || "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean));
// The MCP listener (FCV-021) starts only when its port is set, and then only with every auth setting:
// a missing one stops the process, so no configuration never means an open server.
const mcpPort = setting("MCP_PORT");
const mcpHost = setting("MCP_HOST") || "127.0.0.1";
const mcpAuth = mcpPort ? authConfig(process.env) : null;
if (mcpAuth?.missing) {
  log("server", "auth_settings_missing", { message: `FronyCanvas MCP: FRONYCANVAS_MCP_PORT is set but the auth settings are not usable: ${mcpAuth.missing.join(", ")}.` }, "error");
  process.exit(1);
}
// Local mode (FCV-092), only by this explicit switch (bin/fronycanvas.mjs sets it): /mcp on the UI's port with
// no token, so it serves loopback alone and never beside the FronyAuth listener.
const local = setting("LOCAL") === "1";
if (local && (mcpPort || !/^(?:127\.0\.0\.1|localhost|::1)$/i.test(host))) {
  log("server", "local_settings_refused", { message: "FronyCanvas local mode serves 127.0.0.1 only and never with FRONYCANVAS_MCP_PORT." }, "error");
  process.exit(1);
}

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, ...(code && { code }) });
}

// Every error answer carries `code` (FCV-024), so outside tools can react without reading the message.
const statusCodes = {
  400: "bad_request", 403: "forbidden", 404: "not_found", 409: "conflict", 412: "stale_revision",
  413: "too_large", 415: "json_required", 428: "revision_required", 500: "internal",
};
const apiCode = /^[a-z][a-z_]*$/;
function sendError(res, status, message, code) {
  res.locals.code = apiCode.test(code ?? "") ? code : statusCodes[status] ?? "error";
  res.status(status).json({ error: message, message, code: res.locals.code });
}

function folder(parent, id) {
  if (typeof id !== "string" || !uuid.test(id)) fail(404, "프로젝트 또는 캔버스를 찾을 수 없습니다.");
  return join(parent, id);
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

// A description's revision (FCV-067): its sha256, so the app and an AI each write only over what they read.
const descriptionRevision = (text) => createHash("sha256").update(text).digest("hex");

// Rewrites a project's description under the project lock: `change(current)` returns the new text or throws.
async function writeDescription(projectId, change) {
  return withProjectLock(projectId, async () => {
    const { path } = await projectMetadata(projectId);
    const next = description(change(await readFile(join(path, "description.md"), "utf8")));
    await writeAtomic(join(path, "description.md"), next);
    return { text: next, revision: descriptionRevision(next) };
  });
}

// A project's node templates (FCV-077): none until the first is saved, so a missing file reads as an empty list.
async function readTemplates(path) {
  try {
    return validateTemplates(JSON.parse(await readFile(join(path, "templates.json"), "utf8")));
  } catch (error) {
    if (error.code === "ENOENT") return emptyTemplates();
    throw error;
  }
}

// Rewrites a project's templates under the project lock: `change(list)` returns the new list or throws.
async function writeTemplates(projectId, change) {
  return withProjectLock(projectId, async () => {
    const { path } = await projectMetadata(projectId);
    const stored = validateTemplates({ ...emptyTemplates(), templates: change((await readTemplates(path)).templates) });
    await writeAtomic(join(path, "templates.json"), json(stored));
    return stored.templates;
  });
}

async function projectDetail(projectId) {
  const { path, project } = await projectMetadata(projectId);
  const parent = join(path, "canvases");
  const [note, canvases, templates] = await Promise.all([
    readFile(join(path, "description.md"), "utf8"),
    listFolders(parent, "canvas.json"),
    readTemplates(path),
  ]);
  const detailed = await Promise.all(canvases.map((canvas) => canvasWithOriginal(parent, canvas)));
  return {
    ...project,
    description: note,
    descriptionRevision: descriptionRevision(note),
    templates: templates.templates,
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

// The one write path for an existing canvas's board.json (FCV-025): under the project lock it checks
// `ifMatch` when given, validates and externalizes, keeps the previous board in the edit history when
// the policy (or `force`) says so, writes atomically and tells the canvas's open streams. PUT, restore
// and any later writer (MCP) go through it. Returns { etag, files }.
// `document` may instead be a transform `(current, { etag }) => next`: it gets the stored board as validated
// v2 and its revision, and runs under the same lock hold as the read and the write (MCP edits, FCV-021, FCV-041).
// Every write, and every refusal, is one `board` log line (FCV-043).
async function writeBoard(projectId, canvasId, document, { source, ifMatch, force = false }) {
  const started = performance.now();
  const fields = { project: projectId, canvas: canvasId, source };
  const ms = () => Math.round(performance.now() - started);
  try {
    const written = await writeBoardOnce(projectId, canvasId, document, { source, ifMatch, force });
    log("board", "write", { ...fields, ...written.logged, ms: ms() });
    return { etag: written.etag, files: written.files };
  } catch (error) {
    // A refusal carries a code (stale, conflict, locked, invalid change) or a 4xx; anything else is a fault.
    const refused = typeof error.code === "string" && !error.code.startsWith("E") || (error.status >= 400 && error.status < 500);
    log("board", "write_refused", {
      ...fields, status: error.status, code: error.code ?? null, ...(!refused && errorFields(error)), ms: ms(),
    }, refused ? "warn" : "error");
    throw error;
  }
}

async function writeBoardOnce(projectId, canvasId, document, { source, ifMatch, force }) {
  const transform = typeof document === "function" ? document : null;
  const given = transform ? null : validateBoard(document);
  return withProjectLock(projectId, async () => {
    const { path } = await canvasMetadata(projectId, canvasId);
    const current = await boardDocument(path);
    if (ifMatch !== undefined && ifMatch !== revision(current)) fail(412, "다른 곳에서 캔버스가 변경되었습니다.");
    const board = transform ? validateBoard(await transform(storedBoard(current), { etag: revision(current) })) : given;
    const { board: stored, files } = await externalize(folder(projects, projectId), board);
    const updated = json(stored);
    // Only a board.json is kept: a legacy drawing.excalidraw is not a board a restore could take.
    const previous = await readFile(join(path, "board.json"), "utf8").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    const snapshot = await recordWrite(path, {
      previous, next: updated, source, force, write: () => writeAtomic(join(path, "board.json"), updated),
    });
    const etag = revision(updated);
    emit(path, "board", { etag, source });
    return {
      etag, files,
      logged: {
        from: shortRevision(revision(current)), to: shortRevision(etag), bytes: Buffer.byteLength(updated, "utf8"),
        nodes: stored.nodes.length, containers: stored.containers.length, edges: stored.edges.length,
        snapshot: Boolean(snapshot), stored_images: Object.keys(files).length,
      },
    };
  });
}

// A stored board.json as validated v2; a canvas that is still only an Excalidraw drawing has none yet.
function storedBoard(text) {
  const document = JSON.parse(text);
  if (document?.type === "excalidraw") {
    fail(409, "이 캔버스는 아직 Excalidraw 원본뿐입니다. 앱에서 한 번 열어 저장하세요.", "legacy_canvas");
  }
  return validateBoard(document);
}

// A new canvas folder with canvas.json and, unless it holds only an Excalidraw drawing, board.json.
async function createCanvas(projectId, { name, board, drawing }) {
  return withProjectLock(projectId, async () => {
    const { path: projectPath } = await projectMetadata(projectId);
    const parent = join(projectPath, "canvases");
    const canvas = { id: randomUUID(), name: title(name), createdAt: new Date().toISOString() };
    const stored = board && (await externalize(projectPath, board)).board;
    await createFolder(parent, canvas.id, async (path) => {
      await writeFile(join(path, "canvas.json"), json(canvas));
      if (stored) await writeFile(join(path, "board.json"), json(stored));
      if (drawing) await writeFile(join(path, "drawing.excalidraw"), json(drawing));
    });
    return { ...canvas, hasOriginal: Boolean(drawing) };
  });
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
  // Node templates ride along when the backup has them, as the example project's do (FCV-102).
  const templates = value.templates === undefined ? [] : validateTemplates({ ...emptyTemplates(), templates: value.templates }).templates;
  return { project, canvases, templates };
}

app.disable("x-powered-by");
// One `http` line per /api request once it is answered (FCV-043), the ids taken from its path; the request's
// id rides along on every line it causes. A tab renews its edit lock every 10 s and the container's healthcheck
// asks every few seconds (marked `X-FronyCanvas-Probe`), so only refusals of those are logged.
const pathIds = /^\/api\/projects\/([0-9a-f-]{36})(?:\/canvases\/([0-9a-f-]{36}))?/;
app.use((req, res, next) => {
  if (!req.path.startsWith("/api/")) return next();
  const started = performance.now();
  const [, project, canvas] = req.path.match(pathIds) ?? [];
  const id = newLogId();
  res.on("close", () => {
    const renewal = /\/(?:locks|view)\/:holder$/.test(req.route?.path ?? "");
    if ((renewal || req.get("X-FronyCanvas-Probe")) && res.statusCode < 400) return;
    const status = res.statusCode;
    log("http", "request", {
      req: id, method: req.method,
      route: req.route?.path ?? req.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id").replace(/[0-9a-f]{64}/g, ":file"),
      status, ms: Math.round(performance.now() - started), project, canvas,
      source: req.get("X-FronyCanvas-Source"), code: res.locals.code, aborted: res.writableFinished ? undefined : true,
    }, status >= 500 ? "error" : status >= 400 ? "warn" : "info");
  });
  withLogContext({ req: id }, next);
});
app.use((req, res, next) => {
  const authority = req.get("host") || "";
  if (!loopback.test(authority) && !allowedHosts.has(authority.toLowerCase())) return sendError(res, 403, "이 주소로는 열 수 없습니다.");
  const origin = req.get("origin");
  if (origin && origin !== "http://" + authority) return sendError(res, 403, "다른 사이트의 요청은 받지 않습니다.");
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Cross-Origin-Resource-Policy", "same-origin");
  next();
});
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  // A zip project backup (FCV-026) is the one body that is not JSON.
  const zipImport = req.method === "POST" && req.path === "/projects/import" && req.is("application/zip");
  if (["POST", "PUT", "PATCH"].includes(req.method) && !req.is("application/json") && !zipImport) {
    return sendError(res, 415, "JSON 요청만 허용됩니다.");
  }
  next();
});
// A full project can contain several canvases, so its import limit is higher; a zip backup carries
// the image files too and is checked entry by entry (backend/project-archive.mjs).
app.use("/api/projects/import", express.raw({ type: "application/zip", limit: "1gb" }));
app.use("/api/projects/import", express.json({ limit: "96mb" }));
app.use("/api", express.json({ limit: "48mb" }));

// Who answers on this port, so `npx fronycanvas` finds a server already running instead of starting a second
// one on the same data (FCV-093).
app.get("/api/about", (_req, res) => {
  res.json({ app: "fronycanvas", version: packageInfo.version, local });
});

app.get("/api/settings", (_req, res) => { res.json(settings()); });
app.put("/api/settings", async (req, res) => { res.json(await saveSettings(dataDir, req.body, writeAtomic)); });

app.get("/api/projects", async (_req, res) => {
  res.json((await listFolders(projects, "project.json")).filter((item) => !isArchived(item)));
});

app.get("/api/projects/trash", async (_req, res) => {
  res.json((await listFolders(projects, "project.json")).filter(isArchived));
});

// Restores a zip backup (FCV-026) or a JSON backup from before it as a new project. Everything is
// validated first; the project is written in a staging folder under the data dir and renamed into place.
app.post("/api/projects/import", async (req, res) => {
  const zip = Boolean(req.is("application/zip"));
  if (zip && !(Buffer.isBuffer(req.body) && req.body.length)) fail(400, "프로젝트 백업 zip 파일이 비어 있습니다.", "invalid_archive");
  const backup = zip ? await parseArchive(req.body) : parseBackup(req.body);
  if (zip) {
    for (const item of backup.canvases) {
      if (item.original !== undefined) item.legacy = legacyText(item.original);
    }
  }
  const project = await importProject(backup, zip);
  res.status(201).json(await withProjectLock(project.id, () => projectDetail(project.id)));
});

// Writes a parsed backup as a new project and returns its project.json record; the seeded example comes in
// this way too (FCV-102).
async function importProject(backup, zip) {
  // Canvases are listed by createdAt, so each gets a later one than the last to keep the backup's order.
  const start = Date.now();
  const stamp = (step) => new Date(start + step).toISOString();
  const project = { id: randomUUID(), name: backup.project.name, createdAt: stamp(0) };
  await createFolder(projects, project.id, async (path) => {
    await writeFile(join(path, "project.json"), json(project));
    await writeFile(join(path, "description.md"), backup.project.description);
    if (backup.templates?.length) await writeFile(join(path, "templates.json"), json({ ...emptyTemplates(), templates: backup.templates }));
    if (backup.files?.length) {
      // Archived files go in as they are; the metadata last, as file-store writes them.
      const dir = join(path, "files");
      await mkdir(dir);
      for (const file of backup.files) {
        await writeFile(join(dir, `${file.id}.webp`), file.webp);
        await writeFile(join(dir, `${file.id}.thumb.webp`), file.thumb);
        await writeFile(join(dir, `${file.id}.json`), file.meta);
      }
    }
    const parent = join(path, "canvases");
    await mkdir(parent);
    for (const [index, item] of backup.canvases.entries()) {
      const canvas = { id: randomUUID(), name: item.name, createdAt: stamp(index + 1) };
      setArchived(canvas, item.archived);
      // A JSON backup's inline images go into the staging project's store, so a failed restore leaves none behind.
      const board = item.board && (zip ? item.board : (await externalize(path, item.board)).board);
      await createFolder(parent, canvas.id, async (canvasPath) => {
        await writeFile(join(canvasPath, "canvas.json"), json(canvas));
        if (board) await writeFile(join(canvasPath, "board.json"), json(board));
        if (item.legacy !== undefined) await writeFile(join(canvasPath, "drawing.excalidraw"), item.legacy);
        if (item.sets?.length) {
          await mkdir(join(canvasPath, "images"));
          for (const set of item.sets) await writeFile(join(canvasPath, "images", `${set.node}.json`), json(set));
        }
      });
    }
  });
  return project;
}

// The app and MCP (FCV-061) create and rename projects and canvases through these.
async function createProject({ name, description: text = "" }) {
  const note = description(text);
  const project = { id: randomUUID(), name: title(name), createdAt: new Date().toISOString() };
  await createFolder(projects, project.id, async (path) => {
    await writeFile(join(path, "project.json"), json(project));
    await writeFile(join(path, "description.md"), note);
    await mkdir(join(path, "canvases"));
  });
  return { ...project, description: note, templates: [], canvases: [], archivedCanvases: [] };
}

async function renameProject(projectId, name) {
  const valid = title(name);
  return withProjectLock(projectId, async () => {
    const { path, project } = await projectMetadata(projectId);
    project.name = valid;
    await writeAtomic(join(path, "project.json"), json(project));
    return project;
  });
}

async function renameCanvas(projectId, canvasId, name) {
  const valid = title(name);
  return withProjectLock(projectId, async () => {
    const { path, parent, canvas } = await canvasMetadata(projectId, canvasId);
    canvas.name = valid;
    await writeAtomic(join(path, "canvas.json"), json(canvas));
    return canvasWithOriginal(parent, canvas);
  });
}

app.post("/api/projects", async (req, res) => {
  res.status(201).json(await createProject({ name: req.body?.name, description: req.body?.description ?? "" }));
});

app.get("/api/projects/:projectId", async (req, res) => {
  res.json(await withProjectLock(req.params.projectId, () => projectDetail(req.params.projectId)));
});

app.put("/api/projects/:projectId/name", async (req, res) => {
  res.json(await renameProject(req.params.projectId, req.body?.name));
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

// The project as a zip archive (FCV-026), archived canvases included.
app.get("/api/projects/:projectId/backup", async (req, res) => {
  const { name, archive } = await withProjectLock(req.params.projectId, async () => {
    const { path, project } = await projectMetadata(req.params.projectId, true);
    const parent = join(path, "canvases");
    const canvases = (await listFolders(parent, "canvas.json")).map((canvas) => ({
      name: canvas.name, archived: isArchived(canvas), path: folder(parent, canvas.id),
    }));
    const note = await readFile(join(path, "description.md"), "utf8");
    const { templates } = await readTemplates(path);
    return { name: project.name, archive: await buildArchive(path, { name: project.name, description: note, templates, canvases }) };
  });
  res.attachment(archiveName(name)).type("application/zip")
    .send(Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength));
});

// `{ description, revision }`: with the revision the app read, a description changed since (by an AI, FCV-067)
// is not overwritten; the answer carries the new revision.
app.put("/api/projects/:projectId/description", async (req, res) => {
  const note = description(req.body?.description);
  const base = req.body?.revision;
  const written = await writeDescription(req.params.projectId, (current) => {
    if (base !== undefined && base !== descriptionRevision(current)) {
      fail(412, "다른 곳에서 프로젝트 설명이 바뀌었어요. 내 글을 복사해 두고 새로고침해 주세요.", "description_conflict");
    }
    return note;
  });
  res.json({ descriptionRevision: written.revision });
});

// Node templates (FCV-077), changed one at a time so two tabs never overwrite each other's list; each answers
// `{ templates }`, the list as now stored. Saving takes a template's fields and replaces the one of the same name.
app.post("/api/projects/:projectId/templates", async (req, res) => {
  const { name, title: nodeTitle, type, body, props, layout } = req.body ?? {};
  const template = validateTemplate({ name, title: nodeTitle, ...(type !== undefined && { type }), body, props, layout });
  let replaced = false;
  const templates = await writeTemplates(req.params.projectId, (list) => {
    const same = list.find((item) => item.name === template.name);
    replaced = Boolean(same);
    if (same) return list.map((item) => item === same ? { ...template, id: same.id } : item);
    if (list.length >= templateLimits.count) fail(409, "템플릿은 5개까지 저장할 수 있어요. 프로젝트 홈에서 하나를 지우면 더 저장할 수 있어요.", "too_many_templates");
    return [...list, { ...template, id: randomUUID() }];
  });
  res.status(replaced ? 200 : 201).json({ templates, replaced });
});

app.put("/api/projects/:projectId/templates/:templateId/name", async (req, res) => {
  const name = templateName(req.body?.name);
  const templates = await writeTemplates(req.params.projectId, (list) => {
    if (!list.some((item) => item.id === req.params.templateId)) fail(404, "템플릿을 찾지 못했어요.", "template_not_found");
    if (list.some((item) => item.name === name && item.id !== req.params.templateId)) {
      fail(409, "같은 이름의 템플릿이 있어요.", "template_name_taken");
    }
    return list.map((item) => item.id === req.params.templateId ? { ...item, name } : item);
  });
  res.json({ templates });
});

app.delete("/api/projects/:projectId/templates/:templateId", async (req, res) => {
  const templates = await writeTemplates(req.params.projectId, (list) => list.filter((item) => item.id !== req.params.templateId));
  res.json({ templates });
});

app.post("/api/projects/:projectId/canvases", async (req, res) => {
  const legacy = req.body?.legacy ?? req.body?.scene;
  const drawing = legacy === undefined ? undefined : scene(legacy);
  const board = req.body?.board === undefined ? (drawing ? undefined : emptyBoard()) : validateBoard(req.body.board);
  res.status(201).json(await createCanvas(req.params.projectId, { name: req.body?.name, board, drawing }));
});

app.put("/api/projects/:projectId/canvases/:canvasId/name", async (req, res) => {
  res.json(await renameCanvas(req.params.projectId, req.params.canvasId, req.body?.name));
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
  const saved = await writeBoard(req.params.projectId, req.params.canvasId, board, {
    source: sourceOf(req.get("X-FronyCanvas-Source")), ifMatch: match,
  });
  res.set("ETag", saved.etag);
  // Inline images were stored: tell the client their ids, so it can drop the inline copies.
  if (Object.keys(saved.files).length) res.json({ files: saved.files });
  else res.sendStatus(204);
});

// Heights the open tab measured for nodes an AI asked to fit to their text (FCV-059), `{ heights: { id: px } }`.
// Applied to the canvas as it is now and only where the mark is still set, so a second tab's report, or one
// after the owner resized the node, writes nothing.
app.put("/api/projects/:projectId/canvases/:canvasId/fit", async (req, res) => {
  const heights = req.body?.heights;
  const entries = heights && typeof heights === "object" && !Array.isArray(heights) ? Object.entries(heights) : null;
  if (
    !entries?.length || entries.length > 500 ||
    entries.some(([id, height]) => !/^[A-Za-z0-9_-]{1,128}$/.test(id) || !Number.isFinite(height) || height < 0 || height > 100_000)
  ) fail(400, "높이 목록이 올바르지 않습니다.");
  const { projectId, canvasId } = req.params;
  const pending = await withProjectLock(projectId, async () => {
    const { path } = await canvasMetadata(projectId, canvasId);
    const { layout } = storedBoard(await boardDocument(path));
    return entries.some(([id]) => layout[id]?.fit === true);
  });
  if (!pending) return res.sendStatus(204);
  const saved = await writeBoard(projectId, canvasId, (board) => applyMeasuredHeights(board, heights), { source: "browser" });
  res.set("ETag", saved.etag).sendStatus(204);
});

// Change events (FCV-025): `board` after every writeBoard, `images` after every candidate sidecar change.
app.get("/api/projects/:projectId/canvases/:canvasId/events", async (req, res) => {
  const { path } = await withProjectLock(req.params.projectId, () => canvasMetadata(req.params.projectId, req.params.canvasId));
  subscribe(path, res);
});

// What the open tab is editing (FCV-042): `{ ids, seq }` under the tab's own holder id, renewed while it
// edits and `ids: []` when it stops; MCP writes leave those elements alone.
const holderId = /^[A-Za-z0-9_-]{8,64}$/;
function lockRequest(req) {
  const { ids, seq } = req.body ?? {};
  if (
    !holderId.test(req.params.holder) || !Array.isArray(ids) || ids.length > 50 ||
    ids.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) ||
    !Number.isSafeInteger(seq) || seq < 0
  ) fail(400, "잠글 요소 목록이 올바르지 않습니다.");
  return { ids, seq };
}
app.put("/api/projects/:projectId/canvases/:canvasId/locks/:holder", async (req, res) => {
  const { ids, seq } = lockRequest(req);
  await withProjectLock(req.params.projectId, () => canvasMetadata(req.params.projectId, req.params.canvasId));
  holdElements(`${req.params.projectId}/${req.params.canvasId}`, req.params.holder, ids, seq);
  res.sendStatus(204);
});
// The project description the owner is editing (FCV-067), held as the element "description" under
// "<project>/description", so an AI's edit_project_description waits for them.
app.put("/api/projects/:projectId/description/locks/:holder", async (req, res) => {
  const { ids, seq } = lockRequest(req);
  if (ids.some((id) => id !== "description")) fail(400, "잠글 요소 목록이 올바르지 않습니다.");
  await withProjectLock(req.params.projectId, () => projectMetadata(req.params.projectId));
  holdElements(`${req.params.projectId}/description`, req.params.holder, ids, seq);
  res.sendStatus(204);
});

// The canvas area the tab shows (FCV-060): `{ view: { x, y, width, height } }` in canvas pixels while the
// page is visible, renewed every 10 s, and `{ view: null }` when it hides; read_canvas hands the latest to an AI.
app.put("/api/projects/:projectId/canvases/:canvasId/view/:holder", async (req, res) => {
  const view = req.body?.view;
  const coordinate = (value, min) => Number.isFinite(value) && value >= min && value <= 100_000_000;
  if (
    !holderId.test(req.params.holder) || view === undefined ||
    (view !== null && !(coordinate(view?.x, -100_000_000) && coordinate(view?.y, -100_000_000) && coordinate(view?.width, 1) && coordinate(view?.height, 1)))
  ) fail(400, "보이는 영역이 올바르지 않습니다.");
  await withProjectLock(req.params.projectId, () => canvasMetadata(req.params.projectId, req.params.canvasId));
  showView(`${req.params.projectId}/${req.params.canvasId}`, req.params.holder, view && { x: view.x, y: view.y, width: view.width, height: view.height });
  res.sendStatus(204);
});

// Edit history (FCV-025): earlier boards kept by writeBoard, newest first.
const history = "/api/projects/:projectId/canvases/:canvasId/history";

function snapshotNotFound() {
  fail(404, "이 캔버스의 변경 이력에 없는 버전입니다. GET …/history로 목록을 다시 보세요.", "snapshot_not_found");
}

app.get(history, async (req, res) => {
  const entries = await withProjectLock(req.params.projectId, async () => {
    const { path } = await canvasMetadata(req.params.projectId, req.params.canvasId);
    return listHistory(path);
  });
  res.json({ entries });
});

app.get(`${history}/:snapshotId`, async (req, res) => {
  if (!isSnapshotId(req.params.snapshotId)) snapshotNotFound();
  const text = await withProjectLock(req.params.projectId, async () => {
    const { path } = await canvasMetadata(req.params.projectId, req.params.canvasId);
    return readSnapshot(path, req.params.snapshotId);
  });
  if (text === null) snapshotNotFound();
  res.type("json").send(text);
});

// Writes the snapshot back as the board, keeping the current one in the history first.
app.post(`${history}/:snapshotId/restore`, async (req, res) => {
  if (!isSnapshotId(req.params.snapshotId)) snapshotNotFound();
  const text = await withProjectLock(req.params.projectId, async () => {
    const { path } = await canvasMetadata(req.params.projectId, req.params.canvasId);
    return readSnapshot(path, req.params.snapshotId);
  });
  if (text === null) snapshotNotFound();
  const source = req.get("X-FronyCanvas-Source") === undefined ? "browser" : sourceOf(req.get("X-FronyCanvas-Source"));
  const saved = await writeBoard(req.params.projectId, req.params.canvasId, JSON.parse(text), { source, force: true });
  res.set("ETag", saved.etag).json({ etag: saved.etag });
});

// Image files (FCV-023): uploads from the browser and from outside tools such as curl.
function imageId(value) {
  if (!isFileId(value)) fail(400, "이미지 id는 64자리 16진수(sha256)여야 합니다.");
  return value;
}

function fileNotFound() {
  fail(404, "이미지를 찾을 수 없습니다. 먼저 POST /api/projects/:id/files로 올리세요.");
}

// The upload body of POST /files: { bytes, mimeType, options } once its shape is checked.
function uploadBody(body) {
  const { data, mimeType, name, generation, extra } = body ?? {};
  if (typeof data !== "string" || !data || !base64.test(data)) fail(400, "data에는 이미지 바이트를 base64로 넣으세요.");
  if (typeof mimeType !== "string") fail(400, "mimeType에는 image/png, image/jpeg, image/webp 또는 image/gif를 넣으세요.");
  return { bytes: Buffer.from(data, "base64"), mimeType, options: { name, generation, extra } };
}

app.post("/api/projects/:projectId/files", async (req, res) => {
  const { bytes, mimeType, options: { name, generation, extra } } = uploadBody(req.body);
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

// The stored WebP as a download under the image's name (FCV-100). Never cached as immutable, since the name
// can change; served only where the UI is, so the public tunnel, which passes /mcp alone, never reaches it.
app.get("/api/projects/:projectId/files/:fileId/download", async (req, res) => {
  const id = imageId(req.params.fileId);
  const path = folder(projects, req.params.projectId);
  const [info, bytes] = await Promise.all([fileMeta(path, id), readFileBytes(path, id)]);
  if (!info || !bytes) fileNotFound();
  const fallback = typeof req.query.fallback === "string" ? req.query.fallback : "";
  res.set("Cache-Control", "no-cache").attachment(downloadName(info, fallback)).type("image/webp").send(bytes);
});

app.get("/api/projects/:projectId/files/:fileId/meta", async (req, res) => {
  const id = imageId(req.params.fileId);
  const info = await fileMeta(folder(projects, req.params.projectId), id);
  if (!info) fileNotFound();
  res.json(info);
});

// `name` alone renames the image (FCV-099); `generation` and `extra` merge as before.
app.patch("/api/projects/:projectId/files/:fileId/meta", async (req, res) => {
  const id = imageId(req.params.fileId);
  const { generation, extra, name } = req.body ?? {};
  // A bad name refuses the whole request before generation or extra is written.
  if (name !== undefined) validateImageName(name);
  let info = null;
  if (name === undefined || generation !== undefined || extra !== undefined) {
    info = await withProjectLock(req.params.projectId, async () => {
      const { path } = await projectMetadata(req.params.projectId);
      return patchMeta(path, id, { generation, extra });
    });
    if (!info) fileNotFound();
  }
  if (name !== undefined) info = await renameImage(req.params.projectId, id, name);
  if (!info) fileNotFound();
  res.json(info);
});

// Renames a project's image under its lock and tells every open tab of the project, whose image views show the
// name (FCV-099); null when the project has no such file.
async function renameImage(projectId, id, name) {
  const { info, canvases, path } = await withProjectLock(projectId, async () => {
    const { path } = await projectMetadata(projectId);
    return { path, info: await renameFile(path, id, name), canvases: await listFolders(join(path, "canvases"), "canvas.json") };
  });
  if (info) for (const canvas of canvases) emit(folder(join(path, "canvases"), canvas.id), "file", { file: id });
  return info;
}

// Image candidates per node (FCV-024): Retrieval, picks and Refine in canvases/<c>/images/<nodeId>.json.
// The final image is the node's `image` in board.json, set by the editor's save.
async function storedNodes(projectId, canvasId) {
  return withProjectLock(projectId, async () => {
    const { path } = await canvasMetadata(projectId, canvasId);
    let board;
    try {
      board = validateBoard(await readJSON(join(path, "board.json")));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      board = { nodes: [] };
    }
    return { projectPath: folder(projects, projectId), canvasPath: path, nodes: new Set(board.nodes.map((node) => node.id)) };
  });
}

async function storedNode({ projectId, canvasId, nodeId }) {
  const found = await storedNodes(projectId, canvasId);
  if (!isNodeId(nodeId) || !found.nodes.has(nodeId)) {
    fail(404, "저장된 캔버스에 이 노드가 없습니다. 캔버스를 저장한 뒤 다시 시도하세요.", "node_not_found");
  }
  return found;
}

async function setAnswer(projectPath, set) {
  const meta = {};
  for (const id of setFiles(set)) {
    const info = await fileMeta(projectPath, id);
    if (info) meta[id] = info;
  }
  return { set, meta };
}

// Either { file } naming a stored image, or the upload body of POST /files to store and add in one call.
async function candidate(projectPath, body) {
  if (body?.file === undefined) {
    const upload = uploadBody(body);
    return { id: fileId(upload.bytes), upload };
  }
  if (!isFileId(body.file)) fail(400, "file에는 64자리 16진수(sha256) 이미지 id를 넣으세요.", "unknown_file");
  if (!(await hasFile(projectPath, body.file))) {
    fail(404, "이 프로젝트에 없는 이미지입니다.", "file_not_found");
  }
  return { id: body.file };
}

// Runs one set op in the sidecar's queue. An upload is stored only after the op accepts it, so a
// refused image leaves no file behind. Answers { set, meta } and the added file's id.
async function editSet(params, op, body) {
  const { projectPath, canvasPath } = await storedNode(params);
  const added = body && await candidate(projectPath, body);
  const set = await updateSet(canvasPath, params.nodeId, async (current) => {
    const next = op(current, added?.id);
    if (added?.upload) {
      const { bytes, mimeType, options } = added.upload;
      await withProjectLock(params.projectId, () => put(projectPath, bytes, mimeType, options));
    }
    return next;
  });
  return { ...await setAnswer(projectPath, set), file: added?.id };
}

async function changeSet(req, res, op, body) {
  const { set, meta } = await editSet(req.params, op, body);
  res.json({ set, meta });
}

// The app's own upload in 이미지 작업 and MCP's add_image_candidate (FCV-108) add through the same queue: a
// Retrieval image, or a Refine image under `parent`, from `{ data, mimeType, name, generation, extra }` or `{ file }`.
const addImageCandidate = ({ projectId, canvasId, nodeId, parent }, body) =>
  editSet({ projectId, canvasId, nodeId }, (set, id) => parent ? addRefine(set, parent, id) : addRetrieval(set, id), body);

const imageSets = "/api/projects/:projectId/canvases/:canvasId/images";

app.get(imageSets, async (req, res) => {
  const { canvasPath, nodes } = await storedNodes(req.params.projectId, req.params.canvasId);
  const sets = {};
  for (const nodeId of nodes) {
    const set = await readSet(canvasPath, nodeId);
    if (set.retrieval.length) sets[nodeId] = set;
  }
  res.json({ sets });
});

app.get(`${imageSets}/:nodeId`, async (req, res) => {
  const { projectPath, canvasPath } = await storedNode(req.params);
  res.json(await setAnswer(projectPath, await readSet(canvasPath, req.params.nodeId)));
});

app.post(`${imageSets}/:nodeId/retrieval`, (req, res) =>
  changeSet(req, res, (set, id) => addRetrieval(set, id), req.body ?? {}));

app.delete(`${imageSets}/:nodeId/retrieval/:file`, (req, res) =>
  changeSet(req, res, (set) => removeRetrieval(set, req.params.file)));

app.post(`${imageSets}/:nodeId/refine/:parent`, (req, res) =>
  changeSet(req, res, (set, id) => addRefine(set, req.params.parent, id), req.body ?? {}));

app.delete(`${imageSets}/:nodeId/refine/:parent/:file`, (req, res) =>
  changeSet(req, res, (set) => removeRefine(set, req.params.parent, req.params.file)));

// What only the open tab sees (FCV-043): merges of outside writes, save conflicts and failures, its own errors.
// Logged as module `browser`, with plain fields only: the tab sends ids, counts, codes and unit keys, no content.
const clientEvents = new Set(["merge", "merge_conflict", "save_failed", "error"]);
const reservedFields = new Set(["at", "level", "module", "event", "req", "call"]);
app.post("/api/client-log", (req, res) => {
  const events = req.body?.events;
  if (!Array.isArray(events) || events.length > 50) fail(400, "로그 형식이 올바르지 않습니다.");
  for (const item of events) {
    if (!clientEvents.has(item?.event)) continue;
    const fields = {};
    for (const [key, value] of Object.entries(item).slice(0, 16)) {
      if (reservedFields.has(key) || !/^[a-z][A-Za-z_]{0,30}$/.test(key)) continue;
      if ((typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean") fields[key] = value;
      else if (typeof value === "string") fields[key] = value.slice(0, 300);
      else if (Array.isArray(value)) fields[key] = value.filter((part) => typeof part === "string").slice(0, 20).map((part) => part.slice(0, 200));
    }
    log("browser", item.event, fields, item.event === "error" ? "warn" : "info");
  }
  res.sendStatus(204);
});

app.use("/api", (_req, res) => sendError(res, 404, "요청을 찾을 수 없습니다."));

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

const store = {
  projects, folder, withProjectLock, projectMetadata, canvasMetadata, projectDetail, listFolders, isArchived,
  boardDocument, storedBoard, revision, writeBoard, createCanvas, storedNode, writeDescription, descriptionRevision,
  createProject, renameProject, renameCanvas, renameImage, addImageCandidate, settings,
  // Where the owner's browser opens this server, for links the AI hands out (FCV-092, FCV-100): the loopback
  // port in local mode, else the first FRONYCANVAS_ALLOWED_HOSTS entry, the private-network name.
  ...(local ? { appUrl: () => `http://127.0.0.1:${server.address().port}` }
    : allowedHosts.size && { appUrl: () => `http://${[...allowedHosts][0]}` }),
};
if (local) app.use(localMcpApp({ store }));

// Beside backend/, not the working directory: the npm package runs from wherever it is installed.
app.use(express.static(fileURLToPath(new URL("../dist", import.meta.url))));
app.use((error, _req, res, _next) => {
  if (error.code === "ENOENT") {
    return sendError(res, 404, "프로젝트 또는 캔버스를 찾을 수 없습니다.");
  }
  if (error.status >= 400 && error.status < 500) {
    if (error.type === "entity.too.large") return sendError(res, error.status, "프로젝트 또는 캔버스 용량을 초과했습니다.", "too_large");
    if (error.type === "entity.parse.failed") return sendError(res, error.status, "JSON 본문을 읽을 수 없습니다.", "invalid_json");
    // Only codes we set ourselves; Node's own (ENOENT, ERR_…) never reach the answer.
    return sendError(res, error.status, error.message, typeof error.code === "string" && apiCode.test(error.code) ? error.code : undefined);
  }
  log("http", "error", errorFields(error), "error");
  sendError(res, 500, "작업 파일을 읽거나 저장하지 못했습니다.");
});

// A fresh local install opens on the example project (FCV-102): FRONYCANVAS_EXAMPLE names its language (ko or en,
// which bin/fronycanvas.mjs takes from the system) and the data folder has no projects folder yet, so an example
// the owner deleted never comes back and the hosted server, which never sets it, never seeds.
const exampleLanguage = setting("EXAMPLE");
const seedExample = Object.hasOwn(exampleProjects, exampleLanguage ?? "") && !(await stat(projects).catch(() => null));
await mkdir(projects, { recursive: true });
await loadSettings(dataDir);
if (seedExample) {
  const project = await importProject(parseBackup(structuredClone(exampleProjects[exampleLanguage])), false);
  log("server", "example_created", { project: project.id, language: exampleLanguage });
}
const server = app.listen(port, host, function () {
  log("server", "listening", { message: `FronyCanvas is listening on ${host}:${this.address().port}`, host, port: this.address().port });
  // `npx fronycanvas` starts the server over an IPC channel and waits for this (FCV-093).
  process.send?.({ listening: this.address().port });
});
server.once("error", (error) => {
  log("server", "listen_failed", { code: error.code, port }, "error");
  process.exit(1);
});
const mcpServer = mcpPort && await startMcp({ port: Number(mcpPort), host: mcpHost, auth: mcpAuth, store });

// Open event streams would keep the server up: end them and close, so `docker compose down`, the e2e
// teardown and CI stop at once. A request still running gets a moment before the process exits anyway.
function shutdown() {
  endAll();
  server.close();
  server.closeIdleConnections();
  mcpServer?.close();
  mcpServer?.closeIdleConnections();
  setTimeout(() => process.exit(0), 1000).unref();
}
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, shutdown);
// Started by `npx fronycanvas`: stop with it, even when it was killed outright.
if (process.connected) process.once("disconnect", shutdown);
