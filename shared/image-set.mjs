// A node's image candidates (FCV-024): up to 20 Retrieval images (the app's 시안, Drafts), each with up to 4
// Refine images (다듬기) linked to it, a generator's batch (FCV-068); any image can be the final one (FCV-070).
// A Retrieval image saved while the app had 포커스 may carry `picked`: it still loads and is kept as stored, but
// nothing reads or sets it any more (FCV-072). Each image keeps the number it was added with, named Draft-04 and
// Draft-04b, never reused or shifted (FCV-074). Stored beside the canvas as images/<nodeId>.json; the final
// image is not here but `node.image` in board.json. Pure, so the server and the client share it.
export const IMAGE_SET_SCHEMA = 1;
export const maxRetrieval = 20;
export const maxRefine = 4;
// A set saved before the limit was 4 may hold 5 under one image: it still loads, and takes no more.
const storedRefineLimit = 5;

const sha256 = /^[0-9a-f]{64}$/;
const nodeIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const isoDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code });
}

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isFile = (value) => typeof value === "string" && sha256.test(value);
const isCount = (value) => Number.isInteger(value) && value >= 1 && value <= 1_000_000;
const isTime = (value) => typeof value === "string" && isoDateTime.test(value) && !Number.isNaN(Date.parse(value));
const now = () => new Date().toISOString();

export const isNodeId = (value) => typeof value === "string" && nodeIdPattern.test(value);

// `next` is the number the next Retrieval image takes, and each Retrieval image's `nextRefine` the one its next
// Refine image takes: counters, so a removed image's number is not handed out again (FCV-074).
export function emptySet(nodeId) {
  return { schema: IMAGE_SET_SCHEMA, node: nodeId, retrieval: [], refine: {}, next: 1 };
}

// Returns a clean copy of a stored set, or throws { status: 400, code: "invalid_set" }. A set saved before
// FCV-074 has no numbers at all: it takes them from its order, the codes it showed then, and keeps them from
// its next write on. A set numbered only in part is refused.
export function validateImageSet(set) {
  const invalid = () => fail(400, "invalid_set", "이미지 후보 파일의 형식이 올바르지 않습니다.");
  if (!record(set) || set.schema !== IMAGE_SET_SCHEMA || !isNodeId(set.node) ||
    !Array.isArray(set.retrieval) || !record(set.refine)) invalid();
  const numbered = set.next !== undefined;
  if (numbered && !isCount(set.next)) invalid();
  const seen = new Set();
  const numbers = new Set();
  const retrieval = set.retrieval.map((item, index) => {
    if (!record(item) || !isFile(item.file) || !isTime(item.addedAt) || seen.has(item.file) ||
      (item.picked !== undefined && typeof item.picked !== "boolean")) invalid();
    if (numbered
      ? !isCount(item.n) || !isCount(item.nextRefine) || item.n >= set.next || numbers.has(item.n)
      : item.n !== undefined || item.nextRefine !== undefined) invalid();
    seen.add(item.file);
    const n = numbered ? item.n : index + 1;
    numbers.add(n);
    const kept = { file: item.file, addedAt: item.addedAt, n, nextRefine: numbered ? item.nextRefine : 1 };
    return item.picked === undefined ? kept : { ...kept, picked: item.picked };
  });
  if (retrieval.length > maxRetrieval) invalid();
  const refine = {};
  for (const [parent, list] of Object.entries(set.refine)) {
    const owner = retrieval.find((item) => item.file === parent);
    if (!owner || !Array.isArray(list) || list.length > storedRefineLimit) invalid();
    const files = new Set();
    const taken = new Set();
    refine[parent] = list.map((item, index) => {
      if (!record(item) || !isFile(item.file) || !isTime(item.addedAt) || files.has(item.file)) invalid();
      if (numbered ? !isCount(item.n) || item.n >= owner.nextRefine || taken.has(item.n) : item.n !== undefined) invalid();
      files.add(item.file);
      const n = numbered ? item.n : index + 1;
      taken.add(n);
      return { file: item.file, addedAt: item.addedAt, n };
    });
    if (!numbered) owner.nextRefine = list.length + 1;
    if (!refine[parent].length) delete refine[parent];
  }
  return { schema: IMAGE_SET_SCHEMA, node: set.node, retrieval, refine, next: numbered ? set.next : retrieval.length + 1 };
}

function checkFile(file) {
  if (!isFile(file)) fail(400, "unknown_file", "이미지 id는 64자리 16진수(sha256)여야 합니다.");
}

