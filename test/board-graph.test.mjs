import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBoard, validateBoardV2 } from "../shared/board.mjs";
import {
  addEdge, applyMeasuredHeights, childOffsets, connectionBetween, containerHeader, containerPadding, containerPropRow, defaultNodeHeight, elementFrame, estimateHeight, groupNodes,
  newId, nodeTextSizes, outline, placeInContainer, propsError, releaseFromContainer, removeElements, setEnd, setFrame, setStart, stackGap,
} from "../shared/board-graph.js";

const png = { mimeType: "image/png", name: "p.png", dataURL: "data:image/png;base64,iVBORw0KGgo=" };
const node = (id, fields = {}) => ({ id, title: id.toUpperCase(), body: "", props: [], ...fields });
const container = (id, nodes, fields = {}) => ({ id, title: id, nodes, props: [], ...fields });
const edge = (id, from, to, fields = {}) => ({ id, from, to, title: "", props: [], ...fields });

function board(fields = {}) {
  return {
    type: "fronycanvas-board", version: 2, nodes: [], containers: [], edges: [], start: null, ends: [],
    layout: {}, decorations: [], files: {}, viewport: { x: 0, y: 0, zoom: 1 }, ...fields,
  };
}

// Runs a helper and checks it left its input alone and produced a valid board.
function apply(input, helper, ...args) {
  const before = structuredClone(input);
  const output = helper(input, ...args);
  assert.deepEqual(input, before);
  assert.deepEqual(validateBoardV2(output), output);
  return output;
}


test("newId returns distinct ids that the v2 id pattern accepts", () => {
  const [a, b] = [newId(), newId()];
  assert.notEqual(a, b);
  validateBoardV2(board({ nodes: [node(a), node(b)] }));
});

const shape = (units) => units.map((unit) => unit.children ? [unit.id, unit.children] : unit.id);

test("outline walks breadth-first from start, a container as one unit listing its children in order", () => {
  const graph = board({
    nodes: [node("a"), node("b"), node("c"), node("d"), node("e")],
    containers: [container("act", ["c", "b"])],
    edges: [edge("ad", "a", "d"), edge("aact", "a", "act"), edge("be", "b", "e")],
    start: "a",
  });
  const output = outline(graph);
  assert.deepEqual(shape(output), ["a", "d", ["act", ["c", "b"]], "e"]);
  assert.deepEqual(output[2], { kind: "container", id: "act", children: ["c", "b"] });
  assert.deepEqual(output[0], { kind: "node", id: "a" });
});

test("outline leaves a container by its own edges and its children's, in edge order", () => {
  const graph = board({
    nodes: [node("b"), node("c"), node("x"), node("y")],
    containers: [container("act", ["b", "c"])],
    edges: [edge("out", "act", "y"), edge("cx", "c", "x")],
    start: "c",
  });
  assert.deepEqual(shape(outline(graph)), [["act", ["b", "c"]], "y", "x"]);
});

test("outline does not walk undirected edges and ends cycles", () => {
  const graph = board({
    nodes: [node("a"), node("b"), node("c")],
    edges: [edge("ab", "a", "b"), edge("ba", "b", "a"), edge("rel", "b", "c", { directed: false })],
    layout: { c: { x: 0, y: 0 } },
    start: "a",
  });
  assert.deepEqual(shape(outline(graph)), ["a", "b", "c"]);
});

test("outline puts unreached units by x then y, and units without a position last in board order", () => {
  const graph = board({
    nodes: [node("free"), node("left"), node("low"), node("high"), node("start"), node("kid")],
    containers: [container("box", ["kid"]), container("nowhere", [])],
    layout: {
      left: { x: -50, y: 300 }, low: { x: 100, y: 200 }, high: { x: 100, y: 10 }, box: { x: 40, y: 0 },
      free: { height: 90 },
    },
    start: "start",
  });
  assert.deepEqual(shape(outline(graph)), ["start", "left", ["box", ["kid"]], "high", "low", "free", ["nowhere", []]]);
  assert.deepEqual(shape(outline({ ...graph, start: null })),
    ["left", ["box", ["kid"]], "high", "low", "free", "start", ["nowhere", []]]);
  assert.deepEqual(outline(board()), []);
});

