import { emptyBoard, validateBoard } from "../server/board.mjs";
import { keepUsedFiles } from "./board-model.js";

const prefix = "FronyCanvas selection v1\n";
const legacyPrefix = "MyCanvas selection v1\n";
let localCopy;

export function selectedComponents(board, itemIds) {
  const ids = new Set(itemIds);
  const items = board.items.filter(({ id }) => ids.has(id));
  if (!items.length) return null;
  return keepUsedFiles({
    ...emptyBoard(), items, files: board.files,
    links: board.links.filter(({ from, to }) => ids.has(from) && ids.has(to)),
    startSceneId: ids.has(board.startSceneId) ? board.startSceneId : null,
  });
}

export function clipboardText(components) {
  localCopy = components;
  return prefix + JSON.stringify(components);
}

export function readClipboardText(text) {
  const start = [prefix, legacyPrefix].find((value) => text.startsWith(value));
  if (!start) return null;
  try {
    return validateBoard(JSON.parse(text.slice(start.length)));
  } catch {
    return null;
  }
}

export async function copyToClipboard(components) {
  const text = clipboardText(components);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Browser clipboard permissions vary. Keep the copy available in this tab.
  }
}

export async function readClipboard() {
  try {
    return readClipboardText(await navigator.clipboard.readText());
  } catch {
    return localCopy;
  }
}

export function insertComponents(board, components, offset) {
  const ids = new Map(components.items.map(({ id }) => [id, crypto.randomUUID()]));
  const files = { ...board.files };
  const fileIds = new Map();
  for (const [id, file] of Object.entries(components.files)) {
    const existing = files[id];
    const newId = existing && (existing.dataURL !== file.dataURL || existing.name !== file.name) ? crypto.randomUUID() : id;
    files[newId] = file;
    fileIds.set(id, newId);
  }

  const items = components.items.map((item) => ({
    ...item, id: ids.get(item.id), x: item.x + offset.x, y: item.y + offset.y,
    ...(item.fileId ? { fileId: fileIds.get(item.fileId) } : {}),
  }));
  const links = components.links.map((link) => ({
    ...link, id: crypto.randomUUID(), from: ids.get(link.from), to: ids.get(link.to),
  }));
  const startSceneId = board.items.some((item) => item.type === "scene")
    ? board.startSceneId : ids.get(components.startSceneId) ?? items.find((item) => item.type === "scene")?.id ?? null;
  return {
    board: validateBoard({ ...board, items: [...board.items, ...items], links: [...board.links, ...links], files, startSceneId }),
    selection: { items: items.map(({ id }) => id), links: [] },
  };
}
