import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { request } from "./storage.js";
import { convertExcalidraw } from "./board-import.js";
import { BoardEditor } from "./board-editor.jsx";
import { loadBoard } from "./board-model.js";
import { MarkdownText } from "./markdown.jsx";
import { ProjectTemplates } from "./project-templates.jsx";
import { cardFontCss } from "./card-fonts.js";
import { LimitNotice } from "./limit-notice.jsx";
import { downloadProject, exampleProject, exampleProjectEnglish } from "./project-files.js";
import { ActionMenu } from "./action-menu.jsx";
import { HistoryDialog } from "./history-dialog.jsx";
import { useEditLocks, useLiveBoard } from "./live-board.js";
import { installClientLog } from "./client-log.js";
import { k, language, locale, setLanguage, t } from "./i18n.js";
import { readTextLimits, saveTextLimits, TextLimits } from "./text-limits.js";
import { textLimitRange, textLimits } from "../../shared/board-graph.js";
import "./style.css";

const themeOptions = [
  ["system", t("시스템 따르기")],
  ["light", t("밝은 모드")],
  ["dark", t("다크 모드")],
];

// Each language is named in its own words, whichever language the interface is in.
const languageOptions = [
  ["en", "English"],
  ["ko", "한국어"], // on the allowlist in test/i18n.test.mjs
];

