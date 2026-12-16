import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import sharp from "sharp";
import { emptyBoard, validateBoard } from "../shared/board.mjs";
import { addRefine, addRetrieval } from "../shared/image-set.mjs";
import { patchMeta, put } from "../backend/file-store.mjs";
import { updateSet } from "../backend/image-sets.mjs";
import { archiveLimits, archiveName, buildArchive, parseArchive } from "../backend/project-archive.mjs";

// Procedurally made noise, so the archive carries real, decodable images and no fixture files.
const noisePng = (width, height) => sharp({
  create: { width, height, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 50 } },
}).png().toBuffer();
const json = (value) => JSON.stringify(value, null, 2) + "\n";

let projectDir;
let canvases;
let ids;
let archive;

// A project with two canvases (one archived), a node image, a sidecar with a pick and a Refine,
// and metadata carrying generation, extra and history.
before(async () => {
  projectDir = await mkdtemp(join(tmpdir(), "fronycanvas-archive-test-"));
  const upload = async (width, height, input) => (await put(projectDir, await noisePng(width, height), "image/png", input)).id;
  ids = {
    final: await upload(64, 48, { name: "final.png", generation: { model: "gpt-image-1", seed: 7, prompt: "산장" }, extra: { 장면: "산장" } }),
    candidate: await upload(40, 40),
    refine: await upload(30, 50, { generation: { tool: "Codex CLI" } }),
    decoration: await upload(20, 20),
  };
  await patchMeta(projectDir, ids.final, { extra: { 메모: "두 번째" } });
  const board = (nodes, fields = {}) => ({ ...emptyBoard(), nodes, ...fields });
  const first = join(projectDir, "canvases", "a");
  const second = join(projectDir, "canvases", "b");
  await mkdir(first, { recursive: true });
  await mkdir(second, { recursive: true });
  await writeFile(join(first, "board.json"), json(board([
    { id: "cabin", title: "산장", body: "", props: [], image: ids.final },
    { id: "road", title: "길", body: "", props: [] },
  ])));
  await writeFile(join(second, "board.json"), json(board([], {
    decorations: [{ id: "pic", type: "image", x: 0, y: 0, width: 20, height: 20, fileId: ids.decoration }],
  })));
  await updateSet(first, "cabin", (set) => {
    let next = addRetrieval(set, ids.final, "2026-12-14T09:30:00.000Z");
    next = addRetrieval(next, ids.candidate, "2026-12-14T09:31:00.000Z");
    // A focus mark stored before FCV-072 still travels through a backup.
    next = { ...next, retrieval: next.retrieval.map((item) => item.file === ids.final ? { ...item, picked: true } : item) };
    return addRefine(next, ids.final, ids.refine, "2026-12-14T09:32:00.000Z");
  });
  // A sidecar whose node was deleted stays behind on disk but not in the archive.
  await updateSet(first, "gone", (set) => addRetrieval(set, ids.candidate, "2026-12-14T09:33:00.000Z"));
  canvases = [
    { name: "현재", archived: false, path: first },
    { name: "지난 작업", archived: true, path: second },
  ];
  archive = await buildArchive(projectDir, { name: "영화", description: "# 메모", canvases });
});

after(() => rm(projectDir, { recursive: true, force: true }));

const entriesOf = () => unzipSync(archive);
const zip = (entries) => zipSync(entries);
const reject = (bytes, pattern, status = 400) => assert.rejects(parseArchive(bytes), (error) => {
  assert.equal(error.status, status, error.message);
  assert.match(error.message, pattern);
  return true;
});

test("an archive lists the manifest, boards, sidecars and every referenced file", () => {
  const names = Object.keys(entriesOf()).sort();
  const fileNames = Object.values(ids).flatMap((id) => [`files/${id}.json`, `files/${id}.thumb.webp`, `files/${id}.webp`]);
  assert.deepEqual(names, [
    "canvases/c1/board.json", "canvases/c1/images/cabin.json", "canvases/c2/board.json", ...fileNames, "manifest.json",
  ].sort());
  const manifest = JSON.parse(new TextDecoder().decode(entriesOf()["manifest.json"]));
  assert.equal(manifest.type, "fronycanvas-project-archive");
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.project, { name: "영화", description: "# 메모" });
  assert.deepEqual(manifest.canvases, [
    { dir: "c1", name: "현재", archived: false }, { dir: "c2", name: "지난 작업", archived: true },
  ]);
  assert.equal(archiveName('a/b:"c"'), "a_b__c_.fronycanvas-project.zip");
});

