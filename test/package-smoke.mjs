// The npm package as a user gets it (FCV-093): pack, install into an empty folder, then run the installed
// `fronycanvas` in local mode on a temp data folder and a free port. CI runs it on the lowest Node that
// package.json's `engines` allows. Usage: node test/package-smoke.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const npm = (args, options = {}) => execFileSync("npm", args, { encoding: "utf8", shell: process.platform === "win32", ...options });
const freePort = () => new Promise((resolve) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

const work = await mkdtemp(join(tmpdir(), "fronycanvas-package-"));
let client;
try {
  // prepack builds dist/ first; its output comes on stdout ahead of the JSON.
  const output = npm(["pack", "--json", "--pack-destination", work], { stdio: ["ignore", "pipe", "inherit"] });
  const [packed] = JSON.parse(output.slice(output.search(/^\[\s*\{(?![\s\S]*^\[\s*\{)/m)));
  const paths = packed.files.map((file) => file.path);
  for (const needed of ["bin/fronycanvas.mjs", "backend/index.mjs", "shared/board.mjs", "dist/index.html", "dist/.vite/license.md", "THIRD_PARTY_NOTICES.md", "LICENSE"]) {
    assert.ok(paths.includes(needed), `the package lacks ${needed}`);
  }
  const stray = paths.filter((path) => /^(data|test|docs|\.claude|\.github|\.portfolio-video|node_modules)\//.test(path)
    || (path.startsWith("frontend/") && !/^frontend\/src\/fonts\/(?:[^/]+\.txt|[^/]+\/OFL\.txt)$/.test(path)));
  assert.deepEqual(stray, [], "the package carries files it must not");
  console.log(`packed ${packed.filename}: ${packed.entryCount} files, ${(packed.size / 1e6).toFixed(1)} MB`);

  const app = join(work, "app");
  npm(["install", "--no-audit", "--no-fund", "--prefix", app, join(work, packed.filename)], { stdio: "inherit" });
  await access(join(app, "node_modules", ".bin", process.platform === "win32" ? "fronycanvas.cmd" : "fronycanvas"));

  const port = await freePort();
  const data = join(work, "data");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(FRONY|MY)/.test(name)));
  const transport = new StdioClientTransport({
    command: process.execPath, args: [join(app, "node_modules", "fronycanvas", "bin", "fronycanvas.mjs"), "stdio"],
    cwd: work, env: { ...env, FRONYCANVAS_PORT: String(port), FRONYCANVAS_DATA_DIR: data, FRONYCANVAS_LOG_DIR: join(work, "logs") },
    stderr: "inherit",
  });
  client = new Client({ name: "package-smoke", version: "1.0.0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === "edit_canvas"), "edit_canvas is missing from tools/list");
  const created = await client.callTool({ name: "create_project", arguments: { name: "Harbor Lights" } });
  assert.ok(!created.isError, created.content[0].text);
  const { project_id: projectId } = JSON.parse(created.content[0].text);
  assert.ok((await readdir(join(data, "projects"))).includes(projectId), "the project is not in the data folder");

  // The page and its script come from the installed package, whatever the working directory.
  const page = await fetch(`http://127.0.0.1:${port}/`).then((response) => response.text());
  const script = page.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(script, "the page names no script");
  assert.equal((await fetch(`http://127.0.0.1:${port}${script}`)).status, 200);
  console.log(`node ${process.version}: ${tools.length} tools, project written, page and script served`);
} finally {
  await client?.close();
  await rm(work, { recursive: true, force: true });
}
