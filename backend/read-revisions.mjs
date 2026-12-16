// Revisions handed to an AI (FCV-041): for each, a fingerprint of every unit of the board it named
// (`shared/board-merge.js`), so an edit sent with an older revision can tell what changed since and go ahead
// when it touches none of it. In memory only and per canvas: after a restart, an hour, or past the 64 newest,
// an older revision is unknown again and the edit is refused as stale, as before.
import { createHash } from "node:crypto";

export const keptFor = 60 * 60 * 1000;
export const keptPerCanvas = 64;
const canvases = new Map();

// Unit values longer than a hash are kept as one: only equality is ever asked of them.
const short = (value) => value.length > 32 ? createHash("sha1").update(value).digest("base64url") : value;
export const fingerprint = (units) => new Map([...units].map(([key, value]) => [key, short(value)]));

// Keeps `revision` of `canvas` (any string key), its units from `units()` only when not kept already.
export function remember(canvas, revision, units, now = Date.now()) {
  let kept = canvases.get(canvas);
  if (!kept) canvases.set(canvas, kept = new Map());
  const known = kept.get(revision);
  kept.delete(revision);
  kept.set(revision, { units: known?.units ?? fingerprint(units()), at: now });
  for (const [key, entry] of kept) {
    if (kept.size <= keptPerCanvas && now - entry.at <= keptFor) break;
    kept.delete(key);
  }
}

// The fingerprint of a kept revision, or null.
export function recall(canvas, revision, now = Date.now()) {
  const entry = canvases.get(canvas)?.get(revision);
  return entry && now - entry.at <= keptFor ? entry.units : null;
}

export const forgetAll = () => canvases.clear();
