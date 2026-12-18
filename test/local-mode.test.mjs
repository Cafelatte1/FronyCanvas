import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:net";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Local mode (FCV-092) and the npx entry (FCV-093), run from the checkout as the package runs them.
const freePort = () => new Promise((resolve) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
// Nothing inherited may point a test server at real settings, data or FronyAuth.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(FRONY|MY)/.test(name)));

let dataDir;
let port;
let env;
const clients = [];

async function connect() {
  const transport = new StdioClientTransport({ command: process.execPath, args: ["bin/fronycanvas.mjs", "stdio"], env, stderr: "pipe" });
  transport.stderr.on("data", (chunk) => process.stderr.write(chunk));
  const client = new Client({ name: "local-mode-test", version: "1.0.0" });
  await client.connect(transport);
  clients.push(client);
  return client;
}
const call = async (client, name, args = {}) => {
  const result = await client.callTool({ name, arguments: args });
  return { ...result, body: result.content[0].type === "text" ? result.content[0].text : null };
};
const about = () => fetch(`http://127.0.0.1:${port}/api/about`).then((response) => response.json());
// A raw request, so the Host header can be what a DNS-rebinding page would send.
const raw = (headers, body) => new Promise((resolve, reject) => {
  const sent = request({ host: "127.0.0.1", port, method: "POST", path: "/mcp", headers: {
    "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers,
  } }, (response) => {
    let text = "";
    response.on("data", (chunk) => text += chunk);
    response.on("end", () => resolve({ status: response.statusCode, text }));
  });
  sent.on("error", reject);
  sent.end(JSON.stringify(body));
});
const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "fronycanvas-local-test-"));
  port = await freePort();
  env = {
    ...cleanEnv(), FRONYCANVAS_PORT: String(port), FRONYCANVAS_DATA_DIR: dataDir, FRONYCANVAS_EXAMPLE: "en",
    FRONYCANVAS_LOG_DIR: join(dataDir, "..", `${dataDir.split(/[\\/]/).pop()}-logs`),
  };
});

after(async () => {
  for (const client of clients) await client.close().catch(() => {});
  await rm(dataDir, { recursive: true, force: true });
  await rm(env.FRONYCANVAS_LOG_DIR, { recursive: true, force: true });
});

test("stdio starts the canvas on loopback, needs no token and writes into the given data folder", async () => {
  const client = await connect();
  assert.deepEqual({ ...(await about()), version: undefined }, { app: "fronycanvas", version: undefined, local: true });
  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === "edit_canvas"));
  const created = await call(client, "create_project", { name: "Lantern Ferry" });
  assert.equal(created.isError, undefined, created.body);
  const { project_id: projectId } = JSON.parse(created.body);
  assert.ok((await readdir(join(dataDir, "projects"))).includes(projectId));
  // The AI can tell the owner where to look.
  assert.match((await call(client, "help")).body, new RegExp(`http://127\\.0\\.0\\.1:${port}`));
});

test("local /mcp refuses other sites and host names but takes a plain local request", async () => {
  assert.equal((await raw({ Origin: "http://evil.example" }, initialize)).status, 403);
  assert.equal((await raw({ Host: `evil.example:${port}` }, initialize)).status, 403);
  const plain = await raw({}, initialize);
  assert.equal(plain.status, 200);
  assert.equal(JSON.parse(plain.text).result.serverInfo.name, "fronycanvas");
  // No CORS: a page elsewhere cannot read the answer.
  const preflight = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "OPTIONS", headers: { Origin: `http://127.0.0.1:${port}`, "Access-Control-Request-Method": "POST" } });
  assert.equal(preflight.headers.get("access-control-allow-origin"), null);
});

test("a second client uses the running server and takes over when the first one stops", async () => {
  const second = await connect();
  // The example the fresh folder started with (FCV-102), and the project the first test made.
  assert.equal(JSON.parse((await call(second, "list_projects")).body).length, 2);
  await clients[0].close();
  // The first client's server is gone; the next call starts one again on the same data.
  const listed = await call(second, "list_projects");
  assert.equal(listed.isError, undefined, listed.body);
  assert.match(listed.body, /Lantern Ferry/);
  assert.equal((await about()).local, true);
});

