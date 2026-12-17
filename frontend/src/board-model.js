import { validateBoard } from "../../shared/board.mjs";
import { containerOf, elementFrame, newId, setFrame, usedFiles } from "../../shared/board-graph.js";
import { convertExcalidraw } from "./board-import.js";
import { colorsFor } from "./palette.js";
import { k, t } from "./i18n.js";

// The frame maths lives in shared/ so the MCP server reads the same frames the canvas draws (FCV-039).
export {
  containerOf, containerSize, containerWidth, elementFrame, emptyContainerBody, nodeSize,
} from "../../shared/board-graph.js";

export function safeColor(value, fallback) {
  const color = typeof value === "string" ? value.trim() : "";
  return /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|[a-z]{1,20}|rgba?\(\s*[\d.,%\s]+\s*\))$/i.test(color)
    ? color : fallback;
}

// Edges without a colour of their own draw in ink.
export function defaultLinkColor(colorMode) {
  return colorsFor(colorMode).ink;
}

// "start", "end", "both" (a node that is start and end) or "node".
export function nodeKind(board, id) {
  const start = board.start === id;
  const end = board.ends.includes(id);
  return start && end ? "both" : start ? "start" : end ? "end" : "node";
}

// Korean keys, translated where a chip is drawn.
export const kindChips = { start: [k("시작")], end: [k("끝")], both: [k("시작"), k("끝")], node: [] };

export function plainMarkdown(markdown) {
  return String(markdown || "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[#>*\-\t ]+/gm, "")
    .replace(/[*_`~]/g, "");
}

// Free nodes and containers without a position are stacked in a column right of the existing content.
const placementRow = 4;

export function placeMissing(board) {
  const contained = new Set(board.containers.flatMap((container) => container.nodes));
  const topLevel = [...board.nodes.filter((node) => !contained.has(node.id)), ...board.containers].map(({ id }) => id);
  const missing = topLevel.filter((id) => board.layout[id]?.x === undefined || board.layout[id]?.y === undefined);
  if (!missing.length) return board;
  const placed = topLevel.filter((id) => !missing.includes(id)).map((id) => elementFrame(board, id));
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

const nodeContent = new Set(["title", "body", "image", "type", "props", "memo"]);
const containerContent = new Set(["title", "type", "props"]);
const containerGeometry = new Set(["x", "y", "width", "fill", "stroke", "color"]);

// Applies content and layout fields to a node, container or edge. `undefined` removes a field.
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

  // x, y, width and height are the frame as drawn, in canvas pixels: setFrame turns them into a contained
  // node's offset or a container's anchor (FCV-053).
  const frameOf = (layout) => {
    const frame = {};
    for (const key of ["x", "y", "width", "height"]) {
      if (layout[key] === undefined) continue;
      frame[key] = layout[key];
      delete layout[key];
    }
    return frame;
  };
  if (board.nodes.some((node) => node.id === id)) {
    const [content, layout] = split(nodeContent);
    const frame = frameOf(layout);
    return setFrame({
      ...board,
      nodes: board.nodes.map((node) => node.id === id ? apply(node, content) : node),
      layout: withLayout(layout),
    }, id, frame);
  }
  if (board.containers.some((container) => container.id === id)) {
    const [content, rest] = split(containerContent);
    const layout = Object.fromEntries(Object.entries(rest).filter(([key]) => containerGeometry.has(key)));
    const { height, ...frame } = frameOf(layout);
    return setFrame({
      ...board,
      containers: board.containers.map((container) => container.id === id ? apply(container, content) : container),
      layout: withLayout(layout),
    }, id, frame);
  }
  if (board.edges.some((edge) => edge.id === id)) {
    const { color, ...content } = patch;
    return {
      ...board,
      edges: board.edges.map((edge) => edge.id === id ? apply(edge, content) : edge),
      layout: "color" in patch ? withLayout({ color }) : board.layout,
    };
  }
  return board;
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
  return { id: newId(), title: t("새 노드"), body: "", props: [], ...fields };
}

export function makeContainer(fields = {}) {
  return { id: newId(), title: t("새 컨테이너"), nodes: [], props: [], ...fields };
}
