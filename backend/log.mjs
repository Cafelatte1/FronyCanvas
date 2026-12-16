// The server's log (FCV-043): one JSON line per event, `{ at, level, module, event, ...fields }`, on stdout
// (errors on stderr), so `docker logs` can be filtered with jq and counted per module and event. With
// FRONYCANVAS_LOG_DIR set, every line also goes to dated files there that outlive the container (FCV-047). Lines
// carry ids, counts, codes, revisions (first 12 hex digits) and durations only, never a title, body,
// prop, token or key, so a log can be shared as it is. Fields of the request or tool call being served
// (its id, the MCP caller and tool) ride along on every line it causes, through `withLogContext`.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readdirSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

const scope = new AsyncLocalStorage();
// A reader that went away (a closed pipe) costs the log, never the server.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error) => {
    if (error.code !== "EPIPE") throw error;
  });
}

export const newLogId = () => randomBytes(4).toString("hex");
export const withLogContext = (fields, action) => scope.run({ ...scope.getStore(), ...fields }, action);
// A revision or ETag as its first 12 hex digits, enough to tell versions apart in a log.
export const shortRevision = (value) => typeof value === "string" ? value.replace(/"/g, "").slice(0, 12) : null;

// Log files (FCV-047): `<dir>/<YYYY-MM-DD>.jsonl` in UTC, then `<date>.2.jsonl`, `<date>.3.jsonl`, … once a
// part reaches a fifth of `maxBytes`. Whenever a part is opened, the oldest parts go until the closed ones
// leave room for a full new part, so the folder stays within `maxBytes`. A file that cannot be written costs
// that line in the file, never the server.
const part = /^(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.jsonl$/;

export function createLogFiles({ dir, maxBytes, now = () => new Date() }) {
  const partBytes = Math.max(1024, Math.floor(maxBytes / 5));
  mkdirSync(dir, { recursive: true });
  let open = null;
  const parts = () => readdirSync(dir).flatMap((name) => {
    const match = part.exec(name);
    return match ? [{ name, date: match[1], index: Number(match[2] ?? 1), bytes: statSync(join(dir, name)).size }] : [];
  }).sort((one, two) => one.date.localeCompare(two.date) || one.index - two.index);

  function openPart(date) {
    if (open) closeSync(open.fd);
    open = null;
    mkdirSync(dir, { recursive: true });
    const today = parts().filter((item) => item.date === date);
    const last = today.at(-1);
    const index = last && last.bytes < partBytes ? last.index : (last?.index ?? 0) + 1;
    const name = index === 1 ? `${date}.jsonl` : `${date}.${index}.jsonl`;
    const others = parts().filter((item) => item.name !== name);
    let total = others.reduce((sum, item) => sum + item.bytes, 0);
    for (const item of others) {
      if (total <= maxBytes - partBytes) break;
      unlinkSync(join(dir, item.name));
      total -= item.bytes;
    }
    const fd = openSync(join(dir, name), "a");
    open = { fd, date, bytes: statSync(join(dir, name)).size };
  }

  return function write(line) {
    try {
      const date = now().toISOString().slice(0, 10);
      if (!open || open.date !== date || open.bytes >= partBytes) openPart(date);
      open.bytes += writeSync(open.fd, line + "\n");
    } catch {
      // A full or missing disk loses the line in the file; stdout still has it.
    }
  };
}

const logDir = process.env.FRONYCANVAS_LOG_DIR;
const toFile = logDir
  ? createLogFiles({ dir: logDir, maxBytes: (Number(process.env.FRONYCANVAS_LOG_MAX_MB) || 10) * 1024 * 1024 })
  : null;

export function log(module, event, fields = {}, level = "info") {
  const line = JSON.stringify({ at: new Date().toISOString(), level, module, event, ...scope.getStore(), ...fields });
  (level === "error" ? process.stderr : process.stdout).write(line + "\n");
  toFile?.(line);
}

// An unexpected error as log fields: its message and the first lines of its stack.
export const errorFields = (error) => ({
  error: String(error?.message ?? error).slice(0, 500),
  stack: typeof error?.stack === "string" ? error.stack.split("\n").slice(1, 6).map((line) => line.trim()) : undefined,
});
