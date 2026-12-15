import React, { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Handle, NodeResizer, Position } from "@xyflow/react";
import { kindChips, safeColor } from "./board-model.js";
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
// Node cards write the handwritten option as Gaegu titles over a Gowun Dodum body.
const sceneBodyFont = "var(--font-body)";
// Cards and container headers show at most this many props; the inspector shows them all.
export const visibleProps = 4;
// 높이 맞춤 grows a card to its whole content up to this height; a longer body scrolls inside the card.
export const fitHeightLimit = 1000;

export function isTextDecoration(item) {
  return item.type === "text" || shapes.has(item.type);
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

function PropRows({ props }) {
  if (!props?.length) return null;
  return (
    <dl className="prop-rows">
      {props.slice(0, visibleProps).map(({ key, value }) => (
        <div className="prop-row" key={key}><dt>{key}:</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

function InlineActions({ children }) {
  return <div className="node-edit-actions nodrag nopan" onClick={stop}>{children}</div>;
}

function finishWith(finish) {
  return (event) => {
    if (event.isComposing || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    finish();
  };
}

function useFirstEdit(editing) {
  const firstEdit = useRef(null);
  useLayoutEffect(() => {
    if (editing && firstEdit.current) {
      firstEdit.current.focus({ preventScroll: true });
      firstEdit.current.select();
    }
  }, [editing]);
  return firstEdit;
}

function FlowHandles({ connectable, children }) {
  return (
    <>
      <Handle id="in" type="target" position={Position.Left}
        isConnectable={connectable} className={connectable ? "board-handle" : "board-handle handle-off"} />
      {children}
      <Handle id="out" type="source" position={Position.Right}
        isConnectable={connectable} className={connectable ? "board-handle handle-out" : "board-handle handle-off"} />
    </>
  );
}

// A card's face: title, chips, type, props, image and body, as typed while editing or as read otherwise.
// `imageHeight` stands a block of that height in for the image, so 높이 맞춤 can measure without waiting for it to load.
function CardContent({ node, role, src, imageStatus, editing, update, firstEdit, image, imageHeight }) {
  const { id } = node;
  return (
    <>
      <div className="scene-card-head">
        {editing ? (
          <input className="node-inline-title nodrag nopan" ref={firstEdit} aria-label="노드 제목"
            value={node.title} maxLength={500} onChange={(event) => update(id, { title: event.target.value })} />
        ) : <strong className="scene-title">{node.title || "제목 없는 노드"}</strong>}
        {kindChips[role].map((chip) => <span key={chip} className={`scene-chip chip-${chip === "끝" ? "end" : "start"}`}>{chip}</span>)}
      </div>
      {(node.type || node.props.length > 0) && (
        <div className="card-meta">
          {node.type && <span className="type-chip">{node.type}</span>}
          <PropRows props={node.props} />
        </div>
      )}
      {(src || imageStatus || editing || node.body) && <hr className="scene-divider" aria-hidden="true" />}
      {src && (imageHeight === undefined
        ? <img ref={image} src={src} alt="" draggable={false} />
        : <div className="scene-fit-image" style={{ height: imageHeight }} />)}
      {imageStatus && <p className="scene-image-status" title="두 번 클릭해 이미지 고르기">{imageStatus}</p>}
      {editing ? (
        <textarea className="node-inline-body nodrag nopan nowheel" aria-label="노드 설명 (Markdown)"
          placeholder="노드 설명" value={node.body} maxLength={500000}
          onChange={(event) => update(id, { body: event.target.value })} />
      ) : node.body && (
        <CanvasMarkdown>{node.body}</CanvasMarkdown>
      )}
    </>
  );
}

// A story node: an index card with its type chip, first props and Markdown body.
export const NodeCard = memo(function NodeCard({ data, selected, isConnectable }) {
  const { node, look, src, role, dark, editing, update, finish, pickImage, openImages, imageStatus, fixedWidth } = data;
  const { id } = node;
  const { width, height, roughness, strokeWidth } = look;
  const connectable = isConnectable && !editing;
  const handwritten = !fonts[look.fontFamily] || look.fontFamily === "handwritten";
  const fontSize = look.fontSize ?? 18;
  const color = look.color ? canvasInk(look.color, dark) : undefined;
  const stroke = canvasInk(look.stroke, dark);
  const outline = useMemo(() => sketchShape("rect", width, height, {
    id, stroke, strokeWidth, roughness, radius: sceneRadius,
  }), [width, height, id, stroke, strokeWidth, roughness]);
  const firstEdit = useFirstEdit(editing);
  const image = useRef(null);
  const measure = useRef(null);
  // 높이 맞춤 (FCV-032): one render of the card as it reads outside editing, at natural height, then measured.
  const [fitting, setFitting] = useState(null);
  useLayoutEffect(() => {
    if (!fitting) return;
    setFitting(null);
    // offsetHeight is in flow units: zoom and the card's own rotation do not scale it.
    update(id, { height: Math.min(fitHeightLimit, Math.ceil(measure.current.offsetHeight)) });
  }, [fitting, id, update]);
  function fitHeight() {
    const shown = image.current;
    // The image's natural height at the card's width; while editing its drawn height is capped.
    const imageHeight = !shown ? 0 : shown.naturalWidth
      ? shown.offsetWidth * shown.naturalHeight / shown.naturalWidth : shown.offsetHeight;
    setFitting({ imageHeight });
  }
  const inlineProps = editing ? {
    onClick: stop, onDoubleClick: stop, onContextMenu: stop, onKeyDown: finishWith(finish),
  } : undefined;
  const face = { node, role, src, imageStatus, update };

  return (
    <div className={`flow-item type-node${selected ? " is-selected" : ""}${editing ? " is-editing" : ""}`}
      data-kind="node" data-item-id={id}>
      <NodeResizer isVisible={selected && !editing} minWidth={fixedWidth ?? 24} maxWidth={fixedWidth} minHeight={20}
        handleClassName="board-resize-handle" lineClassName="board-resize-edge" />
      <FlowHandles connectable={connectable}>
        <article className={`scene-card kind-${role}${handwritten ? " hand" : ""}`} style={{
          transform: look.angle ? `rotate(${look.angle}deg)` : undefined,
          color, fontSize,
          fontFamily: handwritten ? sceneBodyFont : fonts[look.fontFamily],
          textAlign: look.textAlign ?? "left",
          "--scene-title-size": `${Math.round(fontSize * 25 / 18)}px`,
          "--scene-body-size": `${Math.max(9, Math.round(fontSize * 14 / 18))}px`,
          "--scene-stroke": look.stroke ? stroke : undefined,
          "--scene-heading": look.color ? color : undefined,
        }} {...inlineProps}>
          <div className="scene-backing" style={{
            borderRadius: rectangleRadius(width, height, sceneRadius),
            background: look.fill ? safeColor(look.fill, undefined) : undefined,
          }}><div className="scene-band" /></div>
          <SketchOutline width={width} height={height} paths={outline} />
          <div className="scene-card-content">
            <CardContent {...face} editing={editing} firstEdit={firstEdit} image={image} />
          </div>
          {fitting && (
            <div className="scene-card-content scene-fit-measure" ref={measure} aria-hidden="true">
              <CardContent {...face} editing={false} imageHeight={fitting.imageHeight} />
            </div>
          )}
        </article>
        {editing && (
          <InlineActions>
            <button type="button" className="board-tool icon-tool"
              aria-label={src ? "대표 이미지 변경" : "대표 이미지 추가"} title={src ? "대표 이미지 변경" : "대표 이미지 추가"}
              onClick={() => pickImage(id)}><BoardIcon icon="image" size={16} /></button>
            <button type="button" className="board-tool icon-tool" aria-label="이미지 고르기" title="이미지 고르기"
              onClick={() => openImages(id)}><BoardIcon icon="images" size={16} /></button>
            <button type="button" className="board-tool icon-tool" aria-label="높이 맞춤" title="높이 맞춤"
              onClick={fitHeight}><BoardIcon icon="fitHeight" size={16} /></button>
          </InlineActions>
        )}
      </FlowHandles>
    </div>
  );
});

// An ordered container drawn as an index-card folder; React Flow places its children inside.
export const ContainerCard = memo(function ContainerCard({ data, selected, isConnectable, height }) {
  const { container, look, dark } = data;
  const style = {
    "--folder-fill": look.fill ? safeColor(look.fill, undefined) : undefined,
    "--folder-stroke": look.stroke ? canvasInk(look.stroke, dark) : undefined,
    "--folder-ink": look.color ? canvasInk(look.color, dark) : undefined,
  };
  return (
    <div className={`flow-item type-container${selected ? " is-selected" : ""}`} data-kind="container"
      data-item-id={container.id} style={style}>
      <NodeResizer isVisible={selected} minWidth={160} minHeight={height} maxHeight={height}
        handleClassName="board-resize-handle" lineClassName="board-resize-edge" />
      <FlowHandles connectable={isConnectable}>
        <section className="container-folder">
          <header className="container-head">
            <strong className="container-title">{container.title || "제목 없는 컨테이너"}</strong>
            {container.type && <span className="type-chip">{container.type}</span>}
          </header>
          <PropRows props={container.props} />
          {!container.nodes.length && <p className="container-empty">노드를 끌어다 놓으세요</p>}
        </section>
      </FlowHandles>
    </div>
  );
});

// Legacy v1 decorations: drawn, selectable, movable and deletable, never created.
export const CanvasItem = memo(function CanvasItem({ data, selected }) {
  const { item, src, name, dark, editing, update, finish } = data;
  const { id, type, width, height, roughness, fill, strokeWidth } = item;
  const isShape = shapes.has(type);
  const visual = {
    transform: item.angle ? `rotate(${item.angle}deg)` : undefined,
    color: canvasInk(item.color ?? (type === "text" ? item.stroke : undefined), dark),
    fontSize: item.fontSize ?? (type === "text" ? 22 : 16),
    fontFamily: fonts[item.fontFamily] ?? fonts.handwritten,
    textAlign: item.textAlign ?? (isShape ? "center" : "left"),
  };
  const caption = item.text ?? "";
  const stroke = canvasInk(item.stroke, dark);
  const outline = useMemo(() => isShape ? sketchShape(type, width, height, {
    id, stroke, fill, strokeWidth, roughness,
  }) : [], [isShape, type, width, height, id, stroke, fill, strokeWidth, roughness]);
  const firstEdit = useFirstEdit(editing);

  const inlineProps = editing ? {
    onClick: stop, onDoubleClick: stop, onContextMenu: stop, onKeyDown: finishWith(finish),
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
      <FlowHandles connectable={false}>
        {type === "image" ? (
          <img className="board-image" src={src ?? undefined} alt={name || "첨부 이미지"} style={visual} draggable={false} />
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
      </FlowHandles>
    </div>
  );
});
