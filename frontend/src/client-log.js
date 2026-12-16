// Tells the server's log (FCV-043) what only the open tab sees: merges of outside writes, save conflicts and
// failures, and its own uncaught errors. Ids, counts, codes and unit keys only, never content. Batched: sent
// 5 s after the first event of a batch, and at once when the page goes away.
const queue = [];
let timer = null;

function send(keepalive = false) {
  clearTimeout(timer);
  timer = null;
  if (!queue.length) return;
  fetch("/api/client-log", {
    method: "POST", keepalive, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ events: queue.splice(0, 50) }),
  }).catch(() => {});
}

export function report(event, fields = {}) {
  queue.push({ event, ...fields });
  if (queue.length >= 50) send();
  else timer ??= setTimeout(send, 5000);
}

// `path` is a canvas path, "/<project>/canvases/<canvas>", as log fields.
export const canvasFields = (path) => {
  const [, project, , canvas] = path.split("/");
  return { project, canvas };
};

let installed = false;
export function installClientLog() {
  if (installed) return;
  installed = true;
  window.addEventListener("pagehide", () => send(true));
  window.addEventListener("error", (event) => report("error", {
    message: String(event.message).slice(0, 300), file: String(event.filename ?? "").split("/").pop(), line: event.lineno, column: event.colno,
  }));
  window.addEventListener("unhandledrejection", (event) => report("error", {
    kind: "unhandled_rejection", message: String(event.reason?.message ?? event.reason).slice(0, 300),
  }));
}
