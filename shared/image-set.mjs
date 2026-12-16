// A node's image candidates (FCV-024): up to 20 Retrieval images (the app's 시안, Drafts), up to 2 of them
// picked, and up to 4 Refine images (다듬기) per pick, a generator's batch (FCV-068). Stored beside the canvas
// as images/<nodeId>.json; the final image is not here but `node.image` in board.json. Pure, so the server and
// the client share it.
export const IMAGE_SET_SCHEMA = 1;
export const maxRetrieval = 20;
export const maxPicks = 2;
export const maxRefine = 4;
// A pick saved before the limit was 4 may hold 5: it still loads, and takes no more.
const storedRefineLimit = 5;

const sha256 = /^[0-9a-f]{64}$/;
const nodeIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const isoDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code });
}

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isFile = (value) => typeof value === "string" && sha256.test(value);
const isTime = (value) => typeof value === "string" && isoDateTime.test(value) && !Number.isNaN(Date.parse(value));
const now = () => new Date().toISOString();

export const isNodeId = (value) => typeof value === "string" && nodeIdPattern.test(value);

export function emptySet(nodeId) {
  return { schema: IMAGE_SET_SCHEMA, node: nodeId, retrieval: [], refine: {} };
}

// Returns a clean copy of a stored set, or throws { status: 400, code: "invalid_set" }.
export function validateImageSet(set) {
  const invalid = () => fail(400, "invalid_set", "이미지 후보 파일의 형식이 올바르지 않습니다.");
  if (!record(set) || set.schema !== IMAGE_SET_SCHEMA || !isNodeId(set.node) ||
    !Array.isArray(set.retrieval) || !record(set.refine)) invalid();
  const seen = new Set();
  const retrieval = set.retrieval.map((item) => {
    if (!record(item) || !isFile(item.file) || !isTime(item.addedAt) || seen.has(item.file) ||
      (item.picked !== undefined && typeof item.picked !== "boolean")) invalid();
    seen.add(item.file);
    return { file: item.file, addedAt: item.addedAt, picked: item.picked === true };
  });
  if (retrieval.length > maxRetrieval || retrieval.filter((item) => item.picked).length > maxPicks) invalid();
  const picked = new Set(retrieval.filter((item) => item.picked).map((item) => item.file));
  const refine = {};
  for (const [parent, list] of Object.entries(set.refine)) {
    if (!picked.has(parent) || !Array.isArray(list) || list.length > storedRefineLimit) invalid();
    const files = new Set();
    refine[parent] = list.map((item) => {
      if (!record(item) || !isFile(item.file) || !isTime(item.addedAt) || files.has(item.file)) invalid();
      files.add(item.file);
      return { file: item.file, addedAt: item.addedAt };
    });
    if (!refine[parent].length) delete refine[parent];
  }
  return { schema: IMAGE_SET_SCHEMA, node: set.node, retrieval, refine };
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
  return { ...set, retrieval: [...set.retrieval, { file, addedAt: at, picked: false }] };
}

export function removeRetrieval(set, file) {
  retrievalItem(set, file);
  if (refinesOf(set, file).length) fail(409, "has_refines", "다듬은 이미지를 먼저 빼세요");
  const refine = { ...set.refine };
  delete refine[file];
  return { ...set, retrieval: set.retrieval.filter((item) => item.file !== file), refine };
}

export function setPicked(set, file, picked) {
  if (typeof picked !== "boolean") fail(400, "invalid_request", "picked에는 true 또는 false를 넣으세요.");
  const item = retrievalItem(set, file);
  if (item.picked === picked) return set;
  if (picked && set.retrieval.filter((entry) => entry.picked).length >= maxPicks) {
    fail(409, "picks_full", `찜은 ${maxPicks}장까지 할 수 있습니다. 다른 찜을 먼저 빼세요.`);
  }
  if (!picked && refinesOf(set, file).length) fail(409, "has_refines", "다듬은 이미지를 먼저 빼세요");
  return { ...set, retrieval: set.retrieval.map((entry) => entry.file === file ? { ...entry, picked } : entry) };
}

export function addRefine(set, parent, file, at = now()) {
  if (!retrievalItem(set, parent).picked) fail(409, "not_picked", "찜한 시안에만 다듬은 이미지를 넣을 수 있습니다.");
  checkFile(file);
  const list = refinesOf(set, parent);
  if (file === parent || list.some((item) => item.file === file)) fail(409, "duplicate", "이미 이 다듬기 묶음에 있는 이미지입니다.");
  if (list.length >= maxRefine) fail(409, "refine_full", `찜 하나에 다듬은 이미지는 ${maxRefine}장까지 넣을 수 있습니다.`);
  return { ...set, refine: { ...set.refine, [parent]: [...list, { file, addedAt: at }] } };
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

export const picks = (set) => set.retrieval.filter((item) => item.picked);

// The codes the view shows: Retrieval images R-01… by position, Refine images R<pick>-<n> by the
// pick's position among the picks (R1-3 is the third Refine of the first pick).
export function retrievalCode(set, file) {
  const index = set.retrieval.findIndex((item) => item.file === file);
  return index < 0 ? null : `R-${String(index + 1).padStart(2, "0")}`;
}

// The final choices in order: each pick followed by its Refine images, as
// { file, code, parent, parentCode } (parent is null for a pick).
export function finalCandidates(set) {
  return picks(set).flatMap((pick, index) => [
    { file: pick.file, code: retrievalCode(set, pick.file), parent: null, parentCode: null },
    ...refinesOf(set, pick.file).map((item, n) => ({
      file: item.file, code: `R${index + 1}-${n + 1}`, parent: pick.file, parentCode: retrievalCode(set, pick.file),
    })),
  ]);
}

// Where a file sits in the set: { code, parent, parentCode }, or null when the set does not hold it.
// A file in both lists is named by its Refine place, which is the later step.
export function locate(set, file) {
  const refined = finalCandidates(set).find((item) => item.file === file && item.parent);
  if (refined) return refined;
  const code = retrievalCode(set, file);
  return code ? { file, code, parent: null, parentCode: null } : null;
}

// The lineage of a file as shown: "R-04 → R1-3", or the Retrieval code alone.
export function lineage(set, file) {
  const place = locate(set, file);
  if (!place) return null;
  return place.parentCode ? `${place.parentCode} → ${place.code}` : place.code;
}

export function summary(set) {
  return {
    retrieval: set.retrieval.length,
    picked: picks(set).length,
    refine: Object.values(set.refine).reduce((total, list) => total + list.length, 0),
  };
}

// Every stored file the set refers to.
export function setFiles(set) {
  return [...new Set([...set.retrieval.map((item) => item.file), ...Object.values(set.refine).flat().map((item) => item.file)])];
}
