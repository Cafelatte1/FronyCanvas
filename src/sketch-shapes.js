import rough from "roughjs";
import { safeColor } from "./board-model.js";

const generator = rough.generator();

function seedFor(id) {
  let hash = 5381;
  for (const char of id ?? "") hash = Math.imul(hash, 33) ^ char.charCodeAt(0);
  return (hash >>> 1) || 1;
}

export function sketchShape(type, width, height, {
  id, stroke, fill, strokeWidth = 2, roughness = 1,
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
      : generator.rectangle(x, y, visibleWidth, visibleHeight, options);
  return generator.toPaths(drawable);
}
