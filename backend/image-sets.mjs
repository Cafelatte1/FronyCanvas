// Image candidate sidecars (FCV-024): canvases/<c>/images/<nodeId>.json beside board.json, one per
// node, in the shape of shared/image-set.mjs. Writes to one file go through one in-process queue
// and replace the file atomically (temp file, then rename).
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { emptySet, isNodeId, setFiles, validateImageSet } from "../shared/image-set.mjs";
import { emit } from "./events.mjs";

const json = (value) => JSON.stringify(value, null, 2) + "\n";

export function sidecarPath(canvasDir, nodeId) {
  if (!isNodeId(nodeId)) throw Object.assign(new Error("노드를 찾을 수 없습니다."), { status: 404, code: "node_not_found" });
  return join(canvasDir, "images", `${nodeId}.json`);
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// The node's set, or an empty one when it has no sidecar yet.
export async function readSet(canvasDir, nodeId) {
  const stored = await readJson(sidecarPath(canvasDir, nodeId));
  return stored ? validateImageSet(stored) : emptySet(nodeId);
}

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

const queues = new Map();

// Runs `action(set)` alone for this sidecar: it reads the current set, may await other work and returns
// the next set (or the same one to write nothing). Resolves to the set that is stored afterwards.
// A write tells the canvas's open streams with an `images` event (FCV-025).
export async function updateSet(canvasDir, nodeId, action) {
  const path = sidecarPath(canvasDir, nodeId);
  const previous = queues.get(path) ?? Promise.resolve();
  let release;
  const turn = new Promise((resolve) => { release = resolve; });
  queues.set(path, turn);
  await previous;
  try {
    const current = await readSet(canvasDir, nodeId);
    const next = await action(current);
    if (next !== current) {
      await writeAtomic(path, json(validateImageSet(next)));
      emit(canvasDir, "images", { node: nodeId });
    }
    return next;
  } finally {
    if (queues.get(path) === turn) queues.delete(path);
    release();
  }
}

// Every file id any sidecar of the project refers to (for file-store's unused()).
export async function sidecarRefs(projectDir) {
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
    const dir = join(projectDir, "canvases", canvas.name, "images");
    for (const entry of await list(dir)) {
      if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith(".")) continue;
      const stored = await readJson(join(dir, entry.name));
      if (stored) for (const id of setFiles(validateImageSet(stored))) refs.add(id);
    }
  }
  return refs;
}
