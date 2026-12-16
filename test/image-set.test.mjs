import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addRefine, addRetrieval, emptySet, finalCandidates, lineage, locate, maxRefine, maxRetrieval, refineLetters,
  removeRefine, removeRetrieval, retrievalCode, setFiles, summary, validateImageSet,
} from "../shared/image-set.mjs";

const at = "2026-12-14T10:00:00.000Z";
const file = (n) => n.toString(16).padStart(64, "0");
const refused = (action, status, code) => assert.throws(action, (error) => {
  assert.equal(error.status, status);
  assert.equal(error.code, code);
  assert.match(error.message, /[가-힣]/);
  return true;
});

// The shape a set had before FCV-074: no numbers, no counters.
const legacy = (set) => ({
  schema: set.schema, node: set.node,
  retrieval: set.retrieval.map(({ n: _n, nextRefine: _next, ...item }) => item),
  refine: Object.fromEntries(Object.entries(set.refine).map(([parent, list]) => [parent, list.map(({ n: _n, ...item }) => item)])),
});

function filled(count) {
  let set = emptySet("scene-1");
  for (let n = 1; n <= count; n += 1) set = addRetrieval(set, file(n), at);
  return set;
}

test("an empty set has the stored shape and passes validation", () => {
  const set = emptySet("scene-1");
  assert.deepEqual(set, { schema: 1, node: "scene-1", retrieval: [], refine: {}, next: 1 });
  assert.deepEqual(validateImageSet(set), set);
  assert.deepEqual(summary(set), { retrieval: 0, refine: 0 });
  assert.deepEqual(finalCandidates(set), []);
});

test("addRetrieval appends without changing the input and refuses duplicates, bad ids and the 21st file", () => {
  const set = emptySet("n");
  const next = addRetrieval(set, file(1), at);
  assert.deepEqual(set.retrieval, []);
  assert.deepEqual(next.retrieval, [{ file: file(1), addedAt: at, n: 1, nextRefine: 1 }]);
  assert.equal(next.next, 2);
  refused(() => addRetrieval(next, file(1), at), 409, "duplicate");
  refused(() => addRetrieval(next, "not-a-sha", at), 400, "unknown_file");
  const full = filled(maxRetrieval);
  assert.equal(full.retrieval.length, 20);
  refused(() => addRetrieval(full, file(99), at), 409, "retrieval_full");
  assert.equal(retrievalCode(full, file(4)), "Draft-04");
  assert.equal(retrievalCode(full, file(20)), "Draft-20");
  assert.equal(retrievalCode(full, file(99)), null);
});

test("a Retrieval image stored with picked from the focus days loads and keeps it, in any number (FCV-072)", () => {
  const stored = { ...filled(5), retrieval: filled(5).retrieval.map((item, n) => n === 2 ? item : { ...item, picked: n < 3 }) };
  const set = validateImageSet(JSON.parse(JSON.stringify(stored)));
  assert.deepEqual(set.retrieval.map((item) => item.picked), [true, true, undefined, false, false]);
  assert.equal("picked" in set.retrieval[2], false);
  // A later change keeps the marks as stored and adds none.
  const next = addRefine(addRetrieval(set, file(6), at), file(1), file(60), at);
  assert.deepEqual(validateImageSet(next).retrieval.map((item) => item.picked), [true, true, undefined, false, false, undefined]);
  assert.deepEqual(summary(next), { retrieval: 6, refine: 1 });
  refused(() => validateImageSet({ ...stored, retrieval: [{ ...stored.retrieval[0], picked: "yes" }] }), 400, "invalid_set");
});

test("addRefine links up to four unique files to any Retrieval image and refuses the fifth (FCV-068, FCV-070)", () => {
  let set = filled(2);
  assert.equal(addRefine(set, file(1), file(50), at).refine[file(1)].length, 1);
  refused(() => addRefine(set, file(9), file(50), at), 400, "unknown_file");
  refused(() => addRefine(set, file(2), file(2), at), 409, "duplicate");
  for (let n = 1; n <= maxRefine; n += 1) set = addRefine(set, file(2), file(100 + n), at);
  refused(() => addRefine(set, file(2), file(101), at), 409, "duplicate");
  refused(() => addRefine(set, file(2), file(200), at), 409, "refine_full");
  refused(() => addRefine(set, file(2), "x", at), 400, "unknown_file");
  assert.deepEqual(set.refine[file(2)][0], { file: file(101), addedAt: at, n: 1 });
  assert.deepEqual(summary(set), { retrieval: 2, refine: 4 });
  // A draft saved with five, before the limit was four, still loads, lettered a to e, and takes no more.
  const stored = legacy(set);
  const older = validateImageSet({ ...stored, refine: { [file(2)]: [...stored.refine[file(2)], { file: file(105), addedAt: at }] } });
  assert.equal(older.refine[file(2)].length, 5);
  assert.deepEqual(finalCandidates(older).slice(2).map(({ code }) => code), ["Draft-02a", "Draft-02b", "Draft-02c", "Draft-02d", "Draft-02e"]);
  refused(() => addRefine(older, file(2), file(200), at), 409, "refine_full");
  assert.throws(() => validateImageSet({ ...older, refine: { [file(2)]: [...older.refine[file(2)], { file: file(106), addedAt: at }] } }));
});

