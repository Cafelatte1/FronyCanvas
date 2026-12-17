import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateBoard, validateBoard, validateBoardV1, validateBoardV2 } from "../shared/board.mjs";
import { exampleProject } from "../frontend/src/project-files.js";

const png = { mimeType: "image/png", name: "cover.png", dataURL: "data:image/png;base64,iVBORw0KGgo=" };

function v1Board(fields = {}) {
  return { type: "fronycanvas-board", version: 1, items: [], links: [], files: {}, startSceneId: null, viewport: { x: 0, y: 0, zoom: 1 }, ...fields };
}

function v2Board(fields = {}) {
  return {
    type: "fronycanvas-board", version: 2, nodes: [], containers: [], edges: [], start: null, ends: [],
    layout: {}, decorations: [], files: {}, viewport: { x: 0, y: 0, zoom: 1 }, ...fields,
  };
}

const node = (id, fields = {}) => ({ id, title: id, body: "", props: [], ...fields });
const rejects = (board) => assert.throws(() => validateBoardV2(board), (error) => error.status === 400);

const scene = {
  id: "scene", type: "scene", x: 10, y: 20, width: 244, height: 165, title: "산장 발견", markdown: "### Beats",
  fileId: "cover", name: "산장", fill: "#fff", stroke: "#000", color: "#111", fontSize: 18, fontFamily: "sans",
  textAlign: "center", roughness: 1, strokeWidth: 2, angle: 5,
};
const decorationsV1 = [
  { id: "text", type: "text", x: 1, y: 2, width: 3, height: 4, text: "메모", fontSize: 20, fontFamily: "mono", name: "t" },
  { id: "rect", type: "rect", x: 1, y: 2, width: 3, height: 4, text: "", stroke: "#101010", roughness: 0, fill: "#eee" },
  { id: "ellipse", type: "ellipse", x: 1, y: 2, width: 3, height: 4, angle: 30, strokeWidth: 3 },
  { id: "diamond", type: "diamond", x: 1, y: 2, width: 3, height: 4, textAlign: "right", color: "#222" },
  { id: "image", type: "image", x: 1, y: 2, width: 3, height: 4, fileId: "photo" },
  { id: "stroke", type: "stroke", x: 1, y: 2, width: 3, height: 4, points: [[0, 0], [1, 1]], arrowhead: true },
];
const fullV1 = v1Board({
  files: { cover: png, photo: png },
  startSceneId: "scene",
  endSceneIds: ["other", "rect", "other", "missing"],
  items: [scene, { id: "other", type: "scene", x: 0, y: 0, width: 1, height: 1 }, ...decorationsV1],
  links: [
    { id: "late", from: "scene", to: "other", kind: "story", label: "늦게", order: 9 },
    { id: "plain", from: "other", to: "scene", kind: "story" },
    { id: "story", from: "scene", to: "other", kind: "story", label: "들어간다", note: "메모", name: "선택", color: "#23395B", order: 2 },
    { id: "note-link", from: "text", to: "scene", kind: "annotation", label: "주석", color: "#888", name: "n", note: "x", order: 3 },
  ],
});

test("migration maps every v1 field and the result passes v2 validation", () => {
  const before = structuredClone(fullV1);
  const migrated = migrateBoard(validateBoardV1(fullV1));
  assert.deepEqual(fullV1, before);
  assert.deepEqual(validateBoardV2(migrated), migrated);
  assert.equal(migrated.type, "fronycanvas-board");
  assert.equal(migrated.version, 2);
  assert.deepEqual(migrated.nodes[0], {
    id: "scene", title: "산장 발견", body: "### Beats", image: "cover", props: [{ key: "이름", value: "산장" }],
  });
  assert.deepEqual(migrated.layout.scene, {
    x: 10, y: 20, width: 244, height: 165, fill: "#fff", stroke: "#000", color: "#111", fontSize: 18,
    fontFamily: "sans", textAlign: "center", roughness: 1, strokeWidth: 2, angle: 5,
  });
  assert.deepEqual(migrated.nodes[1], { id: "other", title: "", body: "", props: [] });
  assert.deepEqual(migrated.layout.other, { x: 0, y: 0, width: 1, height: 1 });
  assert.deepEqual(migrated.decorations.slice(0, 6), decorationsV1);
  assert.deepEqual(migrated.decorations[6], { kind: "link", id: "note-link", from: "text", to: "scene", label: "주석", color: "#888", name: "n", note: "x" });
  assert.deepEqual(migrated.edges, [
    { id: "story", from: "scene", to: "other", title: "들어간다", props: [{ key: "메모", value: "메모" }, { key: "이름", value: "선택" }] },
    { id: "late", from: "scene", to: "other", title: "늦게", props: [] },
    { id: "plain", from: "other", to: "scene", title: "", props: [] },
  ]);
  assert.deepEqual(migrated.layout.story, { color: "#23395B" });
  assert.equal(migrated.layout.late, undefined);
  assert.equal(migrated.start, "scene");
  assert.deepEqual(migrated.ends, ["other"]);
  assert.deepEqual(migrated.containers, []);
  assert.equal(migrated.files, fullV1.files);
  assert.deepEqual(migrated.viewport, fullV1.viewport);
});

