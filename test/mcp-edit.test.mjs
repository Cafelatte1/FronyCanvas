import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyBoard, validateBoard } from "../shared/board.mjs";
import { applyChanges, findImages, findText, readView } from "../backend/mcp-edit.mjs";
import { elementFrame } from "../shared/board-graph.js";
import { schemaError, toolError, toolList } from "../backend/mcp.mjs";

const board = (fields) => validateBoard({ ...emptyBoard(), ...fields });
const node = (id, title, fields = {}) => ({ id, title, body: "", props: [], ...fields });
const seeded = () => board({
  nodes: [node("a", "A"), node("b", "B"), node("c", "C")],
  containers: [{ id: "box", title: "상자", props: [], nodes: ["c"] }],
  edges: [{ id: "ab", from: "a", to: "b", title: "", props: [] }],
  start: "a",
  layout: { a: { x: 10, y: 20 }, b: { x: 300, y: 20 }, box: { x: 600, y: 20 }, c: { height: 200 } },
});

const changeError = (fn, path) => assert.throws(fn, (error) => {
  assert.equal(error.code, "invalid_change");
  assert.equal(error.path, path);
  assert.ok(error.message.startsWith(`${path}: `), error.message);
  return true;
});

test("edit_canvas: refs stand for new ids in later changes, and the result validates without layout for new elements", () => {
  const { board: next, created } = applyChanges(seeded(), {
    add_nodes: [{ ref: "n1", title: "하나", type: " 장면 ", body: "**굵게**" }, { ref: "n2", title: "둘" }, { ref: "n3", title: "셋", props: [{ key: " 장소 ", value: "숲" }] }],
    add_containers: [{ ref: "group", title: "묶음", children: ["n2", "n1"] }],
    add_edges: [{ ref: "e", from: "n1", to: "n3", title: "간다", directed: false }],
    start: "n1",
    ends: { add: ["n3"] },
  });
  assert.deepEqual(Object.keys(created).sort(), ["e", "group", "n1", "n2", "n3"]);
  validateBoard(next);
  const view = readView(next);
  const added = view.nodes.find((item) => item.id === created.n1);
  // An element without a position reads x and y null, at the size it will be drawn.
  assert.deepEqual(added, {
    id: created.n1, title: "하나", type: "장면", body: "**굵게**", props: [], image: null, container: created.group,
    x: null, y: null, width: 244, height: 165,
  });
  assert.deepEqual(view.nodes.find((item) => item.id === created.n3).props, [{ key: "장소", value: "숲" }]);
  // Children keep the order given, not a layout order.
  assert.deepEqual(next.containers.find((item) => item.id === created.group).nodes, [created.n2, created.n1]);
  assert.deepEqual(view.edges.find((item) => item.id === created.e), { id: created.e, from: created.n1, to: created.n3, title: "간다", props: [], directed: false });
  assert.equal(next.start, created.n1);
  assert.deepEqual(next.ends, [created.n3]);
  // Free new elements have no layout; nodes put in a container stack there from its anchor (FCV-053).
  for (const ref of ["n3", "group", "e"]) assert.equal(next.layout[created[ref]], undefined);
  assert.deepEqual(next.layout[created.n2], { dx: 0, dy: 0 });
  assert.deepEqual(next.layout[created.n1], { dx: 0, dy: 165 + 12 });
  assert.deepEqual(next.layout.a, { x: 10, y: 20 });
});

test("edit_canvas: edges join nodes only, a container never, though one an older board holds still reads (FCV-097)", () => {
  changeError(() => applyChanges(seeded(), { add_edges: [{ from: "a", to: "box" }] }), "add_edges[0].to");
  changeError(() => applyChanges(seeded(), {
    add_containers: [{ ref: "g", title: "새 묶음" }], add_edges: [{ from: "g", to: "b", directed: false }],
  }), "add_edges[0].from");
  assert.throws(() => applyChanges(seeded(), { add_edges: [{ from: "a", to: "box" }] }), /edges join nodes only, so connect one of its nodes instead/);
  const older = { ...seeded(), edges: [...seeded().edges, { id: "old", from: "box", to: "a", title: "", props: [] }] };
  assert.deepEqual(readView(validateBoard(older)).edges.find((item) => item.id === "old"), { id: "old", from: "box", to: "a", title: "", props: [], directed: true });
  const { board: renamed } = applyChanges(older, { update_edges: [{ id: "old", title: "예전" }] });
  assert.equal(renamed.edges.find((item) => item.id === "old").title, "예전");
  assert.deepEqual(applyChanges(older, { remove: ["old"] }).board.edges.map((item) => item.id), ["ab"]);
});

test("edit_canvas: changes run in the fixed order whatever order the object lists them in", () => {
  // remove comes after add_edges, so an edge to a node removed in the same call goes with it;
  // start comes after remove, so it cannot name a removed node.
  const { board: next, created } = applyChanges(seeded(), {
    remove: ["b"], add_edges: [{ ref: "e", from: "n", to: "b" }], add_nodes: [{ ref: "n", title: "새" }], update_nodes: [{ id: "n", title: "바뀐" }],
  });
  assert.equal(next.nodes.find((item) => item.id === created.n).title, "바뀐");
  assert.ok(!next.edges.some((edge) => edge.id === created.e));
  changeError(() => applyChanges(seeded(), { start: "b", remove: ["b"] }), "start");
  // place_nodes runs before release_nodes: a node placed and released in one call ends up free.
  const placed = applyChanges(seeded(), { release_nodes: ["a"], place_nodes: [{ node: "a", container: "box", index: 0 }] }).board;
  assert.deepEqual(placed.containers[0].nodes, ["c"]);
  assert.deepEqual(placed.layout.a, undefined);
});

