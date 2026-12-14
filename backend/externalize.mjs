// Moves a board's inline images into the project's file store and back (FCV-023). Stored boards hold
// refs (sha256 ids) and an empty `files`; portable forms (backups) carry the images inline again.
import { imageRefs, withFileRefs } from "../shared/board-graph.js";
import { fileId, has, imageSize, isFileId, put, read } from "./file-store.mjs";

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

// Takes a board that passed validateBoard. Stores each inline file (converted to WebP), rewrites its
// refs to the stored id, empties `files` and checks that every ref is in the store. A key that is
// already a stored id keeps that id, so a paste within the project adds no copy. Returns
// { board, files } where `files` maps each old key to its id. With `dryRun` nothing is written; the
// ids are still exact, since an id is the sha256 of the bytes.
export async function externalize(projectDir, board, { dryRun = false } = {}) {
  const mapping = {};
  const pending = new Map();
  for (const [key, file] of Object.entries(board.files)) {
    if (isFileId(key) && await has(projectDir, key)) {
      mapping[key] = key;
      continue;
    }
    const bytes = Buffer.from(file.dataURL.slice(file.dataURL.indexOf(",") + 1), "base64");
    imageSize(bytes, file.mimeType);
    const id = fileId(bytes);
    mapping[key] = id;
    if (!pending.has(id) && !(await has(projectDir, id))) pending.set(id, { bytes, file });
  }
  const next = withFileRefs(board, mapping);
  const missing = [];
  for (const ref of imageRefs(next)) {
    if (!pending.has(ref) && !(await has(projectDir, ref))) missing.push(ref);
  }
  if (missing.length) {
    fail(`캔버스가 이 프로젝트에 없는 이미지 ${missing.length}개를 가리킵니다 (${missing.map((id) => id.slice(0, 12)).join(", ")}…). ` +
      "이미지를 다시 넣거나, 이미지가 담긴 파일로 가져와 주세요.");
  }
  if (!dryRun) {
    for (const { bytes, file } of pending.values()) {
      await put(projectDir, bytes, file.mimeType, file.name === undefined ? {} : { name: file.name });
    }
  }
  return { board: next, files: mapping, stored: [...pending.keys()] };
}

// The portable form: every stored ref inlined as a WebP dataURL under its id.
export async function inline(projectDir, board) {
  const files = { ...board.files };
  for (const ref of imageRefs(board)) {
    if (Object.hasOwn(files, ref) || !isFileId(ref)) continue;
    const bytes = await read(projectDir, ref);
    if (bytes) files[ref] = { mimeType: "image/webp", dataURL: "data:image/webp;base64," + bytes.toString("base64") };
  }
  return { ...board, files };
}