const sample = () => board({
  files: { used: png, alsoUsed: png, orphan: png },
  nodes: [node("a", { image: "used" }), node("b"), node("c"), node("d"), node("pic", { image: "alsoUsed" })],
  containers: [container("box", ["b", "c"], { props: [{ key: "장소", value: "설산" }] })],
  edges: [
    edge("ab", "a", "b"), edge("bc", "b", "c"), edge("abox", "a", "box"), edge("boxd", "box", "d"),
    edge("note", "pic", "b", { directed: false }),
  ],
  start: "b",
  ends: ["b", "d"],
  layout: { box: { x: 100, y: 200, width: 300 }, b: { height: 90, fill: "#fff" }, bc: { color: "#000" }, a: { x: 0, y: 0 } },
});

test("removing a node cleans containers, start, ends, edges, layout and unused files", () => {
  const output = apply(sample(), removeElements, ["b"]);
  assert.deepEqual(output.nodes.map((item) => item.id), ["a", "c", "d", "pic"]);
  assert.deepEqual(output.containers[0].nodes, ["c"]);
  assert.equal(output.start, null);
  assert.deepEqual(output.ends, ["d"]);
  assert.deepEqual(output.edges.map((item) => item.id), ["abox", "boxd"]);
  assert.equal(output.layout.b, undefined);
  assert.equal(output.layout.bc, undefined);
  assert.deepEqual(Object.keys(output.files), ["used", "alsoUsed"]);
  assert.deepEqual(Object.keys(apply(sample(), removeElements, ["a", "pic"]).files), []);
});

test("removing a container releases its nodes at their stacked places", () => {
  const output = apply(sample(), removeElements, new Set(["box"]));
  assert.deepEqual(output.containers, []);
  assert.deepEqual(output.edges.map((item) => item.id), ["ab", "bc", "note"]);
  const top = 200 + containerHeader + containerPropRow;
  // Released nodes keep the width they were drawn at (FCV-053).
  const drawn = 300 - containerPadding * 2;
  assert.deepEqual(output.layout.b, { height: 90, fill: "#fff", x: 100 + containerPadding, y: top, width: drawn });
  assert.deepEqual(output.layout.c, { x: 100 + containerPadding, y: top + 90 + stackGap, width: drawn });
  assert.equal(output.layout.box, undefined);
  assert.deepEqual(childOffsets(sample(), sample().containers[0]).map((offset) => offset.y), [top - 200, top - 200 + 90 + stackGap]);
});

test("removing a container and one of its nodes releases only the rest", () => {
  const output = apply(sample(), removeElements, ["box", "b"]);
  assert.deepEqual(output.nodes.map((item) => item.id), ["a", "c", "d", "pic"]);
  assert.equal(output.layout.b, undefined);
  assert.deepEqual(output.layout.c, { x: 100 + containerPadding, y: 200 + containerHeader + containerPropRow + 90 + stackGap, width: 300 - containerPadding * 2 });
});

test("removing a container without a position leaves its nodes without one", () => {
  const input = { ...sample(), layout: {} };
  const output = apply(input, removeElements, ["box"]);
  assert.deepEqual(output.layout, {});
  assert.deepEqual(output.nodes.map((item) => item.id), ["a", "b", "c", "d", "pic"]);
  assert.equal(childOffsets(input, input.containers[0])[1].y, containerHeader + containerPropRow + defaultNodeHeight + stackGap);
});

test("removing an edge and a node drops their edges, layout and unused files", () => {
  const output = apply(sample(), removeElements, ["bc", "pic"]);
  assert.deepEqual(output.edges.map((item) => item.id), ["ab", "abox", "boxd"]);
  assert.equal(output.layout.bc, undefined);
  assert.deepEqual(Object.keys(output.files), ["used"]);
});

test("placeInContainer moves a node between containers, clamps the index and reorders", () => {
  const input = { ...sample(), containers: [...sample().containers, container("other", ["a"])] };
  const moved = apply(input, placeInContainer, "a", "box", 1);
  assert.deepEqual(moved.containers.map((item) => item.nodes), [["b", "a", "c"], []]);
  assert.deepEqual(apply(input, placeInContainer, "d", "box", 99).containers[0].nodes, ["b", "c", "d"]);
  assert.deepEqual(apply(input, placeInContainer, "d", "box", -5).containers[0].nodes, ["d", "b", "c"]);
  assert.deepEqual(apply(input, placeInContainer, "b", "box", 1).containers[0].nodes, ["c", "b"]);
  assert.equal(placeInContainer(input, "box", "other", 0), input);
});

test("releaseFromContainer frees a node at the given position and keeps its style", () => {
  const output = apply(sample(), releaseFromContainer, "b", { x: 5, y: 6 });
  assert.deepEqual(output.containers[0].nodes, ["c"]);
  assert.deepEqual(output.layout.b, { height: 90, fill: "#fff", x: 5, y: 6, width: 300 - containerPadding * 2 });
});

