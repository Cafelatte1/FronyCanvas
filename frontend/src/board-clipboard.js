import { emptyBoard, validateBoard } from "../../shared/board.mjs";
import { newId, usedFiles } from "../../shared/board-graph.js";
import { elementFrame, placeMissing } from "./board-model.js";

const prefix = "FronyCanvas selection v1\n";
const legacyPrefix = "MyCanvas selection v1\n";
let localCopy;

// A v2 fragment: the selected nodes, selected containers with their children, the edges among them,
// the selected decorations (and annotation links among what is copied) and the files they use.
export function selectedComponents(board, ids) {
  const selected = new Set(ids);
  const containers = board.containers.filter(({ id }) => selected.has(id));
  const nodeIds = new Set([
    ...board.nodes.filter(({ id }) => selected.has(id)).map(({ id }) => id),
    ...containers.flatMap((container) => container.nodes),
  ]);
  const items = board.decorations.filter((item) => item.kind !== "link" && selected.has(item.id));
  if (!nodeIds.size && !containers.length && !items.length) return null;
  const nodes = board.nodes.filter(({ id }) => nodeIds.has(id));
  const included = new Set([...nodeIds, ...containers.map(({ id }) => id)]);
  const edges = board.edges.filter(({ from, to }) => included.has(from) && included.has(to));
  const annotated = new Set([...nodeIds, ...items.map(({ id }) => id)]);
  const links = board.decorations.filter((item) => item.kind === "link" && annotated.has(item.from) && annotated.has(item.to));
  const inCopiedContainer = new Set(containers.flatMap((container) => container.nodes));
  const layout = {};
  for (const id of [...included, ...edges.map(({ id }) => id)]) {
    if (board.layout[id]) layout[id] = board.layout[id];
  }
  // A node copied out of a container that is not copied becomes free at the place it was drawn.
  for (const node of nodes) {
    if (inCopiedContainer.has(node.id) || !board.containers.some((container) => container.nodes.includes(node.id))) continue;
    const frame = elementFrame(board, node.id);
    if (frame) layout[node.id] = { ...layout[node.id], x: frame.x, y: frame.y };
  }
  const fragment = {
    ...emptyBoard(), nodes, containers, edges, layout,
    decorations: [...items, ...links],
    start: nodeIds.has(board.start) ? board.start : null,
    ends: board.ends.filter((id) => nodeIds.has(id)),
    files: board.files,
  };
  return { ...fragment, files: usedFiles(fragment) };
}

// Top-left of the fragment's positioned top-level elements, for placing a paste.
export function fragmentOrigin(fragment) {
  const contained = new Set(fragment.containers.flatMap((container) => container.nodes));
  const frames = [
    ...fragment.nodes.filter(({ id }) => !contained.has(id)), ...fragment.containers,
    ...fragment.decorations.filter((item) => item.kind !== "link"),
  ].map(({ id }) => elementFrame(fragment, id)).filter(Boolean);
  return frames.length
    ? { x: Math.min(...frames.map(({ x }) => x)), y: Math.min(...frames.map(({ y }) => y)) }
    : { x: 0, y: 0 };
}

export function clipboardText(components) {
  localCopy = components;
  return prefix + JSON.stringify(components);
}

// Accepts v2 fragments and v1 or legacy-named selections, which validateBoard migrates.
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
  const ids = new Map([
    ...components.nodes, ...components.containers, ...components.edges, ...components.decorations,
  ].map(({ id }) => [id, newId()]));
  const files = { ...board.files };
  // Inline files may be renamed on a clash; a ref to the project's file store (FCV-023) stays as it is.
  const fileIds = new Map();
  for (const [id, file] of Object.entries(components.files)) {
    const existing = files[id];
    const fileId = existing && (existing.dataURL !== file.dataURL || existing.name !== file.name) ? newId() : id;
    files[fileId] = file;
    fileIds.set(id, fileId);
  }
  const moved = (at) => ({ ...at, x: at.x + offset.x, y: at.y + offset.y });

  const nodes = components.nodes.map((node) => ({
    ...node, id: ids.get(node.id), ...(node.image !== undefined && { image: fileIds.get(node.image) ?? node.image }),
  }));
  const containers = components.containers.map((container) => ({
    ...container, id: ids.get(container.id), nodes: container.nodes.map((id) => ids.get(id)),
  }));
  const edges = components.edges.map((edge) => ({ ...edge, id: ids.get(edge.id), from: ids.get(edge.from), to: ids.get(edge.to) }));
  const decorations = components.decorations.map((item) => item.kind === "link"
    ? { ...item, id: ids.get(item.id), from: ids.get(item.from), to: ids.get(item.to) }
    : { ...moved(item), id: ids.get(item.id), ...(item.fileId !== undefined && { fileId: fileIds.get(item.fileId) ?? item.fileId }) });
  const layout = { ...board.layout };
  for (const [id, entry] of Object.entries(components.layout)) {
    layout[ids.get(id)] = entry.x !== undefined && entry.y !== undefined ? moved(entry) : entry;
  }
  const contained = new Set(containers.flatMap((container) => container.nodes));
  const next = placeMissing(validateBoard({
    ...board,
    nodes: [...board.nodes, ...nodes],
    containers: [...board.containers, ...containers],
    edges: [...board.edges, ...edges],
    decorations: [...board.decorations, ...decorations],
    layout, files,
    start: board.nodes.length ? board.start : ids.get(components.start) ?? nodes[0]?.id ?? null,
    ends: [...board.ends, ...components.ends.map((id) => ids.get(id))],
  }));
  return {
    board: next,
    selection: {
      items: [
        ...nodes.filter(({ id }) => !contained.has(id)), ...containers,
        ...decorations.filter((item) => item.kind !== "link"),
      ].map(({ id }) => id),
      links: [],
    },
  };
}
