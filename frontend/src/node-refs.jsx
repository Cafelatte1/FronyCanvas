import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { backlinks, mentionsOf, refIndex, refOf, resolveMention } from "../../shared/node-refs.mjs";
import { t } from "./i18n.js";

// @ref mentions on node cards (FCV-085): shown in colour by what they name, a preview of the named node on hover,
// and Ctrl+click (Cmd+click on a Mac, the same key that adds to a selection) or the preview's 이동 moves there.
// A plain click stays the card's own: mentions fill script lines, so select, drag and click-to-edit keep working.

export const macLike = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
export const moveKey = (event) => macLike ? event.metaKey : event.ctrlKey;

// What mentions on the open canvas resolve against: { index, nodeOf, reveal, srcOf, subscribe, show, hide }. The
// value never changes, its fields read the canvas as it is now, and `subscribe` tells mentions the refs changed, so
// a change redraws only the mentions whose link it changed, not every one on the canvas (FCV-091).
export const RefContext = createContext(null);
// The same, as a ref that never changes, for the body field: subscribing would draw the field again with the card's
// old text on every keystroke, before the flow hands it the new one, and move the caret to the end (FCV-086).
export const RefLiveContext = createContext(null);

export function useRefCanvas(nodes, reveal, srcOf) {
  const [preview, setPreview] = useState(null);
  const closing = useRef(null);
  const index = useMemo(() => refIndex(nodes), [nodes]);
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const now = useRef(null);
  now.current = { index, byId, reveal, srcOf };
  const listeners = useRef(new Set());
  useLayoutEffect(() => { for (const listener of listeners.current) listener(); }, [index]);
  const [value] = useState(() => ({
    get index() { return now.current.index; },
    nodeOf: (id) => now.current.byId.get(id),
    reveal: (id) => now.current.reveal(id),
    srcOf: (file) => now.current.srcOf(file),
    subscribe: (listener) => {
      listeners.current.add(listener);
      return () => listeners.current.delete(listener);
    },
    show: (next) => { clearTimeout(closing.current); setPreview(next); },
    hide: () => { clearTimeout(closing.current); closing.current = setTimeout(() => setPreview(null), 200); },
    hold: () => clearTimeout(closing.current),
    close: () => { clearTimeout(closing.current); setPreview(null); },
  }));
  useEffect(() => () => clearTimeout(closing.current), []);
  const live = useRef(value);
  live.current = value;
  return { value, live, preview };
}

// value index → offset in `source`, each character matched to the next equal one from `from` to `to` (a list or a
// quote drops its markers from the text), or null when the text is not there in order.
function alignText(value, source, from, to) {
  const offsets = new Array(value.length);
  let at = from;
  for (let index = 0; index < value.length; index += 1) {
    while (at < to && source[at] !== value[index]) at += 1;
    if (at >= to) return null;
    offsets[index] = at;
    at += 1;
  }
  return offsets;
}

const at = (start, end) => ({ start: { offset: start }, end: { offset: end } });

// Wraps each mention the shared parser finds in the Markdown source as a `node-ref` element, and the rest of a
// split text in spans, every piece keeping its exact source offsets so a double-click still starts editing where
// it landed (FCV-051). Runs before rehypeSourceOffsets.
export function rehypeMentions() {
  return (tree, file) => {
    const source = String(file.value);
    const found = mentionsOf(source);
    if (!found.length) return;
    function split(text) {
      const start = text.position?.start.offset;
      const end = text.position?.end.offset;
      if (start === undefined || end === undefined) return [text];
      const inside = found.filter((item) => item.start >= start && item.start < end);
      const offsets = inside.length && alignText(text.value, source, start, end);
      if (!offsets) return [text];
      const pieces = [];
      let from = 0;
      const plain = (to) => {
        if (to > from) pieces.push({ type: "element", tagName: "span", properties: {}, children: [{ type: "text", value: text.value.slice(from, to) }], position: at(offsets[from], offsets[to - 1] + 1) });
      };
      for (const item of inside) {
        const name = `@${item.ref}`;
        const index = offsets.indexOf(item.start, from);
        if (index < 0 || text.value.slice(index, index + name.length) !== name) continue;
        plain(index);
        pieces.push({
          type: "element", tagName: "node-ref", properties: { dataRef: item.ref, dataTag: item.tag ?? undefined },
          children: [{ type: "text", value: name }], position: at(offsets[index], offsets[index + name.length - 1] + 1),
        });
        from = index + name.length;
      }
      if (!pieces.length) return [text];
      plain(text.value.length);
      return pieces;
    }
    function visit(node) {
      if (!node.children || (node.type === "element" && ["code", "pre"].includes(node.tagName))) return;
      node.children = node.children.flatMap((child) => {
        if (child.type === "text") return split(child);
        visit(child);
        return [child];
      });
    }
    visit(tree);
  };
}

