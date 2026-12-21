import React, { useEffect, useMemo, useRef } from "react";
import { k, t } from "./i18n.js";

// 찾기 (FCV-109): Ctrl+F (Cmd+F on a Mac) swaps the sidebar for a find field and lists the nodes and containers of
// the open canvas whose shown text holds it, in 흐름 order. The canvas marks the same text with the CSS Custom
// Highlight API, which paints ranges without changing the DOM: wrapping matches in elements would break mention
// offsets (FCV-051), fit measurement and the kept card objects (FCV-091). Text inside a field being typed in is
// not painted (no browser paints highlights there), but its card still shows the find ring.

// Letter case ignored. Only the query is normalized: the text keeps its own offsets for the ranges.
const fold = (text) => String(text ?? "").toLowerCase();
export const findNeedle = (query) => (String(query ?? "").trim() ? fold(String(query).normalize("NFC")) : "");

function occurrences(text, needle) {
  const found = [];
  const hay = fold(text);
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) found.push(at);
  return found;
}

const fieldLabels = { type: k("유형"), props: k("속성"), body: k("본문"), memo: k("메모") };
const context = 18;
const snippetChars = 90;
const rowsShown = 3;

// A line cut round its first match, with each match's place in what is shown.
function snippet(field, line, found, length) {
  const from = Math.max(0, found[0] - context);
  const to = Math.min(line.length, from + snippetChars);
  const lead = from ? 1 : 0;
  const marks = found.filter((at) => at + length <= to).map((at) => [at - from + lead, length]);
  return { field, count: found.length, text: `${from ? "…" : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}`, marks };
}