// One limit, kept when the field is left or Enter is pressed; a number out of range moves to the nearest one allowed.
function LimitField({ label, value, save }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  async function commit() {
    const typed = Math.round(Number(draft));
    const next = draft.trim() && Number.isFinite(typed) ? Math.min(textLimitRange.max, Math.max(textLimitRange.min, typed)) : value;
    setDraft(String(next));
    if (next !== value && !(await save(next))) setDraft(String(value));
  }
  return (
    <label className="settings-limit">
      {label}
      <input type="number" min={textLimitRange.min} max={textLimitRange.max} step={500} value={draft}
        onChange={(event) => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
    </label>
  );
}

function SettingsModal({ theme, setTheme, changeLanguage, limits, changeLimits, close: closeModal }) {
  const modal = useRef(null);
  const [problem, setProblem] = useState("");
  // Leaving the field first keeps a limit still being typed.
  const close = useCallback(() => {
    document.activeElement?.blur();
    closeModal();
  }, [closeModal]);
  async function saveLimit(change) {
    const saved = await changeLimits({ ...limits, ...change });
    setProblem(saved ? "" : k("글자 수 한도를 저장하지 못했습니다."));
    return saved;
  }
  useEffect(() => {
    const previous = document.activeElement;
    modal.current?.querySelector("input:checked")?.focus();
    function onKeyDown(event) {
      if (event.key === "Backspace" && event.target.type !== "number") {
        event.preventDefault();
      }
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
      if (event.key === "Tab") {
        const controls = [...modal.current.querySelectorAll("input:checked, input[type=number], button")];
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      previous?.focus();
    };
  }, [close]);

  return (
    <div className="settings-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) close();
    }}>
      <section className="settings-dialog" role="dialog" aria-modal="true"
        aria-labelledby="settings-title" ref={modal}>
        <header>
          <h2 id="settings-title">{t("설정")}</h2>
          <button type="button" className="quiet" onClick={close} aria-label={t("설정 닫기")}>{t("닫기")}</button>
        </header>
        <fieldset>
          <legend>{t("화면 테마")}</legend>
          {themeOptions.map(([value, label]) => (
            <label className="settings-option" key={value}>
              <input type="radio" name="theme" value={value} checked={theme === value}
                onChange={() => setTheme(value)} />
              {label}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>{t("언어")}</legend>
          {languageOptions.map(([value, label]) => (
            <label className="settings-option" key={value} lang={value}>
              <input type="radio" name="language" value={value} checked={language === value}
                onChange={() => changeLanguage(value)} />
              {label}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>{t("글자 수 한도")}</legend>
          <LimitField label={t("본문")} value={limits.body} save={(body) => saveLimit({ body })} />
          <LimitField label={t("메모")} value={limits.memo} save={(memo) => saveLimit({ memo })} />
          <p className="settings-note">
            {t("{min}~{max}자. 모든 기기와 AI에 똑같이 적용돼요. 한도를 줄여도 이미 쓴 글은 그대로 남아요.", {
              min: textLimitRange.min.toLocaleString(locale), max: textLimitRange.max.toLocaleString(locale),
            })}
          </p>
          {problem && <p className="settings-note error-text" role="alert">{t(problem)}</p>}
        </fieldset>
      </section>
    </div>
  );
}

// A copy's name: the original's, cut to leave room for the suffix within the 120-character limit.
function suffixed(key, name) {
  return t(key, { name: name.slice(0, 120 - t(key, { name: "" }).length) });
}
const restoredName = (name) => suffixed(k("{name} (복원본)"), name);

function Notes({ draft, setDraft, dirty, busy, onSave, onFocusChange }) {
  const [preview, setPreview] = useState(false);
  return (
    <section className="notes">
      <div className="notes-head">
        <div>
          <h2>{t("프로젝트 설명")}</h2>
        </div>
        <div className="actions">
          <button className="quiet" aria-pressed={preview} onClick={() => setPreview(!preview)}>
            {preview ? t("편집") : t("미리보기")}
          </button>
          <button className="primary" disabled={busy || !dirty} onClick={onSave}>{t("설명 저장")}</button>
        </div>
      </div>
      {preview ? (
        <div className="markdown">
          {draft ? <MarkdownText>{draft}</MarkdownText> : <p>{t("아직 작성한 설명이 없습니다.")}</p>}
        </div>
      ) : (
        <textarea
          aria-label={t("프로젝트 설명 (Markdown)")}
          placeholder={t("# 프로젝트 요약\n\n목표, 참고 자료, 작업 메모를 Markdown으로 남겨보세요.")}
          value={draft}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={() => onFocusChange(true)}
          onBlur={() => onFocusChange(false)}
        />
      )}
    </section>
  );
}

function App() {
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [active, setActive] = useState(null);
  const [draft, setDraft] = useState("");
  const [projectName, setProjectName] = useState("");
  const [projectRename, setProjectRename] = useState(null);
  const [trashProjects, setTrashProjects] = useState([]);
  const [trashOpen, setTrashOpen] = useState(false);
  const [canvasTrashOpen, setCanvasTrashOpen] = useState(false);
  // The ＋ row's name while it is open, and the canvas row being renamed from its ⋯ menu.
  const [newCanvas, setNewCanvas] = useState(null);
  const [canvasRename, setCanvasRename] = useState(null);
  const [menu, setMenu] = useState(null);
  // The canvas whose 변경 이력 dialog is open (FCV-025).
  const [historyFor, setHistoryFor] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  // The open project and canvas live in the address (#/<project id>/<canvas id>), so a reload reopens them.
  const startAt = useRef(window.location.hash.match(/^#\/([\w-]+)(?:\/([\w-]+))?$/));
  const [restoring, setRestoring] = useState(Boolean(startAt.current));
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // 선택 정보 starts folded and opens only by hand, staying as it is from canvas to canvas (FCV-103).
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [outlineTarget, setOutlineTarget] = useState(null);
  // 찾기 (FCV-109): Ctrl+F on a canvas swaps the sidebar's content for a find field, the editor listing what it
  // found under it. Kept here, so a remount of the editor on a remote change keeps the query and the field's focus.
  const [finding, setFinding] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findTarget, setFindTarget] = useState(null);
  const [findFocus, setFindFocus] = useState(0);
  const findInput = useRef(null);
  const findControl = useRef(null);
  const findOpenedSidebar = useRef(false);
  const [toolbarTarget, setToolbarTarget] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [limits, setLimits] = useState({ body: textLimits.body, memo: textLimits.memo });
  const [theme, setTheme] = useState(() => {
    try {
      // Fall back to the key used before the rename.
      const saved = localStorage.getItem("fronycanvas-theme") ?? localStorage.getItem("mycanvas-theme");
      return themeOptions.some(([value]) => value === saved) ? saved : "system";
    } catch {
      return "system";
    }
  });
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const lock = useRef(false);
  const reloading = useRef(false);
  const canvasSave = useRef(null);
  const importInput = useRef(null);
  const projectImportInput = useRef(null);
  // The open editor's handle: `flush()` saves now, `focus(id)` selects an element and centres it,
  // `check()` reloads outside writes when idle and `images(event)` refreshes a node's candidates.
  const register = useMemo(() => (handle) => { canvasSave.current = handle; }, []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const closeHistory = useCallback(() => setHistoryFor(null), []);
  const colorMode = theme === "system" ? (systemDark ? "dark" : "light") : theme;
  const base = project ? `/${project.id}` : "";
  const dirty = Boolean(project && draft !== project.description);
  // While the owner writes the description, an AI's edit_project_description waits (FCV-067); focusing it
  // with nothing unsaved first takes in what an AI may have written meanwhile.
  const [notesFocus, setNotesFocus] = useState(false);
  const notesPath = project && !active ? `${base}/description` : null;
  useEditLocks(notesPath, notesFocus || dirty ? ["description"] : [], dirty);
  function notesFocusChanged(focused) {
    setNotesFocus(focused);
    if (!focused || dirty || !project) return;
    const id = project.id;
    request(`/${id}`).then((fresh) => {
      setProject((current) => {
        if (current?.id !== id || current.descriptionRevision === fresh.descriptionRevision) return current;
        setDraft((draftNow) => draftNow === current.description ? fresh.description : draftNow);
        return { ...current, description: fresh.description, descriptionRevision: fresh.descriptionRevision };
      });
    }).catch(() => {});
  }
  const activePath = active ? `${base}/canvases/${active.id}` : null;
  // The newest revision the open canvas's event stream reported; the editor compares it with its own.
  const remoteEtag = useRef(null);
  const watchedPath = useRef(activePath);
  watchedPath.current = activePath;
  useEffect(() => { remoteEtag.current = null; }, [activePath]);
  useLiveBoard(activePath, {
    // A write between opening the canvas (or a dropped connection) and the stream's start sent no event.
    onOpen: () => {
      const path = activePath;
      fetch(`/api/projects${path}`, { method: "HEAD" }).then((response) => {
        const etag = response.ok && response.headers.get("ETag");
        if (!etag || watchedPath.current !== path) return;
        remoteEtag.current = etag;
        void canvasSave.current?.check?.();
      }).catch(() => {});
    },
    onBoard: ({ etag }) => {
      remoteEtag.current = etag;
      void canvasSave.current?.check?.();
    },
    onImages: (event) => canvasSave.current?.images?.(event),
    onFile: (event) => canvasSave.current?.file?.(event),
  });

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const update = (event) => setSystemDark(event.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = colorMode;
    document.documentElement.style.colorScheme = colorMode;
    try {
      localStorage.setItem("fronycanvas-theme", theme);
    } catch {
      // Theme selection remains usable for the current session.
    }
  }, [theme, colorMode]);

  // Read again when the tab comes back, since another device may have changed them (FCV-115). Without an answer the
  // ones known stay, and the server still checks what an AI writes.
  useEffect(() => {
    const read = () => { if (!document.hidden) readTextLimits().then(setLimits, () => {}); };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, []);
  const changeLimits = useCallback(async (next) => {
    try {
      setLimits(await saveTextLimits(next));
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    request("").then(setProjects).catch((failure) => setError(failure.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    const [, projectId, canvasId] = startAt.current ?? [];
    if (!projectId) return;
    run(async () => {
      try {
        const opened = await request(`/${projectId}`);
        showProject(opened);
        const canvas = opened.canvases.find((item) => item.id === canvasId);
        if (canvas) setActive(await readCanvas(`/${projectId}`, canvas));
      } catch {
        // The project or canvas is gone or in the trash: the list stays.
      } finally {
        setRestoring(false);
      }
    });
  }, []);

  useEffect(() => {
    if (restoring) return;
    const hash = project ? `#/${project.id}${active ? `/${active.id}` : ""}` : "";
    // Replaced, not pushed: the browser's back button has nothing to undo inside the app.
    if (window.location.hash !== hash) {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${hash}`);
    }
  }, [restoring, project?.id, active?.id]);

  useEffect(() => {
    if (!dirty) return;
    function warn(event) {
      if (reloading.current) return;
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function run(action) {
    if (lock.current) return;
    lock.current = true;
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      setError(failure.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function saveNotes() {
    if (!dirty) return;
    const { descriptionRevision } = await request(base + "/description", "PUT", { description: draft, revision: project.descriptionRevision });
    setProject((current) => ({ ...current, description: draft, descriptionRevision }));
  }

  // Node templates (FCV-077): each change answers the project's list as stored.
  const setTemplates = useCallback((templates) => setProject((current) => current && { ...current, templates }), []);
  async function renameTemplate(id, name) {
    setTemplates((await request(`${base}/templates/${id}/name`, "PUT", { name })).templates);
  }
  function deleteTemplate(template) {
    if (!window.confirm(t("'{name}' 템플릿을 삭제할까요?", { name: template.name }))) return;
    return run(async () => setTemplates((await request(`${base}/templates/${template.id}`, "DELETE")).templates));
  }

  async function saveBeforeLeaving() {
    await canvasSave.current?.flush();
    await saveNotes();
  }

  function showProject(next) {
    setProject(next);
    setDraft(next?.description ?? "");
    setNewCanvas(null);
    setCanvasRename(null);
    setProjectRename(null);
    setCanvasTrashOpen(false);
    setMenu(null);
    setActive(null);
    setSidebarOpen(true);
  }

  function openProject(id) {
    return run(async () => {
      await saveBeforeLeaving();
      showProject(await request(`/${id}`));
    });
  }

  function newProject(event) {
    event.preventDefault();
    return run(async () => {
      const created = await request("", "POST", { name: projectName });
      setProjects((current) => [...current, created]);
      setProjectName("");
      showProject(created);
    });
  }

  // Opening again selects the query, as the browser's find does; a sidebar find had to open folds up again.
  function openFind() {
    if (!sidebarOpen) {
      findOpenedSidebar.current = true;
      setSidebarOpen(true);
    }
    setFinding(true);
    setFindFocus((count) => count + 1);
  }
  function closeFind() {
    setFinding(false);
    if (findOpenedSidebar.current) setSidebarOpen(false);
    findOpenedSidebar.current = false;
  }
  useLayoutEffect(() => {
    if (!findFocus) return;
    findInput.current?.focus();
    findInput.current?.select();
  }, [findFocus]);
  // Another canvas, or none, ends it: what it found belongs to the canvas it was opened on.
  useEffect(() => {
    setFinding(false);
    findOpenedSidebar.current = false;
  }, [active?.id]);

  function home() {
    return run(async () => {
      await saveBeforeLeaving();
      showProject(null);
    });
  }

  async function readCanvas(projectPath, canvas) {
    const { data: document, etag } = await request(`${projectPath}/canvases/${canvas.id}`, "GET", undefined, { details: true });
    const converted = document.type === "excalidraw" ? convertExcalidraw(document) : null;
    const loaded = converted
      ? { board: loadBoard(converted.board), skipped: converted.skipped } : { board: loadBoard(document) };
    return { ...canvas, ...loaded, etag };
  }

  function openCanvas(canvas) {
    return run(async () => {
      if (active?.id === canvas.id) return;
      await saveBeforeLeaving();
      const opened = await readCanvas(base, canvas);
        setActive(opened);
    });
  }

  // Swaps in the board written elsewhere: a new editor key resets its undo history and save state together,
  // while the tab's viewport and the selection that still exists stay (FCV-025).
  function reloadCanvas(canvasId, { document, etag, viewport, selection }) {
    const board = { ...loadBoard(document), viewport };
    setActive((current) => current?.id !== canvasId ? current : {
      ...current, board, etag, selection, skipped: 0, reloaded: true, generation: (current.generation ?? 0) + 1,
    });
  }

  // Restores an earlier version from the 변경 이력 dialog. The open editor saves first, so its own
  // pending change does not land on top; the restore's event then reloads it.
  async function restoreVersion(canvas, entry) {
    if (active?.id === canvas.id) await canvasSave.current?.flush().catch(() => {});
    await request(`${base}/canvases/${canvas.id}/history/${entry.id}/restore`, "POST", {});
  }

  async function addCanvas(name, converted, legacy) {
    const created = await request(base + "/canvases", "POST",
      legacy ? { name, legacy } : { name, board: converted?.board });
    const { data, etag } = await request(`${base}/canvases/${created.id}`, "GET", undefined, { details: true });
    // The server stores v1 imports as v2; an Excalidraw drawing stays as it is and converts here.
    const board = loadBoard(legacy ? converted.board : data);
    setProject((current) => ({ ...current, canvases: [...current.canvases, created] }));
    setNewCanvas(null);
    setActive({ ...created, board, etag, skipped: converted?.skipped });
  }

  async function saveCopy(board) {
    return run(async () => {
      const copyName = suffixed(k("{name} (복구본)"), active.name);
      await addCanvas(copyName, { board });
    });
  }

  function renameProject(event) {
    event.preventDefault();
    return run(async () => {
      const updated = await request(base + "/name", "PUT", { name: projectRename });
      setProject((current) => ({ ...current, name: updated.name }));
      setProjects((current) => current.map((item) => item.id === updated.id ? { ...item, name: updated.name } : item));
      setProjectRename(null);
    });
  }

  function archiveProject() {
    if (!window.confirm(t("이 프로젝트를 휴지통으로 이동할까요? 나중에 복원할 수 있습니다."))) return;
    return run(async () => {
      await saveBeforeLeaving();
      await request(base + "/archive", "PUT", { archived: true });
      setProjects((current) => current.filter((item) => item.id !== project.id));
      showProject(null);
    });
  }

  function archiveCanvas(canvas) {
    if (!window.confirm(t("'{name}' 캔버스를 휴지통으로 이동할까요? 나중에 복원할 수 있습니다.", { name: canvas.name }))) return;
    return run(async () => {
      await saveBeforeLeaving();
      await request(`${base}/canvases/${canvas.id}/archive`, "PUT", { archived: true });
      const updated = await request(base);
      setProject(updated);
      if (active?.id === canvas.id) setActive(null);
    });
  }

  function restoreCanvas(canvas) {
    return run(async () => {
      await saveBeforeLeaving();
      await request(`${base}/canvases/${canvas.id}/archive`, "PUT", { archived: false });
      setProject(await request(base));
    });
  }

  function openTrash() {
    return run(async () => {
      if (!trashOpen) setTrashProjects(await request("/trash"));
      setTrashOpen(!trashOpen);
    });
  }

  function restoreProject(item) {
    return run(async () => {
      await request(`/${item.id}/archive`, "PUT", { archived: false });
      const [current, trash] = await Promise.all([request(""), request("/trash")]);
      setProjects(current);
      setTrashProjects(trash);
    });
  }

  function backupProject() {
    return run(async () => {
      await saveBeforeLeaving();
      await downloadProject(project.id, project.name);
    });
  }

  function restoreProjectFile(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    return run(async () => {
      // A zip backup (FCV-026) is told by its first bytes, since browsers name its type differently.
      const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
        if (file.size > 1024 * 1024 * 1024) throw new Error(t("프로젝트 백업 zip 파일은 1GB까지 가져올 수 있습니다."));
        const restored = await request("/import", "POST", file, { headers: { "Content-Type": "application/zip" } });
        const renamed = await request(`/${restored.id}/name`, "PUT", { name: restoredName(restored.name) });
        setProjects(await request(""));
        showProject({ ...restored, name: renamed.name });
        return;
      }
      if (file.size > 96 * 1024 * 1024) throw new Error(t("JSON 프로젝트 백업은 96MB까지 가져올 수 있습니다."));
      let backup;
      try { backup = JSON.parse(await file.text()); }
      catch { throw new Error(t("읽을 수 있는 프로젝트 백업 파일이 아닙니다.")); }
      if (typeof backup?.project?.name === "string" && backup.project.name.trim()) {
        backup.project.name = restoredName(backup.project.name);
      }
      const created = await request("/import", "POST", backup);
      setProjects(await request(""));
      showProject(created);
    });
  }

  function createExample() {
    return run(async () => {
      const created = await request("/import", "POST", language === "ko" ? exampleProject : exampleProjectEnglish);
      setProjects(await request(""));
      showProject(created);
    });
  }

  function createCanvas(event) {
    event.preventDefault();
    if (!newCanvas?.trim()) return;
    return run(async () => {
      await saveBeforeLeaving();
      await addCanvas(newCanvas);
    });
  }

  function importCanvas(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    return run(async () => {
      await saveBeforeLeaving();
      let document;
      try {
        document = JSON.parse(await file.text());
      } catch {
        throw new Error(t("읽을 수 있는 캔버스 파일이 아닙니다."));
      }
      const legacy = document?.type === "excalidraw" ? document : undefined;
      const converted = legacy ? convertExcalidraw(legacy) : { board: document };
      const name = file.name.replace(/(?:\.(?:frony|my)canvas)?\.[^.]+$/, "").slice(0, 120) || t("가져온 캔버스");
      await addCanvas(name, converted, legacy);
    });
  }

  function showDescription() {
    return run(async () => {
      await saveBeforeLeaving();
      // An AI may have written the description or renamed things meanwhile (FCV-067, FCV-061).
      const fresh = await request(base);
      setProject(fresh);
      setDraft(fresh.description);
      setActive(null);
    });
  }

  function renameCanvas(id, name, done) {
    return run(async () => {
      const updated = await request(`${base}/canvases/${id}/name`, "PUT", { name });
      setProject((current) => ({
        ...current, canvases: current.canvases.map((canvas) => canvas.id === updated.id ? updated : canvas),
      }));
      setActive((current) => current?.id === updated.id ? { ...current, name: updated.name } : current);
      done();
    });
  }

  // A row rename saves on Enter or when the field loses focus with a changed name; Esc or an empty name cancels.
  function finishCanvasRename(save) {
    const { id, value } = canvasRename;
    const name = project.canvases.find((canvas) => canvas.id === id)?.name;
    if (!save || !value.trim() || value.trim() === name) setCanvasRename(null);
    else renameCanvas(id, value, () => setCanvasRename(null));
  }

  function changeLanguage(next) {
    if (next === language) return;
    return run(async () => {
      await saveBeforeLeaving();
      // The notes were just saved, but the page has not re-rendered to drop their leave warning.
      reloading.current = true;
      setLanguage(next);
    });
  }

  function openMenu(event, key) {
    const anchor = event.currentTarget;
    setMenu((current) => current?.key === key ? null : { key, anchor });
  }

  return (
    <div className="workspace">
      <style>{cardFontCss}</style>
      <LimitNotice />
      <header className="app-header">
        <div className="brand">
          <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
            <rect x="2.5" y="5" width="17" height="13" rx="3" fill="none" strokeWidth="1.8" />
            <rect x="7" y="9" width="17" height="13" rx="3" strokeWidth="1.8" />
          </svg>
          <span className="brand-title">
            <span className="brand-name">FronyCanvas</span>
            <span className="brand-version" aria-label={t("버전 {version}", { version: __APP_VERSION__ })}>v{__APP_VERSION__}</span>
          </span>
        </div>
        {project && (
          <nav className="crumbs" aria-label={t("위치")}>
            <button type="button" className="crumb-link" title={project.name} disabled={busy} onClick={showDescription}>{project.name}</button>
            {active && <>
              <span aria-hidden="true">/</span>
              {/* Renaming lives in the canvas list on the left (FCV-062). */}
              <h2 title={active.name}>{active.name}</h2>
            </>}
          </nav>
        )}
        <div className="header-spacer" />
        {active && <div className="header-tools" ref={setToolbarTarget} />}
        <button type="button" className="canvas-settings quiet" onClick={() => setSettingsOpen(true)}
          aria-label={t("설정 열기")} title={t("설정")}>
          <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.7" strokeLinecap="round">
            <circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="2.2" />
            <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />
          </svg>
        </button>
      </header>
      {error && <div className="banner" role="alert">{t(error)}</div>}
      {!project ? (
        <main className="home">
          <h1>{t("프로젝트")}</h1>
          <form className="create-project" onSubmit={newProject}>
            <label htmlFor="project-name">{t("새 프로젝트")}</label>
            <div className="inline-form">
              <input id="project-name" value={projectName} onChange={(event) => setProjectName(event.target.value)}
                placeholder={t("프로젝트 이름")} maxLength={120} required />
              <button className="primary" disabled={busy || loading || !projectName.trim()}>{t("프로젝트 만들기")}</button>
            </div>
          </form>
          <div className="project-tools">
            <button type="button" className="quiet" disabled={busy} onClick={createExample}>{t("예시 프로젝트 만들기")}</button>
            <button type="button" className="quiet" disabled={busy} onClick={() => projectImportInput.current.click()}>{t("프로젝트 백업 가져오기")}</button>
            <button type="button" className="quiet" disabled={busy} aria-expanded={trashOpen} onClick={openTrash}>{t("프로젝트 휴지통")}</button>
            <input ref={projectImportInput} type="file" hidden accept=".zip,.json,application/zip,application/json" onChange={restoreProjectFile} />
          </div>
          {trashOpen && <section className="trash-list" aria-label={t("프로젝트 휴지통")}>
            <h2>{t("프로젝트 휴지통")}</h2>
            {trashProjects.length ? trashProjects.map((item) => (
              <div className="trash-row" key={item.id}><span>{item.name}</span>
                <button type="button" className="quiet" disabled={busy} onClick={() => restoreProject(item)}>{t("복원")}</button>
              </div>
            )) : <p>{t("휴지통이 비어 있습니다.")}</p>}
          </section>}
          {loading || restoring ? <p role="status">{t("불러오는 중…")}</p> : projects.length ? (
            <div className="project-list">
              {projects.map((item) => (
                <button className="project-card" key={item.id} onClick={() => openProject(item.id)} disabled={busy}>
                  <span className="folder-icon" aria-hidden="true" />
                  <span>{item.name}</span>
                  <span className="open-arrow" aria-hidden="true">↗</span>
                </button>
              ))}
            </div>
          ) : <p className="empty">{t("프로젝트를 만들면 설명과 캔버스를 추가할 수 있습니다.")}</p>}
        </main>
      ) : (
        <div className={`project${sidebarOpen ? "" : " sidebar-collapsed"}`}>
          <aside className="sidebar" aria-label={t("프로젝트 탐색")}>
            <div className="sidebar-toolbar">
              {sidebarOpen && <button className="back quiet" onClick={home} disabled={busy}>{t("← 프로젝트 목록")}</button>}
              <button type="button" className="sidebar-toggle quiet"
                aria-label={sidebarOpen ? t("사이드바 접기") : t("사이드바 열기")}
                title={sidebarOpen ? t("사이드바 접기") : t("사이드바 열기")}
                aria-expanded={sidebarOpen} aria-controls="sidebar-content"
                // Folding the sidebar ends 찾기 too, or the canvas would stay faded with nothing to undo it.
                onClick={() => { setFinding(false); findOpenedSidebar.current = false; setSidebarOpen((open) => !open); }}>
                <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24"
                  fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round">
                  <rect x="3" y="4" width="18" height="16" rx="3.5" />
                  <path d="M9 4v16" />
                </svg>
              </button>
            </div>
            <div id="sidebar-content" hidden={!sidebarOpen} className={`sidebar-content${finding && active ? " is-finding" : ""}`}>
              {finding && active && (
                <section className="find-panel" data-find-panel aria-label={t("찾기")} onKeyDown={(event) => {
                  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  closeFind();
                }}>
                  <div className="side-heading">
                    <h2 className="side-label">{t("찾기")}</h2>
                    <button type="button" className="quiet" title={t("찾기 닫기 (Esc)")} onClick={closeFind}>{t("닫기")}</button>
                  </div>
                  <input ref={findInput} className="find-input" type="text" enterKeyHint="search" autoComplete="off" spellCheck={false}
                    aria-label={t("캔버스에서 찾을 내용")} placeholder={t("이 캔버스에서 찾기")} value={findQuery}
                    onChange={(event) => setFindQuery(event.target.value)}
                    onKeyDown={(event) => {
                      // Enter that ends a Hangul syllable is the input method's (Safari reports it as key 229).
                      if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
                      event.preventDefault();
                      findControl.current?.step(event.shiftKey ? -1 : 1);
                    }} />
                  <div className="find-results" ref={setFindTarget} />
                </section>
              )}
              <div className="sidebar-project">
                {projectRename === null ? (
                  <div className="project-name-row">
                    <h1 title={project.name}>{project.name}</h1>
                    <button type="button" className="quiet more-button" disabled={busy} aria-label={t("프로젝트 메뉴")}
                      aria-haspopup="menu" aria-expanded={menu?.key === "project"} onClick={(event) => openMenu(event, "project")}>⋯</button>
                  </div>
                ) : (
                  <form className="project-rename" onSubmit={renameProject}>
                    <input aria-label={t("프로젝트 이름")} maxLength={120} value={projectRename}
                      onChange={(event) => setProjectRename(event.target.value)} required autoFocus />
                    <div className="actions">
                      <button type="submit" className="primary" disabled={busy || !projectRename.trim()}>{t("저장")}</button>
                      <button type="button" className="quiet" disabled={busy} onClick={() => setProjectRename(null)}>{t("취소")}</button>
                    </div>
                  </form>
                )}
                <button className="nav-item" aria-current={!active ? "page" : undefined} disabled={busy}
                  onClick={showDescription}>
                  {t("프로젝트 홈")}
                </button>
                <div className="side-heading">
                  <span className="side-label">{t("캔버스")} <span className="side-count">{project.canvases.length}</span></span>
                  <button type="button" className="quiet add-button" disabled={busy} aria-label={t("캔버스 추가")} title={t("캔버스 추가")}
                    onClick={() => setNewCanvas("")}>＋</button>
                </div>
                <nav className="canvas-list" aria-label={t("캔버스")}>
                  {project.canvases.map((canvas) => canvasRename?.id === canvas.id ? (
                    <form className="canvas-list-row canvas-name-form" key={canvas.id}
                      onSubmit={(event) => { event.preventDefault(); finishCanvasRename(true); }}>
                      <input aria-label={t("캔버스 이름 변경")} autoFocus maxLength={120} value={canvasRename.value}
                        onChange={(event) => setCanvasRename({ id: canvas.id, value: event.target.value })}
                        onKeyDown={(event) => { if (event.key === "Escape") finishCanvasRename(false); }}
                        onBlur={() => finishCanvasRename(true)} />
                    </form>
                  ) : (
                    <div className={`canvas-list-row${active?.id === canvas.id ? " is-current" : ""}`} key={canvas.id}>
                      <button className="nav-item" title={t("{name} · 두 번 클릭해 이름 바꾸기", { name: canvas.name })}
                        aria-current={active?.id === canvas.id ? "page" : undefined}
                        // Not disabled while busy, so the second click of a double-click on another row still lands;
                        // run() ignores a click while something else runs.
                        onClick={() => openCanvas(canvas)} aria-disabled={busy || undefined}
                        onDoubleClick={() => setCanvasRename({ id: canvas.id, value: canvas.name })}>{canvas.name}</button>
                      <button type="button" className="quiet more-button" disabled={busy} aria-label={t("{name} 메뉴", { name: canvas.name })}
                        aria-haspopup="menu" aria-expanded={menu?.key === canvas.id}
                        onClick={(event) => openMenu(event, canvas.id)}>⋯</button>
                    </div>
                  ))}
                  {newCanvas !== null && (
                    <form className="canvas-list-row canvas-name-form" onSubmit={createCanvas}>
                      <input aria-label={t("새 캔버스 이름")} placeholder={t("새 캔버스 이름")} autoFocus maxLength={120}
                        value={newCanvas} onChange={(event) => setNewCanvas(event.target.value)}
                        onKeyDown={(event) => { if (event.key === "Escape") setNewCanvas(null); }}
                        onBlur={() => { if (!newCanvas.trim()) setNewCanvas(null); }} />
                    </form>
                  )}
                </nav>
              </div>
              {active && (
                <section className="flow-section" aria-labelledby="flow-heading">
                  <div className="side-heading"><h2 className="side-label" id="flow-heading">{t("흐름")}</h2></div>
                  <div className="flow-scroll" ref={setOutlineTarget} />
                </section>
              )}
              <div className="sidebar-footer">
                {canvasTrashOpen && <div className="trash-list" aria-label={t("캔버스 휴지통 목록")}>
                  {project.archivedCanvases?.length ? project.archivedCanvases.map((canvas) => (
                    <div className="trash-row" key={canvas.id}><span>{canvas.name}</span>
                      <button type="button" className="quiet" disabled={busy} onClick={() => restoreCanvas(canvas)}>{t("복원")}</button>
                    </div>
                  )) : <p>{t("휴지통이 비어 있습니다.")}</p>}
                </div>}
                <input ref={importInput} type="file" hidden accept=".excalidraw,.json" onChange={importCanvas} />
                <div className="sidebar-file-actions">
                  <button type="button" className="quiet" disabled={busy}
                    aria-label={t("캔버스 파일 가져오기")} onClick={() => importInput.current.click()}>{t("가져오기")}</button>
                  <span aria-hidden="true">·</span>
                  <button type="button" className="quiet" disabled={busy} aria-expanded={canvasTrashOpen}
                    aria-label={t("캔버스 휴지통")} onClick={() => setCanvasTrashOpen((open) => !open)}>{t("휴지통")}</button>
                </div>
              </div>
            </div>
            {menu?.key === "project" && (
              <ActionMenu anchor={menu.anchor} label={t("프로젝트 메뉴")} close={closeMenu} items={[
                { label: t("이름 변경"), action: () => setProjectRename(project.name) },
                { label: t("프로젝트 백업"), action: backupProject },
                { label: t("프로젝트 휴지통으로 이동"), action: archiveProject, danger: true },
              ]} />
            )}
            {menu && menu.key !== "project" && (() => {
              const canvas = project.canvases.find((item) => item.id === menu.key);
              return canvas && (
                <ActionMenu anchor={menu.anchor} label={t("{name} 메뉴", { name: canvas.name })} close={closeMenu} items={[
                  { label: t("이름 변경"), action: () => setCanvasRename({ id: canvas.id, value: canvas.name }) },
                  { label: t("변경 이력"), action: () => setHistoryFor(canvas) },
                  { label: t("휴지통으로 이동"), action: () => archiveCanvas(canvas), danger: true },
                ]} />
              );
            })()}
          </aside>
          <main className="project-body">
            {active ? (
              <TextLimits.Provider value={limits}><div className="canvas-page">
                <BoardEditor key={`${active.id}:${active.generation ?? 0}`} active={active}
                  busy={busy || settingsOpen || Boolean(historyFor)}
                  path={activePath} projectPath={base} register={register}
                  outlineTarget={outlineTarget} toolbarTarget={toolbarTarget}
                  colorMode={colorMode} saveCopy={saveCopy} templates={project.templates} onTemplates={setTemplates}
                  remote={remoteEtag} reload={(next) => reloadCanvas(active.id, next)}
                  detailsOpen={detailsOpen} setDetailsOpen={setDetailsOpen}
                  find={finding ? findQuery : ""} findTarget={finding ? findTarget : null} findControl={findControl} openFind={openFind} />
              </div></TextLimits.Provider>
            ) : (
              <>
                <Notes key={project.id} draft={draft} setDraft={setDraft} dirty={dirty} busy={busy} onSave={() => run(saveNotes)}
                  onFocusChange={notesFocusChanged} />
                <ProjectTemplates templates={project.templates} busy={busy} onDelete={deleteTemplate}
                  onRename={(id, name) => run(() => renameTemplate(id, name))} />
              </>
            )}
          </main>
        </div>
      )}
      {settingsOpen && <SettingsModal theme={theme} setTheme={setTheme} changeLanguage={changeLanguage}
        limits={limits} changeLimits={changeLimits} close={closeSettings} />}
      {historyFor && project && (
        <HistoryDialog path={`${base}/canvases/${historyFor.id}`} name={historyFor.name}
          restore={(entry) => restoreVersion(historyFor, entry)} close={closeHistory} />
      )}
    </div>
  );
}

installClientLog();
createRoot(document.getElementById("root")).render(<App />);
