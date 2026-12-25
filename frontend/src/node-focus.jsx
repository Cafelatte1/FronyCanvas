import React, { useContext, useLayoutEffect, useRef, useState } from "react";
import { textLimits } from "../../shared/board-graph.js";
import { TextLimits } from "./text-limits.js";
import { locale, t } from "./i18n.js";
import { MarkdownText, sourceOffsetAt } from "./markdown.jsx";
import { useRefSuggest } from "./node-refs.jsx";

const scrollRatio = ({ scrollTop, scrollHeight, clientHeight }) => scrollTop / Math.max(1, scrollHeight - clientHeight);

// 집중 편집 (FCV-103): one node's title and body over the whole canvas area, written as Markdown or read as its
// card shows it, while the canvas behind keeps its place. Escape closes an open @ref list first, then the mode;
// a double-click in the preview writes from where it landed, and switching keeps how far down the body was.
export function NodeFocus({ node, update, close }) {
  const limits = useContext(TextLimits);
  const { id } = node;
  const [preview, setPreview] = useState(false);
  const root = useRef(null);
  const body = useRef(null);
  const shown = useRef(null);
  const caret = useRef(null);
  const ratio = useRef(0);
  const suggest = useRefSuggest(body, node.body, (text) => update(id, { body: text }));
  useLayoutEffect(() => {
    const box = preview ? shown.current : body.current;
    if (box) box.scrollTop = ratio.current * (box.scrollHeight - box.clientHeight);
    if (preview || !box) {
      root.current.focus({ preventScroll: true });
      return;
    }
    box.focus({ preventScroll: true });
    if (caret.current !== null) box.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [preview]);
  const keepScroll = (event) => { ratio.current = scrollRatio(event.currentTarget); };

  return (
    <section className="node-focus" role="dialog" aria-label={t("집중 편집")} tabIndex={-1} ref={root}
      onKeyDown={(event) => {
        // An open @ref list has taken its own Escape (FCV-086), and Escape mid-composition is the input method's.
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        close();
      }}>
      <header className="node-focus-head">
        <input type="text" className="node-focus-title" aria-label={t("노드 제목")} value={node.title}
          maxLength={textLimits.title} placeholder={t("제목 없는 노드")}
          onChange={(event) => update(id, { title: event.target.value })} />
        <div className="node-focus-modes" role="group" aria-label={t("보기 방식")}>
          <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>{t("편집")}</button>
          <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>{t("미리보기")}</button>
        </div>
        <button type="button" className="quiet node-focus-close" aria-label={t("집중 편집 끝내기 (Esc)")} title={t("집중 편집 끝내기 (Esc)")}
          onClick={close}>{t("닫기")}</button>
      </header>
      {preview ? (
        <div className="node-focus-text node-focus-preview canvas-markdown" ref={shown} onScroll={keepScroll}
          onDoubleClick={(event) => {
            caret.current = node.body ? sourceOffsetAt(shown.current, event.clientX, event.clientY, node.body) : 0;
            setPreview(false);
          }}>
          {node.body
            ? <MarkdownText preserveBlankLines mentions>{node.body}</MarkdownText>
            : <p className="node-focus-empty">{t("본문이 없습니다. 두 번 클릭해 쓰기 시작하세요.")}</p>}
        </div>
      ) : (
        <>
          <textarea className="node-focus-text node-focus-body" aria-label={t("노드 설명 (Markdown)")} ref={body}
            onScroll={keepScroll} placeholder={t("노드 설명")} value={node.body} maxLength={limits.body} {...suggest.fieldProps}
            onChange={(event) => { update(id, { body: event.target.value }); suggest.refresh(); }} />
          {suggest.list}
        </>
      )}
      <p className={`node-focus-count${node.body.length >= limits.body ? " is-full" : ""}`} aria-live="polite">
        {t("본문 {count} / {max}자", { count: node.body.length.toLocaleString(locale), max: limits.body.toLocaleString(locale) })}
      </p>
    </section>
  );
}
