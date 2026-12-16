// The server's log (FCV-043): one JSON line per event, `{ at, level, module, event, ...fields }`, on stdout
// (errors on stderr), so `docker logs` can be filtered with jq and counted per module and event. Lines
// carry ids, counts, codes, revisions (first 12 hex digits) and durations only, never a title, body,
// prop, token or key, so a log can be shared as it is. Fields of the request or tool call being served
// (its id, the MCP caller and tool) ride along on every line it causes, through `withLogContext`.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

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

export function log(module, event, fields = {}, level = "info") {
  const line = JSON.stringify({ at: new Date().toISOString(), level, module, event, ...scope.getStore(), ...fields });
  (level === "error" ? process.stderr : process.stdout).write(line + "\n");
}

// An unexpected error as log fields: its message and the first lines of its stack.
export const errorFields = (error) => ({
  error: String(error?.message ?? error).slice(0, 500),
  stack: typeof error?.stack === "string" ? error.stack.split("\n").slice(1, 6).map((line) => line.trim()) : undefined,
});
