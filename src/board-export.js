import { boardType } from "../server/board.mjs";
import { plainMarkdown, safeColor } from "./board-model.js";
import { sketchFontFamily, embeddedSketchFontCss } from "./sketch-fonts.js";
import { sketchShape } from "./sketch-shapes.js";

const PADDING = 48;
const MAX_PNG_SIDE = 8192;
const MAX_PNG_PIXELS = 24_000_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function escapeXml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  })[character]);
}

function imageSource(board, fileId) {
  const file = board.files?.[fileId];
  if (!file || !IMAGE_TYPES.has(file.mimeType) || typeof file.dataURL !== "string") return null;
  const prefix = `data:${file.mimeType};base64,`;
  return file.dataURL.startsWith(prefix) && /^[A-Za-z0-9+/]*={0,2}$/.test(file.dataURL.slice(prefix.length))
    ? file.dataURL
    : null;
}

function lineText(text, width, fontSize, maxLines) {
  // Approximate line widths using code points, counting CJK characters as a full em.
  const limit = Math.max(1, width / fontSize);
  const result = [];
  for (const line of String(text ?? "").split("\n")) {
    let part = "";
    let length = 0;
    for (const char of line) {
      const size = /[^\u0000-\u00ff]/.test(char) ? 1 : 0.56;
      if (length + size > limit && part) {
        result.push(part);
        part = "";
        length = 0;
      }
      part += char;
      length += size;
    }
    result.push(part);
  }
  if (result.length > maxLines) {
    const visible = result.slice(0, maxLines);
    visible[maxLines - 1] = visible[maxLines - 1].slice(0, -1) + "…";
    return visible;
  }
  return result;
}

function textLines(lines, x, y, { size = 16, color = "#272034", weight = 400, lineHeight = 1.45, family = "system-ui, -apple-system, sans-serif", anchor = "start" } = {}) {
  return `<text x="${x}" y="${y}" fill="${escapeXml(color)}" font-size="${size}" font-weight="${weight}" font-family="${escapeXml(family)}" text-anchor="${anchor}">${lines.map((line, index) => `<tspan x="${x}" dy="${index === 0 ? 0 : size * lineHeight}">${escapeXml(line || " ")}</tspan>`).join("")}</text>`;
}

function fontFor(item) {
  if (item.fontFamily === "sans") return "system-ui, -apple-system, sans-serif";
  if (item.fontFamily === "mono") return "ui-monospace, monospace";
  return sketchFontFamily;
}

function alignment(item, fallback, left, right) {
  const align = item.textAlign || fallback;
  if (align === "center") return { x: (left + right) / 2, anchor: "middle" };
  if (align === "right") return { x: right, anchor: "end" };
  return { x: left, anchor: "start" };
}

function sketchPaths(type, width, height, options) {
  return sketchShape(type, width, height, options)
    .map((path) => `<path d="${escapeXml(path.d)}" stroke="${escapeXml(safeColor(path.stroke, "none"))}" stroke-width="${Number(path.strokeWidth) || 0}" fill="${escapeXml(safeColor(path.fill, "none"))}"/>`)
    .join("");
}

function boundsFor(item) {
  const x = Number(item.x) || 0;
  const y = Number(item.y) || 0;
  const width = Math.max(1, Number(item.width) || 1);
  const height = Math.max(1, Number(item.height) || 1);
  const angle = (Number(item.angle) || 0) * Math.PI / 180;
  const rotatedWidth = Math.abs(width * Math.cos(angle)) + Math.abs(height * Math.sin(angle));
  const rotatedHeight = Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle));
  return {
    left: x + (width - rotatedWidth) / 2,
    top: y + (height - rotatedHeight) / 2,
    right: x + (width + rotatedWidth) / 2,
    bottom: y + (height + rotatedHeight) / 2,
  };
}

