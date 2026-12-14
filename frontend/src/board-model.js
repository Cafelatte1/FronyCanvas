import { validateBoard } from "../../shared/board.mjs";
import { childOffsets, containerHeader, containerPadding, containerPropRow, defaultNodeHeight, newId, usedFiles } from "../../shared/board-graph.js";
import { convertExcalidraw } from "./board-import.js";
import { colorsFor } from "./palette.js";

export const nodeSize = [244, defaultNodeHeight];
export const containerWidth = nodeSize[0] + containerPadding * 2;
// Room for the "drop nodes here" hint in an empty container.
export const emptyContainerBody = 72;

export function safeColor(value, fallback) {
  const color = typeof value === "string" ? value.trim() : "";
  return /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|[a-z]{1,20}|rgba?\(\s*[\d.,%\s]+\s*\))$/i.test(color)
    ? color : fallback;
}

// Board edges draw in ink; legacy annotation links in the quieter annotation colour.
export function defaultLinkColor(kind, colorMode) {
  const colors = colorsFor(colorMode);
  return kind === "link" ? colors.annotation : colors.ink;
}

// "start", "end", "both" (a node that is start and end) or "node".
export function nodeKind(board, id) {
  const start = board.start === id;
  const end = board.ends.includes(id);
  return start && end ? "both" : start ? "start" : end ? "end" : "node";
}

export const kindChips = { start: ["시작"], end: ["끝"], both: ["시작", "끝"], node: [] };

