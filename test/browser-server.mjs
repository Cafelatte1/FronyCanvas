import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mockServiceKey, startMockIntrospect } from "./mock-introspect.mjs";

// playwright.config.mjs hands over the dir so tests can look at stored files.
const data = process.env.FRONYCANVAS_E2E_DATA_DIR || await mkdtemp(join(tmpdir(), "fronycanvas-e2e-"));
// The MCP listener (FCV-021) on 5512 checks bearers against a mock introspection on 5513; inherited
// FRONY_* settings are dropped so the test server never calls a real FronyAuth.
const mock = await startMockIntrospect({ port: 5513 });
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("FRONY_")));
const server = spawn(process.execPath, ["backend/index.mjs"], {
  env: {
    ...env, PORT: "5511", FRONYCANVAS_HOST: "127.0.0.1", FRONYCANVAS_DATA_DIR: data,
    FRONYCANVAS_MCP_PORT: "5512", FRONY_AUTH_URL: mock.url, FRONY_SERVICE_KEY: mockServiceKey,
    FRONY_AUTH_ISSUER: mock.url, FRONYCANVAS_MCP_RESOURCE: "http://127.0.0.1:5512/mcp",
  },
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
const code = await new Promise((resolve) => {
  server.once("exit", (code) => resolve(code ?? 0));
  server.once("error", (error) => { console.error(error); resolve(1); });
});
await mock.close();
await rm(data, { recursive: true, force: true });
process.exitCode = code;