test("groupNodes lists the nodes by where they are drawn, keeps them there and moves them out of other containers (FCV-053)", () => {
  // c sits in box, so its own x and y are stale: it is drawn at box's second place.
  const input = {
    ...sample(),
    layout: { ...sample().layout, a: { x: 50, y: 10 }, c: { x: 30, y: 10 }, d: { x: 0, y: 5 } },
  };
  const output = apply(input, groupNodes, ["a", "c", "d", "missing", "a"], { id: "group", title: "2막", type: "시퀀스" });
  assert.deepEqual(output.containers, [
    container("box", ["b"], { props: [{ key: "장소", value: "설산" }] }),
    { id: "group", title: "2막", type: "시퀀스", props: [], nodes: ["d", "a", "c"] },
  ]);
  for (const id of ["a", "c", "d"]) assert.deepEqual(elementFrame(output, id), elementFrame(input, id), id);
  assert.deepEqual(elementFrame(output, "group"), {
    x: 0 - containerPadding, y: 5 - containerHeader, width: 112 + 276 + containerPadding * 2,
    height: containerHeader + (elementFrame(input, "c").y + defaultNodeHeight - 5) + containerPadding,
  });
  const generated = apply(board({ nodes: [node("a")] }), groupNodes, ["a"]);
  assert.equal(generated.containers[0].title, "");
  assert.deepEqual(generated.containers[0].nodes, ["a"]);
  assert.equal(generated.layout[generated.containers[0].id], undefined);
  assert.equal(groupNodes(input, ["a"], { id: "box" }), input);
});

test("setStart and setEnd set and clear start and end nodes", () => {
  assert.equal(apply(sample(), setStart, "d").start, "d");
  assert.equal(apply(sample(), setStart, null).start, null);
  assert.equal(setStart(sample(), "box").start, "b");
  assert.deepEqual(apply(sample(), setEnd, "a", true).ends, ["b", "d", "a"]);
  assert.deepEqual(apply(sample(), setEnd, "b", true).ends, ["d", "b"]);
  assert.deepEqual(apply(sample(), setEnd, "b", false).ends, ["d"]);
  const input = sample();
  assert.equal(setEnd(input, "box", true), input);
});

test("addEdge adds an edge with defaults and refuses self, missing, container and duplicate edges", () => {
  const input = sample();
  const added = apply(input, addEdge, { from: "d", to: "a", directed: true });
  const created = added.edges.at(-1);
  assert.deepEqual({ ...created, id: "x" }, { id: "x", from: "d", to: "a", title: "", props: [] });
  const undirected = apply(input, addEdge, { id: "u", from: "a", to: "b", directed: false, title: "함께" });
  assert.deepEqual(undirected.edges.at(-1), { id: "u", from: "a", to: "b", title: "함께", props: [], directed: false });
  assert.equal(addEdge(input, { from: "a", to: "a" }), input);
  assert.equal(addEdge(input, { from: "a", to: "gone" }), input);
  // Edges join nodes only (FCV-097), though the sample still holds the container edges older boards may.
  assert.equal(addEdge(input, { from: "d", to: "box" }), input);
  assert.equal(addEdge(input, { from: "box", to: "a", directed: false }), input);
  assert.equal(addEdge(input, { from: "a", to: "b" }), input);
  assert.equal(addEdge(input, { id: "ab", from: "b", to: "a" }), input);
  assert.equal(apply(input, addEdge, { from: "b", to: "a" }).edges.length, 6);
});

test("propsError reports empty and duplicate keys in Korean", () => {
  assert.equal(propsError([]), null);
  assert.equal(propsError([{ key: "장소", value: "" }, { key: "시간", value: "밤" }]), null);
  assert.equal(propsError([{ key: "  ", value: "x" }]), "속성 이름을 입력하세요.");
  assert.equal(propsError([{ key: "장소", value: "a" }, { key: " 장소 ", value: "b" }]), '"장소" 속성이 이미 있습니다.');
});

test("newId makes v4 UUIDs without randomUUID, as on a plain-HTTP private-network page", () => {
  // randomUUID sits on Crypto.prototype; an own property hides it the way an insecure context does.
  Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
  try {
    const ids = new Set(Array.from({ length: 50 }, () => newId()));
    assert.equal(ids.size, 50);
    for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  } finally {
    delete crypto.randomUUID;
  }
  assert.equal(typeof crypto.randomUUID, "function");
});

