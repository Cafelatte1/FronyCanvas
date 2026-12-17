// Project backups as zip archives (FCV-026). The archive holds the stored boards, the image candidate
// sidecars and the image files with their metadata as they are on disk, so nothing is re-encoded:
//   manifest.json                     { type, version, createdAt, project: { name, description }, canvases: [{ dir, name, archived }] }
//   templates.json                    the project's node templates, when it has any (FCV-077)
//   canvases/c<n>/board.json          the stored board (image refs are file ids, `files` is {})
//   canvases/c<n>/images/<node>.json  the node's candidate sidecar
//   canvases/c<n>/drawing.excalidraw  the canvas's Excalidraw original, when it has one
//   files/<id>.webp, .thumb.webp, .json
// An uploaded archive is untrusted: parseArchive checks every path and declared size before inflating
// and validates everything before the caller writes anything.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { unzipSync, zipSync } from "fflate";
import sharp from "sharp";
import { validateBoard } from "../shared/board.mjs";
import { imageRefs } from "../shared/board-graph.js";
import { validateImageMeta } from "../shared/image-meta.mjs";
import { setFiles, validateImageSet } from "../shared/image-set.mjs";
import { emptyTemplates, validateTemplates } from "../shared/node-template.mjs";

export const ARCHIVE_TYPE = "fronycanvas-project-archive";
export const ARCHIVE_VERSION = 1;
export const archiveLimits = {
  entries: 20_000,
  totalBytes: 1024 * 1024 * 1024,
  webpBytes: 32 * 1024 * 1024,
  jsonBytes: 48 * 1024 * 1024,
  canvases: 2000,
};

const MiB = 1024 * 1024;
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, ...(code && { code }) });
}
const invalid = (message) => fail(400, message, "invalid_archive");

// Project and canvas names and the project description, as every other write path checks them.
export function title(value) {
  const name = typeof value === "string" && value.trim();
  if (!name || name.length > 120) fail(400, "이름은 1~120자로 입력하세요.");
  return name;
}

export function description(value) {
  if (typeof value !== "string" || value.length > 500_000) {
    fail(400, "프로젝트 설명은 50만 자까지 입력할 수 있습니다.");
  }
  return value;
}

