import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addRefine, addRetrieval, emptySet, finalCandidates, lineage, locate, maxPicks, maxRefine, maxRetrieval,
  removeRefine, removeRetrieval, retrievalCode, setFiles, setPicked, summary, validateImageSet,
} from "../shared/image-set.mjs";

const at = "2026-12-14T10:00:00.000Z";
const file = (n) => n.toString(16).padStart(64, "0");
const refused = (action, status, code) => assert.throws(action, (error) => {
  assert.equal(error.status, status);
  assert.equal(error.code, code);
  assert.match(error.message, /[가-힣]/);
  return true;
});

function filled(count) {
  let set = emptySet("scene-1");
  for (let n = 1; n <= count; n += 1) set = addRetrieval(set, file(n), at);
  return set;
}

test("an empty set has the stored shape and passes validation", () => {
  const set = emptySet("scene-1");
  assert.deepEqual(set, { schema: 1, node: "scene-1", retrieval: [], refine: {} });
  assert.deepEqual(validateImageSet(set), set);
  assert.deepEqual(summary(set), { retrieval: 0, picked: 0, refine: 0 });
  assert.deepEqual(finalCandidates(set), []);
});

test("addRetrieval appends without changing the input and refuses duplicates, bad ids and the 21st file", () => {
  const set = emptySet("n");
  const next = addRetrieval(set, file(1), at);
  assert.deepEqual(set.retrieval, []);
  assert.deepEqual(next.retrieval, [{ file: file(1), addedAt: at, picked: false }]);
  refused(() => addRetrieval(next, file(1), at), 409, "duplicate");
  refused(() => addRetrieval(next, "not-a-sha", at), 400, "unknown_file");
  const full = filled(maxRetrieval);
  assert.equal(full.retrieval.length, 20);
  refused(() => addRetrieval(full, file(99), at), 409, "retrieval_full");
  assert.equal(retrievalCode(full, file(4)), "R-04");
  assert.equal(retrievalCode(full, file(20)), "R-20");
  assert.equal(retrievalCode(full, file(99)), null);
});

test("setPicked focuses up to four, refuses a fifth and an unknown file, and is a no-op when unchanged (FCV-070)", () => {
  let set = filled(5);
  set = setPicked(set, file(1), true);
  assert.equal(setPicked(set, file(1), true), set);
  for (const n of [2, 3, 5]) set = setPicked(set, file(n), true);
  assert.equal(maxPicks, 4);
  refused(() => setPicked(set, file(4), true), 409, "picks_full");
  refused(() => setPicked(set, file(9), true), 400, "unknown_file");
  refused(() => setPicked(set, file(1), "yes"), 400, "invalid_request");
  set = setPicked(set, file(1), false);
  assert.deepEqual(set.retrieval.map((item) => item.picked), [false, true, true, false, true]);
  assert.deepEqual(summary(setPicked(set, file(4), true)), { retrieval: 5, picked: 4, refine: 0 });
});

test("addRefine links up to four unique files to any Retrieval image and refuses the fifth (FCV-068, FCV-070)", () => {
  let set = setPicked(filled(2), file(2), true);
  assert.equal(addRefine(set, file(1), file(50), at).refine[file(1)].length, 1);
  refused(() => addRefine(set, file(9), file(50), at), 400, "unknown_file");
  refused(() => addRefine(set, file(2), file(2), at), 409, "duplicate");
  for (let n = 1; n <= maxRefine; n += 1) set = addRefine(set, file(2), file(100 + n), at);
  refused(() => addRefine(set, file(2), file(101), at), 409, "duplicate");
  refused(() => addRefine(set, file(2), file(200), at), 409, "refine_full");
  refused(() => addRefine(set, file(2), "x", at), 400, "unknown_file");
  assert.deepEqual(set.refine[file(2)][0], { file: file(101), addedAt: at });
  assert.deepEqual(summary(set), { retrieval: 2, picked: 1, refine: 4 });
  // A pick saved with five, before the limit was four, still loads and takes no more.
  const older = validateImageSet({ ...set, refine: { [file(2)]: [...set.refine[file(2)], { file: file(105), addedAt: at }] } });
  assert.equal(older.refine[file(2)].length, 5);
  refused(() => addRefine(older, file(2), file(200), at), 409, "refine_full");
  assert.throws(() => validateImageSet({ ...older, refine: { [file(2)]: [...older.refine[file(2)], { file: file(106), addedAt: at }] } }));
});

