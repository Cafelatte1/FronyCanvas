import React, { useEffect, useLayoutEffect, useRef } from "react";

// A ⋯ menu opened from `anchor` (its trigger button): fixed under the trigger so a scrolling or clipped
// sidebar cannot cut it off; arrow keys move, Esc and Tab close, a press outside closes.
export function ActionMenu({ anchor, label, items, close }) {
  const menu = useRef(null);
  useLayoutEffect(() => {
    const element = menu.current;
    const box = anchor.getBoundingClientRect();
    element.style.left = `${Math.max(6, Math.min(box.left, window.innerWidth - element.offsetWidth - 6))}px`;
    const below = box.bottom + 4;
    element.style.top = `${below + element.offsetHeight > window.innerHeight - 6 ? Math.max(6, box.top - element.offsetHeight - 4) : below}px`;
    element.querySelector("button").focus({ preventScroll: true });
  }, [anchor]);
  useEffect(() => {
    function dismiss(event) {
      if (!menu.current?.contains(event.target) && !anchor.contains(event.target)) close();
    }
    window.addEventListener("pointerdown", dismiss);
    return () => window.removeEventListener("pointerdown", dismiss);
  }, [anchor, close]);

  function navigate(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      anchor.focus();
      return;
    }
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
    <div className="action-menu" role="menu" aria-label={label} ref={menu} onKeyDown={navigate}>
      {items.map(({ label: text, action, danger }) => (
        <button type="button" role="menuitem" key={text} className={danger ? "error-text" : undefined}
          onClick={() => { close(); action(); }}>{text}</button>
      ))}
    </div>
  );
}