const stateOf = (ids) => ids.length === 0 ? "broken" : ids.length > 1 ? "duplicate" : "linked";
const subscribeNone = () => () => {};

export function RefMention({ node: _node, children, ...props }) {
  const refs = useContext(RefContext);
  const ref = props["data-ref"];
  const tag = props["data-tag"];
  const offsets = { "data-offset": props["data-offset"], "data-offset-end": props["data-offset-end"] };
  // Drawn again only when what it names changes state, not on every change to the canvas (FCV-091).
  const state = useSyncExternalStore(refs?.subscribe ?? subscribeNone,
    () => refs && stateOf(resolveMention(refs.index, { ref, tag }).ids));
  if (!refs) return <span {...offsets}>{children}</span>;
  return (
    <span {...offsets} className={`node-ref is-${state}`} data-ref={ref}
      onPointerEnter={(event) => refs.show({ ref, tag, rect: event.currentTarget.getBoundingClientRect() })}
      onPointerLeave={refs.hide}
      onClick={(event) => {
        if (!moveKey(event)) return;
        // The card would add itself to the selection on this click; the mention takes it to move instead.
        event.stopPropagation();
        event.preventDefault();
        refs.close();
        const { ids } = resolveMention(refs.index, { ref, tag });
        if (ids.length) refs.reveal(ids[0]);
      }}>
      {children}
    </span>
  );
}

// The named node's picture and title beside a hovered mention, outside the canvas so no card covers it.
export function RefPreview({ preview }) {
  const refs = useContext(RefContext);
  const box = useRef(null);
  const [place, setPlace] = useState(null);
  useLayoutEffect(() => {
    if (!preview || !box.current) return;
    const { height, width } = box.current.getBoundingClientRect();
    const below = preview.rect.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, preview.rect.top - 6 - height) : below;
    setPlace({ top, left: Math.max(8, Math.min(preview.rect.left, window.innerWidth - width - 8)) });
  }, [preview]);
  if (!preview || !refs) return null;
  const { ref, ids } = resolveMention(refs.index, preview);
  const targets = ids.map(refs.nodeOf).filter(Boolean);
  const first = targets[0];
  const src = first && targets.length === 1 && refs.srcOf(first.image);
  const go = (id) => { refs.close(); refs.reveal(id); };
  return createPortal(
    <div className={`ref-preview is-${stateOf(ids)}`} ref={box} role="tooltip" style={place ?? { top: -9999, left: -9999 }}
      onPointerEnter={refs.hold} onPointerLeave={refs.hide}>
      <p className="ref-preview-name">@{ref}</p>
      {targets.length === 0 && <p className="ref-preview-note">{t("ref가 ‘{ref}’인 노드가 없어요", { ref })}</p>}
      {targets.length === 1 && (
        <>
          {src ? <img src={src} alt="" /> : <p className="ref-preview-note">{t("최종 이미지 없음")}</p>}
          <div className="ref-preview-row">
            <strong>{first.title || t("제목 없음")}</strong>
            <button type="button" className="quiet" onClick={() => go(first.id)}>{t("이동")}</button>
          </div>
          <p className="ref-preview-note">{macLike ? t("⌘+클릭으로 바로 이동") : t("Ctrl+클릭으로 바로 이동")}</p>
        </>
      )}
      {targets.length > 1 && (
        <>
          <p className="ref-preview-note">{t("같은 ref가 노드 {count}개에 있어요", { count: targets.length })}</p>
          {targets.map((target) => (
            <div className="ref-preview-row" key={target.id}>
              <span>{target.title || t("제목 없음")}</span>
              <button type="button" className="quiet" onClick={() => go(target.id)}>{t("이동")}</button>
            </div>
          ))}
        </>
      )}
    </div>,
    document.body,
  );
}

