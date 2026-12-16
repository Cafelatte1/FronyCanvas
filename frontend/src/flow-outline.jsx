import React, { useState } from "react";
import { imageSrc } from "./image-files.js";
import { t } from "./i18n.js";

// The 흐름 section of the sidebar (FCV-019): `units` from outline(board), a row per node and container.
// A row selects its element on the canvas and centres it; the selected rows are highlighted.
export function FlowOutline({ board, units, projectPath, selected, focus }) {
  const [collapsed, setCollapsed] = useState(() => new Set());
  if (!units.length) return <p className="flow-empty">{t("노드를 만들면 여기에 흐름이 보입니다.")}</p>;
  const nodes = new Map(board.nodes.map((node) => [node.id, node]));
  const containers = new Map(board.containers.map((container) => [container.id, container]));
  const current = (id) => selected.includes(id);

  function NodeRow({ id, number }) {
    const node = nodes.get(id);
    const src = node.image !== undefined ? imageSrc(board, projectPath, node.image, { thumb: true }) : null;
    return (
      <button type="button" className={`flow-row flow-node${current(id) ? " is-current" : ""}`}
        aria-current={current(id) ? "true" : undefined} title={node.title || t("제목 없는 노드")} onClick={() => focus(id)}>
        {number !== undefined && <span className="flow-number" aria-hidden="true">{number}</span>}
        {src && <img className="flow-thumb" src={src} alt="" />}
        <span className="flow-title">{node.title || t("제목 없는 노드")}</span>
        {board.start === id && <span className="flow-mark mark-start">{t("시작")}</span>}
        {board.ends.includes(id) && <span className="flow-mark mark-end">{t("끝")}</span>}
      </button>
    );
  }

  return (
    <ol className="flow-outline" aria-label={t("흐름")}>
      {units.map((unit) => {
        if (unit.kind === "node") return <li key={unit.id}>{NodeRow({ id: unit.id })}</li>;
        const container = containers.get(unit.id);
        const title = container.title || t("제목 없는 컨테이너");
        const open = !collapsed.has(unit.id);
        const toggle = () => setCollapsed((previous) => {
          const next = new Set(previous);
          if (open) next.add(unit.id);
          else next.delete(unit.id);
          return next;
        });
        return (
          <li key={unit.id} className="flow-group">
            <div className={`flow-row flow-container${current(unit.id) ? " is-current" : ""}`}>
              <button type="button" className="flow-toggle" aria-expanded={open}
                aria-label={open ? t("{title} 접기", { title }) : t("{title} 펼치기", { title })} onClick={toggle}>{open ? "▾" : "▸"}</button>
              <button type="button" className="flow-select" aria-current={current(unit.id) ? "true" : undefined}
                title={title} onClick={() => focus(unit.id)}>
                <span className="flow-title">{title}</span>
              </button>
              {container.type && <span className="type-chip">{container.type}</span>}
              <span className="flow-count" aria-label={t("노드 {count}개", { count: unit.children.length })}>{unit.children.length}</span>
            </div>
            {open && unit.children.length > 0 && (
              <ol className="flow-children">
                {unit.children.map((id, index) => <li key={id}>{NodeRow({ id, number: index + 1 })}</li>)}
              </ol>
            )}
          </li>
        );
      })}
    </ol>
  );
}
