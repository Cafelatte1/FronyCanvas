// What the MCP tools read and write (FCV-021), as pure functions over a validated v2 board.
// `applyChanges` runs an edit_canvas call: every change goes through the shared/board-graph.js helpers,
// in a fixed order, and the first failing one throws `invalid_change` (or a body edit's own code) naming its
// path, so nothing is written.
import {
  addContainer, addEdge, addNode, childFrames, containerOf, containerPadding, containerSize, elementFrame, estimateHeight, newId, nodeSize,
  outline, placeInContainer, propsError, releaseFromContainer, removeElements, setEnd, setFrame, setGeometry, setStart, textLimits,
  updateContent,
} from "../shared/board-graph.js";
import { validateBoard } from "../shared/board.mjs";
import { headingKey, headingsOf, sectionOfLine, sectionsOf } from "../shared/markdown-sections.mjs";

export class ChangeError extends Error {
  constructor(path, message, code = "invalid_change") {
    super(`${path}: ${message}`);
    this.status = 400;
    this.code = code;
    this.path = path;
  }
}

const fail = (path, message, code) => { throw new ChangeError(path, message, code); };
// An id the canvas does not hold: `missing` lets the caller tell an AI's mistake from an element someone
// removed since the AI read the canvas (FCV-041).
const absent = (path, message, id) => { throw Object.assign(new ChangeError(path, message), { missing: id }); };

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

// Applies `edits` in order to `body`, each old_text exactly once in the text as the earlier ones left it, and
// pushes what each changed, with the words around it, onto `edited`; `where` names the text in messages and
// `entry` is what each edited entry carries besides (a node's id).
function editText(body, edits, path, where, edited, entry, readTool) {
  return edits.reduce((text, { old_text: oldText, new_text: newText }, index) => {
    const at = `${path}[${index}].old_text`;
    const count = occurrences(text, oldText);
    if (count === 0) fail(at, `not found in ${where} as the earlier edits left it; copy the text exactly from ${readTool}`, "text_not_found");
    if (count > 1) fail(at, `found ${count} times in ${where}; add surrounding words so it occurs once`, "text_ambiguous");
    const start = text.indexOf(oldText);
    // Sliced, not String.replace, so "$&" or "$1" in new_text stays as written.
    const next = text.slice(0, start) + newText + text.slice(start + oldText.length);
    const [before, after] = surroundings(text, start, start + oldText.length);
    edited.push({ ...entry, edit: `${path}[${index}]`, before: before + shorten(oldText) + after, after: before + shorten(newText) + after });
    return next;
  }, body);
}

function editBody(body, edits, path, node, edited) {
  return editText(body, edits, path, `the body of node "${node}"`, edited, { node }, "read_canvas or find_text");
}

// A project description changed by `edits` (FCV-067): { text, edited }.
export function editDescription(description, edits) {
  const edited = [];
  return { text: editText(description, edits, "edits", "the project description", edited, {}, "read_project"), edited };
}

// Where an element is drawn, in whole canvas pixels: x and y are null until it has a position (the app places
// it when the canvas is opened), width and height are what it will be drawn at either way (FCV-039).
function geometryView(board, id) {
  // A height asked to fit is a guess until a tab measures it (FCV-059).
  const pending = board.layout[id]?.fit ? { fit_pending: true } : {};
  const round = ({ x, y, width, height }) => ({ x: x === null ? null : Math.round(x), y: y === null ? null : Math.round(y), width: Math.round(width), height: Math.round(height), ...pending });
  const frame = elementFrame(board, id);
  if (frame) return round(frame);
  const container = board.containers.find((item) => item.id === id);
  if (container) return round({ x: null, y: null, ...containerSize(board, container) });
  const parent = containerOf(board, id);
  const width = parent ? childFrames(board, parent)[parent.nodes.indexOf(id)].width : board.layout[id]?.width ?? nodeSize[0];
  return round({ x: null, y: null, width, height: board.layout[id]?.height ?? nodeSize[1] });
}

