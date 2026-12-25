import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { get } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { emptyBoard } from "../shared/board.mjs";
import { removeElements } from "../shared/board-graph.js";
import { mockServiceKey, mockTokens, startMockIntrospect } from "./mock-introspect.mjs";
import packageInfo from "../package.json" with { type: "json" };

const resource = "https://canvas.frony.app/mcp";
const metadataPath = "/.well-known/oauth-protected-resource/mcp";
let mock;
let child;
let dataDir;
let api;
let mcp;
// Everything the server wrote to stdout: its JSON log (FCV-043).
let output = "";

before(async () => {
  mock = await startMockIntrospect();
  dataDir = await mkdtemp(join(tmpdir(), "fronycanvas-mcp-test-"));
  // Only the mock: inherited FRONY_* settings must never reach a real FronyAuth.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(FRONY|MY)/.test(name)));
  child = spawn(process.execPath, ["backend/index.mjs"], {
    env: {
      ...env, PORT: "0", FRONYCANVAS_HOST: "127.0.0.1", FRONYCANVAS_DATA_DIR: dataDir, FRONYCANVAS_MCP_PORT: "0",
      FRONY_AUTH_URL: mock.url, FRONY_SERVICE_KEY: mockServiceKey, FRONY_AUTH_ISSUER: "https://auth.frony.app",
      FRONYCANVAS_MCP_RESOURCE: resource,
      // The first entry is where download links point (FCV-100); an invented private-network name.
      FRONYCANVAS_ALLOWED_HOSTS: "canvas-test:8690,10.0.0.9:8690",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  // Keep reading stdout after start-up: the server logs every request and call there.
  await new Promise((resolve, reject) => {
    child.once("exit", () => reject(new Error("the test server exited")));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const rest = output.match(/FronyCanvas is listening on 127\.0\.0\.1:(\d+)/);
      const second = output.match(/FronyCanvas MCP is listening on 127\.0\.0\.1:(\d+)/);
      if (rest && second && !mcp) {
        api = `http://127.0.0.1:${rest[1]}/api/projects`;
        mcp = `http://127.0.0.1:${second[1]}`;
        resolve();
      }
    });
  });
});

after(async () => {
  if (child?.exitCode === null) {
    child.kill("SIGTERM");
    await once(child, "exit");
  }
  await mock?.close();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

async function rest(path, method = "GET", body) {
  const response = await fetch(api + path, {
    method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${await response.clone().text()}`);
  return response.headers.get("content-type")?.includes("json") ? response.json() : null;
}

async function connect(token = mockTokens.oauth) {
  const client = new Client({ name: "fronycanvas-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${mcp}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return client;
}

// Calls a tool and parses its JSON text answer.
async function call(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  return { isError: result.isError === true, content: result.content, value: result.content[0].type === "text" ? JSON.parse(result.content[0].text) : null };
}

const noise = (width, height) => sharp({
  create: { width, height, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 50 } },
}).png().toBuffer();

async function seededCanvas() {
  const project = await rest("", "POST", { name: "MCP 이야기" });
  const canvas = await rest(`/${project.id}/canvases`, "POST", {
    name: "1막", board: { ...emptyBoard(), nodes: [{ id: "intro", title: "도입", body: "비 오는 밤", props: [] }], start: "intro", layout: { intro: { x: 40, y: 40 } } },
  });
  return { project, canvas };
}

test("without a token /mcp answers 401 with the resource metadata pointer, and the metadata document is served at the suffixed path", async () => {
  const response = await fetch(`${mcp}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("www-authenticate"), `Bearer resource_metadata="https://canvas.frony.app${metadataPath}"`);
  assert.equal((await response.json()).code, "unauthorized");
  const inactive = await fetch(`${mcp}/mcp`, { method: "POST", headers: { Authorization: "Bearer fbat_revoked" } });
  assert.equal(inactive.status, 401);
  assert.match(inactive.headers.get("www-authenticate"), /^Bearer resource_metadata=/);

  const metadata = await fetch(mcp + metadataPath);
  assert.equal(metadata.status, 200);
  assert.deepEqual(await metadata.json(), {
    resource, authorization_servers: ["https://auth.frony.app"], bearer_methods_supported: ["header"], resource_name: "FronyCanvas",
  });
  assert.equal((await fetch(`${mcp}/api/projects`)).status, 404);
});

test("CORS: preflights pass without a token, and /mcp and the metadata route answer cross-origin", async () => {
  const preflight = await fetch(`${mcp}/mcp`, {
    method: "OPTIONS",
    headers: { Origin: "https://claude.ai", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, content-type, mcp-protocol-version" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.equal(preflight.headers.get("access-control-allow-methods"), "GET, POST, DELETE, OPTIONS");
  assert.equal(preflight.headers.get("access-control-allow-headers"), "authorization, content-type, mcp-protocol-version");
  assert.equal(preflight.headers.get("access-control-expose-headers"), "WWW-Authenticate, Mcp-Session-Id");
  const refused = await fetch(`${mcp}/mcp`, { method: "POST", headers: { Origin: "https://claude.ai" } });
  assert.equal(refused.headers.get("access-control-allow-origin"), "*");
  assert.match(refused.headers.get("access-control-expose-headers"), /WWW-Authenticate/);

  const metaPreflight = await fetch(mcp + metadataPath, { method: "OPTIONS", headers: { Origin: "https://claude.ai", "Access-Control-Request-Method": "GET" } });
  assert.equal(metaPreflight.status, 204);
  assert.equal(metaPreflight.headers.get("access-control-allow-origin"), "*");
  assert.equal(metaPreflight.headers.get("access-control-allow-methods"), "GET, OPTIONS");
  const metaGet = await fetch(mcp + metadataPath, { headers: { Origin: "https://claude.ai" } });
  assert.equal(metaGet.status, 200);
  assert.equal(metaGet.headers.get("access-control-allow-origin"), "*");
});

test("FronyAuth unreachable gives 503, never 401 and never a pass", async () => {
  mock.behaviour.drop = 2;
  try {
    const response = await fetch(`${mcp}/mcp`, { method: "POST", headers: { Authorization: "Bearer frony_not_cached", "Content-Type": "application/json" }, body: "{}" });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("www-authenticate"), null);
    assert.equal((await response.json()).code, "auth_unavailable");
  } finally {
    mock.behaviour.drop = 0;
  }
  mock.behaviour.status = 500;
  try {
    const response = await fetch(`${mcp}/mcp`, { method: "POST", headers: { Authorization: "Bearer frony_also_not_cached" } });
    assert.equal(response.status, 503);
  } finally {
    mock.behaviour.status = 200;
  }
});

test("tools/list shows every tool with a description within 2 KB, and the instructions stay within 512 characters", async () => {
  const client = await connect(mockTokens.key);
  try {
    const instructions = client.getInstructions();
    assert.ok(instructions.length <= 512, `${instructions.length}`);
    assert.match(instructions, /Call help first\./);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), [
      "help", "list_projects", "read_project", "read_canvas", "find_text", "edit_project_description", "copy_nodes", "move_nodes", "create_project", "rename_project", "rename_canvas", "create_canvas", "edit_canvas", "list_image_candidates",
      "add_image_candidate", "set_final_image", "view_image", "find_images", "rename_image", "list_canvas_versions", "restore_canvas_version",
    ]);
    for (const tool of tools) assert.ok(Buffer.byteLength(tool.description) <= 2048, `${tool.name}: ${tool.description.length}`);
    const guide = (await client.callTool({ name: "help", arguments: {} })).content[0].text;
    for (const tool of tools) assert.ok(guide.includes(`\`${tool.name}\``), tool.name);
    assert.ok(guide.includes(`FronyCanvas ${packageInfo.version}.`) && guide.includes("Reconnect"));
    const descriptionEdit = tools.find((tool) => tool.name === "edit_project_description").inputSchema.properties.edits.items.properties.old_text;
    assert.match(descriptionEdit.description, /read_project/);
    const unknown = await call(client, "delete_everything", {});
    assert.deepEqual([unknown.isError, unknown.value.code, unknown.value.next_tool], [true, "unknown_tool", "help"]);
    const bad = await call(client, "read_canvas", { project_id: "x" });
    assert.deepEqual([bad.isError, bad.value.code, bad.value.message], [true, "invalid_arguments", "canvas_id is required. See the tool's inputSchema."]);
  } finally {
    await client.close();
  }
  assert.equal((await fetch(`${mcp}/mcp`, { headers: { Authorization: `Bearer ${mockTokens.key}` } })).status, 405);
});

test("a full flow: list, read, one edit with refs, read again, one history entry written by mcp", async () => {
  const { project, canvas } = await seededCanvas();
  const client = await connect();
  try {
    const listed = await call(client, "list_projects", {});
    const row = listed.value.find((item) => item.id === project.id);
    assert.deepEqual(row, { id: project.id, name: "MCP 이야기", canvases: [{ id: canvas.id, name: "1막", nodes: 1, containers: 0, edges: 0 }] });
    const first = await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id });
    assert.match(first.value.revision, /^[0-9a-f]{64}$/);
    assert.equal(first.value.nodes[0].body, "비 오는 밤");
    assert.equal(first.value.layout, undefined);
    assert.deepEqual([first.value.nodes[0].x, first.value.nodes[0].y], [40, 40]);

    const edit = await call(client, "edit_canvas", {
      project_id: project.id, canvas_id: canvas.id, revision: first.value.revision,
      changes: {
        add_nodes: [{ ref: "a", title: "출발" }, { ref: "b", title: "갈림길", type: "장면" }, { ref: "c", title: "숲" }],
        add_containers: [{ ref: "box", title: "여정", children: ["a", "b"] }],
        add_edges: [{ ref: "e", from: "b", to: "c", title: "숲으로" }],
        start: "a",
      },
    });
    assert.equal(edit.isError, false, JSON.stringify(edit.value));
    const { created, revision } = edit.value;
    assert.deepEqual(Object.keys(created).sort(), ["a", "b", "box", "c", "e"]);

    const second = await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id });
    assert.equal(second.value.revision, revision);
    assert.equal(second.value.start, created.a);
    // Not placed yet: the app places it when the canvas is opened; its height follows its two nodes.
    assert.deepEqual(second.value.containers, [{
      id: created.box, title: "여정", props: [], children: [created.a, created.b], x: null, y: null, width: 268, height: 56 + 165 + 12 + 165 + 12,
    }]);
    assert.deepEqual(second.value.edges, [{ id: created.e, from: created.b, to: created.c, title: "숲으로", props: [], directed: true }]);
    assert.deepEqual(second.value.outline, [{ container: created.box, children: [created.a, created.b] }, created.c, "intro"]);

    // One write: one snapshot (the board before it) and mcp recorded as the producer of the board now stored.
    const versions = await call(client, "list_canvas_versions", { project_id: project.id, canvas_id: canvas.id });
    assert.equal(versions.value.versions.length, 1);
    assert.equal(versions.value.versions[0].nodes, 1);
    const index = JSON.parse(await readFile(join(dataDir, "projects", project.id, "canvases", canvas.id, "history", "index.json"), "utf8"));
    assert.equal(index.current.source, "mcp");
    // New elements given no coordinates are stored without any; nodes put in a container only stack there (FCV-053).
    const stored = await rest(`/${project.id}/canvases/${canvas.id}`);
    for (const id of [created.c, created.box]) assert.equal(stored.layout[id], undefined);
    assert.deepEqual([stored.layout[created.a], stored.layout[created.b]], [{ dx: 0, dy: 0 }, { dx: 0, dy: 165 + 12 }]);

    // On the first revision, removing a node added since conflicts with that addition and writes nothing;
    // a revision the server never handed out is stale.
    const clash = await call(client, "edit_canvas", { project_id: project.id, canvas_id: canvas.id, revision: first.value.revision, changes: { remove: [created.c] } });
    assert.deepEqual([clash.isError, clash.value.code, clash.value.retryable, clash.value.next_tool], [true, "edit_conflict", true, "edit_canvas"]);
    assert.deepEqual(clash.value.conflicts.find((item) => item.id === created.c).parts.sort(), ["body", "exists", "props", "title"]);
    const stale = await call(client, "edit_canvas", { project_id: project.id, canvas_id: canvas.id, revision: "0".repeat(64), changes: { remove: [created.c] } });
    assert.deepEqual([stale.isError, stale.value.code, stale.value.retryable, stale.value.next_tool], [true, "stale_revision", true, "read_canvas"]);
    // A failing change writes nothing either, and names its path.
    const failing = await call(client, "edit_canvas", {
      project_id: project.id, canvas_id: canvas.id, revision, changes: { add_nodes: [{ ref: "x", title: "x" }], add_edges: [{ from: "x", to: "ghost" }] },
    });
    assert.deepEqual([failing.value.code, failing.value.next_tool], ["invalid_change", "read_canvas"]);
    assert.match(failing.value.message, /^add_edges\[0\]\.to: /);
    assert.equal((await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id })).value.revision, revision);

    // Restoring the version brings the one-node board back as a new revision.
    const restored = await call(client, "restore_canvas_version", { project_id: project.id, canvas_id: canvas.id, version_id: versions.value.versions[0].version_id });
    assert.notEqual(restored.value.revision, revision);
    assert.equal((await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id })).value.nodes.length, 1);

    const missing = await call(client, "read_canvas", { project_id: project.id, canvas_id: "00000000-0000-0000-0000-000000000000" });
    assert.deepEqual([missing.value.code, missing.value.next_tool], ["not_found", "list_projects"]);

    // A damaged stored board keeps the project listable and answers its own code on read.
    const broken = await rest(`/${project.id}/canvases`, "POST", { name: "망가진" });
    await writeFile(join(dataDir, "projects", project.id, "canvases", broken.id, "board.json"), '{"type":"fronycanvas-board","version":2}');
    const rows = (await call(client, "list_projects", {})).value.find((item) => item.id === project.id).canvases;
    assert.deepEqual(rows.find((item) => item.id === broken.id), { id: broken.id, name: "망가진", damaged: true });
    const damaged = await call(client, "read_canvas", { project_id: project.id, canvas_id: broken.id });
    assert.deepEqual([damaged.value.code, damaged.value.next_tool], ["invalid_board", "list_canvas_versions"]);
    // The way out it points to works: a canvas damaged after an edit restores its earlier version.
    const { revision: mended } = (await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id, bodies: [] })).value;
    await call(client, "edit_canvas", { project_id: project.id, canvas_id: canvas.id, revision: mended, changes: { add_nodes: [{ title: "곧 망가질" }] } });
    await writeFile(join(dataDir, "projects", project.id, "canvases", canvas.id, "board.json"), '{"type":"fronycanvas-board","version":2}');
    const kept = (await call(client, "list_canvas_versions", { project_id: project.id, canvas_id: canvas.id })).value.versions[0];
    const mend = await call(client, "restore_canvas_version", { project_id: project.id, canvas_id: canvas.id, version_id: kept.version_id });
    assert.equal(mend.isError, false, JSON.stringify(mend.value));
    assert.equal((await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id, bodies: [] })).value.nodes.length, kept.nodes);
  } finally {
    await client.close();
  }
});

