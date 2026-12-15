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

// Stacking inside a container, shared with the canvas so released nodes land where they were drawn.
export const containerHeader = 56;
export const containerPropRow = 20;
export const containerPadding = 12;
export const stackGap = 12;
export const defaultNodeHeight = 165;

// Offsets of each child from the container's top-left corner, in `container.nodes` order.
export function childOffsets(board, container) {
  let y = containerHeader + containerPropRow * Math.min(container.props?.length ?? 0, 4);
  return container.nodes.map((nodeId) => {
    const offset = { x: containerPadding, y };
    y += (board.layout[nodeId]?.height ?? defaultNodeHeight) + stackGap;
    return offset;
  });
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
    ...board.containers.map((container) => ({ kind: "container", id: container.id, children: [...container.nodes] })),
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
  const placed = (unit) => Number.isFinite(board.layout[unit.id]?.x) && Number.isFinite(board.layout[unit.id]?.y);
  const positioned = rest.filter(placed).toSorted((a, b) =>
    board.layout[a.id].x - board.layout[b.id].x || board.layout[a.id].y - board.layout[b.id].y);
  return [...order, ...positioned, ...rest.filter((unit) => !placed(unit))];
}

export function usedFiles(board) {
  const used = new Set([
    ...board.nodes.map((node) => node.image),
    ...board.decorations.map((decoration) => decoration.fileId),
  ]);
  return Object.fromEntries(Object.entries(board.files).filter(([fileId]) => used.has(fileId)));
}

// Every image ref of a v2 board: node `image` and decoration `fileId`.
export function imageRefs(board) {
  return [...new Set([
    ...board.nodes.map((node) => node.image),
    ...board.decorations.map((decoration) => decoration.fileId),
  ].filter((ref) => ref !== undefined))];
}

// Rewrites image refs by `mapping` (inline file key -> store id) and drops the mapped inline files (FCV-023).
export function withFileRefs(board, mapping) {
  const mapped = (value) => value !== undefined && Object.hasOwn(mapping, value);
  return {
    ...board,
    nodes: board.nodes.map((node) => mapped(node.image) ? { ...node, image: mapping[node.image] } : node),
    decorations: board.decorations.map((item) => mapped(item.fileId) ? { ...item, fileId: mapping[item.fileId] } : item),
    files: Object.fromEntries(Object.entries(board.files).filter(([key]) => !Object.hasOwn(mapping, key))),
  };
}

export function removeElements(board, ids) {
  const removed = new Set(ids);
  const layout = { ...board.layout };
  for (const container of board.containers) {
    if (!removed.has(container.id)) continue;
    const at = board.layout[container.id];
    if (at?.x === undefined || at?.y === undefined) continue;
    const offsets = childOffsets(board, container);
    container.nodes.forEach((nodeId, index) => {
      if (!removed.has(nodeId)) layout[nodeId] = { ...layout[nodeId], x: at.x + offsets[index].x, y: at.y + offsets[index].y };
    });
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
    decorations: board.decorations.filter((decoration) =>
      !removed.has(decoration.id) && !(decoration.kind === "link" && touches(decoration))),
    start: removed.has(board.start) ? null : board.start,
    ends: board.ends.filter((nodeId) => !removed.has(nodeId)),
    layout,
  };
  return { ...next, files: usedFiles(next) };
}

const hasNode = (board, nodeId) => board.nodes.some((node) => node.id === nodeId);
const withoutNode = (containers, nodeIds) =>
  containers.map((container) => ({ ...container, nodes: container.nodes.filter((nodeId) => !nodeIds.includes(nodeId)) }));

export function placeInContainer(board, nodeId, containerId, index) {
  if (!hasNode(board, nodeId) || !board.containers.some((container) => container.id === containerId)) return board;
  return {
    ...board,
    containers: withoutNode(board.containers, [nodeId]).map((container) => {
      if (container.id !== containerId) return container;
      const at = Math.min(Math.max(Math.trunc(index) || 0, 0), container.nodes.length);
      return { ...container, nodes: container.nodes.toSpliced(at, 0, nodeId) };
    }),
  };
}

export function releaseFromContainer(board, nodeId, { x, y }) {
  if (!hasNode(board, nodeId)) return board;
  return {
    ...board,
    containers: withoutNode(board.containers, [nodeId]),
    layout: { ...board.layout, [nodeId]: { ...board.layout[nodeId], x, y } },
  };
}

// `container` holds the new container's fields (id, title, type, props); missing ones get defaults.
// It is placed at the top-left of the grouped nodes when they have positions.
export function groupNodes(board, nodeIds, container = {}) {
  const ids = [...new Set(nodeIds)].filter((nodeId) => hasNode(board, nodeId));
  const created = { id: newId(), title: "", props: [], ...container, nodes: [] };
  const taken = [...board.nodes, ...board.containers, ...board.edges, ...board.decorations]
    .some((element) => element.id === created.id);
  if (!ids.length || taken) return board;
  const position = (nodeId) => board.layout[nodeId] ?? {};
  const value = (coordinate) => coordinate ?? Infinity;
  created.nodes = ids.toSorted((a, b) =>
    value(position(a).y) - value(position(b).y) || value(position(a).x) - value(position(b).x));
  const placed = ids.map(position).filter((at) => at.x !== undefined && at.y !== undefined);
  return {
    ...board,
    containers: [...withoutNode(board.containers, ids), created],
    layout: placed.length
      ? { ...board.layout, [created.id]: { x: Math.min(...placed.map((at) => at.x)), y: Math.min(...placed.map((at) => at.y)) } }
      : board.layout,
  };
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
  [...board.nodes, ...board.containers, ...board.edges, ...board.decorations].some((element) => element.id === id);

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
    [...board.nodes, ...board.containers, ...board.edges, ...board.decorations].some((element) => element.id === created.id)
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
