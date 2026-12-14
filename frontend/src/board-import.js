import { newId } from "../../shared/board-graph.js";

const shapeTypes = {
  rectangle: "rect",
  ellipse: "ellipse",
  diamond: "diamond",
};

const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function finite(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function inRange(value, min, max) {
  return finite(value) && value >= min && value <= max;
}

function dimensions(element) {
  if (
    !inRange(element.x, -10_000_000, 10_000_000) ||
    !inRange(element.y, -10_000_000, 10_000_000) ||
    !inRange(element.width, 0, 10_000_000) ||
    !inRange(element.height, 0, 10_000_000)
  ) {
    return null;
  }
  return {
    x: element.x,
    y: element.y,
    width: Math.max(element.width, 1),
    height: Math.max(element.height, 1),
    ...(inRange(element.angle, -6283, 6283) && element.angle !== 0
      ? { angle: (element.angle * 180) / Math.PI }
      : {}),
  };
}

function visualStyle(element) {
  return {
    ...(typeof element.strokeColor === "string" && element.strokeColor.length <= 100 ? { stroke: element.strokeColor } : {}),
    ...(typeof element.backgroundColor === "string" && element.backgroundColor.length <= 100 ? { fill: element.backgroundColor } : {}),
    ...(inRange(element.strokeWidth, 0, 1000) ? { strokeWidth: element.strokeWidth } : {}),
    ...(inRange(element.roughness, 0, 2) ? { roughness: element.roughness } : {}),
  };
}

function convertPoints(element) {
  if (
    !finite(element.x) || !finite(element.y) ||
    !Array.isArray(element.points) || element.points.length < 2 || element.points.length > 50_000 ||
    element.points.some(
      (point) =>
        !Array.isArray(point) || point.length < 2 ||
        !finite(point[0]) || !finite(point[1]),
    )
  ) {
    return null;
  }

  const xs = element.points.map((point) => point[0]);
  const ys = element.points.map((point) => point[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const width = Math.max(Math.max(...xs) - left, 1);
  const height = Math.max(Math.max(...ys) - top, 1);
  // Preserve the rotated path's original center when it occupies only part of its box.
  const angle = finite(element.angle) ? element.angle : 0;
  const oldCenterX = element.x + (finite(element.width) ? element.width : width) / 2;
  const oldCenterY = element.y + (finite(element.height) ? element.height : height) / 2;
  const pathCenterX = element.x + left + width / 2;
  const pathCenterY = element.y + top + height / 2;
  const dx = pathCenterX - oldCenterX;
  const dy = pathCenterY - oldCenterY;
  const rotatedCenterX = oldCenterX + dx * Math.cos(angle) - dy * Math.sin(angle);
  const rotatedCenterY = oldCenterY + dx * Math.sin(angle) + dy * Math.cos(angle);

  return {
    x: rotatedCenterX - width / 2,
    y: rotatedCenterY - height / 2,
    width,
    height,
    points: element.points.map(([x, y]) => [(x - left) / width, (y - top) / height]),
    ...(angle !== 0 ? { angle: (angle * 180) / Math.PI } : {}),
  };
}

function validImage(file) {
  return (
    file &&
    imageTypes.has(file.mimeType) &&
    typeof file.dataURL === "string" &&
    file.dataURL.startsWith("data:" + file.mimeType + ";base64,") &&
    /^[A-Za-z0-9+/]*={0,2}$/.test(file.dataURL.slice(file.dataURL.indexOf(",") + 1))
  );
}

// The caller retains the source drawing and warns about omitted elements.
export function convertExcalidraw(drawing) {
  if (
    !drawing || drawing.type !== "excalidraw" ||
    !Number.isInteger(drawing.version) ||
    !Array.isArray(drawing.elements) || drawing.elements.length > 10_000 ||
    !drawing.elements.every(
      (element) =>
        element && typeof element === "object" &&
        typeof element.id === "string" && element.id.length > 0 &&
        typeof element.type === "string",
    ) ||
    new Set(drawing.elements.map((element) => element.id)).size !== drawing.elements.length ||
    (drawing.files != null && (typeof drawing.files !== "object" || Array.isArray(drawing.files)))
  ) {
    throw new Error("올바른 Excalidraw 파일이 아닙니다.");
  }

  const visible = drawing.elements.filter((element) => !element.isDeleted);
  const byId = new Map(visible.map((element) => [element.id, element]));
  const items = [];
  const links = [];
  const files = {};
  const ids = new Map();
  const fileIds = new Map();
  const consumedText = new Set();
  const sourceOrder = new Map(visible.map((element, index) => [element.id, index]));
  const itemOrder = new Map();
  const arrowLabels = new Set();
  for (const element of visible) {
    if (element.type !== "arrow") continue;
    for (const bound of Array.isArray(element.boundElements) ? element.boundElements : []) {
      if (bound?.type === "text") arrowLabels.add(bound.id);
    }
  }
  let skipped = 0;

  // Create shapes and images first so arrows can resolve endpoints in any order.
  for (const element of visible) {
    if (element.type === "text" || element.type === "arrow" ||
        element.type === "line" || element.type === "freedraw") {
      continue;
    }
    const type = Object.hasOwn(shapeTypes, element.type) ? shapeTypes[element.type]
      : element.type === "image" ? "image" : null;
    const box = dimensions(element);
    if (!type || !box) {
      skipped++;
      continue;
    }
    const id = newId();
    const item = { id, type, ...box, ...visualStyle(element) };
    if (type === "image") {
      const file = drawing.files?.[element.fileId];
      if (!validImage(file)) {
        skipped++;
        continue;
      }
      let fileId = fileIds.get(element.fileId);
      if (!fileId) {
        fileId = newId();
        fileIds.set(element.fileId, fileId);
        files[fileId] = { mimeType: file.mimeType, dataURL: file.dataURL };
      }
      item.fileId = fileId;
    } else {
      const label = Array.isArray(element.boundElements)
        ? element.boundElements.find((bound) => bound?.type === "text")
        : null;
      const text = label && byId.get(label.id);
      if (text?.type === "text" && typeof text.text === "string" && text.text.length <= 500_000) {
        item.text = text.text;
        if (inRange(text.fontSize, 1, 10_000)) item.fontSize = text.fontSize;
        if (typeof text.strokeColor === "string" && text.strokeColor.length <= 100) item.color = text.strokeColor;
        consumedText.add(text.id);
      }
    }
    ids.set(element.id, id);
    items.push(item);
    itemOrder.set(id, sourceOrder.get(element.id));
  }

  for (const element of visible) {
    if (element.type !== "text" || consumedText.has(element.id)) continue;
    const container = element.containerId && byId.get(element.containerId);
    if (container?.type === "arrow" || arrowLabels.has(element.id)) continue;
    const box = dimensions(element);
    if (!box || typeof element.text !== "string" || element.text.length > 500_000) {
      skipped++;
      continue;
    }
    const id = newId();
    ids.set(element.id, id);
    itemOrder.set(id, sourceOrder.get(element.id));
    items.push({
      id,
      type: "text",
      ...box,
      text: element.text,
      ...(inRange(element.fontSize, 1, 10_000) ? { fontSize: element.fontSize } : {}),
      ...(typeof element.strokeColor === "string" && element.strokeColor.length <= 100 ? { color: element.strokeColor } : {}),
    });
  }

  for (const element of visible) {
    if (element.type !== "line" && element.type !== "arrow" && element.type !== "freedraw") {
      continue;
    }
    const from = ids.get(element.startBinding?.elementId);
    const to = ids.get(element.endBinding?.elementId);
    if (element.type === "arrow" && from && to) {
      const label = Array.isArray(element.boundElements)
        ? element.boundElements.find((bound) => bound?.type === "text")
        : null;
      const text = label && byId.get(label.id);
      const link = {
        id: newId(),
        from,
        to,
        kind: "annotation",
        ...(typeof element.strokeColor === "string" && element.strokeColor.length <= 100 ? { color: element.strokeColor } : {}),
      };
      if (text?.type === "text" && typeof text.text === "string" && text.text.length <= 5000) {
        link.label = text.text;
        consumedText.add(text.id);
      }
      links.push(link);
      continue;
    }
    const path = convertPoints(element);
    if (!path) {
      skipped++;
      continue;
    }
    const id = newId();
    itemOrder.set(id, sourceOrder.get(element.id));
    items.push({
      id,
      type: "stroke",
      ...path,
      ...visualStyle(element),
      ...(element.type === "arrow" && element.endArrowhead ? { arrowhead: true } : {}),
    });
  }

  // Preserve labels on unbound arrows as ordinary text objects.
  for (const element of visible) {
    if (element.type !== "text" || consumedText.has(element.id)) continue;
    const container = element.containerId && byId.get(element.containerId);
    if (container?.type !== "arrow" && !arrowLabels.has(element.id)) continue;
    const box = dimensions(element);
    if (!box || typeof element.text !== "string" || element.text.length > 500_000) {
      skipped++;
      continue;
    }
    const id = newId();
    itemOrder.set(id, sourceOrder.get(element.id));
    items.push({
      id,
      type: "text",
      ...box,
      text: element.text,
      ...(inRange(element.fontSize, 1, 10_000) ? { fontSize: element.fontSize } : {}),
      ...(typeof element.strokeColor === "string" && element.strokeColor.length <= 100 ? { color: element.strokeColor } : {}),
    });
  }

  items.sort((a, b) => itemOrder.get(a.id) - itemOrder.get(b.id));

  return {
    board: {
      type: "fronycanvas-board",
      version: 1,
      items,
      links,
      files,
      startSceneId: null,
      viewport: { x: 0, y: 0, zoom: 1 },
    },
    skipped,
  };
}
