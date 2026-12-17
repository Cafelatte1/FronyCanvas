import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Handle, NodeResizer, Position, useStore } from "@xyflow/react";
import { kindChips, safeColor } from "./board-model.js";
import { fitHeightLimit, nodeTextSizes, textLimits } from "../../shared/board-graph.js";
import { BoardIcon } from "./board-icons.jsx";
import { k, locale, t } from "./i18n.js";
import { MarkdownText } from "./markdown.jsx";
import { sketchFontFamily } from "./sketch-fonts.js";
import { canvasInk, rectangleRadius, sceneRadius, sketchShape } from "./sketch-shapes.js";

const fonts = {
  handwritten: `${sketchFontFamily}, cursive, sans-serif`,
  sans: "system-ui, sans-serif",
  mono: "ui-monospace, monospace",
};
// Node cards write the handwritten option in the Excalidraw sketch font, titles and body alike (FCV-034).
const sceneBodyFont = "var(--font-sketch)";
// Cards and container headers show at most this many props; the inspector shows them all.
export const visibleProps = 4;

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

// How far down a scrolled box is, from 0 to 1.
const scrollRatio = ({ scrollTop, scrollHeight, clientHeight }) => scrollTop / Math.max(1, scrollHeight - clientHeight);

function CanvasMarkdown({ children, scrollRef, onScroll }) {
  function scrollContent(event) {
    if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
    const canScroll = event.deltaY < 0 ? scrollTop > 0 : scrollTop < scrollHeight - clientHeight - 1;
    if (canScroll) event.stopPropagation();
  }

  return (
    <div className="canvas-markdown" ref={scrollRef} onScroll={onScroll} onWheelCapture={scrollContent}>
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

// A toolbar button whose name shows at once as a tooltip in the interface's look, in place of the browser's
// late `title` (FCV-054).
function ToolButton({ label, icon, onClick, pressed }) {
  return (
    <button type="button" className="board-tool icon-tool" aria-label={label} data-tip={label} aria-pressed={pressed} onClick={onClick}>
      <BoardIcon icon={icon} size={16} />
    </button>
  );
}

function finishWith(finish) {
  return (event) => {
    if (event.isComposing || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    finish();
  };
}

// The title field grows with its text like the title it replaces, so a wrapped title keeps its lines (FCV-035).
function useGrowingField(field, value) {
  useLayoutEffect(() => {
    // The 높이 맞춤 copy of the card reads, so it has no field.
    const element = field?.current;
    if (!element) return;
    element.style.height = "0px";
    // Whole lines, as the title draws them: scrollHeight rounds up and would add a pixel or two.
    const line = parseFloat(getComputedStyle(element).lineHeight);
    element.style.height = `${Math.max(1, Math.round(element.scrollHeight / line)) * line}px`;
  }, [field, value]);
}

// Editing starts in the title, all of it selected, unless `editAt` says where it was double-clicked: a place in
// the title, or one in the body, where CardContent puts the caret (FCV-051).
function useFirstEdit(editing, editAt) {
  const firstEdit = useRef(null);
  useLayoutEffect(() => {
    if (!editing || !firstEdit.current || editAt?.field === "body") return;
    firstEdit.current.focus({ preventScroll: true });
    if (editAt?.field === "title") firstEdit.current.setSelectionRange(editAt.offset, editAt.offset);
    else firstEdit.current.select();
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
// `scroll` keeps how far down the body was read or edited, as a ratio, since the textarea and the rendered text
// differ in height: entering or leaving editing opens the other at the same place (FCV-046).
// The final image shows at its own ratio, large under the title or as a thumbnail beside it (FCV-069); a menu on
// it switches between the two.
function ImageViewMenu({ id, thumb, update, shown }) {
  const choose = (view) => (event) => {
    event.stopPropagation();
    update(id, { imageView: view });
  };
  return (
    <span className={`scene-image-menu nodrag nopan${shown ? " is-shown" : ""}`} role="group" aria-label={t("이미지 보기")} onDoubleClick={stop}>
      <button type="button" aria-pressed={thumb} onClick={choose("thumb")}>{t("썸네일")}</button>
      <button type="button" aria-pressed={!thumb} onClick={choose(undefined)}>{t("크게")}</button>
    </span>
  );
}

function CardContent({ node, role, src, imageStatus, editing, update, firstEdit, image, imageHeight, scroll, editAt, thumb, menu }) {
  const { id } = node;
  useGrowingField(firstEdit, editing && node.title);
  const body = useRef(null);
  useLayoutEffect(() => {
    const box = body.current;
    if (scroll && box) box.scrollTop = scroll.current * (box.scrollHeight - box.clientHeight);
    if (editing && box && editAt?.field === "body") {
      box.focus({ preventScroll: true });
      box.setSelectionRange(editAt.offset, editAt.offset);
    }
  }, [editing, scroll]);
  const keepScroll = scroll ? (event) => { scroll.current = scrollRatio(event.currentTarget); } : undefined;
  return (
    <>
      <div className="scene-card-head">
        {src && thumb && (
          <span className="scene-thumb">
            <img src={src} alt="" draggable={false} />
            {menu && <ImageViewMenu id={node.id} thumb update={update} shown={menu.shown} />}
          </span>
        )}
        {editing ? (
          <textarea className="node-inline-title nodrag nopan" ref={firstEdit} aria-label={t("노드 제목")} rows={1}
            value={node.title} maxLength={textLimits.title} placeholder={t("제목 없는 노드")}
            onChange={(event) => update(id, { title: event.target.value.replace(/\s*\n\s*/g, " ") })}
            onKeyDown={(event) => {
              // A title is one line: Enter adds no break (Cmd/Ctrl+Enter still ends editing).
              if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) event.preventDefault();
            }} />
        ) : <strong className="scene-title">{node.title || t("제목 없는 노드")}</strong>}
        {kindChips[role].map((chip) => <span key={chip} className={`scene-chip chip-${chip === k("끝") ? "end" : "start"}`}>{t(chip)}</span>)}
      </div>
      {(node.type || node.props.length > 0) && (
        <div className="card-meta">
          {node.type && <span className="type-chip">{node.type}</span>}
          <PropRows props={node.props} />
        </div>
      )}
      {((src && !thumb) || imageStatus || editing || node.body) && <hr className="scene-divider" aria-hidden="true" />}
      {src && !thumb && (imageHeight === undefined ? (
        <div className="scene-image">
          <img ref={image} src={src} alt="" draggable={false} />
          {menu && <ImageViewMenu id={node.id} thumb={false} update={update} shown={menu.shown} />}
        </div>
      ) : <div className="scene-fit-image" style={{ height: imageHeight }} />)}
      {imageStatus && <p className="scene-image-status" title={t("두 번 클릭해 이미지 작업")}>{imageStatus}</p>}
      {editing ? (
        <textarea className="node-inline-body nodrag nopan nowheel" aria-label={t("노드 설명 (Markdown)")} ref={body} onScroll={keepScroll}
          placeholder={t("노드 설명")} value={node.body} maxLength={textLimits.body}
          onChange={(event) => update(id, { body: event.target.value })} />
      ) : node.body && (
        <CanvasMarkdown scrollRef={body} onScroll={keepScroll}>{node.body}</CanvasMarkdown>
      )}
    </>
  );
}

// A node's memo (FCV-078): a yellow sticky note with no title, its Markdown shown until clicked to write in. It
// opens right of the card, or left of it when the canvas has no room there, until dragged by its top strip; the
// place it was dragged to stays in the node's layout as memoX, memoY from the card's top-left, until reset.
function NodeMemo({ id, memo, place, update, close }) {
  const note = useRef(null);
  const [left, setLeft] = useState(false);
  const [writing, setWriting] = useState(!memo);
  const [dragged, setDragged] = useState(null);
  const zoom = useStore((state) => state.transform[2]);
  useLayoutEffect(() => {
    if (place) return;
    const box = note.current.getBoundingClientRect();
    const area = note.current.closest(".react-flow").getBoundingClientRect();
    const card = note.current.parentElement.getBoundingClientRect();
    if (box.right > area.right && card.left - area.left > area.right - card.right) setLeft(true);
  }, [place]);

  function startDrag(event) {
    if (event.button !== 0 || event.target.closest("button")) return;
    event.preventDefault();
    const card = note.current.parentElement.getBoundingClientRect();
    const box = note.current.getBoundingClientRect();
    const from = { x: event.clientX, y: event.clientY, left: (box.left - card.left) / zoom, top: (box.top - card.top) / zoom };
    let to = null;
    const move = (moving) => {
      to = { x: Math.round(from.left + (moving.clientX - from.x) / zoom), y: Math.round(from.top + (moving.clientY - from.y) / zoom) };
      setDragged(to);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      setDragged(null);
      if (to) update(id, { memoX: to.x, memoY: to.y });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  }

  const at = dragged ?? place;
  return (
    <aside className={`node-memo nodrag nopan nowheel${left && !at ? " is-left" : ""}`} aria-label={t("메모")} ref={note}
      style={at ? { left: at.x, top: at.y, right: "auto" } : undefined}
      onClick={stop} onDoubleClick={stop} onContextMenu={stop}>
      <div className="node-memo-bar" title={t("끌어서 옮기기")} onPointerDown={startDrag}>
        <span className="node-memo-grip" aria-hidden="true">⠿</span>
        {place && (
          <button type="button" aria-label={t("메모 위치 초기화")} title={t("메모 위치 초기화")}
            onClick={() => update(id, { memoX: undefined, memoY: undefined })}>↺</button>
        )}
        <button type="button" aria-label={t("메모 닫기")} title={t("메모 닫기")} onClick={close}>×</button>
      </div>
      {writing ? (
        <textarea aria-label={t("노드 메모")} placeholder={t("이 노드에 남길 메모 (Markdown)")} autoFocus maxLength={textLimits.memo}
          value={memo ?? ""} onChange={(event) => update(id, { memo: event.target.value || undefined })}
          onBlur={() => setWriting(false)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setWriting(false);
          }} />
      ) : (
        // Clicking the shown memo writes in it; a link inside it still opens.
        <div className="node-memo-text canvas-markdown" role="button" tabIndex={0} aria-label={t("메모 쓰기")}
          onClick={(event) => { if (!event.target.closest("a")) setWriting(true); }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); setWriting(true); } }}>
          {memo ? <MarkdownText>{memo}</MarkdownText> : <p className="node-memo-empty">{t("눌러서 메모를 쓰세요")}</p>}
        </div>
      )}
    </aside>
  );
}

// A story node: an index card with its type chip, first props and Markdown body.
export const NodeCard = memo(function NodeCard({ data, selected, isConnectable, dragging }) {
  const {
    node, look, src, role, dark, editing, update, finish, pickImage, openImages, imageStatus, release, reportFit, memoOpen, toggleMemo,
  } = data;
  const { id } = node;
  const { width, height, roughness, strokeWidth } = look;
  const connectable = isConnectable && !editing;
  const handwritten = !fonts[look.fontFamily] || look.fontFamily === "handwritten";
  const fontSize = look.fontSize ?? 18;
  const textSizes = nodeTextSizes(look);
  const color = look.color ? canvasInk(look.color, dark) : undefined;
  const stroke = canvasInk(look.stroke, dark);
  const outline = useMemo(() => sketchShape("rect", width, height, {
    id, stroke, strokeWidth, roughness, radius: sceneRadius,
  }), [width, height, id, stroke, strokeWidth, roughness]);
  const firstEdit = useFirstEdit(editing, data.editAt);
  const scroll = useRef(0);
  const image = useRef(null);
  const measure = useRef(null);
  // 높이 맞춤 (FCV-032): one render of the card as it reads outside editing, at natural height, then measured.
  const [fitting, setFitting] = useState(null);
  useLayoutEffect(() => {
    if (!fitting) return;
    setFitting(null);
    // offsetHeight is in flow units: zoom and the card's own rotation do not scale it.
    const measured = Math.min(fitHeightLimit, Math.ceil(measure.current.offsetHeight));
    if (fitting.auto) reportFit?.(id, measured);
    else update(id, { height: measured });
  }, [fitting, id, update, reportFit]);
  function fitHeight(auto = false) {
    const shown = image.current;
    // The image's natural height at the card's width; while editing its drawn height is capped.
    const imageHeight = !shown ? 0 : shown.naturalWidth
      ? shown.offsetWidth * shown.naturalHeight / shown.naturalWidth : shown.offsetHeight;
    setFitting({ imageHeight, auto });
  }
  // A height an AI asked to fit (FCV-059) is measured once the card's fonts and image have loaded, and sent
  // to the server rather than saved as this tab's own change, so two open tabs cannot conflict over it.
  const fitAsked = look.fit === true && !editing && Boolean(reportFit);
  useEffect(() => {
    if (!fitAsked) return undefined;
    let live = true;
    const loaded = image.current?.decode?.().catch(() => {}) ?? Promise.resolve();
    Promise.all([document.fonts.ready, loaded]).then(() => { if (live) fitHeight(true); });
    return () => { live = false; };
    // Measured once per pending mark; the board that comes back from the server no longer has it.
  }, [fitAsked, node.body, node.title, width]);
  const inlineProps = editing ? {
    onClick: stop, onDoubleClick: stop, onContextMenu: stop, onKeyDown: finishWith(finish),
  } : undefined;
  const face = { node, role, src, imageStatus, update, thumb: look.imageView === "thumb" };

  return (
    <div className={`flow-item type-node${selected ? " is-selected" : ""}${editing ? " is-editing" : ""}`}
      data-kind="node" data-item-id={id}>
      <NodeResizer isVisible={selected && !editing} minWidth={24} minHeight={20}
        handleClassName="board-resize-handle" lineClassName="board-resize-edge" />
      <FlowHandles connectable={connectable}>
        <article className={`scene-card kind-${role}${handwritten ? " hand" : ""}`} style={{
          transform: look.angle ? `rotate(${look.angle}deg)` : undefined,
          color, fontSize,
          fontFamily: handwritten ? sceneBodyFont : fonts[look.fontFamily],
          textAlign: look.textAlign ?? "left",
          "--scene-title-size": `${textSizes.title}px`,
          "--scene-body-size": `${textSizes.body}px`,
          "--scene-stroke": look.stroke ? stroke : undefined,
          "--scene-heading": look.color ? color : undefined,
        }} {...inlineProps}>
          <div className="scene-backing" style={{
            borderRadius: rectangleRadius(width, height, sceneRadius),
            background: look.fill ? safeColor(look.fill, undefined) : undefined,
          }}><div className="scene-band" /></div>
          <SketchOutline width={width} height={height} paths={outline} />
          <div className="scene-card-content">
            <CardContent {...face} editing={editing} firstEdit={firstEdit} image={image} scroll={scroll} editAt={data.editAt}
              menu={!editing && { shown: selected && data.alone && !dragging }} />
          </div>
          {fitting && (
            <div className="scene-card-content scene-fit-measure" ref={measure} aria-hidden="true">
              <CardContent {...face} editing={false} imageHeight={fitting.imageHeight} />
            </div>
          )}
        </article>
        {editing && (
          // Typed or pasted past the limit is cut off by the field, so the count shows how close it is (FCV-044).
          <p className={`node-body-count${node.body.length >= textLimits.body ? " is-full" : ""}`} aria-live="polite">
            {t("본문 {count} / {max}자", { count: node.body.length.toLocaleString(locale), max: textLimits.body.toLocaleString(locale) })}
          </p>
        )}
        {/* Its actions need no typing, so they show for a node selected alone too, not only while editing (FCV-054). */}
        {(editing || (selected && data.alone && !dragging)) && (
          <InlineActions>
            <ToolButton label={src ? t("대표 이미지 변경") : t("대표 이미지 추가")} icon="image" onClick={() => pickImage(id)} />
            <ToolButton label={t("이미지 작업")} icon="images" onClick={() => openImages(id)} />
            <ToolButton label={t("높이 맞춤")} icon="fitHeight" onClick={() => fitHeight()} />
            <ToolButton label={t("메모")} icon="memo" pressed={memoOpen} onClick={() => toggleMemo(id)} />
            {release && (
              // Dragging a node to its container's edge grows the container, so leaving it is a button (FCV-053).
              <ToolButton label={t("컨테이너에서 빼기")} icon="release" onClick={() => release(id)} />
            )}
          </InlineActions>
        )}
      </FlowHandles>
      {memoOpen ? (
        <NodeMemo id={id} memo={node.memo} update={update} close={() => toggleMemo(id)}
          place={look.memoX === undefined ? null : { x: look.memoX, y: look.memoY }} />
      ) : node.memo && (
        // A closed memo leaves a yellow tab on the card's top edge, which opens it again.
        <button type="button" className="node-memo-mark nodrag" aria-label={t("메모 열기")} title={t("메모 열기")}
          onClick={(event) => { stop(event); toggleMemo(id); }} onDoubleClick={stop}>
          <BoardIcon icon="memo" size={13} />
        </button>
      )}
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
      {/* A container holding nodes sizes itself to them (FCV-053); only an empty one takes a width. */}
      <NodeResizer isVisible={selected && !container.nodes.length} minWidth={160} minHeight={height} maxHeight={height}
        handleClassName="board-resize-handle" lineClassName="board-resize-edge" />
      <FlowHandles connectable={isConnectable}>
        <section className="container-folder">
          <header className="container-head">
            <strong className="container-title">{container.title || t("제목 없는 컨테이너")}</strong>
            {container.type && <span className="type-chip">{container.type}</span>}
          </header>
          <PropRows props={container.props} />
          {!container.nodes.length && <p className="container-empty">{t("노드를 끌어다 놓으세요")}</p>}
        </section>
      </FlowHandles>
    </div>
  );
});
