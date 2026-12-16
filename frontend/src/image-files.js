// Images in the project's file store (FCV-023). Stored boards hold refs (sha256 ids); what leaves the
// app (clipboard, JSON and picture exports) carries the images inline as dataURLs again.
import { imageRefs } from "../../shared/board-graph.js";
import { request } from "./storage.js";
import { t } from "./i18n.js";

const imageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const maxBytes = 32 * 1024 * 1024;
const storeId = /^[0-9a-f]{64}$/;
// Full stored images already fetched, as dataURLs, keyed by project path and id, so a copy can inline
// them synchronously inside the copy event.
const dataURLs = new Map();

export function fileUrl(projectPath, id, { thumb = false } = {}) {
  return `/api/projects${projectPath}/files/${id}${thumb ? "/thumb" : ""}`;
}

// What an <img> shows for a ref: the inline dataURL when the board carries one, else the stored file.
export function imageSrc(board, projectPath, id, options) {
  if (id === undefined) return null;
  const file = board.files?.[id];
  if (file) {
    const prefix = `data:${file.mimeType};base64,`;
    return imageTypes.includes(file.mimeType) && typeof file.dataURL === "string" && file.dataURL.startsWith(prefix)
      ? file.dataURL : null;
  }
  return storeId.test(id) ? fileUrl(projectPath, id, options) : null;
}

function readAsDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(t("이미지 파일을 읽을 수 없습니다.")));
    reader.readAsDataURL(blob);
  });
}

// Fetches the stored images among `ids` that are not cached yet.
export async function warmImages(projectPath, ids) {
  await Promise.all(ids.filter((id) => storeId.test(id) && !dataURLs.has(`${projectPath}/${id}`)).map(async (id) => {
    const response = await fetch(fileUrl(projectPath, id));
    if (!response.ok) return;
    const blob = await response.blob();
    dataURLs.set(`${projectPath}/${id}`, await readAsDataURL(new Blob([blob], { type: "image/webp" })));
  }));
}

// The board (or fragment) with every cached stored image inline under its id; refs not cached stay refs.
export function inlineCached(board, projectPath) {
  const files = { ...board.files };
  for (const id of imageRefs(board)) {
    const dataURL = dataURLs.get(`${projectPath}/${id}`);
    if (!Object.hasOwn(files, id) && dataURL) files[id] = { mimeType: "image/webp", dataURL };
  }
  return { ...board, files };
}

// The board with every stored image inline: what JSON, SVG and PNG exports need.
export async function inlineImages(board, projectPath) {
  await warmImages(projectPath, imageRefs(board));
  const inlined = inlineCached(board, projectPath);
  if (imageRefs(inlined).some((id) => !Object.hasOwn(inlined.files, id))) {
    throw new Error(t("이미지를 불러오지 못해 내보낼 수 없습니다. 잠시 후 다시 시도하세요."));
  }
  return inlined;
}

// The upload body of POST /files (and of the image candidate adds) for a picked or dropped file.
export async function uploadBody(file) {
  if (!imageTypes.includes(file.type)) throw new Error(t("PNG, JPEG, GIF 또는 WebP 이미지를 선택하세요."));
  if (file.size > maxBytes) throw new Error(t("이미지 한 장은 32MB까지 추가할 수 있습니다."));
  const dataURL = await readAsDataURL(file);
  return { data: dataURL.slice(dataURL.indexOf(",") + 1), mimeType: file.type, name: file.name.slice(0, 300) };
}

// Uploads a picked or dropped image file and returns its id in the store.
export async function uploadImage(projectPath, file) {
  const { id } = await request(`${projectPath}/files`, "POST", await uploadBody(file));
  return id;
}