// A Markdown line as the card reads it: no heading, quote or list marker, no bold, strike or code marks, a link
// or picture as its text, so "**old** cabin" is found as the card shows it. Single * and _ stay, as in ref_tag.
const plainLine = (line) => line
  .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/\*\*|__|~~|`/g, "");

// One row per line that holds the needle; a body or memo line read as Markdown.
function rows(field, value, needle, markdown = false) {
  return String(value ?? "").split(/\r?\n/).map(markdown ? plainLine : String).flatMap((line) => {
    const found = occurrences(line, needle);
    return found.length ? [snippet(field, line, found, needle.length)] : [];
  });
}

// A prop shows as `key: value`; the card draws the two apart, so a match lies in one or the other.
function propRow(prop, needle) {
  const found = [...occurrences(prop.key, needle), ...occurrences(prop.value, needle).map((at) => at + prop.key.length + 2)];
  return found.length ? [snippet("props", `${prop.key}: ${prop.value}`, found, needle.length)] : [];
}

// What a card shows of an element: a node's title, type, props, body and memo; a container's title and type.
function hitOf(kind, element, needle) {
  const title = occurrences(element.title, needle);
  const found = [
    ...rows("type", element.type, needle),
    ...(kind === "node" ? [
      ...element.props.flatMap((prop) => propRow(prop, needle)),
      ...rows("body", element.body, needle, true),
      ...rows("memo", element.memo, needle, true),
    ] : []),
  ];
  const count = title.length + found.reduce((sum, row) => sum + row.count, 0);
  if (!count) return null;
  const fields = new Set(found.map((row) => row.field));
  if (title.length) fields.add("title");
  return {
    id: element.id, kind, title: element.title, titleMarks: title.map((at) => [at, needle.length]),
    count, fields, rows: found.slice(0, rowsShown), more: Math.max(0, found.length - rowsShown),
  };
}

// The same list as last time while what was found is the same, so an edit elsewhere, a move or a resize paints
// nothing anew.
const signature = (hits) => JSON.stringify(hits, (key, value) => (value instanceof Set ? [...value] : value));
export function useFound(board, units, needle) {
  const kept = useRef({ key: "", hits: [] });
  return useMemo(() => {
    const hits = findInBoard(board, units, needle);
    const key = signature(hits);
    if (key !== kept.current.key) kept.current = { key, hits };
    return kept.current.hits;
  }, [board, units, needle]);
}

// The matching elements in 흐름 order (`units` from outline): a container, then the nodes in it.
export function findInBoard(board, units, needle) {
  if (!needle) return [];
  const nodes = new Map(board.nodes.map((node) => [node.id, node]));
  const containers = new Map(board.containers.map((container) => [container.id, container]));
  const hits = [];
  const add = (kind, element) => {
    const hit = element && hitOf(kind, element, needle);
    if (hit) hits.push(hit);
  };
  for (const unit of units) {
    if (unit.kind === "node") add("node", nodes.get(unit.id));
    else {
      add("container", containers.get(unit.id));
      for (const id of unit.children) add("node", nodes.get(id));
    }
  }
  return hits;
}

// Where each field's text is drawn inside a flow node, or in 집중 편집. The fit-measure copy of a card is left
// out: it is the same text, drawn hidden to measure.
const shown = ".scene-card-content:not(.scene-fit-measure)";
const regions = {
  title: `${shown} .scene-title, .container-title`,
  type: `${shown} .type-chip, .container-head .type-chip`,
  props: `${shown} .prop-rows`,
  body: `${shown} > .canvas-markdown, .node-focus-preview`,
  memo: ".node-memo-text",
};
const blocks = new Set(["P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "DT", "DD", "TD", "TH", "PRE", "BLOCKQUOTE", "DIV", "UL", "OL", "DL", "TABLE", "TR"]);

// The needle's ranges in a region, matched within each block (a paragraph, a list item, a prop's key or value),
// so a match never runs from one into the next, but may span the inline pieces of one, such as a bold word.
function rangesIn(region, needle) {
  const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
  const segments = [];
  let segment = null;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    let block = text.parentElement;
    while (block !== region && !blocks.has(block.tagName)) block = block.parentElement;
    if (segment?.block !== block) segments.push(segment = { block, texts: [], value: "" });
    segment.texts.push({ node: text, start: segment.value.length });
    segment.value += text.data;
  }
  const ranges = [];
  for (const { texts, value } of segments) {
    const at = (offset, end) => {
      const piece = texts.findLast((item) => (end ? item.start < offset : item.start <= offset));
      return [piece.node, offset - piece.start];
    };
    for (const start of occurrences(value, needle)) {
      const range = new Range();
      range.setStart(...at(start, false));
      range.setEnd(...at(start + needle.length, true));
      ranges.push(range);
    }
  }
  return ranges;
}

// Scrolls a card body, memo or 집중 편집 preview so the range shows, a third of the way down. The card may be
// scaled by the zoom, so the distance is measured on screen and divided by that scale.
function scrollToRange(range) {
  const box = range.startContainer.parentElement?.closest(".canvas-markdown, .node-focus-preview");
  if (!box || box.scrollHeight <= box.clientHeight) return;
  const area = box.getBoundingClientRect();
  const place = range.getBoundingClientRect();
  if (place.top >= area.top && place.bottom <= area.bottom) return;
  const scale = area.height / box.offsetHeight || 1;
  box.scrollTop += (place.top - area.top - area.height / 3) / scale;
}

// Paints the matches of `hits` in `root` (the canvas workspace), the current element's in their own colour, and
// marks each matching flow node `data-find` (hit or current) and the surface `data-finding`, so the other
// elements fade. Attributes and the highlight registry only, never React state, so nothing redraws; a
// MutationObserver paints again when text is drawn anew (an edit ending, a memo opening, a remote change).
// `scrollTo` (a ref) holds the field to bring into view once the current element's text is drawn.
export function useFindHighlights({ root, surface, hits, needle, currentId, focusEditId, scrollTo }) {
  useEffect(() => {
    const workspace = root.current;
    const registry = globalThis.CSS?.highlights;
    if (!workspace || !hits.length) return undefined;
    let frame = 0;
    let marked = [];
    const paint = () => {
      frame = 0;
      for (const element of marked) element.removeAttribute("data-find");
      marked = [];
      const all = [];
      const current = [];
      for (const hit of hits) {
        const flowNodes = [...workspace.querySelectorAll(`.react-flow__node[data-id="${CSS.escape(hit.id)}"]`)];
        for (const element of flowNodes) element.setAttribute("data-find", hit.id === currentId ? "current" : "hit");
        marked.push(...flowNodes);
        const places = focusEditId === hit.id ? [...flowNodes, ...workspace.querySelectorAll(".node-focus")] : flowNodes;
        for (const field of hit.fields) {
          const ranges = places.flatMap((place) => [...place.querySelectorAll(regions[field])]).flatMap((region) => rangesIn(region, needle));
          (hit.id === currentId ? current : all).push(...ranges);
          const wanted = scrollTo.current;
          if (wanted?.id === hit.id && wanted.field === field && ranges.length) {
            scrollTo.current = null;
            scrollToRange(ranges[0]);
          }
        }
      }
      if (registry) {
        registry.set("fc-find", new Highlight(...all));
        const now = new Highlight(...current);
        now.priority = 1;
        registry.set("fc-find-current", now);
      }
    };
    // Only text drawn in the cards or 집중 편집: the zoom percent and the save pill change as they please.
    const drawn = (record) => (record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement)
      ?.closest(".react-flow__nodes, .node-focus");
    const schedule = (records) => { if (!frame && records.some(drawn)) frame = requestAnimationFrame(paint); };
    surface.current?.toggleAttribute("data-finding", true);
    paint();
    // Text drawn anew, not attributes: a pan, a zoom, a drag or the marks set here change none of it.
    const observer = new MutationObserver(schedule);
    observer.observe(workspace, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      for (const element of marked) element.removeAttribute("data-find");
      surface.current?.toggleAttribute("data-finding", false);
      registry?.delete("fc-find");
      registry?.delete("fc-find-current");
    };
  }, [root, surface, hits, needle, currentId, focusEditId, scrollTo]);
}

function Marked({ text, marks }) {
  const pieces = [];
  let at = 0;
  for (const [start, length] of marks) {
    if (start > at) pieces.push(text.slice(at, start));
    pieces.push(<mark key={start}>{text.slice(start, start + length)}</mark>);
    at = start + length;
  }
  pieces.push(text.slice(at));
  return pieces;
}

// The list under the find field: where the text is, how many times, and the lines that hold it.
export function FindResults({ needle, hits, currentId, step, jump }) {
  if (!needle) {
    return (
      <div className="find-hint">
        <p>{t("제목, 유형, 속성, 본문, 메모에서 찾습니다.")}</p>
        <p className="find-keys">{t("Enter 다음 · Shift+Enter 이전 · Esc 닫기")}</p>
      </div>
    );
  }
  if (!hits.length) return <p className="find-hint" role="status">{t("이 캔버스에는 없습니다.")}</p>;
  const index = hits.findIndex((hit) => hit.id === currentId);
  return (
    <>
      <div className="find-summary">
        <span className="find-count" role="status">
          {index < 0 ? t("{count}곳에서 찾음", { count: hits.length }) : `${index + 1} / ${hits.length}`}
        </span>
        <button type="button" className="quiet find-step" aria-label={t("이전 찾은 곳 (Shift+Enter)")} title={t("이전 찾은 곳 (Shift+Enter)")}
          onClick={() => step(-1)}>↑</button>
        <button type="button" className="quiet find-step" aria-label={t("다음 찾은 곳 (Enter)")} title={t("다음 찾은 곳 (Enter)")}
          onClick={() => step(1)}>↓</button>
      </div>
      <ol className="find-list" aria-label={t("찾은 곳")}>
        {hits.map((hit, position) => (
          <li key={hit.id}>
            <button type="button" className={`find-hit${hit.id === currentId ? " is-current" : ""}`}
              aria-current={hit.id === currentId ? "true" : undefined} onClick={() => jump(position)}>
              <span className="find-hit-head">
                {hit.kind === "container" && <span className="type-chip">{t("컨테이너")}</span>}
                <span className="find-title">
                  {hit.title ? <Marked text={hit.title} marks={hit.titleMarks} />
                    : hit.kind === "node" ? t("제목 없는 노드") : t("제목 없는 컨테이너")}
                </span>
                <span className="find-hit-count">{hit.count}</span>
              </span>
              {hit.rows.map((row, rowIndex) => (
                <span className="find-row" key={rowIndex}>
                  <span className="find-field">{t(fieldLabels[row.field])}</span>
                  <span className="find-text"><Marked text={row.text} marks={row.marks} /></span>
                </span>
              ))}
              {hit.more > 0 && <span className="find-more">{t("{count}줄 더", { count: hit.more })}</span>}
            </button>
          </li>
        ))}
      </ol>
    </>
  );
}
