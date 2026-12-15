// What the MCP tools read and write (FCV-021), as pure functions over a validated v2 board.
// `applyChanges` runs an edit_canvas call: every change goes through the shared/board-graph.js helpers,
// in a fixed order, and the first failing one throws `invalid_change` (or a body edit's own code) naming its
// path, so nothing is written.
import {
  addContainer, addEdge, addNode, newId, outline, placeInContainer, propsError, releaseFromContainer,
  removeElements, setEnd, setStart, updateContent,
} from "../shared/board-graph.js";

export class ChangeError extends Error {
  constructor(path, message, code = "invalid_change") {
    super(`${path}: ${message}`);
    this.status = 400;
    this.code = code;
    this.path = path;
  }
}

const fail = (path, message, code) => { throw new ChangeError(path, message, code); };

// Body edits (FCV-037): each old_text must occur exactly once, overlaps counted, in the body as the earlier
// edits left it, so a wrong or too short old_text is refused instead of changing the wrong place. The answer
// echoes every edit with a few words around it, so the AI can check it without reading the canvas again.
const contextChars = 40;
const shownChars = 200;

function occurrences(text, part) {
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) count += 1;
  return count;
}

const shorten = (text) => text.length > shownChars ? `${text.slice(0, shownChars / 2)}…${text.slice(-shownChars / 2)}` : text;

// Up to contextChars of the same line on each side of body[start, end), cut without a marker: an AI copies
// these words into old_text, and a "…" it copied along would never match (FCV-038).
function surroundings(body, start, end) {
  const lineStart = body.lastIndexOf("\n", start - 1) + 1;
  const newline = body.indexOf("\n", end);
  const lineEnd = newline === -1 ? body.length : newline;
  return [body.slice(Math.max(lineStart, start - contextChars), start), body.slice(end, Math.min(lineEnd, end + contextChars))];
}

function editBody(body, edits, path, node, edited) {
  return edits.reduce((text, { old_text: oldText, new_text: newText }, index) => {
    const at = `${path}[${index}].old_text`;
    const count = occurrences(text, oldText);
    if (count === 0) fail(at, `not found in the body of node "${node}" as the earlier edits left it; copy the text exactly from read_canvas or find_text`, "text_not_found");
    if (count > 1) fail(at, `found ${count} times in the body of node "${node}"; add surrounding words so it occurs once`, "text_ambiguous");
    const start = text.indexOf(oldText);
    // Sliced, not String.replace, so "$&" or "$1" in new_text stays as written.
    const next = text.slice(0, start) + newText + text.slice(start + oldText.length);
    const [before, after] = surroundings(text, start, start + oldText.length);
    edited.push({ node, edit: `${path}[${index}]`, before: before + shorten(oldText) + after, after: before + shorten(newText) + after });
    return next;
  }, body);
}

// The board as the AI reads it: content only, no layout, viewport or decorations. With `bodies`, a list of node
// ids, only those nodes carry their Markdown body and the rest show its length (FCV-037).
export function readView(board, bodies) {
  const withBody = bodies && new Set(bodies);
  const containerOf = new Map(board.containers.flatMap((container) => container.nodes.map((id) => [id, container.id])));
  const typed = (element) => element.type === undefined ? {} : { type: element.type };
  return {
    start: board.start,
    ends: board.ends,
    nodes: board.nodes.map((node) => ({
      id: node.id, title: node.title, ...typed(node),
      ...(!withBody || withBody.has(node.id) ? { body: node.body } : { body_length: node.body.length }), props: node.props,
      image: node.image ?? null, container: containerOf.get(node.id) ?? null,
    })),
    containers: board.containers.map((container) => ({
      id: container.id, title: container.title, ...typed(container), props: container.props, children: container.nodes,
    })),
    edges: board.edges.map((edge) => ({
      id: edge.id, from: edge.from, to: edge.to, title: edge.title, ...typed(edge), props: edge.props,
      directed: edge.directed !== false,
    })),
    // Reading order: a free node is its id, a container { container, children }.
    outline: outline(board).map((unit) => unit.kind === "container" ? { container: unit.id, children: unit.children } : unit.id),
  };
}

