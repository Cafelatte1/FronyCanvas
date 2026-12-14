// Migration of stored boards to format v2 (FCV-017, run in FCV-018), whose inline images then move
// into the project's file store (FCV-023). Usage: node backend/migrate-data.mjs <dataDir> [--dry-run]
import { randomUUID } from "node:crypto";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { migrateBoard, validateBoardV1, validateBoardV2 } from "../shared/board.mjs";
import { externalize } from "./externalize.mjs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const positional = args.filter((arg) => !arg.startsWith("-"));
if (positional.length !== 1 || args.some((arg) => arg.startsWith("-") && arg !== "--dry-run")) {
  console.error("usage: node backend/migrate-data.mjs <dataDir> [--dry-run]");
  process.exit(2);
}
const [dataDir] = positional;

async function folders(path, optional) {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => join(path, entry.name))
      .sort();
  } catch (error) {
    if (optional && error.code === "ENOENT") return [];
    throw error;
  }
}

async function writeAtomic(path, text) {
  const temp = join(dirname(path), "." + randomUUID());
  try {
    await writeFile(temp, text, { flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

let failed = 0;
for (const project of await folders(join(dataDir, "projects"), false)) {
  for (const canvas of await folders(join(project, "canvases"), true)) {
    const path = join(canvas, "board.json");
    const name = relative(dataDir, path).split(sep).join("/");
    let text;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    try {
      const board = JSON.parse(text);
      let v2;
      let report;
      if (board?.version === 2) {
        v2 = validateBoardV2(board);
        if (!Object.keys(v2.files).length) {
          console.log(`${name}: already v2, left as is`);
          continue;
        }
        report = "v2";
      } else {
        const v1 = validateBoardV1(board);
        v2 = validateBoardV2(migrateBoard(v1));
        const links = v2.decorations.filter((decoration) => decoration.kind === "link").length;
        report = `v1 items=${v1.items.length} links=${v1.links.length} -> v2 nodes=${v2.nodes.length} ` +
          `edges=${v2.edges.length} decorations=${v2.decorations.length - links} annotation-links=${links}`;
      }
      const inline = Object.keys(v2.files).length;
      if (inline) {
        const result = await externalize(project, v2, { dryRun });
        v2 = result.board;
        report += ` inline-files=${inline} -> refs, new stored files=${result.stored.length}` +
          (result.stored.length ? ` (${result.stored.join(", ")})` : "");
      }
      console.log(`${name}: ${report}` + (dryRun ? " (dry run, not written)" : ""));
      if (!dryRun) await writeAtomic(path, JSON.stringify(v2, null, 2) + "\n");
    } catch (error) {
      failed += 1;
      console.error(`${name}: FAILED, not written: ${error.message}`);
    }
  }
}
if (failed) {
  console.error(`${failed} board(s) failed`);
  process.exitCode = 1;
}