test("a node's title and body sizes default to the old single size's scale, and either can be set alone (FCV-048)", () => {
  assert.deepEqual(nodeTextSizes({}), { title: 25, body: 14 });
  assert.deepEqual(nodeTextSizes({ fontSize: 36 }), { title: 50, body: 28 });
  assert.deepEqual(nodeTextSizes({ fontSize: 36, bodySize: 12 }), { title: 50, body: 12 });
  const board = validateBoard({
    type: "fronycanvas-board", version: 2, nodes: [{ id: "a", title: "가", body: "", props: [] }], containers: [], edges: [],
    start: null, ends: [], layout: { a: { titleSize: 30, bodySize: 16 } }, decorations: [], files: {}, viewport: { x: 0, y: 0, zoom: 1 },
  });
  assert.deepEqual(board.layout.a, { titleSize: 30, bodySize: 16 });
  assert.throws(() => validateBoard({ ...board, layout: { a: { titleSize: "big" } } }));
});

test("a board saved before free containers draws its nodes where the column stacked them, and validateBoard writes that down (FCV-053)", () => {
  // a keeps a stale place and width from before it was put in box.
  const legacy = board({
    nodes: [node("a"), node("b")],
    containers: [container("box", ["a", "b"], { props: [{ key: "막", value: "1" }] })],
    layout: { box: { x: 100, y: 200, width: 300 }, a: { x: 5, y: 5, width: 900, height: 90 } },
  });
  const top = 200 + containerHeader + containerPropRow;
  const drawn = 300 - containerPadding * 2;
  const stored = validateBoard(legacy);
  assert.deepEqual(elementFrame(stored, "a"), { x: 112, y: top, width: drawn, height: 90 });
  assert.deepEqual(elementFrame(stored, "b"), { x: 112, y: top + 90 + stackGap, width: drawn, height: defaultNodeHeight });
  assert.deepEqual(elementFrame(stored, "box"), { x: 100, y: 200, width: 300, height: top + 90 + stackGap + defaultNodeHeight + containerPadding - 200 });
  assert.deepEqual(stored.layout.a, { x: 5, y: 5, width: drawn, height: 90, dx: 0, dy: 0 });
  assert.deepEqual(validateBoard(stored), stored);
  // Each node's place is now its own: b no longer follows from a's stored height.
  const taller = { ...stored, layout: { ...stored.layout, a: { ...stored.layout.a, height: 300 } } };
  assert.deepEqual(elementFrame(taller, "b"), elementFrame(stored, "b"));
});

test("the outline lists a container's nodes top to bottom, then left to right, as they are placed (FCV-053)", () => {
  const placed = validateBoard(board({
    nodes: [node("a"), node("b"), node("c")],
    containers: [container("box", ["a", "b", "c"])],
    layout: { box: { x: 0, y: 0 }, a: { dx: 300, dy: 0 }, b: { dx: 0, dy: 200 }, c: { dx: 0, dy: 0 } },
  }));
  assert.deepEqual(outline(placed), [{ kind: "container", id: "box", children: ["c", "a", "b"] }]);
});

test("connectionBetween takes every directed path between two elements either way, else the shortest of any, else the two (FCV-056)", () => {
  // a → b → d and a → c → d, plus d → e; x is related to e but no story leads there; y stands apart.
  const graph = board({
    nodes: ["a", "b", "c", "d", "e", "x", "y"].map((id) => node(id)),
    containers: [container("box", ["c"])],
    edges: [
      edge("ab", "a", "b"), edge("bd", "b", "d"), edge("ac", "a", "box"), edge("cd", "box", "d"), edge("de", "d", "e"),
      edge("ex", "e", "x", { directed: false }),
    ],
  });
  const sorted = ({ items, links }) => ({ items: items.toSorted(), links: links.toSorted() });
  assert.deepEqual(sorted(connectionBetween(graph, "a", "d")), { items: ["a", "b", "box", "d"], links: ["ab", "bd", "ac", "cd"].toSorted() });
  // The other way round finds the same paths, the clicked element last.
  assert.deepEqual(connectionBetween(graph, "d", "a").items.at(-1), "a");
  assert.deepEqual(sorted(connectionBetween(graph, "d", "a")), sorted(connectionBetween(graph, "a", "d")));
  // No story leads to x: the shortest path over any edge.
  assert.deepEqual(connectionBetween(graph, "b", "x"), { items: ["b", "d", "e", "x"], links: ["bd", "de", "ex"] });
  // A contained node is no part of its container's paths.
  assert.deepEqual(connectionBetween(graph, "c", "d"), { items: ["c", "d"], links: [] });
  assert.deepEqual(connectionBetween(graph, "a", "y"), { items: ["a", "y"], links: [] });
  assert.deepEqual(connectionBetween(graph, "a", "a"), { items: ["a"], links: [] });
});

