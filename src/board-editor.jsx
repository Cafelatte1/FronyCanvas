import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Background, Handle, MarkerType, NodeResizer, Position, ReactFlow, ReactFlowProvider, useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { downloadBoard } from "./board-export.js";
import { deleteObjects, insertItem, keepUsedFiles, makeItem, placementItem, plainMarkdown, readImage, safeColor, validLink } from "./board-model.js";
import { BoardInspector, StoryPreview } from "./board-inspector.jsx";
import { useCanvasSave } from "./storage.js";
import { sketchFontFamily } from "./sketch-fonts.js";
import { canvasInk, rectangleRadius, sketchShape } from "./sketch-shapes.js";
import "./board.css";

const tools = [
  ["select", "선택"], ["pan", "손"], ["scene", "장면"], ["text", "텍스트"],
  ["rect", "사각형"], ["ellipse", "원"], ["link", "연결선"], ["stroke", "펜"],
];
const placementTools = new Set(["scene", "text", "rect", "ellipse", "stroke"]);
const shapeTypes = new Set(["rect", "ellipse", "diamond"]);
const emptySelection = { items: [], links: [] };
const defaultViewport = { x: 0, y: 0, zoom: 1 };

const CanvasItem = memo(function CanvasItem({ data, selected, isConnectable }) {
  const { item, file, start, tool, dark } = data;
  const connectable = isConnectable && (tool === "link" || (tool === "select" && item.type === "scene"));
  const visual = {
    transform: item.angle ? `rotate(${item.angle}deg)` : undefined,
    color: canvasInk(item.color ?? (item.type === "text" ? item.stroke : undefined), dark),
    fontSize: item.fontSize ?? (item.type === "text" ? 22 : 16),
    fontFamily: `${sketchFontFamily}, cursive, sans-serif`,
  };
  const caption = item.text ?? "";
  const stroke = canvasInk(item.stroke, dark);
  const { id, type, width, height, roughness, fill, strokeWidth } = item;
  const outline = useMemo(() => shapeTypes.has(type) ? sketchShape(type, width, height, {
    id, stroke, fill, strokeWidth, roughness,
  }) : [], [type, width, height, id, stroke, fill, strokeWidth, roughness]);

  return (
    <div className={`flow-item type-${item.type}${selected ? " is-selected" : ""}`} data-kind={item.type} data-item-id={item.id}>
      <NodeResizer isVisible={selected && tool === "select"} minWidth={24} minHeight={20} />
      <Handle id="in" type="target" position={Position.Left}
        isConnectable={connectable} className={connectable ? "board-handle" : "board-handle handle-off"} />
      {item.type === "scene" ? (
        <article className="scene-card" style={{ transform: visual.transform }}>
          <div className="scene-card-head">
            <strong>{item.title || "제목 없는 장면"}</strong>
            {start && <span className="scene-start">시작</span>}
          </div>
          {file && <img src={file.dataURL} alt="" draggable={false} />}
          {item.markdown && <p>{plainMarkdown(item.markdown)}</p>}
        </article>
      ) : item.type === "image" ? (
        <img className="board-image" src={file?.dataURL} alt={file?.name || "첨부 이미지"} style={visual} draggable={false} />
      ) : item.type === "stroke" ? (
        <svg className="board-stroke" viewBox="0 0 100 100" preserveAspectRatio="none" style={visual} aria-hidden="true">
          {item.arrowhead && <defs><marker id={`arrow-${item.id}`} markerWidth="8" markerHeight="7" refX="7" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
            <path d="M0 0 L8 3.5 L0 7 Z" fill={stroke} />
          </marker></defs>}
          <polyline points={item.points?.map(([x, y]) => `${x * 100},${y * 100}`).join(" ")}
            stroke={stroke} strokeWidth={item.strokeWidth ?? 2}
            fill="none" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"
            markerEnd={item.arrowhead ? `url(#arrow-${item.id})` : undefined} />
        </svg>
      ) : item.type === "text" ? (
        <div className="free-text" style={visual}>{caption}</div>
      ) : (
        <div className="shape-face" style={visual}>
          <svg viewBox={`0 0 ${Math.max(width, 1)} ${Math.max(height, 1)}`} preserveAspectRatio="none" aria-hidden="true">
            {outline.map((path, index) => <path key={index} {...path} strokeLinecap="round" strokeLinejoin="round" />)}
          </svg>
          {caption && <span>{caption}</span>}
        </div>
      )}
      <Handle id="out" type="source" position={Position.Right}
        isConnectable={connectable} className={connectable ? "board-handle handle-out" : "board-handle handle-off"} />
    </div>
  );
});