async function readOptional(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// Builds the archive of one project. `canvases` are { name, archived, path } in the project's
// canvas order. Sidecars are taken for the board's nodes only, so the archive always restores;
// a sidecar whose node was deleted stays behind. Returns the zip bytes.
export async function buildArchive(projectDir, { name, description: note, templates = [], canvases }) {
  const entries = {};
  const deflated = (value) => [encoder.encode(json(value)), { level: 6 }];
  const ids = new Set();
  const manifest = {
    type: ARCHIVE_TYPE, version: ARCHIVE_VERSION, createdAt: new Date().toISOString(),
    project: { name, description: note }, canvases: [],
  };
  for (const [index, canvas] of canvases.entries()) {
    const dir = `c${index + 1}`;
    // An imported canvas keeps its Excalidraw original beside the board, or holds only the original until first saved.
    const original = await readOptional(join(canvas.path, "drawing.excalidraw"));
    if (original) entries[`canvases/${dir}/drawing.excalidraw`] = [original, { level: 6 }];
    const text = await readOptional(join(canvas.path, "board.json"));
    if (!text && !original) fail(500, `캔버스 "${canvas.name}"의 내용을 찾지 못해 백업할 수 없습니다.`);
    if (!text) {
      manifest.canvases.push({ dir, name: canvas.name, archived: canvas.archived });
      continue;
    }
    const board = validateBoard(JSON.parse(text.toString("utf8")));
    if (Object.keys(board.files).length) {
      fail(409, `캔버스 "${canvas.name}"에 아직 파일로 옮기지 않은 이미지가 있습니다. 캔버스를 한 번 열어 저장한 뒤 다시 백업하세요.`, "canvas_not_saved");
    }
    entries[`canvases/${dir}/board.json`] = deflated(board);
    for (const ref of imageRefs(board)) ids.add(ref);
    for (const node of board.nodes) {
      const sidecar = await readOptional(join(canvas.path, "images", `${node.id}.json`));
      if (!sidecar) continue;
      const set = validateImageSet(JSON.parse(sidecar.toString("utf8")));
      entries[`canvases/${dir}/images/${node.id}.json`] = deflated(set);
      for (const id of setFiles(set)) ids.add(id);
    }
    manifest.canvases.push({ dir, name: canvas.name, archived: canvas.archived });
  }
  entries["manifest.json"] = deflated(manifest);
  if (templates.length) entries["templates.json"] = deflated(validateTemplates({ ...emptyTemplates(), templates }));
  for (const id of [...ids].sort()) {
    const files = join(projectDir, "files");
    const metaBytes = await readOptional(join(files, `${id}.json`));
    if (!metaBytes) fail(500, "백업할 이미지 파일을 찾지 못했습니다.");
    const webp = await readFile(join(files, `${id}.webp`));
    const thumb = await readFile(join(files, `${id}.thumb.webp`));
    // The checks a restore makes, so a stored file that would be refused fails the backup instead.
    let meta;
    try {
      meta = validateImageMeta(JSON.parse(metaBytes.toString("utf8")));
    } catch {
      meta = null;
    }
    if (meta?.id !== id || meta.stored.bytes !== webp.length || meta.thumb.bytes !== thumb.length) {
      fail(500, `이미지 files/${id}.json의 메타데이터가 올바르지 않아 백업할 수 없습니다.`);
    }
    // WebP is already compressed, so it is stored as is; the metadata goes in byte for byte.
    entries[`files/${id}.webp`] = [webp, { level: 0 }];
    entries[`files/${id}.thumb.webp`] = [thumb, { level: 0 }];
    entries[`files/${id}.json`] = [metaBytes, { level: 6 }];
  }
  // A backup must restore: hold it to the limits an upload is held to.
  const tooLarge = (message) => fail(413, `프로젝트가 백업 용량을 초과했습니다: ${message}`, "too_large");
  const names = Object.keys(entries);
  if (names.length > archiveLimits.entries) tooLarge(`항목이 ${archiveLimits.entries}개를 넘습니다.`);
  let total = 0;
  for (const name of names) {
    const size = entries[name][0].length;
    const max = allowed.find((rule) => rule.pattern.test(name)).max;
    if (size > max) tooLarge(`${name}이 ${max / MiB}MiB를 넘습니다.`);
    total += size;
  }
  if (total > archiveLimits.totalBytes) tooLarge("압축을 푼 크기가 1GiB를 넘습니다.");
  const archive = zipSync(entries);
  if (archive.length > archiveLimits.totalBytes) tooLarge("zip 파일이 1GiB를 넘습니다.");
  return archive;
}

const unsafePath = /(?:^|\/)\.\.(?:\/|$)|\\|^\/|^[A-Za-z]:/;
const allowed = [
  { pattern: /^manifest\.json$/, kind: "manifest", max: archiveLimits.jsonBytes },
  { pattern: /^templates\.json$/, kind: "templates", max: archiveLimits.jsonBytes },
  { pattern: /^canvases\/(c[1-9][0-9]{0,3})\/board\.json$/, kind: "board", max: archiveLimits.jsonBytes },
  { pattern: /^canvases\/(c[1-9][0-9]{0,3})\/drawing\.excalidraw$/, kind: "original", max: archiveLimits.jsonBytes },
  { pattern: /^canvases\/(c[1-9][0-9]{0,3})\/images\/([A-Za-z0-9_-]{1,128})\.json$/, kind: "sidecar", max: archiveLimits.jsonBytes },
  { pattern: /^files\/([0-9a-f]{64})\.webp$/, kind: "webp", max: archiveLimits.webpBytes },
  { pattern: /^files\/([0-9a-f]{64})\.thumb\.webp$/, kind: "thumb", max: archiveLimits.webpBytes },
  { pattern: /^files\/([0-9a-f]{64})\.json$/, kind: "meta", max: archiveLimits.jsonBytes },
];

// Every entry name is checked against the allow-list and every declared size against the limits
// before anything is inflated; the filter throws, so one bad entry stops the whole archive.
function inflate(bytes) {
  let count = 0;
  let total = 0;
  const declared = new Map();
  const filter = ({ name, size, originalSize }) => {
    count += 1;
    if (count > archiveLimits.entries) invalid(`백업 파일의 항목이 ${archiveLimits.entries}개를 넘습니다.`);
    if (unsafePath.test(name)) invalid(`백업 파일에 허용되지 않는 경로가 있습니다: ${name.slice(0, 200)}`);
    const rule = allowed.find((item) => item.pattern.test(name));
    if (!rule) invalid(`백업 파일에 알 수 없는 항목이 있습니다: ${name.slice(0, 200)}`);
    if (declared.has(name)) invalid(`백업 파일에 같은 항목이 두 번 있습니다: ${name}`);
    // A stored entry is sliced by its compressed size, an inflated one by its declared size: limit both.
    const largest = Math.max(size, originalSize);
    if (largest > rule.max) {
      fail(413, `백업 파일의 ${name} 항목이 ${rule.max / MiB}MiB를 넘습니다.`, "too_large");
    }
    total += largest;
    if (total > archiveLimits.totalBytes) fail(413, "백업 파일의 압축을 푼 크기가 1GiB를 넘습니다.", "too_large");
    declared.set(name, originalSize);
    return true;
  };
  let files;
  try {
    files = unzipSync(bytes, { filter });
  } catch (error) {
    if (error.status) throw error;
    invalid("zip 파일을 읽을 수 없습니다. 손상되지 않은 FronyCanvas 프로젝트 백업인지 확인하세요.");
  }
  for (const [name, data] of Object.entries(files)) {
    if (data.length !== declared.get(name)) invalid(`백업 파일의 ${name} 항목이 손상되었습니다.`);
  }
  return files;
}

function parseJson(name, data) {
  try {
    return JSON.parse(decoder.decode(data));
  } catch {
    invalid(`백업 파일의 ${name}을 읽을 수 없습니다.`);
  }
}

// Runs a shared validator and names the entry when it refuses.
function checked(name, validate, value) {
  try {
    return validate(value);
  } catch (error) {
    if (error.status !== 400) throw error;
    invalid(`백업 파일의 ${name}이 올바르지 않습니다: ${error.message}`);
  }
}

function isWebp(data) {
  const head = Buffer.from(data.buffer, data.byteOffset, Math.min(12, data.length));
  return head.length === 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP";
}

async function checkWebp(name, data) {
  if (!isWebp(data)) invalid(`백업 파일의 ${name}이 WebP 이미지가 아닙니다.`);
  let info;
  try {
    info = await sharp(data).metadata();
  } catch {
    info = null;
  }
  if (info?.format !== "webp") invalid(`백업 파일의 ${name}을 WebP로 읽을 수 없습니다.`);
}

// Parses and validates an uploaded archive. Returns { project: { name, description }, templates, canvases:
// [{ name, archived, board?, original?, sets }], files: [{ id, webp, thumb, meta }] }, where `meta` is the
// metadata bytes as archived. Throws a 400 (or 413 for sizes) naming the first problem.
export async function parseArchive(bytes) {
  const entries = inflate(bytes);
  const canvasDirs = new Map();
  const files = new Map();
  const dirOf = (dir) => {
    if (!canvasDirs.has(dir)) canvasDirs.set(dir, { board: null, original: null, sets: new Map() });
    return canvasDirs.get(dir);
  };
  const fileOf = (id) => {
    if (!files.has(id)) files.set(id, {});
    return files.get(id);
  };
  let manifest;
  let templates;
  for (const [name, data] of Object.entries(entries)) {
    const rule = allowed.find((item) => item.pattern.test(name));
    const [, first, second] = name.match(rule.pattern);
    if (rule.kind === "manifest") manifest = parseJson(name, data);
    else if (rule.kind === "templates") templates = checked(name, validateTemplates, parseJson(name, data)).templates;
    else if (rule.kind === "board") dirOf(first).board = { name, data };
    else if (rule.kind === "original") dirOf(first).original = { name, data };
    else if (rule.kind === "sidecar") dirOf(first).sets.set(second, { name, data });
    else fileOf(first)[rule.kind] = data;
  }

  const badManifest = () => invalid("백업 파일의 manifest.json이 FronyCanvas 프로젝트 백업 형식이 아닙니다.");
  if (!manifest || manifest.type !== ARCHIVE_TYPE || manifest.version !== ARCHIVE_VERSION ||
    !manifest.project || typeof manifest.project !== "object" ||
    !Array.isArray(manifest.canvases) || manifest.canvases.length > archiveLimits.canvases) badManifest();
  const project = {
    name: checked("manifest.json", title, manifest.project.name),
    description: checked("manifest.json", description, manifest.project.description),
  };
  const listed = new Set();
  const canvasList = manifest.canvases.map((item) => {
    if (!item || typeof item !== "object" || typeof item.dir !== "string" || !/^c[1-9][0-9]{0,3}$/.test(item.dir) ||
      listed.has(item.dir) || typeof item.archived !== "boolean") badManifest();
    listed.add(item.dir);
    return { dir: item.dir, name: checked("manifest.json", title, item.name), archived: item.archived };
  });
  for (const dir of canvasDirs.keys()) {
    if (!listed.has(dir)) invalid(`백업 파일의 canvases/${dir}가 manifest.json에 없습니다.`);
  }

  for (const [id, file] of files) {
    for (const [kind, suffix] of [["webp", ".webp"], ["thumb", ".thumb.webp"], ["meta", ".json"]]) {
      if (!file[kind]) invalid(`백업 파일에 files/${id}${suffix}가 없습니다.`);
    }
    await checkWebp(`files/${id}.webp`, file.webp);
    await checkWebp(`files/${id}.thumb.webp`, file.thumb);
    const metaName = `files/${id}.json`;
    const meta = checked(metaName, validateImageMeta, parseJson(metaName, file.meta));
    if (meta.id !== id) invalid(`백업 파일의 ${metaName}에 적힌 id가 파일 이름과 다릅니다.`);
    if (meta.stored.bytes !== file.webp.length || meta.thumb.bytes !== file.thumb.length) {
      invalid(`백업 파일의 ${metaName}에 적힌 크기가 이미지 파일과 다릅니다.`);
    }
  }
  const needFile = (where, id) => {
    if (!files.has(id)) invalid(`백업 파일의 ${where}가 가리키는 이미지 files/${id}.webp가 없습니다.`);
  };

  const canvases = canvasList.map(({ dir, name, archived }) => {
    const found = canvasDirs.get(dir);
    if (!found?.board && !found?.original) invalid(`백업 파일에 canvases/${dir}/board.json이 없습니다.`);
    // The original is checked as an Excalidraw scene by the caller, which owns that check.
    let original;
    if (found.original) {
      try {
        original = decoder.decode(found.original.data);
      } catch {
        invalid(`백업 파일의 ${found.original.name}을 읽을 수 없습니다.`);
      }
    }
    if (!found.board) {
      if (found.sets.size) invalid(`백업 파일의 canvases/${dir}/images가 board.json이 없는 캔버스에 있습니다.`);
      return { name, archived, original, sets: [] };
    }
    const board = checked(found.board.name, validateBoard, parseJson(found.board.name, found.board.data));
    if (Object.keys(board.files).length) invalid(`백업 파일의 ${found.board.name}에 파일로 옮기지 않은 이미지가 있습니다.`);
    for (const ref of imageRefs(board)) needFile(found.board.name, ref);
    const nodes = new Set(board.nodes.map((node) => node.id));
    const sets = [];
    for (const [nodeId, entry] of found.sets) {
      const set = checked(entry.name, validateImageSet, parseJson(entry.name, entry.data));
      if (set.node !== nodeId || !nodes.has(nodeId)) invalid(`백업 파일의 ${entry.name}이 캔버스에 없는 노드를 가리킵니다.`);
      for (const id of setFiles(set)) needFile(entry.name, id);
      sets.push(set);
    }
    return { name, archived, board, original, sets };
  });

  return {
    project,
    templates: templates ?? [],
    canvases,
    files: [...files].map(([id, file]) => ({ id, webp: file.webp, thumb: file.thumb, meta: file.meta })),
  };
}

// The archive's file name: the project name made safe for file systems, as the JSON backup was.
export const archiveName = (name) => `${(name || "project").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")}.fronycanvas-project.zip`;
