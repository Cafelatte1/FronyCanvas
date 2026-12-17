import { useState } from "react";
import { templateLimits } from "../../shared/node-template.mjs";
import { t } from "./i18n.js";
import { MarkdownText } from "./markdown.jsx";

// The project's node templates (FCV-077) on the project home, under the description: saved from a node's
// menu on the canvas and used from the canvas menu, so here they are only looked at, renamed and deleted.
export function ProjectTemplates({ templates, busy, onRename, onDelete }) {
  const [renaming, setRenaming] = useState(null);

  function finishRename(event) {
    event.preventDefault();
    const { id, value } = renaming;
    setRenaming(null);
    if (value.trim() && value.trim() !== templates.find((item) => item.id === id)?.name) onRename(id, value.trim());
  }

  return (
    <section className="notes templates" aria-labelledby="templates-title">
      <div className="notes-head">
        <div>
          <h2 id="templates-title">{t("노드 템플릿")}</h2>
        </div>
        <span className="templates-count">{t("템플릿 {count}/{max}개", { count: templates.length, max: templateLimits.count })}</span>
      </div>
      <p className="templates-hint">
        {t("캔버스에서 노드를 우클릭해 ‘템플릿으로 저장’을 고르면 여기에 담겨요. 빈 곳을 우클릭하면 템플릿으로 노드를 만들 수 있어요.")}
      </p>
      {templates.length ? (
        <ul className="template-list">
          {templates.map((template) => (
            <li key={template.id} className="template-row">
              <div className="template-head">
                {renaming?.id === template.id ? (
                  <form className="template-rename" onSubmit={finishRename}>
                    <input aria-label={t("템플릿 이름")} autoFocus maxLength={templateLimits.name} value={renaming.value}
                      onChange={(event) => setRenaming({ id: template.id, value: event.target.value })}
                      onKeyDown={(event) => { if (event.key === "Escape") setRenaming(null); }}
                      onBlur={finishRename} />
                  </form>
                ) : <h3>{template.name}</h3>}
                <div className="actions">
                  <button type="button" className="quiet" disabled={busy}
                    onClick={() => setRenaming({ id: template.id, value: template.name })}>{t("이름 변경")}</button>
                  <button type="button" className="quiet error-text" disabled={busy} onClick={() => onDelete(template)}>{t("삭제")}</button>
                </div>
              </div>
              <p className="template-meta">
                {[template.title !== template.name && template.title, template.type, template.props.length && t("속성 {count}개", { count: template.props.length })]
                  .filter(Boolean).join(" · ")}
              </p>
              {template.body && (
                <details className="template-body">
                  <summary>{t("본문 보기")}</summary>
                  <div className="markdown"><MarkdownText>{template.body}</MarkdownText></div>
                </details>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="templates-empty">{t("아직 템플릿이 없어요.")}</p>}
    </section>
  );
}
