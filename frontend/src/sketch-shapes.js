import rough from "roughjs";
import { safeColor } from "./board-model.js";
import { palette } from "./palette.js";

const generator = rough.generator();

export function rectangleRadius(width, height, largest = 32) {
  return Math.max(0, Math.min(largest, width / 4, height / 4));
}

// Scene cards use the tighter corners of an index card.
export const sceneRadius = 16;

export function canvasInk(value, dark) {
  const color = safeColor(value, "#1e1e1e");
  if (!dark) return color;
  const hex = color.match(/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i)?.[1];
  let channels;
  if (hex) {
    channels = hex.length < 5
      ? [...hex.slice(0, 3)].map((part) => parseInt(part + part, 16))
      : hex.slice(0, 6).match(/../g).map((part) => parseInt(part, 16));
  } else if (/^rgba?\(/i.test(color)) {
    channels = (color.match(/[\d.]+%?/g) ?? []).slice(0, 3)
      .map((part) => Math.min(255, parseFloat(part) * (part.endsWith("%") ? 2.55 : 1)));
  } else if (color.toLowerCase() === "black") {
    channels = [0, 0, 0];
  }
  if (channels?.length !== 3) return color;
  const [r, g, b] = channels;
  if (Math.max(r, g, b) < 85 && Math.max(r, g, b) - Math.min(r, g, b) < 25) return palette.dark.ink;

  // Lighten custom dark inks for the dark canvas without changing saved colors.
  const brightness = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (brightness >= 125) return color;
  const amount = (150 - brightness) / (255 - brightness);
  const readable = channels.map((channel) => Math.round(channel + (255 - channel) * amount));
  return `rgb(${readable.join(", ")})`;
}

function roundedRectangle(x, y, width, height, largest) {
  const r = rectangleRadius(width, height, largest);
  const right = x + width;
  const bottom = y + height;
  return `M ${x + r} ${y} H ${right - r} Q ${right} ${y} ${right} ${y + r}
    V ${bottom - r} Q ${right} ${bottom} ${right - r} ${bottom}
    H ${x + r} Q ${x} ${bottom} ${x} ${bottom - r}
    V ${y + r} Q ${x} ${y} ${x + r} ${y} Z`;
}

function seedFor(id) {
  let hash = 5381;
  for (const char of id ?? "") hash = Math.imul(hash, 33) ^ char.charCodeAt(0);
  return (hash >>> 1) || 1;
}

export function sketchShape(type, width, height, {
  id, stroke, fill, strokeWidth = 2, roughness = 1, radius,
}) {
  const visibleWidth = Math.max(width - strokeWidth, 1);
  const visibleHeight = Math.max(height - strokeWidth, 1);
  const x = (width - visibleWidth) / 2;
  const y = (height - visibleHeight) / 2;
  const color = safeColor(fill, "transparent");
  const options = {
    seed: seedFor(id),
    stroke: safeColor(stroke, "#1e1e1e"),
    strokeWidth,
    roughness,
    bowing: 1,
    disableMultiStroke: roughness === 0,
    fill: color === "transparent" || color === "none" ? undefined : color,
    fillStyle: "hachure",
    fillWeight: Math.max(0.5, strokeWidth * 0.4),
    fixedDecimalPlaceDigits: 2,
  };

  const drawable = type === "ellipse"
    ? generator.ellipse(width / 2, height / 2, visibleWidth, visibleHeight, options)
    : type === "diamond"
      ? generator.polygon([
        [width / 2, y], [width - x, height / 2], [width / 2, height - y], [x, height / 2],
      ], options)
      : generator.path(roundedRectangle(x, y, visibleWidth, visibleHeight, radius), options);
  return generator.toPaths(drawable);
}
