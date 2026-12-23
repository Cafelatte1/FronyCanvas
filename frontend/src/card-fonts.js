import gaeguSlices from "./fonts/gaegu/slices.json";
import gowunSlices from "./fonts/gowun-dodum/slices.json";
import { t } from "./i18n.js";

// Locally bundled Google Fonts subsets of Gaegu (400 and 700), which writes everything, and of Gowun Dodum
// Regular, only for the characters Gaegu lacks (FCV-111). Both are SIL OFL 1.1; see frontend/src/fonts/*/OFL.txt.
// Gaegu draws small in its em, so running text uses it scaled up as its own family, which also makes a line
// hold what it held in the sketch font before; headings keep the plain family and the sizes picked for it.
const headingFamily = "Gaegu";
const textFamily = "Gaegu Text";
const fallbackFamily = "Gowun Dodum";
const textScale = "110%";
export const textFont = `"${textFamily}", "${fallbackFamily}", system-ui, sans-serif`;

const urls = {
  ...import.meta.glob("./fonts/gaegu/*.woff2", { query: "?url", import: "default", eager: true }),
  ...import.meta.glob("./fonts/gowun-dodum/*.woff2", { query: "?url", import: "default", eager: true }),
};

const gaegu = gaeguSlices.map(({ file, range, weight }) => ({ url: urls[`./fonts/gaegu/${file}`], range, weight }));
const text = gaegu.map((face) => ({ ...face, family: textFamily, scale: textScale }));
const heading = gaegu.filter(({ weight }) => weight === 700).map((face) => ({ ...face, family: headingFamily }));
const fallback = gowunSlices.map(({ file, range }) => ({
  url: urls[`./fonts/gowun-dodum/${file}`], range, weight: 400, family: fallbackFamily,
}));

function fontFaceCss({ url, range, family, weight, scale }) {
  return `@font-face { font-family: "${family}"; src: url("${url}") format("woff2"); font-style: normal; font-weight: ${weight}; font-display: swap;${scale ? ` size-adjust: ${scale};` : ""} unicode-range: ${range}; }`;
}

export const cardFontCss = [...heading, ...text, ...fallback].map(fontFaceCss).join("\n");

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

// Embed only the slices the exported text uses, so SVG and PNG are self-contained: `regular` and `bold` are
// the text drawn in each weight, and the fallback goes in only for characters Gaegu has no glyph for.
export async function embeddedCardFontCss(regular, bold) {
  const codesOf = (value) => [...new Set(value)].map((character) => character.codePointAt(0));
  const drawn = [[400, codesOf(regular)], [700, codesOf(bold)]];
  const known = text.map(({ range }) => parseRange(range));
  const missing = drawn.flatMap(([, codes]) => codes).filter((code) => !known.some((ranges) => holds(ranges, code)));
  const required = [
    ...drawn.flatMap(([weight, codes]) => facesFor(text.filter((face) => face.weight === weight), codes)),
    ...facesFor(fallback, missing),
  ];
  return (await Promise.all(required.map(async (face) => fontFaceCss({ ...face, url: await inlineFont(face.url) })))).join("\n");
}