test("a contained node growing taller pushes the nodes below it in its column down; growing shorter moves none (FCV-053)", () => {
  // a and b stacked in one column, s beside them.
  const stack = validateBoard(board({
    nodes: [node("a"), node("b"), node("s")],
    containers: [container("box", ["a", "b", "s"])],
    layout: { box: { x: 0, y: 0 }, a: { dx: 0, dy: 0, height: 100 }, b: { dx: 0, dy: 112, height: 100 }, s: { dx: 300, dy: 150 } },
  }));
  const grown = setFrame(stack, "a", { height: 160 });
  assert.equal(elementFrame(grown, "b").y, elementFrame(stack, "b").y + 60);
  assert.deepEqual(elementFrame(grown, "s"), elementFrame(stack, "s"));
  const shrunk = setFrame(stack, "a", { height: 50 });
  assert.deepEqual(elementFrame(shrunk, "b"), elementFrame(stack, "b"));
});

test("a container its last node leaves stays where it was drawn (FCV-053)", () => {
  // Its only node was moved 500 right, so the frame sits 500 right of the anchor.
  const moved = validateBoard(board({
    nodes: [node("a")], containers: [container("box", ["a"])],
    layout: { box: { x: 0, y: 0 }, a: { dx: 500, dy: 0 } },
  }));
  const before = elementFrame(moved, "box");
  const at = ({ x, y }) => ({ x, y });
  assert.deepEqual(at(elementFrame(releaseFromContainer(moved, "a", { x: 0, y: 900 }), "box")), at(before));
  assert.deepEqual(at(elementFrame(removeElements(moved, ["a"]), "box")), at(before));
  const elsewhere = { ...moved, containers: [...moved.containers, container("other", [])], layout: { ...moved.layout, other: { x: 2000, y: 0 } } };
  assert.deepEqual(at(elementFrame(placeInContainer(elsewhere, "a", "other", 0), "box")), at(before));
});

test("a measured height applies only to a node still marked to fit, pushes its column down and ends the mark (FCV-059)", () => {
  const fitting = validateBoard(board({
    nodes: [node("a"), node("b"), node("free")], containers: [container("box", ["a", "b"])],
    layout: { box: { x: 0, y: 0 }, a: { dx: 0, dy: 0, fit: true }, b: { dx: 0, dy: 200 }, free: { x: 600, y: 0, height: 120 } },
  }));
  const next = applyMeasuredHeights(fitting, { a: 400.2, free: 300, gone: 50 });
  assert.equal(elementFrame(next, "a").height, 401);
  assert.equal(next.layout.a.fit, undefined);
  assert.equal(elementFrame(next, "b").y - elementFrame(fitting, "b").y, 401 - 165);
  assert.equal(elementFrame(next, "free").height, 120);
  assert.equal(elementFrame(applyMeasuredHeights(fitting, { a: 5000 }), "a").height, 1000);
  // A height set any other way ends the mark too.
  assert.equal(setFrame(fitting, "a", { height: 200 }).layout.a.fit, undefined);
  assert.throws(() => validateBoard({ ...fitting, layout: { ...fitting.layout, a: { dx: 0, dy: 0, fit: false } } }));
});

test("estimateHeight grows with the text and the image, from the default height up to the fit limit (FCV-059)", () => {
  const short = estimateHeight({ title: "짧다", body: "" }, 244);
  const long = estimateHeight({ title: "길다", body: "한 줄이 넘는 긴 본문입니다. ".repeat(20) }, 244);
  assert.equal(short, defaultNodeHeight);
  assert.ok(long > 500, String(long));
  assert.ok(estimateHeight({ title: "길다", body: "한 줄이 넘는 긴 본문입니다. ".repeat(20) }, 480) < long);
  assert.ok(estimateHeight({ title: "짧다", body: "", image: "f" }, 244) > short);
  assert.equal(estimateHeight({ title: "끝", body: "가".repeat(3000) }, 244), 1000);
});

test("a board that chose the thumbnail view still loads, though nothing reads it any more (FCV-069, FCV-080)", () => {
  const withView = (imageView) => board({ nodes: [{ id: "a", title: "A", body: "", props: [], image: "a".repeat(64) }], layout: { a: { x: 0, y: 0, imageView } } });
  assert.equal(validateBoard(withView("thumb")).layout.a.imageView, "thumb");
  assert.throws(() => validateBoard(withView("large")));
  assert.throws(() => validateBoard(withView(true)));
});
