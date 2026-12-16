// How an edge is drawn between two frames (FCV-064): which sides it leaves and enters by, and a cubic path
// between them that stays clear of the cards in between. The canvas and the SVG/PNG export both draw it, so
// a backward edge, a pair of edges both ways and an edge past a card read the same everywhere.
//
// Frames are { x, y, width, height } in canvas pixels. The sides face each other along the axis with the
// wider gap (horizontal on a near tie, as stories mostly run left to right); frames that overlap or nest,
// such as a container and its own node, leave and enter by the right. When a card other than the two ends
// lies on that path, the edge goes round instead: out of the same side of both frames and back, bulging past
// whatever blocks it, trying each way round and keeping the first that is clear.

const normals = { right: [1, 0], left: [-1, 0], bottom: [0, 1], top: [0, -1] };
const opposite = { right: "left", left: "right", bottom: "top", top: "bottom" };
// Near-ties go horizontal: a vertical gap must beat the horizontal one by this much.
const horizontalBias = 24;
// How far a detour passes outside what it goes round.
const clearance = 40;
// Edges between the same two elements sit this far apart.
export const parallelSpacing = 28;

// The middle of `side`, moved `shift` along it (down a left or right side, right along a top or bottom one),
// kept 12 px inside its corners.
function anchor(frame, side, shift = 0) {
  const vertical = side === "left" || side === "right";
  const span = vertical ? frame.height : frame.width;
  const along = Math.max(-span / 2 + 12, Math.min(span / 2 - 12, shift));
  if (vertical) return { x: side === "right" ? frame.x + frame.width : frame.x, y: frame.y + frame.height / 2 + along };
  return { x: frame.x + frame.width / 2 + along, y: side === "bottom" ? frame.y + frame.height : frame.y };
}

// The sides an edge from `from` to `to` leaves and enters by when nothing is in the way.
export function facingSides(from, to) {
  const right = to.x - (from.x + from.width);
  const left = from.x - (to.x + to.width);
  const down = to.y - (from.y + from.height);
  const up = from.y - (to.y + to.height);
  const horizontal = Math.max(right, left);
  const vertical = Math.max(down, up);
  if (horizontal > 0 && horizontal >= vertical - horizontalBias) return right >= left ? ["right", "left"] : ["left", "right"];
  if (vertical > 0) return down >= up ? ["bottom", "top"] : ["top", "bottom"];
  return null;
}

const point = (p0, p1, p2, p3, t) => {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
};

// A cubic from side to side. Facing sides bend out by half the distance between the ends; the same side of
// both bulges out past `extent`, the furthest edge (in that side's direction) of what it goes round.
function curve(from, to, [fromSide, toSide], shift, extent) {
  const start = anchor(from, fromSide, shift);
  const end = anchor(to, toSide, shift);
  const [fx, fy] = normals[fromSide];
  const [tx, ty] = normals[toSide];
  let reachFrom;
  let reachTo;
  if (fromSide === toSide) {
    // A cubic whose control points sit at d reaches about 3/4 of the way out to them.
    const out = (at) => fx ? (extent + clearance - at.x * fx) : (extent + clearance - at.y * fy);
    reachFrom = Math.max(clearance, out(start) / 0.75);
    reachTo = Math.max(clearance, out(end) / 0.75);
  } else {
    const distance = Math.abs(fx ? end.x - start.x : end.y - start.y);
    reachFrom = reachTo = Math.max(30, distance / 2);
  }
  const c1 = { x: start.x + fx * reachFrom, y: start.y + fy * reachFrom };
  const c2 = { x: end.x + tx * reachTo, y: end.y + ty * reachTo };
  return { sides: [fromSide, toSide], start, c1, c2, end };
}

// How many points sampled along the curve, its two ends left out, fall on a card in `obstacles`.
function blockedSamples({ start, c1, c2, end }, obstacles) {
  let blocked = 0;
  for (let index = 2; index <= 22; index += 1) {
    const at = point(start, c1, c2, end, index / 24);
    if (obstacles.some((frame) => at.x > frame.x - 4 && at.x < frame.x + frame.width + 4 && at.y > frame.y - 4 && at.y < frame.y + frame.height + 4)) blocked += 1;
  }
  return blocked;
}

