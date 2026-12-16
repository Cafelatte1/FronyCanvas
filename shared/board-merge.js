// Element-level merging of concurrent edits (FCV-041). A board splits into units, one per element and field
// group, so two writers conflict only when both changed the same unit since the board they started from:
//   node:<id>, container:<id>, edge:<id>   the element exists
//   node:<id>:<field>, …                   one content field each (title, body, type, props, image, from, to, …)
//   container:<id>:nodes                   which nodes it holds, in order
//   layout:<id>:geometry                   x, y, width, height, dx, dy in a container, and a pending fit
//   layout:<id>:style                      every other layout field (colours, fonts, …)
//   parent:<id>                            the container holding a node: derived from the containers, never applied
//   start, end:<id>                        the start node, and each end node
// The order of the edges leaving one element is merged apart from the units, as a reorder (`choices:<id>`
// when both sides reordered the same element's edges), so neither side's order is lost.
// The viewport, `files` and legacy decorations are no units: the tab keeps its own viewport, and stored boards
// hold no inline files or decorations once validated. Pure, so the server and the editor share it.
import { validateBoard } from "./board.mjs";

const kinds = { node: "nodes", container: "containers", edge: "edges" };
const geometry = new Set(["x", "y", "width", "height", "dx", "dy", "fit"]);

// Boards share unchanged element objects between versions, so their units are worked out once per object.
const cache = new WeakMap();
function elementUnits(kind, element) {
  let units = cache.get(element);
  if (!units) {
    units = [[`${kind}:${element.id}`, "1"]];
    for (const [field, value] of Object.entries(element)) {
      if (field !== "id" && value !== undefined) units.push([`${kind}:${element.id}:${field}`, JSON.stringify(value)]);
    }
    cache.set(element, units);
  }
  return units;
}

const layoutCache = new WeakMap();
function layoutUnits(id, entry) {
  let units = layoutCache.get(entry)?.[id];
  if (!units) {
    const parts = { geometry: {}, style: {} };
    for (const [field, value] of Object.entries(entry)) {
      if (value !== undefined) parts[geometry.has(field) ? "geometry" : "style"][field] = value;
    }
    units = Object.entries(parts).filter(([, part]) => Object.keys(part).length)
      .map(([name, part]) => [`layout:${id}:${name}`, JSON.stringify(part)]);
    layoutCache.set(entry, { ...layoutCache.get(entry), [id]: units });
  }
  return units;
}

// Every unit of a validated v2 board, as unit key → JSON text of its value.
export function boardUnits(board) {
  const units = new Map();
  for (const [kind, list] of Object.entries(kinds)) {
    for (const element of board[list]) for (const [key, value] of elementUnits(kind, element)) units.set(key, value);
  }
  for (const container of board.containers) {
    for (const id of container.nodes) units.set(`parent:${id}`, JSON.stringify(container.id));
  }
  for (const [id, entry] of Object.entries(board.layout)) for (const [key, value] of layoutUnits(id, entry)) units.set(key, value);
  if (board.start !== null) units.set("start", JSON.stringify(board.start));
  for (const id of board.ends) units.set(`end:${id}`, "1");
  return units;
}

// Keys whose value differs between two unit maps, a unit missing on one side included.
export function changedUnits(before, after) {
  const keys = [];
  for (const [key, value] of before) if (after.get(key) !== value) keys.push(key);
  for (const key of after.keys()) if (!before.has(key)) keys.push(key);
  return keys;
}

// A unit key as the element it belongs to and the part of it: { id, part }, part being `exists`, a field name,
// `nodes`, `geometry`, `style`, `container`, `start` or `end`.
export function describeUnit(key) {
  const [kind, id, field] = key.split(":");
  if (kind === "start") return { id: null, part: "start" };
  if (kind === "end") return { id, part: "end" };
  if (kind === "parent") return { id, part: "container" };
  if (kind === "layout") return { id, part: field };
  if (kind === "choices") return { id, part: "choices" };
  return { id, part: field ?? "exists" };
}

// The element a unit key belongs to, for locks: a node's own fields, its layout and its container.
export const unitElement = (key) => key.split(":")[1] ?? null;