const nodeTypes = { canvasItem: CanvasItem };

function editSelection(ids, changes) {
  const selected = new Set(ids);
  for (const change of changes) {
    if (change.selected) selected.add(change.id);
    else selected.delete(change.id);
  }
  return selected.size === ids.length && ids.every((id) => selected.has(id)) ? ids : [...selected];
}

function useBoardDocument(initial, save) {
  const [board, setBoard] = useState(initial);
  const current = useRef(initial);
  const past = useRef([]);
  const future = useRef([]);
  const apply = useCallback((next) => {
    current.current = next;
    setBoard(next);
    save(next);
  }, [save]);

  const edit = useCallback((transform, record = true) => {
    const before = current.current;
    const after = transform(before);
    if (after === before) return;
    if (record) {
      if (past.current.length === 80) past.current.shift();
      past.current.push(before);
      future.current.length = 0;
    }
    apply(after);
  }, [apply]);

  function history(direction) {
    const [from, to] = direction === "undo" ? [past.current, future.current] : [future.current, past.current];
    const entry = from.pop();
    if (!entry) return;
    to.push(current.current);
    apply({ ...entry, viewport: current.current.viewport });
  }

  return { board, current, edit, history, canUndo: past.current.length > 0, canRedo: future.current.length > 0 };
}

export function BoardEditor(props) {
  return <ReactFlowProvider><BoardWorkspace {...props} /></ReactFlowProvider>;
}