test("edit_canvas: updates change only the given fields; an empty type clears it and directed toggles", () => {
  const start = applyChanges(seeded(), { update_nodes: [{ id: "a", type: "장면" }] }).board;
  const { board: next } = applyChanges(start, {
    update_nodes: [{ id: "a", body: "본문", type: "" }],
    update_containers: [{ id: "box", title: "새 상자", props: [{ key: "막", value: "1" }] }],
    update_edges: [{ id: "ab", title: "선택", directed: false }],
  });
  const a = next.nodes.find((item) => item.id === "a");
  assert.equal(a.title, "A");
  assert.equal(a.body, "본문");
  assert.equal("type" in a, false);
  assert.deepEqual(next.containers[0], { id: "box", title: "새 상자", props: [{ key: "막", value: "1" }], nodes: ["c"] });
  assert.equal(next.edges[0].directed, false);
  assert.equal(applyChanges(next, { update_edges: [{ id: "ab", directed: true }] }).board.edges[0].directed, undefined);
});

test("edit_canvas: place and release move nodes between containers without coordinates", () => {
  const { board: next } = applyChanges(seeded(), { place_nodes: [{ node: "a", container: "box", index: 0 }, { node: "b", container: "box" }] });
  assert.deepEqual(next.containers[0].nodes, ["a", "c", "b"]);
  const released = applyChanges(next, { release_nodes: ["c", "a"] }).board;
  assert.deepEqual(released.containers[0].nodes, ["b"]);
  // The released node keeps its own height but no position, so the open tab places it.
  assert.deepEqual(released.layout.c, { height: 200 });
  assert.equal(released.layout.a, undefined);
  validateBoard(released);
});

const frame = ({ x, y, width, height }) => ({ x, y, width, height });

test("edit_canvas: x, y, width and height apply after every other change, to the board as the call leaves it (FCV-039)", () => {
  const { board: next, created, overlaps } = applyChanges(seeded(), {
    add_nodes: [{ ref: "n", title: "새", x: 10, y: 400, width: 300, height: 120 }],
    update_nodes: [{ id: "c", x: 900, y: 40 }, { id: "a", height: 90 }],
    update_containers: [{ id: "box", x: 600, y: 300, width: 400 }],
    release_nodes: ["c"],
  });
  assert.deepEqual(next.layout[created.n], { x: 10, y: 400, width: 300, height: 120 });
  // c is released in the same call, so it takes a place and keeps its own height.
  assert.deepEqual(next.layout.c, { height: 200, x: 900, y: 40 });
  assert.deepEqual(next.layout.a, { x: 10, y: 20, height: 90 });
  assert.deepEqual(next.layout.box, { x: 600, y: 300, width: 400 });
  assert.deepEqual(overlaps, []);
  validateBoard(next);
  const view = readView(next);
  assert.deepEqual(frame(view.nodes.find((item) => item.id === "c")), { x: 900, y: 40, width: 244, height: 200 });
  // A placed element may move along one axis.
  assert.deepEqual(applyChanges(seeded(), { update_nodes: [{ id: "a", y: 500 }] }).board.layout.a, { x: 10, y: 500 });
  // A contained node moves and resizes freely, and its container wraps it wherever it went (FCV-053).
  const inside = applyChanges(seeded(), { update_nodes: [{ id: "c", x: 700, y: 120, width: 300, height: 300 }] }).board;
  assert.deepEqual(frame(readView(inside).nodes.find((item) => item.id === "c")), { x: 700, y: 120, width: 300, height: 300 });
  assert.deepEqual(frame(readView(inside).containers.find((item) => item.id === "box")), { x: 688, y: 64, width: 324, height: 368 });
  // A container's x and y are its frame's top-left, and its nodes move with it.
  const moved = readView(applyChanges(inside, { update_containers: [{ id: "box", x: 0, y: 500 }] }).board);
  assert.deepEqual(frame(moved.containers.find((item) => item.id === "box")), { x: 0, y: 500, width: 324, height: 368 });
  assert.deepEqual(frame(moved.nodes.find((item) => item.id === "c")), { x: 12, y: 556, width: 300, height: 300 });
  // Moved together in one call, the node still lands where it was asked.
  const both = readView(applyChanges(inside, { update_nodes: [{ id: "c", x: 50, y: 900 }], update_containers: [{ id: "box", x: 0, y: 500 }] }).board);
  assert.deepEqual(frame(both.nodes.find((item) => item.id === "c")), { x: 50, y: 900, width: 300, height: 300 });
});

