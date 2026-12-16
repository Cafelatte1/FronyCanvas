import { test } from "node:test";
import assert from "node:assert/strict";
import { holdElements, lockedElements, lockFor } from "../backend/element-locks.mjs";

test("a lock lasts 30 s from its last renewal, and a release that arrives late is ignored (FCV-042)", () => {
  const canvas = "p/c";
  holdElements(canvas, "tab-one-1", ["a"], 1, 0);
  assert.deepEqual([...lockedElements(canvas, 1000)], [["a", 29]]);
  holdElements(canvas, "tab-one-1", ["a"], 2, 20_000);
  assert.deepEqual([...lockedElements(canvas, 45_000)], [["a", 5]]);
  // The next element's lock overtook the release of the first: the release changes nothing.
  holdElements(canvas, "tab-one-1", ["b"], 4, 46_000);
  holdElements(canvas, "tab-one-1", [], 3, 46_001);
  assert.deepEqual([...lockedElements(canvas, 46_002).keys()], ["b"]);
  holdElements(canvas, "tab-one-1", [], 5, 47_000);
  assert.equal(lockedElements(canvas, 47_001).size, 0);
  // A tab that stops renewing frees its elements by itself.
  holdElements(canvas, "tab-two-2", ["c"], 1, 50_000);
  assert.equal(lockedElements(canvas, 50_000 + lockFor).size, 0);
});
