import React, { memo, useLayoutEffect, useMemo, useRef } from "react";
import { Handle, NodeResizer, Position } from "@xyflow/react";
import { safeColor } from "./board-model.js";
import { BoardIcon } from "./board-icons.jsx";
import { MarkdownText } from "./markdown.jsx";
import { sketchFontFamily } from "./sketch-fonts.js";
import { canvasInk, rectangleRadius, sceneRadius, sketchShape } from "./sketch-shapes.js";

const shapes = new Set(["rect", "ellipse", "diamond"]);
const fonts = {
  handwritten: `${sketchFontFamily}, cursive, sans-serif`,
  sans: "system-ui, sans-serif",
  mono: "ui-monospace, monospace",
};
// Scene cards write the handwritten option as Gaegu titles over a Gowun Dodum body.
const sceneBodyFont = "var(--font-body)";
const chips = { start: "시작", end: "끝" };

export function isTextComponent(item) {
  return item.type === "text" || item.type === "scene" || shapes.has(item.type);
}

function SketchOutline({ width, height, paths }) {
  return (
    <svg className="component-outline" viewBox={`0 0 ${Math.max(width, 1)} ${Math.max(height, 1)}`}
      preserveAspectRatio="none" aria-hidden="true">
      {paths.map((path, index) => <path key={index} {...path} strokeLinecap="round" strokeLinejoin="round" />)}
    </svg>
  );
}

function stop(event) {
  event.stopPropagation();
}

function CanvasMarkdown({ children }) {
  function scrollContent(event) {
    if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
    const canScroll = event.deltaY < 0 ? scrollTop > 0 : scrollTop < scrollHeight - clientHeight - 1;
    if (canScroll) event.stopPropagation();
  }

  return (
    <div className="canvas-markdown" onWheelCapture={scrollContent}>
      <MarkdownText preserveBlankLines>{children}</MarkdownText>
    </div>
  );
}

