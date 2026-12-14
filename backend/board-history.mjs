// Edit history of a canvas (FCV-025): canvases/<c>/history/<savedAt>-<etag 12>.json holds an earlier
// board.json byte for byte, and history/index.json lists them newest first beside `current`, the source
// and revision of the write that produced the board now stored. On-machine only: zip backups leave it out.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { validateBoard } from "../shared/board.mjs";

export const sources = ["browser", "api", "mcp"];
export const maxSnapshots = 100;
export const snapshotGap = 10 * 60 * 1000;
const fileId = /^[0-9a-f]{64}$/;
const snapshotId = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{12}$/;

// `X-FronyCanvas-Source` as one of `sources`; anything else is "api".
export const sourceOf = (value) => sources.includes(value) ? value : "api";
export const isSnapshotId = (id) => typeof id === "string" && snapshotId.test(id);
const revision = (content) => '"' + createHash("sha256").update(content).digest("hex") + '"';
const historyDir = (canvasDir) => join(canvasDir, "history");
const indexPath = (canvasDir) => join(historyDir(canvasDir), "index.json");
const json = (value) => JSON.stringify(value, null, 2) + "\n";

async function writeAtomic(path, text) {
  await mkdir(dirname(path), { recursive: true });
  const temp = join(dirname(path), "." + randomUUID());
  try {
    await writeFile(temp, text, { flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function readOptional(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function readIndex(canvasDir) {
  const text = await readOptional(indexPath(canvasDir));
  const stored = text ? JSON.parse(text) : {};
  return { current: stored.current ?? null, entries: Array.isArray(stored.entries) ? stored.entries : [] };
}

// Node count of a stored board, v1 or v2; 0 when it does not validate.
function nodeCount(text) {
  try {
    return validateBoard(JSON.parse(text)).nodes.length;
  } catch {
    return 0;
  }
}

// Whether writing over `previous` keeps it as a snapshot: none yet, the newest older than 10 minutes, or
// another source than the one that wrote it (unknown counts as another), so the state before an AI write stays.
export function needsSnapshot(index, previousEtag, source, now) {
  const newest = index.entries[0];
  if (!newest) return true;
  if (now - Date.parse(newest.savedAt) >= snapshotGap) return true;
  const producer = index.current?.etag === previousEtag ? index.current.source : null;
  return producer !== source;
}

// Writes the next board through `write()`, keeping `previous` (board.json's text, or null when there
// is none) as a snapshot when the policy calls for it, then records `source` as the new board's producer.
// `force` always keeps it (a restore, so the restore can be undone). Callers hold the project lock.
// Returns the new entry, or null.
export async function recordWrite(canvasDir, { previous, next, source, force = false, now = Date.now(), write }) {
  const index = await readIndex(canvasDir);
  const previousEtag = previous === null ? null : revision(previous);
  let entry = null;
  if (previous !== null && (force || needsSnapshot(index, previousEtag, source, now))) {
    const savedAt = new Date(now).toISOString();
    entry = {
      id: `${savedAt.replaceAll(":", "-")}-${previousEtag.slice(1, 13)}`,
      savedAt,
      source: index.current?.etag === previousEtag ? index.current.source : null,
      bytes: Buffer.byteLength(previous, "utf8"),
      nodes: nodeCount(previous),
    };
    await writeAtomic(join(historyDir(canvasDir), `${entry.id}.json`), previous);
  }
  await write();
  const entries = entry ? [entry, ...index.entries.filter((item) => item.id !== entry.id)] : index.entries;
  const kept = entries.slice(0, maxSnapshots);
  await writeAtomic(indexPath(canvasDir), json({ current: { source, etag: revision(next) }, entries: kept }));
  for (const old of entries.slice(maxSnapshots)) {
    if (isSnapshotId(old.id)) await rm(join(historyDir(canvasDir), `${old.id}.json`), { force: true });
  }
  return entry;
}

export async function listHistory(canvasDir) {
  return (await readIndex(canvasDir)).entries;
}

// The stored snapshot's text, or null when the canvas has no such entry.
export async function readSnapshot(canvasDir, id) {
  if (!isSnapshotId(id)) return null;
  if (!(await readIndex(canvasDir)).entries.some((entry) => entry.id === id)) return null;
  return readOptional(join(historyDir(canvasDir), `${id}.json`));
}

// Every file id any snapshot of the project refers to (for file-store's unused()).
export async function snapshotRefs(projectDir) {
  const refs = new Set();
  const list = async (path) => {
    try {
      return await readdir(path, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  for (const canvas of await list(join(projectDir, "canvases"))) {
    if (!canvas.isDirectory()) continue;
    const dir = join(projectDir, "canvases", canvas.name, "history");
    for (const file of await list(dir)) {
      if (!file.isFile() || !isSnapshotId(file.name.slice(0, -5)) || !file.name.endsWith(".json")) continue;
      // Read as stored, not validated: a snapshot that no longer validates still keeps its images.
      const board = JSON.parse(await readFile(join(dir, file.name), "utf8"));
      for (const node of Array.isArray(board.nodes) ? board.nodes : []) if (fileId.test(node?.image)) refs.add(node.image);
      for (const item of Array.isArray(board.decorations) ? board.decorations : []) if (fileId.test(item?.fileId)) refs.add(item.fileId);
    }
  }
  return refs;
}