export const counts = (board) => ({ nodes: board.nodes.length, containers: board.containers.length, edges: board.edges.length });

function cleanProps(props, path) {
  const cleaned = props.map((prop) => ({ key: String(prop.key ?? "").trim(), value: String(prop.value ?? "") }));
  const problem = propsError(cleaned);
  if (problem) fail(path, problem);
  return cleaned;
}

// `type: ""` clears the type; otherwise it is trimmed.
function typeField(value, path) {
  if (value === undefined) return {};
  const type = value.trim();
  if (type.length > 60) fail(path, "a type has at most 60 characters");
  return { type: type || undefined };
}

function contentFields(change, path, allowed) {
  const fields = {};
  if (allowed.includes("title") && change.title !== undefined) fields.title = change.title;
  if (allowed.includes("body") && change.body !== undefined) fields.body = change.body;
  if (change.props !== undefined) fields.props = cleanProps(change.props, `${path}.props`);
  Object.assign(fields, typeField(change.type, `${path}.type`));
  return fields;
}

const defined = (fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
const has = (list, id) => list.some((element) => element.id === id);

export function applyChanges(original, changes) {
  let board = original;
  const refs = new Map();
  const created = {};
  const edited = [];

  const define = (ref, id, path) => {
    if (ref === undefined) return;
    if (refs.has(ref)) fail(`${path}.ref`, `ref "${ref}" is already used in this call`);
    if ([...board.nodes, ...board.containers, ...board.edges].some((element) => element.id === ref)) {
      fail(`${path}.ref`, `ref "${ref}" is the id of an element on this canvas; choose another ref`);
    }
    refs.set(ref, id);
    created[ref] = id;
  };
  const resolve = (value) => refs.get(value) ?? value;
  const isNode = (id) => has(board.nodes, id);
  const isContainer = (id) => has(board.containers, id);
  const node = (value, path) => {
    const id = resolve(value);
    if (!isNode(id)) fail(path, isContainer(id) ? `"${value}" is a container, not a node` : `no node "${value}" on this canvas`);
    return id;
  };
  const container = (value, path) => {
    const id = resolve(value);
    if (!isContainer(id)) fail(path, `no container "${value}" on this canvas`);
    return id;
  };
  const endpoint = (value, path) => {
    const id = resolve(value);
    if (!isNode(id) && !isContainer(id)) fail(path, `no node or container "${value}" on this canvas`);
    return id;
  };
  const each = (name, action) => (changes[name] ?? []).forEach((change, index) => action(change, `${name}[${index}]`));

  each("add_nodes", (change, path) => {
    const id = newId();
    define(change.ref, id, path);
    board = addNode(board, defined({ id, title: change.title, body: change.body ?? "", ...contentFields(change, path, []) }));
  });
  each("update_nodes", (change, path) => {
    const id = node(change.id, `${path}.id`);
    const fields = contentFields(change, path, ["title", "body"]);
    if (change.edits !== undefined) {
      if (change.body !== undefined) fail(`${path}.edits`, "give body or edits, not both");
      fields.body = editBody(board.nodes.find((item) => item.id === id).body, change.edits, `${path}.edits`, id, edited);
    }
    board = updateContent(board, id, fields);
  });
  each("add_containers", (change, path) => {
    const id = newId();
    const children = (change.children ?? []).map((child, index) => node(child, `${path}.children[${index}]`));
    if (new Set(children).size !== children.length) fail(`${path}.children`, "a node is listed twice");
    define(change.ref, id, path);
    board = addContainer(board, defined({ id, title: change.title, ...contentFields(change, path, []) }));
    children.forEach((child, index) => { board = placeInContainer(board, child, id, index); });
  });
  each("update_containers", (change, path) => {
    board = updateContent(board, container(change.id, `${path}.id`), contentFields(change, path, ["title"]));
  });
  each("place_nodes", (change, path) => {
    const id = node(change.node, `${path}.node`);
    const target = container(change.container, `${path}.container`);
    const size = board.containers.find((item) => item.id === target).nodes.filter((child) => child !== id).length;
    board = placeInContainer(board, id, target, change.index ?? size);
  });
  each("release_nodes", (value, path) => {
    const id = node(value, path);
    if (!board.containers.some((item) => item.nodes.includes(id))) return;
    // No coordinates over MCP: the released node loses its position and the open tab places it.
    board = releaseFromContainer(board, id, {});
    const { x, y, ...rest } = board.layout[id];
    const layout = { ...board.layout };
    if (Object.keys(rest).length) layout[id] = rest;
    else delete layout[id];
    board = { ...board, layout };
  });
  each("add_edges", (change, path) => {
    const from = endpoint(change.from, `${path}.from`);
    const to = endpoint(change.to, `${path}.to`);
    if (from === to) fail(`${path}.to`, "an edge cannot join an element to itself");
    const directed = change.directed !== false;
    if (board.edges.some((edge) => edge.from === from && edge.to === to && (edge.directed !== false) === directed)) {
      fail(path, "the same edge already exists");
    }
    const id = newId();
    define(change.ref, id, path);
    board = addEdge(board, defined({ id, from, to, title: change.title ?? "", ...contentFields(change, path, []), directed }));
  });
  each("update_edges", (change, path) => {
    const id = resolve(change.id);
    if (!has(board.edges, id)) fail(`${path}.id`, `no edge "${change.id}" on this canvas`);
    const fields = contentFields(change, path, ["title"]);
    if (change.directed !== undefined) fields.directed = change.directed ? undefined : false;
    board = updateContent(board, id, fields);
  });
  if (changes.remove?.length) {
    const ids = changes.remove.map((value, index) => {
      const id = resolve(value);
      if (!isNode(id) && !isContainer(id) && !has(board.edges, id)) fail(`remove[${index}]`, `no node, container or edge "${value}" on this canvas`);
      return id;
    });
    board = removeElements(board, ids);
  }
  if (changes.start !== undefined) board = setStart(board, changes.start === null ? null : node(changes.start, "start"));
  (changes.ends?.add ?? []).forEach((value, index) => { board = setEnd(board, node(value, `ends.add[${index}]`), true); });
  (changes.ends?.remove ?? []).forEach((value, index) => { board = setEnd(board, node(value, `ends.remove[${index}]`), false); });
  return { board, created, edited };
}

// find_text (FCV-037): the exact text, letter case ignored, in node titles, bodies and props values and in
// container and edge titles and props values. One match per line that holds it, with up to contextChars of
// the line on each side and no marker where it is cut, so any piece of it is text the body holds and an
// update_nodes edit can be written from it without reading the canvas.
const lineLimit = 200;
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function findText(board, query) {
  const pattern = new RegExp(literal(query), "giu");
  const matches = [];
  let total = 0;
  let lines = 0;
  const search = (kind, element, field, value) => String(value ?? "").split(/\r?\n/).forEach((line, index) => {
    const found = [...line.matchAll(pattern)];
    if (!found.length) return;
    total += found.length;
    lines += 1;
    if (matches.length >= lineLimit) return;
    const first = found[0].index;
    const last = found.at(-1).index + found.at(-1)[0].length;
    const end = last - first > shownChars ? first + found[0][0].length : last;
    const from = Math.max(0, first - contextChars);
    const to = Math.min(line.length, end + contextChars);
    matches.push({
      kind, id: element.id, title: element.title, field, line: index + 1, count: found.length,
      text: line.slice(from, to),
    });
  });
  const searchElement = (kind, element, body) => {
    search(kind, element, "title", element.title);
    if (body) search(kind, element, "body", element.body);
    for (const prop of element.props ?? []) search(kind, element, `props.${prop.key}`, prop.value);
  };
  board.nodes.forEach((node) => searchElement("node", node, true));
  board.containers.forEach((container) => searchElement("container", container, false));
  board.edges.forEach((edge) => searchElement("edge", edge, false));
  return { total, matches, ...(lines > matches.length && { truncated: true }) };
}