test("the app command reports a running FronyCanvas instead of starting another", async () => {
  const child = spawn(process.execPath, ["bin/fronycanvas.mjs", "--no-open"], { env, stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (chunk) => output += chunk);
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  assert.match(output, new RegExp(`already running at http://127\\.0\\.0\\.1:${port}`));
});

test("the app command serves until it is stopped", async () => {
  const appPort = await freePort();
  const child = spawn(process.execPath, ["bin/fronycanvas.mjs", "--no-open"], {
    env: { ...env, FRONYCANVAS_PORT: String(appPort) }, stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  await new Promise((resolve, reject) => {
    child.once("exit", () => reject(new Error("the app command exited")));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("Press Ctrl+C")) resolve();
    });
  });
  assert.match(output, new RegExp(`running at http://127\\.0\\.0\\.1:${appPort}\\nMCP: http://127\\.0\\.0\\.1:${appPort}/mcp`));
  assert.equal((await fetch(`http://127.0.0.1:${appPort}/api/about`).then((response) => response.json())).local, true);
  child.kill("SIGTERM");
  await once(child, "exit");
  await assert.rejects(fetch(`http://127.0.0.1:${appPort}/api/about`));
});

test("a new data folder starts with the example in the system's language and its two templates, once (FCV-102)", async () => {
  const folder = await mkdtemp(join(tmpdir(), "fronycanvas-example-test-"));
  const appPort = await freePort();
  const { LC_ALL: _all, LC_MESSAGES: _messages, ...rest } = env;
  const start = async () => {
    const child = spawn(process.execPath, ["bin/fronycanvas.mjs", "--no-open"], {
      env: { ...rest, FRONYCANVAS_EXAMPLE: "", LANG: "ko_KR.UTF-8", FRONYCANVAS_PORT: String(appPort), FRONYCANVAS_DATA_DIR: join(folder, "data"), FRONYCANVAS_LOG_DIR: join(folder, "logs") },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    await new Promise((resolve, reject) => {
      child.once("exit", () => reject(new Error("the app command exited")));
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.includes("Press Ctrl+C")) resolve();
      });
    });
    return child;
  };
  const api = (path = "") => fetch(`http://127.0.0.1:${appPort}/api/projects${path}`).then((response) => response.json());
  let child;
  try {
    child = await start();
    const [example] = await api();
    assert.equal(example.name, "예시 프로젝트");
    const detail = await api(`/${example.id}`);
    assert.deepEqual(detail.templates.map((template) => [template.name, template.type]), [["장면", "장면"], ["대본", "대본"]]);
    const board = await api(`/${example.id}/canvases/${detail.canvases[0].id}`);
    assert.equal(board.nodes.length, 7);
    assert.ok(!board.edges.some((edge) => board.containers.some((container) => [edge.from, edge.to].includes(container.id))));
    child.kill("SIGTERM");
    await once(child, "exit");
    // Deleted, it does not come back: the folder has held projects before.
    await rm(join(folder, "data", "projects", example.id), { recursive: true });
    child = await start();
    assert.deepEqual(await api(), []);
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
    await rm(folder, { recursive: true, force: true });
  }
});

test("local mode never runs beside the FronyAuth listener or off loopback, and that listener still needs its settings", async () => {
  const exitCode = async (extra) => {
    const child = spawn(process.execPath, ["backend/index.mjs"], {
      env: { ...cleanEnv(), PORT: "0", FRONYCANVAS_DATA_DIR: dataDir, ...extra }, stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.resume();
    child.stderr.resume();
    const [code] = await once(child, "exit");
    return code;
  };
  assert.equal(await exitCode({ FRONYCANVAS_LOCAL: "1", FRONYCANVAS_MCP_PORT: "0" }), 1);
  assert.equal(await exitCode({ FRONYCANVAS_LOCAL: "1", FRONYCANVAS_HOST: "0.0.0.0" }), 1);
  assert.equal(await exitCode({ FRONYCANVAS_MCP_PORT: "0" }), 1);
});