test("story edges keep their relative order when orders tie or are missing", () => {
  const links = ["a", "b", "c", "d"].map((linkId, index) => ({
    id: linkId, from: "one", to: "two", kind: "story", ...(index % 2 === 0 ? {} : { order: 10_000 - 1 }),
  }));
  links.push({ id: "first", from: "two", to: "one", kind: "story", order: 1 });
  const board = v1Board({
    items: [{ id: "one", type: "scene", x: 0, y: 0, width: 1, height: 1 }, { id: "two", type: "scene", x: 0, y: 0, width: 1, height: 1 }],
    links,
  });
  assert.deepEqual(migrateBoard(board).edges.map((edge) => edge.id), ["first", "b", "d", "a", "c"]);
});

test("a board without endSceneIds and an empty scene name migrate to no ends and no props", () => {
  const migrated = migrateBoard(v1Board({ items: [{ id: "s", type: "scene", x: 0, y: 0, width: 1, height: 1, name: "" }] }));
  assert.deepEqual(migrated.ends, []);
  assert.deepEqual(migrated.nodes[0].props, []);
  validateBoardV2(migrated);
});

test("legacy mycanvas-board boards migrate and v2 validation rewrites the legacy type", () => {
  const legacy = v1Board({ type: "mycanvas-board", items: [{ id: "note", type: "text", x: 80, y: 80, width: 220, height: 64, text: "옛 메모" }] });
  const migrated = migrateBoard(validateBoardV1(legacy));
  assert.equal(migrated.type, "fronycanvas-board");
  validateBoardV2(migrated);
  assert.equal(validateBoardV2({ ...v2Board(), type: "mycanvas-board" }).type, "fronycanvas-board");
});

