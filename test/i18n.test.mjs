import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { en } from "../frontend/src/i18n.js";

// Interface strings are Korean keys in t() (or k() for a key the code stores or compares) with English entries
// in frontend/src/i18n.js (FCV-049).
const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const hangul = /\p{Script=Hangul}/u;
const frontendFiles = readdirSync(new URL("frontend/src/", root))
  .filter((name) => /\.(?:js|jsx)$/.test(name) && name !== "i18n.js").map((name) => `frontend/src/${name}`);
// Every message the server can send to the app, and the shared helpers whose messages it shows.
const messageFiles = [
  "backend/index.mjs", "backend/project-archive.mjs", "backend/image-sets.mjs", "backend/file-store.mjs",
  "backend/externalize.mjs", "shared/image-set.mjs", "shared/board.mjs", "shared/board-graph.js", "shared/node-template.mjs",
];

// Korean allowed outside t() in frontend/src, each with its reason.
const allowlist = [
  // The language setting names each language in its own words.
  { file: "frontend/src/main.jsx", text: "한국어" },
];
// The Korean onboarding example, used when the interface is Korean (its English twin follows it).
const allowedRegions = [
  { file: "frontend/src/project-files.js", from: "export const exampleProject = {", to: "\n};\n" },
];

const unescape = (text) => text.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (match, code) => {
  if (/^u\{/.test(code)) return String.fromCodePoint(parseInt(code.slice(2, -1), 16));
  if (/^[ux]/.test(code) && code.length > 1) return String.fromCharCode(parseInt(code.slice(1), 16));
  return { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0", "\n": "" }[code] ?? code;
});

// Splits JS(X) into code, string, template (its `${…}` slots as `{}`) and regex tokens, dropping comments.
// Enough for this codebase: a `/` after `<` is a closing JSX tag, and JSX text has no quotes.
function scan(src) {
  const tokens = [];
  let previous = "";
  const regexAllowed = () => previous === "" || /[(,=:[!&|?{;+\-*%<>~^]$/.test(previous) ||
    /^(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/.test(previous);

  function string(start, quote) {
    let i = start + 1;
    while (i < src.length && src[i] !== quote && src[i] !== "\n") i += src[i] === "\\" ? 2 : 1;
    tokens.push({ type: "string", start, end: i + 1, text: unescape(src.slice(start + 1, i)) });
    return i + 1;
  }
  function template(start) {
    let i = start + 1;
    const parts = [];
    let part = "";
    while (i < src.length && src[i] !== "`") {
      if (src[i] === "\\") {
        part += unescape(src.slice(i, i + 2));
        i += 2;
      } else if (src[i] === "$" && src[i + 1] === "{") {
        parts.push(part);
        part = "";
        i = code(i + 2, true);
      } else part += src[i++];
    }
    parts.push(part);
    tokens.push({ type: "template", start, end: i + 1, text: parts.join("{}"), slots: parts.length - 1 });
    return i + 1;
  }
  function regex(start) {
    let i = start + 1;
    let inClass = false;
    while (i < src.length && src[i] !== "\n") {
      const c = src[i];
      if (c === "\\") { i += 2; continue; }
      i++;
      if (inClass) { if (c === "]") inClass = false; }
      else if (c === "[") inClass = true;
      else if (c === "/") break;
    }
    while (/[a-z]/i.test(src[i] ?? "")) i++;
    tokens.push({ type: "regex", start, text: src.slice(start, i) });
    return i;
  }
  function code(i, nested) {
    let depth = 0;
    let start = i;
    const flush = (end) => { if (end > start) tokens.push({ type: "code", start, text: src.slice(start, end) }); };
    const skip = (to, after) => { flush(i); i = to; start = i; if (after !== undefined) previous = after; };
    while (i < src.length) {
      const c = src[i];
      const n = src[i + 1];
      if (c === "/" && n === "/") { const end = src.indexOf("\n", i); skip(end < 0 ? src.length : end); continue; }
      if (c === "/" && n === "*") { const end = src.indexOf("*/", i + 2); skip(end < 0 ? src.length : end + 2); continue; }
      if (c === "\"" || c === "'") { skip(string(i, c), "a"); continue; }
      if (c === "`") { skip(template(i), "a"); continue; }
      if (c === "/" && src[i - 1] !== "<" && regexAllowed()) { skip(regex(i), "a"); continue; }
      if (nested && c === "{") depth++;
      if (nested && c === "}") {
        if (depth === 0) { flush(i); return i + 1; }
        depth--;
      }
      if (/\s/.test(c)) { i++; continue; }
      if (/[\w$]/.test(c)) {
        let j = i;
        while (j < src.length && /[\w$]/.test(src[j])) j++;
        previous = src.slice(i, j);
        i = j;
        continue;
      }
      previous = c;
      i++;
    }
    flush(i);
    return i;
  }
  code(0, false);
  tokens.sort((a, b) => a.start - b.start);
  const lineOf = (offset) => src.slice(0, offset).split("\n").length;
  // A string or template right after `t(` or `k(` is a key.
  return tokens.map((token, index) => {
    const before = tokens[index - 1];
    const keyed = before?.type === "code" && before.start + before.text.length === token.start &&
      /(?<![\w$.])[tk]\(\s*$/.test(before.text);
    return { ...token, keyed, line: lineOf(token.start) };
  });
}

const slotted = (text) => text.replace(/\{\w*\}/g, "{}");
const englishKeys = new Set(Object.keys(en).map(slotted));

test("every t() and k() key in frontend/src has an English entry, with placeholders instead of interpolation", () => {
  const problems = [];
  for (const file of frontendFiles) {
    for (const token of scan(read(file))) {
      if (!token.keyed) continue;
      if (token.type === "template" && token.slots) problems.push(`${file}:${token.line} interpolates its key: use {name} placeholders`);
      else if (!Object.hasOwn(en, token.text)) problems.push(`${file}:${token.line} has no English entry: ${JSON.stringify(token.text)}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("every Korean message the server or the shared helpers send has an English entry", () => {
  const problems = [];
  for (const file of messageFiles) {
    const tokens = scan(read(file));
    const literal = (token) => token?.type === "string" || token?.type === "template";
    // The first token after a literal, past the tokens inside a template's slots.
    const after = (token) => tokens.findIndex((other) => other.start >= token.end);
    let skipUntil = 0;
    tokens.forEach((token, index) => {
      if (!literal(token) || token.start < skipUntil) return;
      // Prop keys a v1 board migrates into (이름, 메모) are data, not messages.
      if (tokens[index - 1]?.type === "code" && /key:\s*$/.test(tokens[index - 1].text)) return;
      // A message split over `"…" + "…"` is one key.
      let text = token.text;
      let last = token;
      for (let next = after(last); tokens[next]?.type === "code" && /^\s*\+\s*$/.test(tokens[next].text) &&
        literal(tokens[next + 1]); next = after(last)) {
        last = tokens[next + 1];
        text += last.text;
      }
      skipUntil = last.end;
      if (hangul.test(text) && !englishKeys.has(slotted(text))) {
        problems.push(`${file}:${token.line} has no English entry: ${JSON.stringify(text)}`);
      }
    });
  }
  assert.deepEqual(problems, []);
});

test("no Korean is left in frontend/src outside t() and k() keys, i18n.js, the Korean example and the allowlist", () => {
  const problems = [];
  for (const file of frontendFiles) {
    const src = read(file);
    const regions = allowedRegions.filter((region) => region.file === file).map(({ from, to }) => {
      const start = src.indexOf(from);
      assert.ok(start >= 0, `${file}: allowed region ${from} not found`);
      return [start, src.indexOf(to, start) + to.length];
    });
    for (const token of scan(src)) {
      if (token.keyed && token.type === "string") continue;
      if (!hangul.test(token.text)) continue;
      if (regions.some(([start, end]) => token.start >= start && token.start < end)) continue;
      if (allowlist.some((entry) => entry.file === file && entry.text === token.text)) continue;
      const line = token.line + (token.type === "code" ? token.text.slice(0, token.text.search(hangul)).split("\n").length - 1 : 0);
      problems.push(`${file}:${line} ${token.type} outside t(): ${JSON.stringify(token.text.trim().slice(0, 80))}`);
    }
  }
  assert.deepEqual(problems, []);
});
