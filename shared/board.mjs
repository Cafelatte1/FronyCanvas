import { freeContainedNodes } from "./board-graph.js";
const itemTypes = new Set(["scene", "text", "rect", "ellipse", "diamond", "image", "stroke"]);
const mimeTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const identifier = /^[A-Za-z0-9_-]{1,128}$/;
export const boardType = "fronycanvas-board";
// Boards saved before the rename carry the old type; accept and rewrite it.
const legacyBoardType = "mycanvas-board";

function invalid() {
  throw Object.assign(new Error("올바른 FronyCanvas 캔버스가 아닙니다."), { status: 400 });
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function id(value) {
  return typeof value === "string" && identifier.test(value) && !Object.hasOwn(Object.prototype, value);
}

function number(value, min, max) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

// An image ref: a key of the board's inline `files`, or the sha256 id of a file in the project's store (FCV-023).
const fileRef = /^[0-9a-f]{64}$/;
function imageRef(value, files) {
  return id(value) && (Object.hasOwn(files, value) || fileRef.test(value));
}

function optionalString(value, maxLength) {
  return value === undefined || (typeof value === "string" && value.length <= maxLength);
}

function validateFiles(files) {
  if (!record(files) || Object.keys(files).length > 2000) invalid();
  for (const [key, file] of Object.entries(files)) {
    if (
      !id(key) || !record(file) || !mimeTypes.has(file.mimeType) ||
      !optionalString(file.name, 500) || typeof file.dataURL !== "string" ||
      !file.dataURL.startsWith(`data:${file.mimeType};base64,`) ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(file.dataURL.slice(file.dataURL.indexOf(",") + 1))
    ) invalid();
  }
}

// The v1 rules for one canvas item; v2 reuses them for legacy decorations.
function validateItem(item, files) {
  if (
    !record(item) || !id(item.id) || !itemTypes.has(item.type) ||
    !number(item.x, -10_000_000, 10_000_000) ||
    !number(item.y, -10_000_000, 10_000_000) ||
    !number(item.width, 0, 10_000_000) ||
    !number(item.height, 0, 10_000_000) ||
    (item.angle !== undefined && !number(item.angle, -360_000, 360_000)) ||
    !optionalString(item.name, 120) ||
    (item.fontFamily !== undefined && !["handwritten", "sans", "mono"].includes(item.fontFamily)) ||
    (item.textAlign !== undefined && !["left", "center", "right"].includes(item.textAlign)) ||
    !optionalString(item.text, 500_000) || !optionalString(item.title, 500) ||
    !optionalString(item.markdown, 500_000) ||
    !optionalString(item.stroke, 100) || !optionalString(item.fill, 100) ||
    !optionalString(item.color, 100) ||
    (item.fontSize !== undefined && !number(item.fontSize, 1, 10_000)) ||
    (item.strokeWidth !== undefined && !number(item.strokeWidth, 0, 1000)) ||
    (item.roughness !== undefined && !number(item.roughness, 0, 2)) ||
    (item.arrowhead !== undefined && typeof item.arrowhead !== "boolean") ||
    (item.fileId !== undefined && !imageRef(item.fileId, files))
  ) invalid();
  if (item.type === "image" && !id(item.fileId)) invalid();
  if (item.points !== undefined) {
    if (
      !Array.isArray(item.points) || item.points.length > 50_000 ||
      item.points.some((point) =>
        !Array.isArray(point) || point.length !== 2 ||
        !number(point[0], -10_000_000, 10_000_000) ||
        !number(point[1], -10_000_000, 10_000_000))
    ) invalid();
  }
}

export function emptyBoard() {
  return {
    type: boardType,
    version: 2,
    nodes: [],
    containers: [],
    edges: [],
    start: null,
    ends: [],
    layout: {},
    decorations: [],
    files: {},
    viewport: { x: 0, y: 0, zoom: 1 },
  };
}

// The one gate for saves, imports, restores and pastes: accepts v1 or v2 and returns validated v2
// whose `decorations` is empty (FCV-033).
export function validateBoard(board) {
  const v2 = record(board) && board.version === 1
    ? validateBoardV2(migrateBoard(validateBoardV1(board)))
    : validateBoardV2(board);
  return freeContainedNodes(v2.decorations.length ? validateBoardV2(decorationsAsNodes(v2)) : v2);
}

// Legacy decorations (v1 text, shapes and images) become plain nodes at the same place and width, at the
// default node height so a short caption's text shows, and annotation links between them undirected edges,
// relations rather than steps of the story; pen strokes have no node form and are dropped. Ids are kept, so a
// stored board converts the same way on every read.
function decorationsAsNodes(board) {
  const nodes = [...board.nodes];
  const edges = [...board.edges];
  const layout = { ...board.layout };
  const endpoints = new Set(board.nodes.map((node) => node.id));
  for (const item of board.decorations) {
    if (item.kind === "link" || item.type === "stroke") continue;
    nodes.push({
      id: item.id,
      title: item.title ?? "",
      body: item.text ?? item.markdown ?? "",
      ...(item.fileId !== undefined && { image: item.fileId }),
      props: item.name ? [{ key: "이름", value: item.name }] : [],
    });
    layout[item.id] = { x: item.x, y: item.y, width: item.width };
    endpoints.add(item.id);
  }
  for (const link of board.decorations) {
    if (link.kind !== "link" || !endpoints.has(link.from) || !endpoints.has(link.to) || link.from === link.to) continue;
    edges.push({
      id: link.id,
      from: link.from,
      to: link.to,
      title: link.label ?? "",
      directed: false,
      props: [
        ...(link.note !== undefined ? [{ key: "메모", value: link.note }] : []),
        ...(link.name !== undefined ? [{ key: "이름", value: link.name }] : []),
      ],
    });
    if (link.color !== undefined) layout[link.id] = { color: link.color };
  }
  return { ...board, nodes, edges, layout, decorations: [] };
}

// Validates a v1 board and returns it as v1; only migration reads v1 any more.
export function validateBoardV1(board) {
  if (
    !record(board) || (board.type !== boardType && board.type !== legacyBoardType) || board.version !== 1 ||
    !Array.isArray(board.items) || board.items.length > 10_000 ||
    !Array.isArray(board.links) || board.links.length > 20_000 ||
    !record(board.viewport) ||
    !number(board.viewport.x, -10_000_000, 10_000_000) ||
    !number(board.viewport.y, -10_000_000, 10_000_000) ||
    !number(board.viewport.zoom, 0.01, 100)
  ) invalid();

  validateFiles(board.files);
  const items = new Map();
  for (const item of board.items) {
    if (!record(item) || items.has(item.id)) invalid();
    validateItem(item, board.files);
    items.set(item.id, item);
  }

  if (board.startSceneId !== null && items.get(board.startSceneId)?.type !== "scene") invalid();
  const linkIds = new Set();
  for (const link of board.links) {
    if (
      !record(link) || !id(link.id) || linkIds.has(link.id) ||
      !id(link.from) || !id(link.to) ||
      !items.has(link.from) || !items.has(link.to) ||
      !["story", "annotation"].includes(link.kind) ||
      !optionalString(link.label, 5000) || !optionalString(link.color, 100) ||
      !optionalString(link.name, 120) || !optionalString(link.note, 2000) ||
      (link.order !== undefined && (!Number.isInteger(link.order) || !number(link.order, 1, 9999)))
    ) invalid();
    if (link.kind === "story" && (items.get(link.from).type !== "scene" || items.get(link.to).type !== "scene")) invalid();
    linkIds.add(link.id);
  }
  return { ...board, type: boardType };
}

// Board format v2 (FCV-017).
// `dx` and `dy` place a node inside its container (FCV-053).
const nodeLayoutFields = new Set([
  "x", "y", "width", "height", "fill", "stroke", "color", "fontSize", "fontFamily", "textAlign", "roughness", "strokeWidth", "angle",
  "titleSize", "bodySize", "dx", "dy", "fit", "imageView", "memoX", "memoY",
]);
const containerLayoutFields = new Set(["x", "y", "width", "fill", "stroke", "color"]);
const edgeLayoutFields = new Set(["color"]);
// What a v1 scene carries over besides its place and size.
const sceneStyleFields = ["fill", "stroke", "color", "fontSize", "fontFamily", "textAlign", "roughness", "strokeWidth", "angle"];

function trimmedName(value, maxLength) {
  return typeof value === "string" && value.length >= 1 && value.length <= maxLength && value === value.trim();
}

function validateProps(props) {
  if (!Array.isArray(props) || props.length > 200) invalid();
  const keys = new Set();
  for (const prop of props) {
    if (
      !record(prop) || !trimmedName(prop.key, 120) || keys.has(prop.key) ||
      typeof prop.value !== "string" || prop.value.length > 10_000
    ) invalid();
    keys.add(prop.key);
  }
}

function validateElement(element, ids) {
  if (!record(element) || !id(element.id) || ids.has(element.id)) invalid();
  if (element.type !== undefined && !trimmedName(element.type, 60)) invalid();
  validateProps(element.props);
  ids.add(element.id);
}

function validateLayoutEntry(entry, fields) {
  if (!record(entry)) invalid();
  for (const [field, value] of Object.entries(entry)) {
    if (!fields.has(field)) invalid();
    const valid = {
      x: () => number(value, -10_000_000, 10_000_000),
      y: () => number(value, -10_000_000, 10_000_000),
      width: () => number(value, 0, 10_000_000),
      height: () => number(value, 0, 10_000_000),
      angle: () => number(value, -360_000, 360_000),
      fontSize: () => number(value, 1, 10_000),
      dx: () => number(value, -10_000_000, 10_000_000),
      dy: () => number(value, -10_000_000, 10_000_000),
      titleSize: () => number(value, 1, 10_000),
      bodySize: () => number(value, 1, 10_000),
      // Where the owner dragged a node's memo, from the card's top-left (FCV-078).
      memoX: () => number(value, -10_000_000, 10_000_000),
      memoY: () => number(value, -10_000_000, 10_000_000),
      // A height an AI asked to fit to the text, which the next open tab measures (FCV-059).
      fit: () => value === true,
      // The thumbnail view from FCV-069: still accepted so boards that chose it load, but nothing reads it (FCV-080).
      imageView: () => value === "thumb",
      strokeWidth: () => number(value, 0, 1000),
      roughness: () => number(value, 0, 2),
      fontFamily: () => ["handwritten", "sans", "mono"].includes(value),
      textAlign: () => ["left", "center", "right"].includes(value),
    }[field] ?? (() => typeof value === "string" && value.length <= 100);
    if (!valid()) invalid();
  }
}

export function validateBoardV2(board) {
  if (
    !record(board) || (board.type !== boardType && board.type !== legacyBoardType) || board.version !== 2 ||
    !Array.isArray(board.nodes) || !Array.isArray(board.containers) || !Array.isArray(board.edges) ||
    !Array.isArray(board.decorations) || !Array.isArray(board.ends) || !record(board.layout) ||
    !record(board.viewport) ||
    !number(board.viewport.x, -10_000_000, 10_000_000) ||
    !number(board.viewport.y, -10_000_000, 10_000_000) ||
    !number(board.viewport.zoom, 0.01, 100)
  ) invalid();
  const decorationLinks = board.decorations.filter((decoration) => record(decoration) && decoration.kind === "link");
  if (
    board.nodes.length + board.containers.length + board.decorations.length - decorationLinks.length > 10_000 ||
    board.edges.length + decorationLinks.length > 20_000
  ) invalid();
  validateFiles(board.files);

  const ids = new Set();
  const nodes = new Set();
  for (const node of board.nodes) {
    validateElement(node, ids);
    if (
      typeof node.title !== "string" || node.title.length > 500 ||
      typeof node.body !== "string" || node.body.length > 500_000 ||
      (node.memo !== undefined && (typeof node.memo !== "string" || node.memo.length > 500_000)) ||
      (node.image !== undefined && !imageRef(node.image, board.files))
    ) invalid();
    nodes.add(node.id);
  }
  const containers = new Set();
  const contained = new Set();
  for (const container of board.containers) {
    validateElement(container, ids);
    if (typeof container.title !== "string" || container.title.length > 500 || !Array.isArray(container.nodes)) invalid();
    for (const nodeId of container.nodes) {
      if (!nodes.has(nodeId) || contained.has(nodeId)) invalid();
      contained.add(nodeId);
    }
    containers.add(container.id);
  }
  const edges = new Set();
  for (const edge of board.edges) {
    validateElement(edge, ids);
    const endpoint = (value) => nodes.has(value) || containers.has(value);
    if (
      !endpoint(edge.from) || !endpoint(edge.to) || edge.from === edge.to ||
      typeof edge.title !== "string" || edge.title.length > 5000 ||
      (edge.directed !== undefined && edge.directed !== false)
    ) invalid();
    edges.add(edge.id);
  }
  const decorationItems = new Set();
  for (const decoration of board.decorations) {
    if (!record(decoration)) invalid();
    if (decoration.kind === "link") continue;
    if (ids.has(decoration.id) || decoration.type === "scene") invalid();
    validateItem(decoration, board.files);
    ids.add(decoration.id);
    decorationItems.add(decoration.id);
  }
  for (const link of decorationLinks) {
    const endpoint = (value) => nodes.has(value) || decorationItems.has(value);
    if (
      !id(link.id) || ids.has(link.id) || !endpoint(link.from) || !endpoint(link.to) ||
      !optionalString(link.label, 5000) || !optionalString(link.color, 100) ||
      !optionalString(link.name, 120) || !optionalString(link.note, 2000)
    ) invalid();
    ids.add(link.id);
  }

  if (board.start !== null && !nodes.has(board.start)) invalid();
  if (board.ends.some((end) => !nodes.has(end)) || new Set(board.ends).size !== board.ends.length) invalid();
  for (const [key, entry] of Object.entries(board.layout)) {
    if (nodes.has(key)) validateLayoutEntry(entry, nodeLayoutFields);
    else if (containers.has(key)) validateLayoutEntry(entry, containerLayoutFields);
    else if (edges.has(key)) validateLayoutEntry(entry, edgeLayoutFields);
    else invalid();
  }
  return { ...board, type: boardType };
}

// Takes a board that passes validateBoardV1 and returns its v2 form; validateBoardV2
// still rejects the v1 boards v2 cannot express (an item id equal to a link id,
// a story link from a scene to itself).
export function migrateBoard(v1) {
  const nodes = [];
  const decorations = [];
  const layout = {};
  const scenes = new Set();
  for (const item of v1.items) {
    if (item.type !== "scene") {
      decorations.push(item);
      continue;
    }
    scenes.add(item.id);
    nodes.push({
      id: item.id,
      title: item.title ?? "",
      body: item.markdown ?? "",
      ...(item.fileId !== undefined && { image: item.fileId }),
      props: item.name ? [{ key: "이름", value: item.name }] : [],
    });
    layout[item.id] = { x: item.x, y: item.y, width: item.width, height: item.height };
    for (const field of sceneStyleFields) if (item[field] !== undefined) layout[item.id][field] = item[field];
  }
  const story = v1.links.filter((link) => link.kind === "story")
    .toSorted((a, b) => (a.order ?? 10_000) - (b.order ?? 10_000));
  const edges = story.map((link) => {
    if (link.color !== undefined) layout[link.id] = { color: link.color };
    return {
      id: link.id,
      from: link.from,
      to: link.to,
      title: link.label ?? "",
      props: [
        ...(link.note !== undefined ? [{ key: "메모", value: link.note }] : []),
        ...(link.name !== undefined ? [{ key: "이름", value: link.name }] : []),
      ],
    };
  });
  for (const link of v1.links) {
    if (link.kind !== "annotation") continue;
    const { kind, order, ...fields } = link;
    decorations.push({ kind: "link", ...fields });
  }
  return {
    type: boardType,
    version: 2,
    nodes,
    containers: [],
    edges,
    start: v1.startSceneId,
    ends: [...new Set(Array.isArray(v1.endSceneIds) ? v1.endSceneIds.filter((sceneId) => scenes.has(sceneId)) : [])],
    layout,
    decorations,
    files: v1.files,
    viewport: v1.viewport,
  };
}