// Copies the units named by `keys` from `source` onto `target`: elements added or removed first, then their
// fields, layout, start and ends. New elements go after the ones `target` has, in `source` order.
function copyUnits(target, source, keys) {
  const split = keys.map((key) => key.split(":"));
  const lists = {};
  const from = {};
  for (const [kind, list] of Object.entries(kinds)) {
    lists[kind] = new Map(target[list].map((element) => [element.id, element]));
    from[kind] = new Map(source[list].map((element) => [element.id, element]));
  }
  for (const [kind, id, field] of split) {
    if (!(kind in kinds) || field !== undefined) continue;
    if (from[kind].has(id)) lists[kind].set(id, lists[kind].get(id) ?? { id });
    else lists[kind].delete(id);
  }
  const layout = { ...target.layout };
  let start = target.start;
  const ends = new Set(target.ends);
  for (const [kind, id, field] of split) {
    if (kind in kinds && field !== undefined) {
      const element = lists[kind].get(id);
      if (!element) continue;
      const value = from[kind].get(id)?.[field];
      const next = { ...element };
      if (value === undefined) delete next[field];
      else next[field] = value;
      lists[kind].set(id, next);
    } else if (kind === "layout") {
      const entry = { ...layout[id] };
      const given = source.layout[id] ?? {};
      for (const name of new Set([...Object.keys(entry), ...Object.keys(given)])) {
        if (geometry.has(name) !== (field === "geometry")) continue;
        if (given[name] === undefined) delete entry[name];
        else entry[name] = given[name];
      }
      if (Object.keys(entry).length) layout[id] = entry;
      else delete layout[id];
    } else if (kind === "start") {
      start = source.start;
    } else if (kind === "end") {
      if (source.ends.includes(id)) ends.add(id);
      else ends.delete(id);
    }
  }
  const board = { ...target, layout, start, ends: [...ends] };
  for (const [kind, list] of Object.entries(kinds)) board[list] = [...lists[kind].values()];
  return board;
}

// Each element's outgoing edge ids, in board order.
function choiceOrders(board) {
  const orders = new Map();
  for (const edge of board.edges) {
    if (!orders.has(edge.from)) orders.set(edge.from, []);
    orders.get(edge.from).push(edge.id);
  }
  return orders;
}

// Whether `after` puts the edges it shares with `before` in another order; additions and removals are none.
function reordered(before = [], after = []) {
  const shared = new Set(before.filter((id) => after.includes(id)));
  const order = (list) => list.filter((id) => shared.has(id)).join(" ");
  return order(before) !== order(after);
}

// Puts the edges leaving `from` in `order` within the places they already hold; others keep theirs, last.
function applyOrder(board, from, order) {
  const places = [];
  board.edges.forEach((edge, index) => { if (edge.from === from) places.push(index); });
  const rank = new Map(order.map((id, index) => [id, index]));
  const sorted = places.map((index) => board.edges[index])
    .sort((one, two) => (rank.get(one.id) ?? Infinity) - (rank.get(two.id) ?? Infinity));
  const edges = [...board.edges];
  places.forEach((place, index) => { edges[place] = sorted[index]; });
  return { ...board, edges };
}

// Three-way merge onto `theirs` of what `mine` changed since `base`, all three validated v2 boards. Built once
// per base and theirs, then applied to any number of local boards (the open one and its undo steps).
// Answers { board, changed, conflicts: [] }, `changed` when the board differs from `theirs` in more than the
// viewport, or { board: null, conflicts: [unit keys] } when both sides changed a unit differently, or [""]
// when the combination is no valid board (a node put in two containers, an edge to a node the other side
// removed). The merged board keeps `mine`'s viewport and inline files.
export function mergeOnto(base, theirs) {
  const was = boardUnits(base);
  const others = boardUnits(theirs);
  const baseOrders = choiceOrders(base);
  const theirOrders = choiceOrders(theirs);
  return (mine) => {
    const ours = boardUnits(mine);
    const take = [];
    const conflicts = [];
    for (const key of changedUnits(was, ours)) {
      if (ours.get(key) === others.get(key)) continue;
      if (others.get(key) !== was.get(key)) conflicts.push(key);
      else if (!key.startsWith("parent:")) take.push(key);
    }
    const reorders = [];
    for (const [from, order] of choiceOrders(mine)) {
      if (!reordered(baseOrders.get(from), order)) continue;
      if (reordered(baseOrders.get(from), theirOrders.get(from)) && reordered(theirOrders.get(from), order)) conflicts.push(`choices:${from}`);
      else reorders.push([from, order]);
    }
    if (conflicts.length) return { board: null, conflicts };
    let merged = copyUnits(theirs, mine, take);
    for (const [from, order] of reorders) merged = applyOrder(merged, from, order);
    let board;
    try {
      board = validateBoard({ ...merged, viewport: mine.viewport, files: { ...theirs.files, ...mine.files } });
    } catch {
      return { board: null, conflicts: [""] };
    }
    const orders = choiceOrders(board);
    const changed = changedUnits(others, boardUnits(board)).length > 0 ||
      [...orders].some(([from, order]) => (theirOrders.get(from) ?? []).join(" ") !== order.join(" "));
    return { board, changed, conflicts: [] };
  };
}