test("edit_canvas: nodes put in a container in the same call stack at the heights the call gives them (FCV-053)", () => {
  const tall = (ref) => ({ ref, title: ref, height: 400 });
  const grouped = applyChanges(seeded(), {
    add_nodes: [tall("n1"), tall("n2"), tall("n3")], add_containers: [{ ref: "g", title: "g", x: 0, y: 600, children: ["n1", "n2", "n3"] }],
  });
  assert.deepEqual(grouped.overlaps, []);
  assert.deepEqual(["n1", "n2", "n3"].map((ref) => grouped.board.layout[grouped.created[ref]].dy), [0, 412, 824]);
  const placed = applyChanges(seeded(), {
    add_nodes: [tall("n1"), tall("n2")], place_nodes: [{ node: "n1", container: "box" }, { node: "n2", container: "box" }],
  });
  assert.deepEqual(placed.overlaps, []);
  // A taller node already in a container pushes the ones below it down.
  const c = elementFrame(placed.board, "c");
  const grown = applyChanges(placed.board, { update_nodes: [{ id: "c", height: c.height + 100 }] });
  assert.equal(elementFrame(grown.board, placed.created.n1).y, elementFrame(placed.board, placed.created.n1).y + 100);
  assert.deepEqual(grown.overlaps, []);
});

test("edit_canvas: a container with nodes takes no width, a node in a container without a position no place, and an element without a position needs x and y together (FCV-053)", () => {
  changeError(() => applyChanges(seeded(), { update_containers: [{ id: "box", width: 500 }] }), "update_containers[0].width");
  changeError(() => applyChanges(seeded(), {
    add_containers: [{ ref: "g", title: "g" }], add_nodes: [{ ref: "n", title: "n", x: 5, y: 5 }], place_nodes: [{ node: "n", container: "g" }],
  }), "add_nodes[0].x");
  changeError(() => applyChanges(seeded(), { add_nodes: [{ ref: "n", title: "n", x: 5 }] }), "add_nodes[0].y");
  changeError(() => applyChanges(seeded(), { add_containers: [{ ref: "g", title: "g", y: 5 }] }), "add_containers[0].x");
  // A node placed and removed in the same call is no error.
  assert.equal(applyChanges(seeded(), { update_nodes: [{ id: "b", x: 1, y: 1 }], remove: ["b"] }).board.layout.b, undefined);
});

test("edit_canvas: overlaps lists free elements that overlap after the call but not before, a grown container too", () => {
  // a is drawn at 10,20 and b at 300,20, both 244 × 165.
  const moved = applyChanges(seeded(), { update_nodes: [{ id: "b", x: 100 }] });
  assert.deepEqual(moved.overlaps, [{ ids: ["b", "a"], titles: ["B", "A"] }]);
  assert.deepEqual(applyChanges(moved.board, { update_nodes: [{ id: "b", x: 120 }] }).overlaps, []);
  // A node without a position is not checked.
  assert.deepEqual(applyChanges(seeded(), { add_nodes: [{ title: "n" }] }).overlaps, []);
  // The container ends at y 288; a node added to it makes it reach b below.
  const below = applyChanges(seeded(), { update_nodes: [{ id: "b", x: 600, y: 320 }] });
  assert.deepEqual(below.overlaps, []);
  assert.deepEqual(applyChanges(below.board, { place_nodes: [{ node: "a", container: "box" }] }).overlaps, [{ ids: ["box", "b"], titles: ["상자", "B"] }]);
  // Nodes in one container are checked against each other, never against what is outside it (FCV-053).
  const two = applyChanges(seeded(), { place_nodes: [{ node: "a", container: "box" }] }).board;
  const c = elementFrame(two, "c");
  assert.deepEqual(applyChanges(two, { update_nodes: [{ id: "a", x: c.x + 20, y: c.y + 20 }] }).overlaps, [{ ids: ["a", "c"], titles: ["A", "C"] }]);
});

test("edit_canvas: frames gives where every created, moved or resized element landed, grown containers and pushed nodes too (FCV-057)", () => {
  const frame = (result, id) => result.frames.find((item) => item.id === id);
  const added = applyChanges(seeded(), {
    add_nodes: [{ ref: "n", title: "새", x: 40, y: 400 }, { ref: "loose", title: "자리 없음" }],
    update_nodes: [{ id: "c", height: 260 }],
  });
  // c grew, so its container grew; a and b did not change.
  assert.deepEqual(added.frames.map((item) => item.id).sort(), ["box", "c", added.created.loose, added.created.n].sort());
  assert.deepEqual(frame(added, added.created.n), { id: added.created.n, x: 40, y: 400, width: 244, height: 165 });
  assert.deepEqual(frame(added, added.created.loose), { id: added.created.loose, x: null, y: null, width: 244, height: 165 });
  assert.equal(frame(added, "c").height, 260);
  assert.equal(frame(added, "box").height, elementFrame(added.board, "box").height);
  // A node growing in a stack pushes the one below it, which is listed as moved.
  const stacked = applyChanges(seeded(), { add_nodes: [{ ref: "d", title: "D" }], place_nodes: [{ node: "d", container: "box" }] });
  const pushed = applyChanges(stacked.board, { update_nodes: [{ id: "c", height: 300 }] });
  assert.equal(frame(pushed, stacked.created.d).y, elementFrame(stacked.board, stacked.created.d).y + 100);
  // Text alone moves nothing, so the answer carries no frames.
  assert.deepEqual(applyChanges(seeded(), { update_nodes: [{ id: "a", title: "에이" }] }).frames, []);
});

