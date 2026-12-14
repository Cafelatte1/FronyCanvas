import { rm } from "node:fs/promises";

// Playwright stops the web server with a signal that skips its own cleanup, so the data dir goes here.
export default async function teardown() {
  const data = process.env.FRONYCANVAS_E2E_DATA_DIR;
  if (data) await rm(data, { recursive: true, force: true });
}
