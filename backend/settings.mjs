// The owner's settings that hold on every device and for an AI too (FCV-115): how long a body and a memo may run.
// <data>/settings.json, { textLimits: { body, memo } }; without it the defaults of shared/board-graph.js hold.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkTextLimits, textLimits } from "../shared/board-graph.js";
import { errorFields, log } from "./log.mjs";

let limits = { body: textLimits.body, memo: textLimits.memo };
const pathIn = (dataDir) => join(dataDir, "settings.json");

export async function loadSettings(dataDir) {
  try {
    limits = checkTextLimits(JSON.parse(await readFile(pathIn(dataDir), "utf8")).textLimits);
  } catch (error) {
    // A damaged file is no reason not to start: the defaults hold until the next save.
    if (error.code !== "ENOENT") log("server", "settings_unreadable", errorFields(error), "error");
  }
}

export const settings = () => ({ textLimits: limits });

export async function saveSettings(dataDir, value, writeAtomic) {
  const next = checkTextLimits(value?.textLimits);
  await writeAtomic(pathIn(dataDir), JSON.stringify({ textLimits: next }, null, 2) + "\n");
  limits = next;
  log("server", "settings", next);
  return settings();
}
