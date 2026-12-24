import gaeguSlices from "./fonts/gaegu/slices.json";
import gowunSlices from "./fonts/gowun-dodum/slices.json";
import sketchSlices from "./fonts/sketch/slices.json";
import { t } from "./i18n.js";

// Locally bundled subsets, all SIL OFL 1.1 (frontend/src/fonts/README.txt). Card and container text on the canvas is
// in Excalidraw's sketch pair as one family, Excalifont for Latin and Xiaolai for Hangul, in one weight (FCV-113).
// Everything else is in Gaegu (400 and 700), and Gowun Dodum draws the characters either of them lacks (FCV-111).
// Gaegu draws small in its em, so running text uses it scaled up as its own family, which also makes a line
// hold what it held in the sketch font before; headings keep the plain family and the sizes picked for it.
const headingFamily = "Gaegu";
const textFamily = "Gaegu Text";
const fallbackFamily = "Gowun Dodum";
const sketchFamily = "FronyCanvasSketch";
const textScale = "110%";
export const textFont = `"${textFamily}", "${fallbackFamily}", system-ui, sans-serif`;
export const sketchFont = `"${sketchFamily}", "${fallbackFamily}", system-ui, sans-serif`;

const urls = {
  ...import.meta.glob("./fonts/sketch/*.woff2", { query: "?url", import: "default", eager: true }),
  ...import.meta.glob("./fonts/gaegu/*.woff2", { query: "?url", import: "default", eager: true }),
  ...import.meta.glob("./fonts/gowun-dodum/*.woff2", { query: "?url", import: "default", eager: true }),
};

const gaegu = gaeguSlices.map(({ file, range, weight }) => ({ url: urls[`./fonts/gaegu/${file}`], range, weight }));
const text = gaegu.map((face) => ({ ...face, family: textFamily, scale: textScale }));
const heading = gaegu.filter(({ weight }) => weight === 700).map((face) => ({ ...face, family: headingFamily }));
const fallback = gowunSlices.map(({ file, range }) => ({
  url: urls[`./fonts/gowun-dodum/${file}`], range, weight: 400, family: fallbackFamily,
}));
const sketch = sketchSlices.map(({ file, range }) => ({
  url: urls[`./fonts/sketch/${file}`], range, weight: 400, family: sketchFamily,
}));

function fontFaceCss({ url, range, family, weight, scale }) {
  return `@font-face { font-family: "${family}"; src: url("${url}") format("woff2"); font-style: normal; font-weight: ${weight}; font-display: swap;${scale ? ` size-adjust: ${scale};` : ""} unicode-range: ${range}; }`;
}

export const cardFontCss = [...sketch, ...heading, ...text, ...fallback].map(fontFaceCss).join("\n");

const parseRange = (range) => range.split(",").map((part) => {
  const [start, end = start] = part.slice(2).split("-");
  return [parseInt(start, 16), parseInt(end, 16)];
});
const holds = (ranges, code) => ranges.some(([start, end]) => code >= start && code <= end);

async function inlineFont(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(t("내보내기용 글꼴을 불러오지 못했습니다."));
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return `data:font/woff2;base64,${btoa(binary)}`;
}

function facesFor(faces, codes) {
  return faces.filter(({ range }) => {
    const ranges = parseRange(range);
    return codes.some((code) => holds(ranges, code));
  });
}

// Embed only the slices the exported text uses, so SVG and PNG are self-contained: `cards` is the text drawn in
// the sketch font, `labels` the text in Gaegu, and the fallback goes in only for characters these have no glyph for.
export async function embeddedCardFontCss(cards, labels) {
  const required = [];
  const missing = [];
  for (const [value, faces] of [[cards, sketch], [labels, text.filter(({ weight }) => weight === 400)]]) {
    const codes = [...new Set(value)].map((character) => character.codePointAt(0));
    const known = faces.map(({ range }) => parseRange(range));
    required.push(...facesFor(faces, codes));
    missing.push(...codes.filter((code) => !known.some((ranges) => holds(ranges, code))));
  }
  required.push(...facesFor(fallback, missing));
  return (await Promise.all(required.map(async (face) => fontFaceCss({ ...face, url: await inlineFont(face.url) })))).join("\n");
}