// Saves the canvas the way the open tab does: the whole board, on the revision it last read.
async function browserSave(project, canvas, transform) {
  const path = `${api}/${project.id}/canvases/${canvas.id}`;
  const got = await fetch(path);
  const board = transform(await got.json());
  const put = await fetch(path, {
    method: "PUT", body: JSON.stringify(board),
    headers: { "Content-Type": "application/json", "If-Match": got.headers.get("ETag"), "X-FronyCanvas-Source": "browser" },
  });
  assert.ok(put.ok, `PUT ${put.status} ${await put.text()}`);
}
const withNode = (id, change) => (board) => ({ ...board, nodes: board.nodes.map((node) => node.id === id ? { ...node, ...change } : node) });

test("an edit on an older revision applies to the canvas as it is now unless it changes what changed since (FCV-041)", async () => {
  const { project, canvas } = await seededCanvas();
  const client = await connect();
  const ids = { project_id: project.id, canvas_id: canvas.id };
  try {
    const setup = await call(client, "read_canvas", ids);
    const made = await call(client, "edit_canvas", {
      ...ids, revision: setup.value.revision,
      changes: { add_nodes: [{ ref: "side", title: "곁가지" }, { ref: "a", title: "가" }, { ref: "b", title: "나" }], add_containers: [{ ref: "box", title: "묶음", children: ["a", "b"] }] },
    });
    const { side, a, b, box } = made.value.created;
    const read = await call(client, "read_canvas", { ...ids, bodies: [] });

    // The owner types in "intro" meanwhile, twice: the AI's new node lands beside it, on the latest body.
    await browserSave(project, canvas, withNode("intro", { body: "비 오는 밤, 산장에" }));
    await browserSave(project, canvas, withNode("intro", { body: "비 오는 밤, 산장에 불이 꺼졌다" }));
    const added = await call(client, "edit_canvas", {
      ...ids, revision: read.value.revision, changes: { add_nodes: [{ ref: "n", title: "새 장면", body: "긴 본문".repeat(750), x: 600, y: 40, width: 400, height: 600 }] },
    });
    assert.equal(added.isError, false, JSON.stringify(added.value));
    assert.deepEqual(added.value.changed_since_read, [{ id: "intro", parts: ["body"] }]);
    let stored = await rest(`/${project.id}/canvases/${canvas.id}`);
    assert.equal(stored.nodes.find((node) => node.id === "intro").body, "비 오는 밤, 산장에 불이 꺼졌다");
    assert.deepEqual(stored.layout[added.value.created.n], { x: 600, y: 40, width: 400, height: 600 });

    // Body edits find their place in the body as it is now, so the owner's typing does not stop them.
    const edited = await call(client, "edit_canvas", {
      ...ids, revision: read.value.revision, changes: { update_nodes: [{ id: "intro", edits: [{ old_text: "불이 꺼졌다", new_text: "불이 켜졌다" }] }] },
    });
    assert.equal(edited.isError, false, JSON.stringify(edited.value));
    stored = await rest(`/${project.id}/canvases/${canvas.id}`);
    assert.equal(stored.nodes.find((node) => node.id === "intro").body, "비 오는 밤, 산장에 불이 켜졌다");

    // The same part of the same element changed on both sides: refused, named, nothing written.
    await browserSave(project, canvas, withNode("intro", { title: "프롤로그" }));
    const before = await call(client, "read_canvas", { ...ids, bodies: [] });
    const titled = await call(client, "edit_canvas", { ...ids, revision: read.value.revision, changes: { update_nodes: [{ id: "intro", title: "서막" }] } });
    assert.deepEqual([titled.value.code, titled.value.conflicts], ["edit_conflict", [{ id: "intro", parts: ["title"] }]]);
    // A drag changes geometry only, so it does not stop a title change on the same node.
    await browserSave(project, canvas, (board) => ({ ...board, layout: { ...board.layout, [side]: { x: 900, y: 900 } } }));
    const renamed = await call(client, "edit_canvas", { ...ids, revision: before.value.revision, changes: { update_nodes: [{ id: side, title: "샛길" }] } });
    assert.equal(renamed.isError, false, JSON.stringify(renamed.value));
    assert.deepEqual(renamed.value.changed_since_read, [{ id: side, parts: ["geometry"] }]);

    // Both sides reorder the same container: its node order conflicts.
    const order = await call(client, "read_canvas", { ...ids, bodies: [] });
    await browserSave(project, canvas, (board) => ({ ...board, containers: board.containers.map((item) => item.id === box ? { ...item, nodes: [b, a] } : item) }));
    const moved = await call(client, "edit_canvas", { ...ids, revision: order.value.revision, changes: { place_nodes: [{ node: b, container: box, index: 0 }, { node: side, container: box }] } });
    assert.deepEqual([moved.value.code, moved.value.conflicts], ["edit_conflict", [{ id: box, parts: ["nodes"] }]]);

    // An element removed since the read is a conflict on its existence, not a mistake in the call.
    const gone = await call(client, "read_canvas", { ...ids, bodies: [] });
    await browserSave(project, canvas, (board) => removeElements(board, [side]));
    const linked = await call(client, "edit_canvas", { ...ids, revision: gone.value.revision, changes: { add_edges: [{ from: "intro", to: side }] } });
    assert.deepEqual([linked.value.code, linked.value.conflicts, linked.value.next_tool], ["edit_conflict", [{ id: side, parts: ["exists"] }], "read_canvas"]);
    const after = await call(client, "read_canvas", { ...ids, bodies: [] });
    assert.equal(after.value.edges.length, 0);
  } finally {
    await client.close();
  }
});

