// Change events per canvas (FCV-025): an in-process registry of open Server-Sent Events responses,
// keyed by the canvas folder. `board` follows every writeBoard, `images` every candidate sidecar change.
const streams = new Map();
const pingEvery = 25_000;

// Holds `res` open as an event stream for the canvas until the client goes away.
export function subscribe(canvasDir, res) {
  res.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write("retry: 3000\n\n");
  let open = streams.get(canvasDir);
  if (!open) streams.set(canvasDir, open = new Set());
  open.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), pingEvery).unref();
  res.on("close", () => {
    clearInterval(ping);
    open.delete(res);
    if (!open.size && streams.get(canvasDir) === open) streams.delete(canvasDir);
  });
}

export function emit(canvasDir, event, data) {
  for (const res of streams.get(canvasDir) ?? []) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// Ends every open stream, so a shutting-down server is not held open by them.
export function endAll() {
  for (const open of streams.values()) for (const res of open) res.end();
  streams.clear();
}
