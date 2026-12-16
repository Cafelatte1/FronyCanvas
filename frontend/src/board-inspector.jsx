import React, { useEffect, useId, useState } from "react";
import { nextChoices, nodeTextSizes, propsError, textLimits } from "../../shared/board-graph.js";
import { defaultLinkColor } from "./board-model.js";
import { imageSrc } from "./image-files.js";
import { colorsFor } from "./palette.js";
import { MarkdownText } from "./markdown.jsx";
import { t } from "./i18n.js";

function colorValue(value, fallback) {
  return /^#[0-9a-f]{6}$/i.test(value || "") ? value : fallback;
}

const sameProps = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const trimmedProps = (rows) => rows.map(({ key, value }) => ({ key: key.trim(), value }));

function Section({ title, children }) {
  return (
    <section className="inspector-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

// 유형: saved trimmed, removed when empty; the draft keeps what is being typed.
function TypeField({ value, used, onChange }) {
  const list = useId();
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => {
    if ((value ?? "") !== draft.trim()) setDraft(value ?? "");
  }, [value]);
  return (
    <label className="board-field">
      <span>{t("유형")}</span>
      <input type="text" list={list} value={draft} maxLength={textLimits.type}
        onChange={(event) => {
          setDraft(event.target.value);
          onChange(event.target.value.trim() || undefined);
        }} />
      <datalist id={list}>{used.map((type) => <option key={type} value={type} />)}</datalist>
    </label>
  );
}

// 속성: rows of key and value, saved only while every key is filled in and unique.
function PropsEditor({ props, onChange }) {
  const [rows, setRows] = useState(props);
  const error = propsError(rows);
  useEffect(() => {
    if (!propsError(rows) && !sameProps(trimmedProps(rows), props)) setRows(props);
  }, [props]);

  function change(next) {
    setRows(next);
    if (!propsError(next)) onChange(trimmedProps(next));
  }
  const move = (index, delta) => {
    const next = [...rows];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    change(next);
  };

  return (
    <div className="props-editor">
      {rows.map((row, index) => (
        <div className="prop-edit-row" role="group" aria-label={t("속성 {number}", { number: index + 1 })} key={index}>
          <input type="text" aria-label={t("키")} placeholder={t("키")} value={row.key} maxLength={textLimits.propKey}
            onChange={(event) => change(rows.with(index, { ...row, key: event.target.value }))} />
          <input type="text" aria-label={t("값")} placeholder={t("값")} value={row.value} maxLength={10000}
            onChange={(event) => change(rows.with(index, { ...row, value: event.target.value }))} />
          <div className="prop-edit-actions">
            <button type="button" className="quiet" aria-label={t("위로")} title={t("위로")} disabled={index === 0}
              onClick={() => move(index, -1)}>↑</button>
            <button type="button" className="quiet" aria-label={t("아래로")} title={t("아래로")} disabled={index === rows.length - 1}
              onClick={() => move(index, 1)}>↓</button>
            <button type="button" className="quiet" aria-label={t("삭제")} title={t("삭제")}
              onClick={() => change(rows.toSpliced(index, 1))}>✕</button>
          </div>
        </div>
      ))}
      {error && <p className="props-error" role="alert">{t(error)}</p>}
      <button type="button" className="quiet props-add" disabled={rows.length >= 200}
        onClick={() => change([...rows, { key: "", value: "" }])}>{t("속성 추가")}</button>
    </div>
  );
}

function ColorField({ label, value, fallback, onChange }) {
  return (
    <label className="board-field edge-color">
      <span>{label}</span>
      <input type="color" value={colorValue(value, fallback)} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

// A node card's text and outline controls.
// A font size in pixels, 8 to 120, saved only while the number typed is one.
function SizeField({ label, value, onChange }) {
  return (
    <label className="board-field">
      <span>{label}</span>
      <input type="number" min="8" max="120" value={value}
        onChange={(event) => {
          const size = Number(event.target.value);
          if (Number.isFinite(size) && size >= 8 && size <= 120) onChange(size);
        }} />
    </label>
  );
}

function StyleFields({ look, update, ink, fill, defaultAlignment }) {
  const sizes = nodeTextSizes(look);
  return (
    <>
      <label className="board-field">
        <span>{t("서체")}</span>
        <select value={look.fontFamily || "handwritten"} onChange={(event) => update({ fontFamily: event.target.value })}>
          <option value="handwritten">{t("손글씨")}</option>
          <option value="sans">{t("산세리프")}</option>
          <option value="mono">{t("고정폭")}</option>
        </select>
      </label>
      <SizeField label={t("제목 크기")} value={sizes.title} onChange={(titleSize) => update({ titleSize })} />
      <SizeField label={t("본문 크기")} value={sizes.body} onChange={(bodySize) => update({ bodySize })} />
      <ColorField label={t("글자 색상")} value={look.color} fallback={ink} onChange={(color) => update({ color })} />
      <label className="board-field">
        <span>{t("텍스트 정렬")}</span>
        <select value={look.textAlign || defaultAlignment} onChange={(event) => update({ textAlign: event.target.value })}>
          <option value="left">{t("왼쪽")}</option>
          <option value="center">{t("가운데")}</option>
          <option value="right">{t("오른쪽")}</option>
        </select>
      </label>
      <ColorField label={t("선 색상")} value={look.stroke} fallback={ink} onChange={(stroke) => update({ stroke })} />
      <label className="board-field">
        <span>{t("선 두께")}</span>
        <input type="number" min="0.5" max="24" step="0.5" value={look.strokeWidth ?? 2}
          onChange={(event) => {
            const value = Number(event.target.value);
            if (value >= 0.5 && value <= 24) update({ strokeWidth: value });
          }} />
      </label>
      <ColorField label={t("채우기 색상")} value={look.fill} fallback={fill} onChange={(value) => update({ fill: value })} />
    </>
  );
}

function elementName(board, id) {
  const element = board.nodes.find((node) => node.id === id) ?? board.containers.find((container) => container.id === id);
  if (element) return element.title || (element.nodes ? t("제목 없는 컨테이너") : t("제목 없는 노드"));
  return t("요소");
}

function Endpoints({ board, from, to }) {
  return (
    <div className="edge-endpoints" aria-label={t("연결 경로")}>
      <span>{elementName(board, from)}</span>
      <span aria-label={t("에서 다음으로")}>→</span>
      <span>{elementName(board, to)}</span>
    </div>
  );
}

const titledKinds = { node: t("노드"), container: t("컨테이너"), edge: t("연결") };
const untitled = { node: t("제목 없는 노드"), container: t("제목 없는 컨테이너"), edge: t("제목 없는 연결") };

// The selection panel's header for one element: its kind and its title, which nodes, containers and
// connections rename right here (FCV-032).
export function SelectionTitle({ board, id, kind, update }) {
  const elements = { node: board.nodes, container: board.containers, edge: board.edges }[kind];
  const element = elements?.find((item) => item.id === id);
  if (element) {
    return (
      <div className="selection-title">
        <span className="selection-kind">{titledKinds[kind]}</span>
        <input type="text" className="selection-title-input" aria-label={t("제목")} value={element.title}
          placeholder={untitled[kind]} maxLength={textLimits.title}
          onChange={(event) => update(id, { title: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
          }} />
      </div>
    );
  }
  return null;
}

function usedTypes(elements) {
  return [...new Set(elements.map((element) => element.type).filter(Boolean))].sort();
}

// The settings of one selected node, container or connection.
// `images` (nodes only) carries the final's thumbnail, the candidate summary and the curation dialog's opener.
export function BoardInspector({ id, kind, board, update, setStart, setEnd, moveEdge, remove, colorMode, images }) {
  const colors = colorsFor(colorMode);
  const set = (patch) => update(id, patch);
  const look = board.layout[id] ?? {};
  let label;
  let body;

  if (kind === "node") {
    const node = board.nodes.find((item) => item.id === id);
    label = t("노드 삭제");
    body = (
      <>
        <Section title={t("내용")}>
          <TypeField value={node.type} used={usedTypes(board.nodes)} onChange={(type) => set({ type })} />
        </Section>
        <Section title={t("속성")}><PropsEditor props={node.props} onChange={(props) => set({ props })} /></Section>
        {images && (
          <Section title={t("이미지")}>
            <div className="inspector-image">
              {images.src ? <img src={images.src} alt={t("최종 이미지")} /> : <span className="inspector-image-empty">{t("최종 미정")}</span>}
            </div>
            <p className="inspector-note">{images.status ?? t("후보 없음")}</p>
            <button type="button" className="quiet inspector-image-open" onClick={images.open}>{t("이미지 고르기")}</button>
          </Section>
        )}
        <Section title={t("재생")}>
          <label className="board-check">
            <input type="checkbox" checked={board.start === id} onChange={(event) => setStart(id, event.target.checked)} />
            <span>{t("시작 노드")}</span>
          </label>
          <label className="board-check">
            <input type="checkbox" checked={board.ends.includes(id)} onChange={(event) => setEnd(id, event.target.checked)} />
            <span>{t("끝 노드")}</span>
          </label>
        </Section>
        <details className="inspector-details">
          <summary>{t("모양")}</summary>
          <StyleFields look={look} update={set} ink={colors.ink} fill={colors.card}
            defaultAlignment="left" />
        </details>
      </>
    );
  } else if (kind === "container") {
    const container = board.containers.find((item) => item.id === id);
    label = t("컨테이너 삭제");
    body = (
      <>
        <Section title={t("내용")}>
          <TypeField value={container.type} used={usedTypes(board.containers)} onChange={(type) => set({ type })} />
          <p className="inspector-note">{t("노드 {count}개를 순서대로 담고 있습니다.", { count: container.nodes.length })}</p>
        </Section>
        <Section title={t("속성")}><PropsEditor props={container.props} onChange={(props) => set({ props })} /></Section>
        <details className="inspector-details">
          <summary>{t("모양")}</summary>
          <ColorField label={t("채우기 색상")} value={look.fill} fallback={colors.card} onChange={(fill) => set({ fill })} />
          <ColorField label={t("선 색상")} value={look.stroke} fallback={colors.ink} onChange={(stroke) => set({ stroke })} />
          <ColorField label={t("글자 색상")} value={look.color} fallback={colors.ink} onChange={(color) => set({ color })} />
        </details>
      </>
    );
  } else if (kind === "edge") {
    const edge = board.edges.find((item) => item.id === id);
    const siblings = board.edges.filter((other) => other.from === edge.from);
    const order = siblings.indexOf(edge);
    label = t("연결 삭제");
    body = (
      <>
        <Endpoints board={board} from={edge.from} to={edge.to} />
        <Section title={t("내용")}>
          <p className="inspector-note">{t("제목은 재생할 때 선택지 문구로 쓰입니다.")}</p>
          <TypeField value={edge.type} used={usedTypes(board.edges)} onChange={(type) => set({ type })} />
          <label className="board-check">
            <input type="checkbox" checked={edge.directed !== false}
              onChange={(event) => set({ directed: event.target.checked ? undefined : false })} />
            <span>{t("방향 있음")}</span>
          </label>
        </Section>
        <Section title={t("속성")}><PropsEditor props={edge.props} onChange={(props) => set({ props })} /></Section>
        <Section title={t("재생 순서")}>
          <div className="edge-order" role="group" aria-label={t("재생 순서")}>
            <span>{siblings.length > 1 ? t("{number} / {total}번째 선택지", { number: order + 1, total: siblings.length }) : t("하나뿐인 선택지")}</span>
            <button type="button" className="quiet" disabled={order === 0} onClick={() => moveEdge(id, -1)}>{t("위로")}</button>
            <button type="button" className="quiet" disabled={order === siblings.length - 1} onClick={() => moveEdge(id, 1)}>{t("아래로")}</button>
          </div>
        </Section>
        <details className="inspector-details">
          <summary>{t("모양")}</summary>
          <ColorField label={t("선 색상")} value={look.color} fallback={defaultLinkColor(colorMode)} onChange={(color) => set({ color })} />
        </details>
      </>
    );
  }

  return (
    <div className="board-inspector">
      {body}
      <button type="button" className="quiet inspector-remove" onClick={remove}>{label}</button>
    </div>
  );
}

export function StoryPreview({ board, projectPath, nodeId, history, choose, previous, restart, close }) {
  const node = board.nodes.find((item) => item.id === nodeId);
  const image = node ? imageSrc(board, projectPath, node.image) : null;
  const choices = node ? nextChoices(board, node.id) : [];
  const end = node && board.ends.includes(node.id);

  return (
    <div className="board-preview" role="dialog" aria-modal="true" aria-label={t("이야기 미리보기")}>
      <div className="board-preview-sheet">
        <div className="board-preview-actions">
          <button type="button" className="quiet" onClick={close}>{t("닫기")}</button>
        </div>
        {node ? (
          <>
            <div className="board-preview-head">
              <h2>{node.title || t("제목 없는 노드")}</h2>
              {end && <span className="scene-chip chip-end">{t("끝")}</span>}
            </div>
            {image && <img src={image} alt={node.title || t("노드 이미지")} />}
            <div className="markdown">
              <MarkdownText>{node.body}</MarkdownText>
            </div>
            {choices.length ? (
              <div className="board-choice-list">
                {choices.map(({ label, target, edgeId }, index) => (
                  <button type="button" key={`${edgeId ?? "next"}-${target}-${index}`} onClick={() => choose(target)}>
                    {label}
                  </button>
                ))}
              </div>
            ) : <p>{t("이야기 끝")}</p>}
          </>
        ) : <p>{t("시작할 노드가 없습니다.")}</p>}
        <div className="board-preview-actions">
          <button type="button" className="quiet" disabled={!history?.length} onClick={previous}>{t("이전 노드")}</button>
          <button type="button" className="quiet" onClick={restart}>{t("처음부터")}</button>
        </div>
      </div>
    </div>
  );
}