test("a height an AI asks to fit is a guess until the open tab reports the measured one, applied only while still asked (FCV-059)", async () => {
  const { project, canvas } = await seededCanvas();
  const client = await connect();
  const ids = { project_id: project.id, canvas_id: canvas.id };
  const fit = (heights) => fetch(`${api}/${project.id}/canvases/${canvas.id}/fit`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ heights }),
  });
  try {
    const read = await call(client, "read_canvas", ids);
    const asked = await call(client, "edit_canvas", { ...ids, revision: read.value.revision, changes: { update_nodes: [{ id: "intro", fit_height: true }] } });
    assert.equal(asked.value.frames[0].fit_pending, true);
    assert.equal((await call(client, "read_canvas", { ...ids, bodies: [] })).value.nodes[0].fit_pending, true);
    const history = (await rest(`/${project.id}/canvases/${canvas.id}/history`)).entries.length;
    assert.equal((await fit({ intro: 312.4 })).status, 204);
    const measured = await call(client, "read_canvas", { ...ids, bodies: [] });
    assert.equal(measured.value.nodes[0].height, 313);
    assert.equal(measured.value.nodes[0].fit_pending, undefined);
    // A second tab's report, once the mark is gone, writes nothing.
    assert.equal((await fit({ intro: 500 })).status, 204);
    assert.equal((await call(client, "read_canvas", { ...ids, known_revision: measured.value.revision })).value.unchanged, true);
    assert.ok((await rest(`/${project.id}/canvases/${canvas.id}/history`)).entries.length <= history + 1);
    for (const bad of [{}, { intro: "tall" }, { "../x": 10 }, { intro: -1 }]) assert.equal((await fit(bad)).status, 400);
    assert.equal((await fetch(`${api}/${project.id}/canvases/${canvas.id}/fit`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ heights: [1] }),
    })).status, 400);
  } finally {
    await client.close();
  }
});

test("read_canvas gives the area the owner's visible tab reports, and null once it hides (FCV-060)", async () => {
  const { project, canvas } = await seededCanvas();
  const client = await connect();
  const ids = { project_id: project.id, canvas_id: canvas.id };
  const show = (view, holder = "tab-holder-view") => fetch(`${api}/${project.id}/canvases/${canvas.id}/view/${holder}`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ view }),
  });
  try {
    assert.equal((await call(client, "read_canvas", { ...ids, bodies: [] })).value.view, null);
    assert.equal((await show({ x: -100.2, y: 40, width: 1400.6, height: 700 })).status, 204);
    const read = await call(client, "read_canvas", { ...ids, bodies: [] });
    assert.deepEqual(read.value.view, { x: -100, y: 40, width: 1401, height: 700 });
    assert.deepEqual((await call(client, "read_canvas", { ...ids, known_revision: read.value.revision })).value.view, read.value.view);
    assert.equal((await show(null)).status, 204);
    assert.equal((await call(client, "read_canvas", { ...ids, bodies: [] })).value.view, null);
    for (const bad of [{ x: 0, y: 0, width: 0, height: 10 }, { x: "0", y: 0, width: 10, height: 10 }, undefined]) assert.equal((await show(bad)).status, 400);
    assert.equal((await show({ x: 0, y: 0, width: 10, height: 10 }, "short")).status, 400);
    // Renewals are not logged as requests, like lock renewals.
    assert.doesNotMatch(output, /"method":"PUT","path":"[^"]*\/view\//);
  } finally {
    await client.close();
  }
});

test("edit_project_description changes the description by edits or whole over its revision, and waits while the owner edits it (FCV-067)", async () => {
  const project = await rest("", "POST", { name: "설명 이야기" });
  const client = await connect();
  const ids = { project_id: project.id };
  const lock = (locked, seq) => fetch(`${api}/${project.id}/description/locks/tab-holder-desc`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: locked, seq }),
  });
  try {
    const empty = await call(client, "read_project", ids);
    assert.match(empty.value.revision, /^[0-9a-f]{64}$/);
    const whole = await call(client, "edit_project_description", { ...ids, revision: empty.value.revision, description: "# 산장\n장르: 추리\n플레이 타임: 2시간" });
    assert.equal(whole.isError, false, JSON.stringify(whole.value));
    const read = await call(client, "read_project", ids);
    assert.equal(read.value.description, "# 산장\n장르: 추리\n플레이 타임: 2시간");
    assert.equal(read.value.revision, whole.value.revision);
    // The whole text over an old revision is refused; edits apply to the text as it is now.
    const stale = await call(client, "edit_project_description", { ...ids, revision: empty.value.revision, description: "덮어쓰기" });
    assert.deepEqual([stale.value.code, stale.value.next_tool], ["description_changed", "read_project"]);
    const edited = await call(client, "edit_project_description", { ...ids, revision: empty.value.revision, edits: [{ old_text: "2시간", new_text: "3시간" }] });
    assert.equal(edited.value.edited[0].after, "플레이 타임: 3시간");
    const missing = await call(client, "edit_project_description", { ...ids, revision: edited.value.revision, edits: [{ old_text: "없는 말", new_text: "x" }] });
    assert.deepEqual([missing.value.code, missing.value.next_tool], ["text_not_found", "read_project"]);
    assert.equal((await call(client, "edit_project_description", { ...ids, revision: edited.value.revision })).value.code, "invalid_arguments");
    // The app's save over an older revision is refused and keeps the stored text.
    const appSave = await fetch(`${api}/${project.id}/description`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ description: "앱의 글", revision: empty.value.revision }),
    });
    assert.equal(appSave.status, 412);
    assert.equal((await rest(`/${project.id}`)).description, "# 산장\n장르: 추리\n플레이 타임: 3시간");
    // While the owner edits it in the app, an AI waits.
    assert.equal((await lock(["description"], 1)).status, 204);
    assert.equal((await lock(["intro"], 2)).status, 400);
    const waiting = await call(client, "edit_project_description", { ...ids, revision: edited.value.revision, edits: [{ old_text: "추리", new_text: "미스터리" }] });
    assert.deepEqual([waiting.value.code, waiting.value.retryable], ["description_locked", true]);
    assert.equal((await lock([], 3)).status, 204);
    assert.equal((await call(client, "edit_project_description", { ...ids, revision: edited.value.revision, edits: [{ old_text: "추리", new_text: "미스터리" }] })).isError, false);
    assert.equal((await rest(`/${project.id}`)).descriptionRevision, (await call(client, "read_project", ids)).value.revision);
  } finally {
    await client.close();
  }
});

test("copy_nodes and move_nodes take nodes with their bodies, edges, places and images to another canvas, or change nothing (FCV-065)", async () => {
  const project = await rest("", "POST", { name: "옮기기" });
  const board = {
    ...emptyBoard(),
    nodes: [{ id: "intro", title: "도입", body: "비 오는 밤", props: [] }, { id: "clue", title: "단서", body: "젖은 발자국", props: [] }, { id: "stay", title: "남는 것", body: "", props: [] }],
    edges: [{ id: "ic", from: "intro", to: "clue", title: "발견하면", props: [] }, { id: "cs", from: "clue", to: "stay", title: "", props: [] }],
    start: "intro", layout: { intro: { x: 40, y: 40 }, clue: { x: 400, y: 40 }, stay: { x: 800, y: 40 } },
  };
  const from = await rest(`/${project.id}/canvases`, "POST", { name: "시나리오", board });
  const to = await rest(`/${project.id}/canvases`, "POST", { name: "v1", board: emptyBoard() });
  await rest(`/${project.id}/canvases/${from.id}/images/intro/retrieval`, "POST", { data: (await noise(64, 48)).toString("base64"), mimeType: "image/png" });
  const client = await connect();
  const base = { project_id: project.id, from_canvas_id: from.id, to_canvas_id: to.id };
  const read = async (canvas) => (await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas })).value;
  try {
    const copied = await call(client, "copy_nodes", { ...base, to_revision: (await read(to.id)).revision, ids: ["intro", "clue"] });
    assert.equal(copied.isError, false, JSON.stringify(copied.value));
    assert.deepEqual(copied.value.edges_left_behind, [{ id: "cs", from: "clue", to: "stay", title: "" }]);
    const target = await read(to.id);
    const intro = target.nodes.find((item) => item.id === copied.value.ids.intro);
    assert.deepEqual([intro.title, intro.body, intro.x, intro.y], ["도입", "비 오는 밤", 40, 40]);
    assert.deepEqual(target.edges.map(({ from: a, to: b, title }) => [a, b, title]), [[copied.value.ids.intro, copied.value.ids.clue, "발견하면"]]);
    assert.equal((await call(client, "list_image_candidates", { project_id: project.id, canvas_id: to.id, node_id: copied.value.ids.intro })).value.retrieval.length, 1);
    // The ids map is enough for the next edit.
    const next = await call(client, "edit_canvas", { project_id: project.id, canvas_id: to.id, revision: copied.value.to_revision, changes: { update_nodes: [{ id: copied.value.ids.clue, title: "결정적 단서" }] } });
    assert.equal(next.isError, false, JSON.stringify(next.value));
    assert.equal((await read(from.id)).nodes.length, 3);

    // A move the owner is editing is refused, and neither canvas changes.
    const before = { from: await read(from.id), to: await read(to.id) };
    await fetch(`${api}/${project.id}/canvases/${from.id}/locks/tab-holder-move`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: ["clue"], seq: 1 }) });
    const refused = await call(client, "move_nodes", { ...base, from_revision: before.from.revision, to_revision: before.to.revision, ids: ["clue"] });
    assert.equal(refused.value.code, "node_locked");
    assert.equal((await read(from.id)).revision, before.from.revision);
    assert.equal((await read(to.id)).revision, before.to.revision);
    await fetch(`${api}/${project.id}/canvases/${from.id}/locks/tab-holder-move`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [], seq: 2 }) });
    const moved = await call(client, "move_nodes", { ...base, from_revision: before.from.revision, to_revision: before.to.revision, ids: ["stay"], at: { x: 1200, y: 600 } });
    assert.equal(moved.isError, false, JSON.stringify(moved.value));
    const source = await read(from.id);
    assert.deepEqual(source.nodes.map(({ id }) => id).sort(), ["clue", "intro"]);
    assert.deepEqual(source.edges.map(({ id }) => id), ["ic"]);
    assert.equal(source.revision, moved.value.from_revision);
    const landed = (await read(to.id)).nodes.find((item) => item.id === moved.value.ids.stay);
    assert.deepEqual([landed.x, landed.y], [1200, 600]);
    assert.equal((await call(client, "copy_nodes", { ...base, to_canvas_id: from.id, to_revision: source.revision, ids: ["intro"] })).value.code, "invalid_arguments");
  } finally {
    await client.close();
  }
});

