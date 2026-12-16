// Pure helpers for board format v2 (FCV-017): playback and edits that return a new board.
// No React or DOM imports, so `node --test` can load this file.

// randomUUID exists only in secure contexts, so the UI opened by a private-network name over
// plain HTTP (FCV-028) builds the same v4 UUID from getRandomValues, which works everywhere.
export function newId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// A container's frame around its nodes, shared with the canvas so released nodes land where they were drawn.
export const containerHeader = 56;
export const containerPropRow = 20;
export const containerPadding = 12;
export const stackGap = 12;
export const defaultNodeHeight = 165;

// The height of a container's title row and up to four prop rows, above its nodes.
export const containerTop = (container) => containerHeader + containerPropRow * Math.min(container.props?.length ?? 0, 4);

// Nodes sit freely in a container (FCV-053): a contained node's layout `dx`, `dy` place it from the container's
// anchor (its layout x, y) moved in by the padding and the header. A node saved before that has neither and
// stays where the old column stacked it, at the container's stored width; validateBoard writes that place down.
// Each child's offset from the anchor and width, in `container.nodes` order.
export function childFrames(board, container) {
  const top = containerTop(container);
  const stackedWidth = (board.layout[container.id]?.width ?? containerWidth) - containerPadding * 2;
  let stacked = top;
  return container.nodes.map((nodeId) => {
    const at = board.layout[nodeId] ?? {};
    const height = at.height ?? defaultNodeHeight;
    const frame = at.dx !== undefined && at.dy !== undefined
      ? { x: containerPadding + at.dx, y: top + at.dy, width: at.width ?? nodeSize[0], height }
      : { x: containerPadding, y: stacked, width: stackedWidth, height };
    stacked += height + stackGap;
    return frame;
  });
}

export function childOffsets(board, container) {
  return childFrames(board, container).map(({ x, y }) => ({ x, y }));
}

export const nodeSize = [244, defaultNodeHeight];

// What may be typed or written over MCP (FCV-044): short labels, and a body that still reads on a card;
// a longer text goes over several nodes. validateBoard keeps its wider caps, so older boards still load.
export const textLimits = { title: 50, type: 50, propKey: 50, body: 3000 };

// A node's title and body font sizes in pixels (FCV-048): its own `titleSize` and `bodySize` when set, else
// both scaled from its older single `fontSize` (default 18) exactly as before.
export function nodeTextSizes(look = {}) {
  const base = look.fontSize ?? 18;
  return {
    title: look.titleSize ?? Math.round(base * 25 / 18),
    body: look.bodySize ?? Math.max(9, Math.round(base * 14 / 18)),
  };
}
export const containerWidth = nodeSize[0] + containerPadding * 2;
// Room for the "drop nodes here" hint in an empty container.
export const emptyContainerBody = 72;

export function containerOf(board, nodeId) {
  return board.containers.find((container) => container.nodes.includes(nodeId)) ?? null;
}

// A container sizes itself to its nodes (FCV-053): its frame, from its anchor, wraps them in the padding below
// the header, wherever they were moved; an empty one keeps its stored width. `x` and `y` are the frame's offset
// from the anchor, which is not 0 once a node was moved above or left of where the others start.
export function containerBox(board, container) {
  const top = containerTop(container);
  if (!container.nodes.length) {
    return { x: 0, y: 0, width: board.layout[container.id]?.width ?? containerWidth, height: top + emptyContainerBody };
  }
  const frames = childFrames(board, container);
  const left = Math.min(...frames.map((frame) => frame.x)) - containerPadding;
  const above = Math.min(...frames.map((frame) => frame.y)) - top;
  const right = Math.max(...frames.map((frame) => frame.x + frame.width)) + containerPadding;
  const bottom = Math.max(...frames.map((frame) => frame.y + frame.height)) + containerPadding;
  return { x: left, y: above, width: right - left, height: bottom - above };
}

export function containerSize(board, container) {
  const { width, height } = containerBox(board, container);
  return { width, height };
}