test("an image with Refine images can lose its focus but not be removed until they are gone (FCV-070)", () => {
  let set = setPicked(filled(3), file(2), true);
  set = addRefine(set, file(2), file(40), at);
  assert.deepEqual(setPicked(set, file(2), false).refine[file(2)].map((item) => item.file), [file(40)]);
  refused(() => removeRetrieval(set, file(2)), 409, "has_refines");
  assert.throws(() => removeRetrieval(set, file(2)), { message: "다듬은 이미지를 먼저 빼세요" });
  refused(() => removeRefine(set, file(2), file(41)), 400, "unknown_file");
  refused(() => removeRefine(set, file(9), file(40)), 400, "unknown_file");
  set = removeRefine(set, file(2), file(40));
  assert.deepEqual(set.refine, {});
  set = removeRetrieval(set, file(2));
  assert.deepEqual(set.retrieval.map((item) => item.file), [file(1), file(3)]);
  refused(() => removeRetrieval(set, file(2)), 400, "unknown_file");
  // Removing a picked file without Refine images is allowed.
  assert.equal(removeRetrieval(setPicked(set, file(3), true), file(3)).retrieval.length, 1);
});

test("finalCandidates, locate and lineage name every image, Refine images after their own, focus or not (FCV-070)", () => {
  let set = filled(12);
  set = setPicked(set, file(11), true);
  set = addRefine(addRefine(set, file(4), file(80), at), file(4), file(81), at);
  set = addRefine(set, file(11), file(90), at);
  const listed = finalCandidates(set).map(({ code, parentCode }) => [code, parentCode]);
  assert.equal(listed.length, 15);
  assert.deepEqual(listed.slice(3, 6), [["R-04", null], ["R-04-1", "R-04"], ["R-04-2", "R-04"]]);
  assert.deepEqual(listed.slice(12, 14), [["R-11", null], ["R-11-1", "R-11"]]);
  // A code does not move when the focus does.
  assert.equal(locate(setPicked(set, file(11), false), file(90)).code, "R-11-1");
  assert.equal(lineage(set, file(81)), "R-04 → R-04-2");
  assert.equal(lineage(set, file(4)), "R-04");
  assert.equal(lineage(set, file(7)), "R-07");
  assert.equal(lineage(set, file(99)), null);
  assert.equal(locate(set, file(90)).parent, file(11));
  assert.deepEqual(setFiles(set).length, 15);
});

test("validateImageSet keeps a stored set and refuses any broken limit or shape", () => {
  let set = setPicked(filled(3), file(1), true);
  set = addRefine(set, file(1), file(30), at);
  assert.deepEqual(validateImageSet(JSON.parse(JSON.stringify(set))), set);
  // `picked` may be left out of a stored item; it reads as false.
  const { picked: _, ...plain } = set.retrieval[1];
  assert.equal(validateImageSet({ ...set, retrieval: [set.retrieval[0], plain, set.retrieval[2]] }).retrieval[1].picked, false);
  const broken = [
    null,
    { ...set, schema: 2 },
    { ...set, node: "../x" },
    { ...set, retrieval: [...set.retrieval, set.retrieval[0]] },
    { ...set, retrieval: [{ ...set.retrieval[0], addedAt: "yesterday" }] },
    { ...set, retrieval: [{ ...set.retrieval[0], file: "abc" }] },
    { ...filled(21 - 1), retrieval: [...filled(20).retrieval, { file: file(77), addedAt: at }] },
    { ...filled(5), retrieval: filled(5).retrieval.map((item) => ({ ...item, picked: true })) },
    { ...set, refine: { [file(9)]: [{ file: file(30), addedAt: at }] } },
    { ...set, refine: { [file(1)]: [{ file: file(30), addedAt: at }, { file: file(30), addedAt: at }] } },
    { ...set, refine: { [file(1)]: Array.from({ length: 6 }, (_, n) => ({ file: file(300 + n), addedAt: at })) } },
    { ...set, refine: [] },
  ];
  for (const value of broken) refused(() => validateImageSet(value), 400, "invalid_set");
});
