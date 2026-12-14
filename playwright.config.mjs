import { defineConfig, devices } from "@playwright/test";

const url = "http://127.0.0.1:5511";

export default defineConfig({
  testDir: "./test/e2e",
  timeout: 35_000,
  use: { baseURL: url, trace: "retain-on-failure" },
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
