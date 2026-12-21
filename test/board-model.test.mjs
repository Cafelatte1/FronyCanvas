import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyBoard, validateBoardV2 } from "../shared/board.mjs";
import { childOffsets, containerPadding } from "../shared/board-graph.js";
import { containerSize, elementFrame, loadBoard, placeMissing, updateElement } from "../frontend/src/board-model.js";

const node = (id, fields = {}) => ({ id, title: id, body: "", props: [], ...fields });

test("elements without a position are placed in rows right of the existing content", () => {
  const board = {
    ...emptyBoard(),
    nodes: [node("a"), node("b"), node("c"), node("d"), node("note")],
    containers: [{ id: "box", title: "", nodes: ["d"], props: [] }],
    layout: { a: { x: 0, y: 50, width: 244, height: 100 }, c: { height: 90 }, note: { x: 600, y: -20, width: 100, height: 30 } },
  };
  const placed = placeMissing(board);
  assert.deepEqual(validateBoardV2(placed), placed);
  assert.deepEqual(placed.layout.b, { x: 780, y: -20 });
  assert.deepEqual(placed.layout.c, { height: 90, x: 780 + 244 + 80, y: -20 });
  assert.deepEqual(placed.layout.box, { x: 780 + (244 + 80) * 2, y: -20 });
  assert.equal(placed.layout.d, undefined);
  assert.equal(placeMissing(placed), placed);
  assert.deepEqual(placeMissing({ ...emptyBoard(), nodes: [node("x")] }).layout.x, { x: 40, y: 40 });
  const many = placeMissing({ ...emptyBoard(), nodes: ["p", "q", "r", "s", "t"].map((id) => node(id)) });
  assert.deepEqual(many.layout.s, { x: 40 + (244 + 80) * 3, y: 40 });
  assert.deepEqual(many.layout.t, { x: 40, y: 40 + 165 + 80 });
});

test("a contained node's frame follows its container's stacking", () => {
  const board = {
    ...emptyBoard(),
    nodes: [node("a"), node("b")],
    containers: [{ id: "box", title: "", nodes: ["a", "b"], props: [{ key: "k", value: "v" }] }],
    layout: { box: { x: 10, y: 20, width: 300 }, a: { height: 100 } },
  };
  const offsets = childOffsets(board, board.containers[0]);
  assert.deepEqual(elementFrame(board, "b"), { x: 10 + offsets[1].x, y: 20 + offsets[1].y, width: 300 - containerPadding * 2, height: 165 });
  assert.deepEqual(containerSize(board, board.containers[0]), { width: 300, height: offsets[1].y + 165 + containerPadding });
});

test("updateElement keeps content and layout apart and never writes what v2 refuses", () => {
  const board = {
    ...emptyBoard(),
    nodes: [node("a", { type: "장면" }), node("b")],
    containers: [{ id: "box", title: "", nodes: ["b"], props: [] }],
    edges: [{ id: "e", from: "a", to: "box", title: "", props: [] }],
    layout: { a: { x: 1, y: 2 } },
  };
  let next = updateElement(board, "a", { title: "새", type: undefined, x: 5, fill: "#fff" });
  next = updateElement(next, "b", { x: 9, y: 9, width: 9, height: 50 });
  next = updateElement(next, "box", { title: "상자", x: 3, y: 4, width: 400, height: 999 });
  next = updateElement(next, "e", { title: "간다", directed: false, color: "#123456" });
  assert.deepEqual(validateBoardV2(next), next);
  assert.deepEqual(next.nodes[0], node("a", { title: "새" }));
  // A contained node takes its own size, and a place only once its container has one (FCV-053).
  assert.deepEqual(next.layout, { a: { x: 5, y: 2, fill: "#fff" }, b: { width: 9, height: 50 }, box: { x: 3, y: 4, width: 400 }, e: { color: "#123456" } });
  assert.equal(next.edges[0].directed, false);
  // Then x and y, in canvas pixels, become its offset under the container's header.
  assert.deepEqual(updateElement(next, "b", { x: 50, y: 100 }).layout.b, { width: 9, height: 50, dx: 50 - 3 - 12, dy: 100 - 4 - 56 });
});

test("loadBoard turns v1, v2 and Excalidraw documents into placed v2 boards", () => {
  const v1 = {
    type: "mycanvas-board", version: 1, files: {}, links: [], startSceneId: "s", endSceneIds: ["s"], viewport: { x: 0, y: 0, zoom: 1 },
    items: [{ id: "s", type: "scene", x: 0, y: 0, width: 244, height: 165, title: "가" }],
  };
  const fromV1 = loadBoard(v1);
  assert.equal(fromV1.version, 2);
  assert.deepEqual([fromV1.start, fromV1.ends], ["s", ["s"]]);
  assert.equal(loadBoard({ ...emptyBoard(), nodes: [node("n")] }).layout.n.x, 40);
  const drawing = loadBoard({
    type: "excalidraw", version: 2, files: {},
    elements: [{ id: "r", type: "rectangle", x: 0, y: 0, width: 10, height: 10 }],
  });
  // Its rectangle arrives as a node at the same place (FCV-033).
  assert.deepEqual(drawing.decorations, []);
  assert.deepEqual(drawing.layout[drawing.nodes[0].id], { x: 0, y: 0, width: 10 });
  assert.throws(() => loadBoard({ type: "nope" }));
});
