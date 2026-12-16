// The canvas area the owner's visible tabs show (FCV-060), per canvas and in memory, so an AI can place new
// elements where the owner will see them arrive. A tab reports its area while visible, renews it every 10 s
// and sends null when it hides; a report not renewed for 30 s is gone. The latest report wins.
export const viewFor = 30_000;
const canvases = new Map();

// Sets what `holder` shows of `canvas` ("<project>/<canvas>"): { x, y, width, height } in canvas pixels, or null.
export function showView(canvas, holder, view, now = Date.now()) {
  let shown = canvases.get(canvas);
  if (!shown) canvases.set(canvas, shown = new Map());
  if (view) shown.set(holder, { view, at: now });
  else shown.delete(holder);
  if (!shown.size) canvases.delete(canvas);
}

// The area the most recently reported visible tab shows, rounded, or null when none is open and visible.
export function ownerView(canvas, now = Date.now()) {
  const shown = canvases.get(canvas);
  let latest = null;
  for (const [holder, entry] of shown ?? []) {
    if (entry.at + viewFor <= now) shown.delete(holder);
    else if (!latest || entry.at > latest.at) latest = entry;
  }
  if (shown && !shown.size) canvases.delete(canvas);
  if (!latest) return null;
  const { x, y, width, height } = latest.view;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}
