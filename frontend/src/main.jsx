import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { request } from "./storage.js";
import { convertExcalidraw } from "./board-import.js";
import { BoardEditor } from "./board-editor.jsx";
import { loadBoard } from "./board-model.js";
import { MarkdownText } from "./markdown.jsx";
import { sketchFontCss } from "./sketch-fonts.js";
import { cardFontCss } from "./card-fonts.js";
import { downloadProject, exampleProject } from "./project-files.js";
import "./style.css";

const themeOptions = [
  ["system", "시스템 따르기"],
  ["light", "밝은 모드"],
  ["dark", "다크 모드"],
];

function SettingsModal({ theme, setTheme, close }) {
  const modal = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    modal.current?.querySelector("input:checked")?.focus();
    function onKeyDown(event) {
      if (event.key === "Backspace") {
        event.preventDefault();
      }
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
      if (event.key === "Tab") {
        const controls = [...modal.current.querySelectorAll("input:checked, button")];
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
          <h2 id="settings-title">설정</h2>
          <button type="button" className="quiet" onClick={close} aria-label="설정 닫기">닫기</button>
        </header>
        <fieldset>
          <legend>화면 테마</legend>
          {themeOptions.map(([value, label]) => (
            <label className="settings-option" key={value}>
              <input type="radio" name="theme" value={value} checked={theme === value}
                onChange={() => setTheme(value)} />
              {label}
            </label>
          ))}
        </fieldset>
      </section>
    </div>
  );
}

function Notes({ draft, setDraft, dirty, busy, onSave }) {
  const [preview, setPreview] = useState(false);
  return (
    <section className="notes">
      <div className="notes-head">
        <div>
          <div className="eyebrow">MARKDOWN</div>
          <h2>프로젝트 설명</h2>
        </div>
        <div className="actions">
          <button className="quiet" aria-pressed={preview} onClick={() => setPreview(!preview)}>
            {preview ? "편집" : "미리보기"}
          </button>
          <button className="primary" disabled={busy || !dirty} onClick={onSave}>설명 저장</button>
        </div>
      </div>
      {preview ? (
        <div className="markdown">
          {draft ? <MarkdownText>{draft}</MarkdownText> : <p>아직 작성한 설명이 없습니다.</p>}
        </div>
      ) : (
        <textarea
          aria-label="프로젝트 설명 (Markdown)"
          placeholder={"# 프로젝트 요약\n\n목표, 참고 자료, 작업 메모를 Markdown으로 남겨보세요."}
          value={draft}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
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
  const [canvasName, setCanvasName] = useState("");
  const [renameValue, setRenameValue] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState("project");
  const [inspectorTarget, setInspectorTarget] = useState(null);
  const [toolbarTarget, setToolbarTarget] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const canvasSave = useRef(null);
  const importInput = useRef(null);
  const projectImportInput = useRef(null);
  const register = useMemo(() => (save) => { canvasSave.current = save; }, []);
  const showInspector = useCallback(() => {
    setSidebarOpen(true);
    setSidebarTab("component");
  }, []);
  const hideInspector = useCallback(() => setSidebarTab("project"), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const colorMode = theme === "system" ? (systemDark ? "dark" : "light") : theme;
  const base = project ? `/${project.id}` : "";
  const dirty = Boolean(project && draft !== project.description);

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

  useEffect(() => {
    request("").then(setProjects).catch((failure) => setError(failure.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!dirty) return;
    function warn(event) {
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
    await request(base + "/description", "PUT", { description: draft });
    setProject((current) => ({ ...current, description: draft }));
  }

  async function saveBeforeLeaving() {
    await canvasSave.current?.();
    await saveNotes();
  }

  function showProject(next) {
    setProject(next);
    setDraft(next?.description ?? "");
    setCanvasName("");
    setRenameValue(null);
    setProjectRename(null);
    setCanvasTrashOpen(false);
    setActive(null);
    setSidebarTab("project");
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

  function home() {
    return run(async () => {
      await saveBeforeLeaving();
      showProject(null);
    });
  }

  function openCanvas(canvas) {
    return run(async () => {
      if (active?.id === canvas.id) return;
      await saveBeforeLeaving();
      const { data: document, etag } = await request(`${base}/canvases/${canvas.id}`, "GET", undefined, { details: true });
      const converted = document.type === "excalidraw" ? convertExcalidraw(document) : null;
      const loaded = converted
        ? { board: loadBoard(converted.board), skipped: converted.skipped, fit: true } : { board: loadBoard(document) };
      setRenameValue(null);
      setActive({ ...canvas, ...loaded, etag });
    });
  }

  async function addCanvas(name, converted, legacy) {
    const created = await request(base + "/canvases", "POST",
      legacy ? { name, legacy } : { name, board: converted?.board });
    const { data, etag } = await request(`${base}/canvases/${created.id}`, "GET", undefined, { details: true });
    // The server stores v1 imports as v2; an Excalidraw drawing stays as it is and converts here.
    const board = loadBoard(legacy ? converted.board : data);
    setProject((current) => ({ ...current, canvases: [...current.canvases, created] }));
    setCanvasName("");
    setRenameValue(null);
    setActive({ ...created, board, etag, skipped: converted?.skipped, fit: Boolean(legacy) });
  }

  async function saveCopy(board) {
    return run(async () => {
      const copyName = `${active.name.slice(0, 114)} (복구본)`;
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
    if (!window.confirm("이 프로젝트를 휴지통으로 이동할까요? 나중에 복원할 수 있습니다.")) return;
    return run(async () => {
      await saveBeforeLeaving();
      await request(base + "/archive", "PUT", { archived: true });
      setProjects((current) => current.filter((item) => item.id !== project.id));
      showProject(null);
    });
  }

  function archiveCanvas(canvas) {
    if (!window.confirm(`'${canvas.name}' 캔버스를 휴지통으로 이동할까요? 나중에 복원할 수 있습니다.`)) return;
    return run(async () => {
      await saveBeforeLeaving();
      await request(`${base}/canvases/${canvas.id}/archive`, "PUT", { archived: true });
      const updated = await request(base);
      setProject(updated);
      if (active?.id === canvas.id) {
        setActive(null);
        setSidebarTab("project");
      }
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
      downloadProject(await request(base + "/backup"), project.name);
    });
  }

  function restoreProjectFile(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    return run(async () => {
      if (file.size > 96 * 1024 * 1024) throw new Error("프로젝트 백업은 96MB까지 가져올 수 있습니다.");
      let backup;
      try { backup = JSON.parse(await file.text()); }
      catch { throw new Error("읽을 수 있는 프로젝트 백업 파일이 아닙니다."); }
      if (typeof backup?.project?.name === "string" && backup.project.name.trim()) {
        backup.project.name = `${backup.project.name.slice(0, 114)} (복원본)`;
      }
      const created = await request("/import", "POST", backup);
      setProjects(await request(""));
      showProject(created);
    });
  }

  function createExample() {
    return run(async () => {
      const created = await request("/import", "POST", exampleProject);
      setProjects(await request(""));
      showProject(created);
    });
  }

  function createCanvas(event) {
    event.preventDefault();
    return run(async () => {
      await saveBeforeLeaving();
      await addCanvas(canvasName);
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
        throw new Error("읽을 수 있는 캔버스 파일이 아닙니다.");
      }
      const legacy = document?.type === "excalidraw" ? document : undefined;
      const converted = legacy ? convertExcalidraw(legacy) : { board: document };
      const name = file.name.replace(/(?:\.(?:frony|my)canvas)?\.[^.]+$/, "").slice(0, 120) || "가져온 캔버스";
      await addCanvas(name, converted, legacy);
    });
  }

  function showDescription() {
    return run(async () => {
      await saveBeforeLeaving();
      setRenameValue(null);
      setActive(null);
      setSidebarTab("project");
    });
  }

  function renameCanvas(event) {
    event.preventDefault();
    return run(async () => {
      const updated = await request(`${base}/canvases/${active.id}/name`, "PUT", { name: renameValue });
      setProject((current) => ({
        ...current, canvases: current.canvases.map((canvas) => canvas.id === updated.id ? updated : canvas),
      }));
      setActive((current) => ({ ...current, name: updated.name }));
      setRenameValue(null);
    });
  }

  return (
    <div className="workspace">
      <style>{`${sketchFontCss}\n${cardFontCss}`}</style>
      <header className="app-header">
        <div className="brand">
          <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
            <rect x="2.5" y="5" width="17" height="13" rx="3" fill="none" strokeWidth="1.8" />
            <rect x="7" y="9" width="17" height="13" rx="3" strokeWidth="1.8" />
          </svg>
          <span className="brand-name">FronyCanvas</span>
        </div>
        {project && (
          <nav className="crumbs" aria-label="위치">
            <button type="button" className="crumb-link" title={project.name} disabled={busy} onClick={showDescription}>{project.name}</button>
            {active && <>
              <span aria-hidden="true">/</span>
              {renameValue === null ? (
                <>
                  <h2 title={active.name}>{active.name}</h2>
                  <button type="button" className="quiet" disabled={busy} onClick={() => setRenameValue(active.name)}>이름 변경</button>
                </>
              ) : (
                <form className="inline-form rename" onSubmit={renameCanvas}>
                  <input aria-label="캔버스 이름" autoFocus maxLength={120} value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)} required />
                  <button className="primary" disabled={busy || !renameValue.trim()}>저장</button>
                  <button type="button" className="quiet" disabled={busy} onClick={() => setRenameValue(null)}>취소</button>
                </form>
              )}
            </>}
          </nav>
        )}
        <div className="header-spacer" />
        {active && <div className="header-tools" ref={setToolbarTarget} />}
        <button type="button" className="canvas-settings quiet" onClick={() => setSettingsOpen(true)}
          aria-label="설정 열기" title="설정">
          <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.7" strokeLinecap="round">
            <circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="2.2" />
            <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />
          </svg>
        </button>
      </header>
      {error && <div className="banner" role="alert">{error}</div>}
      {!project ? (
        <main className="home">
          <h1>프로젝트</h1>
          <form className="create-project" onSubmit={newProject}>
            <label htmlFor="project-name">새 프로젝트</label>
            <div className="inline-form">
              <input id="project-name" value={projectName} onChange={(event) => setProjectName(event.target.value)}
                placeholder="프로젝트 이름" maxLength={120} required />
              <button className="primary" disabled={busy || loading || !projectName.trim()}>프로젝트 만들기</button>
            </div>
          </form>
          <div className="project-tools">
            <button type="button" className="quiet" disabled={busy} onClick={createExample}>예시 프로젝트 만들기</button>
            <button type="button" className="quiet" disabled={busy} onClick={() => projectImportInput.current.click()}>프로젝트 백업 가져오기</button>
            <button type="button" className="quiet" disabled={busy} aria-expanded={trashOpen} onClick={openTrash}>프로젝트 휴지통</button>
            <input ref={projectImportInput} type="file" hidden accept=".json,application/json" onChange={restoreProjectFile} />
          </div>
          {trashOpen && <section className="trash-list" aria-label="프로젝트 휴지통">
            <h2>프로젝트 휴지통</h2>
            {trashProjects.length ? trashProjects.map((item) => (
              <div className="trash-row" key={item.id}><span>{item.name}</span>
                <button type="button" className="quiet" disabled={busy} onClick={() => restoreProject(item)}>복원</button>
              </div>
            )) : <p>휴지통이 비어 있습니다.</p>}
          </section>}
          {loading ? <p role="status">불러오는 중…</p> : projects.length ? (
            <div className="project-list">
              {projects.map((item) => (
                <button className="project-card" key={item.id} onClick={() => openProject(item.id)} disabled={busy}>
                  <span className="folder-icon" aria-hidden="true" />
                  <span>{item.name}</span>
                  <span className="open-arrow" aria-hidden="true">↗</span>
                </button>
              ))}
            </div>
          ) : <p className="empty">프로젝트를 만들면 설명과 캔버스를 추가할 수 있습니다.</p>}
        </main>
      ) : (
        <div className={`project${sidebarOpen ? "" : " sidebar-collapsed"}`}>
          <aside className="sidebar" aria-label="프로젝트 탐색">
            <div className="sidebar-toolbar">
              <div className="sidebar-tabs" role="tablist" aria-label="사이드바" hidden={!sidebarOpen}>
                <button type="button" role="tab" aria-selected={sidebarTab === "project"}
                  aria-controls="sidebar-project" id="sidebar-tab-project"
                  onClick={() => setSidebarTab("project")}>프로젝트</button>
                <button type="button" role="tab" aria-selected={sidebarTab === "component"}
                  aria-controls="sidebar-component" id="sidebar-tab-component" disabled={!active}
                  onClick={() => setSidebarTab("component")}>컴포넌트</button>
              </div>
              <button type="button" className="sidebar-toggle quiet"
                aria-label={sidebarOpen ? "사이드바 접기" : "사이드바 열기"}
                title={sidebarOpen ? "사이드바 접기" : "사이드바 열기"}
                aria-expanded={sidebarOpen} aria-controls="sidebar-content"
                onClick={() => setSidebarOpen((open) => !open)}>
                <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24"
                  fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round">
                  <rect x="3" y="4" width="18" height="16" rx="3.5" />
                  <path d="M9 4v16" />
                </svg>
              </button>
            </div>
            <div id="sidebar-content" hidden={!sidebarOpen} className="sidebar-content">
              <div id="sidebar-project" role="tabpanel" aria-labelledby="sidebar-tab-project"
                hidden={sidebarTab !== "project"} className="sidebar-project">
            <button className="back quiet" onClick={home} disabled={busy}>← 프로젝트 목록</button>
            {projectRename === null ? (
              <div className="project-name-row">
                <h1 title={project.name}>{project.name}</h1>
                <button type="button" className="quiet" disabled={busy} onClick={() => setProjectRename(project.name)}>이름 변경</button>
              </div>
            ) : (
              <form className="project-rename" onSubmit={renameProject}>
                <input aria-label="프로젝트 이름" maxLength={120} value={projectRename}
                  onChange={(event) => setProjectRename(event.target.value)} required autoFocus />
                <div className="actions">
                  <button type="submit" className="primary" disabled={busy || !projectRename.trim()}>저장</button>
                  <button type="button" className="quiet" disabled={busy} onClick={() => setProjectRename(null)}>취소</button>
                </div>
              </form>
            )}
            <button className="nav-item" aria-current={!active ? "page" : undefined} disabled={busy}
              onClick={showDescription}>
              프로젝트 설명
            </button>
            <div className="side-heading">캔버스 <span>{project.canvases.length}</span></div>
            <nav className="canvas-list" aria-label="캔버스">
              {project.canvases.map((canvas) => (
                <div className="canvas-list-row" key={canvas.id}>
                  <button className="nav-item" title={canvas.name}
                    aria-current={active?.id === canvas.id ? "page" : undefined}
                    onClick={() => openCanvas(canvas)} disabled={busy}>{canvas.name}</button>
                  <button type="button" className="quiet canvas-archive" disabled={busy}
                    aria-label={`${canvas.name} 휴지통으로 이동`} title="휴지통으로 이동"
                    onClick={() => archiveCanvas(canvas)}>×</button>
                </div>
              ))}
            </nav>
            <form className="add-canvas" onSubmit={createCanvas}>
              <input aria-label="새 캔버스 이름" placeholder="새 캔버스 이름" maxLength={120}
                value={canvasName} onChange={(event) => setCanvasName(event.target.value)} required />
              <button className="primary" disabled={busy || !canvasName.trim()}>캔버스 추가</button>
            </form>
            <input ref={importInput} type="file" hidden accept=".excalidraw,.json" onChange={importCanvas} />
            <div className="sidebar-file-actions">
              <button type="button" className="quiet" disabled={busy}
                aria-label="캔버스 파일 가져오기" onClick={() => importInput.current.click()}>가져오기</button>
              <button type="button" className="quiet" disabled={busy} aria-expanded={canvasTrashOpen}
                aria-label="캔버스 휴지통" onClick={() => setCanvasTrashOpen((open) => !open)}>휴지통</button>
            </div>
            {canvasTrashOpen && <div className="trash-list" aria-label="캔버스 휴지통 목록">
              {project.archivedCanvases?.length ? project.archivedCanvases.map((canvas) => (
                <div className="trash-row" key={canvas.id}><span>{canvas.name}</span>
                  <button type="button" className="quiet" disabled={busy} onClick={() => restoreCanvas(canvas)}>복원</button>
                </div>
              )) : <p>휴지통이 비어 있습니다.</p>}
            </div>}
            <details className="sidebar-project-actions">
              <summary>프로젝트 관리</summary>
              <button type="button" className="quiet" disabled={busy} onClick={backupProject}>프로젝트 백업</button>
              <button type="button" className="quiet" disabled={busy} onClick={archiveProject}>프로젝트 휴지통으로 이동</button>
            </details>
              </div>
              <div id="sidebar-component" role="tabpanel" aria-labelledby="sidebar-tab-component"
                hidden={sidebarTab !== "component"} className="sidebar-component" ref={setInspectorTarget} />
            </div>
          </aside>
          <main className="project-body">
            {active ? (
              <div className="canvas-page">
                <BoardEditor key={active.id} active={active} busy={busy || settingsOpen}
                  path={`${base}/canvases/${active.id}`} projectPath={base} register={register}
                  inspectorTarget={inspectorTarget} toolbarTarget={toolbarTarget} showInspector={showInspector} hideInspector={hideInspector}
                  colorMode={colorMode} saveCopy={saveCopy} />
              </div>
            ) : (
              <Notes key={project.id} draft={draft} setDraft={setDraft} dirty={dirty} busy={busy} onSave={() => run(saveNotes)} />
            )}
          </main>
        </div>
      )}
      {settingsOpen && <SettingsModal theme={theme} setTheme={setTheme} close={closeSettings} />}
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