test("an AI's edits, copies and moves keep a node's memo, which its reads leave out (FCV-078)", async () => {
  const project = await rest("", "POST", { name: "Memo kept" });
  const board = {
    ...emptyBoard(),
    nodes: [{ id: "a", title: "A", body: "one two", props: [], memo: "owner note" }, { id: "b", title: "B", body: "", props: [], memo: "moved note" }],
    start: "a", layout: { a: { x: 40, y: 40 }, b: { x: 400, y: 40 } },
  };
  const from = await rest(`/${project.id}/canvases`, "POST", { name: "From", board });
  const to = await rest(`/${project.id}/canvases`, "POST", { name: "To", board: emptyBoard() });
  const client = await connect();
  const read = async (canvas) => (await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas })).value;
  const base = { project_id: project.id, from_canvas_id: from.id, to_canvas_id: to.id };
  try {
    const source = await read(from.id);
    assert.equal(JSON.stringify(source).includes("owner note"), false);
    const edited = await call(client, "edit_canvas", {
      project_id: project.id, canvas_id: from.id, revision: source.revision,
      changes: { update_nodes: [{ id: "a", title: "A2", edits: [{ old_text: "two", new_text: "three" }] }] },
    });
    assert.equal(edited.isError, false, JSON.stringify(edited.value));
    const copied = await call(client, "copy_nodes", { ...base, to_revision: (await read(to.id)).revision, ids: ["a"] });
    assert.equal(copied.isError, false, JSON.stringify(copied.value));
    const moved = await call(client, "move_nodes", { ...base, from_revision: (await read(from.id)).revision, to_revision: copied.value.to_revision, ids: ["b"] });
    assert.equal(moved.isError, false, JSON.stringify(moved.value));
    const stored = async (canvas) => rest(`/${project.id}/canvases/${canvas.id}`);
    assert.deepEqual((await stored(from)).nodes.map(({ title, body, memo }) => [title, body, memo]), [["A2", "one three", "owner note"]]);
    assert.deepEqual((await stored(to)).nodes.map(({ title, memo }) => [title, memo]), [["A2", "owner note"], ["B", "moved note"]]);
  } finally {
    await client.close();
  }
});

test("create_project, rename_project and rename_canvas make and rename what list_projects shows (FCV-061)", async () => {
  const client = await connect();
  try {
    const made = await call(client, "create_project", { name: "새 이야기" });
    assert.equal(made.isError, false, JSON.stringify(made.value));
    const canvas = await call(client, "create_canvas", { project_id: made.value.project_id, name: "1막" });
    assert.deepEqual((await call(client, "rename_project", { project_id: made.value.project_id, name: "산장 이야기" })).value, { project_id: made.value.project_id, name: "산장 이야기" });
    assert.deepEqual((await call(client, "rename_canvas", { project_id: made.value.project_id, canvas_id: canvas.value.canvas_id, name: "프롤로그" })).value, { canvas_id: canvas.value.canvas_id, name: "프롤로그" });
    const listed = (await call(client, "list_projects", {})).value.find((item) => item.id === made.value.project_id);
    assert.equal(listed.name, "산장 이야기");
    assert.equal(listed.canvases[0].name, "프롤로그");
    assert.equal((await call(client, "rename_canvas", { project_id: made.value.project_id, canvas_id: canvas.value.canvas_id, name: "  " })).isError, true);
  } finally {
    await client.close();
  }
});

test("an element the owner is editing is locked against MCP writes, shown in reads, and free once released (FCV-042)", async () => {
  const { project, canvas } = await seededCanvas();
  const client = await connect();
  const ids = { project_id: project.id, canvas_id: canvas.id };
  const lock = (locked, seq) => fetch(`${api}/${project.id}/canvases/${canvas.id}/locks/tab-holder-1`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: locked, seq }),
  });
  try {
    const read = await call(client, "read_canvas", ids);
    assert.equal((await lock(["intro"], 1)).status, 204);
    assert.equal((await lock(["intro"], "x")).status, 400);
    const shown = await call(client, "read_canvas", { ...ids, bodies: [] });
    assert.equal(shown.value.nodes[0].locked_by, "owner");
    assert.equal((await call(client, "find_text", { ...ids, query: "비 오는" })).value.matches[0].locked_by, "owner");

    // Anything that would change it is refused whole: its fields, its place, its removal.
    for (const changes of [{ update_nodes: [{ id: "intro", title: "새 제목" }] }, { update_nodes: [{ id: "intro", x: 0, y: 0 }] }, { remove: ["intro"], add_nodes: [{ title: "곁" }] }]) {
      const refused = await call(client, "edit_canvas", { ...ids, revision: read.value.revision, changes });
      assert.deepEqual([refused.value.code, refused.value.retryable, refused.value.next_tool], ["node_locked", true, "edit_canvas"]);
      assert.deepEqual(refused.value.locked.map(({ id, locked_by }) => [id, locked_by]), [["intro", "owner"]]);
      assert.ok(refused.value.retry_after > 0 && refused.value.retry_after <= 30);
    }
    // A new node beside it and an edge to it go ahead.
    const beside = await call(client, "edit_canvas", { ...ids, revision: read.value.revision, changes: { add_nodes: [{ ref: "n", title: "곁가지" }], add_edges: [{ from: "intro", to: "n" }] } });
    assert.equal(beside.isError, false, JSON.stringify(beside.value));
    const versions = await call(client, "list_canvas_versions", ids);
    const restore = await call(client, "restore_canvas_version", { ...ids, version_id: versions.value.versions[0].version_id });
    assert.equal(restore.value.code, undefined, "restoring the board before the edge leaves intro as it is");

    assert.equal((await lock([], 2)).status, 204);
    const free = await call(client, "edit_canvas", { ...ids, revision: read.value.revision, changes: { update_nodes: [{ id: "intro", title: "새 제목" }] } });
    assert.equal(free.isError, false, JSON.stringify(free.value));
    assert.equal((await call(client, "read_canvas", { ...ids, bodies: [] })).value.nodes[0].locked_by, undefined);
  } finally {
    await client.close();
  }
});

test("titles, types and prop keys take 50 characters and a body 5000; an older longer body may shrink but not grow (FCV-044)", async () => {
  const project = await rest("", "POST", { name: "길이 제한" });
  const canvas = await rest(`/${project.id}/canvases`, "POST", {
    name: "1막", board: { ...emptyBoard(), nodes: [{ id: "old", title: "예전 노드", body: "가".repeat(5500), props: [] }] },
  });
  const client = await connect();
  const ids = { project_id: project.id, canvas_id: canvas.id };
  try {
    const { revision } = (await call(client, "read_canvas", { ...ids, bodies: [] })).value;
    const refused = async (changes) => (await call(client, "edit_canvas", { ...ids, revision, changes })).value;
    assert.match((await refused({ add_nodes: [{ title: "제".repeat(51) }] })).message, /add_nodes\[0\]\.title has more than 50 characters/);
    assert.match((await refused({ add_nodes: [{ title: "t", type: "유".repeat(51) }] })).message, /type has more than 50/);
    assert.match((await refused({ add_nodes: [{ title: "t", props: [{ key: "키".repeat(51), value: "v" }] }] })).message, /key has more than 50/);
    assert.equal((await refused({ add_nodes: [{ title: "t", body: "본".repeat(5001) }] })).code, "text_too_long");
    const many = "가".repeat(5500);
    const longer = await refused({ update_nodes: [{ id: "old", edits: [{ old_text: many, new_text: many + "나" }] }] });
    assert.equal(longer.code, "text_too_long");
    assert.match(longer.message, /5501 characters, more than 5000; split the text over several nodes/);
    const shorter = await refused({ update_nodes: [{ id: "old", edits: [{ old_text: many, new_text: "가".repeat(5200) }] }] });
    assert.equal(shorter.code, undefined, JSON.stringify(shorter));
    const fits = await refused({ add_nodes: [{ title: "제".repeat(50), body: "본".repeat(5000) }] });
    assert.equal(fits.code, undefined, JSON.stringify(fits));
  } finally {
    await client.close();
  }
});

test("a body limit the owner lowered holds for an AI at once, and a longer body may only shrink (FCV-115)", async () => {
  const setLimits = async (body) => {
    const response = await fetch(api.replace("/projects", "/settings"), {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ textLimits: { body, memo: 5000 } }),
    });
    assert.equal(response.status, 200);
  };
  const project = await rest("", "POST", { name: "줄인 한도" });
  const canvas = await rest(`/${project.id}/canvases`, "POST", {
    name: "1막", board: { ...emptyBoard(), nodes: [{ id: "old", title: "예전 노드", body: "가".repeat(3500), props: [] }] },
  });
  const client = await connect();
  const ids = { project_id: project.id, canvas_id: canvas.id };
  try {
    await setLimits(2000);
    assert.match((await client.callTool({ name: "help", arguments: {} })).content[0].text, /a body at most 2000/);
    const { revision, ...read } = (await call(client, "read_canvas", ids)).value;
    assert.ok(JSON.stringify(read).includes("가".repeat(3500)), "the longer body is still read whole");
    const edit = async (changes) => (await call(client, "edit_canvas", { ...ids, revision, changes })).value;
    const added = await edit({ add_nodes: [{ title: "t", body: "본".repeat(2001) }] });
    assert.equal(added.code, "text_too_long");
    assert.match(added.message, /2001 characters, more than 2000/);
    assert.equal((await edit({ update_nodes: [{ id: "old", body: "나".repeat(3501) }] })).code, "text_too_long");
    assert.equal((await edit({ update_nodes: [{ id: "old", title: "새 제목" }] })).code, undefined);
    const shorter = await edit({ update_nodes: [{ id: "old", body: "나".repeat(3000) }] });
    assert.equal(shorter.code, undefined, JSON.stringify(shorter));
  } finally {
    await setLimits(5000);
    await client.close();
  }
});

test("a tool call and the write it causes are one JSON log line each, tied by the call id, with no content (FCV-043)", async () => {
  const { project, canvas } = await seededCanvas();
  const client = await connect();
  try {
    const { revision } = (await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id, bodies: [] })).value;
    const from = output.length;
    const secret = `비밀 본문 ${Date.now()}`;
    await call(client, "edit_canvas", { project_id: project.id, canvas_id: canvas.id, revision, changes: { add_nodes: [{ title: "로그 제목", body: secret }] } });
    await call(client, "edit_canvas", { project_id: project.id, canvas_id: canvas.id, revision: "0".repeat(64), changes: { remove: ["intro"] } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const lines = output.slice(from).split("\n").flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    const calls = lines.filter((line) => line.module === "mcp" && line.event === "call" && line.tool === "edit_canvas");
    assert.deepEqual(calls.map(({ outcome, project: p, canvas: c, changes }) => [outcome, p, c, changes]), [
      ["ok", project.id, canvas.id, { add_nodes: 1 }], ["stale_revision", project.id, canvas.id, { remove: 1 }],
    ]);
    assert.ok(calls.every((line) => line.caller && /^[0-9a-f]{8}$/.test(line.call) && Number.isInteger(line.ms) && line.at && line.level));
    const write = lines.find((line) => line.module === "board" && line.event === "write");
    assert.deepEqual([write.call, write.tool, write.source, write.nodes, write.to.length], [calls[0].call, "edit_canvas", "mcp", 2, 12]);
    assert.equal(lines.find((line) => line.module === "board" && line.event === "write_refused").code, "stale_revision");
    assert.ok(!output.includes(secret) && !output.includes("로그 제목"));
  } finally {
    await client.close();
  }
});