test("edit_canvas: near places an element beside another, a chain in call order, aligned by side (FCV-058)", () => {
  const right = { side: "right" };
  const chain = applyChanges(seeded(), {
    // b and the container move out of the way first: x and y apply before near.
    update_nodes: [{ id: "b", x: 10, y: 900 }], update_containers: [{ id: "box", x: 10, y: 1300 }],
    add_nodes: [
      { ref: "n1", title: "하나", near: { of: "a", ...right } },
      { ref: "n2", title: "둘", near: { of: "n1", ...right, gap: 40 } },
      { ref: "n3", title: "셋", near: { of: "n2", side: "below" } },
    ],
  });
  const at = (ref) => elementFrame(chain.board, chain.created[ref] ?? ref);
  assert.deepEqual([at("n1").x, at("n1").y], [10 + 244 + 80, 20]);
  assert.deepEqual([at("n2").x, at("n2").y], [at("n1").x + 244 + 40, 20]);
  assert.deepEqual([at("n3").x, at("n3").y], [at("n2").x, 20 + 165 + 80]);
  const left = applyChanges(seeded(), { add_nodes: [{ ref: "l", title: "왼", near: { of: "a", side: "left" } }, { ref: "u", title: "위", near: { of: "a", side: "above", gap: 0 } }] });
  assert.deepEqual([elementFrame(left.board, left.created.l).x, elementFrame(left.board, left.created.l).y], [10 - 80 - 244, 20]);
  assert.deepEqual([elementFrame(left.board, left.created.u).x, elementFrame(left.board, left.created.u).y], [10, 20 - 165]);
  assert.deepEqual(chain.overlaps, []);
});

test("edit_canvas: an element beside a new one placed with near waits for it, whatever their order; a loop is refused (FCV-058)", () => {
  // add_nodes run before add_containers, yet the node lands beside the container once that has its place.
  const { board: next, created } = applyChanges(seeded(), {
    add_nodes: [{ ref: "n", title: "옆", near: { of: "g", side: "below" } }],
    add_containers: [{ ref: "g", title: "새 묶음", near: { of: "a", side: "below" } }],
  });
  const group = elementFrame(next, created.g);
  assert.deepEqual([group.x, group.y], [10, 20 + 165 + 80]);
  assert.deepEqual([elementFrame(next, created.n).x, elementFrame(next, created.n).y], [10, group.y + group.height + 80]);
  changeError(() => applyChanges(seeded(), {
    add_nodes: [{ ref: "p", title: "p", near: { of: "q", side: "right" } }, { ref: "q", title: "q", near: { of: "p", side: "left" } }],
  }), "add_nodes[0].near.of");
});

test("edit_canvas: near moves on past whatever stands in the way, an element added since the read too (FCV-058)", () => {
  // b (x 300) and the container (x 600) stand where a node right of a would go, so it lands past both.
  const { board: next, created, overlaps, frames } = applyChanges(seeded(), { add_nodes: [{ ref: "n", title: "새", near: { of: "a", side: "right" } }] });
  const box = elementFrame(next, "box");
  assert.deepEqual(frames.find((item) => item.id === created.n), { id: created.n, x: box.x + box.width + 80, y: 20, width: 244, height: 165 });
  assert.deepEqual(overlaps, []);
  // Inside a container a node meets only its siblings: beside c, the free node a is no obstacle.
  const inside = applyChanges(seeded(), {
    add_nodes: [{ ref: "d", title: "D", near: { of: "c", side: "right" } }], place_nodes: [{ node: "d", container: "box" }],
  });
  const c = elementFrame(inside.board, "c");
  assert.deepEqual([elementFrame(inside.board, inside.created.d).x, elementFrame(inside.board, inside.created.d).y], [c.x + c.width + 80, c.y]);
  assert.ok(elementFrame(inside.board, "box").width > box.width);
  assert.deepEqual(inside.overlaps, []);
});

test("edit_canvas: near refuses x or y with it, a target without a position and the element itself (FCV-058)", () => {
  changeError(() => applyChanges(seeded(), { add_nodes: [{ title: "n", x: 0, near: { of: "a", side: "right" } }] }), "add_nodes[0].near");
  changeError(() => applyChanges(seeded(), { add_nodes: [{ ref: "p", title: "p" }, { title: "n", near: { of: "p", side: "right" } }] }), "add_nodes[1].near.of");
  changeError(() => applyChanges(seeded(), { update_nodes: [{ id: "a", near: { of: "a", side: "below" } }] }), "update_nodes[0].near.of");
  changeError(() => applyChanges(seeded(), { update_containers: [{ id: "box", near: { of: "c", side: "below" } }] }), "update_containers[0].near.of");
  assert.throws(() => applyChanges(seeded(), { add_nodes: [{ title: "n", near: { of: "nothing", side: "right" } }] }), (error) => error.path === "add_nodes[0].near.of");
});

