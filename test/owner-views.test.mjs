import { test } from "node:test";
import assert from "node:assert/strict";
import { ownerView, showView, viewFor } from "../backend/owner-views.mjs";

test("the owner's view is the latest a visible tab reported, gone when it hides or stops renewing (FCV-060)", () => {
  const canvas = "p/views";
  assert.equal(ownerView(canvas, 0), null);
  showView(canvas, "tab-one", { x: 10.4, y: -20.6, width: 1200, height: 800 }, 1000);
  showView(canvas, "tab-two", { x: 500, y: 500, width: 600, height: 400 }, 2000);
  assert.deepEqual(ownerView(canvas, 2500), { x: 500, y: 500, width: 600, height: 400 });
  showView(canvas, "tab-two", null, 3000);
  assert.deepEqual(ownerView(canvas, 3000), { x: 10, y: -21, width: 1200, height: 800 });
  assert.equal(ownerView(canvas, 1000 + viewFor), null);
});
