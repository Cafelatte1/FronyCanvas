import React, { useEffect, useState } from "react";
import { locale, t } from "./i18n.js";

const shownFor = 4000;

// Says so when a field is full (FCV-114): the browser drops what goes past `maxLength` without a word, which reads as
// a broken key, and a card's own count may be scrolled out of sight. It listens for every field at once and keeps its
// state here, so no field is drawn again in the middle of a keystroke.
export function LimitNotice() {
  const [full, setFull] = useState(null);
  useEffect(() => {
    let timer;
    function check(event) {
      const field = event.target;
      // A syllable being composed may go past the limit and is dropped once done, so its start is what counts.
      const composing = event.type === "compositionstart";
      if (!(field.maxLength > 0) || (!composing && (event.isComposing || !event.inputType.startsWith("insert")))) return;
      // Enter in a one-line field adds nothing.
      if (field.tagName === "INPUT" && event.inputType === "insertLineBreak") return;
      const added = composing ? 1 : (event.data ?? event.dataTransfer?.getData("text/plain"))?.length || 1;
      if (field.value.length - (field.selectionEnd - field.selectionStart) + added <= field.maxLength) return;
      clearTimeout(timer);
      setFull(field.maxLength);
      timer = setTimeout(() => setFull(null), shownFor);
    }
    document.addEventListener("beforeinput", check);
    document.addEventListener("compositionstart", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("beforeinput", check);
      document.removeEventListener("compositionstart", check);
    };
  }, []);
  return full && (
    <div className="limit-notice" role="alert">
      {t("글자 수 한도({max}자)가 차서 더 들어가지 않아요", { max: full.toLocaleString(locale) })}
    </div>
  );
}