export function plainMarkdown(markdown) {
  return String(markdown || "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[#>*\-\t ]+/gm, "")
    .replace(/[*_`~]/g, "");
}

export function containerOf(board, nodeId) {
  return board.containers.find((container) => container.nodes.includes(nodeId)) ?? null;
}

export function containerSize(board, container) {
  const width = board.layout[container.id]?.width ?? containerWidth;
  if (!container.nodes.length) {
    return { width, height: containerHeader + containerPropRow * Math.min(container.props.length, 4) + emptyContainerBody };
  }
  const offsets = childOffsets(board, container);
  const last = container.nodes.at(-1);
  return { width, height: offsets.at(-1).y + (board.layout[last]?.height ?? defaultNodeHeight) + containerPadding };
}

// Absolute frame of a node, container or legacy decoration; null when it has no position yet.
export function elementFrame(board, id) {
  const container = board.containers.find((item) => item.id === id);
  if (container) {
    const at = board.layout[id];
    if (at?.x === undefined || at?.y === undefined) return null;
    return { x: at.x, y: at.y, ...containerSize(board, container) };
  }
  if (board.nodes.some((node) => node.id === id)) {
    const parent = containerOf(board, id);
    const height = board.layout[id]?.height ?? nodeSize[1];
    if (parent) {
      const frame = elementFrame(board, parent.id);
      if (!frame) return null;
      const offset = childOffsets(board, parent)[parent.nodes.indexOf(id)];
      return { x: frame.x + offset.x, y: frame.y + offset.y, width: frame.width - containerPadding * 2, height };
    }
    const at = board.layout[id];
    if (at?.x === undefined || at?.y === undefined) return null;
    return { x: at.x, y: at.y, width: at.width ?? nodeSize[0], height };
  }
  const decoration = board.decorations.find((item) => item.id === id && item.kind !== "link");
  return decoration ? { x: decoration.x, y: decoration.y, width: decoration.width, height: decoration.height } : null;
}

// Free nodes and containers without a position are stacked in a column right of the existing content.
const placementRow = 4;

export function placeMissing(board) {
  const contained = new Set(board.containers.flatMap((container) => container.nodes));
  const topLevel = [...board.nodes.filter((node) => !contained.has(node.id)), ...board.containers].map(({ id }) => id);
  const missing = topLevel.filter((id) => board.layout[id]?.x === undefined || board.layout[id]?.y === undefined);
  if (!missing.length) return board;
  const placed = [...topLevel, ...board.decorations.filter((item) => item.kind !== "link").map(({ id }) => id)]
    .filter((id) => !missing.includes(id)).map((id) => elementFrame(board, id));
  let x = placed.length ? Math.max(...placed.map((frame) => frame.x + frame.width)) + 80 : 40;
  let y = placed.length ? Math.min(...placed.map((frame) => frame.y)) : 40;
  const layout = { ...board.layout };
  const next = { ...board, layout };
  // Rows read left to right like the connection handles; wrap after a few so the board stays compact.
  const startX = x;
  let rowHeight = 0;
  missing.forEach((id, index) => {
    if (index && index % placementRow === 0) {
      x = startX;
      y += rowHeight + 80;
      rowHeight = 0;
    }
    layout[id] = { ...layout[id], x, y };
    const frame = elementFrame(next, id);
    x += frame.width + 80;
    rowHeight = Math.max(rowHeight, frame.height);
  });
  return next;
}

// Any stored or imported document (v1, v2 or an Excalidraw drawing) as a validated v2 board.
export function loadBoard(document) {
  return placeMissing(validateBoard(document?.type === "excalidraw" ? convertExcalidraw(document).board : document));
}

export function withUsedFiles(board) {
  return { ...board, files: usedFiles(board) };
}

const nodeContent = new Set(["title", "body", "image", "type", "props"]);
const containerContent = new Set(["title", "type", "props"]);
const containerGeometry = new Set(["x", "y", "width", "fill", "stroke", "color"]);

// Applies content and layout fields to a node, container or legacy decoration. `undefined` removes a field.
export function updateElement(board, id, patch) {
  const split = (allowed) => {
    const content = {};
    const layout = {};
    for (const [key, value] of Object.entries(patch)) (allowed.has(key) ? content : layout)[key] = value;
    return [content, layout];
  };
  const apply = (target, fields) => {
    const next = { ...target, ...fields };
    for (const [key, value] of Object.entries(fields)) if (value === undefined) delete next[key];
    return next;
  };
  const withLayout = (fields) => Object.keys(fields).length
    ? { ...board.layout, [id]: apply(board.layout[id] ?? {}, fields) } : board.layout;

  if (board.nodes.some((node) => node.id === id)) {
    const [content, layout] = split(nodeContent);
    // A contained node's place comes from its container; only its height is its own.
    if (containerOf(board, id)) for (const key of ["x", "y", "width"]) delete layout[key];
    return {
      ...board,
      nodes: board.nodes.map((node) => node.id === id ? apply(node, content) : node),
      layout: withLayout(layout),
    };
  }
  if (board.containers.some((container) => container.id === id)) {
    const [content, rest] = split(containerContent);
    const layout = Object.fromEntries(Object.entries(rest).filter(([key]) => containerGeometry.has(key)));
    return {
      ...board,
      containers: board.containers.map((container) => container.id === id ? apply(container, content) : container),
      layout: withLayout(layout),
    };
  }
  if (board.edges.some((edge) => edge.id === id)) {
    const { color, ...content } = patch;
    return {
      ...board,
      edges: board.edges.map((edge) => edge.id === id ? apply(edge, content) : edge),
      layout: "color" in patch ? withLayout({ color }) : board.layout,
    };
  }
  return { ...board, decorations: board.decorations.map((item) => item.id === id ? apply(item, patch) : item) };
}

// Adds a node (and makes it the start of a board that had no nodes).
export function insertNode(board, node, layout) {
  return {
    ...board,
    nodes: [...board.nodes, node],
    layout: layout ? { ...board.layout, [node.id]: layout } : board.layout,
    start: board.nodes.length ? board.start : node.id,
  };
}

export function makeNode(fields = {}) {
  return { id: newId(), title: "새 노드", body: "", props: [], ...fields };
}

export function makeContainer(fields = {}) {
  return { id: newId(), title: "새 컨테이너", nodes: [], props: [], ...fields };
}


export async function readImage(file) {
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type)) {
    throw new Error("PNG, JPEG, GIF 또는 WebP 이미지를 선택하세요.");
  }
  if (file.size > 12 * 1024 * 1024) throw new Error("이미지 한 장은 12MB까지 추가할 수 있습니다.");
  const dataURL = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("이미지 파일을 읽을 수 없습니다."));
    reader.readAsDataURL(file);
  });
  await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("이미지를 열 수 없습니다."));
    img.src = dataURL;
  });
  return { id: newId(), file: { dataURL, mimeType: file.type, name: file.name.slice(0, 300) } };
}