test("edit_canvas: fit_height marks a node to fit its text, with a guess that grows with the text, until a height is set (FCV-059)", () => {
  const long = "긴 문장이 이어지는 본문입니다. ".repeat(40);
  const { board: next, created, frames } = applyChanges(seeded(), {
    add_nodes: [{ ref: "n", title: "길다", body: long, fit_height: true, x: 0, y: 600 }],
    update_nodes: [{ id: "a", fit_height: true }],
  });
  const n = frames.find((item) => item.id === created.n);
  assert.equal(n.fit_pending, true);
  assert.ok(n.height > 400 && n.height <= 1000, String(n.height));
  // A short node keeps at least the default height.
  assert.equal(frames.find((item) => item.id === "a").height, 165);
  assert.equal(next.layout[created.n].fit, true);
  assert.equal(readView(next).nodes.find((item) => item.id === created.n).fit_pending, true);
  // A height given later, or fit_height: false, ends the mark.
  assert.equal(applyChanges(next, { update_nodes: [{ id: created.n, height: 300 }] }).board.layout[created.n].fit, undefined);
  const dropped = applyChanges(next, { update_nodes: [{ id: created.n, fit_height: false }] }).board;
  assert.equal(dropped.layout[created.n].fit, undefined);
  assert.equal(elementFrame(dropped, created.n).height, n.height);
  changeError(() => applyChanges(seeded(), { update_nodes: [{ id: "a", height: 200, fit_height: true }] }), "update_nodes[0].fit_height");
});

test("edit_canvas: each failing change is named by its path", () => {
  changeError(() => applyChanges(seeded(), { add_nodes: [{ ref: "x", title: "1" }, { ref: "x", title: "2" }] }), "add_nodes[1].ref");
  changeError(() => applyChanges(seeded(), { add_nodes: [{ ref: "a", title: "1" }] }), "add_nodes[0].ref");
  changeError(() => applyChanges(seeded(), { add_nodes: [{ title: "1", props: [{ key: "k", value: "1" }, { key: " k", value: "2" }] }] }), "add_nodes[0].props");
  changeError(() => applyChanges(seeded(), { update_nodes: [{ id: "box", title: "x" }] }), "update_nodes[0].id");
  changeError(() => applyChanges(seeded(), { add_containers: [{ title: "x", children: ["a", "ghost"] }] }), "add_containers[0].children[1]");
  changeError(() => applyChanges(seeded(), { add_containers: [{ title: "x", children: ["a", "a"] }] }), "add_containers[0].children");
  changeError(() => applyChanges(seeded(), { update_containers: [{ id: "a" }] }), "update_containers[0].id");
  changeError(() => applyChanges(seeded(), { place_nodes: [{ node: "a", container: "b" }] }), "place_nodes[0].container");
  changeError(() => applyChanges(seeded(), { release_nodes: ["ghost"] }), "release_nodes[0]");
  changeError(() => applyChanges(seeded(), { add_edges: [{ from: "a", to: "b" }, { from: "a", to: "ghost" }] }), "add_edges[0]");
  changeError(() => applyChanges(seeded(), { add_edges: [{ from: "b", to: "a" }, { from: "a", to: "ghost" }] }), "add_edges[1].to");
  changeError(() => applyChanges(seeded(), { add_edges: [{ from: "a", to: "a" }] }), "add_edges[0].to");
  changeError(() => applyChanges(seeded(), { update_edges: [{ id: "a" }] }), "update_edges[0].id");
  changeError(() => applyChanges(seeded(), { remove: ["a", "ghost"] }), "remove[1]");
  changeError(() => applyChanges(seeded(), { start: "box" }), "start");
  changeError(() => applyChanges(seeded(), { ends: { add: ["a"], remove: ["ghost"] } }), "ends.remove[0]");
  // propsError's own message is passed on.
  assert.throws(() => applyChanges(seeded(), { add_nodes: [{ title: "1", props: [{ key: " ", value: "" }] }] }), /add_nodes\[0\]\.props: 속성 이름을 입력하세요\./);
});

test("edit_canvas: a rejected call leaves the board it was given untouched", () => {
  const original = seeded();
  const copy = structuredClone(original);
  assert.throws(() => applyChanges(original, {
    add_nodes: [{ ref: "n", title: "새" }], remove: ["a"], add_edges: [{ from: "n", to: "ghost" }],
  }));
  assert.deepEqual(original, copy);
});

const story = () => board({
  nodes: [
    node("hall", "산장 내부1", { body: "사냥꾼은 가지고 있는 석궁을 겨눈다.\n사냥꾼의 석궁과 칼이 벽에 걸려 있다.\n서큐버스가 웃는다." }),
    node("notes", "참고", { body: "aaa $1 끝" }),
  ],
});

test("edit_canvas: body edits replace text in order, literally, and echo each change with the words around it", () => {
  const { board: after, edited } = applyChanges(story(), {
    update_nodes: [
      { id: "hall", edits: [{ old_text: "가지고 있는 석궁을", new_text: "가지고 있는 총을" }, { old_text: "석궁과", new_text: "총과" }] },
      { id: "notes", edits: [{ old_text: "$1", new_text: "$& $$" }] },
    ],
  });
  assert.equal(after.nodes[0].body, "사냥꾼은 가지고 있는 총을 겨눈다.\n사냥꾼의 총과 칼이 벽에 걸려 있다.\n서큐버스가 웃는다.");
  assert.equal(after.nodes[1].body, "aaa $& $$ 끝");
  assert.deepEqual(edited, [
    { node: "hall", edit: "update_nodes[0].edits[0]", before: "사냥꾼은 가지고 있는 석궁을 겨눈다.", after: "사냥꾼은 가지고 있는 총을 겨눈다." },
    { node: "hall", edit: "update_nodes[0].edits[1]", before: "사냥꾼의 석궁과 칼이 벽에 걸려 있다.", after: "사냥꾼의 총과 칼이 벽에 걸려 있다." },
    { node: "notes", edit: "update_nodes[1].edits[0]", before: "aaa $1 끝", after: "aaa $& $$ 끝" },
  ]);
  // The context stops at the line and at 40 characters, and a long replaced text is shortened in the echo.
  const long = board({ nodes: [node("n", "N", { body: `${"가".repeat(60)}X${"나".repeat(60)}` })] });
  const [echo] = applyChanges(long, { update_nodes: [{ id: "n", edits: [{ old_text: "X", new_text: "Y".repeat(300) }] }] }).edited;
  assert.equal(echo.before, `${"가".repeat(40)}X${"나".repeat(40)}`);
  assert.equal(echo.after, `${"가".repeat(40)}${"Y".repeat(100)}…${"Y".repeat(100)}${"나".repeat(40)}`);
  // Without edits the answer has none.
  assert.deepEqual(applyChanges(story(), { update_nodes: [{ id: "hall", title: "x" }] }).edited, []);
});

