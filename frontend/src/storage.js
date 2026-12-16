import { useCallback, useEffect, useRef, useState } from "react";
import { loadBoard } from "./board-model.js";
import { canvasFields, report } from "./client-log.js";
import { k, t } from "./i18n.js";

// `data` is sent as JSON, or as it is when it is a Blob (a zip backup), with the type in `headers`.
export async function request(path, method = "GET", data, { details = false, headers } = {}) {
  const raw = data instanceof Blob;
  const response = await fetch("/api/projects" + path, {
    method,
    headers: { ...(data !== undefined && !raw && { "Content-Type": "application/json" }), ...headers },
    ...(data !== undefined && {
      body: raw ? data : JSON.stringify(data),
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(body?.error || t("요청에 실패했습니다. ({status})", { status: response.status })), {
      status: response.status, code: body?.code,
    });
  }
  const result = response.status === 204 ? undefined : await response.json();
  return details ? { data: result, etag: response.headers.get("ETag") } : result;
}

// `onStored(files)` hears which inline images a save stored, as { key: id } (FCV-023); `onSettled()`
// runs after every flush that saved everything, so the live reload can look again (FCV-025).
// `rebase(base, theirs)` merges what this tab changed since `base` onto `theirs`, the board stored elsewhere
// meanwhile, swaps it in and answers { board, changed } (changed: it differs from theirs), or { board: null,
// conflicts } with the unit keys both changed (FCV-041). A save refused as stale takes the stored board in that way and saves again;
// only a real conflict stops saving and offers the 복구본.
export function useCanvasSave(path, initialBoard, initialEtag, onStored, onSettled, rebase) {
  const pending = useRef(null);
  const inFlight = useRef(null);
  const timer = useRef(null);
  const lastSaved = useRef(initialBoard);
  const revision = useRef(initialEtag);
  const blocked = useRef(null);
  // Set when the stored board is to be taken in before the next save.
  const pull = useRef(false);
  const [status, setStatus] = useState(k("저장됨"));
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  // A save that failed because the server could not be reached (a deploy restarts it for a few seconds) is
  // tried again by itself after 1, 2, 4 … up to 15 s, until it goes through or the next edit saves it (FCV-066).
  const retryTimer = useRef(null);
  const retryDelay = useRef(1000);
  const flushLater = useRef(null);
  const retryLater = useCallback((failure) => {
    if (failure.status !== undefined && ![502, 503, 504].includes(failure.status)) return false;
    clearTimeout(retryTimer.current);
    retryTimer.current = setTimeout(() => flushLater.current?.().catch(() => {}), retryDelay.current);
    retryDelay.current = Math.min(15_000, retryDelay.current * 2);
    return true;
  }, []);

  const block = useCallback((failure) => {
    blocked.current = failure;
    setConflict(true);
    setError(failure.status === 412
      ? t("다른 곳(다른 탭이나 AI)에서 같은 부분을 먼저 저장했어요. 내 편집 내용을 복구본으로 저장할 수 있어요.")
      : t("원본에 저장할 수 없어요. 내 편집 내용을 복구본으로 보관하세요."));
    setStatus(k("저장 충돌"));
  }, []);

  const save = useCallback(async (attempt) => {
    const change = pending.current;
    pending.current = null;
    try {
      if (change !== lastSaved.current) {
        const saved = await request(path, "PUT", change, {
          details: true,
          headers: { "X-FronyCanvas-Source": "browser", ...(revision.current && { "If-Match": revision.current }) },
        });
        revision.current = saved.etag;
        lastSaved.current = change;
        if (saved.data?.files) onStored?.(saved.data.files);
      }
      setError("");
    } catch (failure) {
      pending.current ??= change;
      // Stored elsewhere meanwhile: take that in and save again, a few times at most.
      if (failure.status === 412 && rebase && attempt.count < 3) {
        attempt.count += 1;
        pull.current = true;
        return;
      }
      report("save_failed", { ...canvasFields(path), status: failure.status ?? 0, code: failure.code ?? "network" });
      if ([404, 409, 412, 428].includes(failure.status)) block(failure);
      else {
        setError(retryLater(failure) ? k("서버에 연결할 수 없어 곧 다시 저장해요") : failure.message);
        setStatus(k("저장 실패"));
      }
      throw failure;
    }
  }, [path, onStored, rebase, block, retryLater]);

  const absorb = useCallback(async () => {
    try {
      const { data, etag } = await request(path, "GET", undefined, { details: true });
      if (etag === revision.current) return;
      const theirs = loadBoard(data);
      const merged = rebase(lastSaved.current, theirs);
      if (!merged.board) {
        report("merge_conflict", { ...canvasFields(path), units: merged.conflicts });
        throw Object.assign(new Error("conflict"), { status: 412 });
      }
      report("merge", { ...canvasFields(path), local_changes: merged.changed, pending: Boolean(pending.current) });
      lastSaved.current = theirs;
      revision.current = etag;
      pending.current = merged.changed ? merged.board : null;
    } catch (failure) {
      if ([404, 409, 412].includes(failure.status)) block(failure);
      else {
        setError(retryLater(failure) ? k("서버에 연결할 수 없어 곧 다시 저장해요") : failure.message);
        setStatus(k("저장 실패"));
      }
      throw failure;
    }
  }, [path, rebase, block, retryLater]);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (blocked.current) throw blocked.current;
    const attempt = { count: 0 };
    while (pending.current || inFlight.current || pull.current) {
      if (inFlight.current) {
        await inFlight.current;
        continue;
      }
      const step = pull.current ? absorb : () => save(attempt);
      pull.current = false;
      inFlight.current = Promise.resolve().then(step).finally(() => { inFlight.current = null; });
      await inFlight.current;
    }
    clearTimeout(retryTimer.current);
    retryDelay.current = 1000;
    setStatus(k("저장됨"));
    onSettled?.();
  }, [save, absorb, onSettled]);
  flushLater.current = flush;

  useEffect(() => {
    function warn(event) {
      if (pending.current || inFlight.current) {
        event.preventDefault();
        event.returnValue = true;
      }
    }
    window.addEventListener("beforeunload", warn);
    return () => {
      clearTimeout(timer.current);
      clearTimeout(retryTimer.current);
      window.removeEventListener("beforeunload", warn);
    };
  }, []);

  const onChange = useCallback((change) => {
    pending.current = change;
    if (blocked.current) return;
    setStatus(k("저장 중…"));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush().catch(() => {}), 500);
  }, [flush]);

  // Takes in what was stored elsewhere while this tab cannot reload, keeping its own changes (FCV-041).
  const takeRemote = useCallback(() => {
    if (blocked.current || !rebase) return;
    pull.current = true;
    flush().catch(() => {});
  }, [flush, rebase]);

  // Nothing waits to be saved, is being saved or is held back by a conflict.
  const isIdle = useCallback(() => !pending.current && !inFlight.current && !pull.current && !blocked.current, []);
  const currentRevision = useCallback(() => revision.current, []);

  return { onChange, flush, takeRemote, status, error, conflict, isIdle, currentRevision };
}