function canvasBounds(items) {
  if (!items.length) return { x: 0, y: 0, width: 800, height: 600 };
  const bounds = items.map(boundsFor);
  const left = Math.min(...bounds.map((value) => value.left)) - PADDING;
  const top = Math.min(...bounds.map((value) => value.top)) - PADDING;
  const right = Math.max(...bounds.map((value) => value.right)) + PADDING;
  const bottom = Math.max(...bounds.map((value) => value.bottom)) + PADDING;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function endpoint(item, other) {
  const x = Number(item.x) + Number(item.width) / 2;
  const y = Number(item.y) + Number(item.height) / 2;
  const targetX = Number(other.x) + Number(other.width) / 2;
  const targetY = Number(other.y) + Number(other.height) / 2;
  const dx = targetX - x;
  const dy = targetY - y;
  if (!dx && !dy) return { x, y };
  // Rectangular bounding-box intersections keep the connection outside most shapes.
  const scale = Math.min(
    dx ? Math.abs((Number(item.width) / 2) / dx) : Infinity,
    dy ? Math.abs((Number(item.height) / 2) / dy) : Infinity,
  );
  return { x: x + dx * scale, y: y + dy * scale };
}

function renderLink(link, itemById) {
  const source = itemById.get(link.from);
  const target = itemById.get(link.to);
  if (!source || !target) return "";
  const start = endpoint(source, target);
  const end = endpoint(target, source);
  const stroke = safeColor(link.color, link.kind === "story" ? "#6b4fb0" : "#7a7483");
  const label = String(link.label ?? "");
  const labelX = (start.x + end.x) / 2;
  const labelY = (start.y + end.y) / 2;
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const arrowSize = 9;
  const arrowLeftX = end.x - arrowSize * Math.cos(angle - Math.PI / 6);
  const arrowLeftY = end.y - arrowSize * Math.sin(angle - Math.PI / 6);
  const arrowRightX = end.x - arrowSize * Math.cos(angle + Math.PI / 6);
  const arrowRightY = end.y - arrowSize * Math.sin(angle + Math.PI / 6);
  return `<g fill="none" stroke="${escapeXml(stroke)}" stroke-width="${link.kind === "story" ? 2.4 : 1.7}" stroke-linecap="round" stroke-linejoin="round"><path d="M ${start.x} ${start.y} L ${end.x} ${end.y}"/><path d="M ${arrowLeftX} ${arrowLeftY} L ${end.x} ${end.y} L ${arrowRightX} ${arrowRightY}"/></g>${label ? `<text x="${labelX}" y="${labelY - 7}" text-anchor="middle" paint-order="stroke" stroke="#fff" stroke-width="4" stroke-linejoin="round" fill="${escapeXml(stroke)}" font-family="system-ui, -apple-system, sans-serif" font-size="13">${escapeXml(label)}</text>` : ""}`;
}

function renderItem(item, board, index) {
  const x = Number(item.x) || 0;
  const y = Number(item.y) || 0;
  const width = Math.max(1, Number(item.width) || 1);
  const height = Math.max(1, Number(item.height) || 1);
  const angle = Number(item.angle) || 0;
  const border = safeColor(item.stroke, "#1e1e1e");
  const fill = safeColor(item.fill, "none");
  const strokeWidth = Math.max(0.2, Math.min(50, Number(item.strokeWidth) || 2));
  const color = safeColor(item.color, "#1e1e1e");
  const fontSize = Math.max(8, Math.min(120, Number(item.fontSize) || (item.type === "text" ? 22 : item.type === "scene" ? 18 : 16)));
  const family = fontFor(item);
  let body = "";

  if (item.type === "scene") {
    const inset = Math.min(16, width / 8);
    const innerWidth = Math.max(1, width - inset * 2);
    const titleSize = fontSize;
    const bodySize = Math.max(9, titleSize - 3);
    const title = String(item.title || "장면");
    const markdown = plainMarkdown(item.markdown);
    const source = imageSource(board, item.fileId);
    const isStart = board.startSceneId === item.id;
    const badge = isStart && width >= 100
      ? `<text x="${width - inset}" y="25" text-anchor="end" font-family="system-ui, sans-serif" font-size="10" font-weight="700" fill="#6c4da1">시작</text>`
      : "";
    const titleWidth = Math.max(10, innerWidth - (isStart ? 35 : 0));
    const textPosition = alignment(item, "left", inset, width - inset);
    const titleMarkup = textLines(lineText(title, titleWidth, titleSize, 1), textPosition.x, inset + titleSize, {
      size: titleSize, color, family, anchor: textPosition.anchor,
    });
    const imageHeight = source ? Math.max(0, Math.min(110, height * 0.45)) : 0;
    const imageMarkup = imageHeight > 15
      ? `<image href="${escapeXml(source)}" x="${inset}" y="39" width="${innerWidth}" height="${imageHeight}" preserveAspectRatio="xMidYMid slice" clip-path="url(#image-${index})"/>`
      : "";
    const bodyY = imageHeight > 15 ? 55 + imageHeight : 49;
    const count = Math.max(0, Math.floor((height - bodyY + 5) / (bodySize * 1.45)));
    const preview = count && markdown
      ? textLines(lineText(markdown, innerWidth, bodySize, count), textPosition.x, bodyY, {
        size: bodySize, color, family, anchor: textPosition.anchor,
      })
      : "";
    const sceneFill = safeColor(item.fill, "#f6efff");
    const outline = sketchPaths("rect", width, height, {
      id: item.id, stroke: border, strokeWidth, roughness: item.roughness,
    });
    body = `<defs><clipPath id="scene-${index}"><rect width="${width}" height="${height}" rx="10"/></clipPath><clipPath id="image-${index}"><rect x="${inset}" y="39" width="${innerWidth}" height="${imageHeight}" rx="5"/></clipPath></defs><rect width="${width}" height="${height}" rx="10" fill="${escapeXml(sceneFill)}"/>${outline}<g clip-path="url(#scene-${index})">${titleMarkup}${badge}${imageMarkup}${preview}</g>`;
  } else if (item.type === "rect" || item.type === "ellipse" || item.type === "diamond") {
    body = sketchPaths(item.type, width, height, {
      id: item.id, stroke: border, fill, strokeWidth, roughness: item.roughness,
    });
    if (item.text) {
      const maxLines = Math.max(1, Math.floor((height - 16) / (fontSize * 1.45)));
      const lines = lineText(item.text, width - 20, fontSize, maxLines);
      const y = height / 2 - (lines.length - 1) * fontSize * 1.45 / 2 + fontSize * 0.35;
      const textPosition = alignment(item, "center", 10, width - 10);
      body += textLines(lines, textPosition.x, y, { size: fontSize, color, family, anchor: textPosition.anchor });
    }
  } else if (item.type === "text") {
    const maxLines = Math.max(1, Math.floor(height / (fontSize * 1.45)));
    const textPosition = alignment(item, "left", 0, width);
    body = textLines(lineText(item.text, width, fontSize, maxLines), textPosition.x, fontSize, {
      size: fontSize, color, family, anchor: textPosition.anchor,
    });
  } else if (item.type === "image") {
    const source = imageSource(board, item.fileId);
    body = source
      ? `<image href="${escapeXml(source)}" width="${width}" height="${height}" preserveAspectRatio="none"/>`
      : `<rect width="${width}" height="${height}" fill="#f5f3ef" stroke="#b5adbc"/>`;
  } else if (item.type === "stroke" && Array.isArray(item.points)) {
    const points = item.points.filter((point) => Array.isArray(point) && point.length >= 2 && point.every(Number.isFinite));
    if (points.length) {
      const path = points.map(([px, py], i) => `${i === 0 ? "M" : "L"} ${px * width} ${py * height}`).join(" ");
      body = `<path d="${path}" fill="none" stroke="${escapeXml(border)}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`;
      if (item.arrowhead && points.length > 1) {
        const [ax, ay] = points.at(-1);
        const [bx, by] = points.at(-2);
        const endX = ax * width;
        const endY = ay * height;
        const direction = Math.atan2((ay - by) * height, (ax - bx) * width);
        const size = Math.max(8, strokeWidth * 4);
        const lx = endX - size * Math.cos(direction - Math.PI / 6);
        const ly = endY - size * Math.sin(direction - Math.PI / 6);
        const rx = endX - size * Math.cos(direction + Math.PI / 6);
        const ry = endY - size * Math.sin(direction + Math.PI / 6);
        body += `<path d="M ${lx} ${ly} L ${endX} ${endY} L ${rx} ${ry}" fill="none" stroke="${escapeXml(border)}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    }
  }
  return `<g transform="translate(${x} ${y}) rotate(${angle} ${width / 2} ${height / 2})">${body}</g>`;
}

export function boardToSvg(board, fontCss = "") {
  const items = Array.isArray(board.items) ? board.items : [];
  const links = Array.isArray(board.links) ? board.links : [];
  const bounds = canvasBounds(items);
  const itemById = new Map(items.map((item) => [item.id, item]));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${bounds.width}" height="${bounds.height}" viewBox="${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}">${fontCss ? `<defs><style>${escapeXml(fontCss)}</style></defs>` : ""}<rect x="${bounds.x}" y="${bounds.y}" width="${bounds.width}" height="${bounds.height}" fill="#ffffff"/>${links.map((link) => renderLink(link, itemById)).join("")}${items.map((item, index) => renderItem(item, board, index)).join("")}</svg>`;
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Keep the object URL alive until the browser has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function svgToPng(svg, bounds) {
  const scale = Math.min(1, MAX_PNG_SIDE / bounds.width, MAX_PNG_SIDE / bounds.height,
    Math.sqrt(MAX_PNG_PIXELS / (bounds.width * bounds.height)));
  const width = Math.max(1, Math.floor(bounds.width * scale));
  const height = Math.max(1, Math.floor(bounds.height * scale));
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("PNG 이미지를 만들지 못했습니다."));
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("PNG 이미지를 만들지 못했습니다.");
    context.drawImage(image, 0, 0, width, height);
    return await new Promise((resolve, reject) => canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error("PNG 이미지를 만들지 못했습니다.")),
      "image/png",
    ));
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function downloadBoard(board, name, format) {
  const filename = String(name || "canvas").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim() || "canvas";
  if (format === "json") {
    // A board opened from an older save may still carry the pre-rename id.
    saveBlob(new Blob([JSON.stringify({ ...board, type: boardType }, null, 2)], { type: "application/json;charset=utf-8" }), `${filename}.fronycanvas.json`);
    return;
  }
  if (format !== "svg" && format !== "png") throw new Error("지원하지 않는 내보내기 형식입니다.");
  const text = (board.items || [])
    .filter((item) => (!item.fontFamily || item.fontFamily === "handwritten") &&
      ["scene", "text", "rect", "ellipse", "diamond"].includes(item.type))
    .map((item) => item.type === "scene" ? `${item.title || "장면"}${plainMarkdown(item.markdown)}` : item.text || "")
    .join("");
  const fontCss = text ? await embeddedSketchFontCss(text) : "";
  const svg = boardToSvg(board, fontCss);
  const blob = format === "svg"
    ? new Blob([svg], { type: "image/svg+xml;charset=utf-8" })
    : await svgToPng(svg, canvasBounds(board.items || []));
  saveBlob(blob, `${filename}.${format}`);
}
