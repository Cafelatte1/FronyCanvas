#!/usr/bin/env node
// `npx fronycanvas` (FCV-093): FronyCanvas on this computer, in local mode (FCV-092). With no argument it starts
// the canvas and its MCP endpoint on one loopback port and opens the browser. `stdio` is what an MCP client
// launches: it hands each message to that same server, starting it first when none runs. One server owns a data
// folder, because edit locks, read revisions and the open tab's live updates live in its memory, so a second
// client never opens the files itself.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const usage = `Usage: fronycanvas [stdio] [--no-open]

  fronycanvas          start FronyCanvas and open it in the browser; MCP is at <address>/mcp
  fronycanvas stdio    MCP over stdin and stdout, for Claude Desktop and other MCP clients;
                       starts FronyCanvas too when it is not running yet

Settings:
  FRONYCANVAS_PORT      port on 127.0.0.1 (default 8690)
  FRONYCANVAS_DATA_DIR  data folder (default ${join("<user folder>", "Frony", "FronyCanvas", "data")})
  FRONYCANVAS_LOG_DIR   log folder (default beside the data folder)
  FRONYCANVAS_EXAMPLE   example a new data folder starts with: ko, en or off (default from the system language)
`;
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(usage);
  process.exit(0);
}
const mode = args.find((arg) => !arg.startsWith("-")) ?? "app";
if (!["app", "stdio"].includes(mode) || args.some((arg) => arg.startsWith("-") && arg !== "--no-open")) {
  process.stderr.write(usage);
  process.exit(2);
}

const port = Number(process.env.FRONYCANVAS_PORT || 8690);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write(`FRONYCANVAS_PORT must be a port number, not "${process.env.FRONYCANVAS_PORT}".\n`);
  process.exit(2);
}
// The folder FronyBoard uses too: %LOCALAPPDATA%\Frony on Windows, ~/.Frony elsewhere.
const home = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Frony", "FronyCanvas") : join(homedir(), ".Frony", "FronyCanvas");
const dataDir = resolve(process.env.FRONYCANVAS_DATA_DIR || join(home, "data"));
const logDir = resolve(process.env.FRONYCANVAS_LOG_DIR || join(home, "logs"));
// A new data folder starts with the example project (FCV-102), in Korean on a Korean system and in English otherwise.
const systemLanguage = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
const example = process.env.FRONYCANVAS_EXAMPLE || (/^ko/i.test(systemLanguage) ? "ko" : "en");
const address = `http://127.0.0.1:${port}`;
const say = (text) => (mode === "stdio" ? process.stderr : process.stdout).write(text + "\n");

// Who answers on the port: a FronyCanvas server's /api/about, "other", or null when nothing does.
async function probe() {
  try {
    const response = await fetch(`${address}/api/about`, { headers: { "X-FronyCanvas-Probe": "1" }, signal: AbortSignal.timeout(3000) });
    const about = response.ok ? await response.json().catch(() => null) : null;
    return about?.app === "fronycanvas" ? about : "other";
  } catch {
    return null;
  }
}

let hosted = null;
function startServer() {
  const child = spawn(process.execPath, [join(root, "backend", "index.mjs")], {
    cwd: root,
    env: {
      ...process.env, NODE_ENV: "production", FRONYCANVAS_LOCAL: "1", FRONYCANVAS_HOST: "127.0.0.1", PORT: String(port),
      FRONYCANVAS_DATA_DIR: dataDir, FRONYCANVAS_LOG_DIR: logDir, FRONYCANVAS_EXAMPLE: example,
    },
    // Its JSON log goes to the log folder; stdout is read and dropped so it never reaches an MCP client.
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  child.stdout.resume();
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  return new Promise((resolve, reject) => {
    child.on("message", (message) => {
      if (!message?.listening) return;
      hosted = child;
      resolve(child);
    });
    child.once("exit", (code) => {
      if (hosted === child) hosted = null;
      reject(new Error(`FronyCanvas stopped while starting (exit code ${code}).`));
    });
  });
}

// A running local FronyCanvas on the port, else one started here. Two clients starting at once race for the port;
// the loser finds the winner on its second look.
async function ensureServer() {
  const found = await probe();
  if (found?.local) return false;
  if (found) {
    throw new Error(found === "other"
      ? `Port ${port} is taken by another program. Set FRONYCANVAS_PORT to a free port.`
      : `A FronyCanvas server that is not in local mode answers on port ${port}. Set FRONYCANVAS_PORT to a free port.`);
  }
  try {
    await startServer();
    return true;
  } catch (error) {
    if ((await probe())?.local) return false;
    throw error;
  }
}

function openBrowser() {
  const [command, ...rest] = process.platform === "darwin" ? ["open", address]
    : process.platform === "win32" ? ["cmd", "/c", "start", "", address] : ["xdg-open", address];
  spawn(command, rest, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

if (mode === "app") {
  let started;
  try {
    started = await ensureServer();
  } catch (error) {
    say(error.message);
    process.exit(1);
  }
  say(started
    ? `FronyCanvas is running at ${address}\nMCP: ${address}/mcp\nData: ${dataDir}\nPress Ctrl+C to stop.`
    : `FronyCanvas is already running at ${address}`);
  if (!args.includes("--no-open")) openBrowser();
  if (started) {
    // Ctrl+C reaches the server too; this process ends when it does.
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => hosted?.kill("SIGTERM"));
    hosted.once("exit", (code) => process.exit(code ?? 0));
  }
} else {
  let ensuring = null;
  const ensure = () => (ensuring ??= ensureServer().finally(() => { ensuring = null; }));
  try {
    await ensure();
  } catch (error) {
    say(error.message);
    process.exit(1);
  }

  const write = (message) => process.stdout.write(JSON.stringify(message) + "\n");
  const post = (line) => fetch(`${address}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: line,
  });
  // One JSON-RPC message per line, posted as it is; the server answers in JSON (enableJsonResponse).
  async function forward(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } });
    }
    const failed = (text) => {
      if (message?.id !== undefined) write({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: text } });
      else say(text);
    };
    let response;
    try {
      try {
        response = await post(line);
      } catch {
        // The server went away (its client closed): start or find it again, once.
        await ensure();
        response = await post(line);
      }
    } catch (error) {
      return failed(`FronyCanvas could not be reached at ${address}: ${error.message}`);
    }
    const text = await response.text();
    if (!text) return;
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return failed(`FronyCanvas answered ${response.status} without JSON.`);
    }
    if (body?.jsonrpc || Array.isArray(body)) return write(body);
    failed(`FronyCanvas refused the request (${response.status}): ${body?.message ?? "no reason given"}`);
  }

  const pending = new Set();
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    const task = forward(line).finally(() => pending.delete(task));
    pending.add(task);
  });
  lines.once("close", async () => {
    await Promise.allSettled(pending);
    hosted?.kill("SIGTERM");
    process.exit(0);
  });
}