// Absolute frame of a node or container in canvas pixels (x right, y down); null when it has no position yet.
// A contained node is placed from its container's anchor, whatever its own x and y still hold.
export function elementFrame(board, id) {
  const container = board.containers.find((item) => item.id === id);
  if (container) {
    const at = board.layout[id];
    if (at?.x === undefined || at?.y === undefined) return null;
    const box = containerBox(board, container);
    return { x: at.x + box.x, y: at.y + box.y, width: box.width, height: box.height };
  }
  if (board.nodes.some((node) => node.id === id)) {
    const parent = containerOf(board, id);
    const height = board.layout[id]?.height ?? nodeSize[1];
    if (parent) {
      const anchor = board.layout[parent.id];
      if (anchor?.x === undefined || anchor?.y === undefined) return null;
      const frame = childFrames(board, parent)[parent.nodes.indexOf(id)];
      return { ...frame, x: anchor.x + frame.x, y: anchor.y + frame.y };
    }
    const at = board.layout[id];
    if (at?.x === undefined || at?.y === undefined) return null;
    return { x: at.x, y: at.y, width: at.width ?? nodeSize[0], height };
  }
  return null;
}

// Undirected edges are relations (친구, 복선), not story choices, so playback follows only directed ones.
function outgoing(board, elementId, skipEdgeId) {
  return board.edges.flatMap((edge) => {
    if (edge.id === skipEdgeId || edge.directed === false) return [];
    return edge.from === elementId ? [{ edge, other: edge.to }] : [];
  });
}

// Node ids an edge reaching `elementId` leads to; empty containers pass on through their own edges.
function resolve(board, elementId, arrivedBy, visited) {
  if (board.nodes.some((node) => node.id === elementId)) return [elementId];
  const container = board.containers.find((item) => item.id === elementId);
  if (!container) return [];
  if (container.nodes.length) return [container.nodes[0]];
  if (visited.has(elementId)) return [];
  const next = new Set(visited).add(elementId);
  return outgoing(board, elementId, arrivedBy).flatMap(({ edge, other }) => resolve(board, other, edge.id, next));
}

function choicesFrom(board, elementId) {
  return outgoing(board, elementId).flatMap(({ edge, other }) =>
    resolve(board, other, edge.id, new Set([elementId])).map((target) => ({
      label: edge.title || board.nodes.find((node) => node.id === target)?.title || "다음",
      target,
      edgeId: edge.id,
    })));
}

export function nextChoices(board, nodeId) {
  if (!board.nodes.some((node) => node.id === nodeId)) return [];
  const choices = choicesFrom(board, nodeId);
  const container = board.containers.find((item) => item.nodes.includes(nodeId));
  if (!container) return choices;
  const index = container.nodes.indexOf(nodeId);
  if (index < container.nodes.length - 1) return [...choices, { label: "다음", target: container.nodes[index + 1] }];
  return [...choices, ...choicesFrom(board, container.id)];
}

