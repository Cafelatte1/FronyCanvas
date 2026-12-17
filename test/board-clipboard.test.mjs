import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyBoard } from "../shared/board.mjs";
import { clipboardText, insertComponents, readClipboardText, selectedComponents } from "../frontend/src/board-clipboard.js";

test("copied selections use the FronyCanvas prefix and MyCanvas copies still paste", () => {
  const board = emptyBoard();
  assert.ok(clipboardText(board).startsWith("FronyCanvas selection v1\n"));
  // A v1 selection copied before FCV-017, under the old name, pastes as v2.
  const legacy = readClipboardText("MyCanvas selection v1\n" + JSON.stringify({
    type: "mycanvas-board", version: 1, files: {}, startSceneId: "a", viewport: { x: 0, y: 0, zoom: 1 },
    items: [
      { id: "a", type: "scene", x: 0, y: 0, width: 244, height: 165, title: "가" },
      { id: "b", type: "scene", x: 300, y: 0, width: 244, height: 165, title: "나" },
      { id: "memo", type: "text", x: 0, y: 200, width: 200, height: 40, text: "메모" },
    ],
    links: [{ id: "ab", from: "a", to: "b", kind: "story", label: "간다" }],
  }));
  assert.equal(legacy?.type, "fronycanvas-board");
  assert.equal(legacy.version, 2);
  // Its text decoration arrives as a node (FCV-033).
  assert.deepEqual(legacy.nodes.map((node) => [node.title, node.body]), [["가", ""], ["나", ""], ["", "메모"]]);
  assert.deepEqual(legacy.decorations, []);
  assert.deepEqual(legacy.edges.map((edge) => edge.title), ["간다"]);
  assert.equal(readClipboardText("plain text"), null);
});

const png = { mimeType: "image/png", name: "p.png", dataURL: "data:image/png;base64,iVBORw0KGgo=" };
const node = (id, fields = {}) => ({ id, title: id, body: "", props: [], ...fields });
const source = {
  ...emptyBoard(),
  nodes: [node("a", { image: "pic" }), node("b"), node("c"), node("d")],
  containers: [{ id: "box", title: "상자", nodes: ["b", "c"], props: [] }],
  edges: [
    { id: "ab", from: "a", to: "box", title: "들어간다", props: [] },
    { id: "cd", from: "c", to: "d", title: "", props: [] },
  ],
  start: "a",
  ends: ["c"],
  layout: { a: { x: 0, y: 0, width: 244, height: 165 }, box: { x: 300, y: 10 }, d: { x: 900, y: 0 }, ab: { color: "#123456" } },
  files: { pic: png },
};

test("a copied fragment carries selected containers with their children, the edges among them and used files", () => {
  const fragment = selectedComponents(source, ["a", "box"]);
  assert.equal(fragment.version, 2);
  assert.deepEqual(fragment.nodes.map((item) => item.id), ["a", "b", "c"]);
  assert.deepEqual(fragment.containers.map((item) => item.id), ["box"]);
  assert.deepEqual(fragment.edges.map((item) => item.id), ["ab"]);
  assert.deepEqual(fragment.decorations, []);
  assert.deepEqual(Object.keys(fragment.files), ["pic"]);
  assert.equal(fragment.start, "a");
  assert.deepEqual(fragment.ends, ["c"]);
  assert.deepEqual(Object.keys(fragment.layout).sort(), ["a", "ab", "box"]);
  assert.equal(selectedComponents(source, []), null);
});

test("pasting a fragment gives fresh ids, offsets free positions and keeps the board valid", () => {
  const fragment = selectedComponents(source, ["a", "box"]);
  const { board, selection } = insertComponents(source, fragment, { x: 10, y: 20 });
  assert.equal(board.nodes.length, 7);
  assert.equal(board.containers.length, 2);
  const pasted = board.containers[1];
  assert.notEqual(pasted.id, "box");
  assert.deepEqual(board.layout[pasted.id], { x: 310, y: 30 });
  const copyOfA = board.nodes[4];
  assert.equal(copyOfA.title, "a");
  assert.equal(copyOfA.image, "pic");
  assert.deepEqual(board.edges.at(-1), { id: board.edges.at(-1).id, from: copyOfA.id, to: pasted.id, title: "들어간다", props: [] });
  assert.equal(board.layout[board.edges.at(-1).id].color, "#123456");
  assert.equal(board.start, "a");
  assert.deepEqual(board.ends, ["c", pasted.nodes[1]]);
  assert.deepEqual(selection.items.sort(), [copyOfA.id, pasted.id].sort());
});

test("pasting into an empty board takes the fragment's start", () => {
  const fragment = selectedComponents(source, ["a", "box"]);
  const { board } = insertComponents(emptyBoard(), fragment, { x: 0, y: 0 });
  assert.equal(board.start, board.nodes[0].id);
});

test("a fragment that refers to stored images keeps its refs when pasted or duplicated", () => {
  const stored = "c".repeat(64);
  const board = {
    ...emptyBoard(),
    nodes: [node("a", { image: stored }), node("b", { image: stored })],
    layout: { a: { x: 0, y: 0 }, b: { x: 300, y: 0 } },
  };
  const fragment = selectedComponents(board, ["a", "b"]);
  assert.deepEqual(fragment.files, {});
  const { board: next } = insertComponents(board, fragment, { x: 25, y: 25 });
  assert.deepEqual(next.nodes.map((item) => item.image), [stored, stored, stored, stored]);
  assert.deepEqual(next.files, {});
});

test("a node's memo goes along when copied, pasted or duplicated (FCV-078)", () => {
  const board = { ...emptyBoard(), nodes: [node("a", { memo: "owner note" })], layout: { a: { x: 0, y: 0 } } };
  const fragment = readClipboardText(clipboardText(selectedComponents(board, ["a"])));
  const { board: next } = insertComponents(board, fragment, { x: 25, y: 25 });
  assert.deepEqual(next.nodes.map((item) => item.memo), ["owner note", "owner note"]);
});