test("edit_canvas: a body edit must match exactly once, after the earlier edits, and never comes with body", () => {
  const refused = (changes, code, path, message) => assert.throws(() => applyChanges(story(), changes), (error) => {
    assert.deepEqual([error.code, error.path], [code, path]);
    if (message) assert.match(error.message, message);
    return true;
  });
  refused({ update_nodes: [{ id: "hall", edits: [{ old_text: "활", new_text: "총" }] }] }, "text_not_found", "update_nodes[0].edits[0].old_text", /node "hall"/);
  refused({ update_nodes: [{ id: "hall", edits: [{ old_text: "석궁", new_text: "총" }] }] }, "text_ambiguous", "update_nodes[0].edits[0].old_text", /found 2 times/);
  // Overlapping occurrences count: "aa" is twice in "aaa".
  refused({ update_nodes: [{ id: "notes", edits: [{ old_text: "aa", new_text: "b" }] }] }, "text_ambiguous", "update_nodes[0].edits[0].old_text", /found 2 times/);
  // The second edit sees the first one's result: "석궁을" is gone by then.
  refused({ update_nodes: [{ id: "hall", edits: [{ old_text: "석궁을", new_text: "총을" }, { old_text: "석궁을", new_text: "총을" }] }] }, "text_not_found", "update_nodes[0].edits[1].old_text");
  refused({ update_nodes: [{ id: "hall", body: "새 본문", edits: [{ old_text: "석궁을", new_text: "총을" }] }] }, "invalid_change", "update_nodes[0].edits", /body or edits/);
  const original = story();
  const copy = structuredClone(original);
  assert.throws(() => applyChanges(original, { update_nodes: [{ id: "hall", edits: [{ old_text: "석궁을", new_text: "총을" }, { old_text: "활", new_text: "총" }] }] }));
  assert.deepEqual(original, copy);
});

test("find_text: the exact text, letter case ignored, one entry per line across titles, bodies and props", () => {
  const searched = board({
    nodes: [
      node("hall", "석궁 보관실", { body: "석궁을 들고 석궁과 함께\n다른 줄\n그의 석궁.", props: [{ key: "무기", value: "석궁" }] }),
      node("plain", "Crossbow", { body: "a crossbow (x.y)" }),
    ],
    containers: [{ id: "box", title: "석궁 장", props: [], nodes: [] }],
    edges: [{ id: "e", from: "hall", to: "plain", title: "석궁을 쏜다", props: [] }],
  });
  const result = findText(searched, "석궁");
  assert.equal(result.total, 7);
  assert.deepEqual(result.matches.map(({ kind, id, field, line, count }) => [kind, id, field, line, count]), [
    ["node", "hall", "title", 1, 1], ["node", "hall", "body", 1, 2], ["node", "hall", "body", 3, 1], ["node", "hall", "props.무기", 1, 1],
    ["container", "box", "title", 1, 1], ["edge", "e", "title", 1, 1],
  ]);
  assert.equal(result.matches[1].text, "석궁을 들고 석궁과 함께");
  assert.equal(result.matches[1].title, "석궁 보관실");
  // A long line is cut without a marker, so every piece of the text is in the body as written.
  const longLine = board({ nodes: [node("n", "N", { body: `${"가".repeat(60)}석궁${"나".repeat(60)}` })] });
  const [cut] = findText(longLine, "석궁").matches;
  assert.equal(cut.text, `${"가".repeat(40)}석궁${"나".repeat(40)}`);
  assert.ok(longLine.nodes[0].body.includes(cut.text));
  assert.equal(result.truncated, undefined);
  assert.deepEqual(findText(searched, "CROSSBOW").matches.map((match) => match.field), ["title", "body"]);
  // Not a pattern: the dot and the brackets match only themselves.
  assert.equal(findText(searched, "(x.y)").total, 1);
  assert.equal(findText(searched, "x?y").total, 0);
  // At most 200 lines come back.
  const many = board({ nodes: [node("n", "N", { body: Array.from({ length: 250 }, (_, index) => `줄 ${index} 석궁`).join("\n") })] });
  const capped = findText(many, "석궁");
  assert.deepEqual([capped.total, capped.matches.length, capped.truncated], [250, 200, true]);
});

