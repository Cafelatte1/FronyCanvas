import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Background, MarkerType, Panel, ReactFlow, ReactFlowProvider, useReactFlow, useStoreApi, useViewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  clipboardText, copyToClipboard, fragmentOrigin, insertComponents, readClipboard, readClipboardText, selectedComponents,
} from "./board-clipboard.js";
import { downloadBoard } from "./board-export.js";
import {
  addEdge, childFrames, connectionBetween, containerBox, groupNodes, imageRefs, placeInContainer,
  outline, releaseFromContainer, removeElements, setEnd, setStart, withFileRefs,
} from "../../shared/board-graph.js";
import {
  containerOf, containerWidth, defaultLinkColor, elementFrame, insertNode, makeContainer, makeNode,
  nodeSize, safeColor, updateElement, withUsedFiles,
} from "./board-model.js";
import { imageSrc, inlineCached, inlineImages, uploadImage, warmImages } from "./image-files.js";
import { colorsFor } from "./palette.js";
import { BoardInspector, SelectionTitle } from "./board-inspector.jsx";
import { FlowOutline } from "./flow-outline.jsx";
import { request, useCanvasSave } from "./storage.js";
import { mergeOnto } from "../../shared/board-merge.js";
import { sourceOffsetAt, textAt } from "./markdown.jsx";
import { isIdleFor, useEditLocks, useOwnerView } from "./live-board.js";
import { ImageCuration, imageStatus } from "./image-curation.jsx";
import { NodeFocus } from "./node-focus.jsx";
import { ContainerCard, NodeCard } from "./board-item.jsx";
import { StoryEdge } from "./board-edge.jsx";
import { edgeRoutes } from "../../shared/edge-route.js";
import { templateFrom } from "../../shared/node-template.mjs";
import { RefContext, RefLiveContext, RefPreview, macLike, useRefCanvas } from "./node-refs.jsx";
import { FindResults, findInBoard, findNeedle, useFindHighlights } from "./board-find.jsx";
import { relatedPictures } from "../../shared/node-refs.mjs";
import { k, t } from "./i18n.js";
import "./board.css";

const emptySelection = { items: [], links: [] };
const defaultViewport = { x: 0, y: 0, zoom: 1 };
// Below this zoom card bodies are hidden (FCV-089).
const farZoom = 0.35;
// A jump to what 찾기 found zooms in to at least this, so its text can be read (FCV-109).
const readableZoom = 0.6;
// Ctrl+F, or Cmd+F on a Mac, where Ctrl+F moves the caret; by its code too, since a Hangul layout names the key ㄹ.
const isFindKey = (event) => (macLike ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
  !event.altKey && !event.shiftKey && (event.key.toLowerCase() === "f" || event.code === "KeyF");

// Whether two values draw the same: equal primitives, or objects and arrays whose keys hold the same again.
function sameDrawn(a, b, depth = 6) {
  if (Object.is(a, b)) return true;
  if (!depth || !a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameDrawn(a[key], b[key], depth - 1));
}

// Hands the flow the very card or connection it had when nothing of it changed (FCV-091). A new object makes the
// flow measure that card again and take its connections down and up, and new objects for all of them redrew every
// card and connection on each keystroke, drag step or selection. `heldDifferently` says when the flow's own copy
// no longer matches, so the element goes over anew.
function useKeptElements(elements, heldDifferently) {
  const kept = useRef(new Map());
  return useMemo(() => {
    const next = new Map();
    const list = elements.map((element) => {
      const before = kept.current.get(element.id);
      const chosen = before && sameDrawn(before, element) && !heldDifferently?.(before) ? before : element;
      next.set(element.id, chosen);
      return chosen;
    });
    kept.current = next;
    return list;
  }, [elements, heldDifferently]);
}
// What each canvas was left with when the owner switched away (FCV-063), by canvas path, for this page's life:
// the view, the selection and, while the canvas is still at the revision it was left at, the undo steps.
const leftOpen = new Map();
const zoomKeys = ["Meta", "Control"];
// Ctrl+click adds to the selection, Cmd+click on a Mac, where Ctrl+click opens the context menu (FCV-056).
const multiSelectKey = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "") ? "Meta" : "Control";
const reloadedNotice = t("다른 곳에서 바뀐 내용을 불러왔어요");
const nodeTypes = { node: NodeCard, container: ContainerCard };
const edgeTypes = { story: StoryEdge };
// Layers (FCV-064), set by hand: container frames under connections, connections under cards, a selected card
// over the others, and the connections of what is selected over everything, so their whole path shows.
const layer = { container: 0, edge: 1, card: 2, selectedCard: 3, relatedEdge: 4, memoCard: 5 };

function editSelection(ids, changes) {
  const selected = new Set(ids);
  for (const change of changes) {
    if (change.selected) selected.add(change.id);
    else selected.delete(change.id);
  }
  return selected.size === ids.length && ids.every((id) => selected.has(id)) ? ids : [...selected];
}

// What kind of element an id names: "node", "container" or "edge".
function kindOf(board, id) {
  if (board.nodes.some((node) => node.id === id)) return "node";
  if (board.containers.some((container) => container.id === id)) return "container";
  return board.edges.some((edge) => edge.id === id) ? "edge" : null;
}

function containerAt(board, point) {
  return board.containers.findLast((container) => {
    const frame = elementFrame(board, container.id);
    return frame && point.x >= frame.x && point.x <= frame.x + frame.width && point.y >= frame.y && point.y <= frame.y + frame.height;
  }) ?? null;
}

// Puts a node where it was dropped, its top-left at `at` (FCV-053). A node in a container stays in it wherever
// it lands, and the container grows around it; it leaves only through 컨테이너에서 빼기. A free node dropped
// with the pointer over a container joins it there.
function dropNode(board, nodeId, at, point) {
  const parent = containerOf(board, nodeId);
  if (parent) return placeInContainer(board, nodeId, parent.id, parent.nodes.indexOf(nodeId), at);
  const target = containerAt(board, point);
  if (target) return placeInContainer(board, nodeId, target.id, target.nodes.length, at);
  return updateElement(board, nodeId, at);
}

// Where a double-click on a node card landed (FCV-051): a place in its title or in its body's Markdown, or null.
function doubleClickedAt(event, node) {
  const markdown = event.target.closest?.(".canvas-markdown");
  if (markdown) return { field: "body", offset: sourceOffsetAt(markdown, event.clientX, event.clientY, node.body) };
  const title = event.target.closest?.(".scene-title");
  if (!title || !node.title) return null;
  const hit = textAt(event.clientX, event.clientY);
  return { field: "title", offset: hit && title.contains(hit.node) ? Math.min(hit.offset, node.title.length) : node.title.length };
}

