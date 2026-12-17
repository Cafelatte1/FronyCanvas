// A node body's Markdown sections (FCV-082): ATX headings (`#` to `######` and a space) outside fenced code, each
// section running from its heading line to the next heading of the same or a higher level, so a `##` section keeps
// its `###` parts. Headings are matched by their text alone, trimmed, with case and level ignored.

const fenceLine = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const headingLine = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;

// The name a heading is matched by: its text without leading #s, spaces folded, in lower case.
export const headingKey = (text) => String(text ?? "").replace(/^\s*#+\s*/, "").trim().replace(/\s+/g, " ").toLowerCase();

// Every heading of `body` as { level, text, line } (line counted from 1), and the body's lines as stored.
export function headingsOf(body) {
  const lines = String(body ?? "").split("\n");
  const headings = [];
  let fence = null;
  lines.forEach((raw, index) => {
    const line = raw.replace(/\r$/, "");
    const marker = line.match(fenceLine);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      return;
    }
    if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
      fence = marker[1];
      return;
    }
    const heading = line.match(headingLine);
    if (heading && heading[2].trim()) headings.push({ level: heading[1].length, text: heading[2].trim(), line: index + 1 });
  });
  return { lines, headings };
}

// The sections of `body` whose heading is one of `keys` (a Set of headingKey values), in body order, each as
// { heading, line, text } where text is the body's own text from the heading line to the section's end, so any
// piece of it can be an edit's old_text. A wanted section inside one already given is not given again.
export function sectionsOf(body, keys) {
  const { lines, headings } = headingsOf(body);
  const sections = [];
  let coveredTo = 0;
  headings.forEach((heading, index) => {
    if (heading.line <= coveredTo || !keys.has(headingKey(heading.text))) return;
    const next = headings.slice(index + 1).find((other) => other.level <= heading.level);
    let end = next ? next.line - 1 : lines.length;
    while (end > heading.line && !lines[end - 1].trim()) end -= 1;
    sections.push({ heading: `${"#".repeat(heading.level)} ${heading.text}`, line: heading.line, text: lines.slice(heading.line - 1, end).join("\n") });
    coveredTo = end;
  });
  return sections;
}

// How many nodes carry each heading, most first, as [{ heading, nodes }] with the heading as first written.
export function headingTally(nodes) {
  const tally = new Map();
  for (const node of nodes) {
    const seen = new Set();
    for (const heading of headingsOf(node.body).headings) {
      const key = headingKey(heading.text);
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = tally.get(key) ?? { heading: `${"#".repeat(heading.level)} ${heading.text}`, nodes: 0 };
      entry.nodes += 1;
      tally.set(key, entry);
    }
  }
  return [...tally.values()].sort((a, b) => b.nodes - a.nodes);
}

// The heading a body line sits under (the nearest one above it), as written, or null.
export function sectionOfLine(headings, line) {
  const above = headings.filter((heading) => heading.line <= line).at(-1);
  return above ? `${"#".repeat(above.level)} ${above.text}` : null;
}
