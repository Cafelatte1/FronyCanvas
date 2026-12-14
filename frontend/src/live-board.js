import { useEffect, useRef } from "react";

// One event stream per open canvas (FCV-025), none while `path` is null: `onBoard({ etag, source })` after
// any write to the board, `onImages({ node })` after a change to a node's image candidates, and `onOpen()`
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