function useBoardDocument(initial, save, steps) {
  const [board, setBoard] = useState(initial);
  const current = useRef(initial);
  const past = useRef(steps?.past ?? []);
  const future = useRef(steps?.future ?? []);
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

  // Swaps in a form of the same document (stored image refs for inline copies): no history, no save.
  const replace = useCallback((transform) => {
    current.current = transform(current.current);
    setBoard(current.current);
  }, []);

  // Where the view is rides along with the next save but draws nothing, so it is kept out of the rendered board:
  // putting it there redrew every card and connection after each pan or zoom (FCV-090).
  const keepViewport = useCallback((viewport) => {
    current.current = { ...current.current, viewport };
  }, []);

  // Takes in `theirs`, stored elsewhere, under what this tab changed since `base` (FCV-041), and answers
  // { board, changed } or { board: null, conflicts } with the unit keys both sides changed. Undo and redo steps are merged the same way, so an undo never
  // drops what came in; the steps furthest back that no longer merge are dropped.
  const rebase = useCallback((base, theirs) => {
    const merge = mergeOnto(base, theirs);
    const result = merge(current.current);
    if (!result.board) return result;
    const carry = (steps) => {
      const kept = [];
      for (let index = steps.length - 1; index >= 0; index -= 1) {
        const step = merge(steps[index]).board;
        if (!step) break;
        kept.unshift(step);
      }
      return kept;
    };
    past.current = carry(past.current);
    future.current = carry(future.current);
    current.current = result.board;
    setBoard(result.board);
    return result;
  }, []);

  return {
    board, current, edit, history, replace, keepViewport, rebase, past, future, canUndo: past.current.length > 0, canRedo: future.current.length > 0,
  };
}

export function BoardEditor(props) {
  return <ReactFlowProvider><BoardWorkspace {...props} /></ReactFlowProvider>;
}

// The save pill and the zoom control fade once nothing has been done for a while (FCV-105): a mark on the
// workspace element, never React state, so a pointer move redraws nothing. What the pill says changing wakes it.
const restAfter = 3000;
function useResting(element, wakeOn) {
  const timer = useRef(null);
  const wake = useCallback(() => {
    element.current?.removeAttribute("data-resting");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => element.current?.setAttribute("data-resting", ""), restAfter);
  }, [element]);
  useEffect(() => {
    const events = ["pointermove", "pointerdown", "wheel", "keydown"];
    for (const name of events) window.addEventListener(name, wake, { passive: true, capture: true });
    return () => {
      for (const name of events) window.removeEventListener(name, wake, { capture: true });
      clearTimeout(timer.current);
    };
  }, [wake]);
  useEffect(() => wake(), [wake, ...wakeOn]);
}

function ZoomControl() {
  const { zoomIn, zoomOut } = useReactFlow();
  const { zoom } = useViewport();
  return (
    <Panel position="bottom-right" className="board-zoom">
      <button type="button" aria-label={t("축소")} title={t("축소")} onClick={() => zoomOut({ duration: 120 })}>−</button>
      <output aria-live="off">{Math.round(zoom * 100)}%</output>
      <button type="button" aria-label={t("확대")} title={t("확대")} onClick={() => zoomIn({ duration: 120 })}>＋</button>
    </Panel>
  );
}

function ComponentMenu({ position, actions, close }) {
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

  const target = position.target;
  const item = (label, action, { className, hint, kbd, key } = {}) => (
    <button type="button" role="menuitem" className={className} key={key} onClick={() => { close(); action(); }}>
      <span>{label}</span>
      {hint && <span className="menu-hint" aria-hidden="true">{hint}</span>}
      {kbd && <kbd aria-hidden="true">{kbd}</kbd>}
    </button>
  );
  return (
    <div className="board-component-menu" role="menu" aria-label={target ? t("선택 메뉴") : t("캔버스 메뉴")} ref={menu}
      onKeyDown={navigate} onContextMenu={(event) => event.preventDefault()}>
      {target ? <>
        {target.kind !== "container" && item(t("내용 편집"), actions.edit)}
        {target.kind === "node" && item(t("이미지 작업"), actions.images)}
        {target.kind === "node" && item(t("템플릿으로 저장"), actions.saveTemplate)}
        {item(t("복사"), actions.copy, { kbd: "⌘/Ctrl+C" })}
        {item(t("붙여넣기"), actions.paste, { kbd: "⌘/Ctrl+V" })}
        {item(t("복제"), actions.duplicate)}
        {actions.group && item(t("컨테이너로 묶기"), actions.group)}
        {actions.release && item(t("컨테이너에서 빼기"), actions.release)}
        <button type="button" role="menuitem" className="error-text" onClick={actions.remove}>
          <span>{t("삭제")}</span><kbd aria-hidden="true">⌫</kbd>
        </button>
      </> : <>
        {item(t("노드 만들기"), actions.createNode, { className: "menu-create", hint: t("여기에") })}
        {actions.templates.map((template) => item(template.name, template.create, { className: "menu-create", hint: t("템플릿"), key: template.id }))}
        {item(t("컨테이너 만들기"), actions.createContainer, { className: "menu-create", hint: t("여기에") })}
        {item(t("붙여넣기"), actions.paste, { kbd: "⌘/Ctrl+V" })}
      </>}
    </div>
  );
}

