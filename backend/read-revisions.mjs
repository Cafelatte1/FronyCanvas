// Revisions handed to an AI (FCV-041, FCV-112): for each, what its holder has seen of the canvas, as a fingerprint
// of every unit (`shared/board-merge.js`). A holder who saw the whole board as it is has the board's own revision.
// One who has not (another's change it was only told of, a body a partial read left out) gets a revision of its own
// that keeps the older value, or `unseen`, so a later write over that part is still refused. No caller is named:
// several sessions share one key. In memory only and per canvas: after a restart, an hour, or past the newest
// `keptPerCanvas`, an older revision is unknown again and the edit is refused as stale.
import { createHash } from "node:crypto";
import { changedUnits } from "../shared/board-merge.js";

export const keptFor = 60 * 60 * 1000;
export const keptPerCanvas = 128;
// The value of a unit its holder never saw; unit values are JSON text or a hash, never this.
export const unseen = "?";
const unseenChange = "!";
const canvases = new Map();

// Unit values longer than a hash are kept as one: only equality is ever asked of them.
const short = (value) => value.length > 32 ? createHash("sha1").update(value).digest("base64url") : value;
export const fingerprint = (units) => new Map([...units].map(([key, value]) => [key, short(value)]));

// Hands out a revision of `canvas` (any string key) for a holder who has `seen` the board with revision `stored` and
// fingerprint `board`: `stored` itself when it saw all of it, else a hash of the two that looks the same.
export function handOut(canvas, stored, board, seen = board, now = Date.now()) {
  const apart = seen === board ? [] : changedUnits(board, seen).sort();
  const revision = apart.length
    ? createHash("sha256").update(JSON.stringify([stored, apart.map((key) => [key, seen.get(key) ?? null])])).digest("hex")
    : stored;
  let kept = canvases.get(canvas);
  if (!kept) canvases.set(canvas, kept = new Map());
  kept.delete(revision);
  kept.set(revision, { stored, board, seen: apart.length ? seen : board, at: now });
  for (const [key, entry] of kept) {
    if (kept.size <= keptPerCanvas && now - entry.at <= keptFor) break;
    kept.delete(key);
  }
  return revision;
}

// A kept revision as { stored, board, seen }, or null.
export function recall(canvas, revision, now = Date.now()) {
  const entry = canvases.get(canvas)?.get(revision);
  return entry && now - entry.at <= keptFor ? entry : null;
}

// What the holder of a kept revision has seen, held against the board as it is `now`: a unit it never saw that
// changed after its revision is a change it missed, not only one it did not read, and stays so.
export function seenOf({ board, seen }, now) {
  const next = new Map(seen);
  for (const [key, value] of seen) if (value === unseen && board.get(key) !== now.get(key)) next.set(key, unseenChange);
  return next;
}

// The revision of a board an answer names without showing it (the history tools): never kept, so a write on it is stale.
export const unreadRevision = (stored) => createHash("sha256").update(`unread ${stored}`).digest("hex");

export const forgetAll = () => canvases.clear();
