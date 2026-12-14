import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// playwright.config.mjs hands over the dir so tests can look at stored files.
const data = process.env.FRONYCANVAS_E2E_DATA_DIR || await mkdtemp(join(tmpdir(), "fronycanvas-e2e-"));
const server = spawn(process.execPath, ["backend/index.mjs"], {
  env: { ...process.env, PORT: "5511", FRONYCANVAS_HOST: "127.0.0.1", FRONYCANVAS_DATA_DIR: data },
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
const code = await new Promise((resolve) => {
  server.once("exit", (code) => resolve(code ?? 0));
  server.once("error", (error) => { console.error(error); resolve(1); });
});
await rm(data, { recursive: true, force: true });
process.exitCode = code;