// What of a node's body a read gives: the whole body, or with `bodies` (node ids) only those nodes' bodies and the
// rest's length (FCV-037). With `sections` (heading names) a node gives only those Markdown sections beside its
// length, never as `body`, so a part is never sent back as a whole body (FCV-082).
export function bodyView(board, bodies, sections) {
  const withBody = bodies && new Set(bodies);
  const keys = sections && new Set(sections.map(headingKey));
  return (node) => {
    if (withBody && !withBody.has(node.id)) return { body_length: node.body.length };
    if (!keys) return { body: node.body };
    const found = sectionsOf(node.body, keys);
    return found.length ? { sections: found, body_length: node.body.length } : { body_length: node.body.length };
  };
}

// The board as the AI reads it: content and each node's and container's drawn frame, no styling, viewport or
// decorations, and each node's body as `bodyView` gives it.
export function readView(board, bodies, sections) {
  const bodyOf = bodyView(board, bodies, sections);
  const parentOf = new Map(board.containers.flatMap((container) => container.nodes.map((id) => [id, container.id])));
  const typed = (element) => element.type === undefined ? {} : { type: element.type };
  return {
    start: board.start,
    ends: board.ends,
    nodes: board.nodes.map((node) => ({
      id: node.id, title: node.title, ...typed(node), ...bodyOf(node), props: node.props,
      image: node.image ?? null, container: parentOf.get(node.id) ?? null, ...geometryView(board, node.id),
    })),
    containers: board.containers.map((container) => ({
      id: container.id, title: container.title, ...typed(container), props: container.props, children: container.nodes,
      ...geometryView(board, container.id),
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
const pick = (change, keys) => defined(Object.fromEntries(keys.map((key) => [key, change[key]])));
const nodeGeometry = ["x", "y", "width", "height"];
const containerGeometry = ["x", "y", "width"];

// Pairs of free nodes and containers, or of nodes in one container (FCV-053), whose frames overlap after the
// call but did not before, at least one of them having moved, grown or appeared; units without a position are
// not checked (FCV-039).
const overlapLimit = 50;
// The frame of every placed node and container, by id.
const framesOf = (board) => new Map([...board.nodes, ...board.containers]
  .map(({ id }) => [id, elementFrame(board, id)]).filter(([, frame]) => frame));
const hit = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const same = (a, b) => a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
function newOverlaps(before, after) {
  // Free elements meet free ones; a contained node meets only the other nodes of its container.
  const groupOf = (id) => containerOf(after, id)?.id ?? "";
  const old = framesOf(before);
  const now = framesOf(after);
  const title = (id) => [...after.nodes, ...after.containers].find((element) => element.id === id).title;
  const seen = new Set();
  const found = [];
  for (const [id, frame] of now) {
    if (same(old.get(id), frame)) continue;
    for (const [other, otherFrame] of now) {
      const pair = [id, other].sort().join(" ");
      if (other === id || groupOf(other) !== groupOf(id) || seen.has(pair)) continue;
      seen.add(pair);
      if (!hit(frame, otherFrame) || (old.has(id) && old.has(other) && hit(old.get(id), old.get(other)))) continue;
      found.push({ ids: [id, other], titles: [title(id), title(other)] });
      if (found.length === overlapLimit) return found;
    }
  }
  return found;
}

// near (FCV-058): the place beside `target` on `side`, at `gap`, top edges aligned beside it and left edges
// above or below it; while something in the element's group is closer than `gap` there, the place moves on
// that way past it. Free elements meet free nodes and containers, a contained node only its container's nodes,
// as overlaps counts them.
const nearReach = 1_000_000;
function nearPlace(board, id, target, side, gap) {
  const own = geometryView(board, id);
  const group = (other) => containerOf(board, other)?.id ?? "";
  const mine = group(id);
  const obstacles = [...framesOf(board)].filter(([other]) => other !== id && group(other) === mine).map(([, frame]) => frame);
  let x = side === "right" ? target.x + target.width + gap : side === "left" ? target.x - gap - own.width : target.x;
  let y = side === "below" ? target.y + target.height + gap : side === "above" ? target.y - gap - own.height : target.y;
  for (;;) {
    const zone = { x: x - gap, y: y - gap, width: own.width + 2 * gap, height: own.height + 2 * gap };
    const blocking = obstacles.filter((frame) => hit(zone, frame));
    if (!blocking.length) return { x, y };
    if (side === "right") x = Math.max(...blocking.map((frame) => frame.x + frame.width)) + gap;
    if (side === "left") x = Math.min(...blocking.map((frame) => frame.x)) - gap - own.width;
    if (side === "below") y = Math.max(...blocking.map((frame) => frame.y + frame.height)) + gap;
    if (side === "above") y = Math.min(...blocking.map((frame) => frame.y)) - gap - own.height;
    if (Math.abs(x) > nearReach || Math.abs(y) > nearReach) return null;
  }
}

// Where each element the call created, moved or resized now is, so the AI needs no read to check (FCV-057):
// containers that grew around their nodes and nodes pushed down by a taller one count as moved, and a node
// newly asked to fit its text as resized (FCV-059).
const frameLimit = 100;
function placedFrames(before, after, created) {
  const old = framesOf(before);
  const now = framesOf(after);
  const fresh = new Set(created);
  return [...after.nodes, ...after.containers]
    .filter(({ id }) => fresh.has(id) || (now.has(id) && !same(old.get(id), now.get(id)))
      || before.layout[id]?.fit !== after.layout[id]?.fit)
    .slice(0, frameLimit)
    .map(({ id }) => ({ id, ...geometryView(after, id) }));
}

// Copies of `ids` (nodes, and containers with their nodes) from `source` into `target` (FCV-065): content,
// image, type, props and layout as they are, under new ids, with the edges among them. A node whose container
// stays behind comes out free where it was drawn. `place` is { offset: { x, y } } or { at: { x, y } } for the
// copies' top-left, else they keep their coordinates. Returns { board, ids (old → new), removable (what a move
// takes out of the source), left (edges to what stays behind), overlaps, frames }.
export function copyElements(source, ids, target, place = {}) {
  ids.forEach((id, index) => {
    if (!source.nodes.some((node) => node.id === id) && !source.containers.some((item) => item.id === id)) {
      fail(`ids[${index}]`, `no node or container "${id}" on the source canvas; read_canvas lists its ids`);
    }
  });
  const selected = new Set(ids);
  const containers = source.containers.filter(({ id }) => selected.has(id));
  const nodeIds = new Set([...source.nodes.filter(({ id }) => selected.has(id)).map(({ id }) => id), ...containers.flatMap((item) => item.nodes)]);
  const included = new Set([...nodeIds, ...containers.map(({ id }) => id)]);
  const edges = source.edges.filter(({ from, to }) => included.has(from) && included.has(to));
  const left = source.edges.filter(({ from, to }) => included.has(from) !== included.has(to))
    .map(({ id, from, to, title }) => ({ id, from, to, title }));
  const renamed = new Map([...included, ...edges.map(({ id }) => id)].map((id) => [id, newId()]));
  const inCopied = new Set(containers.flatMap((item) => item.nodes));
  const layout = {};
  for (const id of renamed.keys()) {
    let entry = source.layout[id];
    if (nodeIds.has(id) && !inCopied.has(id) && containerOf(source, id)) {
      // Out of a container that stays: free, where it was drawn.
      const frame = elementFrame(source, id);
      const { dx, dy, ...own } = entry ?? {};
      entry = frame ? { ...own, x: frame.x, y: frame.y, width: frame.width } : own;
    }
    if (entry && Object.keys(entry).length) layout[id] = entry;
  }
  // Top-level copies with a place move together.
  const top = [...included].filter((id) => !inCopied.has(id) && layout[id]?.x !== undefined && layout[id]?.y !== undefined);
  let shift = place.offset ?? { x: 0, y: 0 };
  if (place.at && top.length) {
    const frames = top.map((id) => elementFrame(source, id) ?? layout[id]);
    shift = { x: place.at.x - Math.min(...frames.map(({ x }) => x)), y: place.at.y - Math.min(...frames.map(({ y }) => y)) };
  }
  const nextLayout = { ...target.layout };
  for (const [id, entry] of Object.entries(layout)) {
    nextLayout[renamed.get(id)] = top.includes(id) ? { ...entry, x: entry.x + shift.x, y: entry.y + shift.y } : entry;
  }
  const board = validateBoard({
    ...target,
    nodes: [...target.nodes, ...source.nodes.filter(({ id }) => nodeIds.has(id)).map((node) => ({ ...node, id: renamed.get(node.id) }))],
    containers: [...target.containers, ...containers.map((item) => ({ ...item, id: renamed.get(item.id), nodes: item.nodes.map((id) => renamed.get(id)) }))],
    edges: [...target.edges, ...edges.map((edge) => ({ ...edge, id: renamed.get(edge.id), from: renamed.get(edge.from), to: renamed.get(edge.to) }))],
    layout: nextLayout,
    start: target.start ?? (target.nodes.length || !nodeIds.has(source.start) ? null : renamed.get(source.start)),
    ends: [...target.ends, ...source.ends.filter((id) => nodeIds.has(id)).map((id) => renamed.get(id))],
  });
  const made = [...renamed].filter(([id]) => included.has(id)).map(([, id]) => id);
  return {
    board, ids: Object.fromEntries(renamed), removable: [...included], left,
    overlaps: newOverlaps(target, board), frames: placedFrames(target, board, made),
  };
}

export function applyChanges(original, changes, bodyLimit = textLimits.body) {
  let board = original;
  const refs = new Map();
  const created = {};
  const edited = [];
  // Nodes whose body changed only through `edits`: those find their place by content, so they still apply
  // when someone else changed the same body since the AI read it (FCV-041).
  const anchored = new Set();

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
    if (isContainer(id)) fail(path, `"${value}" is a container, not a node`);
    if (!isNode(id)) absent(path, `no node "${value}" on this canvas`, id);
    return id;
  };
  const container = (value, path) => {
    const id = resolve(value);
    if (!isContainer(id)) absent(path, `no container "${value}" on this canvas`, id);
    return id;
  };
  const endpoint = (value, path) => {
    const id = resolve(value);
    if (!isNode(id) && !isContainer(id)) absent(path, `no node or container "${value}" on this canvas`, id);
    return id;
  };
  // Edges join nodes only (FCV-097): a container is named with the way round it.
  const edgeEnd = (value, path) => {
    const id = resolve(value);
    if (isContainer(id)) fail(path, `"${value}" is a container; edges join nodes only, so connect one of its nodes instead`);
    if (!isNode(id)) absent(path, `no node "${value}" on this canvas`, id);
    return id;
  };
  const each = (name, action) => (changes[name] ?? []).forEach((change, index) => action(change, `${name}[${index}]`));
  // Positions and sizes apply once every other change has run, to the board as the call leaves it, so a node
  // released or added in the same call can be placed (FCV-039).
  const geometry = [];
  // A node's width and height apply at once, so a container this call puts it in stacks it at its size (FCV-053).
  const place = (id, change, path, keys) => {
    const { width, height, ...fields } = pick(change, keys);
    const size = defined({ width, height });
    if (keys === nodeGeometry && Object.keys(size).length) board = setFrame(board, id, size);
    else Object.assign(fields, size);
    if (change.fit_height !== undefined) {
      if (change.height !== undefined) fail(`${path}.fit_height`, "give height or fit_height, not both");
      if (change.fit_height) {
        // A guess now, from the text at the card's width; the next open tab measures it (FCV-059).
        const guess = estimateHeight(board.nodes.find((item) => item.id === id), geometryView(board, id).width);
        board = setGeometry(setFrame(board, id, { height: guess }), id, { fit: true });
      } else if (board.layout[id]?.fit) {
        const { fit, ...rest } = board.layout[id];
        board = { ...board, layout: { ...board.layout, [id]: rest } };
      }
    }
    if (change.near !== undefined) {
      if (fields.x !== undefined || fields.y !== undefined) fail(`${path}.near`, "give near or x and y, not both");
      geometry.push({ id, path, fields, near: change.near });
    } else if (Object.keys(fields).length) geometry.push({ id, path, fields });
  };

  // An older body past the limit may still shrink; it may not grow (FCV-044).
  const checkBody = (body, was, path, id) => {
    if (body.length <= bodyLimit || body.length <= was) return;
    const whose = id ? `the body of node "${id}"` : "the body";
    fail(path, `${whose} would be ${body.length} characters, more than ${bodyLimit}; split the text over several nodes`, "text_too_long");
  };
  each("add_nodes", (change, path) => {
    checkBody(change.body ?? "", 0, `${path}.body`);
    const id = newId();
    define(change.ref, id, path);
    board = addNode(board, defined({ id, title: change.title, body: change.body ?? "", ...contentFields(change, path, []) }));
    place(id, change, path, nodeGeometry);
  });
  each("update_nodes", (change, path) => {
    const id = node(change.id, `${path}.id`);
    const fields = contentFields(change, path, ["title", "body"]);
    if (change.edits !== undefined) {
      if (change.body !== undefined) fail(`${path}.edits`, "give body or edits, not both");
      const was = board.nodes.find((item) => item.id === id).body;
      fields.body = editBody(was, change.edits, `${path}.edits`, id, edited);
      checkBody(fields.body, was.length, `${path}.edits`, id);
      anchored.add(id);
    } else if (change.body !== undefined) {
      checkBody(change.body, board.nodes.find((item) => item.id === id).body.length, `${path}.body`, id);
    }
    board = updateContent(board, id, fields);
    place(id, change, path, nodeGeometry);
  });
  each("add_containers", (change, path) => {
    const id = newId();
    const children = (change.children ?? []).map((child, index) => node(child, `${path}.children[${index}]`));
    if (new Set(children).size !== children.length) fail(`${path}.children`, "a node is listed twice");
    define(change.ref, id, path);
    board = addContainer(board, defined({ id, title: change.title, ...contentFields(change, path, []) }));
    children.forEach((child, index) => { board = placeInContainer(board, child, id, index); });
    place(id, change, path, containerGeometry);
  });
  each("update_containers", (change, path) => {
    const id = container(change.id, `${path}.id`);
    board = updateContent(board, id, contentFields(change, path, ["title"]));
    place(id, change, path, containerGeometry);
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
    // The released node loses its position, so the open tab places it, unless this call gives it x and y.
    board = releaseFromContainer(board, id, {});
    const { x, y, ...rest } = board.layout[id];
    const layout = { ...board.layout };
    if (Object.keys(rest).length) layout[id] = rest;
    else delete layout[id];
    board = { ...board, layout };
  });
  each("add_edges", (change, path) => {
    const from = edgeEnd(change.from, `${path}.from`);
    const to = edgeEnd(change.to, `${path}.to`);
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
    if (!has(board.edges, id)) absent(`${path}.id`, `no edge "${change.id}" on this canvas`, id);
    const fields = contentFields(change, path, ["title"]);
    if (change.directed !== undefined) fields.directed = change.directed ? undefined : false;
    board = updateContent(board, id, fields);
  });
  if (changes.remove?.length) {
    const ids = changes.remove.map((value, index) => {
      const id = resolve(value);
      if (!isNode(id) && !isContainer(id) && !has(board.edges, id)) absent(`remove[${index}]`, `no node, container or edge "${value}" on this canvas`, id);
      return id;
    });
    board = removeElements(board, ids);
  }
  if (changes.start !== undefined) board = setStart(board, changes.start === null ? null : node(changes.start, "start"));
  (changes.ends?.add ?? []).forEach((value, index) => { board = setEnd(board, node(value, `ends.add[${index}]`), true); });
  (changes.ends?.remove ?? []).forEach((value, index) => { board = setEnd(board, node(value, `ends.remove[${index}]`), false); });
  // Containers first, so a node given x and y lands there even when its container moves in the same call;
  // then near, in call order, so an element can sit beside one placed earlier in the call (FCV-058).
  const given = geometry.filter(({ near }) => !near);
  const containersFirst = [...given.filter(({ id }) => isContainer(id)), ...given.filter(({ id }) => isNode(id))];
  const beside = ({ id, path, fields, near }) => {
    const target = endpoint(near.of, `${path}.near.of`);
    if (target === id) fail(`${path}.near.of`, "an element cannot be placed beside itself");
    if (containerOf(board, target)?.id === id) fail(`${path}.near.of`, `"${near.of}" is in this container, which moves with it`);
    const frame = elementFrame(board, target);
    if (!frame) fail(`${path}.near.of`, `"${near.of}" has no position yet: give it x and y, or list it earlier in this call with its own near`);
    const at = nearPlace(board, id, frame, near.side, near.gap ?? 80);
    if (!at) fail(`${path}.near`, `no free place found ${near.side} of "${near.of}"`, "no_free_space");
    return { id, path, fields: { ...fields, ...at } };
  };
  // An element beside one that is itself placed with near waits for it, whatever their order in the call.
  const besides = geometry.filter(({ near }) => near);
  const ordered = [];
  while (besides.length) {
    const waiting = new Set(besides.map(({ id }) => id));
    const next = besides.findIndex(({ id, near }) => {
      const target = resolve(near.of);
      return target === id || !waiting.has(target);
    });
    if (next < 0) fail(`${besides[0].path}.near.of`, "these elements are each placed beside another of them in a loop: give one of them x and y");
    ordered.push(...besides.splice(next, 1));
  }
  const placing = [...containersFirst, ...ordered];
  for (const entry of placing) {
    const { id, path, fields } = entry.near ? beside(entry) : entry;
    const parent = isNode(id) && containerOf(board, id);
    if (parent) {
      // A node moves freely inside its container, which grows or shrinks around it (FCV-053).
      const anchor = board.layout[parent.id] ?? {};
      const { x, y } = fields;
      if ((x !== undefined || y !== undefined) && (anchor.x === undefined || anchor.y === undefined)) {
        fail(`${path}.${x !== undefined ? "x" : "y"}`, `node "${id}" is in container "${parent.id}", which has no position yet: give the container x and y, or leave the node's place to the app`);
      }
      board = setFrame(board, id, fields);
      continue;
    }
    const container = board.containers.find((item) => item.id === id);
    if (container?.nodes.length && fields.width !== undefined) {
      fail(`${path}.width`, `container "${id}" holds nodes, so it sizes itself to them: move or resize its nodes instead`);
    }
    // A container's x and y are its frame's top-left, which sits off its anchor once a node moved above or left.
    board = setFrame(board, id, fields);
    const at = board.layout[id];
    if ((fields.x !== undefined || fields.y !== undefined) && (at.x === undefined || at.y === undefined)) {
      fail(`${path}.${at.x === undefined ? "x" : "y"}`, `"${id}" has no position yet, so give x and y together`);
    }
  }
  for (const change of changes.update_nodes ?? []) if (change.body !== undefined) anchored.delete(resolve(change.id));
  const made = Object.values(created).filter((id) => isNode(id) || isContainer(id));
  return { board, created, edited, anchored, overlaps: newOverlaps(original, board), frames: placedFrames(original, board, made) };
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
  const search = (kind, element, field, value, headings) => String(value ?? "").split(/\r?\n/).forEach((line, index) => {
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
    // A body line names the Markdown heading it sits under, when there is one (FCV-082).
    const section = headings && sectionOfLine(headings, index + 1);
    matches.push({
      kind, id: element.id, title: element.title, field, line: index + 1, ...(section && { section }), count: found.length,
      text: line.slice(from, to),
    });
  });
  const searchElement = (kind, element, body) => {
    search(kind, element, "title", element.title);
    if (body) search(kind, element, "body", element.body, headingsOf(element.body).headings);
    for (const prop of element.props ?? []) search(kind, element, `props.${prop.key}`, prop.value);
  };
  board.nodes.forEach((node) => searchElement("node", node, true));
  board.containers.forEach((container) => searchElement("container", container, false));
  board.edges.forEach((edge) => searchElement("edge", edge, false));
  return { total, matches, ...(lines > matches.length && { truncated: true }) };
}

// The project's images whose name, prompt, model or the titles of the nodes using them hold every word of
// `query` (FCV-101), case ignored and both sides NFC, so a name dropped from a Mac (NFD) still matches. Images
// whose name alone holds every word come first, then the newest. `uses` maps a file id to where it is used.
export function findImages(metas, uses, query, limit = 20) {
  const fold = (text) => String(text ?? "").normalize("NFC").toLocaleLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  const found = [];
  for (const meta of words.length ? metas : []) {
    const used = uses.get(meta.id) ?? [];
    const fields = {
      name: fold(meta.original.name), prompt: fold(meta.generation?.prompt), model: fold(meta.generation?.model),
      node: used.map((use) => fold(use.node_title)).join("\n"),
    };
    const all = Object.values(fields).join("\n");
    if (!words.every((word) => all.includes(word))) continue;
    found.push({
      meta, used, named: words.every((word) => fields.name.includes(word)),
      matchedIn: Object.keys(fields).filter((key) => words.some((word) => fields[key].includes(word))),
    });
  }
  found.sort((a, b) => Number(b.named) - Number(a.named) || b.meta.stored.storedAt.localeCompare(a.meta.stored.storedAt));
  return { total: found.length, images: found.slice(0, limit) };
}
