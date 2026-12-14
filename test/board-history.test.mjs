import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyBoard } from "../shared/board.mjs";
import { listHistory, maxSnapshots, readSnapshot, recordWrite, snapshotGap, sourceOf } from "../backend/board-history.mjs";

const board = (title) => JSON.stringify({ ...emptyBoard(), nodes: [{ id: "a", title, body: "", props: [] }] }, null, 2) + "\n";

async function withCanvas(run) {
  const dir = await mkdtemp(join(tmpdir(), "fronycanvas-history-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Writes `title` over the stored board the way writeBoard does, at `now`.
async function write(dir, title, source, now, force = false) {
  const path = join(dir, "board.json");
  const previous = await readFile(path, "utf8").catch(() => null);
  const next = board(title);
  return recordWrite(dir, { previous, next, source, now, force, write: () => writeFile(path, next) });
}

const start = Date.parse("2026-12-15T09:00:00.000Z");

test("writeBoard keeps a snapshot first, then again after 10 minutes, keeping the bytes as stored", () => withCanvas(async (dir) => {
  assert.equal(await write(dir, "v1", "browser", start), null, "no board yet, nothing to keep");
  const first = await write(dir, "v2", "browser", start + 1000);
  assert.ok(first, "the first write over a board keeps it");
  assert.match(first.id, /^2026-12-15T09-00-01\.000Z-[0-9a-f]{12}$/);
  assert.deepEqual({ source: first.source, nodes: first.nodes, bytes: first.bytes }, { source: "browser", nodes: 1, bytes: Buffer.byteLength(board("v1")) });
  assert.equal(await readSnapshot(dir, first.id), board("v1"));
  assert.equal(await write(dir, "v3", "browser", start + 2000), null, "the same source within 10 minutes");
  assert.equal(await write(dir, "v4", "browser", start + 1000 + snapshotGap - 1), null);
  const later = await write(dir, "v5", "browser", start + 1000 + snapshotGap);
  assert.ok(later, "10 minutes after the newest snapshot");
  assert.equal(await readSnapshot(dir, later.id), board("v4"));
  assert.deepEqual((await listHistory(dir)).map((entry) => entry.id), [later.id, first.id]);
}));

test("a write from another source keeps the board before it, and a forced write always does", () => withCanvas(async (dir) => {
  await write(dir, "v1", "browser", start);
  await write(dir, "v2", "browser", start + 1000);
  const ai = await write(dir, "by ai", "mcp", start + 2000);
  assert.ok(ai, "the state before an AI write is kept");
  assert.equal(await readSnapshot(dir, ai.id), board("v2"));
  assert.equal(ai.source, "browser");
  const back = await write(dir, "browser again", "browser", start + 3000);
  assert.ok(back, "the AI's board is kept when the browser writes over it");
  assert.equal(back.source, "mcp");
  assert.equal(await write(dir, "again", "browser", start + 4000), null);
  assert.ok(await write(dir, "restored", "browser", start + 5000, true));
  // A board written outside the history (its producer unknown) counts as another source.
  await writeFile(join(dir, "board.json"), board("edited by hand"));
  const unknown = await write(dir, "after hand edit", "browser", start + 6000);
  assert.equal(unknown.source, null);
  assert.equal(await readSnapshot(dir, unknown.id), board("edited by hand"));
}));

test("the history keeps 100 snapshots and prunes the oldest files", () => withCanvas(async (dir) => {
  await write(dir, "v0", "browser", start);
  for (let step = 1; step <= maxSnapshots + 3; step += 1) await write(dir, `v${step}`, "browser", start + step * snapshotGap);
  const entries = await listHistory(dir);
  assert.equal(entries.length, maxSnapshots);
  assert.equal(await readSnapshot(dir, entries[0].id), board(`v${maxSnapshots + 2}`));
  assert.equal(await readSnapshot(dir, entries.at(-1).id), board("v3"));
  const files = (await readdir(join(dir, "history"))).filter((name) => name !== "index.json");
  assert.deepEqual(files.toSorted(), entries.map((entry) => `${entry.id}.json`).toSorted());
}));

test("readSnapshot refuses ids outside the index and path-like ids; unknown sources are api", () => withCanvas(async (dir) => {
  await write(dir, "v1", "browser", start);
  await write(dir, "v2", "browser", start + 1000);
  assert.equal(await readSnapshot(dir, "../board"), null);
  assert.equal(await readSnapshot(dir, "2026-01-01T00-00-00.000Z-000000000000"), null);
  assert.deepEqual(["browser", "mcp", "api", "MCP", undefined, "x"].map(sourceOf), ["browser", "mcp", "api", "api", "api", "api"]);
}));
