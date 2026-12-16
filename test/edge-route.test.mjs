import { test } from "node:test";
import assert from "node:assert/strict";
import { edgeRoute, facingSides } from "../shared/edge-route.js";

const card = (x, y, width = 244, height = 165) => ({ x, y, width, height });
const a = card(0, 0);

test("an edge leaves and enters by the sides that face each other, horizontal on a near tie (FCV-064)", () => {
  assert.deepEqual(facingSides(a, card(400, 0)), ["right", "left"]);
  assert.deepEqual(facingSides(a, card(-400, 0)), ["left", "right"]);
  assert.deepEqual(facingSides(a, card(0, 300)), ["bottom", "top"]);
  assert.deepEqual(facingSides(a, card(0, -300)), ["top", "bottom"]);
  // Diagonal: the wider gap wins, and a near tie goes horizontal.
  assert.deepEqual(facingSides(a, card(300, 500)), ["bottom", "top"]);
  assert.deepEqual(facingSides(a, card(300, 220)), ["right", "left"]);
  // Stacked in one container, 12 px apart.
  assert.deepEqual(facingSides(a, card(0, 177)), ["bottom", "top"]);
  // Overlapping or nested frames face no way.
  assert.equal(facingSides(card(-12, -56, 268, 233), a), null);
});

test("a backward edge leaves by the left and enters by the right, clear of both cards (FCV-064)", () => {
  const route = edgeRoute(card(400, 0), a);
  assert.deepEqual(route.sides, ["left", "right"]);
  assert.deepEqual(route.start, { x: 400, y: 82.5 });
  assert.deepEqual(route.end, { x: 244, y: 82.5 });
  assert.ok(Math.abs(route.endAngle - Math.PI) < 0.01, String(route.endAngle));
});

test("an edge past a card in the way goes round it, out of the same side of both ends (FCV-064)", () => {
  // Three stacked cards: a to c would cross b, so it bulges out to the right past all three.
  const b = card(0, 177);
  const c = card(0, 354);
  const route = edgeRoute(a, c, [b]);
  assert.deepEqual(route.sides, ["right", "right"]);
  assert.ok(route.label.x > 244 + 20, JSON.stringify(route.label));
  // In a row: a to the third card goes under or over the middle one.
  const row = edgeRoute(a, card(760, 0), [card(380, 0)]);
  assert.equal(row.sides[0], row.sides[1]);
  assert.ok(["bottom", "top"].includes(row.sides[0]));
  assert.ok(row.label.y > 165 + 20 || row.label.y < -20, JSON.stringify(row.label));
  // With nothing in the way the straight way stays.
  assert.deepEqual(edgeRoute(a, card(760, 0)).sides, ["right", "left"]);
});

test("a container and its own node, and edges both ways between one pair, stay apart (FCV-064)", () => {
  const box = card(-12, -56, 268, 233);
  assert.deepEqual(edgeRoute(box, a).sides, ["right", "right"]);
  // A card further right is no reason to loop out the other way.
  assert.deepEqual(edgeRoute(box, a, [card(500, -56)]).sides, ["right", "right"]);
  const b = card(450, 0);
  const there = edgeRoute(a, b, [], -14);
  const back = edgeRoute(b, a, [], 14);
  assert.notEqual(there.start.y, back.end.y);
  assert.ok(Math.abs(there.label.y - back.label.y) >= 28, `${there.label.y} ${back.label.y}`);
});