test("an archive parses back to byte-identical boards, sidecars, files and metadata", async () => {
  const parsed = await parseArchive(archive);
  assert.deepEqual(parsed.project, { name: "영화", description: "# 메모" });
  assert.deepEqual(parsed.canvases.map(({ name, archived }) => [name, archived]), [["현재", false], ["지난 작업", true]]);
  assert.equal(json(parsed.canvases[0].board), await readFile(join(canvases[0].path, "board.json"), "utf8"));
  // A board stored with a legacy image decoration parses with it as a node on the same stored image (FCV-033).
  const legacy = JSON.parse(await readFile(join(canvases[1].path, "board.json"), "utf8"));
  assert.deepEqual(parsed.canvases[1].board, validateBoard(legacy));
  assert.equal(parsed.canvases[1].board.nodes[0].image, ids.decoration);
  assert.deepEqual(parsed.canvases[0].sets.map((set) => json(set)), [await readFile(join(canvases[0].path, "images", "cabin.json"), "utf8")]);
  assert.deepEqual(parsed.canvases[1].sets, []);
  assert.deepEqual(parsed.files.map((file) => file.id).sort(), Object.values(ids).sort());
  for (const file of parsed.files) {
    const dir = join(projectDir, "files");
    assert.ok(Buffer.from(file.webp).equals(await readFile(join(dir, `${file.id}.webp`))));
    assert.ok(Buffer.from(file.thumb).equals(await readFile(join(dir, `${file.id}.thumb.webp`))));
    assert.ok(Buffer.from(file.meta).equals(await readFile(join(dir, `${file.id}.json`))));
  }
  const meta = JSON.parse(new TextDecoder().decode(parsed.files.find((file) => file.id === ids.final).meta));
  assert.deepEqual(meta.generation, { model: "gpt-image-1", seed: 7, prompt: "산장" });
  assert.deepEqual(meta.extra, { 장면: "산장", 메모: "두 번째" });
  assert.equal(meta.history.length, 1);
});

test("a path that climbs out of the archive or is absolute is refused", async () => {
  for (const name of ["../evil.json", "files/../../etc/passwd", "canvases\\c1\\board.json", "/manifest.json", "C:/manifest.json"]) {
    await reject(zip({ ...entriesOf(), [name]: strToU8("{}") }), /허용되지 않는 경로/);
  }
});

test("an entry outside the allow-list is refused", async () => {
  await reject(zip({ ...entriesOf(), "notes.txt": strToU8("hello") }), /알 수 없는 항목이 있습니다: notes\.txt/);
  await reject(zip({ ...entriesOf(), "canvases/c1/drawing.svg": strToU8("{}") }), /알 수 없는 항목이 있습니다/);
  await reject(zip({ ...entriesOf(), [`files/${ids.final}.png`]: strToU8("x") }), /알 수 없는 항목이 있습니다/);
});

test("an archive with too many entries is refused", async () => {
  const entries = {};
  for (let n = 0; n <= archiveLimits.entries; n += 1) entries[`files/${String(n).padStart(64, "0")}.json`] = new Uint8Array(0);
  await reject(zip(entries), /항목이 20000개를 넘습니다/);
});

test("an entry whose declared size is over its limit is refused before it is inflated", async () => {
  const big = new Uint8Array(archiveLimits.webpBytes + 1);
  await reject(zip({ ...entriesOf(), [`files/${ids.final}.webp`]: [big, { level: 0 }] }), /32MiB를 넘습니다/, 413);
  // Real deflated data with an honest header (hex text, about 2:1), so the limit is ours and not fflate's ratio check.
  const text = new Uint8Array(archiveLimits.jsonBytes + 1);
  for (let n = 0, seed = 1; n < text.length; n += 1) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    text[n] = "0123456789abcdef".charCodeAt(seed >>> 28);
  }
  await reject(zip({ ...entriesOf(), "canvases/c1/board.json": [text, { level: 1 }] }), /48MiB를 넘습니다/, 413);
});

test("a sidecar naming a file the archive lacks is refused", async () => {
  const entries = entriesOf();
  for (const suffix of [".webp", ".thumb.webp", ".json"]) delete entries[`files/${ids.refine}${suffix}`];
  await reject(zip(entries), new RegExp(`canvases/c1/images/cabin\\.json가 가리키는 이미지 files/${ids.refine}`));
});