test("read view with bodies keeps every node but only the asked bodies, and the rest show body_length", () => {
  const view = readView(story(), ["notes"]);
  assert.deepEqual(view.nodes.map((item) => [item.id, item.body, item.body_length]), [["hall", undefined, 53], ["notes", "aaa $1 끝", undefined]]);
  assert.deepEqual(readView(story(), []).nodes.map((item) => item.body_length), [53, 8]);
  assert.equal(readView(story()).nodes[0].body_length, undefined);
});

test("read view gives nodes and containers their drawn frames, leaves out styling, viewport and decorations, and lists the outline", () => {
  const view = readView(seeded());
  assert.deepEqual(Object.keys(view).sort(), ["containers", "edges", "ends", "nodes", "outline", "start"]);
  assert.deepEqual(view.outline, ["a", "b", { container: "box", children: ["c"] }]);
  // The container's height follows its node: header 56, c's 200, padding 12.
  assert.deepEqual(view.containers, [{ id: "box", title: "상자", props: [], children: ["c"], x: 600, y: 20, width: 268, height: 268 }]);
  assert.deepEqual(view.nodes.map(frame), [
    { x: 10, y: 20, width: 244, height: 165 },
    { x: 300, y: 20, width: 244, height: 165 },
    // A contained node is drawn at its container's offset and width, whatever its own layout holds.
    { x: 612, y: 76, width: 244, height: 200 },
  ]);
  const odd = board({ nodes: [node("a", "A")], layout: { a: { x: 10.6, y: -3.2, width: 250.5, fill: "#fff" } } });
  assert.deepEqual(readView(odd).nodes.map((item) => Object.keys(item).includes("fill")), [false]);
  assert.deepEqual(frame(readView(odd).nodes[0]), { x: 11, y: -3, width: 251, height: 165 });
});

test("errors map to { code, message, retryable, next_tool } with an English message", () => {
  const cases = [
    [{ status: 412 }, "stale_revision", true, "read_canvas"],
    [{ status: 404 }, "not_found", false, "list_projects"],
    [{ code: "ENOENT" }, "not_found", false, "list_projects"],
    [{ status: 409 }, "conflict", false, "list_projects"],
    [{ status: 409, code: "legacy_canvas" }, "legacy_canvas", false, "list_projects"],
    [{ status: 404, code: "node_not_found" }, "node_not_found", false, "read_canvas"],
    [{ status: 404, code: "snapshot_not_found" }, "snapshot_not_found", false, "list_canvas_versions"],
    [{ status: 404, code: "file_not_found" }, "file_not_found", false, "list_image_candidates"],
    [{ status: 400, code: "unknown_file" }, "unknown_file", false, "list_image_candidates"],
    [{ status: 409, code: "has_refines" }, "has_refines", false, "list_image_candidates"],
    [{ status: 400, code: "invalid_set" }, "invalid_set", false, "list_image_candidates"],
    [{ status: 400, code: "invalid_request" }, "invalid_request", false, "help"],
    [{ status: 400 }, "bad_request", false, "read_canvas"],
    [{ status: 413, code: "too_large" }, "too_large", false, "read_canvas"],
  ];
  for (const [thrown, code, retryable, next] of cases) {
    const answer = toolError(Object.assign(new Error("한국어 메시지"), thrown), "edit_canvas");
    assert.deepEqual(Object.keys(answer), ["code", "message", "retryable", "next_tool"]);
    assert.deepEqual([answer.code, answer.retryable, answer.next_tool], [code, retryable, next], code);
    assert.doesNotMatch(answer.message, /[가-힣]/, code);
  }
  for (const code of ["has_refines", "duplicate"]) {
    assert.notEqual(toolError({ code }).message, code);
  }
  const change = toolError(Object.assign(new Error("add_edges[2].to: no node"), { code: "invalid_change" }));
  assert.deepEqual(change, { code: "invalid_change", message: "add_edges[2].to: no node", retryable: false, next_tool: "read_canvas" });
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(toolError(new Error("disk on fire"), "read_canvas"), {
      code: "internal", message: "The server could not read or write its files. Try the same call again.", retryable: true, next_tool: "read_canvas",
    });
  } finally {
    console.error = quiet;
  }
});

