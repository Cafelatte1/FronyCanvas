import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const url = "http://127.0.0.1:5511";
// The test server's data dir, made once here so workers (which inherit the variable) can check stored files.
process.env.FRONYCANVAS_E2E_DATA_DIR ??= mkdtempSync(join(tmpdir(), "fronycanvas-e2e-"));

export default defineConfig({
  testDir: "./test/e2e",
  globalTeardown: "./test/e2e-teardown.mjs",
  timeout: 35_000,
  use: {
    baseURL: url, trace: "retain-on-failure",
    // The suite finds controls by their Korean names, so it runs the interface in Korean (FCV-049); English is
    // the default, which the language tests check from an empty storage state.
    storageState: { cookies: [], origins: [{ origin: url, localStorage: [{ name: "fronycanvas-language", value: "ko" }] }] },
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], channel: process.env.FRONYCANVAS_CHROMIUM_CHANNEL ?? process.env.MYCANVAS_CHROMIUM_CHANNEL } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: "node test/browser-server.mjs",
    url: url + "/api/projects",
    reuseExistingServer: false,
  },
});