// Stress (FCV-045): many AI calls at once, all on the revision they read before any of them landed.
test("a revision never lets a write replace what its holder has not seen, and the refusal shows it (FCV-112)", async () => {
  const project = await rest("", "POST", { name: "함께 쓰기" });
  const one = await connect(mockTokens.oauth);
  const two = await connect(mockTokens.key);
  const seeded = async () => {
    const canvas = await rest(`/${project.id}/canvases`, "POST", {
      name: "1막", board: { ...emptyBoard(), nodes: ["a", "b"].map((id) => ({ id, title: `장면 ${id}`, body: `${id} 처음 본문`, props: [{ key: "mood", value: id }] })).concat({ id: "blank", title: "빈 장면", body: "", props: [] }) },
    });
    const ids = { project_id: project.id, canvas_id: canvas.id };
    const edit = (client, revision, changes) => call(client, "edit_canvas", { ...ids, revision, changes });
    const read = async (client, args = {}) => (await call(client, "read_canvas", { ...ids, ...args })).value;
    const stored = async (id) => (await rest(`/${project.id}/canvases/${canvas.id}`)).nodes.find((node) => node.id === id);
    return { ids, edit, read, stored };
  };
  const ok = (result) => { assert.equal(result.isError, false, JSON.stringify(result.value)); return result.value; };
  try {
    // The other AI's change between the read and an own edit elsewhere stays unseen on the revision that edit returns.
    for (const [change, parts, replace] of [
      [{ body: "다른 AI의 본문" }, ["body"], { update_nodes: [{ id: "a", body: "옛 기억" }] }],
      [{ props: [{ key: "ref", value: "harbour" }] }, ["props"], { update_nodes: [{ id: "a", props: [{ key: "mood", value: "옛 기억" }] }] }],
      [{ title: "다른 AI의 제목" }, ["title"], { update_nodes: [{ id: "a", title: "옛 기억" }] }],
      [{ body: "다른 AI의 본문" }, ["body"], { remove: ["a"] }],
    ]) {
      const { edit, read, stored } = await seeded();
      const { revision } = await read(one);
      ok(await edit(two, revision, { update_nodes: [{ id: "a", ...change }] }));
      const own = ok(await edit(one, revision, { update_nodes: [{ id: "b", body: "내 본문" }] }));
      assert.deepEqual(own.changed_since_read, [{ id: "a", parts }]);
      const refused = await edit(one, own.revision, replace);
      assert.deepEqual([refused.value.code, refused.value.conflicts], ["edit_conflict", [{ id: "a", parts }]]);
      assert.deepEqual(refused.value.current, [{ id: "a", ...change }]);
      assert.deepEqual((({ title, body, props }) => ({ title, body, props }))(await stored("a")), { title: "장면 a", body: "a 처음 본문", props: [{ key: "mood", value: "a" }], ...change });
      // What it wrote itself counts as seen, and the refusal's own revision is enough to redo the change.
      const again = ok(await edit(one, own.revision, { update_nodes: [{ id: "b", body: "내 본문, 고침" }] }));
      assert.equal(again.changed_since_read, undefined);
      assert.deepEqual((await edit(one, again.revision, replace)).value.conflicts, [{ id: "a", parts }]);
      ok(await edit(one, refused.value.revision, replace));
    }

    // A partial read does not show the bodies it leaves out: no whole body over them, but edits, an empty body,
    // a deletion and a body read by itself go ahead.
    const { ids, edit, read, stored } = await seeded();
    const structure = await read(one, { bodies: [] });
    const unread = await edit(one, structure.revision, { update_nodes: [{ id: "a", body: "읽지 않고 씀" }] });
    assert.deepEqual([unread.value.code, unread.value.retryable, unread.value.current], ["not_read", true, [{ id: "a", body: "a 처음 본문" }]]);
    ok(await edit(one, structure.revision, { update_nodes: [{ id: "a", edits: [{ old_text: "처음", new_text: "다음" }] }, { id: "blank", body: "첫 글" }] }));
    assert.equal((await stored("a")).body, "a 다음 본문");
    const picked = await read(one, { bodies: ["a"] });
    ok(await edit(one, picked.revision, { update_nodes: [{ id: "a", body: "읽고 씀" }] }));
    assert.equal((await edit(one, picked.revision, { update_nodes: [{ id: "b", body: "읽지 않고 씀" }] })).value.code, "not_read");
    ok(await edit(one, picked.revision, { remove: ["b"] }));

    // known_revision carries what was read before into a partial read, and an unchanged one stays short.
    const full = await read(one);
    const later = await read(one, { bodies: [], known_revision: full.revision });
    assert.deepEqual(later, { revision: full.revision, unchanged: true, view: null, nodes: [] });
    ok(await edit(two, full.revision, { add_nodes: [{ title: "새 장면" }], update_nodes: [{ id: "blank", body: "다른 AI의 글" }] }));
    const carried = await read(one, { bodies: [], known_revision: full.revision });
    ok(await edit(one, carried.revision, { update_nodes: [{ id: "a", body: "전에 읽은 것" }] }));
    assert.deepEqual((await edit(one, carried.revision, { update_nodes: [{ id: "blank", body: "옛 기억" }] })).value.current, [{ id: "blank", body: "다른 AI의 글" }]);

    // A body never read that another then changed counts as changed: deleting it is refused too, also after an own edit.
    {
      const other = await seeded();
      const part = await other.read(one, { bodies: [] });
      ok(await other.edit(two, part.revision, { update_nodes: [{ id: "a", edits: [{ old_text: "처음", new_text: "새" }] }] }));
      const own = ok(await other.edit(one, part.revision, { update_nodes: [{ id: "b", title: "내 제목" }] }));
      assert.deepEqual(own.changed_since_read, [{ id: "a", parts: ["body"] }]);
      assert.deepEqual((await other.edit(one, own.revision, { remove: ["a"] })).value.current, [{ id: "a", body: "a 새 본문" }]);
      // Edits in a body someone else changed do not show the rest of it.
      const edits = ok(await other.edit(one, own.revision, { update_nodes: [{ id: "a", edits: [{ old_text: "새", new_text: "헌" }] }] }));
      assert.equal((await other.edit(one, edits.revision, { update_nodes: [{ id: "a", body: "덮음" }] })).value.code, "edit_conflict");
      // What it created and wrote whole it may go on changing without a read.
      const made = ok(await other.edit(one, part.revision, { add_nodes: [{ ref: "n", title: "내 장면", body: "내 글" }] }));
      const more = ok(await other.edit(one, made.revision, { update_nodes: [{ id: made.created.n, body: "내 글, 고침" }] }));
      ok(await other.edit(one, more.revision, { update_nodes: [{ id: made.created.n, body: "또 고침", title: "제목도" }] }));
      // Containers, places and the start are guarded the same way.
      const base = await other.read(one);
      const box = ok(await other.edit(one, base.revision, { add_containers: [{ ref: "box", title: "묶음", children: ["a"] }], start: "a" }));
      ok(await other.edit(two, box.revision, { place_nodes: [{ node: "b", container: box.created.box }], start: "b" }));
      const away = ok(await other.edit(one, box.revision, { update_nodes: [{ id: "blank", title: "딴 데" }] }));
      const place = await other.edit(one, away.revision, { release_nodes: ["b"] });
      assert.deepEqual([place.value.code, place.value.current.some((item) => item.id === box.created.box && item.children.length === 2)], ["edit_conflict", true]);
      assert.deepEqual((await other.edit(one, away.revision, { start: "blank" })).value.current, [{ id: null, start: "b" }]);
      // A refusal writes nothing.
      const { revision: before } = await other.read(two);
      await other.edit(one, away.revision, { start: null });
      assert.equal((await other.read(two)).revision, before);
    }

    // A body not read stays unread on the canvas its node moves to.
    {
      const from = await seeded();
      const to = await seeded();
      const source = await from.read(one, { bodies: [] });
      const target = await to.read(one);
      const moved = ok(await call(one, "move_nodes", { project_id: project.id, from_canvas_id: from.ids.canvas_id, from_revision: source.revision, to_canvas_id: to.ids.canvas_id, to_revision: target.revision, ids: ["a"] }));
      assert.equal((await to.edit(one, moved.to_revision, { update_nodes: [{ id: moved.ids.a, body: "덮음" }] })).value.code, "not_read");
      ok(await to.edit(one, moved.to_revision, { update_nodes: [{ id: "b", body: "읽은 글" }] }));
    }

    // Revisions from a search and from the history show no whole body either.
    const found = (await call(one, "find_text", { ...ids, query: "전에" })).value;
    assert.equal((await edit(one, found.revision, { update_nodes: [{ id: "a", body: "덮음" }] })).value.code, "not_read");
    const versions = (await call(one, "list_canvas_versions", ids)).value;
    assert.equal((await edit(one, versions.revision, { update_nodes: [{ id: "a", body: "덮음" }] })).value.code, "stale_revision");

    // A text too long for the refusal is left out of it, and stays unseen on its revision.
    const long = "긴 글 ".repeat(3000);
    await rest(`/${project.id}/canvases`, "POST", { name: "긴 글", board: { ...emptyBoard(), nodes: [{ id: "a", title: "가", body: long, props: [] }] } }).then(async (canvas) => {
      const at = { project_id: project.id, canvas_id: canvas.id };
      const { revision } = (await call(one, "read_canvas", { ...at, bodies: [] })).value;
      const refused = (await call(one, "edit_canvas", { ...at, revision, changes: { update_nodes: [{ id: "a", body: "짧게" }] } })).value;
      assert.deepEqual([refused.code, refused.current, refused.next_tool], ["not_read", [], "read_canvas"]);
      assert.equal((await call(one, "edit_canvas", { ...at, revision: refused.revision, changes: { update_nodes: [{ id: "a", body: "짧게" }] } })).value.code, "not_read");
    });

    // The description: edits land on the text as it is now, but do not make another's change seen.
    const { revision } = (await call(one, "read_project", { project_id: project.id })).value;
    const described = ok(await call(two, "edit_project_description", { project_id: project.id, revision, description: "다른 AI의 소개. 장르: 추리" }));
    const mine = ok(await call(one, "edit_project_description", { project_id: project.id, revision, edits: [{ old_text: "추리", new_text: "모험" }] }));
    assert.equal((await call(one, "edit_project_description", { project_id: project.id, revision: mine.revision, description: "옛 기억" })).value.code, "description_changed");
    assert.equal(mine.changed_since_read, true);
    ok(await call(one, "edit_project_description", { project_id: project.id, revision: mine.revision, edits: [{ old_text: "모험", new_text: "공포" }] }));
    assert.notEqual(described.revision, mine.revision);
  } finally {
    await one.close();
    await two.close();
  }
});