test("an image with Refine images cannot be removed until they are gone (FCV-070)", () => {
  let set = filled(3);
  set = addRefine(set, file(2), file(40), at);
  refused(() => removeRetrieval(set, file(2)), 409, "has_refines");
  assert.throws(() => removeRetrieval(set, file(2)), { message: "다듬은 이미지를 먼저 빼세요" });
  refused(() => removeRefine(set, file(2), file(41)), 400, "unknown_file");
  refused(() => removeRefine(set, file(9), file(40)), 400, "unknown_file");
  set = removeRefine(set, file(2), file(40));
  assert.deepEqual(set.refine, {});
  set = removeRetrieval(set, file(2));
  assert.deepEqual(set.retrieval.map((item) => item.file), [file(1), file(3)]);
  refused(() => removeRetrieval(set, file(2)), 400, "unknown_file");
  // The draft after a removed one keeps its code.
  assert.equal(retrievalCode(set, file(3)), "Draft-03");
});

test("finalCandidates, locate and lineage name every image, Refine images after their own (FCV-070)", () => {
  let set = filled(12);
  set = addRefine(addRefine(set, file(4), file(80), at), file(4), file(81), at);
  set = addRefine(set, file(11), file(90), at);
  const listed = finalCandidates(set).map(({ code, parentCode }) => [code, parentCode]);
  assert.equal(listed.length, 15);
  assert.deepEqual(listed.slice(3, 6), [["Draft-04", null], ["Draft-04a", "Draft-04"], ["Draft-04b", "Draft-04"]]);
  assert.deepEqual(listed.slice(12, 14), [["Draft-11", null], ["Draft-11a", "Draft-11"]]);
  assert.equal(locate(set, file(90)).code, "Draft-11a");
  assert.equal(lineage(set, file(81)), "Draft-04 → Draft-04b");
  assert.equal(lineage(set, file(4)), "Draft-04");
  assert.equal(lineage(set, file(7)), "Draft-07");
  assert.equal(lineage(set, file(99)), null);
  assert.equal(locate(set, file(90)).parent, file(11));
  assert.deepEqual(setFiles(set).length, 15);
});

test("validateImageSet keeps a stored set and refuses any broken limit or shape", () => {
  let set = filled(3);
  set = addRefine(set, file(1), file(30), at);
  assert.deepEqual(validateImageSet(JSON.parse(JSON.stringify(set))), set);
  const broken = [
    null,
    { ...set, schema: 2 },
    { ...set, node: "../x" },
    { ...set, retrieval: [...set.retrieval, set.retrieval[0]] },
    { ...set, retrieval: [{ ...set.retrieval[0], addedAt: "yesterday" }] },
    { ...set, retrieval: [{ ...set.retrieval[0], file: "abc" }] },
    { ...filled(20), retrieval: [...filled(20).retrieval, { file: file(77), addedAt: at, n: 21, nextRefine: 1 }], next: 22 },
    { ...set, refine: { [file(9)]: [{ file: file(30), addedAt: at }] } },
    { ...set, refine: { [file(1)]: [{ file: file(30), addedAt: at }, { file: file(30), addedAt: at }] } },
    { ...legacy(set), refine: { [file(1)]: Array.from({ length: 6 }, (_, n) => ({ file: file(300 + n), addedAt: at })) } },
    { ...set, refine: [] },
  ];
  for (const value of broken) refused(() => validateImageSet(value), 400, "invalid_set");
});

test("an image keeps its number for good: a removal leaves a gap and a number is never handed out again (FCV-074)", () => {
  let set = filled(3);
  set = addRefine(addRefine(set, file(2), file(20), at), file(2), file(21), at);
  set = removeRefine(set, file(2), file(20));
  set = removeRetrieval(set, file(3));
  // The last draft and the first refine went; what was added next takes new numbers, not theirs.
  set = addRefine(addRetrieval(set, file(4), at), file(2), file(22), at);
  set = validateImageSet(JSON.parse(JSON.stringify(set)));
  assert.deepEqual(finalCandidates(set).map(({ code }) => code), ["Draft-01", "Draft-02", "Draft-02b", "Draft-02c", "Draft-04"]);
  assert.equal(set.next, 5);
  // Letters run on past z.
  assert.deepEqual([1, 4, 26, 27, 52, 53, 702, 703].map(refineLetters), ["a", "d", "z", "aa", "az", "ba", "zz", "aaa"]);
});

test("a set saved before FCV-074 takes its numbers from its order, the codes it showed then, and keeps them (FCV-074)", () => {
  let built = filled(3);
  built = addRefine(addRefine(built, file(1), file(30), at), file(1), file(31), at);
  const stored = legacy(built);
  const set = validateImageSet(JSON.parse(JSON.stringify(stored)));
  assert.deepEqual(finalCandidates(set).map(({ code }) => code), ["Draft-01", "Draft-01a", "Draft-01b", "Draft-02", "Draft-03"]);
  assert.deepEqual([set.next, set.retrieval[0].nextRefine, set.retrieval[1].nextRefine], [4, 3, 1]);
  // From its first change on, the numbers hold.
  const next = validateImageSet(addRetrieval(removeRetrieval(set, file(2)), file(9), at));
  assert.deepEqual(next.retrieval.map((item) => retrievalCode(next, item.file)), ["Draft-01", "Draft-03", "Draft-04"]);
  // A set numbered only in part, or with a number twice or past its counter, is refused.
  const broken = [
    { ...stored, next: 4 },
    { ...built, retrieval: [legacy(built).retrieval[0], ...built.retrieval.slice(1)] },
    { ...built, retrieval: built.retrieval.map((item) => ({ ...item, n: 1 })) },
    { ...built, next: 3 },
    { ...built, refine: { [file(1)]: built.refine[file(1)].map((item) => ({ ...item, n: 1 })) } },
    { ...built, refine: { [file(1)]: [{ ...built.refine[file(1)][0], n: 3 }] } },
    { ...built, next: 0 },
  ];
  for (const value of broken) refused(() => validateImageSet(value), 400, "invalid_set");
});
