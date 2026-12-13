import { useCallback, useEffect, useRef, useState } from "react";
import { serializeAsJSON } from "@excalidraw/excalidraw";

export async function request(path, method = "GET", data) {
  const response = await fetch("/api/projects" + path, {
    method,
    ...(data !== undefined && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `요청에 실패했습니다. (${response.status})`);
  }
  if (response.status !== 204) return response.json();
}

export function drawingData(elements, appState, files) {
  const { scrollX, scrollY, zoom } = appState;
  const drawing = JSON.parse(
    serializeAsJSON(elements.filter((element) => !element.isDeleted), appState, files, "local"),
  );
  Object.assign(drawing.appState, { scrollX, scrollY, zoom });
  return drawing;
}

export function useCanvasSave(path) {
  const pending = useRef(null);
  const inFlight = useRef(null);
  const timer = useRef(null);
  const lastSaved = useRef(null);
  const [status, setStatus] = useState("저장됨");
  const [error, setError] = useState("");

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    while (pending.current || inFlight.current) {
      if (inFlight.current) {
        await inFlight.current;
        continue;
      }
      const change = pending.current;
      pending.current = null;
      inFlight.current = Promise.resolve().then(async () => {
        try {
          const data = drawingData(...change);
          const serialized = JSON.stringify(data);
          if (serialized !== lastSaved.current) {
            await request(path, "PUT", data);
            lastSaved.current = serialized;
          }
          setError("");
        } catch (failure) {
          pending.current ??= change;
          setError(failure.message);
          setStatus("저장 실패");
          throw failure;
        } finally {
          inFlight.current = null;
        }
      });
      await inFlight.current;
    }
    setStatus("저장됨");
  }, [path]);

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

  const onChange = useCallback((...change) => {
    pending.current = change;
    setStatus("저장 중…");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush().catch(() => {}), 500);
  }, [flush]);

  return { onChange, flush, status, error };
}