test("parallel edits on one old revision all land when they touch different things, and only one wins the same title", async () => {
  const { project, canvas } = await seededCanvas();
  const client = await connect();
  const ids = { project_id: project.id, canvas_id: canvas.id };
  try {
    const { revision } = (await call(client, "read_canvas", { ...ids, bodies: [] })).value;
    const added = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      call(client, "edit_canvas", { ...ids, revision, changes: { add_nodes: [{ title: `동시 ${index}`, x: index * 300, y: 900 }] } })));
    assert.deepEqual(added.map((result) => result.value.code ?? "ok"), Array(20).fill("ok"));
    const stored = await rest(`/${project.id}/canvases/${canvas.id}`);
    assert.equal(stored.nodes.length, 21);

    const titled = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      call(client, "edit_canvas", { ...ids, revision, changes: { update_nodes: [{ id: "intro", title: `제목 ${index}` }] } })));
    const outcomes = titled.map((result) => result.value.code ?? "ok");
    assert.deepEqual([outcomes.filter((code) => code === "ok").length, outcomes.filter((code) => code === "edit_conflict").length], [1, 9]);
  } finally {
    await client.close();
  }
});

test("edit_canvas places and sizes a node in the same call that adds it, and answers what now overlaps (FCV-039)", async () => {
  const { project, canvas } = await seededCanvas();
  const client = await connect();
  const frame = ({ x, y, width, height }) => ({ x, y, width, height });
  try {
    const first = await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id, bodies: [] });
    assert.deepEqual(frame(first.value.nodes[0]), { x: 40, y: 40, width: 244, height: 165 });
    const edit = await call(client, "edit_canvas", {
      project_id: project.id, canvas_id: canvas.id, revision: first.value.revision,
      changes: { add_nodes: [{ ref: "n", title: "옆", x: 200, y: 100, height: 300 }] },
    });
    assert.equal(edit.isError, false, JSON.stringify(edit.value));
    const added = edit.value.created.n;
    assert.deepEqual(edit.value.overlaps, [{ ids: [added, "intro"], titles: ["옆", "도입"] }]);
    const second = await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id, bodies: [] });
    assert.deepEqual(frame(second.value.nodes.find((item) => item.id === added)), { x: 200, y: 100, width: 244, height: 300 });
    const moved = await call(client, "edit_canvas", {
      project_id: project.id, canvas_id: canvas.id, revision: second.value.revision, changes: { update_nodes: [{ id: added, x: 400 }] },
    });
    assert.equal(moved.value.overlaps, undefined);
    const narrow = await call(client, "edit_canvas", {
      project_id: project.id, canvas_id: canvas.id, revision: moved.value.revision, changes: { update_nodes: [{ id: added, width: 10 }] },
    });
    assert.deepEqual([narrow.value.code, narrow.value.message], ["invalid_arguments", "changes.update_nodes[0].width must be at least 24. See the tool's inputSchema."]);
  } finally {
    await client.close();
  }
});

test("find a word, change it with body edits on that revision, and read only what changed", async () => {
  const project = await rest("", "POST", { name: "설정 통일" });
  const reference = "영화 용어 ".repeat(2000);
  const canvas = await rest(`/${project.id}/canvases`, "POST", {
    name: "시나리오",
    board: {
      ...emptyBoard(),
      nodes: [
        { id: "hall", title: "산장 내부1", body: "사냥꾼은 가지고 있는 석궁을 겨눈다.\n사냥꾼의 석궁과 칼.", props: [{ key: "무기", value: "석궁" }] },
        { id: "terms", title: "영화 용어 정리", body: reference, props: [] },
      ],
    },
  });
  const ids = { project_id: project.id, canvas_id: canvas.id };
  const client = await connect();
  try {
    const found = await call(client, "find_text", { ...ids, query: "석궁" });
    assert.equal(found.isError, false, JSON.stringify(found.value));
    assert.match(found.value.revision, /^[0-9a-f]{64}$/);
    assert.equal(found.value.total, 3);
    assert.deepEqual(found.value.matches.map((match) => [match.id, match.field, match.line, match.text]), [
      ["hall", "body", 1, "사냥꾼은 가지고 있는 석궁을 겨눈다."], ["hall", "body", 2, "사냥꾼의 석궁과 칼."], ["hall", "props.무기", 1, "석궁"],
    ]);

    // An ambiguous edit writes nothing and points at find_text.
    const ambiguous = await call(client, "edit_canvas", {
      ...ids, revision: found.value.revision, changes: { update_nodes: [{ id: "hall", edits: [{ old_text: "석궁", new_text: "총" }] }] },
    });
    assert.deepEqual([ambiguous.isError, ambiguous.value.code, ambiguous.value.retryable, ambiguous.value.next_tool], [true, "text_ambiguous", false, "find_text"]);
    assert.match(ambiguous.value.message, /^update_nodes\[0\]\.edits\[0\]\.old_text: found 2 times/);
    const missing = await call(client, "edit_canvas", {
      ...ids, revision: found.value.revision, changes: { update_nodes: [{ id: "hall", edits: [{ old_text: "석궁을", new_text: "총을" }, { old_text: "활", new_text: "총" }] }] },
    });
    assert.deepEqual([missing.value.code, missing.value.next_tool], ["text_not_found", "find_text"]);
    assert.match(missing.value.message, /^update_nodes\[0\]\.edits\[1\]\.old_text: /);
    const same = await call(client, "read_canvas", { ...ids, known_revision: found.value.revision });
    assert.deepEqual(same.value, { revision: found.value.revision, unchanged: true, view: null });

    // The revision from find_text is enough to edit, and the answer shows each change in its line.
    const edited = await call(client, "edit_canvas", {
      ...ids, revision: found.value.revision,
      changes: { update_nodes: [{ id: "hall", edits: [{ old_text: "가지고 있는 석궁을", new_text: "가지고 있는 총을" }, { old_text: "석궁과", new_text: "총과" }], props: [{ key: "무기", value: "총" }] }] },
    });
    assert.equal(edited.isError, false, JSON.stringify(edited.value));
    assert.deepEqual(edited.value.edited.map((item) => item.after), ["사냥꾼은 가지고 있는 총을 겨눈다.", "사냥꾼의 총과 칼."]);
    assert.equal((await call(client, "find_text", { ...ids, query: "석궁" })).value.total, 0);

    // Only the asked body comes back; the long reference node shows its length.
    const partial = await call(client, "read_canvas", { ...ids, bodies: ["hall"], known_revision: found.value.revision });
    // This read showed a whole body the edit had not, so its revision is another one of the same board (FCV-112).
    assert.notEqual(partial.value.revision, edited.value.revision);
    assert.deepEqual(partial.value.nodes.map((item) => [item.id, item.body, item.body_length]), [
      ["hall", "사냥꾼은 가지고 있는 총을 겨눈다.\n사냥꾼의 총과 칼.", undefined], ["terms", undefined, reference.length],
    ]);
    assert.deepEqual((await call(client, "read_canvas", { ...ids, bodies: [] })).value.nodes.map((item) => item.body), [undefined, undefined]);
    const unknown = await call(client, "read_canvas", { ...ids, bodies: ["hall", "ghost"] });
    assert.deepEqual([unknown.value.code, unknown.value.next_tool], ["unknown_node", "read_canvas"]);
    assert.match(unknown.value.message, /^bodies\[1\]: no node "ghost"/);
    const both = await call(client, "edit_canvas", {
      ...ids, revision: edited.value.revision, changes: { update_nodes: [{ id: "hall", body: "x", edits: [{ old_text: "총을", new_text: "활을" }] }] },
    });
    assert.deepEqual([both.value.code, both.value.message], ["invalid_change", "update_nodes[0].edits: give body or edits, not both"]);
    const empty = await call(client, "edit_canvas", {
      ...ids, revision: edited.value.revision, changes: { update_nodes: [{ id: "hall", edits: [{ old_text: "", new_text: "x" }] }] },
    });
    assert.deepEqual([empty.value.code, empty.value.message], ["invalid_arguments", "changes.update_nodes[0].edits[0].old_text must not be empty. See the tool's inputSchema."]);
  } finally {
    await client.close();
  }
});

