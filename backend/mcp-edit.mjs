// What the MCP tools read and write (FCV-021), as pure functions over a validated v2 board.
// `applyChanges` runs an edit_canvas call: every change goes through the shared/board-graph.js helpers,
// in a fixed order, and the first failing one throws `invalid_change` naming its path, so nothing is written.
import {
  addContainer, addEdge, addNode, newId, outline, placeInContainer, propsError, releaseFromContainer,
  removeElements, setEnd, setStart, updateContent,
} from "../shared/board-graph.js";

export class ChangeError extends Error {
  constructor(path, message) {
    super(`${path}: ${message}`);
    this.status = 400;
    this.code = "invalid_change";
    this.path = path;
  }
}

const fail = (path, message) => { throw new ChangeError(path, message); };

// The board as the AI reads it: content only, no layout, viewport or decorations.
export function readView(board) {
  const containerOf = new Map(board.containers.flatMap((container) => container.nodes.map((id) => [id, container.id])));
  const typed = (element) => element.type === undefined ? {} : { type: element.type };
  return {
    start: board.start,
    ends: board.ends,
    nodes: board.nodes.map((node) => ({
      id: node.id, title: node.title, ...typed(node), body: node.body, props: node.props,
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
    board = updateContent(board, node(change.id, `${path}.id`), contentFields(change, path, ["title", "body"]));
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
  return { board, created };
}