// The furthest edge, in `side`'s direction, of the given frames.
function extentOf(frames, side) {
  const [nx, ny] = normals[side];
  return Math.max(...frames.map((frame) => nx
    ? (nx > 0 ? frame.x + frame.width : -frame.x)
    : (ny > 0 ? frame.y + frame.height : -frame.y)));
}

// The route of one edge: { sides, path (SVG d), label: { x, y }, start, end, endAngle } where endAngle is the
// direction (radians) the edge arrives in. `obstacles` are the frames of cards it should not pass behind;
// `shift` moves both ends along their sides for edges that share a pair of elements.
export function edgeRoute(from, to, obstacles = [], shift = 0) {
  const facing = facingSides(from, to);
  const ways = facing
    ? (facing[0] === "right" || facing[0] === "left" ? [facing, ["bottom", "bottom"], ["top", "top"]] : [facing, ["right", "right"], ["left", "left"]])
    : [["right", "right"], ["left", "left"], ["bottom", "bottom"], ["top", "top"]];
  let best = null;
  for (const sides of ways) {
    const extent = sides[0] === sides[1] ? extentOf([from, to, ...obstacles.filter((frame) => between(frame, from, to))], sides[0]) : 0;
    const candidate = curve(from, to, sides, shift, extent);
    const blocked = blockedSamples(candidate, obstacles);
    if (!best || blocked < best.blocked) best = { ...candidate, blocked };
    if (!blocked) break;
  }
  const { start, c1, c2, end, sides } = best;
  const mid = point(start, c1, c2, end, 0.5);
  const f = (value) => Math.round(value * 10) / 10;
  return {
    sides, start, end, label: { x: f(mid.x), y: f(mid.y) },
    path: `M ${f(start.x)} ${f(start.y)} C ${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(end.x)} ${f(end.y)}`,
    endAngle: Math.atan2(end.y - c2.y, end.x - c2.x),
  };
}

// Whether `frame` lies in the box spanned by the two ends, which a detour out of either side goes round;
// a card beyond them, further out than the ends, is left to the clear check.
function between(frame, from, to) {
  const left = Math.min(from.x, to.x);
  const right = Math.max(from.x + from.width, to.x + to.width);
  const top = Math.min(from.y, to.y);
  const bottom = Math.max(from.y + from.height, to.y + to.height);
  return frame.x < right && frame.x + frame.width > left && frame.y < bottom && frame.y + frame.height > top;
}

// Every edge's route on `board`, by edge id (null when an end has no frame), with `frameOf(id)` giving each
// element's frame as drawn: edges between the same two elements, either way, sit side by side, and an edge
// goes round every card but its own ends and the nodes of an end that is a container.
export function edgeRoutes(board, frameOf) {
  const cards = board.nodes.map((node) => ({ id: node.id, frame: frameOf(node.id) })).filter(({ frame }) => frame);
  const children = new Map(board.containers.map((container) => [container.id, container.nodes]));
  const pairs = new Map();
  const pairOf = (edge) => [edge.from, edge.to].sort().join(" ");
  for (const edge of board.edges) pairs.set(pairOf(edge), [...(pairs.get(pairOf(edge)) ?? []), edge.id]);
  return new Map(board.edges.map((edge) => {
    const from = frameOf(edge.from);
    const to = frameOf(edge.to);
    if (!from || !to) return [edge.id, null];
    const own = new Set([edge.from, edge.to, ...(children.get(edge.from) ?? []), ...(children.get(edge.to) ?? [])]);
    const group = pairs.get(pairOf(edge));
    const shift = (group.indexOf(edge.id) - (group.length - 1) / 2) * parallelSpacing;
    return [edge.id, edgeRoute(from, to, cards.filter(({ id }) => !own.has(id)).map(({ frame }) => frame), shift)];
  }));
}