test("read_canvas gives only the asked Markdown sections, the canvas's headings, and on an unchanged revision just the asked texts (FCV-082)", async () => {
  const project = await rest("", "POST", { name: "섹션 읽기" });
  const dock = "## 장소\n부두 창고.\n### 세부\n녹슨 기중기.\n## 소품\n- 손전등";
  const roof = "## 소품\n- 밧줄\n## 줄거리\n옥상 추격.";
  const canvas = await rest(`/${project.id}/canvases`, "POST", {
    name: "장면들",
    board: { ...emptyBoard(), nodes: [
      { id: "dock", title: "부두", body: dock, props: [] },
      { id: "roof", title: "옥상", body: roof, props: [] },
      { id: "plain", title: "메모 없음", body: "제목 없는 글", props: [] },
    ] },
  });
  const ids = { project_id: project.id, canvas_id: canvas.id };
  const client = await connect();
  try {
    const read = await call(client, "read_canvas", { ...ids, sections: ["소품", "## 장소"] });
    assert.equal(read.isError, false, JSON.stringify(read.value));
    assert.deepEqual(read.value.nodes.map((node) => [node.id, node.body, node.body_length, node.sections?.map((part) => part.text)]), [
      ["dock", undefined, dock.length, ["## 장소\n부두 창고.\n### 세부\n녹슨 기중기.", "## 소품\n- 손전등"]],
      ["roof", undefined, roof.length, ["## 소품\n- 밧줄"]],
      ["plain", undefined, "제목 없는 글".length, undefined],
    ]);
    assert.deepEqual(read.value.nodes[1].sections[0], { heading: "## 소품", line: 1, text: "## 소품\n- 밧줄" });
    assert.deepEqual(read.value.headings, [
      { heading: "## 소품", nodes: 2 }, { heading: "## 장소", nodes: 1 }, { heading: "### 세부", nodes: 1 }, { heading: "## 줄거리", nodes: 1 },
    ]);
    assert.equal(read.value.unmatched, undefined);
    // A full read stays as it was: whole bodies, no headings.
    const full = await call(client, "read_canvas", ids);
    assert.deepEqual([full.value.nodes[0].body, full.value.headings], [dock, undefined]);

    // bodies picks the nodes, sections the parts; an unknown heading comes back named.
    const some = await call(client, "read_canvas", { ...ids, bodies: ["roof"], sections: ["줄거리", "결말"] });
    assert.deepEqual(some.value.nodes.map((node) => [node.id, node.sections?.map((part) => part.heading) ?? null]), [["dock", null], ["roof", ["## 줄거리"]], ["plain", null]]);
    assert.deepEqual(some.value.unmatched, ["결말"]);

    // Unchanged since: only the asked texts, not the structure again.
    const again = await call(client, "read_canvas", { ...ids, sections: ["소품"], known_revision: read.value.revision });
    assert.deepEqual(again.value, {
      revision: read.value.revision, unchanged: true, view: null,
      nodes: [
        { id: "dock", sections: [{ heading: "## 소품", line: 5, text: "## 소품\n- 손전등" }], body_length: dock.length },
        { id: "roof", sections: [{ heading: "## 소품", line: 1, text: "## 소품\n- 밧줄" }], body_length: roof.length },
      ],
    });
    const bodyAgain = await call(client, "read_canvas", { ...ids, bodies: ["plain"], known_revision: read.value.revision });
    assert.deepEqual(bodyAgain.value.nodes, [{ id: "plain", body: "제목 없는 글" }]);
    const missing = await call(client, "read_canvas", { ...ids, sections: ["결말"], known_revision: read.value.revision });
    assert.deepEqual([missing.value.nodes, missing.value.unmatched, missing.value.headings.length], [[], ["결말"], 4]);

    // A section is the body's own text: a piece of it edits the body, and find_text names each line's section.
    const edited = await call(client, "edit_canvas", {
      ...ids, revision: read.value.revision, changes: { update_nodes: [{ id: "roof", edits: [{ old_text: "- 밧줄", new_text: "- 밧줄\n- 갈고리" }] }] },
    });
    assert.equal(edited.isError, false, JSON.stringify(edited.value));
    const found = await call(client, "find_text", { ...ids, query: "갈고리" });
    assert.deepEqual(found.value.matches.map((match) => [match.id, match.line, match.section]), [["roof", 3, "## 소품"]]);
    const title = await call(client, "find_text", { ...ids, query: "부두" });
    assert.deepEqual(title.value.matches.map((match) => [match.field, match.section]), [["title", undefined], ["body", "## 장소"]]);
  } finally {
    await client.close();
  }
});