// `remote` holds the newest ETag the canvas's event stream reported (FCV-025); when this tab is idle and it
// differs from the last saved revision, `reload` swaps in the stored board by remounting the editor.
function BoardWorkspace({
  active, busy, path, projectPath, register, outlineTarget, toolbarTarget, colorMode, saveCopy, remote, reload, templates, onTemplates,
  detailsOpen, setDetailsOpen, find, findTarget, findControl, openFind,
}) {
  // A save that stored inline images answers with their ids; the editor then drops the inline copies.
  const stored = useRef(null);
  const checkRemote = useRef(() => {});
  const rebaseRemote = useRef(null);
  const save = useCanvasSave(path, active.board, active.etag, useCallback((files) => stored.current?.(files), []),
    useCallback(() => checkRemote.current(), []), useCallback((base, theirs) => rebaseRemote.current(base, theirs), []));
  // Coming back to a canvas finds it as it was left; a reload from a change elsewhere brings its own view.
  const [returning] = useState(() => active.reloaded ? null : leftOpen.get(path) ?? null);
  const { board, current, edit, history, replace, keepViewport, rebase, past: pastSteps, future: futureSteps, canUndo, canRedo } = useBoardDocument(
    active.board, save.onChange, returning?.etag === active.etag ? returning : null);
  stored.current = (files) => replace((document) => withFileRefs(document, files));
  const flow = useReactFlow();
  // A reload keeps what was selected, where it still exists.
  const [selection, setSelection] = useState(() => {
    const kept = active.selection ?? returning?.selection;
    if (!kept) return emptySelection;
    return {
      items: kept.items.filter((id) => kindOf(active.board, id)),
      links: kept.links.filter((id) => kindOf(active.board, id)),
    };
  });
  const [notice, setNotice] = useState(active.reloaded ? reloadedNotice : "");
  const [editingId, setEditingId] = useState(null);
  // 집중 편집 (FCV-103): the node whose title and body cover the canvas area.
  const [focusEditId, setFocusEditId] = useState(null);
  // Focus inside 선택 정보: its one selected element is being edited there (FCV-042).
  const [panelFocus, setPanelFocus] = useState(false);
  const [live, setLive] = useState({});
  const [problem, setProblem] = useState("");
  const [exportMenu, setExportMenu] = useState(false);
  const [componentMenu, setComponentMenu] = useState(null);
  // Image candidates (FCV-024): the node whose view is open, and every node's set for the card line.
  const [curation, setCuration] = useState(null);
  const [curationRefresh, setCurationRefresh] = useState(0);
  const [imageSets, setImageSets] = useState({});
  const closeComponentMenu = useCallback(() => setComponentMenu(null), []);
  const surface = useRef(null);
  const pointer = useRef(null);
  const fileInput = useRef(null);
  const imageTarget = useRef(null);
  const mounted = useRef(true);
  // Positions React Flow reports during a pointer drag, committed once on drop.
  const dragging = useRef(null);
  // The element `focus` centres once the render that selected it (and opened the panel) is laid out.
  const [focusing, setFocusing] = useState(null);
  const finishEditing = useCallback(() => setEditingId(null), []);
  const editStart = useRef(null);
  const clickedLast = useRef(null);
  const pickImage = useCallback((id) => {
    imageTarget.current = id;
    fileInput.current.click();
  }, []);
  const update = useCallback((id, patch) => {
    edit((document) => updateElement(document, id, patch));
  }, [edit]);
  // The nodes whose memo is open (FCV-078), in this tab only: a memo is a note beside the card, not its look.
  const [memos, setMemos] = useState(() => new Set());
  const toggleMemo = useCallback((id) => setMemos((open) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  // Heights measured for nodes an AI asked to fit (FCV-059), sent together a moment after the last one; the
  // server's write then comes back like any change made elsewhere.
  const fits = useRef({ heights: {}, timer: null });
  useEffect(() => () => clearTimeout(fits.current.timer), []);
  const reportFit = useCallback((id, height) => {
    const pending = fits.current;
    pending.heights[id] = height;
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      const heights = pending.heights;
      pending.heights = {};
      request(`${path}/fit`, "PUT", { heights }).catch(() => {});
    }, 150);
  }, [path]);
  // Releases a node beside its container, level with where it was drawn.
  const releaseNode = useCallback((id) => {
    edit((document) => {
      const parent = containerOf(document, id);
      const frame = elementFrame(document, id);
      const box = parent && elementFrame(document, parent.id);
      if (!frame || !box) return document;
      return releaseFromContainer(document, id, { x: box.x + box.width + 40, y: frame.y });
    });
  }, [edit]);
  // 집중 편집 (FCV-103) opens from the card's own toolbar only (FCV-104); stable, since every card holds it.
  const openFocusEdit = useCallback((id) => {
    setEditingId(null);
    setComponentMenu(null);
    setExportMenu(false);
    setSelection({ items: [id], links: [] });
    setFocusEditId(id);
  }, []);
  // The view reads the stored board, so a node made a moment ago is saved first.
  const openImages = useCallback((id) => {
    setEditingId(null);
    setComponentMenu(null);
    save.flush().catch(() => {}).finally(() => { if (mounted.current) setCuration(id); });
  }, [save.flush]);

  useEffect(() => {
    let live = true;
    request(`${path}/images`).then(({ sets }) => { if (live) setImageSets(sets); }).catch(() => {});
    return () => { live = false; };
  }, [path]);

  // Selects one element and centres it in the canvas at the current zoom, or at least `zoom`; the 흐름 outline
  // and 찾기 call it.
  const focus = useCallback((id, { zoom } = {}) => {
    if (!kindOf(current.current, id)) return;
    setEditingId(null);
    setComponentMenu(null);
    setSelection({ items: [id], links: [] });
    setFocusing({ id, zoom });
    // In 집중 편집 a mention's 이동 opens the named node there instead, and anything else leaves the mode.
    setFocusEditId((open) => open && (kindOf(current.current, id) === "node" ? id : null));
  }, [current]);
  // @ref mentions on the cards resolve against these nodes, and their 이동 is `focus` (FCV-085).
  const refSrc = useCallback((file) => imageSrc(board, projectPath, file, { thumb: true }), [board, projectPath]);
  const refCanvas = useRefCanvas(board.nodes, focus, refSrc);
  useLayoutEffect(() => {
    const frame = focusing && elementFrame(current.current, focusing.id);
    if (!frame) return;
    // Measured after the panel has opened, so the centre is the canvas that is left beside it.
    const area = surface.current.getBoundingClientRect();
    const zoom = Math.max(flow.getViewport().zoom, focusing.zoom ?? 0);
    flow.setViewport({
      x: area.width / 2 - (frame.x + frame.width / 2) * zoom, y: area.height / 2 - (frame.y + frame.height / 2) * zoom, zoom,
    }, { duration: 160 });
  }, [focusing, flow, current]);

  // Live reload (FCV-025). The GET decides, not the event: an own save's event can arrive after a later
  // save of ours, so the stored revision is compared again before anything is swapped.
  const workspace = useRef(null);
  const idleState = useRef({});
  idleState.current = { editing: editingId !== null || focusEditId !== null, curating: curation !== null };
  const reloading = useRef(false);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const idle = useCallback(() => isIdleFor(workspace.current, { saving: !save.isIdle(), ...idleState.current }), [save.isIdle]);
  // While a card is being edited or a field has focus, the stored board is merged in instead (FCV-041).
  rebaseRemote.current = (base, theirs) => {
    const merged = rebase(base, theirs);
    if (!merged.board) return merged;
    const exists = (id) => kindOf(merged.board, id);
    setSelection((kept) => kept.items.every(exists) && kept.links.every(exists)
      ? kept : { items: kept.items.filter(exists), links: kept.links.filter(exists) });
    setEditingId((id) => id && exists(id) ? id : null);
    setFocusEditId((id) => id && exists(id) ? id : null);
    setNotice(reloadedNotice);
    return merged;
  };
  checkRemote.current = async () => {
    const seen = remote.current;
    if (reloading.current || !mounted.current || !seen || seen === save.currentRevision()) return;
    if (!idle()) {
      if (save.isIdle()) save.takeRemote();
      return;
    }
    reloading.current = true;
    try {
      const { data, etag } = await request(path, "GET", undefined, { details: true });
      if (!mounted.current) return;
      if (remote.current === seen) remote.current = etag;
      if (etag === save.currentRevision() || !idle()) return;
      reload({ document: data, etag, viewport: flow.getViewport(), selection: selectionRef.current });
    } catch {
      // The next event, or this tab's own save and its 412, tries again.
    } finally {
      reloading.current = false;
    }
  };
  const refreshImages = useRef(null);
  refreshImages.current = ({ node }) => {
    request(`${path}/images/${node}`).then(({ set }) => {
      if (!mounted.current) return;
      setImageSets((previous) => ({ ...previous, [node]: set }));
    }).catch(() => {});
    if (node === curation) setCurationRefresh((count) => count + 1);
  };
  // A renamed image (FCV-099) shows its name only in the image view, which loads it again.
  const refreshFile = useRef(null);
  refreshFile.current = () => { if (curation) setCurationRefresh((count) => count + 1); };
  useEffect(() => { void checkRemote.current(); }, [editingId, curation, focusEditId]);
  // A field removed while focused fires no blur in every browser, so focus is read again on each new selection.
  const panel = useRef(null);
  useEffect(() => { setPanelFocus(Boolean(panel.current?.contains(document.activeElement))); }, [selection, detailsOpen, focusEditId]);
  const panelTarget = selection.items.length + selection.links.length === 1 ? [...selection.items, ...selection.links] : [];
  const editTarget = focusEditId ? [focusEditId] : editingId ? [editingId] : panelFocus ? panelTarget : [];
  // What was just edited stays locked until its last change is saved, or an AI write landing in that moment
  // would meet the owner's pending save as a conflict (FCV-045); leaving editing saves at once.
  const lastTarget = useRef([]);
  if (editTarget.length) lastTarget.current = editTarget;
  const unsaved = save.status !== k("저장됨");
  useEditLocks(path, editTarget.length ? editTarget : unsaved ? lastTarget.current : [], unsaved);
  // The canvas area in sight: the surface less the details panel where it lies over it on a narrow screen.
  const viewChanged = useOwnerView(path, () => {
    const box = surface.current?.getBoundingClientRect();
    if (!box?.width || !box.height) return null;
    const side = panel.current?.getBoundingClientRect();
    const right = side?.width && side.left > box.left && side.left < box.right ? side.left : box.right;
    const from = flow.screenToFlowPosition({ x: box.left, y: box.top });
    const to = flow.screenToFlowPosition({ x: right, y: box.bottom });
    return { x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y };
  });
  // Every pan and zoom, by wheel too, which fires no onMove; read from the store so the editor does not re-render.
  const flowStore = useStoreApi();
  useEffect(() => flowStore.subscribe((state, previous) => {
    if (state.transform !== previous.transform) viewChanged();
  }), [flowStore, viewChanged]);
  // While a zoom runs, by wheel, pinch, the buttons or a fit, the canvas keeps the picture it drew and scales it,
  // and draws itself again 200 ms after the last step: each step would otherwise draw every body again in the
  // sketch font, which dropped a fifth of the frames on a 90-node canvas (FCV-088). Panning draws nothing again.
  useEffect(() => {
    let timer;
    const unsubscribe = flowStore.subscribe((state, previous) => {
      if (state.transform[2] === previous.transform[2]) return;
      const viewport = surface.current?.querySelector(".react-flow__viewport");
      if (!viewport) return;
      viewport.style.willChange = "transform";
      clearTimeout(timer);
      timer = setTimeout(() => { viewport.style.willChange = ""; }, 200);
    });
    return () => { clearTimeout(timer); unsubscribe(); };
  }, [flowStore]);
  // Below 35% a body's text is a few pixels high and nobody reads it, yet drawing it is most of what a zoomed-out
  // canvas costs: card bodies and picture rows are then hidden, keeping their place, so heights and connections
  // stay put (FCV-089). An attribute set here, not state, so crossing the line renders nothing. Zooming in, they
  // come back once the zoom stops, with the drawing that happens then anyway, not halfway through it.
  useEffect(() => {
    let timer;
    surface.current?.toggleAttribute("data-far", flowStore.getState().transform[2] < farZoom);
    const unsubscribe = flowStore.subscribe((state, previous) => {
      const zoom = state.transform[2];
      if (zoom === previous.transform[2]) return;
      clearTimeout(timer);
      if (zoom < farZoom) surface.current?.toggleAttribute("data-far", true);
      else timer = setTimeout(() => surface.current?.toggleAttribute("data-far", false), 200);
    });
    return () => { clearTimeout(timer); unsubscribe(); };
  }, [flowStore]);
  // Leaving keeps what coming back should find (FCV-063); the editor has saved by then.
  const leaving = useRef(null);
  leaving.current = () => {
    const [x, y, zoom] = flowStore.getState().transform;
    leftOpen.set(path, {
      // Undo steps only on top of what was saved: a change that never saved would leave them on another board.
      viewport: { x, y, zoom }, selection: selectionRef.current, etag: unsaved ? null : save.currentRevision(),
      past: pastSteps.current, future: futureSteps.current,
    });
  };
  useEffect(() => () => leaving.current(), []);
  const editing = editTarget.length > 0;
  useEffect(() => {
    if (!editing) save.flush().catch(() => {});
  }, [editing, save.flush]);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => { if (save.status !== k("저장됨")) setNotice(""); }, [save.status]);
  useResting(workspace, [save.status, save.error, notice]);

  useLayoutEffect(() => {
    register({
      flush: save.flush, focus, check: () => checkRemote.current(), images: (event) => refreshImages.current(event),
      file: () => refreshFile.current(),
    });
    return () => register(null);
  }, [register, save.flush, focus]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const selectedCount = selection.items.length + selection.links.length;
  const activeId = selectedCount === 1 ? selection.items[0] ?? selection.links[0] : null;
  const activeKind = activeId ? kindOf(board, activeId) : null;
  // Something 선택 정보 can show: one element that exists, or several.
  const shown = selectedCount > 0 && (!activeId || Boolean(activeKind));
  const focused = focusEditId ? board.nodes.find((node) => node.id === focusEditId) : null;
  // A node undone away under the mode ends it, or the canvas would stay without its keys and the lock held.
  useEffect(() => { if (focusEditId && !focused) setFocusEditId(null); }, [focusEditId, focused]);

  const nodes = useMemo(() => {
    const dark = colorMode === "dark";
    const view = (id, base) => ({ ...base, ...live[id] });
    // A container is drawn as the frame around its nodes, and each node from that frame's top-left (FCV-053).
    // While a node is dragged or resized its container keeps its frame; the drop sizes it again.
    const containers = board.containers.map((container) => {
      const layout = board.layout[container.id] ?? {};
      const box = containerBox(board, container);
      const at = view(container.id, { x: (layout.x ?? 0) + box.x, y: (layout.y ?? 0) + box.y, width: box.width });
      return {
        id: container.id, type: "container", zIndex: layer.container,
        position: { x: at.x, y: at.y }, width: at.width, height: box.height,
        selected: selection.items.includes(container.id),
        ariaLabel: container.title || t("컨테이너"),
        data: { kind: "container", container, look: layout, dark },
      };
    });
    // The pictures each node's related nodes name, as a row on its card (FCV-087).
    const pictures = relatedPictures(board.nodes, board.edges);
    const nodeById = new Map(board.nodes.map((node) => [node.id, node]));
    const cards = board.nodes.map((node) => {
      const parent = containerOf(board, node.id);
      const layout = board.layout[node.id] ?? {};
      const editing = node.id === editingId;
      let base;
      if (parent) {
        const frame = childFrames(board, parent)[parent.nodes.indexOf(node.id)];
        const box = containerBox(board, parent);
        base = { ...frame, x: frame.x - box.x, y: frame.y - box.y };
      } else {
        base = { x: layout.x ?? 0, y: layout.y ?? 0, width: layout.width ?? nodeSize[0], height: layout.height ?? nodeSize[1] };
      }
      const at = view(node.id, base);
      return {
        id: node.id, type: "node", ...(parent && { parentId: parent.id }),
        // An open memo reaches past the card, so the card goes over everything, its own connections included.
        zIndex: memos.has(node.id) ? layer.memoCard : selection.items.includes(node.id) ? layer.selectedCard : layer.card,
        position: { x: at.x, y: at.y }, width: at.width, height: at.height,
        selected: selection.items.includes(node.id), draggable: !editing,
        ariaLabel: node.title || t("노드"),
        data: {
          kind: "node", node, look: { ...layout, width: at.width, height: at.height },
          src: imageSrc(board, projectPath, node.image, { thumb: true }),
          dark, editing, editAt: editing ? editStart.current : null, update, finish: finishEditing, pickImage, openImages,
          focusEdit: openFocusEdit,
          // Only a selected card reads it: on every card, selecting anything would redraw them all.
          alone: selection.items.length === 1 && !selection.links.length && selection.items[0] === node.id,
          imageStatus: imageStatus(imageSets[node.id]), release: parent ? releaseNode : undefined, reportFit,
          memoOpen: memos.has(node.id), toggleMemo,
          pictures: (pictures.get(node.id) ?? []).map(({ ref, id }) => ({
            ref, id, title: nodeById.get(id).title, src: imageSrc(board, projectPath, nodeById.get(id).image, { thumb: true }),
          })),
        },
      };
    });
    return [...containers, ...cards];
  }, [board, live, selection.items, selection.links.length, colorMode, editingId, update, finishEditing, pickImage, openImages, openFocusEdit, releaseNode, reportFit, imageSets, projectPath, memos, toggleMemo]);

  // Fetch the selection's stored images ahead, so a copy can put them inline at once.
  useEffect(() => {
    const fragment = selectedComponents(current.current, selection.items);
    if (fragment) warmImages(projectPath, imageRefs(fragment)).catch(() => {});
  }, [selection.items, projectPath, current]);

  const edges = useMemo(() => {
    const colors = colorsFor(colorMode);
    // Every frame as drawn now, a drag in progress included: `live` holds a free element's canvas position and a
    // contained node's place in its container's frame.
    const frames = new Map();
    const frameOf = (id) => {
      if (frames.has(id)) return frames.get(id);
      const stored = elementFrame(board, id);
      let frame = null;
      if (stored && stored.x !== null) {
        const parent = containerOf(board, id);
        const box = parent && elementFrame(board, parent.id);
        const boxNow = parent && frameOf(parent.id);
        const moved = live[id] ?? {};
        frame = parent && box && boxNow
          ? { ...stored, ...moved, x: boxNow.x + (moved.x ?? stored.x - box.x), y: boxNow.y + (moved.y ?? stored.y - box.y) }
          : { ...stored, ...moved };
      }
      frames.set(id, frame);
      return frame;
    };
    const routes = edgeRoutes(board, frameOf);
    return board.edges.map((edge) => {
      const selected = selection.links.includes(edge.id);
      const related = selected || selection.items.includes(edge.from) || selection.items.includes(edge.to);
      // An edge's own colour wins; default-coloured edges turn accent while selected.
      const color = safeColor(board.layout[edge.id]?.color, selected ? colors.accent : defaultLinkColor(colorMode));
      const undirected = edge.directed === false;
      return {
        id: edge.id, source: edge.from, target: edge.to, sourceHandle: "out", targetHandle: "in",
        type: "story", data: { route: routes.get(edge.id) }, zIndex: related ? layer.relatedEdge : layer.edge,
        ariaLabel: edge.title || t("연결"), interactionWidth: 22,
        ...(!undirected && { markerEnd: { type: MarkerType.Arrow, color, width: 16, height: 16, strokeWidth: 1.6 } }),
        label: edge.title, labelBgPadding: [8, 3], labelBgBorderRadius: 6,
        style: { stroke: color, strokeWidth: 2, strokeDasharray: "6 5" },
        selected, className: `board-edge story${undirected ? " undirected" : ""}${related ? " is-related" : ""}`,
      };
    });
  }, [board, live, selection.items, selection.links, colorMode]);
  // The flow writes its own selection into the nodes it holds before the editor settles on one (Shift+click picks
  // another, FCV-056), so a node it holds as selected differently goes over anew.
  const selectedDifferently = useCallback((node) => !!flowStore.getState().nodeLookup.get(node.id)?.selected !== !!node.selected, [flowStore]);
  const drawnNodes = useKeptElements(nodes, selectedDifferently);
  const drawnEdges = useKeptElements(edges);

  function selectOne(id) {
    setSelection({ items: [id], links: [] });
    finishEditing();
  }

  // `at` is where a double-click landed, { field, offset }, so editing starts there (FCV-051).
  function editContent(id, at = null) {
    setSelection({ items: [id], links: [] });
    editStart.current = at;
    if (kindOf(current.current, id) === "node") setEditingId(id);
    else selectOne(id);
  }

  // Adds a node at a flow position, inside the container under it when there is one; `look` is the size and
  // style a template gives it.
  function addNode(node, at, transform = (document) => document, look = {}) {
    edit((document) => {
      let next = insertNode(transform(document), node, { ...look, x: at.x, y: at.y });
      const target = containerAt(document, at);
      if (target) next = placeInContainer(next, node.id, target.id, target.nodes.length, at);
      return next;
    });
    editContent(node.id);
  }

  function removeSelection() {
    if (!selection.items.length && !selection.links.length) return;
    edit((document) => removeElements(document, [...selection.items, ...selection.links]));
    setSelection(emptySelection);
    finishEditing();
    closeComponentMenu();
  }

  function invokeHistory(direction) {
    history(direction);
    setSelection(emptySelection);
    finishEditing();
    setLive({});
  }

  function duplicate() {
    const components = selectedComponents(current.current, selection.items);
    if (components) insertCopy(components, { x: 25, y: 25 });
  }

  function insertCopy(components, offset) {
    try {
      const inserted = insertComponents(current.current, components, offset);
      edit(() => inserted.board);
      setSelection(inserted.selection);
      finishEditing();
    } catch (error) {
      setProblem(error.message);
    }
  }

  function pasteComponents(components, screenPoint) {
    if (!components || !(components.nodes.length || components.containers.length)) return;
    const bounds = surface.current.getBoundingClientRect();
    const point = screenPoint ?? pointer.current;
    const position = flow.screenToFlowPosition(point
      ? { x: point.x + 12, y: point.y + 12 }
      : { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
    const origin = fragmentOrigin(components);
    insertCopy(components, { x: position.x - origin.x, y: position.y - origin.y });
  }

  async function copyFromMenu() {
    const components = selectedComponents(current.current, selection.items);
    if (!components) return;
    await warmImages(projectPath, imageRefs(components)).catch(() => {});
    void copyToClipboard(inlineCached(components, projectPath));
  }

  async function pasteFromMenu(position) {
    const components = await readClipboard();
    if (mounted.current) pasteComponents(components, position);
  }

  function groupSelection() {
    const ids = selection.items.filter((id) => kindOf(current.current, id) === "node");
    const container = makeContainer();
    edit((document) => {
      const grouped = groupNodes(document, ids, container);
      if (grouped === document) return document;
      return grouped.layout[container.id] ? grouped : { ...grouped, layout: { ...grouped.layout, [container.id]: { x: 0, y: 0 } } };
    });
    setSelection({ items: [container.id], links: [] });
  }


  function openPasteMenu(event) {
    event.preventDefault();
    finishEditing();
    setExportMenu(false);
    setComponentMenu({ x: event.clientX, y: event.clientY });
  }

  function openComponentMenu(event, node) {
    event.preventDefault();
    const items = selection.items.includes(node.id) ? selection.items : [node.id];
    setSelection({ items, links: [] });
    finishEditing();
    setExportMenu(false);
    const document = current.current;
    setComponentMenu({
      x: event.clientX, y: event.clientY,
      target: { id: node.id, kind: node.data.kind },
      canGroup: items.filter((id) => kindOf(document, id) === "node").length >= 2,
      canRelease: node.data.kind === "node" && Boolean(containerOf(document, node.id)),
    });
  }

  useEffect(() => {
    function keyboard(event) {
      // The image view handles its own keys; with it open nothing reaches the canvas behind.
      if (busy || curation) return;
      // 찾기 opens from anywhere on the canvas page, a card being written or 집중 편집 included, mid-syllable too
      // (FCV-109); its panel takes its own keys, Escape first.
      if (openFind && isFindKey(event)) {
        event.preventDefault();
        openFind();
        return;
      }
      if (event.isComposing || event.target.closest?.("[data-find-panel],dialog,[role=dialog]")) return;
      // An open @ref list takes Escape for itself, leaving the card in editing (FCV-086).
      if (event.key === "Escape" && event.target.getAttribute?.("aria-expanded") === "true") return;
      if (event.key === "Escape") {
        if (componentMenu) closeComponentMenu();
        else if (editingId) finishEditing();
        else if (exportMenu) setExportMenu(false);
        else if (focusEditId) setFocusEditId(null);
        // The panel closes with the selection, unless the key belongs to a text field or a menu.
        else if (selectedCount && !event.target.closest?.("input,textarea,select,[contenteditable],[role=menu]")) {
          setSelection(emptySelection);
        }
        return;
      }
      if (event.target.closest?.("input,textarea,select,[contenteditable]")) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && (key === "z" || key === "y")) {
        event.preventDefault();
        invokeHistory(key === "y" || event.shiftKey ? "redo" : "undo");
      } else if (focusEditId) {
        // In 집중 편집 the canvas behind takes undo and redo only.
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

  useEffect(() => {
    function handlesComponents(event) {
      return !event.defaultPrevented && !busy && !curation && !focusEditId && event.clipboardData &&
        !event.target.closest?.("input,textarea,select,[contenteditable],[role=dialog]");
    }

    function copy(event) {
      if (!handlesComponents(event) || window.getSelection()?.toString()) return;
      const components = selectedComponents(current.current, selection.items);
      if (!components) return;
      event.clipboardData.setData("text/plain", clipboardText(inlineCached(components, projectPath)));
      event.preventDefault();
    }

    function paste(event) {
      if (!handlesComponents(event)) return;
      const components = readClipboardText(event.clipboardData.getData("text/plain"));
      if (!components) return;
      event.preventDefault();
      pasteComponents(components);
    }

    window.addEventListener("copy", copy);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("copy", copy);
      window.removeEventListener("paste", paste);
    };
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
      if (position && dragging.current) {
        // A pointer drag: keep the latest position; onNodeDragStop commits it.
        dragging.current[change.id] = position;
        transient[change.id] = position;
        continue;
      }
      const target = (position ? change.dragging : change.resizing) ? transient : committed;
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
    // A resized node in a container reports its place from the container's frame; the board takes canvas pixels.
    if (Object.keys(committed).length) edit((document) => Object.entries(committed).reduce((next, [id, patch]) => {
      const parent = patch.x !== undefined && containerOf(document, id);
      const box = parent && elementFrame(document, parent.id);
      return updateElement(next, id, box ? { ...patch, x: box.x + patch.x, y: box.y + patch.y } : patch);
    }, document));
  }, [edit]);

  function startDrag() {
    dragging.current = {};
  }

  function finishDrag(event, primary, dragged) {
    const positions = dragging.current ?? {};
    dragging.current = null;
    setLive((previous) => {
      const next = { ...previous };
      for (const id of Object.keys(positions)) delete next[id];
      return next;
    });
    if (!Object.keys(positions).length) return;
    const source = event.changedTouches?.[0] ?? event;
    const pointerAt = flow.screenToFlowPosition({ x: source.clientX, y: source.clientY });
    const ids = new Set(dragged.map(({ id }) => id));
    edit((document) => {
      let next = document;
      for (const { id } of dragged) {
        const position = positions[id];
        const kind = kindOf(document, id);
        if (!position || !kind) continue;
        if (kind !== "node") {
          next = updateElement(next, id, { x: position.x, y: position.y });
          continue;
        }
        const parent = containerOf(document, id);
        if (parent && ids.has(parent.id)) continue;
        const box = parent && elementFrame(document, parent.id);
        const at = box ? { x: box.x + position.x, y: box.y + position.y } : position;
        const frame = elementFrame(document, id);
        const point = id === primary.id ? pointerAt : { x: at.x + frame.width / 2, y: at.y + frame.height / 2 };
        next = dropNode(next, id, at, point);
      }
      return next;
    });
  }

  const onEdgesChange = useCallback((changes) => {
    const selections = changes.filter((change) => change.type === "select");
    if (selections.length) setSelection((previous) => {
      const links = editSelection(previous.links, selections);
      return links === previous.links ? previous : { ...previous, links };
    });
  }, []);

  function connect({ source, target }) {
    const before = current.current;
    const after = addEdge(before, { from: source, to: target });
    if (after === before) return;
    edit(() => after);
    setSelection({ items: [], links: [after.edges.at(-1).id] });
  }

  function connectEnd(event, connection) {
    const fromKind = connection.fromNode?.data.kind;
    if (connection.isValid || connection.toNode || fromKind !== "node") return;
    const point = event.changedTouches?.[0] ?? event;
    const area = surface.current.getBoundingClientRect();
    if (point.clientX < area.left || point.clientX > area.right || point.clientY < area.top || point.clientY > area.bottom) return;
    if (document.elementFromPoint(point.clientX, point.clientY)?.closest(".react-flow__node, .selection-panel, .react-flow__panel")) return;
    const node = makeNode();
    addNode(node, flow.screenToFlowPosition({ x: point.clientX, y: point.clientY }));
    edit((document) => addEdge(document, { from: connection.fromNode.id, to: node.id }), false);
  }

  function createNode(point) {
    addNode(makeNode(), flow.screenToFlowPosition(point));
  }

  // A node from a node template (FCV-077): its content, size and look, where the menu was opened.
  function createFromTemplate(template, point) {
    const { title, type, body, props, layout } = template;
    const node = makeNode({ title, body, props: props.map((prop) => ({ ...prop })), ...(type !== undefined && { type }) });
    addNode(node, flow.screenToFlowPosition(point), undefined, layout);
  }

  async function saveAsTemplate(id) {
    const document = current.current;
    const node = document.nodes.find((item) => item.id === id);
    if (!node) return;
    setProblem("");
    try {
      const template = templateFrom(node, document.layout[id], node.title.trim() || t("새 템플릿"));
      const result = await request(`${projectPath}/templates`, "POST", template);
      if (!mounted.current) return;
      onTemplates(result.templates);
      setNotice(result.replaced ? t("템플릿 ‘{name}’을 새 내용으로 바꿨어요", { name: template.name })
        : t("템플릿 ‘{name}’을 저장했어요", { name: template.name }));
    } catch (error) { if (mounted.current) setProblem(error.message); }
  }

  function createContainer(point) {
    const container = makeContainer();
    const at = flow.screenToFlowPosition(point);
    edit((document) => ({
      ...document,
      containers: [...document.containers, container],
      layout: { ...document.layout, [container.id]: { x: at.x, y: at.y, width: containerWidth } },
    }));
    selectOne(container.id);
  }

  function createNodeInView() {
    const area = surface.current.getBoundingClientRect();
    const [width, height] = nodeSize;
    const centre = flow.screenToFlowPosition({ x: area.left + area.width / 2, y: area.top + area.height / 2 });
    addNode(makeNode(), { x: centre.x - width / 2, y: centre.y - height / 2 });
  }

  function nodeAt(point) {
    const id = document.elementFromPoint(point.x, point.y)?.closest(".react-flow__node")?.dataset.id;
    return kindOf(current.current, id) === "node" ? id : null;
  }

  async function addImage(file, at, target) {
    if (!file) return;
    setProblem("");
    try {
      const id = await uploadImage(projectPath, file);
      if (!mounted.current) return;
      if (!target) {
        addNode(makeNode({ image: id }), flow.screenToFlowPosition(at));
        return;
      }
      edit((document) => kindOf(document, target) === "node"
        ? withUsedFiles(updateElement(document, target, { image: id })) : document);
    } catch (error) { if (mounted.current) setProblem(error.message); }
  }

  async function exportAs(format) {
    setExportMenu(false);
    setProblem("");
    try { await downloadBoard(await inlineImages(current.current, projectPath), active.name, format); }
    catch (error) { setProblem(error.message); }
  }

  const units = useMemo(() => outline(board), [board]);
  // 찾기 (FCV-109): the query lives in main.jsx, so a remount on a remote change keeps it; which element is
  // current is this editor's, by id, so an edit that reorders the list keeps it.
  const needle = findNeedle(find);
  const hits = useMemo(() => findInBoard(board, units, needle), [board, units, needle]);
  const [findCurrent, setFindCurrent] = useState(null);
  useEffect(() => setFindCurrent(null), [needle]);
  const findScroll = useRef(null);
  // Going to what was found leaves 집중 편집 for the canvas, where it is, ends card editing (`focus`) so the
  // text is drawn and painted, and opens the memo that holds it.
  function jumpToFound(index) {
    const hit = hits[index];
    if (!hit) return;
    setFindCurrent(hit.id);
    focus(hit.id, { zoom: readableZoom });
    setFocusEditId(null);
    if (hit.fields.has("memo") && !memos.has(hit.id)) toggleMemo(hit.id);
    findScroll.current = { id: hit.id, field: ["body", "memo"].find((field) => hit.fields.has(field)) };
  }
  function stepFound(direction) {
    if (!hits.length) return;
    const at = hits.findIndex((hit) => hit.id === findCurrent);
    jumpToFound(at < 0 ? (direction > 0 ? 0 : hits.length - 1) : (at + direction + hits.length) % hits.length);
  }
  useEffect(() => {
    if (!findControl) return undefined;
    findControl.current = { step: stepFound };
    return () => { findControl.current = null; };
  });
  useFindHighlights({ root: workspace, surface, hits, needle, currentId: findCurrent, focusEditId, scrollTo: findScroll });
  const empty = !board.nodes.length && !board.containers.length;
  const menuActions = componentMenu && (componentMenu.target ? {
    edit: () => editContent(componentMenu.target.id),
    images: () => openImages(componentMenu.target.id),
    saveTemplate: () => saveAsTemplate(componentMenu.target.id),
    copy: copyFromMenu,
    paste: () => pasteFromMenu(componentMenu),
    duplicate,
    group: componentMenu.canGroup ? groupSelection : null,
    release: componentMenu.canRelease ? () => releaseNode(componentMenu.target.id) : null,
    remove: removeSelection,
  } : {
    createNode: () => createNode(componentMenu),
    templates: templates.map((template) => ({ id: template.id, name: template.name, create: () => createFromTemplate(template, componentMenu) })),
    createContainer: () => createContainer(componentMenu),
    paste: () => pasteFromMenu(componentMenu),
  });

  return (
    <RefContext.Provider value={refCanvas.value}>
    <RefLiveContext.Provider value={refCanvas.live}>
    <div className="board-workspace" inert={busy ? "" : undefined} ref={workspace}
      onBlur={() => setTimeout(() => { void checkRemote.current(); })}>
      <input ref={fileInput} className="board-image-input" type="file" hidden
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={(event) => {
          const file = event.target.files[0];
          event.target.value = "";
          void addImage(file, null, imageTarget.current);
        }} />
      {toolbarTarget && createPortal(
        <div className="board-toolbar" role="toolbar" aria-label={t("캔버스 도구")} inert={busy ? "" : undefined}>
          <button type="button" className="board-tool icon-tool" onClick={() => invokeHistory("undo")} disabled={!canUndo} aria-label={t("실행 취소")} title={t("실행 취소")}>↶</button>
          <button type="button" className="board-tool icon-tool" onClick={() => invokeHistory("redo")} disabled={!canRedo} aria-label={t("다시 실행")} title={t("다시 실행")}>↷</button>
          <button type="button" className="board-tool" onClick={() => flow.fitView({ padding: 0.16, duration: 120 })}>{t("전체 보기")}</button>
          <div className="board-export">
            <button type="button" className="board-tool" aria-expanded={exportMenu} onClick={() => setExportMenu(!exportMenu)}>{t("내보내기")}</button>
            {exportMenu && <div className="board-export-menu">
              <button onClick={() => exportAs("png")}>{t("PNG 이미지")}</button>
              <button onClick={() => exportAs("svg")}>{t("SVG 이미지")}</button>
              <button onClick={() => exportAs("json")}>{t("FronyCanvas 파일")}</button>
              {active.hasOriginal && <a href={`/api/projects${path}/original`} download>{t("Excalidraw 원본")}</a>}
            </div>}
          </div>
        </div>,
        toolbarTarget,
      )}

      {active.skipped > 0 && (
        <div className="board-notice" role="status">
          {t("원본 요소 {count}개를 변환하지 못했습니다. 내보내기 메뉴에서 Excalidraw 원본을 받을 수 있습니다.", { count: active.skipped })}
        </div>
      )}
      {problem && <div className="board-notice error-text" role="alert">{t(problem)}</div>}

      <div className={`board-main${focused ? " has-focus" : ""}`}>
      <div className="board-surface" ref={surface}
        onPointerMove={(event) => { pointer.current = { x: event.clientX, y: event.clientY }; }}
        onPointerLeave={() => { pointer.current = null; }}
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDrop={(event) => {
          const file = event.dataTransfer.files[0];
          if (!file) return;
          event.preventDefault();
          const at = { x: event.clientX, y: event.clientY };
          void addImage(file, at, nodeAt(at));
        }}>
        <ReactFlow
          nodes={drawnNodes} edges={drawnEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} zIndexMode="manual"
          proOptions={{ hideAttribution: true }}
          onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
          onNodeDragStart={startDrag} onNodeDragStop={finishDrag}
          onConnect={connect} onConnectEnd={connectEnd} connectionRadius={40}
          isValidConnection={({ source, target }) => addEdge(current.current, { from: source, to: target }) !== current.current}
          onNodeDoubleClick={(event, node) => {
            if (node.data.kind === "node" && event.target.closest?.(".scene-card img, .scene-image-status")) openImages(node.id);
            else editContent(node.id, node.data.kind === "node" ? doubleClickedAt(event, node.data.node) : null);
          }}
          onNodeClick={(event, node) => {
            if (node.id === editingId) return;
            // Shift+click selects what connects the element clicked last, while it is still selected, to this
            // one (FCV-056); a click on a node already in a selection keeps that selection, so the click is
            // remembered rather than read from the selection's order.
            const anchor = selection.items.includes(clickedLast.current) ? clickedLast.current : selection.items.at(-1);
            if (!event.shiftKey) clickedLast.current = node.id;
            else if (anchor && anchor !== node.id) setSelection(connectionBetween(current.current, anchor, node.id));
            event.currentTarget.focus({ preventScroll: true });
            finishEditing();
          }}
          onNodeContextMenu={openComponentMenu}
          onPaneContextMenu={openPasteMenu}
          onEdgeClick={(event, edge) => {
            finishEditing();
            // With the multi-select key the flow adds or drops it; Shift adds it too.
            if (event.metaKey || event.ctrlKey) return;
            if (event.shiftKey) setSelection({ items: selection.items, links: [...new Set([...selection.links, edge.id])] });
            else setSelection({ items: [], links: [edge.id] });
          }}
          onPaneClick={() => { setSelection(emptySelection); finishEditing(); setExportMenu(false); }}
          defaultViewport={returning?.viewport ?? board.viewport ?? defaultViewport}
          // A canvas opens fitted to its content, wherever the work is (FCV-076); coming back to it in this tab,
          // or a reload after an outside write, keeps the view it had.
          fitView={!active.reloaded && !returning}
          fitViewOptions={{ padding: 0.16, maxZoom: 1 }}
          onMoveEnd={(event, viewport) => {
            // A pan or zoom is no revision (FCV-025): the viewport rides along with the next content save.
            if (!event) return;
            keepViewport(viewport);
          }}
          minZoom={0.1} maxZoom={4}
          panOnDrag={[0, 1, 2]}
          panOnScroll
          zoomActivationKeyCode={zoomKeys}
          selectionKeyCode="Shift"
          multiSelectionKeyCode={multiSelectKey}
          deleteKeyCode={null}
          zoomOnDoubleClick={false}
          colorMode={colorMode}
        >
          <Background color="var(--dot)" gap={24} size={1.2} />
          <ZoomControl />
        </ReactFlow>

        {empty && (
          <div className="board-empty">
            <p>{t("빈 곳을 우클릭해 노드를 만드세요.")}</p>
            <button type="button" className="board-tool" onClick={createNodeInView}>{t("노드 만들기")}</button>
          </div>
        )}

        {componentMenu && <ComponentMenu position={componentMenu} close={closeComponentMenu} actions={menuActions} />}
        <div className={`board-status${save.error ? " is-failed" : save.status === k("저장됨") ? notice ? "" : " can-rest" : " is-busy"}`} role="status">
          <span className={save.error ? "error-text" : ""}>{t(save.error) || notice || t(save.status)}</span>
          {save.conflict ? (
            <>
              <button className="quiet" onClick={() => saveCopy(current.current)}>{t("복구본으로 저장")}</button>
              <button className="quiet" onClick={() => exportAs("json")}>{t("내 수정본 다운로드")}</button>
            </>
          ) : save.error && <button className="quiet" onClick={() => save.flush().catch(() => {})}>{t("다시 저장")}</button>}
        </div>
      </div>

      {!focused && !detailsOpen && (
        // 선택 정보 opens and folds only by hand, whatever is selected, and starts folded (FCV-103).
        <button type="button" className="details-handle" aria-label={t("선택 정보 열기")} title={t("선택 정보 열기")}
          aria-expanded={false} onClick={() => setDetailsOpen(true)}>
          <span aria-hidden="true">‹</span>{t("선택 정보")}
        </button>
      )}
      {!focused && detailsOpen && (
        <aside className="selection-panel" aria-label={t("선택 정보")} inert={busy ? "" : undefined} ref={panel}
          onFocus={() => setPanelFocus(true)}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setPanelFocus(false); }}>
          <header className="selection-head">
            {activeKind
              ? <SelectionTitle key={activeId} board={board} id={activeId} kind={activeKind} update={update} />
              : <div className="selection-title"><h2>{shown ? t("{count}개 선택됨", { count: selectedCount }) : t("선택 정보")}</h2></div>}
            <button type="button" className="quiet" aria-label={t("선택 정보 접기")} title={t("선택 정보 접기")} aria-expanded
              onClick={() => setDetailsOpen(false)}>{t("접기")} <span aria-hidden="true">›</span></button>
          </header>
          <div className="selection-body">
            {activeKind ? (
              <BoardInspector key={activeId} id={activeId} kind={activeKind} board={board} colorMode={colorMode}
                update={update}
                images={activeKind === "node" && {
                  src: imageSrc(board, projectPath, board.nodes.find((node) => node.id === activeId).image, { thumb: true }),
                  status: imageStatus(imageSets[activeId]),
                  open: () => openImages(activeId),
                }}
                setStart={(id, on) => edit((document) => setStart(document, on ? id : (document.start === id ? null : document.start)))}
                setEnd={(id, on) => edit((document) => setEnd(document, id, on))}
                reveal={focus}
                remove={removeSelection} />
            ) : !shown ? (
              <p className="selection-empty">{t("노드나 연결을 선택하면 여기에서 고칠 수 있습니다.")}</p>
            ) : (
              <div className="selection-actions">
                {selection.items.filter((id) => kindOf(board, id) === "node").length >= 2 &&
                  <button type="button" className="quiet" onClick={groupSelection}>{t("컨테이너로 묶기")}</button>}
                <button type="button" className="quiet error-text" onClick={removeSelection}>{t("삭제")}</button>
              </div>
            )}
          </div>
        </aside>
      )}
      {focused && <NodeFocus key={focused.id} node={focused} update={update} close={() => setFocusEditId(null)} />}
      </div>

      {findTarget && createPortal(
        <div inert={busy ? "" : undefined}>
          <FindResults needle={needle} hits={hits} currentId={findCurrent} step={stepFound} jump={jumpToFound} />
        </div>,
        findTarget,
      )}

      {outlineTarget && createPortal(
        <div inert={busy ? "" : undefined}>
          <FlowOutline board={board} units={units} projectPath={projectPath} selected={selection.items} focus={focus} />
        </div>,
        outlineTarget,
      )}

      {curation && board.nodes.some((node) => node.id === curation) && (() => {
        const node = board.nodes.find((item) => item.id === curation);
        return (
          <ImageCuration path={path} projectPath={projectPath} node={node} refresh={curationRefresh}
            choose={(id) => edit((document) => withUsedFiles(updateElement(document, node.id, { image: id })))}
            onSet={(set) => setImageSets((previous) => ({ ...previous, [node.id]: set }))}
            close={() => setCuration(null)} />
        );
      })()}

      <RefPreview preview={refCanvas.preview} />
    </div>
    </RefLiveContext.Provider>
    </RefContext.Provider>
  );
}
