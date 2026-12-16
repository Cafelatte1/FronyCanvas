import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBoard, validateBoardV2 } from "../shared/board.mjs";
import {
  addEdge, childOffsets, containerHeader, containerPadding, containerPropRow, defaultNodeHeight, elementFrame, groupNodes, moveEdge,
  newId, nextChoices, nodeTextSizes, outline, placeInContainer, propsError, releaseFromContainer, removeElements, setEnd, setStart, stackGap,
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

const targets = (choices) => choices.map(({ label, target, edgeId }) => [label, target, edgeId]);

test("newId returns distinct ids that the v2 id pattern accepts", () => {
  const [a, b] = [newId(), newId()];
  assert.notEqual(a, b);
  validateBoardV2(board({ nodes: [node(a), node(b)] }));
});

test("nextChoices lists the node's own edges in edge order, with label fallbacks", () => {
  const graph = board({
    nodes: [node("a"), node("b"), node("c", { title: "" }), node("d")],
    edges: [edge("ac", "a", "c"), edge("ba", "b", "a", { title: "돌아가기" }), edge("ab", "a", "b", { title: "간다" }), edge("ad", "a", "d")],
  });
  assert.deepEqual(targets(nextChoices(graph, "a")), [["다음", "c", "ac"], ["간다", "b", "ab"], ["D", "d", "ad"]]);
  assert.deepEqual(nextChoices(graph, "c"), []);
  assert.deepEqual(nextChoices(graph, "missing"), []);
});

test("nextChoices ignores undirected edges, which are relations rather than choices", () => {
  const graph = board({ nodes: [node("a"), node("b")], edges: [edge("ab", "a", "b", { directed: false, title: "복선" })] });
  assert.deepEqual(nextChoices(graph, "a"), []);
  assert.deepEqual(nextChoices(graph, "b"), []);
});

test("nextChoices enters a container at its first node", () => {
  const graph = board({
    nodes: [node("a"), node("b"), node("c")],
    containers: [container("act", ["b", "c"])],
    edges: [edge("in", "a", "act")],
  });
  assert.deepEqual(targets(nextChoices(graph, "a")), [["B", "b", "in"]]);
});

test("nextChoices steps through a container, then leaves by the container's edges", () => {
  const graph = board({
    nodes: [node("b"), node("c"), node("x"), node("y")],
    containers: [container("act", ["b", "c"])],
    edges: [edge("cx", "c", "x", { title: "직접" }), edge("out", "act", "y"), edge("bx", "b", "x")],
  });
  assert.deepEqual(nextChoices(graph, "b"), [
    { label: "X", target: "x", edgeId: "bx" },
    { label: "다음", target: "c" },
  ]);
  assert.deepEqual(targets(nextChoices(graph, "c")), [["직접", "x", "cx"], ["Y", "y", "out"]]);
});

test("nextChoices passes through a chain of empty containers", () => {
  const graph = board({
    nodes: [node("a"), node("b"), node("c")],
    containers: [container("e1", []), container("e2", [])],
    edges: [edge("toE1", "a", "e1", { title: "건너뛰기" }), edge("e1e2", "e1", "e2"), edge("e2b", "e2", "b"), edge("e2c", "e2", "c")],
  });
  assert.deepEqual(targets(nextChoices(graph, "a")), [["건너뛰기", "b", "toE1"], ["건너뛰기", "c", "toE1"]]);
});

test("nextChoices terminates on two empty containers that point at each other", () => {
  const graph = board({
    nodes: [node("a"), node("b")],
    containers: [container("e1", []), container("e2", [])],
    edges: [edge("toE1", "a", "e1"), edge("e1e2", "e1", "e2"), edge("e2e1", "e2", "e1"), edge("e2b", "e2", "b")],
  });
  assert.deepEqual(targets(nextChoices(graph, "a")), [["B", "b", "toE1"]]);
  const loop = { ...graph, edges: graph.edges.filter((item) => item.id !== "e2b") };
  assert.deepEqual(nextChoices(loop, "a"), []);
});

test("nextChoices returns to a non-empty container through an empty one", () => {
  const graph = board({
    nodes: [node("a"), node("b")],
    containers: [container("act", ["a", "b"]), container("e", [])],
    edges: [edge("toE", "act", "e"), edge("back", "e", "act")],
  });
  assert.deepEqual(targets(nextChoices(graph, "b")), [["A", "a", "toE"]]);
});

test("nextChoices does not walk back along the edge it arrived by into an empty container", () => {
  const graph = board({
    nodes: [node("a"), node("b")],
    containers: [container("e", [])],
    edges: [edge("ae", "a", "e"), edge("ea", "e", "a"), edge("eb", "e", "b")],
  });
  assert.deepEqual(targets(nextChoices(graph, "a")), [["A", "a", "ae"], ["B", "b", "ae"]]);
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

test("addEdge adds an edge with defaults and refuses self, missing and duplicate edges", () => {
  const input = sample();
  const added = apply(input, addEdge, { from: "d", to: "box", directed: true });
  const created = added.edges.at(-1);
  assert.deepEqual({ ...created, id: "x" }, { id: "x", from: "d", to: "box", title: "", props: [] });
  const undirected = apply(input, addEdge, { id: "u", from: "a", to: "b", directed: false, title: "함께" });
  assert.deepEqual(undirected.edges.at(-1), { id: "u", from: "a", to: "b", title: "함께", props: [], directed: false });
  assert.equal(addEdge(input, { from: "a", to: "a" }), input);
  assert.equal(addEdge(input, { from: "a", to: "gone" }), input);
  assert.equal(addEdge(input, { from: "a", to: "b" }), input);
  assert.equal(addEdge(input, { id: "ab", from: "b", to: "a" }), input);
  assert.equal(apply(input, addEdge, { from: "b", to: "a" }).edges.length, 6);
});

test("moveEdge swaps with the nearest edge from the same node", () => {
  const input = sample();
  assert.deepEqual(apply(input, moveEdge, "abox", -1).edges.map((item) => item.id), ["abox", "bc", "ab", "boxd", "note"]);
  assert.deepEqual(apply(input, moveEdge, "ab", 1).edges.map((item) => item.id), ["abox", "bc", "ab", "boxd", "note"]);
  assert.deepEqual(apply(input, moveEdge, "ab", -1).edges.map((item) => item.id), ["ab", "bc", "abox", "boxd", "note"]);
  assert.deepEqual(apply(input, moveEdge, "boxd", 1).edges.map((item) => item.id), ["ab", "bc", "abox", "boxd", "note"]);
  assert.deepEqual(nextChoices(moveEdge(input, "abox", -1), "a").map((choice) => choice.edgeId), ["abox", "ab"]);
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
  // Now each node keeps its own place: a taller a no longer pushes b down.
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
