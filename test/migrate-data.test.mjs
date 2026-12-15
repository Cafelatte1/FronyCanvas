import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join, relative, sep } from "node:path";
import sharp from "sharp";
import { migrateBoard, validateBoard } from "../shared/board.mjs";
// The v1 sample project from before FCV-017.
const v1 = {
  type: "fronycanvas-board", version: 1,
  items: [
    { id: "opening", type: "scene", x: 80, y: 180, width: 244, height: 165, title: "낯선 편지", markdown: "문 앞에서 **오래된 편지**를 발견한다." },
    { id: "read", type: "scene", x: 440, y: 80, width: 244, height: 165, title: "편지를 읽는다", markdown: "지도 한 장이 들어 있다." },
    { id: "leave", type: "scene", x: 440, y: 300, width: 244, height: 165, title: "편지를 둔다", markdown: "다음 날 편지가 사라져 있다." },
    { id: "box", type: "rect", x: 45, y: 30, width: 300, height: 85, text: "" },
    { id: "note", type: "text", x: 90, y: 35, width: 230, height: 75, text: "여기에 자유롭게 메모해요", fontSize: 20 },
  ],
  links: [
    { id: "read-choice", from: "opening", to: "read", kind: "story", label: "열어 본다" },
    { id: "leave-choice", from: "opening", to: "leave", kind: "story", label: "그대로 둔다" },
  ],
  files: {}, startSceneId: "opening", viewport: { x: 30, y: 30, zoom: 0.85 },
};
const v2 = migrateBoard({ ...v1, startSceneId: "read" });
const json = (value) => JSON.stringify(value, null, 2) + "\n";