test("read_canvas reports @ref mentions naming no node, refs on several nodes and refs that are not one name (FCV-084)", async () => {
  const project = await rest("", "POST", { name: "참조 검사" });
  const ref = (value) => [{ key: "ref", value }];
  const canvas = await rest(`/${project.id}/canvases`, "POST", {
    name: "대본",
    board: { ...emptyBoard(), nodes: [
      { id: "script", title: "대본 1", body: "@등대지기 [미소]: 안녕.\n[배경: @부두]\n@등대지 와 `@코드`", props: [] },
      { id: "keeper", title: "등대지기", body: "", props: ref("등대지기") },
      { id: "dock", title: "부두", body: "", props: ref("부두") },
    ] },
  });
  const ids = { project_id: project.id, canvas_id: canvas.id };
  const client = await connect();
  try {
    const read = await call(client, "read_canvas", { ...ids, bodies: [] });
    assert.deepEqual(read.value.ref_problems, { broken: [{ node: "script", line: 3, ref: "등대지" }] });
    const edited = await call(client, "edit_canvas", {
      ...ids, revision: read.value.revision,
      changes: { update_nodes: [{ id: "script", edits: [{ old_text: "@등대지 와", new_text: "@등대지기 와" }] }], add_nodes: [{ title: "부두 사본", props: ref("부두") }, { title: "이상한 것", props: ref("젖은 부두") }] },
    });
    assert.equal(edited.isError, false, JSON.stringify(edited.value));
    const again = await call(client, "read_canvas", ids);
    assert.equal(again.value.ref_problems.broken, undefined);
    assert.equal(again.value.ref_problems.duplicates[0].ref, "부두");
    assert.equal(again.value.ref_problems.duplicates[0].nodes.length, 2);
    assert.equal(again.value.ref_problems.invalid[0].ref, "젖은 부두");
    // Where a ref is used: find_text with its @.
    const used = await call(client, "find_text", { ...ids, query: "@부두" });
    assert.deepEqual(used.value.matches.map((match) => [match.id, match.line]), [["script", 2]]);
    const help = await client.callTool({ name: "help", arguments: {} });
    assert.match(help.content[0].text, /## @ references/);
  } finally {
    await client.close();
  }
});

test("find_images searches a project's images and says where each is used, logging only the count (FCV-101)", async () => {
  const { project, canvas } = await seededCanvas();
  const other = await rest(`/${project.id}/canvases`, "POST", {
    name: "2막", board: { ...emptyBoard(), nodes: [{ id: "cliff", title: "등대 절벽", body: "", props: [] }, { id: "scrap", title: "버린 장면", body: "", props: [] }],
      layout: { cliff: { x: 0, y: 0 }, scrap: { x: 400, y: 0 } } },
  });
  const upload = async (canvasId, node, name, prompt, width) => (await rest(`/${project.id}/canvases/${canvasId}/images/${node}/retrieval`, "POST", {
    data: (await noise(width, 120)).toString("base64"), mimeType: "image/png", ...(name && { name }), generation: { prompt },
  })).set.retrieval.at(-1).file;
  const lighthouse = await upload(canvas.id, "intro", "등대 새벽.png", "안개 낀 바다", 210);
  const unnamed = await upload(other.id, "cliff", null, "절벽 위 새벽빛", 220);
  const orphan = await upload(other.id, "scrap", "새벽 잔상.png", "지운 장면", 230);
  const client = await connect();
  try {
    // The node goes, its candidate list stays: the image is then used nowhere.
    const { revision } = (await call(client, "read_canvas", { project_id: project.id, canvas_id: other.id, bodies: [] })).value;
    assert.equal((await call(client, "edit_canvas", { project_id: project.id, canvas_id: other.id, revision, changes: { remove: ["scrap"] } })).isError, false);
    const from = output.length;
    const found = await call(client, "find_images", { project_id: project.id, query: "새벽" });
    assert.equal(found.value.total, 3);
    assert.deepEqual(found.value.images.map((image) => image.file), [orphan, lighthouse, unnamed]);
    const [gone, named, plain] = found.value.images;
    assert.deepEqual(gone.used_in, []);
    assert.deepEqual(named.used_in, [{ canvas_id: canvas.id, canvas: "1막", node_id: "intro", node_title: "도입", code: "Draft-01", final: false }]);
    assert.deepEqual([named.name, named.matched_in, named.prompt, named.width], ["등대 새벽.png", ["name"], "안개 낀 바다", 210]);
    assert.equal(named.download_url, `http://canvas-test:8690/api/projects/${project.id}/files/${lighthouse}/download`);
    assert.deepEqual([plain.name, plain.matched_in], [null, ["prompt"]]);
    assert.equal(plain.download_url, `http://canvas-test:8690/api/projects/${project.id}/files/${unnamed}/download?fallback=${encodeURIComponent("등대 절벽-Draft-01")}`);
    // The owner opens the link from claude.ai, another site, on the private-network name; its query, which holds
    // a node's title, never reaches the log (FCV-100).
    const logFrom = output.length;
    const opened = await new Promise((resolve, reject) => {
      get(plain.download_url.replace("http://canvas-test:8690/api/projects", api), {
        headers: { Host: "canvas-test:8690", Referer: "https://claude.ai/", "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" },
      }, (response) => { response.resume(); response.on("end", () => resolve(response)); }).on("error", reject);
    });
    assert.deepEqual([opened.statusCode, opened.headers["content-type"], /^attachment;/.test(opened.headers["content-disposition"])], [200, "image/webp", true]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const logged = output.slice(logFrom);
    assert.match(logged, /"route":"\/api\/projects\/:projectId\/files\/:fileId\/download"/);
    assert.ok(!/fallback|등대|%EB/.test(logged), logged);
    // A node's title finds the pictures it uses; a word nothing holds finds none, with a next step.
    assert.deepEqual((await call(client, "find_images", { project_id: project.id, query: "절벽 등대" })).value.images.map((image) => image.file), [unnamed]);
    const none = await call(client, "find_images", { project_id: project.id, query: "우주선" });
    assert.deepEqual([none.value.total, none.value.images], [0, []]);
    assert.match(none.value.hint, /list_image_candidates/);
    const empty = await rest("", "POST", { name: "빈 프로젝트" });
    assert.deepEqual((await call(client, "find_images", { project_id: empty.id, query: "새벽" })).value.total, 0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const lines = output.slice(from).split("\n").flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    }).filter((line) => line.module === "mcp" && line.tool === "find_images");
    assert.deepEqual(lines.map((line) => line.matches), [3, 1, 0, 0]);
    assert.ok(!output.slice(from).includes("우주선"));
  } finally {
    await client.close();
  }
});

test("add_image_candidate adds Retrieval and Refine pictures through the app's own path, and a script posts one in a single call (FCV-108)", async () => {
  const project = await rest("", "POST", { name: "MCP 그림" });
  const canvas = await rest(`/${project.id}/canvases`, "POST", {
    name: "1막", board: { ...emptyBoard(), nodes: [{ id: "cabin", title: "산장", body: "", props: [] }, { id: "pier", title: "부두", body: "", props: [] }] },
  });
  const files = () => readdir(join(dataDir, "projects", project.id, "files")).catch(() => []);
  const base = { project_id: project.id, canvas_id: canvas.id, node_id: "cabin" };
  const generation = { provider: "Noise Lab", tool: "noise-cli", prompt: "a lantern prompt nobody logs", createdAt: "2026-12-21T08:30:00Z", seed: 7 };
  const stream = await fetch(`${api}/${project.id}/canvases/${canvas.id}/events`);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  const client = await connect();
  try {
    const png = await noise(96, 120);
    const added = await call(client, "add_image_candidate", { ...base, data: png.toString("base64"), mime_type: "image/png", name: "lantern-01.png", generation, extra: { batch: 1 } });
    assert.equal(added.isError, false, JSON.stringify(added.value));
    assert.deepEqual([added.value.code, added.value.name, added.value.width, added.value.height, /^[0-9a-f]{64}$/.test(added.value.file)], ["Draft-01", "lantern-01.png", 96, 120, true]);
    assert.match(added.value.next, /set_final_image/);
    // An open tab hears of it as it does of its own upload.
    let heard = "";
    while (!heard.includes("event: images")) heard += (await reader.read()).value;
    const listed = await call(client, "list_image_candidates", base);
    assert.deepEqual([listed.value.retrieval[0].file, listed.value.retrieval[0].generation, listed.value.retrieval[0].extra], [added.value.file, generation, { batch: 1 }]);

    const refined = await call(client, "add_image_candidate", { ...base, data: (await noise(96, 120)).toString("base64"), mime_type: "image/png", refine_of: added.value.file });
    assert.deepEqual([refined.value.code, refined.value.refines, refined.value.name], ["Draft-01a", "Draft-01", null]);
    // A picture already in the project goes onto another node by its id, under the same name.
    const reused = await call(client, "add_image_candidate", { ...base, node_id: "pier", file: added.value.file });
    assert.deepEqual([reused.value.code, reused.value.name], ["Draft-01", "lantern-01.png"]);

    const stored = (await files()).length;
    const refusals = {
      duplicate: { ...base, data: png.toString("base64"), mime_type: "image/png" },
      invalid_image: { ...base, data: Buffer.from("not a picture").toString("base64"), mime_type: "image/png" },
      invalid_image_details: { ...base, data: png.toString("base64"), mime_type: "image/png", generation: { createdAt: "yesterday" } },
      node_not_found: { ...base, node_id: "nowhere", file: added.value.file },
      file_not_found: { ...base, file: "a".repeat(64) },
      unknown_file: { ...base, data: (await noise(40, 40)).toString("base64"), mime_type: "image/png", refine_of: "b".repeat(64) },
    };
    for (const [code, args] of Object.entries(refusals)) {
      const refused = await call(client, "add_image_candidate", args);
      assert.deepEqual([refused.isError, refused.value.code], [true, code], JSON.stringify(refused.value));
      assert.ok(refused.value.next_tool, code);
    }
    for (const args of [{ ...base }, { ...base, file: added.value.file, data: "AAAA", mime_type: "image/png" }, { ...base, data: "AAAA" }, { ...base, file: added.value.file, name: "x" }, { ...base, data: "AAAA", mime_type: "image/png", generation: { colour: "red" } }]) {
      assert.equal((await call(client, "add_image_candidate", args)).value.code, "invalid_arguments");
    }
    assert.equal((await files()).length, stored, "a refused picture leaves no file behind");
    // The log line carries ids and the outcome, never the picture, its name or its prompt.
    assert.ok(!output.includes(generation.prompt) && !output.includes("lantern-01.png"));
  } finally {
    await client.close();
    await reader.cancel();
  }

  // A script sends a picture of a few MB as one tools/call POST with its key: no session, no initialize.
  const large = await sharp({ create: { width: 1200, height: 1200, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 60 } } }).png().toBuffer();
  assert.ok(large.length > 3_000_000, `${large.length}`);
  const response = await fetch(`${mcp}/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${mockTokens.key}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_image_candidate", arguments: { ...base, node_id: "pier", data: large.toString("base64"), mime_type: "image/png", name: "large.png" } } }),
  });
  assert.equal(response.status, 200);
  const answer = JSON.parse((await response.json()).result.content[0].text);
  assert.deepEqual([answer.code, answer.width, answer.height], ["Draft-02", 1200, 1200]);
});

test("create_canvas, image candidates, view_image and set_final_image", async () => {
  const { project, canvas } = await seededCanvas();
  const client = await connect();
  try {
    const made = await call(client, "create_canvas", { project_id: project.id, name: "2막" });
    const fresh = await call(client, "read_canvas", { project_id: project.id, canvas_id: made.value.canvas_id });
    assert.equal(fresh.value.revision, made.value.revision);
    assert.equal(fresh.value.nodes.length, 0);

    const files = [];
    for (const width of [320, 240, 200]) {
      const answer = await rest(`/${project.id}/canvases/${canvas.id}/images/intro/retrieval`, "POST", {
        data: (await noise(width, 160)).toString("base64"), mimeType: "image/png", generation: { model: "noise", seed: width },
      });
      files.push(answer.set.retrieval.at(-1).file);
    }
    const listed = await call(client, "list_image_candidates", { project_id: project.id, canvas_id: canvas.id, node_id: "intro" });
    assert.deepEqual(listed.value.retrieval.map((item) => [item.code, item.file, "picked" in item, item.width, item.generation.seed]),
      [["Draft-01", files[0], false, 320, 320], ["Draft-02", files[1], false, 240, 240], ["Draft-03", files[2], false, 200, 200]]);
    assert.equal(listed.value.final, null);

    // A client holding the tool list from before FCV-072 learns the focus tool is gone and what to do instead.
    const removed = await call(client, "pick_image_candidate", { project_id: project.id, canvas_id: canvas.id, node_id: "intro", file: files[0], picked: true });
    assert.deepEqual([removed.isError, removed.value.code, removed.value.next_tool], [true, "unknown_tool", "help"]);
    assert.match(removed.value.message, /was removed in 0\.13.*Ask the owner which draft to refine/);

    const image = await client.callTool({ name: "view_image", arguments: { project_id: project.id, file: files[1] } });
    assert.equal(image.content[0].type, "image");
    assert.equal(image.content[0].mimeType, "image/webp");
    const thumb = await sharp(Buffer.from(image.content[0].data, "base64")).metadata();
    assert.deepEqual([thumb.format, thumb.width], ["webp", 240]);
    assert.match(image.content[1].text, /candidate Draft-02 of node intro in canvas "1막"/);

    // The first 8 or more characters name the file when only one starts so, and the caption gives the whole id (FCV-083).
    const short = await client.callTool({ name: "view_image", arguments: { project_id: project.id, file: files[1].slice(0, 8) } });
    assert.equal(short.content[0].data, image.content[0].data);
    assert.ok(short.content[1].text.startsWith(`File ${files[1]}. Image ${files[1].slice(0, 8)}`), short.content[1].text);
    const twins = ["0".repeat(56), "1".repeat(56)].map((rest) => `0123abcd${rest}`);
    const twinPaths = twins.map((id) => join(dataDir, "projects", project.id, "files", `${id}.json`));
    for (const path of twinPaths) await writeFile(path, "{}");
    const ambiguous = await call(client, "view_image", { project_id: project.id, file: "0123abcd" });
    assert.deepEqual([ambiguous.value.code, ambiguous.value.retryable, ambiguous.value.next_tool, ambiguous.value.matches], ["file_ambiguous", false, "list_image_candidates", 2]);
    for (const path of twinPaths) await rm(path);
    // A name belongs to the file: rename_image takes a short id, and the candidates and the caption show it (FCV-099).
    const named = await call(client, "rename_image", { project_id: project.id, file: files[1].slice(0, 8), name: "등대 새벽" });
    assert.deepEqual(named.value, { file: files[1], name: "등대 새벽" });
    const relisted = await call(client, "list_image_candidates", { project_id: project.id, canvas_id: canvas.id, node_id: "intro" });
    assert.deepEqual(relisted.value.retrieval.map((item) => item.name), [null, "등대 새벽", null]);
    const captioned = await client.callTool({ name: "view_image", arguments: { project_id: project.id, file: files[1] } });
    assert.match(captioned.content[1].text, /^Image [0-9a-f]{8} "등대 새벽" \(/);
    const badName = await call(client, "rename_image", { project_id: project.id, file: files[1], name: "두\n줄" });
    assert.deepEqual([badName.value.code, badName.value.next_tool], ["invalid_name", "rename_image"]);
    assert.equal((await call(client, "rename_image", { project_id: project.id, file: "fedcba98", name: "x" })).value.code, "file_not_found");
    // Each candidate carries the link the owner saves it from, on the private-network name; one without a name
    // is saved under its code (FCV-100). The link's path is the download route.
    const links = relisted.value.retrieval.map((item) => item.download_url);
    assert.deepEqual(links, [
      `http://canvas-test:8690/api/projects/${project.id}/files/${files[0]}/download?fallback=Draft-01`,
      `http://canvas-test:8690/api/projects/${project.id}/files/${files[1]}/download`,
      `http://canvas-test:8690/api/projects/${project.id}/files/${files[2]}/download?fallback=Draft-03`,
    ]);
    const saved = await fetch(links[1].replace("http://canvas-test:8690/api/projects", api));
    assert.deepEqual([saved.status, saved.headers.get("content-disposition").includes("filename*=UTF-8''%EB%93%B1%EB%8C%80%20%EC%83%88%EB%B2%BD.webp")], [200, true]);
    assert.ok(captioned.content[1].text.endsWith(` The owner saves it from ${links[1]}`), captioned.content[1].text);
    assert.equal((await call(client, "rename_image", { project_id: project.id, file: files[1], name: "" })).value.name, null);
    const none = await call(client, "view_image", { project_id: project.id, file: "fedcba98" });
    assert.equal(none.value.code, "file_not_found");
    assert.equal((await call(client, "view_image", { project_id: project.id, file: files[1].slice(0, 7) })).value.code, "invalid_arguments");

    const { revision } = (await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id })).value;
    const outside = await call(client, "set_final_image", { project_id: project.id, canvas_id: canvas.id, node_id: "intro", file: "a".repeat(64), revision });
    assert.deepEqual([outside.value.code, outside.value.next_tool], ["unknown_file", "list_image_candidates"]);
    const final = await call(client, "set_final_image", { project_id: project.id, canvas_id: canvas.id, node_id: "intro", file: files[1], revision });
    assert.equal(final.isError, false, JSON.stringify(final.value));
    assert.equal((await rest(`/${project.id}/canvases/${canvas.id}`)).nodes[0].image, files[1]);
    const after = await call(client, "read_canvas", { project_id: project.id, canvas_id: canvas.id });
    assert.equal(after.value.revision, final.value.revision);
    assert.deepEqual(after.value.images.intro, { retrieval: 3, refine: 0, final: { file: files[1], code: "Draft-02" } });
  } finally {
    await client.close();
  }
});

test("the server reports the release version from package.json", async () => {
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const client = await connect();
  try {
    assert.deepEqual(client.getServerVersion(), { name: "fronycanvas", version });
  } finally {
    await client.close();
  }
});
