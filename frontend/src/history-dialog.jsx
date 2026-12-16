import React, { useEffect, useRef, useState } from "react";
import { request } from "./storage.js";
import { t } from "./i18n.js";

const sourceNames = { browser: t("브라우저"), mcp: "AI", api: "API" };

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// 변경 이력 (FCV-025): the canvas's earlier versions, newest first, each one restorable after an in-app
// confirm. `restore(entry)` writes it back; the canvas then reloads through its event stream.
export function HistoryDialog({ path, name, restore, close }) {
  const dialog = useRef(null);
  const [entries, setEntries] = useState(null);
  const [problem, setProblem] = useState("");
  const [confirming, setConfirming] = useState(null);
  const [working, setWorking] = useState(false);
  const confirmingRef = useRef(confirming);
  confirmingRef.current = confirming;

  useEffect(() => {
    let live = true;
    request(`${path}/history`).then(({ entries }) => { if (live) setEntries(entries); })
      .catch((error) => { if (live) setProblem(error.message); });
    return () => { live = false; };
  }, [path]);

  // Focus moves in once, on open; the confirm's own button takes it from there (autoFocus).
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus({ preventScroll: true });
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);

  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === "Escape") {
        event.stopPropagation();
        if (confirmingRef.current) setConfirming(null);
        else close();
      }
      if (event.key === "Tab") {
        const controls = [...dialog.current.querySelectorAll("button:not(:disabled)")];
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [close]);

  async function confirm(entry) {
    setWorking(true);
    setProblem("");
    try {
      await restore(entry);
      close();
    } catch (error) {
      setProblem(error.message);
      setWorking(false);
    }
  }

  return (
    <div className="settings-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !working) close(); }}>
      <section className="settings-dialog history-dialog" role="dialog" aria-modal="true" aria-labelledby="history-title"
        tabIndex={-1} ref={dialog}>
        <header>
          <div className="history-heading">
            <h2 id="history-title">{t("변경 이력")}</h2>
            <span className="history-canvas" title={name}>{name}</span>
          </div>
          <button type="button" className="quiet" onClick={close} disabled={working} aria-label={t("변경 이력 닫기")}>{t("닫기")}</button>
        </header>
        <p className="history-note">{t("저장할 때마다 바로 전 상태가 이 컴퓨터에만 남아요. 최근 100개까지 보관해요.")}</p>
        {problem && <p className="history-problem error-text" role="alert">{t(problem)}</p>}
        {entries === null ? (!problem && <p className="history-note" role="status">{t("불러오는 중…")}</p>) : entries.length ? (
          <ol className="history-list" aria-label={t("이전 버전")}>
            {entries.map((entry) => (
              <li key={entry.id} className={`history-entry${confirming === entry.id ? " is-confirming" : ""}`}>
                <div className="history-entry-line">
                  <time dateTime={entry.savedAt}>{formatTime(entry.savedAt)}</time>
                  <span className={`history-source source-${entry.source ?? "unknown"}`}>
                    {sourceNames[entry.source] ?? t("출처 모름")}
                  </span>
                </div>
                <div className="history-entry-line">
                  <span className="history-detail">{t("노드 {count}개", { count: entry.nodes })} · {formatBytes(entry.bytes)}</span>
                  {confirming !== entry.id && (
                    <button type="button" className="quiet" disabled={working} onClick={() => setConfirming(entry.id)}>
                      {t("이 버전으로 되돌리기")}
                    </button>
                  )}
                </div>
                {confirming === entry.id && (
                  <div className="history-confirm" role="group" aria-label={t("되돌리기 확인")}>
                    <p>{t("이 버전으로 되돌릴까요? 지금 상태도 이력에 남아서 다시 돌아올 수 있어요.")}</p>
                    <div className="actions">
                      <button type="button" className="primary" disabled={working} autoFocus onClick={() => confirm(entry)}>
                        {t("되돌리기")}
                      </button>
                      <button type="button" className="quiet" disabled={working} onClick={() => setConfirming(null)}>{t("취소")}</button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ol>
        ) : <p className="history-note">{t("아직 이력이 없어요. 캔버스가 저장되면 이전 상태가 여기에 쌓여요.")}</p>}
      </section>
    </div>
  );
}
