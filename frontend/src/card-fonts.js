import gaeguSlices from "./fonts/gaegu/slices.json";
import gowunSlices from "./fonts/gowun-dodum/slices.json";
import { fontFaceCss, inlineFont, matchesText } from "./sketch-fonts.js";

// Locally bundled Google Fonts subsets of Gaegu Bold (card titles, headings)
// and Gowun Dodum Regular (card body, interface text). Both are SIL OFL 1.1;
// see frontend/src/fonts/gaegu/OFL.txt and frontend/src/fonts/gowun-dodum/OFL.txt.
export const titleFontFamily = "Gaegu";
export const bodyFontFamily = "Gowun Dodum";

const urls = {
  ...import.meta.glob("./fonts/gaegu/*.woff2", { query: "?url", import: "default", eager: true }),
  ...import.meta.glob("./fonts/gowun-dodum/*.woff2", { query: "?url", import: "default", eager: true }),
};

function faces(directory, slices, family, weight) {
  return slices.map(({ file, range }) => ({ url: urls[`./fonts/${directory}/${file}`], range, family, weight }));
}

const title = faces("gaegu", gaeguSlices, titleFontFamily, 700);
const body = faces("gowun-dodum", gowunSlices, bodyFontFamily, 400);

export const cardFontCss = [...title, ...body].map((face) => fontFaceCss(face)).join("\n");

async function embed(list, text) {
  const required = list.filter(({ range }) => matchesText(range, String(text ?? "")));
  const embedded = await Promise.all(required.map(async (face) => fontFaceCss({ ...face, url: await inlineFont(face.url) })));
  return embedded.join("\n");
}

// Embed only the slices the exported titles and body text use.
export async function embeddedCardFontCss(titleText, bodyText) {
  return [await embed(title, titleText), await embed(body, bodyText)].filter(Boolean).join("\n");
}