test("arguments are checked against each tool's inputSchema and the first problem is named", () => {
  const edit = toolList.find((tool) => tool.name === "edit_canvas").inputSchema;
  const base = { project_id: "p", canvas_id: "c", revision: "r" };
  assert.equal(schemaError(edit, { ...base, changes: {} }), null);
  assert.equal(schemaError(edit, base), "changes is required");
  assert.equal(schemaError(edit, { ...base, changes: { add_edges: [{ from: "a" }] } }), "changes.add_edges[0].to is required");
  assert.equal(schemaError(edit, { ...base, changes: { place_nodes: [{ node: "a", container: "b", index: -1 }] } }), "changes.place_nodes[0].index must be at least 0");
  assert.equal(schemaError(edit, { ...base, changes: { start: 3 } }), "changes.start must be string or null");
  assert.equal(schemaError(edit, { ...base, changes: { update_nodes: [{ id: "a", width: 23.5 }] } }), "changes.update_nodes[0].width must be at least 24");
  assert.equal(schemaError(edit, { ...base, changes: { update_containers: [{ id: "b", x: 2_000_000 }] } }), "changes.update_containers[0].x must be at most 1000000");
  assert.equal(schemaError(edit, { ...base, changes: { update_containers: [{ id: "b", height: 300 }] } }), "changes.update_containers[0].height is not a known argument");
  assert.equal(schemaError(edit, { ...base, changes: { add_nodes: [{ title: "n", x: -12.5, y: 40, height: 400 }] } }), null);
  assert.equal(schemaError(edit, { ...base, changes: { move: [] } }), "changes.move is not a known argument");
  assert.equal(schemaError(edit, { ...base, changes: { add_nodes: [{ title: "n", near: { of: "a", side: "right", gap: 40 } }] } }), null);
  assert.match(schemaError(edit, { ...base, changes: { add_containers: [{ title: "g", near: { of: "a", side: "inside" } }] } }), /^changes\.add_containers\[0\]\.near\.side must be one of/);
  assert.equal(schemaError(edit, { ...base, changes: { update_nodes: [{ id: "a", near: { side: "right" } }] } }), "changes.update_nodes[0].near.of is required");
  const view = toolList.find((tool) => tool.name === "view_image").inputSchema;
  assert.match(schemaError(view, { project_id: "p", file: "abc" }), /^file is not in the right form/);
});

test("copyElements copies nodes and containers with the edges among them under new ids, and lists the edges left behind (FCV-065)", async () => {
  const { copyElements } = await import("../backend/mcp-edit.mjs");
  const source = seeded();
  const target = board({ nodes: [node("t", "있던 것")], layout: { t: { x: 2000, y: 0 } }, start: "t" });
  const copied = copyElements(source, ["a", "box"], target);
  // a, the container and its node c come across; b stays, so a→b is left behind.
  assert.deepEqual(Object.keys(copied.ids).sort(), ["a", "box", "c"]);
  assert.deepEqual(copied.left, [{ id: "ab", from: "a", to: "b", title: "" }]);
  assert.deepEqual(copied.removable.sort(), ["a", "box", "c"]);
  const next = copied.board;
  assert.equal(next.nodes.length, 3);
  assert.equal(next.start, "t");
  const a = next.nodes.find((item) => item.id === copied.ids.a);
  assert.equal(a.title, "A");
  assert.deepEqual(elementFrame(next, copied.ids.a), elementFrame(source, "a"));
  assert.deepEqual(elementFrame(next, copied.ids.c), elementFrame(source, "c"));
  assert.deepEqual(next.containers.find((item) => item.id === copied.ids.box).nodes, [copied.ids.c]);
  assert.equal(copied.frames.length, 3);
  // A node out of a container that stays comes out free where it was drawn; `at` moves the copies together.
  const alone = copyElements(source, ["c"], target, { at: { x: 100, y: 900 } });
  assert.deepEqual([elementFrame(alone.board, alone.ids.c).x, elementFrame(alone.board, alone.ids.c).y], [100, 900]);
  assert.equal(containerOfId(alone.board, alone.ids.c), undefined);
  const moved = copyElements(source, ["a", "b"], target, { offset: { x: 0, y: 500 } });
  assert.equal(elementFrame(moved.board, moved.ids.b).y, 520);
  assert.equal(moved.board.edges.length, 1);
  assert.throws(() => copyElements(source, ["nothing"], target), (error) => error.path === "ids[0]");
});

const containerOfId = (board, id) => board.containers.find((item) => item.nodes.includes(id))?.id;

test("findImages: every word must match across name, prompt, model and node titles, NFD names too, named matches first (FCV-101)", () => {
  const meta = (id, name, prompt, storedAt, model) => ({
    id: id.repeat(64), original: { mimeType: "image/png", bytes: 1, ...(name && { name }) },
    generation: { ...(prompt && { prompt }), ...(model && { model }) }, stored: { storedAt },
  });
  const metas = [
    meta("a", "등대-새벽.png".normalize("NFD"), "바다 위 등대", "2026-12-01T00:00:00Z"),
    meta("b", null, "새벽 등대, 안개", "2026-12-03T00:00:00Z", "Noise-1"),
    meta("c", "부두.png", "밤의 부두", "2026-12-02T00:00:00Z"),
  ];
  const uses = new Map([["c".repeat(64), [{ node_title: "등대지기의 새벽" }]]]);
  const ids = (result) => result.images.map(({ meta: { id } }) => id[0]);
  // a's name holds both words, so it leads; b (prompt) and c (its node's title) follow, newest first.
  const both = findImages(metas, uses, "새벽 등대");
  assert.deepEqual([both.total, ids(both)], [3, ["a", "b", "c"]]);
  assert.deepEqual(both.images.map(({ matchedIn }) => matchedIn), [["name", "prompt"], ["prompt"], ["node"]]);
  assert.deepEqual(ids(findImages(metas, uses, "NOISE-1 안개")), ["b"]);
  // Words may match in different places (c: 부두 in its name, 등대 in its node's title), but every one must.
  assert.deepEqual(ids(findImages(metas, uses, "등대 부두.png")), ["c"]);
  assert.deepEqual(ids(findImages(metas, uses, "등대 우주선")), []);
  assert.deepEqual(findImages(metas, uses, "   "), { total: 0, images: [] });
  const capped = findImages(metas, uses, "새벽", 2);
  assert.deepEqual([capped.total, capped.images.length], [3, 2]);
});