// 선택 정보's 쓰이는 곳: the node's ref and every body line naming it, each taking you to that node.
export function RefUses({ board, id, reveal }) {
  const node = board.nodes.find((item) => item.id === id);
  const { ref, bad } = refOf(node);
  const uses = useMemo(() => backlinks(board.nodes).get(id) ?? [], [board.nodes, id]);
  if (!ref && !bad && !uses.length) return null;
  const twins = ref ? (refIndex(board.nodes).get(ref)?.length ?? 1) : 0;
  const lineOf = (use) => board.nodes.find((item) => item.id === use.node)?.body.split("\n")[use.line - 1]?.trim() ?? "";
  const titleOf = (use) => board.nodes.find((item) => item.id === use.node)?.title || t("제목 없음");
  return (
    <section className="inspector-section ref-uses">
      <h3>{t("쓰이는 곳")}</h3>
      {ref && <p className="inspector-note">@{ref}</p>}
      {bad && <p className="inspector-note is-warning">{t("ref ‘{ref}’는 한 단어가 아니라 부를 수 없어요. 글자, 숫자, _만 써 주세요.", { ref: bad })}</p>}
      {twins > 1 && <p className="inspector-note is-warning">{t("같은 ref가 노드 {count}개에 있어요", { count: twins })}</p>}
      {uses.length ? (
        <ul>
          {uses.map((use) => (
            <li key={`${use.node}:${use.line}`}>
              <button type="button" className="ref-use" onClick={() => reveal(use.node)}>
                <strong>{titleOf(use)}</strong>
                <span>{lineOf(use)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : ref && <p className="inspector-note">{t("아직 이 노드를 부르는 곳이 없어요")}</p>}
    </section>
  );
}

// What is being typed as a mention at the caret (FCV-086): { from, query } with `from` the @'s offset, when an @ at
// a line start or after whitespace is followed by letters, digits or _ up to the caret; else null.
export function typedMention(text, caret) {
  const line = text.slice(text.lastIndexOf("\n", caret - 1) + 1, caret);
  const match = line.match(/(?:^|\s)@([\p{L}\p{N}_]*)$/u);
  return match ? { from: caret - match[1].length - 1, query: match[1] } : null;
}

// The canvas's refs for a typed query: names starting with it first, then names holding it, each with its node's title.
export function refSuggestions(refs, query, limit = 8) {
  const wanted = query.toLowerCase();
  const names = [...refs.index.keys()].sort((a, b) => a.localeCompare(b));
  const starting = names.filter((name) => name.toLowerCase().startsWith(wanted));
  const holding = names.filter((name) => !name.toLowerCase().startsWith(wanted) && name.toLowerCase().includes(wanted));
  return [...starting, ...holding].slice(0, limit).map((name) => ({ name, title: refs.nodeOf(refs.index.get(name)[0])?.title ?? "" }));
}

// Where the caret of a textarea is on screen: a hidden copy of the field's text up to the caret, measured, then
// scaled by the canvas zoom the field is drawn at.
function caretPoint(field, position) {
  const style = getComputedStyle(field);
  const mirror = document.createElement("div");
  for (const name of ["boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth",
    "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "fontFamily", "fontSize", "fontWeight", "fontStyle",
    "letterSpacing", "lineHeight", "textTransform", "wordSpacing", "textIndent", "tabSize"]) mirror.style[name] = style[name];
  Object.assign(mirror.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre-wrap", overflowWrap: "break-word", top: "0", left: "-9999px" });
  mirror.textContent = field.value.slice(0, position);
  const marker = document.createElement("span");
  marker.textContent = "​";
  mirror.append(marker);
  document.body.append(mirror);
  const { offsetTop, offsetLeft, offsetHeight } = marker;
  mirror.remove();
  const box = field.getBoundingClientRect();
  const scale = box.width / field.offsetWidth || 1;
  return { x: box.left + (offsetLeft - field.scrollLeft) * scale, y: box.top + (offsetTop - field.scrollTop + offsetHeight) * scale };
}

// Suggests the canvas's refs while an @mention is typed in `field` (a ref to a textarea), and writes the chosen one
// in place of what was typed. Spread `fieldProps` on the textarea and render `list`.
export function useRefSuggest(field, text, write) {
  const live = useContext(RefLiveContext);
  const [open, setOpen] = useState(null);
  const caretTo = useRef(null);
  // The mention just picked or dismissed, so the list does not open again on it until something else is typed.
  const settled = useRef(null);
  const listId = useMemo(() => `ref-suggest-${Math.random().toString(36).slice(2)}`, []);
  useLayoutEffect(() => {
    if (caretTo.current === null || !field.current) return;
    field.current.setSelectionRange(caretTo.current, caretTo.current);
    caretTo.current = null;
  }, [text, field]);

  // Checked a moment after the event, once the card holds the typed text: a state change during the keystroke
  // would draw the field with the card's old text and move the caret to the end.
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  function refresh() {
    clearTimeout(timer.current);
    timer.current = setTimeout(check, 0);
  }
  function check() {
    const element = field.current;
    const refs = live?.current;
    if (!refs || !element || element.selectionStart !== element.selectionEnd) return setOpen(null);
    const typed = typedMention(element.value, element.selectionStart);
    if (typed && settled.current?.from === typed.from && settled.current.query === typed.query) return setOpen(null);
    settled.current = null;
    const items = typed ? refSuggestions(refs, typed.query) : [];
    // The same query keeps the option moved to, since a selection event follows the arrow keys too.
    setOpen((previous) => items.length ? {
      ...typed, caret: element.selectionStart, items, point: caretPoint(element, typed.from),
      active: previous?.from === typed.from && previous.query === typed.query ? previous.active : 0,
    } : null);
  }
  // Hangul is typed through an input method: the last syllable is still being composed when an option is picked.
  const composing = useRef(false);
  const applying = useRef(null);
  useEffect(() => () => clearTimeout(applying.current), []);
  function pick(item) {
    clearTimeout(timer.current);
    setOpen(null);
    if (!composing.current) return apply(item);
    // That syllable is committed first, or the input method would write it again after the name; the name then
    // replaces the mention as it stands once committed.
    field.current.blur();
    field.current.focus({ preventScroll: true });
    // Its own timer: committing fires a change, whose list check must not cancel the pick.
    clearTimeout(applying.current);
    applying.current = setTimeout(() => apply(item), 0);
  }
  function apply(item) {
    const element = field.current;
    const caret = element?.selectionStart;
    const typed = element && typedMention(element.value, caret);
    if (!typed) return;
    caretTo.current = typed.from + 1 + item.name.length;
    settled.current = { from: typed.from, query: item.name };
    write(`${element.value.slice(0, typed.from)}@${item.name}${element.value.slice(caret)}`);
  }
  function onKeyDown(event) {
    // The keys work mid-composition too, so a syllable being composed never has to be finished by hand first.
    if (!open) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      event.preventDefault();
      setOpen({ ...open, active: (open.active + step + open.items.length) % open.items.length });
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      pick(open.items[open.active]);
    } else if (event.key === "Escape") {
      // Closes the list only; the editor leaves this key alone while the list is open.
      event.preventDefault();
      settled.current = { from: open.from, query: open.query };
      setOpen(null);
    }
  }

  const fieldProps = {
    onKeyDown, onSelect: refresh, onBlur: () => setOpen(null),
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: () => { composing.current = false; refresh(); },
    "aria-autocomplete": "list", "aria-expanded": open ? "true" : "false", "aria-controls": open ? listId : undefined,
    "aria-activedescendant": open ? `${listId}-${open.active}` : undefined,
  };
  const list = open && createPortal(
    <ul className="ref-suggest" id={listId} role="listbox" aria-label={t("참조 제안")} style={{ left: open.point.x, top: open.point.y + 4 }}>
      {open.items.map((item, index) => (
        <li key={item.name} id={`${listId}-${index}`} role="option" aria-selected={index === open.active}
          onMouseDown={(event) => { event.preventDefault(); pick(item); }}>
          <strong>@{item.name}</strong>
          {item.title && <span>{item.title}</span>}
        </li>
      ))}
    </ul>,
    document.body,
  );
  return { fieldProps, list, refresh };
}

// A card's row of the pictures its related nodes name (FCV-087): each previews on hover and, like a mention, goes to
// its node on Ctrl+click (Cmd+click on a Mac), a plain click staying the card's.
const stripLimit = 8;
export function RefStrip({ pictures }) {
  const refs = useContext(RefContext);
  if (!pictures?.length) return null;
  const shown = pictures.slice(0, stripLimit);
  return (
    <div className="ref-strip" role="list" aria-label={t("연결된 노드가 부르는 그림")}>
      {shown.map((item) => (
        <span key={item.id} className="ref-strip-item" role="listitem" data-ref={item.ref}
          onPointerEnter={(event) => refs?.show({ ref: item.ref, tag: null, rect: event.currentTarget.getBoundingClientRect() })}
          onPointerLeave={refs?.hide}
          onClick={(event) => {
            if (!refs || !moveKey(event)) return;
            event.stopPropagation();
            event.preventDefault();
            refs.close();
            refs.reveal(item.id);
          }}>
          {item.src ? <img src={item.src} alt={`@${item.ref}`} draggable={false} /> : <span>@{item.ref}</span>}
        </span>
      ))}
      {pictures.length > shown.length && <span className="ref-strip-more">+{pictures.length - shown.length}</span>}
    </div>
  );
}