function retrievalItem(set, file) {
  checkFile(file);
  const item = set.retrieval.find((entry) => entry.file === file);
  if (!item) fail(400, "unknown_file", "이 노드의 시안에 없는 이미지입니다.");
  return item;
}

const refinesOf = (set, file) => set.refine[file] ?? [];

export function addRetrieval(set, file, at = now()) {
  checkFile(file);
  if (set.retrieval.some((item) => item.file === file)) fail(409, "duplicate", "이미 시안에 있는 이미지입니다.");
  if (set.retrieval.length >= maxRetrieval) fail(409, "retrieval_full", `시안에는 ${maxRetrieval}장까지 넣을 수 있습니다.`);
  return { ...set, retrieval: [...set.retrieval, { file, addedAt: at, n: set.next, nextRefine: 1 }], next: set.next + 1 };
}

export function removeRetrieval(set, file) {
  retrievalItem(set, file);
  if (refinesOf(set, file).length) fail(409, "has_refines", "다듬은 이미지를 먼저 빼세요");
  const refine = { ...set.refine };
  delete refine[file];
  return { ...set, retrieval: set.retrieval.filter((item) => item.file !== file), refine };
}

export function addRefine(set, parent, file, at = now()) {
  const owner = retrievalItem(set, parent);
  checkFile(file);
  const list = refinesOf(set, parent);
  if (file === parent || list.some((item) => item.file === file)) fail(409, "duplicate", "이미 이 다듬기 묶음에 있는 이미지입니다.");
  if (list.length >= maxRefine) fail(409, "refine_full", `시안 하나에 다듬은 이미지는 ${maxRefine}장까지 넣을 수 있습니다.`);
  return {
    ...set,
    retrieval: set.retrieval.map((item) => item === owner ? { ...item, nextRefine: item.nextRefine + 1 } : item),
    refine: { ...set.refine, [parent]: [...list, { file, addedAt: at, n: owner.nextRefine }] },
  };
}

export function removeRefine(set, parent, file) {
  retrievalItem(set, parent);
  checkFile(file);
  const list = refinesOf(set, parent);
  if (!list.some((item) => item.file === file)) fail(400, "unknown_file", "이 다듬기 묶음에 없는 이미지입니다.");
  const refine = { ...set.refine, [parent]: list.filter((item) => item.file !== file) };
  if (!refine[parent].length) delete refine[parent];
  return { ...set, refine };
}

// The codes the view, the API and MCP show, from the numbers images were added with (FCV-074): Draft-04 for a
// Retrieval image, Draft-04c for the third Refine image added to it, then …z, …aa.
export const draftCode = (n) => `Draft-${String(n).padStart(2, "0")}`;
export function refineLetters(n) {
  let letters = "";
  for (let rest = n; rest > 0; rest = Math.floor((rest - 1) / 26)) letters = String.fromCharCode(97 + (rest - 1) % 26) + letters;
  return letters;
}

export function retrievalCode(set, file) {
  const item = set.retrieval.find((entry) => entry.file === file);
  return item ? draftCode(item.n) : null;
}

// Every image in order, each Retrieval image followed by its Refine images, as
// { file, code, parent, parentCode } (parent is null for a Retrieval image); any of them can be the final one.
export function finalCandidates(set) {
  return set.retrieval.flatMap((item) => {
    const code = retrievalCode(set, item.file);
    return [
      { file: item.file, code, parent: null, parentCode: null },
      ...refinesOf(set, item.file).map((refined) => ({ file: refined.file, code: code + refineLetters(refined.n), parent: item.file, parentCode: code })),
    ];
  });
}

// Where a file sits in the set: { code, parent, parentCode }, or null when the set does not hold it.
// A file in both lists is named by its Refine place, which is the later step.
export function locate(set, file) {
  const refined = finalCandidates(set).find((item) => item.file === file && item.parent);
  if (refined) return refined;
  const code = retrievalCode(set, file);
  return code ? { file, code, parent: null, parentCode: null } : null;
}

// The lineage of a file as shown: "Draft-04 → Draft-04c", or the Retrieval code alone.
export function lineage(set, file) {
  const place = locate(set, file);
  if (!place) return null;
  return place.parentCode ? `${place.parentCode} → ${place.code}` : place.code;
}

export function summary(set) {
  return {
    retrieval: set.retrieval.length,
    refine: Object.values(set.refine).reduce((total, list) => total + list.length, 0),
  };
}

// Every stored file the set refers to.
export function setFiles(set) {
  return [...new Set([...set.retrieval.map((item) => item.file), ...Object.values(set.refine).flat().map((item) => item.file)])];
}