// The 흐름 outline (FCV-019): free nodes and containers as units, a container listing its children in order.
// Breadth-first from `start` along directed edges (a container is left by its own and its children's edges),
// then the units not reached by layout x, then y, then those without a position in board order.
export function outline(board) {
  const unitOf = new Map(board.nodes.map((node) => [node.id, node.id]));
  for (const container of board.containers) {
    unitOf.set(container.id, container.id);
    for (const nodeId of container.nodes) unitOf.set(nodeId, container.id);
  }
  const units = [
    ...board.nodes.filter((node) => unitOf.get(node.id) === node.id).map((node) => ({ kind: "node", id: node.id })),
    // A container's nodes read top to bottom, then left to right, as they are placed in it (FCV-053).
    ...board.containers.map((container) => {
      const frames = childFrames(board, container);
      const at = new Map(container.nodes.map((nodeId, index) => [nodeId, frames[index]]));
      const children = container.nodes.toSorted((a, b) => at.get(a).y - at.get(b).y || at.get(a).x - at.get(b).x);
      return { kind: "container", id: container.id, children };
    }),
  ];
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const order = [];
  const seen = new Set();
  const first = unitOf.get(board.start);
  const queue = first ? [first] : [];
  if (first) seen.add(first);
  while (queue.length) {
    const unit = byId.get(queue.shift());
    order.push(unit);
    const members = new Set([unit.id, ...(unit.children ?? [])]);
    for (const edge of board.edges) {
      if (edge.directed === false || !members.has(edge.from)) continue;
      const next = unitOf.get(edge.to);
      if (next && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  const rest = units.filter((unit) => !seen.has(unit.id));
  const frames = new Map(rest.map((unit) => [unit.id, elementFrame(board, unit.id)]));
  const placed = (unit) => frames.get(unit.id) !== null;
  const positioned = rest.filter(placed).toSorted((a, b) =>
    frames.get(a.id).x - frames.get(b.id).x || frames.get(a.id).y - frames.get(b.id).y);
  return [...order, ...positioned, ...rest.filter((unit) => !placed(unit))];
}

export function usedFiles(board) {
  const used = new Set(board.nodes.map((node) => node.image));
  return Object.fromEntries(Object.entries(board.files).filter(([fileId]) => used.has(fileId)));
}

// Every image ref of a validated v2 board: its nodes' `image`.
export function imageRefs(board) {
  return [...new Set(board.nodes.map((node) => node.image).filter((ref) => ref !== undefined))];
}

// Rewrites image refs by `mapping` (inline file key -> store id) and drops the mapped inline files (FCV-023).
export function withFileRefs(board, mapping) {
  const mapped = (value) => value !== undefined && Object.hasOwn(mapping, value);
  return {
    ...board,
    nodes: board.nodes.map((node) => mapped(node.image) ? { ...node, image: mapping[node.image] } : node),
    files: Object.fromEntries(Object.entries(board.files).filter(([key]) => !Object.hasOwn(mapping, key))),
  };
}

export function removeElements(board, ids) {
  const removed = new Set(ids);
  const layout = { ...board.layout };
  for (const container of board.containers) {
    if (!removed.has(container.id)) continue;
    for (const nodeId of container.nodes) {
      if (removed.has(nodeId)) continue;
      const free = freeLayout(board, nodeId);
      if (Object.keys(free).length) layout[nodeId] = free;
      else delete layout[nodeId];
    }
  }
  const touches = (element) => removed.has(element.from) || removed.has(element.to);
  for (const edge of board.edges) if (touches(edge)) removed.add(edge.id);
  for (const key of removed) delete layout[key];
  const next = {
    ...board,
    nodes: board.nodes.filter((node) => !removed.has(node.id)),
    containers: board.containers.filter((container) => !removed.has(container.id))
      .map((container) => ({ ...container, nodes: container.nodes.filter((nodeId) => !removed.has(nodeId)) })),
    edges: board.edges.filter((edge) => !removed.has(edge.id)),
    start: removed.has(board.start) ? null : board.start,
    ends: board.ends.filter((nodeId) => !removed.has(nodeId)),
    layout,
  };
  return { ...next, files: usedFiles(next) };
}

const hasNode = (board, nodeId) => board.nodes.some((node) => node.id === nodeId);
const withoutNode = (containers, nodeIds) =>
  containers.map((container) => ({ ...container, nodes: container.nodes.filter((nodeId) => !nodeIds.includes(nodeId)) }));

// A node's layout as a free node where it is drawn now, without its container offset; one still stacked as
// before FCV-053 also takes the width it was drawn at.
function freeLayout(board, nodeId) {
  const { dx, dy, ...layout } = board.layout[nodeId] ?? {};
  const frame = elementFrame(board, nodeId);
  if (!frame) return layout;
  const stacked = (dx === undefined || dy === undefined) && containerOf(board, nodeId);
  return { ...(stacked ? drawnWidth(layout, frame.width) : layout), x: frame.x, y: frame.y };
}

// A layout entry with `width` set only where the node's own width (or the default) is not the one drawn.
const drawnWidth = (layout, width) => (layout.width ?? nodeSize[0]) === width ? layout : { ...layout, width };

// Puts a node into a container (FCV-053): with `at`, the canvas point its top-left goes to; else below the
// container's lowest node, level with its leftmost one. `index` is only its place in `container.nodes`, which
// no longer orders anything on the canvas. A node from another container keeps its drawn width.
export function placeInContainer(board, nodeId, containerId, index, at) {
  const target = board.containers.find((container) => container.id === containerId);
  if (!hasNode(board, nodeId) || !target) return board;
  const own = containerOf(board, nodeId) ? freeLayout(board, nodeId) : { ...board.layout[nodeId] };
  const others = { ...target, nodes: target.nodes.filter((id) => id !== nodeId) };
  const anchor = board.layout[containerId] ?? {};
  let dx;
  let dy;
  if (at && anchor.x !== undefined && anchor.y !== undefined) {
    dx = at.x - anchor.x - containerPadding;
    dy = at.y - anchor.y - containerTop(target);
  } else if (others.nodes.length) {
    const frames = childFrames(board, others);
    dx = Math.min(...frames.map((frame) => frame.x)) - containerPadding;
    dy = Math.max(...frames.map((frame) => frame.y + frame.height)) + stackGap - containerTop(target);
  } else {
    dx = 0;
    dy = 0;
  }
  const { x, y, ...rest } = own;
  return {
    ...board,
    containers: withoutNode(board.containers, [nodeId]).map((container) => {
      if (container.id !== containerId) return container;
      const place = Math.min(Math.max(Math.trunc(index) || 0, 0), container.nodes.length);
      return { ...container, nodes: container.nodes.toSpliced(place, 0, nodeId) };
    }),
    layout: { ...board.layout, [nodeId]: { ...rest, dx: Math.round(dx), dy: Math.round(dy) } },
  };
}

export function releaseFromContainer(board, nodeId, { x, y }) {
  if (!hasNode(board, nodeId)) return board;
  return {
    ...board,
    containers: withoutNode(board.containers, [nodeId]),
    layout: { ...board.layout, [nodeId]: { ...freeLayout(board, nodeId), x, y } },
  };
}

// Writes down where each contained node of an older board is drawn (FCV-053), so moving one never shifts
// another; validateBoard runs it on every board it returns.
export function freeContainedNodes(board) {
  let layout = board.layout;
  for (const container of board.containers) {
    const frames = childFrames(board, container);
    container.nodes.forEach((nodeId, index) => {
      const at = layout[nodeId] ?? {};
      if (at.dx !== undefined && at.dy !== undefined) return;
      const top = containerTop(container);
      layout = { ...layout, [nodeId]: { ...drawnWidth(at, frames[index].width), dx: frames[index].x - containerPadding, dy: frames[index].y - top } };
    });
  }
  return layout === board.layout ? board : { ...board, layout };
}

// `container` holds the new container's fields (id, title, type, props); missing ones get defaults.
// It is placed at the top-left of the grouped nodes when they have positions.
export function groupNodes(board, nodeIds, container = {}) {
  const ids = [...new Set(nodeIds)].filter((nodeId) => hasNode(board, nodeId));
  const created = { id: newId(), title: "", props: [], ...container, nodes: [] };
  const taken = [...board.nodes, ...board.containers, ...board.edges].some((element) => element.id === created.id);
  if (!ids.length || taken) return board;
  const frames = new Map(ids.map((nodeId) => [nodeId, elementFrame(board, nodeId)]));
  const value = (nodeId, coordinate) => frames.get(nodeId)?.[coordinate] ?? Infinity;
  const order = ids.toSorted((a, b) => value(a, "y") - value(b, "y") || value(a, "x") - value(b, "x"));
  const placed = order.filter((nodeId) => frames.get(nodeId));
  // The nodes keep where they are drawn; the container goes around them (FCV-053).
  let next = { ...board, containers: [...withoutNode(board.containers, ids), created], layout: { ...board.layout } };
  for (const nodeId of ids) if (containerOf(board, nodeId)) next.layout[nodeId] = freeLayout(board, nodeId);
  if (placed.length) {
    const left = Math.min(...placed.map((nodeId) => frames.get(nodeId).x));
    const above = Math.min(...placed.map((nodeId) => frames.get(nodeId).y));
    next.layout[created.id] = { x: left - containerPadding, y: above - containerTop(created) };
  }
  for (const nodeId of order) next = placeInContainer(next, nodeId, created.id, Infinity, frames.get(nodeId) ?? undefined);
  return next;
}

// Adds a node or an empty container without a layout entry; the client places it (placeMissing).
// Returns the board unchanged when the id is taken.
export function addNode(board, node) {
  if (elementTaken(board, node.id)) return board;
  return { ...board, nodes: [...board.nodes, { title: "", body: "", props: [], ...node }] };
}

export function addContainer(board, container) {
  if (elementTaken(board, container.id)) return board;
  return { ...board, containers: [...board.containers, { title: "", props: [], ...container, nodes: [] }] };
}

// Sets geometry fields (x, y, width, height) in an element's layout entry and keeps the rest of it (FCV-039).
export function setGeometry(board, id, fields) {
  return { ...board, layout: { ...board.layout, [id]: { ...board.layout[id], ...fields } } };
}

// Sets an element's frame from absolute canvas x, y, width and height, as it is drawn (FCV-053): a contained
// node's x and y become its offset in its container, and a container's its anchor under the frame's top-left.
// A contained node takes no x or y while its container has no position.
export function setFrame(board, id, { x, y, ...size }) {
  const parent = containerOf(board, id);
  const fields = { ...size };
  if (parent) {
    const anchor = board.layout[parent.id] ?? {};
    if (x !== undefined && anchor.x !== undefined) fields.dx = x - anchor.x - containerPadding;
    if (y !== undefined && anchor.y !== undefined) fields.dy = y - anchor.y - containerTop(parent);
  } else {
    const container = board.containers.find((item) => item.id === id);
    const box = container ? containerBox(board, container) : { x: 0, y: 0 };
    if (x !== undefined) fields.x = x - box.x;
    if (y !== undefined) fields.y = y - box.y;
  }
  return setGeometry(board, id, fields);
}

// Sets content fields (title, body, type, props, image, directed) of a node, container or edge;
// `undefined` removes a field. Layout is not touched.
export function updateContent(board, id, fields) {
  const apply = (element) => {
    if (element.id !== id) return element;
    const next = { ...element, ...fields };
    for (const [key, value] of Object.entries(fields)) if (value === undefined) delete next[key];
    return next;
  };
  return { ...board, nodes: board.nodes.map(apply), containers: board.containers.map(apply), edges: board.edges.map(apply) };
}

const elementTaken = (board, id) =>
  [...board.nodes, ...board.containers, ...board.edges].some((element) => element.id === id);

export function setStart(board, nodeId) {
  if (nodeId !== null && !hasNode(board, nodeId)) return board;
  return { ...board, start: nodeId };
}

export function setEnd(board, nodeId, isEnd) {
  if (!hasNode(board, nodeId)) return board;
  const ends = board.ends.filter((end) => end !== nodeId);
  return { ...board, ends: isEnd ? [...ends, nodeId] : ends };
}

// Returns the board unchanged when the edge is refused.
export function addEdge(board, edge) {
  const { directed, ...fields } = edge;
  const created = { id: newId(), title: "", props: [], ...fields, ...(directed === false && { directed: false }) };
  const endpoint = (value) => hasNode(board, value) || board.containers.some((container) => container.id === value);
  const undirected = directed === false;
  if (
    created.from === created.to || !endpoint(created.from) || !endpoint(created.to) ||
    board.edges.some((other) => other.from === created.from && other.to === created.to && (other.directed === false) === undirected) ||
    [...board.nodes, ...board.containers, ...board.edges].some((element) => element.id === created.id)
  ) return board;
  return { ...board, edges: [...board.edges, created] };
}

// Moves an edge `delta` places among the edges that share its `from`, which sets the playback order.
export function moveEdge(board, edgeId, delta) {
  const edges = [...board.edges];
  let index = edges.findIndex((edge) => edge.id === edgeId);
  if (index < 0) return board;
  const step = Math.sign(delta);
  for (let moves = Math.abs(Math.trunc(delta)); moves > 0; moves -= 1) {
    let other = index + step;
    while (other >= 0 && other < edges.length && edges[other].from !== edges[index].from) other += step;
    if (other < 0 || other >= edges.length) break;
    [edges[index], edges[other]] = [edges[other], edges[index]];
    index = other;
  }
  return { ...board, edges };
}

export function propsError(props) {
  const keys = new Set();
  for (const { key } of props) {
    const name = String(key ?? "").trim();
    if (!name) return "속성 이름을 입력하세요.";
    if (keys.has(name)) return `"${name}" 속성이 이미 있습니다.`;
    keys.add(name);
  }
  return null;
}
