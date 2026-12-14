import { useCallback, useEffect, useRef, useState } from "react";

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
    throw Object.assign(new Error(body?.error || `요청에 실패했습니다. (${response.status})`), {
      status: response.status, code: body?.code,
    });
  }
  const result = response.status === 204 ? undefined : await response.json();
  return details ? { data: result, etag: response.headers.get("ETag") } : result;
}

// `onStored(files)` hears which inline images a save stored, as { key: id } (FCV-023); `onSettled()`
// runs after every flush that saved everything, so the live reload can look again (FCV-025).
export function useCanvasSave(path, initialBoard, initialEtag, onStored, onSettled) {
  const pending = useRef(null);
  const inFlight = useRef(null);
  const timer = useRef(null);
  const lastSaved = useRef(initialBoard);
  const revision = useRef(initialEtag);
  const blocked = useRef(null);
  const [status, setStatus] = useState("저장됨");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (blocked.current) throw blocked.current;
    while (pending.current || inFlight.current) {
      if (inFlight.current) {
        await inFlight.current;
        continue;
      }
      const change = pending.current;
      pending.current = null;
      inFlight.current = Promise.resolve().then(async () => {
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
          if ([404, 409, 412, 428].includes(failure.status)) {
            blocked.current = failure;
            setConflict(true);
            setError(failure.status === 412
              ? "다른 곳(다른 탭이나 AI)에서 먼저 저장했어요. 내 편집 내용을 복구본으로 저장할 수 있어요."
              : "원본에 저장할 수 없어요. 내 편집 내용을 복구본으로 보관하세요.");
            setStatus("저장 충돌");
          } else {
            setError(failure.message);
            setStatus("저장 실패");
          }
          throw failure;
        } finally {
          inFlight.current = null;
        }
      });
      await inFlight.current;
    }
    setStatus("저장됨");
    onSettled?.();
  }, [path, onStored, onSettled]);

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
      window.removeEventListener("beforeunload", warn);
    };
  }, []);

  const onChange = useCallback((change) => {
    pending.current = change;
    if (blocked.current) return;
    setStatus("저장 중…");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush().catch(() => {}), 500);
  }, [flush]);

  // Nothing waits to be saved, is being saved or is held back by a conflict.
  const isIdle = useCallback(() => !pending.current && !inFlight.current && !blocked.current, []);
  const currentRevision = useCallback(() => revision.current, []);

  return { onChange, flush, status, error, conflict, isIdle, currentRevision };
}
