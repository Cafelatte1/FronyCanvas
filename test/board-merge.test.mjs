import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyBoard } from "../shared/board.mjs";
import { addEdge, addNode, placeInContainer, removeElements, setGeometry, updateContent } from "../shared/board-graph.js";
import { boardUnits, changedUnits, describeUnit, mergeOnto } from "../shared/board-merge.js";

const node = (id, fields = {}) => ({ id, title: id, body: "", props: [], ...fields });
const base = {
  ...emptyBoard(),
  nodes: [node("a", { body: "첫 줄" }), node("b"), node("c")],
  containers: [{ id: "box", title: "묶음", props: [], nodes: ["b"] }],
  edges: [{ id: "e", from: "a", to: "b", title: "", props: [] }],
  start: "a",
  layout: { a: { x: 0, y: 0, color: "#fff" }, box: { x: 400, y: 0 } },
};

test("units split an element by field group, and a change shows only where it was made (FCV-041)", () => {
  const moved = setGeometry(base, "a", { x: 50 });
  assert.deepEqual(changedUnits(boardUnits(base), boardUnits(moved)), ["layout:a:geometry"]);
  const typed = updateContent(base, "a", { body: "첫 줄\n둘째 줄" });
  assert.deepEqual(changedUnits(boardUnits(base), boardUnits(typed)), ["node:a:body"]);
  const grouped = placeInContainer(base, "c", "box", 0);
  assert.deepEqual(changedUnits(boardUnits(base), boardUnits(grouped)).sort(), ["container:box:nodes", "parent:c"]);
  assert.deepEqual(describeUnit("container:box:nodes"), { id: "box", part: "nodes" });
  assert.deepEqual(describeUnit("parent:c"), { id: "c", part: "container" });
  assert.deepEqual(describeUnit("node:c"), { id: "c", part: "exists" });
  assert.deepEqual(describeUnit("start"), { id: null, part: "start" });
});

test("a merge keeps both sides' changes to different units and keeps the local viewport", () => {
  const theirs = addNode(updateContent(base, "c", { title: "AI가 고친 제목" }), node("new", { body: "긴 본문" }));
  const mine = { ...setGeometry(updateContent(base, "a", { body: "첫 줄 더" }), "a", { x: 80 }), viewport: { x: 5, y: 6, zoom: 2 } };
  const { board, conflicts } = mergeOnto(base, theirs)(mine);
  assert.deepEqual(conflicts, []);
  assert.equal(board.nodes.find((item) => item.id === "a").body, "첫 줄 더");
  assert.equal(board.nodes.find((item) => item.id === "c").title, "AI가 고친 제목");
  assert.ok(board.nodes.some((item) => item.id === "new"));
  assert.deepEqual(board.layout.a, { x: 80, y: 0, color: "#fff" });
  assert.deepEqual(board.viewport, { x: 5, y: 6, zoom: 2 });
});

test("geometry and style of one element merge separately; the same unit changed twice conflicts", () => {
  const theirs = setGeometry(base, "a", { x: 300, y: 300 });
  const mine = { ...base, layout: { ...base.layout, a: { ...base.layout.a, color: "#000" } } };
  assert.deepEqual(mergeOnto(base, theirs)(mine).board.layout.a, { x: 300, y: 300, color: "#000" });

  const both = mergeOnto(base, updateContent(base, "a", { body: "저쪽" }))(updateContent(base, "a", { body: "이쪽" }));
  assert.deepEqual(both, { board: null, conflicts: ["node:a:body"] });
  // The same change on both sides is no conflict.
  const same = updateContent(base, "a", { body: "같은 것" });
  assert.equal(mergeOnto(base, same)(same).board.nodes[0].body, "같은 것");
});

test("a removal merges with untouched elements, and a combination that is no board is a conflict", () => {
  const theirs = removeElements(base, ["c"]);
  const mine = updateContent(base, "a", { title: "가" });
  const merged = mergeOnto(base, theirs)(mine).board;
  assert.deepEqual(merged.nodes.map((item) => item.id), ["a", "b"]);

  // They removed c; I linked to it: the edge would dangle.
  const linked = addEdge(base, { id: "e2", from: "a", to: "c", title: "", props: [] });
  assert.deepEqual(mergeOnto(base, theirs)(linked).conflicts, [""]);
  // They cleared the start, I put c into the box: different units, so both apply.
  const reordered = { ...base, containers: [{ ...base.containers[0], nodes: ["b"] }], start: null };
  const grouped = mergeOnto(base, reordered)(placeInContainer(base, "c", "box", 1)).board;
  assert.deepEqual([grouped.containers[0].nodes, grouped.start], [["b", "c"], null]);
});

test("ends and start merge per node", () => {
  const theirs = { ...base, ends: ["b"] };
  const mine = { ...base, ends: ["c"], start: "c" };
  const { board } = mergeOnto(base, theirs)(mine);
  assert.deepEqual([board.start, [...board.ends].sort()], ["c", ["b", "c"]]);
});
