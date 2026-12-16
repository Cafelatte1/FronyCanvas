// Elements the owner is editing in an open tab (FCV-042), per canvas: an MCP write that would change one is
// refused with `node_locked`. A tab holds its set under its own holder id, renews it while it edits and sends
// an empty set when it stops; a set not renewed for 30 s is gone, so a closed or crashed tab frees its
// elements by itself. `seq` orders one holder's messages, since a release and the next lock can overtake each
// other on the way. In memory: a restart frees every lock.
export const lockFor = 30_000;
const canvases = new Map();

// Sets what `holder` edits on `canvas` (any string key); an older `seq` than the last one is ignored.
export function holdElements(canvas, holder, ids, seq, now = Date.now()) {
  let held = canvases.get(canvas);
  if (!held) canvases.set(canvas, held = new Map());
  const last = held.get(holder);
  if (last && last.until > now && seq < last.seq) return;
  held.set(holder, { ids: new Set(ids), seq, until: now + lockFor });
}

// Every element locked on `canvas` now, as id → whole seconds until its lock runs out unless renewed.
export function lockedElements(canvas, now = Date.now()) {
  const locked = new Map();
  const held = canvases.get(canvas);
  for (const [holder, entry] of held ?? []) {
    if (entry.until <= now) {
      held.delete(holder);
      continue;
    }
    for (const id of entry.ids) locked.set(id, Math.max(locked.get(id) ?? 0, Math.ceil((entry.until - now) / 1000)));
  }
  if (held && !held.size) canvases.delete(canvas);
  return locked;
}

export const releaseAll = () => canvases.clear();
