import { useCallback, useEffect, useRef, useState } from "react";
import { newId } from "../../shared/board-graph.js";

// One event stream per open canvas (FCV-025), none while `path` is null: `onBoard({ etag, source })` after
// any write to the board, `onImages({ node })` after a change to a node's image candidates, `onFile({ file })`
// after an image of the project is renamed (FCV-099), and `onOpen()`
// on every (re)connect, since a write while it was not connected sent no event. Keyed by the canvas path
// alone, so a reload that remounts the editor beneath it keeps the stream and misses nothing.
export function useLiveBoard(path, handlers) {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    if (!path) return undefined;
    const source = new EventSource(`/api/projects${path}/events`);
    const listen = (name) => (event) => {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      latest.current[name]?.(data);
    };
    source.addEventListener("board", listen("onBoard"));
    source.addEventListener("images", listen("onImages"));
    source.addEventListener("file", listen("onFile"));
    source.addEventListener("open", () => latest.current.onOpen?.());
    return () => source.close();
  }, [path]);
}

// True when the board may be swapped for one written elsewhere: nothing is being saved, no card is
// being edited in place, the image view is closed and no field in the editor or its panel has focus.
export function isIdleFor(root, { saving, editing, curating }) {
  if (saving || editing || curating) return false;
  const focused = document.activeElement;
  return !(focused && root?.contains(focused) && focused.matches("input, textarea, select, [contenteditable]"));
}

// Locks the elements this tab is editing (FCV-042) while the page is visible, or while `unsaved` changes still
// wait to be saved (FCV-045), so an AI's write leaves them alone: the set goes to the server at once and
// every 10 s while it lasts, and an empty set when editing stops, the tab hides or the page goes away. The server drops a set 30 s after its last renewal, so a crashed
// tab frees its elements by itself; `seq` lets it ignore a release that arrives after the next lock.
export function useEditLocks(path, ids, unsaved = false) {
  const holder = useRef(null);
  holder.current ??= newId();
  const seq = useRef(0);
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const key = visible || unsaved ? ids.join(" ") : "";
  useEffect(() => {
    const list = key ? key.split(" ") : [];
    if (!path || !list.length) return undefined;
    const send = (locked, keepalive = false) => {
      seq.current += 1;
      fetch(`/api/projects${path}/locks/${holder.current}`, {
        method: "PUT", keepalive, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: locked, seq: seq.current }),
      }).catch(() => {});
    };
    const release = () => send([], true);
    send(list);
    const timer = setInterval(() => send(list), 10_000);
    window.addEventListener("pagehide", release);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", release);
      release();
    };
  }, [path, key]);
}

// Tells the server which canvas area this tab shows (FCV-060), so an AI can place new elements where the owner
// sees them: `area()` gives { x, y, width, height } in canvas pixels or null. Sent while the page is visible, at
// once, after each pan or zoom (call the returned function), and every 10 s; null when it hides or goes away.
export function useOwnerView(path, area) {
  const holder = useRef(null);
  holder.current ??= newId();
  const read = useRef(area);
  read.current = area;
  const timer = useRef(null);
  const send = useRef(() => {});
  useEffect(() => {
    if (!path) return undefined;
    const put = (view, keepalive = false) => fetch(`/api/projects${path}/view/${holder.current}`, {
      method: "PUT", keepalive, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ view }),
    }).catch(() => {});
    const report = () => {
      if (document.visibilityState !== "visible") return;
      const view = read.current();
      if (view) put(view);
    };
    send.current = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(report, 300);
    };
    const hide = () => put(null, true);
    const visibility = () => (document.visibilityState === "visible" ? send.current() : hide());
    send.current();
    const renew = setInterval(report, 10_000);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("resize", send.current);
    return () => {
      clearTimeout(timer.current);
      clearInterval(renew);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("resize", send.current);
      send.current = () => {};
      hide();
    };
  }, [path]);
  return useCallback(() => send.current(), []);
}
