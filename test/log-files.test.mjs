import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogFiles } from "../backend/log.mjs";

test("log lines go to dated files, a new part each fifth of the cap, and the oldest go to keep the folder within it (FCV-047)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fronycanvas-logs-"));
  try {
    let clock = new Date("2026-12-14T23:59:00Z");
    const write = createLogFiles({ dir, maxBytes: 10_000, now: () => clock });
    const line = (label) => JSON.stringify({ label, pad: "x".repeat(180) });
    for (let index = 0; index < 5; index += 1) write(line(`a${index}`));
    clock = new Date("2026-12-15T00:01:00Z");
    for (let index = 0; index < 60; index += 1) write(line(`b${index}`));
    clock = new Date("2026-12-16T10:00:00Z");
    write(line("c0"));

    const names = (await readdir(dir)).sort();
    let total = 0;
    for (const name of names) total += (await stat(join(dir, name))).size;
    assert.ok(total <= 10_000, `folder holds ${total} bytes`);
    // The first day went first; the newest lines are all there.
    assert.ok(!names.includes("2026-12-14.jsonl"), names.join(" "));
    assert.ok(names.some((name) => /^2026-12-15\.\d+\.jsonl$/.test(name)), names.join(" "));
    assert.match(await readFile(join(dir, "2026-12-16.jsonl"), "utf8"), /"label":"c0"/);
    const newest = names.filter((name) => name.startsWith("2026-12-15")).sort((one, two) => Number(one.split(".")[1]) - Number(two.split(".")[1])).at(-1);
    assert.match(await readFile(join(dir, newest), "utf8"), /"label":"b59"/);

    // A folder that cannot be written loses the line in the file, and nothing throws.
    await rm(dir, { recursive: true, force: true });
    clock = new Date("2026-12-17T00:00:00Z");
    assert.doesNotThrow(() => write(line("lost")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