// Copied from test/e2e/workspace.spec.mjs, plus the v1 sample project from before FCV-017.
const e2eBoards = [
  {
    type: "fronycanvas-board", version: 1,
    items: [
      { id: "opening", type: "scene", x: 80, y: 180, width: 244, height: 165, title: "낯선 편지", markdown: "문 앞에서 **오래된 편지**를 발견한다." },
      { id: "read", type: "scene", x: 440, y: 80, width: 244, height: 165, title: "편지를 읽는다", markdown: "지도 한 장이 들어 있다." },
      { id: "leave", type: "scene", x: 440, y: 300, width: 244, height: 165, title: "편지를 둔다", markdown: "다음 날 편지가 사라져 있다." },
      { id: "box", type: "rect", x: 45, y: 30, width: 300, height: 85, text: "" },
      { id: "note", type: "text", x: 90, y: 35, width: 230, height: 75, text: "여기에 자유롭게 메모해요", fontSize: 20 },
    ],
    links: [
      { id: "read-choice", from: "opening", to: "read", kind: "story", label: "열어 본다" },
      { id: "leave-choice", from: "opening", to: "leave", kind: "story", label: "그대로 둔다" },
    ],
    files: {}, startSceneId: "opening", viewport: { x: 30, y: 30, zoom: 0.85 },
  },
  v1Board({ type: "mycanvas-board", items: [{ id: "note", type: "text", x: 80, y: 80, width: 220, height: 64, text: "옛 메모" }] }),
  v1Board({ items: [{ id: "rect", type: "rect", x: 120, y: 130, width: 420, height: 220, stroke: "#101010", roughness: 0 }] }),
  v1Board({
    items: ["text", "rect", "ellipse", "diamond"].map((type, index) => ({
      id: type, type, x: 60 + index % 2 * 300, y: 95 + Math.floor(index / 2) * 200,
      width: 220, height: 155, text: "## 제목", textAlign: type === "text" ? "right" : "center",
    })),
  }),
  v1Board({
    startSceneId: "scene",
    items: [
      { id: "scene", type: "scene", x: 40, y: 30, width: 320, height: 300, title: "장면", markdown: "### Assets" },
      { id: "hand", type: "text", x: 400, y: 30, width: 220, height: 330, text: "1. 하나" },
      { id: "mono", type: "text", x: 660, y: 30, width: 220, height: 330, text: "1. 하나", fontFamily: "mono" },
    ],
  }),
  v1Board({
    files: { cover: { mimeType: "image/png", name: "cover.png", dataURL: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/pkAAAAASUVORK5CYII=" } },
    startSceneId: "two",
    items: [
      { id: "one", type: "scene", x: 50, y: 100, width: 155, height: 90, title: "선택 장면", fileId: "cover" },
      { id: "two", type: "scene", x: 275, y: 100, width: 155, height: 90, title: "이동 장면" },
      { id: "outside", type: "scene", x: 530, y: 100, width: 155, height: 90, title: "나머지 장면" },
    ],
    links: [
      { id: "inside", from: "one", to: "two", kind: "story", label: "이어가기", note: "분기 메모" },
      { id: "outside-link", from: "two", to: "outside", kind: "story", label: "다른 길" },
    ],
  }),
  v1Board({
    items: [
      { id: "one", type: "rect", x: 120, y: 160, width: 100, height: 80 },
      { id: "two", type: "rect", x: 320, y: 160, width: 100, height: 80 },
    ],
  }),
];

test("the old sample and the e2e fixture boards validate after migration", () => {
  for (const board of e2eBoards) {
    const migrated = migrateBoard(validateBoardV1(board));
    assert.deepEqual(validateBoardV2(migrated), migrated);
  }
  const sample = migrateBoard(e2eBoards[0]);
  assert.deepEqual(sample.edges.map((edge) => edge.title), ["열어 본다", "그대로 둔다"]);
  assert.equal(sample.start, "opening");
});

test("the sample project is a v2 board showing containers, types, props, ends and an undirected edge", () => {
  const sample = exampleProject.canvases[0].board;
  assert.deepEqual(validateBoardV2(sample), sample);
  assert.deepEqual(sample.containers.map((container) => [container.title, container.nodes.length]), [["1막", 3]]);
  assert.equal(sample.start, "opening");
  assert.equal(sample.ends.length, 2);
  assert.ok(sample.edges.some((edge) => edge.directed === false));
  assert.ok(sample.edges.filter((edge) => edge.title).length >= 3);
  assert.ok(sample.nodes.some((node) => node.props.length) && sample.nodes.every((node) => node.type));
});

test("validateBoard migrates v1, passes v2 through and refuses anything else with a 400", () => {
  const v1 = e2eBoards[5];
  const before = structuredClone(v1);
  assert.deepEqual(validateBoard(v1), migrateBoard(validateBoardV1(v1)));
  assert.deepEqual(v1, before);
  assert.equal(validateBoard({ ...v1, type: "mycanvas-board" }).version, 2);
  assert.deepEqual(validateBoard(v2Board()), v2Board());
  for (const bad of [null, [], { ...v2Board(), version: 3 }, { ...v1, items: "x" }]) {
    assert.throws(() => validateBoard(bad), (error) => error.status === 400);
  }
});

test("validateBoard turns legacy decorations into nodes and annotation links into undirected edges", () => {
  const before = structuredClone(fullV1);
  const board = validateBoard(fullV1);
  assert.deepEqual(fullV1, before);
  assert.deepEqual(board.decorations, []);
  assert.deepEqual(board.nodes.map((item) => item.id), ["scene", "other", "text", "rect", "ellipse", "diamond", "image"]);
  assert.deepEqual(board.nodes[2], { id: "text", title: "", body: "메모", props: [{ key: "이름", value: "t" }] });
  assert.deepEqual(board.nodes[3], { id: "rect", title: "", body: "", props: [] });
  assert.deepEqual(board.nodes[6], { id: "image", title: "", body: "", image: "photo", props: [] });
  // Same place and width at the default height; the old look stays behind, so every converted card reads like any other node.
  for (const id of ["text", "rect", "ellipse", "diamond", "image"]) assert.deepEqual(board.layout[id], { x: 1, y: 2, width: 3 });
  assert.deepEqual(board.edges.at(-1), {
    id: "note-link", from: "text", to: "scene", title: "주석", directed: false,
    props: [{ key: "메모", value: "x" }, { key: "이름", value: "n" }],
  });
  assert.deepEqual(board.layout["note-link"], { color: "#888" });
  assert.deepEqual(board.edges.map((edge) => edge.id), ["story", "late", "plain", "note-link"]);
  assert.equal(board.start, "scene");
  assert.deepEqual(board.ends, ["other"]);
  // A stored board converts the same way on every read, and a converted board passes through.
  assert.deepEqual(validateBoard(fullV1), board);
  assert.deepEqual(validateBoard(board), board);
});

test("a stored v2 board with decorations converts too, dropping strokes and the links that touched them", () => {
  const board = validateBoard(v2Board({
    nodes: [node("n")],
    decorations: [
      { id: "pen", type: "stroke", x: 0, y: 0, width: 3, height: 4, points: [[0, 0], [1, 1]] },
      { id: "memo", type: "text", x: 5, y: 6, width: 7, height: 8, text: "메모" },
      { kind: "link", id: "to-pen", from: "memo", to: "pen" },
      { kind: "link", id: "to-node", from: "memo", to: "n", label: "설명" },
    ],
  }));
  assert.deepEqual(board.nodes.map((item) => item.id), ["n", "memo"]);
  assert.deepEqual(board.edges, [{ id: "to-node", from: "memo", to: "n", title: "설명", directed: false, props: [] }]);
  assert.deepEqual(board.layout, { memo: { x: 5, y: 6, width: 7 } });
  assert.deepEqual(board.decorations, []);
});

test("v1 boards v2 cannot express fail v2 validation instead of being repaired", () => {
  const items = [{ id: "a", type: "scene", x: 0, y: 0, width: 1, height: 1 }, { id: "b", type: "scene", x: 0, y: 0, width: 1, height: 1 }];
  rejects(migrateBoard(validateBoardV1(v1Board({ items, links: [{ id: "a", from: "a", to: "b", kind: "story" }] }))));
  rejects(migrateBoard(validateBoardV1(v1Board({ items, links: [{ id: "loop", from: "a", to: "a", kind: "story" }] }))));
});

test("v2 accepts a board without layout entries and edges between any nodes and containers", () => {
  const board = v2Board({
    nodes: [node("n1"), node("n2"), node("n3")],
    containers: [{ id: "c1", title: "1막", nodes: ["n2"], props: [] }, { id: "c2", title: "", type: "시퀀스", nodes: [], props: [] }],
    edges: [
      { id: "nn", from: "n1", to: "n3", title: "", props: [] },
      { id: "nc", from: "n1", to: "c1", title: "", props: [], directed: false },
      { id: "cn", from: "c1", to: "n3", title: "", props: [] },
      { id: "cc", from: "c1", to: "c2", title: "", type: "선택", props: [{ key: "조건", value: "" }] },
    ],
    start: "n1",
    ends: ["n1"],
  });
  assert.deepEqual(validateBoardV2(board), board);
  validateBoardV2({
    ...board,
    layout: {
      n1: { x: 1, y: 2, width: 3, height: 4, fill: "#fff", stroke: "#000", color: "#111", fontSize: 18, fontFamily: "mono", textAlign: "left", roughness: 2, strokeWidth: 1, angle: 0 },
      c1: { x: 1, y: 2, width: 300, fill: "#fff", stroke: "#000", color: "#111" },
      nn: { color: "#23395B" },
      n2: {},
    },
  });
});

const base = () => v2Board({
  nodes: [node("n1"), node("n2")],
  containers: [{ id: "c1", title: "", nodes: [], props: [] }, { id: "c2", title: "", nodes: [], props: [] }],
  edges: [{ id: "e1", from: "n1", to: "n2", title: "", props: [] }],
  decorations: [{ id: "d1", type: "rect", x: 0, y: 0, width: 1, height: 1 }],
});

test("v2 rejects a container that lists a container", () => {
  validateBoardV2(base());
  const board = base();
  board.containers[0].nodes = ["c2"];
  rejects(board);
});

test("v2 rejects a node in two containers", () => {
  const board = base();
  board.containers[0].nodes = ["n1"];
  board.containers[1].nodes = ["n1"];
  rejects(board);
});

test("v2 rejects a node listed twice in one container", () => {
  const board = base();
  board.containers[0].nodes = ["n1", "n1"];
  rejects(board);
});

test("v2 rejects an id used by two kinds of element", () => {
  rejects({ ...base(), containers: [{ id: "n1", title: "", nodes: [], props: [] }] });
  rejects({ ...base(), edges: [{ id: "c1", from: "n1", to: "n2", title: "", props: [] }] });
  rejects({ ...base(), decorations: [{ id: "e1", type: "rect", x: 0, y: 0, width: 1, height: 1 }] });
  rejects({ ...base(), decorations: [...base().decorations, { kind: "link", id: "n2", from: "d1", to: "n1" }] });
});

test("v2 rejects an edge with a missing endpoint", () => {
  rejects({ ...base(), edges: [{ id: "e1", from: "n1", to: "gone", title: "", props: [] }] });
  rejects({ ...base(), edges: [{ id: "e1", from: "d1", to: "n1", title: "", props: [] }] });
});

test("v2 rejects an edge from an element to itself", () => {
  rejects({ ...base(), edges: [{ id: "e1", from: "c1", to: "c1", title: "", props: [] }] });
});

test("v2 rejects directed: true", () => {
  rejects({ ...base(), edges: [{ id: "e1", from: "n1", to: "n2", title: "", props: [], directed: true }] });
});

test("v2 rejects a duplicate prop key", () => {
  const board = base();
  board.nodes[0].props = [{ key: "장소", value: "a" }, { key: "장소", value: "b" }];
  rejects(board);
});

test("v2 rejects an empty or untrimmed prop key", () => {
  const board = base();
  board.edges[0].props = [{ key: "", value: "a" }];
  rejects(board);
  board.edges[0].props = [{ key: " 장소", value: "a" }];
  rejects(board);
});

test("v2 rejects more than 200 props", () => {
  const board = base();
  board.containers[0].props = Array.from({ length: 201 }, (_, index) => ({ key: "k" + index, value: "" }));
  rejects(board);
  board.containers[0].props.pop();
  validateBoardV2(board);
});

test("v2 rejects a layout key with no element", () => {
  rejects({ ...base(), layout: { gone: { x: 1 } } });
  rejects({ ...base(), layout: { d1: { x: 1 } } });
});

test("v2 rejects an unknown layout field", () => {
  rejects({ ...base(), layout: { n1: { x: 1, opacity: 1 } } });
  rejects({ ...base(), layout: { c1: { height: 100 } } });
  rejects({ ...base(), layout: { e1: { x: 1 } } });
});

test("v2 rejects start or ends pointing at a container", () => {
  rejects({ ...base(), start: "c1" });
  rejects({ ...base(), ends: ["c1"] });
});

test("v2 rejects an image that is not in files", () => {
  const board = base();
  board.nodes[0].image = "missing";
  rejects(board);
});

test("v2 keeps a node's memo and refuses one that is not text (FCV-078)", () => {
  const board = v2Board({ nodes: [node("n1", { memo: "Check the ending" }), node("n2")] });
  assert.equal(validateBoardV2(board).nodes[0].memo, "Check the ending");
  rejects(v2Board({ nodes: [node("n1", { memo: 3 })] }));
  rejects(v2Board({ nodes: [node("n1", { memo: "x".repeat(500_001) })] }));
  // Where its note was dragged, from the card's top-left.
  validateBoardV2(v2Board({ nodes: [node("n1", { memo: "a" })], layout: { n1: { memoX: -320, memoY: 240 } } }));
  rejects(v2Board({ nodes: [node("n1")], layout: { n1: { memoX: "left" } } }));
});
