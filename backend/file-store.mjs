// Content-addressed image files of one project (FCV-023). The id is the sha256 of the uploaded bytes;
// files/<id>.webp holds the image as WebP, files/<id>.thumb.webp a thumbnail inside 480×480 and
// files/<id>.json the metadata (shared/image-meta.mjs). The json is written last, so it marks a whole set.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { IMAGE_META_SCHEMA, mergeImageInput, renamedMeta, validateImageInput, validateImageName } from "../shared/image-meta.mjs";
import { snapshotRefs } from "./board-history.mjs";
import { sidecarRefs } from "./image-sets.mjs";

export const maxUploadBytes = 32 * 1024 * 1024;
const storedQuality = 90;
const thumbQuality = 80;
const thumbSide = 480;
const sha256 = /^[0-9a-f]{64}$/;

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function filesDir(projectDir) {
  return join(projectDir, "files");
}

export const isFileId = (id) => typeof id === "string" && sha256.test(id);
export const fileId = (bytes) => createHash("sha256").update(bytes).digest("hex");

function checkId(id) {
  if (!isFileId(id)) fail("올바른 이미지 id가 아닙니다.");
}

async function writeAtomic(path, data) {
  const temp = join(dirname(path), "." + randomUUID());
  try {
    await writeFile(temp, data, { flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

const json = (value) => JSON.stringify(value, null, 2) + "\n";

const ascii = (bytes, start, text) => bytes.length >= start + text.length &&
  bytes.toString("latin1", start, start + text.length) === text;

function pngSize(bytes) {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    !ascii(bytes, 12, "IHDR")) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// Walks the marker segments to the first SOF0–SOF15 (not DHT C4, JPG C8 or DAC CC); height comes before width.
function jpegSize(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda || at + 4 > bytes.length) return null;
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (at + 9 > bytes.length) return null;
      return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    }
    at += 2 + length;
  }
  return null;
}

function webpSize(bytes) {
  if (!ascii(bytes, 0, "RIFF") || !ascii(bytes, 8, "WEBP")) return null;
  if (ascii(bytes, 12, "VP8 ")) {
    if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  if (ascii(bytes, 12, "VP8L")) {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (ascii(bytes, 12, "VP8X")) {
    if (bytes.length < 30) return null;
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  }
  return null;
}

function gifSize(bytes) {
  if (bytes.length < 10 || !(ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a"))) return null;
  return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
}

const readers = { "image/png": pngSize, "image/jpeg": jpegSize, "image/webp": webpSize, "image/gif": gifSize };

// Returns { width, height } read from the header, or throws a 400 when the bytes are not the claimed type.
export function imageSize(bytes, mimeType) {
  if (!Object.hasOwn(readers, mimeType)) fail("지원하지 않는 이미지 형식입니다.");
  const size = readers[mimeType](bytes);
  if (!size || !size.width || !size.height) fail("이미지 내용이 형식과 맞지 않습니다.");
  return size;
}

// Rotates by EXIF and drops it (sharp keeps no metadata by default); GIF and WebP keep their frames.
// Like a browser, decoding shrugs off a bad chunk checksum (the e2e fixtures have one), but not a cut-off file.
async function convert(data, mimeType) {
  const animated = mimeType === "image/gif" || mimeType === "image/webp";
  const image = sharp(data, { animated, failOn: "truncated" }).autoOrient();
  const encode = async (pipeline, quality) => {
    const { data: bytes, info } = await pipeline.webp({ quality }).toBuffer({ resolveWithObject: true });
    return { bytes, width: info.width, height: info.pageHeight ?? info.height };
  };
  try {
    return await Promise.all([
      encode(image.clone(), storedQuality),
      encode(image.clone().resize(thumbSide, thumbSide, { fit: "inside", withoutEnlargement: true }), thumbQuality),
    ]);
  } catch {
    fail("이미지를 읽을 수 없습니다. 손상되지 않은 PNG, JPEG, WebP 또는 GIF 파일을 올려 주세요.");
  }
}

function originalName(name) {
  if (name === undefined) return {};
  if (typeof name !== "string" || name.length > 500) fail("이미지 파일 이름은 500자까지 쓸 수 있습니다.");
  return name ? { name } : {};
}

// Stores an upload, or merges `generation`/`extra` into the metadata of the same bytes stored before
// (keeping the earlier values in `history`). Returns { id, meta, created }.
export async function put(projectDir, bytes, mimeType, { name, generation, extra } = {}) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) fail("이미지 내용이 비어 있습니다.");
  if (bytes.length > maxUploadBytes) fail("이미지 한 장은 32MiB까지 올릴 수 있습니다.");
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  imageSize(data, mimeType);
  const input = validateImageInput({ generation, extra });
  const original = { mimeType, bytes: data.length, ...originalName(name) };
  const id = fileId(data);
  const dir = filesDir(projectDir);
  await mkdir(dir, { recursive: true });
  const metaPath = join(dir, `${id}.json`);
  const now = new Date().toISOString();
  const existing = await readJson(metaPath);
  if (existing) {
    const merged = mergeImageInput(existing, input, now);
    await writeAtomic(metaPath, json(merged));
    return { id, meta: merged, created: false };
  }
  const [stored, thumb] = await convert(data, mimeType);
  await writeAtomic(join(dir, `${id}.webp`), stored.bytes);
  await writeAtomic(join(dir, `${id}.thumb.webp`), thumb.bytes);
  const meta = {
    schema: IMAGE_META_SCHEMA,
    id,
    stored: {
      mimeType: "image/webp", width: stored.width, height: stored.height, bytes: stored.bytes.length,
      quality: storedQuality, storedAt: now,
    },
    thumb: { mimeType: "image/webp", width: thumb.width, height: thumb.height, bytes: thumb.bytes.length },
    original,
    generation: input.generation ?? {},
    extra: input.extra ?? {},
  };
  await writeAtomic(metaPath, json(meta));
  return { id, meta, created: true };
}

export async function meta(projectDir, id) {
  checkId(id);
  return readJson(join(filesDir(projectDir), `${id}.json`));
}

export async function has(projectDir, id) {
  checkId(id);
  try {
    return (await stat(join(filesDir(projectDir), `${id}.json`))).isFile();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// Merges `generation`/`extra` into a stored file's metadata; null when the project has no such file.
export async function patchMeta(projectDir, id, input) {
  const current = await meta(projectDir, id);
  if (!current) return null;
  const merged = mergeImageInput(current, validateImageInput(input), new Date().toISOString());
  await writeAtomic(join(filesDir(projectDir), `${id}.json`), json(merged));
  return merged;
}

// Gives a stored file a new name, or clears it with "" (FCV-099); null when the project has no such file.
export async function renameFile(projectDir, id, name) {
  const current = await meta(projectDir, id);
  if (!current) return null;
  const renamed = renamedMeta(current, validateImageName(name));
  await writeAtomic(join(filesDir(projectDir), `${id}.json`), json(renamed));
  return renamed;
}

// The file name a download saves under (FCV-100): the image's name, else `fallback` (the app passes the node's
// title and code), else the id's first 8 characters; an image extension it carries gives way to .webp, and
// characters a file system refuses become "_".
export function downloadName(info, fallback = "") {
  const clean = (text) => String(text ?? "").normalize("NFC").replace(/\.(png|jpe?g|webp|gif)$/i, "")
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, "_").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 100);
  return `${clean(info.original.name) || clean(fallback) || `image-${info.id.slice(0, 8)}`}.webp`;
}

// The stored WebP bytes (or the thumbnail's), or null when the project has no such file.
export async function read(projectDir, id, { thumb = false } = {}) {
  if (!(await has(projectDir, id))) return null;
  return readFile(join(filesDir(projectDir), thumb ? `${id}.thumb.webp` : `${id}.webp`));
}

// Ids of the project's stored files that start with `prefix` (hex), in name order (FCV-083).
export async function idsStartingWith(projectDir, prefix) {
  const names = await readdir(filesDir(projectDir)).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return names.filter((name) => name.endsWith(".json") && name.startsWith(prefix) && sha256.test(name.slice(0, -5)))
    .map((name) => name.slice(0, -5)).sort();
}

// Every file's metadata, oldest first.
export async function list(projectDir) {
  let names;
  try {
    names = await readdir(filesDir(projectDir));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const ids = names.filter((name) => name.endsWith(".json") && sha256.test(name.slice(0, -5))).map((name) => name.slice(0, -5));
  const files = await Promise.all(ids.map((id) => meta(projectDir, id)));
  return files.toSorted((a, b) => a.stored.storedAt.localeCompare(b.stored.storedAt) || a.id.localeCompare(b.id));
}

// Ids of stored files that none of the given (parsed v2) boards refers to, oldest first: node `image`
// and decoration `fileId`, plus every file in the project's image candidate sidecars (FCV-024),
// which outlive their node, and in its canvases' edit history (FCV-025). Deletes nothing.
export async function unused(projectDir, boards) {
  const used = await sidecarRefs(projectDir);
  for (const id of await snapshotRefs(projectDir)) used.add(id);
  for (const board of boards) {
    for (const node of board.nodes ?? []) if (node.image !== undefined) used.add(node.image);
    for (const decoration of board.decorations ?? []) if (decoration.fileId !== undefined) used.add(decoration.fileId);
  }
  return (await list(projectDir)).map((file) => file.id).filter((id) => !used.has(id));
}
