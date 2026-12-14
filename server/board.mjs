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

export function emptyBoard() {
  return {
    type: boardType,
    version: 1,
    items: [],
    links: [],
    files: {},
    startSceneId: null,
    viewport: { x: 0, y: 0, zoom: 1 },
  };
}

export function validateBoard(board) {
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
    if (
      !record(item) || !id(item.id) || items.has(item.id) || !itemTypes.has(item.type) ||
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
      (item.fileId !== undefined && (!id(item.fileId) || !Object.hasOwn(board.files, item.fileId)))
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