test("metadata whose id is not its file name is refused", async () => {
  const entries = entriesOf();
  const name = `files/${ids.candidate}.json`;
  const meta = JSON.parse(new TextDecoder().decode(entries[name]));
  entries[name] = strToU8(json({ ...meta, id: ids.final }));
  await reject(zip(entries), /id가 파일 이름과 다릅니다/);
});

test("a .webp entry that is not WebP is refused", async () => {
  await reject(zip({ ...entriesOf(), [`files/${ids.candidate}.webp`]: [await noisePng(10, 10), { level: 0 }] }), /WebP 이미지가 아닙니다/);
  const fake = Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP"), Buffer.alloc(64, 7)]);
  await reject(zip({ ...entriesOf(), [`files/${ids.candidate}.thumb.webp`]: [fake, { level: 0 }] }), /WebP로 읽을 수 없습니다/);
});

test("a bad manifest is refused", async () => {
  const withManifest = (change) => {
    const entries = entriesOf();
    const manifest = JSON.parse(new TextDecoder().decode(entries["manifest.json"]));
    entries["manifest.json"] = strToU8(json(change(manifest)));
    return zip(entries);
  };
  await reject(withManifest((m) => ({ ...m, type: "fronycanvas-project" })), /manifest\.json/);
  await reject(withManifest((m) => ({ ...m, version: 2 })), /manifest\.json/);
  await reject(withManifest((m) => ({ ...m, project: { ...m.project, name: "  " } })), /이름은 1~120자/);
  await reject(withManifest((m) => ({ ...m, canvases: m.canvases.slice(0, 1) })), /canvases\/c2가 manifest\.json에 없습니다/);
  await reject(withManifest((m) => ({ ...m, canvases: [...m.canvases, { dir: "c3", name: "없음", archived: false }] })), /canvases\/c3\/board\.json이 없습니다/);
  const entries = entriesOf();
  delete entries["manifest.json"];
  await reject(zip(entries), /manifest\.json/);
  await reject(strToU8("not a zip"), /zip 파일을 읽을 수 없습니다/);
});

test("Excalidraw originals are archived beside the board or on their own", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fronycanvas-archive-original-"));
  try {
    const scene = json({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} });
    const both = join(dir, "canvases", "both");
    const only = join(dir, "canvases", "only");
    await mkdir(both, { recursive: true });
    await mkdir(only, { recursive: true });
    await writeFile(join(both, "board.json"), json(emptyBoard()));
    await writeFile(join(both, "drawing.excalidraw"), scene);
    await writeFile(join(only, "drawing.excalidraw"), scene);
    const bytes = await buildArchive(dir, { name: "옛", description: "", canvases: [
      { name: "저장한 캔버스", archived: false, path: both },
      { name: "원본만", archived: true, path: only },
    ] });
    assert.deepEqual(Object.keys(unzipSync(bytes)).sort(), [
      "canvases/c1/board.json", "canvases/c1/drawing.excalidraw", "canvases/c2/drawing.excalidraw", "manifest.json",
    ]);
    const parsed = await parseArchive(bytes);
    assert.equal(parsed.canvases[0].original, scene);
    assert.ok(parsed.canvases[0].board);
    assert.equal(parsed.canvases[1].original, scene);
    assert.equal(parsed.canvases[1].board, undefined);
    assert.equal(parsed.canvases[1].archived, true);
    const entries = unzipSync(bytes);
    entries["canvases/c2/images/n.json"] = strToU8(json({ schema: 1, node: "n", retrieval: [], refine: {} }));
    await reject(zipSync(entries), /board\.json이 없는 캔버스/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a stored file whose metadata a restore would refuse fails the backup instead", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fronycanvas-archive-bad-meta-"));
  try {
    const { id } = await put(dir, await noisePng(16, 16), "image/png");
    const metaPath = join(dir, "files", `${id}.json`);
    const meta = JSON.parse(await readFile(metaPath, "utf8"));
    await writeFile(metaPath, json({ ...meta, stored: { ...meta.stored, bytes: meta.stored.bytes + 1 } }));
    const canvas = join(dir, "canvases", "a");
    await mkdir(canvas, { recursive: true });
    await writeFile(join(canvas, "board.json"), json({ ...emptyBoard(), nodes: [{ id: "n", title: "n", body: "", props: [], image: id }] }));
    await assert.rejects(buildArchive(dir, { name: "p", description: "", canvases: [{ name: "a", archived: false, path: canvas }] }),
      { status: 500, message: /메타데이터가 올바르지 않아/ });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