async function dataDir() {
  const root = await mkdtemp(join(tmpdir(), "fronycanvas-migrate-"));
  const files = {
    "projects/p1/project.json": json({ id: "p1", name: "프로젝트" }),
    "projects/p1/description.md": "# 설명\n",
    "projects/p1/canvases/old/canvas.json": json({ id: "old", name: "v1" }),
    "projects/p1/canvases/old/board.json": json(v1),
    "projects/p1/canvases/new/canvas.json": json({ id: "new", name: "v2" }),
    // Compact on purpose: a v2 board must keep its exact bytes.
    "projects/p1/canvases/new/board.json": JSON.stringify(v2),
    // p0 sorts first, so the v1 board in p1 proves a failure does not stop the run.
    "projects/p0/project.json": json({ id: "p0", name: "둘" }),
    "projects/p0/canvases/bad/canvas.json": json({ id: "bad", name: "broken" }),
    "projects/p0/canvases/bad/board.json": json({ ...v1, startSceneId: "box" }),
    "projects/p0/canvases/legacy/canvas.json": json({ id: "legacy", name: "excalidraw" }),
    "projects/p0/canvases/legacy/drawing.excalidraw": json({ type: "excalidraw", elements: [] }),
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return { root, files };
}

async function snapshot(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = {};
  for (const entry of entries.filter((item) => item.isFile())) {
    const path = join(entry.parentPath, entry.name);
    files[relative(root, path).split(sep).join("/")] = await readFile(path, "utf8");
  }
  return files;
}

const run = (...args) => spawnSync(process.execPath, ["backend/migrate-data.mjs", ...args], { encoding: "utf8" });

test("migrate-data rewrites v1 boards only, skips failures and leaves every other file alone", async () => {
  const { root, files } = await dataDir();
  try {
    const result = run(root);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /projects\/p1\/canvases\/old\/board\.json: v1 items=5 links=2 -> v2 nodes=5 edges=2\n/);
    assert.match(result.stdout, /projects\/p1\/canvases\/new\/board\.json: already v2/);
    assert.match(result.stderr, /projects\/p0\/canvases\/bad\/board\.json: FAILED/);
    const after = await snapshot(root);
    assert.deepEqual(Object.keys(after).sort(), Object.keys(files).sort());
    for (const [path, text] of Object.entries(files)) {
      if (path !== "projects/p1/canvases/old/board.json") assert.equal(after[path], text, path);
    }
    const migrated = JSON.parse(after["projects/p1/canvases/old/board.json"]);
    // Migration goes through the same gate as every read, so the v1 text and rectangle arrive as nodes (FCV-033).
    assert.deepEqual(migrated, validateBoard(v1));
    assert.deepEqual(migrated.decorations, []);
    assert.equal(after["projects/p1/canvases/old/board.json"], json(migrated));

    const again = run(root);
    assert.match(again.stdout, /old\/board\.json: already v2/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("migrate-data --dry-run reports but writes nothing", async () => {
  const { root, files } = await dataDir();
  try {
    const result = run(root, "--dry-run");
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /old\/board\.json: v1 .* \(dry run, not written\)/);
    assert.deepEqual(await snapshot(root), files);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("migrate-data exits 0 when every board migrates and refuses bad arguments or a missing data directory", async () => {
  const { root } = await dataDir();
  try {
    await rm(join(root, "projects/p0"), { recursive: true });
    assert.equal(run(root).status, 0);
    assert.equal(run().status, 2);
    assert.equal(run(root, "--dryrun").status, 2);
    assert.equal(run("--dryrun", root).status, 2);
    assert.equal(run(root, root).status, 2);
    assert.notEqual(run(join(root, "missing")).status, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("migrate-data moves inline images of v1 and v2 boards into the project's file store", async () => {
  const root = await mkdtemp(join(tmpdir(), "fronycanvas-migrate-files-"));
  try {
    const noise = (width, height) => sharp({
      create: { width, height, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 50 } },
    }).png().toBuffer();
    const [cover, sketch] = await Promise.all([noise(64, 40), noise(40, 64)]);
    const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const file = (bytes) => ({ mimeType: "image/png", name: "n.png", dataURL: "data:image/png;base64," + bytes.toString("base64") });
    const inlineV2 = { ...v2, nodes: v2.nodes.map((node, index) => index ? node : { ...node, image: "cover" }), files: { cover: file(cover) } };
    const inlineV1 = { ...v1, items: [...v1.items, { id: "pic", type: "image", x: 0, y: 0, width: 40, height: 64, fileId: "sketch" }], files: { sketch: file(sketch) } };
    const files = {
      "projects/p1/project.json": json({ id: "p1", name: "프로젝트" }),
      "projects/p1/canvases/two/canvas.json": json({ id: "two", name: "v2" }),
      "projects/p1/canvases/two/board.json": json(inlineV2),
      "projects/p1/canvases/one/canvas.json": json({ id: "one", name: "v1" }),
      "projects/p1/canvases/one/board.json": json(inlineV1),
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), text);
    }

    const dry = run(root, "--dry-run");
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, new RegExp(`two/board\\.json: v2 inline-files=1 -> refs, new stored files=1 \\(${sha(cover)}\\) \\(dry run, not written\\)`));
    assert.match(dry.stdout, new RegExp(`one/board\\.json: v1 .* inline-files=1 -> refs, new stored files=1 \\(${sha(sketch)}\\) \\(dry run`));
    assert.deepEqual(await snapshot(root), files);

    const real = run(root);
    assert.equal(real.status, 0, real.stderr);
    const after = await snapshot(root);
    const two = JSON.parse(after["projects/p1/canvases/two/board.json"]);
    assert.equal(two.nodes[0].image, sha(cover));
    assert.deepEqual(two.files, {});
    const one = JSON.parse(after["projects/p1/canvases/one/board.json"]);
    assert.equal(one.version, 2);
    // Its image decoration is a node now (FCV-033), and keeps the stored ref.
    assert.equal(one.nodes.find((item) => item.id === "pic").image, sha(sketch));
    assert.deepEqual(one.decorations, []);
    assert.deepEqual(one.files, {});
    for (const id of [sha(cover), sha(sketch)]) {
      for (const suffix of [".webp", ".thumb.webp", ".json"]) assert.ok(`projects/p1/files/${id}${suffix}` in after, id + suffix);
    }

    const again = run(root);
    assert.match(again.stdout, /two\/board\.json: already v2/);
    assert.match(again.stdout, /one\/board\.json: already v2/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