function ComponentMenu({ position, edit, duplicate, remove, close }) {
  const menu = useRef(null);
  useLayoutEffect(() => {
    const element = menu.current;
    element.style.left = `${Math.max(6, Math.min(position.x, window.innerWidth - element.offsetWidth - 6))}px`;
    element.style.top = `${Math.max(6, Math.min(position.y, window.innerHeight - element.offsetHeight - 6))}px`;
    element.querySelector("button").focus({ preventScroll: true });
  }, [position]);
  useEffect(() => {
    function dismiss(event) {
      if (!menu.current?.contains(event.target)) close();
    }
    window.addEventListener("pointerdown", dismiss);
    return () => window.removeEventListener("pointerdown", dismiss);
  }, [close]);

  function navigate(event) {
    if (event.key === "Tab") {
      close();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...menu.current.querySelectorAll("button")];
    const active = buttons.indexOf(event.target);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (active + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length;
    buttons[next].focus();
  }

  return (
    <div className="board-component-menu" role="menu" aria-label="컴포넌트 메뉴" ref={menu}
      onKeyDown={navigate} onContextMenu={(event) => event.preventDefault()}>
      <button type="button" role="menuitem" onClick={() => { close(); edit(); }}>편집</button>
      <button type="button" role="menuitem" onClick={() => { close(); duplicate(); }}>복제</button>
      <button type="button" role="menuitem" className="error-text" onClick={remove}>
        삭제 <kbd aria-hidden="true">⌫</kbd>
      </button>
    </div>
  );
}

function BoardWorkspace({ active, busy, path, register, inspectorTarget, showInspector, hideInspector, colorMode, saveCopy }) {
  const save = useCanvasSave(path, active.board, active.etag);
  const { board, current, edit, history, canUndo, canRedo } = useBoardDocument(active.board, save.onChange);
  const flow = useReactFlow();
  const [tool, setTool] = useState("select");
  const [selection, setSelection] = useState(emptySelection);
  const [focusId, setFocusId] = useState(null);
  const [live, setLive] = useState({});
  const [draftPath, setDraftPath] = useState(null);
  const [preview, setPreview] = useState(null);
  const [problem, setProblem] = useState("");
  const [exportMenu, setExportMenu] = useState(false);
  const [componentMenu, setComponentMenu] = useState(null);
  const closeComponentMenu = useCallback(() => setComponentMenu(null), []);
  const surface = useRef(null);
  const gesture = useRef(null);
  const fileInput = useRef(null);
  const imageTarget = useRef(null);
  const mounted = useRef(true);

  useLayoutEffect(() => {
    register(save.flush);
    return () => register(null);
  }, [register, save.flush]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const activeItem = selection.items.length === 1 && !selection.links.length
    ? board.items.find((item) => item.id === selection.items[0]) : null;
  const activeLink = selection.links.length === 1 && !selection.items.length
    ? board.links.find((link) => link.id === selection.links[0]) : null;

  const nodes = useMemo(() => board.items.map((item) => {
    const view = { ...item, ...live[item.id] };
    return {
      id: item.id, type: "canvasItem",
      position: { x: view.x, y: view.y },
      style: { width: view.width, height: view.height },
      selected: selection.items.includes(item.id),
      draggable: tool === "select",
      ariaLabel: item.type === "scene" ? item.title || "장면" : item.text || { rect: "사각형", ellipse: "원", diamond: "마름모", image: "이미지", stroke: "펜선" }[item.type],
      data: { item: view, file: board.files[item.fileId], start: item.id === board.startSceneId, tool, dark: colorMode === "dark" },
    };
  }), [board, live, selection.items, tool, colorMode]);

  const edges = useMemo(() => board.links.map((link) => {
    const dark = colorMode === "dark";
    const color = safeColor(link.color, link.kind === "story"
      ? (dark ? "#bc9bee" : "#7454b1") : (dark ? "#a498b2" : "#746f80"));
    return {
      id: link.id, source: link.from, target: link.to,
      sourceHandle: "out", targetHandle: "in",
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 17, height: 17 },
      label: link.label, labelBgPadding: [7, 4], labelBgBorderRadius: 4,
      labelBgStyle: { fill: dark ? "#272133" : "#f8f6f3", fillOpacity: 0.95 },
      labelStyle: { fill: dark ? "#e8dff3" : "#372b4d", fontSize: 12 },
      style: { stroke: color, strokeWidth: link.kind === "story" ? 2.3 : 1.6 },
      selected: selection.links.includes(link.id),
      className: `board-edge ${link.kind}`,
    };
  }), [board.links, selection.links, colorMode]);

  const select = (item) => {
    setSelection({ items: [item.id], links: [] });
    showInspector();
    setFocusId(item.id);
  };

  function add(item, link) {
    edit((document) => insertItem(document, item, link));
    if (["scene", "text"].includes(item.type)) select(item);
    else setSelection({ items: [item.id], links: [] });
  }

  function updateItem(id, patch) {
    edit((document) => ({
      ...document, items: document.items.map((item) => item.id === id ? { ...item, ...patch } : item),
    }));
  }

  function updateLink(id, patch) {
    edit((document) => ({
      ...document, links: document.links.map((link) => link.id === id ? { ...link, ...patch } : link),
    }));
  }

  function removeSelection() {
    if (!selection.items.length && !selection.links.length) return;
    edit((document) => deleteObjects(document, selection));
    setSelection(emptySelection);
    closeComponentMenu();
  }

  function invokeHistory(direction) {
    history(direction);
    setSelection(emptySelection);
    setLive({});
  }

  function duplicate() {
    const originals = current.current.items.filter((item) => selection.items.includes(item.id));
    if (!originals.length) return;
    const ids = new Map(originals.map((item) => [item.id, crypto.randomUUID()]));
    const items = originals.map((item) => ({ ...item, id: ids.get(item.id), x: item.x + 25, y: item.y + 25 }));
    edit((document) => ({
      ...document, items: [...document.items, ...items],
      links: [...document.links, ...document.links.filter((link) => ids.has(link.from) && ids.has(link.to)).map((link) => (
        { ...link, id: crypto.randomUUID(), from: ids.get(link.from), to: ids.get(link.to) }
      ))],
    }));
    setSelection({ items: items.map((item) => item.id), links: [] });
  }

  function openComponentMenu(event, node) {
    event.preventDefault();
    setSelection({
      items: selection.items.includes(node.id) ? selection.items : [node.id],
      links: [],
    });
    setFocusId(null);
    setExportMenu(false);
    setComponentMenu({ x: event.clientX, y: event.clientY, item: node.data.item });
  }

  useEffect(() => {
    function keyboard(event) {
      if (busy || event.isComposing || (!preview && event.target.closest?.("dialog,[role=dialog]"))) return;
      if (event.key === "Escape") {
        if (preview) setPreview(null);
        else if (componentMenu) closeComponentMenu();
        else { setTool("select"); setExportMenu(false); }
        return;
      }
      if (preview) {
        if (event.key === "Backspace") event.preventDefault();
        return;
      }
      if (event.target.closest?.("input,textarea,select,[contenteditable]")) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && (key === "z" || key === "y")) {
        event.preventDefault();
        invokeHistory(key === "y" || event.shiftKey ? "redo" : "undo");
      } else if (mod && key === "d" && selection.items.length) {
        event.preventDefault();
        duplicate();
      } else if (!mod && ["delete", "backspace"].includes(key) && (selection.items.length || selection.links.length)) {
        event.preventDefault();
        removeSelection();
      }
    }
    window.addEventListener("keydown", keyboard, true);
    return () => window.removeEventListener("keydown", keyboard, true);
  });

  const onNodesChange = useCallback((changes) => {
    const selections = changes.filter((change) => change.type === "select");
    if (selections.length) setSelection((previous) => {
      const items = editSelection(previous.items, selections);
      return items === previous.items ? previous : { ...previous, items };
    });
    const transient = {};
    const committed = {};
    for (const change of changes) {
      const position = change.type === "position" && change.position;
      const dimensions = change.type === "dimensions" && typeof change.resizing === "boolean" && change.dimensions;
      if (!position && !dimensions) continue;
      const changing = position ? change.dragging : change.resizing;
      const target = changing ? transient : committed;
      target[change.id] = { ...target[change.id], ...(position || dimensions) };
    }
    if (Object.keys(transient).length || Object.keys(committed).length) {
      setLive((previous) => {
        const next = { ...previous };
        for (const [id, patch] of Object.entries(transient)) next[id] = { ...next[id], ...patch };
        for (const id of Object.keys(committed)) delete next[id];
        return next;
      });
    }
    if (Object.keys(committed).length) edit((document) => ({
      ...document,
      items: document.items.map((item) => committed[item.id] ? { ...item, ...committed[item.id] } : item),
    }));
  }, [edit]);

  const onEdgesChange = useCallback((changes) => {
    const selections = changes.filter((change) => change.type === "select");
    if (selections.length) setSelection((previous) => {
      const links = editSelection(previous.links, selections);
      return links === previous.links ? previous : { ...previous, links };
    });
  }, []);

  const connectionKind = tool === "link" ? "annotation" : "story";

  function connect({ source, target }) {
    if (!validLink(current.current, source, target, connectionKind)) return;
    const link = { id: crypto.randomUUID(), from: source, to: target, kind: connectionKind, label: "" };
    edit((document) => ({ ...document, links: [...document.links, link] }));
    setSelection({ items: [], links: [link.id] });
    showInspector();
  }

  function connectEnd(event, connection) {
    if (tool !== "select" || connection.isValid || connection.toNode || connection.fromNode?.data.item?.type !== "scene") return;
    const point = event.changedTouches?.[0] ?? event;
    const area = surface.current.getBoundingClientRect();
    if (point.clientX < area.left || point.clientX > area.right || point.clientY < area.top || point.clientY > area.bottom) return;
    if (document.elementFromPoint(point.clientX, point.clientY)?.closest(".react-flow__node, .board-inspector, .react-flow__panel")) return;
    const position = flow.screenToFlowPosition({ x: point.clientX, y: point.clientY });
    const item = makeItem("scene", position);
    add(item, { id: crypto.randomUUID(), from: connection.fromNode.id, to: item.id, kind: "story", label: "" });
  }

  function pointInOverlay(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, clientX: event.clientX, clientY: event.clientY };
  }

  function placeStart(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const points = [pointInOverlay(event)];
    gesture.current = { id: event.pointerId, points };
    setDraftPath(points);
  }

  function placeMove(event) {
    if (gesture.current?.id !== event.pointerId) return;
    const next = pointInOverlay(event);
    const points = gesture.current.points;
    if (tool === "stroke") {
      if (points.length >= 4000 || Math.hypot(next.x - points.at(-1).x, next.y - points.at(-1).y) < 1.5) return;
      points.push(next);
    } else points[1] = next;
    setDraftPath([...points]);
  }

  function placeEnd(event) {
    if (gesture.current?.id !== event.pointerId) return;
    const first = gesture.current.points[0];
    const end = pointInOverlay(event);
    const byClick = Math.hypot(end.x - first.x, end.y - first.y) < 5;
    const points = tool === "stroke" ? [...gesture.current.points, end] : [first, end];
    gesture.current = null;
    setDraftPath(null);
    if (tool === "stroke" && byClick && points.length < 3) return;
    add(placementItem(tool, points.map(({ clientX, clientY }) => flow.screenToFlowPosition({ x: clientX, y: clientY })), byClick));
    if (tool !== "stroke") setTool("select");
  }

  function pickImage(id = null) {
    imageTarget.current = id;
    fileInput.current.click();
  }

  async function addImage(file, at, target) {
    if (!file) return;
    setProblem("");
    try {
      const image = await readImage(file);
      if (!mounted.current) return;
      const area = surface.current.getBoundingClientRect();
      const position = flow.screenToFlowPosition(at ?? { x: area.left + area.width / 2, y: area.top + area.height / 2 });
      const item = makeItem("image", position, { fileId: image.id, width: image.width, height: image.height });
      edit((document) => {
        const files = { ...document.files, [image.id]: image.file };
        if (!target) return insertItem({ ...document, files }, item);
        if (!document.items.some((other) => other.id === target)) return document;
        return keepUsedFiles({
          ...document, files,
          items: document.items.map((other) => other.id === target ? { ...other, fileId: image.id } : other),
        });
      });
      if (!target) setSelection({ items: [item.id], links: [] });
      setTool("select");
    } catch (error) { if (mounted.current) setProblem(error.message); }
  }

  async function exportAs(format) {
    setExportMenu(false);
    setProblem("");
    try { await downloadBoard(current.current, active.name, format); }
    catch (error) { setProblem(error.message); }
  }

  const startPreview = () => setPreview({ nodeId: board.startSceneId, history: [] });
  const secondPoint = draftPath?.at(-1);
  const firstPoint = draftPath?.[0];

  return (
    <div className="board-workspace" inert={busy ? "" : undefined}>
      <div className="board-toolbar" role="toolbar" aria-label="캔버스 도구">
        <div className="board-tools">
          {tools.map(([id, label]) => (
            <button type="button" className="board-tool" key={id} aria-pressed={tool === id}
              onClick={() => { setTool(id); setFocusId(null); }}>{label}</button>
          ))}
          <button type="button" className="board-tool" onClick={() => pickImage()}>이미지</button>
          <input ref={fileInput} className="board-image-input" type="file" hidden
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={(event) => {
              const file = event.target.files[0];
              event.target.value = "";
              void addImage(file, null, imageTarget.current);
            }} />
        </div>
        <div className="board-tools board-actions">
          <button type="button" className="board-tool" onClick={() => invokeHistory("undo")} disabled={!canUndo} aria-label="실행 취소">↶</button>
          <button type="button" className="board-tool" onClick={() => invokeHistory("redo")} disabled={!canRedo} aria-label="다시 실행">↷</button>
          <button type="button" className="board-tool" onClick={() => flow.fitView({ padding: 0.16, duration: 120 })}>전체 보기</button>
          <button type="button" className="board-tool" onClick={startPreview} disabled={!board.startSceneId}>스토리 재생</button>
          <div className="board-export">
            <button type="button" className="board-tool" aria-expanded={exportMenu} onClick={() => setExportMenu(!exportMenu)}>내보내기</button>
            {exportMenu && <div className="board-export-menu">
              <button onClick={() => exportAs("png")}>PNG 이미지</button>
              <button onClick={() => exportAs("svg")}>SVG 이미지</button>
              <button onClick={() => exportAs("json")}>MyCanvas 파일</button>
              {active.hasOriginal && <a href={`/api/projects${path}/original`} download>Excalidraw 원본</a>}
            </div>}
          </div>
        </div>
      </div>

      {active.skipped > 0 && (
        <div className="board-notice" role="status">
          원본 요소 {active.skipped}개를 변환하지 못했습니다. 내보내기 메뉴에서 Excalidraw 원본을 받을 수 있습니다.
        </div>
      )}
      {problem && <div className="board-notice error-text" role="alert">{problem}</div>}

      <div className="board-surface" ref={surface}
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDrop={(event) => {
          const file = event.dataTransfer.files[0];
          if (!file) return;
          event.preventDefault();
          void addImage(file, { x: event.clientX, y: event.clientY }, null);
        }}>
        <ReactFlow
          nodes={nodes} edges={edges} nodeTypes={nodeTypes}
          onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
          onConnect={connect} onConnectEnd={connectEnd}
          isValidConnection={({ source, target }) => validLink(current.current, source, target, connectionKind)}
          onNodeDoubleClick={(_event, node) => select(node.data.item)}
          onNodeClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            setFocusId(null);
          }}
          onNodeContextMenu={openComponentMenu}
          onEdgeClick={() => { setFocusId(null); }}
          onPaneClick={() => { setSelection(emptySelection); setFocusId(null); setExportMenu(false); }}
          defaultViewport={board.viewport ?? defaultViewport}
          fitView={Boolean(active.fit)}
          fitViewOptions={{ padding: 0.16, maxZoom: 1 }}
          onMoveEnd={(event, viewport) => {
            if (!event) return;
            edit((document) => ({ ...document, viewport }), false);
          }}
          minZoom={0.1} maxZoom={4}
          nodesConnectable={tool === "select" || tool === "link"}
          nodesDraggable={tool === "select"}
          elementsSelectable={tool === "select" || tool === "link"}
          selectionOnDrag={tool === "select"}
          panOnDrag={tool === "pan" ? true : [1, 2]}
          selectionKeyCode="Shift"
          multiSelectionKeyCode="Shift"
          deleteKeyCode={null}
          zoomOnDoubleClick={false}
          colorMode={colorMode}
        >
          <Background color="var(--board-grid)" gap={23} size={1.1} />
        </ReactFlow>

        {!board.items.length && tool === "select" && (
          <p className="board-empty">장면이나 도형을 선택한 뒤 캔버스를 클릭해 추가하세요.</p>
        )}
        {placementTools.has(tool) && (
          <div className="board-placement" aria-label="캔버스 배치 영역"
            onPointerDown={placeStart} onPointerMove={placeMove} onPointerUp={placeEnd}
            onPointerCancel={() => { gesture.current = null; setDraftPath(null); }}>
            {firstPoint && secondPoint && <svg className="placement-preview" aria-hidden="true">
              {tool === "stroke"
                ? <polyline points={draftPath.map(({ x, y }) => `${x},${y}`).join(" ")} fill="none" stroke="var(--board-text)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                : <rect x={Math.min(firstPoint.x, secondPoint.x)} y={Math.min(firstPoint.y, secondPoint.y)}
                  width={Math.abs(secondPoint.x - firstPoint.x)} height={Math.abs(secondPoint.y - firstPoint.y)}
                  rx={tool === "rect" ? rectangleRadius(Math.abs(secondPoint.x - firstPoint.x), Math.abs(secondPoint.y - firstPoint.y)) : undefined}
                  fill="color-mix(in srgb, var(--board-accent) 12%, transparent)"
                  stroke="var(--board-text)" strokeDasharray="5 4" />}
            </svg>}
          </div>
        )}

        {componentMenu && (
          <ComponentMenu position={componentMenu} close={closeComponentMenu}
            edit={() => select(componentMenu.item)} duplicate={duplicate} remove={removeSelection} />
        )}
        <div className="board-status" role="status">
          <span className={save.error ? "error-text" : ""}>{save.error || save.status}</span>
          {save.conflict ? (
            <>
              <button className="quiet" onClick={() => saveCopy(current.current)}>복구본으로 저장</button>
              <button className="quiet" onClick={() => exportAs("json")}>내 수정본 다운로드</button>
            </>
          ) : save.error && <button className="quiet" onClick={() => save.flush().catch(() => {})}>다시 저장</button>}
        </div>
      </div>

      {inspectorTarget && createPortal(
        <div inert={busy ? "" : undefined}>
          {activeItem || activeLink ? (
            <BoardInspector item={activeItem} link={activeLink} board={board} focusId={focusId}
              updateItem={updateItem} updateLink={updateLink} setStart={(id) => edit((document) => ({ ...document, startSceneId: id }))}
              pickImage={pickImage} remove={removeSelection} close={hideInspector} />
          ) : <p className="board-inspector-empty">캔버스에서 수정할 컴포넌트를 선택하세요.</p>}
        </div>,
        inspectorTarget,
      )}

      {preview && (
        <StoryPreview board={board} nodeId={preview.nodeId} history={preview.history}
          choose={(id) => setPreview((previous) => ({ nodeId: id, history: [...previous.history, previous.nodeId] }))}
          previous={() => setPreview((currentPreview) => ({
            nodeId: currentPreview.history.at(-1) ?? currentPreview.nodeId, history: currentPreview.history.slice(0, -1),
          }))}
          restart={startPreview} close={() => setPreview(null)} />
      )}
    </div>
  );
}
