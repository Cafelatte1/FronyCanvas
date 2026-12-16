import { boardType } from "../../shared/board.mjs";
import { containerHeader, containerPadding, containerPropRow, nodeTextSizes } from "../../shared/board-graph.js";
import { defaultLinkColor, elementFrame, kindChips, nodeKind, plainMarkdown, safeColor } from "./board-model.js";
import { bodyFontFamily, embeddedCardFontCss } from "./card-fonts.js";
import { palette } from "./palette.js";
import { embeddedSketchFontCss, sketchFontFamily } from "./sketch-fonts.js";
import { rectangleRadius, sceneRadius, sketchShape } from "./sketch-shapes.js";
import { k, t } from "./i18n.js";

const PADDING = 48;
const MAX_PNG_SIDE = 8192;
const MAX_PNG_PIXELS = 24_000_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
// Exports always use the light paper look.
const colors = palette.light;
const bodyFont = `"${bodyFontFamily}", system-ui, sans-serif`;
// Node and container text, as on the canvas (FCV-034).
const sketchFont = `"${sketchFontFamily}", cursive`;
const visibleProps = 4;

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

function lineText(text, width, fontSize, maxLines, cjk = 1) {
  // Approximate line widths using code points, counting CJK characters as `cjk` em (a full em by default).
  const limit = Math.max(1, width / fontSize);
  const result = [];
  for (const line of String(text ?? "").split("\n")) {
    let part = "";
    let length = 0;
    for (const char of line) {
      const size = /[^\u0000-\u00ff]/.test(char) ? cjk : 0.56;
      // Closing punctuation stays on the line it ends.
      if (length + size > limit && part && !/[.,!?:;)\]}」』。、]/.test(char)) {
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

function textLines(lines, x, y, { size = 16, color = colors.ink, weight = 400, lineHeight = 1.45, family = "system-ui, -apple-system, sans-serif", anchor = "start" } = {}) {
  return `<text x="${x}" y="${y}" fill="${escapeXml(color)}" font-size="${size}" font-weight="${weight}" font-family="${escapeXml(family)}" text-anchor="${anchor}">${lines.map((line, index) => `<tspan x="${x}" dy="${index === 0 ? 0 : size * lineHeight}">${escapeXml(line || " ")}</tspan>`).join("")}</text>`;
}

// Measured Hangul advances, in em: the sketch font's Xiaolai and the interface's Gowun Dodum.
const sketchCjk = 0.92;
const bodyCjk = 0.92;

function textWidth(text, fontSize, cjk = bodyCjk) {
  let width = 0;
  for (const char of String(text ?? "")) width += /[^\u0000-\u00ff]/.test(char) ? cjk : 0.56;
  return width * fontSize;
}

// Scene bodies keep Markdown headings as small accent labels and list markers as text.
function sceneBodyLines(markdown, width, size, maxLines, cjk) {
  const lines = [];
  let blank = false;
  for (const raw of String(markdown ?? "").split(/\r\n?|\n/)) {
    const heading = raw.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    if (!raw.trim()) {
      blank = lines.length > 0;
      continue;
    }
    if (blank && heading) lines.push({ text: "", gap: true });
    blank = false;
    if (heading) {
      lines.push({ text: plainMarkdown(heading[1]).toUpperCase(), heading: true });
      continue;
    }
    const marker = raw.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    const text = marker ? `${/\d/.test(marker[2]) ? marker[2] : "•"} ${plainMarkdown(marker[3])}` : plainMarkdown(raw);
    for (const part of lineText(text, width - (marker ? size : 0), size, Infinity, cjk)) {
      lines.push({ text: part, indent: marker ? size * 0.6 : 0 });
    }
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = { ...lines[maxLines - 1], text: `${lines[maxLines - 1].text.slice(0, -1)}…` };
  }
  return lines;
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

function canvasBounds(frames) {
  if (!frames.length) return { x: 0, y: 0, width: 800, height: 600 };
  const bounds = frames.map(boundsFor);
  const left = Math.min(...bounds.map((value) => value.left)) - PADDING;
  const top = Math.min(...bounds.map((value) => value.top)) - PADDING;
  const right = Math.max(...bounds.map((value) => value.right)) + PADDING;
  const bottom = Math.max(...bounds.map((value) => value.bottom)) + PADDING;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// Every drawable element with its absolute frame, in drawing order.
function drawables(board) {
  const placed = (id) => elementFrame(board, id) ?? { x: 0, y: 0, width: 1, height: 1 };
  const nodes = board.nodes.map((node) => ({
    ...board.layout[node.id], ...placed(node.id),
    id: node.id, type: "node", title: node.title, markdown: node.body, fileId: node.image, nodeType: node.type, props: node.props,
  }));
  const containers = board.containers.map((container) => ({ container, frame: placed(container.id) }));
  return { nodes, containers };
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

function propLine({ key, value }) {
  return `${key}: ${value}`;
}

// A type chip at (x, y); returns the markup and its width.
function typeChip(type, x, y) {
  const width = textWidth(type, 12) + 16;
  return {
    width,
    markup: `<rect x="${x}" y="${y}" width="${width}" height="20" rx="10" fill="${colors.card}" stroke="${colors.muted}" stroke-width="1.2"/><text x="${x + width / 2}" y="${y + 14}" text-anchor="middle" font-family="${escapeXml(bodyFont)}" font-size="12" fill="${colors.muted}">${escapeXml(type)}</text>`,
  };
}

// Prop rows as `key: value`, one per `rowHeight`, cut to the width.
function propRows(props, x, y, width, rowHeight, color = colors.muted) {
  return props.slice(0, visibleProps).map((prop, row) => {
    const [line] = lineText(propLine(prop), width, 12, 1, bodyCjk);
    return `<text x="${x}" y="${y + row * rowHeight + 14}" font-family="${escapeXml(bodyFont)}" font-size="12" fill="${escapeXml(color)}">${escapeXml(line)}</text>`;
  }).join("");
}

// A dashed edge; `directed` draws an arrowhead.
function renderLink({ from, to, label, color, directed }, frames) {
  const source = frames.get(from);
  const target = frames.get(to);
  if (!source || !target) return "";
  const start = endpoint(source, target);
  const end = endpoint(target, source);
  const stroke = safeColor(color, defaultLinkColor("light"));
  const text = String(label ?? "");
  const labelX = (start.x + end.x) / 2;
  const labelY = (start.y + end.y) / 2;
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const arrowSize = 9;
  const arrowLeftX = end.x - arrowSize * Math.cos(angle - Math.PI / 6);
  const arrowLeftY = end.y - arrowSize * Math.sin(angle - Math.PI / 6);
  const arrowRightX = end.x - arrowSize * Math.cos(angle + Math.PI / 6);
  const arrowRightY = end.y - arrowSize * Math.sin(angle + Math.PI / 6);
  const tagWidth = textWidth(text, 12) + 16;
  const tag = text
    ? `<rect x="${labelX - tagWidth / 2}" y="${labelY - 11}" width="${tagWidth}" height="22" rx="6" fill="${colors.card}" stroke="${colors.ink}" stroke-width="1.5"/><text x="${labelX}" y="${labelY + 4}" text-anchor="middle" fill="${colors.ink}" font-family="${escapeXml(bodyFont)}" font-size="12">${escapeXml(text)}</text>`
    : "";
  const arrow = directed ? `<path d="M ${arrowLeftX} ${arrowLeftY} L ${end.x} ${end.y} L ${arrowRightX} ${arrowRightY}"/>` : "";
  return `<g fill="none" stroke="${escapeXml(stroke)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M ${start.x} ${start.y} L ${end.x} ${end.y}" stroke-dasharray="6 5"/>${arrow}</g>${tag}`;
}

// A container folder: frame, handwritten title, type chip and prop rows; its nodes draw on top.
function renderContainer(container, board, frame) {
  const { x, y, width, height } = frame;
  const look = board.layout[container.id] ?? {};
  const ink = safeColor(look.color, colors.ink);
  const radius = rectangleRadius(width, height, sceneRadius);
  const outline = sketchPaths("rect", width, height, { id: container.id, stroke: safeColor(look.stroke, colors.ink), strokeWidth: 2, radius: sceneRadius });
  const chip = container.type ? typeChip(container.type, 0, 0) : null;
  const titleWidth = Math.max(10, width - containerPadding * 2 - (chip ? chip.width + 8 : 0));
  const [title] = lineText(container.title || t("컨테이너"), titleWidth, 24, 1, sketchCjk);
  const chipMarkup = chip ? typeChip(container.type, width - containerPadding - chip.width, 18).markup : "";
  const props = propRows(container.props, containerPadding, containerHeader - 4, width - containerPadding * 2, containerPropRow);
  const empty = container.nodes.length ? "" : `<text x="${width / 2}" y="${height - 30}" text-anchor="middle" font-family="${escapeXml(bodyFont)}" font-size="13" fill="${colors.muted}">${escapeXml(t("노드를 끌어다 놓으세요"))}</text>`;
  return `<g transform="translate(${x} ${y})"><rect x="3" y="4" width="${width}" height="${height}" rx="${radius}" fill="${colors.ink}"/><rect width="${width}" height="${height}" rx="${radius}" fill="${escapeXml(safeColor(look.fill, colors.desk))}"/><rect x="0" y="0" width="${width}" height="${containerHeader - 6}" rx="${radius}" fill="${colors.card}"/><rect x="0" y="${radius}" width="${width}" height="${containerHeader - 6 - radius}" fill="${colors.card}"/><path d="M 0 ${containerHeader - 6} H ${width}" stroke="${colors.line}" stroke-width="1.5" stroke-dasharray="4 3"/>${outline}${textLines([title], containerPadding, 36, { size: 24, color: ink, family: sketchFont })}${chipMarkup}${props}${empty}</g>`;
}

// A node card: band, sketched outline, title, chips, type, props, image and as many body lines as fit.
function renderNode(item, board, index) {
  const x = Number(item.x) || 0;
  const y = Number(item.y) || 0;
  const width = Math.max(1, Number(item.width) || 1);
  const height = Math.max(1, Number(item.height) || 1);
  const angle = Number(item.angle) || 0;
  const strokeWidth = Math.max(0.2, Math.min(50, Number(item.strokeWidth) || 2));
  const fontSize = Math.max(8, Math.min(120, Number(item.fontSize) || 18));
  const family = fontFor(item);
  const handwritten = !item.fontFamily || item.fontFamily === "handwritten";
  const inset = Math.min(15, width / 8);
  const innerWidth = Math.max(1, width - inset * 2);
  const { title: titleSize, body: bodySize } = nodeTextSizes({ ...item, fontSize });
  const ink = safeColor(item.color, colors.ink);
  const kind = nodeKind(board, item.id);
  const band = { start: colors.start, end: colors.end, both: colors.start }[kind] ?? colors.accent;
  let chipsWidth = 0;
  let chipMarkup = "";
  for (const chip of kindChips[kind].toReversed()) {
    const label = t(chip);
    const chipWidth = textWidth(label, 12) + 18;
    const end = chip === k("끝");
    if (width >= 100) chipMarkup += `<rect x="${width - inset - chipsWidth - chipWidth}" y="22" width="${chipWidth}" height="20" rx="10" fill="${colors.card}" stroke="${end ? colors.end : colors.start}" stroke-width="1.5"/><text x="${width - inset - chipsWidth - chipWidth / 2}" y="36" text-anchor="middle" font-family="${escapeXml(bodyFont)}" font-size="12" fill="${end ? colors.endInk : colors.startInk}">${escapeXml(label)}</text>`;
    chipsWidth += chipWidth + 6;
  }
  const titleWidth = Math.max(10, innerWidth - chipsWidth - 2);
  const textPosition = alignment(item, "left", inset, width - inset);
  const title = lineText(String(item.title || t("노드")), titleWidth, titleSize, 2, handwritten ? sketchCjk : 1);
  const titleMarkup = textLines(title, textPosition.x, 20 + titleSize * 0.9, {
    size: titleSize, color: ink, lineHeight: 1.1, family: handwritten ? sketchFont : family, anchor: textPosition.anchor,
  });
  const source = imageSource(board, item.fileId);
  const metaTop = 28 + titleSize * 1.1 * title.length;
  const chip = item.nodeType ? typeChip(item.nodeType, inset, metaTop - 4) : null;
  const props = item.props.slice(0, visibleProps);
  const propsTop = metaTop + (chip ? 22 : 0);
  const metaMarkup = (chip?.markup ?? "") + propRows(props, inset, propsTop - 4, innerWidth, 18);
  const headBottom = propsTop + props.length * 18 + (chip || props.length ? 6 : 0);
  // A dashed rule parts the title block from the image and body, as on the canvas.
  const hasBody = Boolean(source || String(item.markdown ?? "").trim());
  const dividerMarkup = hasBody
    ? `<line x1="${inset}" x2="${width - inset}" y1="${headBottom}" y2="${headBottom}" stroke="${ink}" stroke-opacity=".35" stroke-width="1.5" stroke-dasharray="4 3"/>`
    : "";
  const imageTop = headBottom + (hasBody ? 9 : 0);
  const imageHeight = source ? Math.max(0, Math.min(110, height * 0.45)) : 0;
  const imageMarkup = imageHeight > 15
    ? `<image href="${escapeXml(source)}" x="${inset}" y="${imageTop}" width="${innerWidth}" height="${imageHeight}" preserveAspectRatio="xMidYMid slice" clip-path="url(#image-${index})"/>`
    : "";
  const bodyY = (imageHeight > 15 ? imageTop + imageHeight + 8 : imageTop) + bodySize;
  const lineHeight = bodySize * 1.55;
  // Only whole lines that end above the card's bottom edge, as the canvas clips them.
  const count = Math.max(0, Math.floor((height - 8 - bodySize * 0.3 - bodyY) / lineHeight) + 1);
  const bodyFamily = handwritten ? sketchFont : family;
  const preview = count ? sceneBodyLines(item.markdown, innerWidth, bodySize, count, handwritten ? sketchCjk : 1).map((line, row) => {
    if (!line.text) return "";
    const y = bodyY + row * lineHeight;
    const x = textPosition.anchor === "start" ? textPosition.x + (line.indent ?? 0) : textPosition.x;
    return line.heading
      ? `<text x="${x}" y="${y}" text-anchor="${textPosition.anchor}" fill="${escapeXml(item.color ? ink : colors.accent)}" font-family="${escapeXml(bodyFamily)}" font-size="${Math.max(9, Math.round(bodySize * 0.86))}" font-weight="700" letter-spacing="1">${escapeXml(line.text)}</text>`
      : `<text x="${x}" y="${y}" text-anchor="${textPosition.anchor}" fill="${escapeXml(ink)}" font-family="${escapeXml(bodyFamily)}" font-size="${bodySize}">${escapeXml(line.text)}</text>`;
  }).join("") : "";
  const radius = rectangleRadius(width, height, sceneRadius);
  const sceneFill = safeColor(item.fill, colors.card);
  const outline = sketchPaths("rect", width, height, {
    id: item.id, stroke: safeColor(item.stroke, colors.ink), strokeWidth, roughness: item.roughness, radius: sceneRadius,
  });
  const body = `<defs><clipPath id="scene-${index}"><rect width="${width}" height="${height}" rx="${radius}"/></clipPath><clipPath id="image-${index}"><rect x="${inset}" y="${imageTop}" width="${innerWidth}" height="${imageHeight}" rx="8"/></clipPath></defs><rect x="3" y="4" width="${width}" height="${height}" rx="${radius}" fill="${colors.ink}"/><rect width="${width}" height="${height}" rx="${radius}" fill="${escapeXml(sceneFill)}"/><rect width="${width}" height="10" fill="${band}" clip-path="url(#scene-${index})"/>${outline}<g clip-path="url(#scene-${index})">${titleMarkup}${chipMarkup}${metaMarkup}${dividerMarkup}${imageMarkup}${preview}</g>`;
  return `<g transform="translate(${x} ${y}) rotate(${angle} ${width / 2} ${height / 2})">${body}</g>`;
}

function boardFrames(board) {
  const { nodes, containers } = drawables(board);
  return [...containers.map(({ frame }) => frame), ...nodes];
}

export function boardToSvg(board, fontCss = "") {
  const { nodes, containers } = drawables(board);
  const bounds = canvasBounds(boardFrames(board));
  const frames = new Map([...nodes, ...containers.map(({ container, frame }) => ({ ...frame, id: container.id }))]
    .map((frame) => [frame.id, frame]));
  const links = board.edges.map((edge) => ({
    from: edge.from, to: edge.to, label: edge.title, color: board.layout[edge.id]?.color, directed: edge.directed !== false,
  }));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${bounds.width}" height="${bounds.height}" viewBox="${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}">${fontCss ? `<defs><style>${escapeXml(fontCss)}</style></defs>` : ""}<rect x="${bounds.x}" y="${bounds.y}" width="${bounds.width}" height="${bounds.height}" fill="${colors.desk}"/>${links.map((link) => renderLink(link, frames)).join("")}${containers.map(({ container, frame }) => renderContainer(container, board, frame)).join("")}${nodes.map((node, index) => renderNode(node, board, `n${index}`)).join("")}</svg>`;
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
      image.onerror = () => reject(new Error(t("PNG 이미지를 만들지 못했습니다.")));
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("PNG 이미지를 만들지 못했습니다."));
    context.drawImage(image, 0, 0, width, height);
    return await new Promise((resolve, reject) => canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error(t("PNG 이미지를 만들지 못했습니다."))),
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
  if (format !== "svg" && format !== "png") throw new Error(t("지원하지 않는 내보내기 형식입니다."));
  const { nodes } = drawables(board);
  const handwritten = (item) => !item.fontFamily || item.fontFamily === "handwritten";
  const cards = nodes.filter(handwritten);
  // Handwritten card titles and bodies and container titles use the sketch font.
  const sketchText = [
    ...cards.flatMap((node) => { const text = plainMarkdown(node.markdown); return [node.title || t("노드"), text, text.toUpperCase()]; }),
    ...board.containers.map((container) => container.title || t("컨테이너")),
  ].join("");
  // Chips, props, connection labels and container hints use the body font on every board.
  const bodyText = [
    ...[...board.nodes, ...board.containers].flatMap((element) => [element.type ?? "", ...element.props.slice(0, visibleProps).map(propLine)]),
    board.nodes.length ? t("시작") + t("끝") : "", board.containers.some((container) => !container.nodes.length) ? t("노드를 끌어다 놓으세요") : "",
    ...board.edges.map((edge) => edge.title),
  ].join("");
  const fontCss = [await embeddedSketchFontCss(sketchText), await embeddedCardFontCss("", bodyText)].filter(Boolean).join("\n");
  const svg = boardToSvg(board, fontCss);
  const blob = format === "svg"
    ? new Blob([svg], { type: "image/svg+xml;charset=utf-8" })
    : await svgToPng(svg, canvasBounds(boardFrames(board)));
  saveBlob(blob, `${filename}.${format}`);
}
