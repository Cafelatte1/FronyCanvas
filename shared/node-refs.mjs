// @ref mentions in node bodies (FCV-084). A node is named by its `ref` property (letters, digits and _), and a
// body names it as `@ref` at the start of a line or right after whitespace, outside code; the name runs while
// letters, digits or _ follow, so `@부두]` and `@부두:` name 부두 but `@부두에` names 부두에. A mention links only
// to a ref written exactly so: a typo shows as broken instead of landing on a near name. One ref on two nodes is
// a duplicate, shown and reported but never refused, since copies, templates and pastes repeat props.
// `@ref [tag]` names the node `ref_tag` when the canvas has it (an expression, a pose), else `ref`.

export const refProp = "ref";
const refName = /^[\p{L}\p{N}_]+$/u;
const mention = /(^|\s)@([\p{L}\p{N}_]+)/gu;
const tagAfter = /^ \[([^\]\n]+)\]/;
const fenceLine = /^ {0,3}(`{3,}|~{3,})(.*)$/;

export const isRefName = (value) => refName.test(value);

// The node's ref as written (trimmed), or null; one that is not a single name is returned in `bad`.
export function refOf(node) {
  const prop = node.props?.find((item) => item.key.trim().toLowerCase() === refProp);
  const value = prop?.value.trim();
  if (!value) return { ref: null, bad: null };
  return isRefName(value) ? { ref: value, bad: null } : { ref: null, bad: value };
}

// ref → ids of the nodes carrying it, in board order.
export function refIndex(nodes) {
  const index = new Map();
  for (const node of nodes) {
    const { ref } = refOf(node);
    if (ref) index.set(ref, [...(index.get(ref) ?? []), node.id]);
  }
  return index;
}

// Inline code spans of a line blanked out with spaces, so offsets stay where they were.
const withoutCode = (line) => line.replace(/(`+)(?:(?!\1)[\s\S])*?\1/g, (span) => " ".repeat(span.length));

// Every mention in `body` as { ref, tag, line, start, end }: line counted from 1, start and end offsets in the body
// covering `@ref` and, when given, its ` [tag]`.
// Bodies parsed lately: a canvas changes one body a keystroke, and the others need no parsing again (FCV-091).
// Callers only read what mentionsOf returns.
const parsed = new Map();

export function mentionsOf(body) {
  const text = String(body ?? "");
  const known = parsed.get(text);
  if (known) return known;
  const found = [];
  let fence = null;
  let offset = 0;
  text.split("\n").forEach((line, index) => {
    const marker = line.replace(/\r$/, "").match(fenceLine);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
    } else if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
      fence = marker[1];
    } else {
      for (const match of withoutCode(line).matchAll(mention)) {
        const start = match.index + match[1].length;
        const after = line.slice(start + 1 + match[2].length).match(tagAfter);
        const end = start + 1 + match[2].length + (after ? after[0].length : 0);
        found.push({ ref: match[2], tag: after ? after[1].trim() : null, line: index + 1, start: offset + start, end: offset + end });
      }
    }
    offset += line.length + 1;
  });
  if (parsed.size >= 1000) parsed.clear();
  parsed.set(text, found);
  return found;
}

// What a mention links to: { ref, ids } where ref is `ref_tag` when the canvas has it, else the mention's ref;
// ids empty means broken, more than one a duplicate.
export function resolveMention(index, { ref, tag }) {
  const tagged = tag && `${ref}_${tag}`;
  const name = tagged && index.has(tagged) ? tagged : ref;
  return { ref: name, ids: index.get(name) ?? [] };
}

// Problems on a board's refs: broken mentions [{ node, line, ref }], duplicate refs [{ ref, nodes }] and
// ref properties that are not one name [{ node, ref }]; empty lists when all is well.
export function refProblems(nodes) {
  const index = refIndex(nodes);
  const broken = nodes.flatMap((node) => mentionsOf(node.body)
    .filter((item) => !resolveMention(index, item).ids.length)
    .map((item) => ({ node: node.id, line: item.line, ref: item.ref })));
  const duplicates = [...index].filter(([, ids]) => ids.length > 1).map(([ref, ids]) => ({ ref, nodes: ids }));
  const invalid = nodes.flatMap((node) => {
    const { bad } = refOf(node);
    return bad ? [{ node: node.id, ref: bad }] : [];
  });
  return { broken, duplicates, invalid };
}

// Where each node is named: node id → [{ node, line }] of the bodies naming it, in board and line order.
export function backlinks(nodes) {
  const index = refIndex(nodes);
  const links = new Map();
  for (const node of nodes) {
    for (const item of mentionsOf(node.body)) {
      for (const id of resolveMention(index, item).ids) links.set(id, [...(links.get(id) ?? []), { node: node.id, line: item.line }]);
    }
  }
  return links;
}

// The pictures a node's related nodes name (FCV-087): for each node, the nodes with a final image that the bodies
// of nodes joined to it by an undirected connection (a relation, such as a scene and its script) name, as
// [{ ref, id }] in edge then body order, each once, never the node itself. Its own body's mentions show inline
// already, and a directed connection leads the story on, so neither adds to it. A mention naming several nodes
// or none adds nothing.
export function relatedPictures(nodes, edges) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const index = refIndex(nodes);
  const pictures = new Map();
  for (const edge of edges) {
    if (edge.directed !== false) continue;
    for (const [self, other] of [[edge.from, edge.to], [edge.to, edge.from]]) {
      if (!byId.has(self) || !byId.has(other)) continue;
      const list = pictures.get(self) ?? [];
      for (const item of mentionsOf(byId.get(other).body)) {
        const { ref, ids } = resolveMention(index, item);
        if (ids.length !== 1 || ids[0] === self || !byId.get(ids[0]).image || list.some((picture) => picture.id === ids[0])) continue;
        list.push({ ref, id: ids[0] });
      }
      if (list.length) pictures.set(self, list);
    }
  }
  return pictures;
}
