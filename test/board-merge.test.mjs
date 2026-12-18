import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyBoard, validateBoard } from "../shared/board.mjs";
import { addEdge, addNode, placeInContainer, removeElements, setGeometry, updateContent } from "../shared/board-graph.js";
import { boardUnits, changedUnits, describeUnit, mergeOnto } from "../shared/board-merge.js";

const node = (id, fields = {}) => ({ id, title: id, body: "", props: [], ...fields });
// Moves an edge one place earlier among the edges leaving the same element.
const moveEdge = (board, edgeId) => {
  const edges = [...board.edges];
  const index = edges.findIndex((edge) => edge.id === edgeId);
  const other = edges.findLastIndex((edge, at) => at < index && edge.from === edges[index].from);
  if (other >= 0) [edges[index], edges[other]] = [edges[other], edges[index]];
  return { ...board, edges };
};
// Validated, as every board the app and the server hold: the contained node's place is written down (FCV-053).
const base = validateBoard({
  ...emptyBoard(),
  nodes: [node("a", { body: "첫 줄" }), node("b"), node("c")],
  containers: [{ id: "box", title: "묶음", props: [], nodes: ["b"] }],
  edges: [{ id: "e", from: "a", to: "b", title: "", props: [] }],
  start: "a",
  layout: { a: { x: 0, y: 0, color: "#fff" }, box: { x: 400, y: 0 } },
});

test("units split an element by field group, and a change shows only where it was made (FCV-041)", () => {
  const moved = setGeometry(base, "a", { x: 50 });
  assert.deepEqual(changedUnits(boardUnits(base), boardUnits(moved)), ["layout:a:geometry"]);
  const typed = updateContent(base, "a", { body: "첫 줄\n둘째 줄" });
  assert.deepEqual(changedUnits(boardUnits(base), boardUnits(typed)), ["node:a:body"]);
  const grouped = placeInContainer(base, "c", "box", 0);
  assert.deepEqual(changedUnits(boardUnits(base), boardUnits(grouped)).sort(), ["container:box:nodes", "layout:c:geometry", "parent:c"]);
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

test("reordered edges survive a merge and count as a change; both sides reordering the same edges conflicts", () => {
  const two = addEdge(base, { id: "e2", from: "a", to: "c", title: "", props: [] });
  const ids = (board) => board.edges.map((edge) => edge.id);
  const mine = moveEdge(two, "e2");
  const theirs = addEdge(updateContent(two, "b", { title: "다른 곳" }), { id: "e3", from: "a", to: "c", title: "", props: [], directed: false });
  const merged = mergeOnto(two, theirs)(mine);
  assert.deepEqual([ids(merged.board), merged.changed], [["e2", "e", "e3"], true]);
  // Nothing of mine but the viewport: no change to save.
  assert.equal(mergeOnto(two, theirs)({ ...two, viewport: { x: 9, y: 9, zoom: 1 } }).changed, false);
  // Both sides put a different edge first: the order conflicts. The same new order on both sides does not.
  const three = addEdge(two, { id: "e4", from: "a", to: "b", title: "", props: [], directed: false });
  const fourFirst = moveEdge(moveEdge(three, "e4"), "e4");
  assert.deepEqual(mergeOnto(three, moveEdge(three, "e2"))(fourFirst).conflicts, ["choices:a"]);
  assert.equal(mergeOnto(three, fourFirst)(fourFirst).conflicts.length, 0);
});

// Stress (FCV-045): random edits on both sides of a random board. Whatever the mix, a merge never throws, keeps
// every unit only one side changed, and refuses only when both changed the same unit differently.
test("random concurrent edits merge without loss, and conflict only where both sides changed the same unit", () => {
  let seed = 41;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const randomEdit = (board, side, step) => {
    const ids = board.nodes.map((item) => item.id);
    const roll = random();
    if (roll < 0.25) return updateContent(board, pick(ids), { title: `${side}${step}` });
    if (roll < 0.45) return updateContent(board, pick(ids), { body: `${side} body ${step}` });
    if (roll < 0.6) return setGeometry(board, pick(ids), { x: step * 10, y: step * 7 });
    if (roll < 0.75) return addNode(board, node(`${side}-${step}`));
    if (roll < 0.85) {
      const [from, to] = [pick(ids), pick(ids)];
      return from === to || board.edges.some((edge) => edge.from === from && edge.to === to) ? board
        : addEdge(board, { id: `${side}-e${step}`, from, to, title: "", props: [] });
    }
    if (roll < 0.95 && ids.length > 3) return removeElements(board, [pick(ids)]);
    return placeInContainer(board, pick(ids), "box", 0);
  };
  const tally = { merged: 0, conflict: 0, invalid: 0 };
  for (let round = 0; round < 300; round += 1) {
    let mine = base;
    let theirs = base;
    for (let step = 0; step < 1 + Math.floor(random() * 4); step += 1) {
      mine = randomEdit(mine, "m", `${round}-${step}`);
      theirs = randomEdit(theirs, "t", `${round}-${step}`);
    }
    const [was, ours, others] = [base, mine, theirs].map(boardUnits);
    const result = mergeOnto(base, theirs)(mine);
    const clash = changedUnits(was, ours).filter((key) => ours.get(key) !== others.get(key) && others.get(key) !== was.get(key));
    if (clash.length) {
      assert.equal(result.board, null, `round ${round}: both changed ${clash}`);
      tally.conflict += 1;
      continue;
    }
    if (!result.board) {
      assert.deepEqual(result.conflicts, [""], `round ${round}: refused without a shared unit`);
      tally.invalid += 1;
      continue;
    }
    const merged = boardUnits(result.board);
    for (const key of changedUnits(was, ours)) if (!key.startsWith("parent:")) assert.equal(merged.get(key), ours.get(key), `round ${round}: lost my ${key}`);
    for (const key of changedUnits(was, others)) if (!key.startsWith("parent:")) assert.equal(merged.get(key), others.get(key), `round ${round}: lost their ${key}`);
    tally.merged += 1;
  }
  // The mix exercised every outcome, not only one.
  assert.ok(tally.merged > 50 && tally.conflict > 20 && tally.invalid > 0, JSON.stringify(tally));
});
