import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBoardV2 } from "../server/board.mjs";
import {
  addEdge, childOffsets, containerHeader, containerPadding, containerPropRow, defaultNodeHeight, groupNodes, moveEdge,
  newId, nextChoices, placeInContainer, propsError, releaseFromContainer, removeElements, setEnd, setStart, stackGap,
} from "../src/board-graph.js";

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

test("nextChoices follows an undirected edge from both ends", () => {
  const graph = board({ nodes: [node("a"), node("b")], edges: [edge("ab", "a", "b", { directed: false, title: "길" })] });
  assert.deepEqual(targets(nextChoices(graph, "a")), [["길", "b", "ab"]]);
  assert.deepEqual(targets(nextChoices(graph, "b")), [["길", "a", "ab"]]);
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

test("nextChoices does not walk back along the undirected edge into an empty container", () => {
  const graph = board({
    nodes: [node("a"), node("b")],
    containers: [container("e", [])],
    edges: [edge("ae", "a", "e", { directed: false }), edge("eb", "e", "b")],
  });
  assert.deepEqual(targets(nextChoices(graph, "a")), [["B", "b", "ae"]]);
});

const sample = () => board({
  files: { used: png, alsoUsed: png, orphan: png },
  nodes: [node("a", { image: "used" }), node("b"), node("c"), node("d")],
  containers: [container("box", ["b", "c"], { props: [{ key: "장소", value: "설산" }] })],
  edges: [edge("ab", "a", "b"), edge("bc", "b", "c"), edge("abox", "a", "box"), edge("boxd", "box", "d")],
  decorations: [
    { id: "pic", type: "image", x: 0, y: 0, width: 1, height: 1, fileId: "alsoUsed" },
    { kind: "link", id: "note", from: "pic", to: "b" },
  ],
  start: "b",
  ends: ["b", "d"],
  layout: { box: { x: 100, y: 200, width: 300 }, b: { height: 90, fill: "#fff" }, bc: { color: "#000" }, a: { x: 0, y: 0 } },
});

test("removing a node cleans containers, start, ends, edges, decoration links, layout and unused files", () => {
  const output = apply(sample(), removeElements, ["b"]);
  assert.deepEqual(output.nodes.map((item) => item.id), ["a", "c", "d"]);
  assert.deepEqual(output.containers[0].nodes, ["c"]);
  assert.equal(output.start, null);
  assert.deepEqual(output.ends, ["d"]);
  assert.deepEqual(output.edges.map((item) => item.id), ["abox", "boxd"]);
  assert.deepEqual(output.decorations.map((item) => item.id), ["pic"]);
  assert.equal(output.layout.b, undefined);
  assert.equal(output.layout.bc, undefined);
  assert.deepEqual(Object.keys(output.files), ["used", "alsoUsed"]);
  assert.deepEqual(Object.keys(apply(sample(), removeElements, ["a", "pic"]).files), []);
});

test("removing a container releases its nodes at their stacked places", () => {
  const output = apply(sample(), removeElements, new Set(["box"]));
  assert.deepEqual(output.containers, []);
  assert.deepEqual(output.edges.map((item) => item.id), ["ab", "bc"]);
  const top = 200 + containerHeader + containerPropRow;
  assert.deepEqual(output.layout.b, { height: 90, fill: "#fff", x: 100 + containerPadding, y: top });
  assert.deepEqual(output.layout.c, { x: 100 + containerPadding, y: top + 90 + stackGap });
  assert.equal(output.layout.box, undefined);
  assert.deepEqual(childOffsets(sample(), sample().containers[0]).map((offset) => offset.y), [top - 200, top - 200 + 90 + stackGap]);
});

test("removing a container and one of its nodes releases only the rest", () => {
  const output = apply(sample(), removeElements, ["box", "b"]);
  assert.deepEqual(output.nodes.map((item) => item.id), ["a", "c", "d"]);
  assert.equal(output.layout.b, undefined);
  assert.deepEqual(output.layout.c, { x: 100 + containerPadding, y: 200 + containerHeader + containerPropRow + 90 + stackGap });
});

test("removing a container without a position leaves its nodes without one", () => {
  const input = { ...sample(), layout: {} };
  const output = apply(input, removeElements, ["box"]);
  assert.deepEqual(output.layout, {});
  assert.deepEqual(output.nodes.map((item) => item.id), ["a", "b", "c", "d"]);
  assert.equal(childOffsets(input, input.containers[0])[1].y, containerHeader + containerPropRow + defaultNodeHeight + stackGap);
});

test("removing an edge and a decoration drops their links and layout", () => {
  const output = apply(sample(), removeElements, ["bc", "pic"]);
  assert.deepEqual(output.edges.map((item) => item.id), ["ab", "abox", "boxd"]);
  assert.deepEqual(output.decorations, []);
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
  assert.deepEqual(output.layout.b, { height: 90, fill: "#fff", x: 5, y: 6 });
});

test("groupNodes orders the nodes by y then x and moves them out of other containers", () => {
  const input = {
    ...sample(),
    layout: { ...sample().layout, a: { x: 50, y: 10 }, c: { x: 30, y: 10 }, d: { x: 0, y: 5 } },
  };
  const output = apply(input, groupNodes, ["a", "c", "d", "missing", "a"], { id: "group", title: "2막", type: "시퀀스" });
  assert.deepEqual(output.containers, [
    container("box", ["b"], { props: [{ key: "장소", value: "설산" }] }),
    { id: "group", title: "2막", type: "시퀀스", props: [], nodes: ["d", "c", "a"] },
  ]);
  assert.deepEqual(output.layout.group, { x: 0, y: 5 });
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
  assert.equal(addEdge(input, { from: "pic", to: "a" }), input);
  assert.equal(addEdge(input, { from: "a", to: "b" }), input);
  assert.equal(addEdge(input, { id: "ab", from: "b", to: "a" }), input);
  assert.equal(apply(input, addEdge, { from: "b", to: "a" }).edges.length, 5);
});

test("moveEdge swaps with the nearest edge from the same node", () => {
  const input = sample();
  assert.deepEqual(apply(input, moveEdge, "abox", -1).edges.map((item) => item.id), ["abox", "bc", "ab", "boxd"]);
  assert.deepEqual(apply(input, moveEdge, "ab", 1).edges.map((item) => item.id), ["abox", "bc", "ab", "boxd"]);
  assert.deepEqual(apply(input, moveEdge, "ab", -1).edges.map((item) => item.id), ["ab", "bc", "abox", "boxd"]);
  assert.deepEqual(apply(input, moveEdge, "boxd", 1).edges.map((item) => item.id), ["ab", "bc", "abox", "boxd"]);
  assert.deepEqual(nextChoices(moveEdge(input, "abox", -1), "a").map((choice) => choice.edgeId), ["abox", "ab"]);
});

test("propsError reports empty and duplicate keys in Korean", () => {
  assert.equal(propsError([]), null);
  assert.equal(propsError([{ key: "장소", value: "" }, { key: "시간", value: "밤" }]), null);
  assert.equal(propsError([{ key: "  ", value: "x" }]), "속성 이름을 입력하세요.");
  assert.equal(propsError([{ key: "장소", value: "a" }, { key: " 장소 ", value: "b" }]), '"장소" 속성이 이미 있습니다.');
});