export const CanvasItem = memo(function CanvasItem({ data, selected, isConnectable }) {
  const { item, file, kind, dark, editing, update, finish, pickImage } = data;
  const { id, type, width, height, roughness, fill, strokeWidth } = item;
  const isScene = type === "scene";
  const isShape = shapes.has(type);
  const connectable = isConnectable && !editing && isScene;
  const handwritten = !fonts[item.fontFamily] || item.fontFamily === "handwritten";
  const visual = {
    transform: item.angle ? `rotate(${item.angle}deg)` : undefined,
    color: isScene && !item.color ? undefined : canvasInk(item.color ?? (type === "text" ? item.stroke : undefined), dark),
    fontSize: item.fontSize ?? (isScene ? 18 : type === "text" ? 22 : 16),
    fontFamily: isScene && handwritten ? sceneBodyFont : fonts[item.fontFamily] ?? fonts.handwritten,
    textAlign: item.textAlign ?? (isShape ? "center" : "left"),
  };
  const caption = item.text ?? "";
  const stroke = canvasInk(item.stroke, dark);
  const outline = useMemo(() => (isShape || isScene) ? sketchShape(isScene ? "rect" : type, width, height, {
    id, stroke, fill: isScene ? undefined : fill, strokeWidth, roughness, radius: isScene ? sceneRadius : undefined,
  }) : [], [isScene, isShape, type, width, height, id, stroke, fill, strokeWidth, roughness]);

  const firstEdit = useRef(null);
  useLayoutEffect(() => {
    if (editing && firstEdit.current) {
      firstEdit.current.focus({ preventScroll: true });
      firstEdit.current.select();
    }
  }, [editing]);

  function finishWithKey(event) {
    if (event.isComposing || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    finish();
  }

  const inlineProps = editing ? {
    onClick: stop, onDoubleClick: stop, onContextMenu: stop, onKeyDown: finishWithKey,
  } : undefined;
  const captionContent = editing ? (
    <textarea className="node-inline-caption nodrag nopan nowheel" ref={firstEdit}
      aria-label="캔버스 텍스트" value={caption} maxLength={500000}
      onChange={(event) => update(id, { text: event.target.value })} />
  ) : caption && (
    <CanvasMarkdown>{caption}</CanvasMarkdown>
  );

  return (
    <div className={`flow-item type-${type}${selected ? " is-selected" : ""}${editing ? " is-editing" : ""}`}
      data-kind={type} data-item-id={id} title={!editing ? item.name || undefined : undefined}>
      <NodeResizer isVisible={selected && !editing} minWidth={24} minHeight={20}
        handleClassName="board-resize-handle" lineClassName="board-resize-edge" />
      <Handle id="in" type="target" position={Position.Left}
        isConnectable={connectable} className={connectable ? "board-handle" : "board-handle handle-off"} />
      {isScene ? (
        <article className={`scene-card kind-${kind}${handwritten ? " hand" : ""}`} style={{
          ...visual,
          "--scene-title-size": `${Math.round(visual.fontSize * 25 / 18)}px`,
          "--scene-body-size": `${Math.max(9, Math.round(visual.fontSize * 14 / 18))}px`,
          "--scene-stroke": item.stroke ? stroke : undefined,
          "--scene-heading": item.color ? visual.color : undefined,
        }} {...inlineProps}>
          <div className="scene-backing" style={{
            borderRadius: rectangleRadius(width, height, sceneRadius),
            background: item.fill ? safeColor(item.fill, undefined) : undefined,
          }}><div className="scene-band" /></div>
          <SketchOutline width={width} height={height} paths={outline} />
          <div className="scene-card-content">
            <div className="scene-card-head">
              {editing ? (
                <input className="node-inline-title nodrag nopan" ref={firstEdit} aria-label="장면 제목"
                  value={item.title ?? ""} maxLength={500} onChange={(event) => update(id, { title: event.target.value })} />
              ) : <strong className="scene-title">{item.title || "제목 없는 장면"}</strong>}
              {chips[kind] && <span className="scene-chip">{chips[kind]}</span>}
            </div>
            {file && <img src={file.dataURL} alt="" draggable={false} />}
            {editing ? (
              <textarea className="node-inline-body nodrag nopan nowheel" aria-label="장면 설명 (Markdown)"
                placeholder="장면 설명" value={item.markdown ?? ""} maxLength={500000}
                onChange={(event) => update(id, { markdown: event.target.value })} />
            ) : item.markdown && (
              <CanvasMarkdown>{item.markdown}</CanvasMarkdown>
            )}
          </div>
        </article>
      ) : type === "image" ? (
        <img className="board-image" src={file?.dataURL} alt={file?.name || "첨부 이미지"} style={visual} draggable={false} />
      ) : type === "stroke" ? (
        <svg className="board-stroke" viewBox="0 0 100 100" preserveAspectRatio="none" style={visual} aria-hidden="true">
          {item.arrowhead && <defs><marker id={`arrow-${id}`} markerWidth="8" markerHeight="7" refX="7" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
            <path d="M0 0 L8 3.5 L0 7 Z" fill={stroke} />
          </marker></defs>}
          <polyline points={item.points?.map(([x, y]) => `${x * 100},${y * 100}`).join(" ")}
            stroke={stroke} strokeWidth={strokeWidth ?? 2}
            fill="none" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"
            markerEnd={item.arrowhead ? `url(#arrow-${id})` : undefined} />
        </svg>
      ) : type === "text" ? (
        <div className="free-text" style={visual} {...inlineProps}>{captionContent}</div>
      ) : (
        <div className="shape-face" style={visual} {...inlineProps}>
          <SketchOutline width={width} height={height} paths={outline} />
          {captionContent}
        </div>
      )}
      {editing && (
        <div className="node-edit-actions nodrag nopan" onClick={stop}>
          {isScene && <button type="button" className="board-tool icon-tool"
            aria-label={file ? "대표 이미지 변경" : "대표 이미지 추가"} title={file ? "대표 이미지 변경" : "대표 이미지 추가"}
            onClick={() => pickImage(id)}><BoardIcon icon="image" size={16} /></button>}
          <button type="button" className="board-tool icon-tool" aria-label="편집 완료" title="편집 완료"
            onClick={finish}><BoardIcon icon="check" size={16} /></button>
        </div>
      )}
      <Handle id="out" type="source" position={Position.Right}
        isConnectable={connectable} className={connectable ? "board-handle handle-out" : "board-handle handle-off"} />
    </div>
  );
});
