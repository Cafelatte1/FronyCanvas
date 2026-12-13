import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Excalidraw, MainMenu, loadFromBlob } from "@excalidraw/excalidraw";
import ReactMarkdown from "react-markdown";
import "@excalidraw/excalidraw/index.css";
import { drawingData, request, useCanvasSave } from "./storage.js";
import "./style.css";

window.EXCALIDRAW_ASSET_PATH = "/mycanvas-sdk/";

const uiOptions = {
  canvasActions: { loadScene: false, saveToActiveFile: false, export: { saveFileToDisk: true } },
};

function Canvas({ active, busy, path, register }) {
  const save = useCanvasSave(path);
  useLayoutEffect(() => {
    register(save.flush);
    return () => register(null);
  }, [register, save.flush]);
  const initialData = useMemo(() => ({
    ...active.drawing,
    scrollToContent: active.drawing.appState?.scrollX == null,
  }), [active.drawing]);

  return (
    <>
      <div className="save-status" role="status">
        <span className={save.error ? "error-text" : ""}>{save.error || save.status}</span>
        {save.error && <button className="quiet" onClick={() => save.flush().catch(() => {})}>다시 저장</button>}
      </div>
      <div className="editor" inert={busy ? "" : undefined}>
        <Excalidraw
          initialData={initialData}
          onChange={save.onChange}
          name={active.name}
          langCode="ko-KR"
          UIOptions={uiOptions}
        >
          <MainMenu>
            <MainMenu.DefaultItems.Export />
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.DefaultItems.Help />
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.DefaultItems.ChangeCanvasBackground />
          </MainMenu>
        </Excalidraw>
      </div>
    </>
  );
}

const markdownComponents = {
  img: ({ alt }) => alt ? <span>[{alt}]</span> : null,
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
};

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
          {draft ? <ReactMarkdown components={markdownComponents}>{draft}</ReactMarkdown> : <p>아직 작성한 설명이 없습니다.</p>}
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
  const [canvasName, setCanvasName] = useState("");
  const [renameValue, setRenameValue] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const lock = useRef(false);
  const canvasSave = useRef(null);
  const importInput = useRef(null);
  const register = useMemo(() => (save) => { canvasSave.current = save; }, []);
  const base = project ? `/${project.id}` : "";
  const dirty = Boolean(project && draft !== project.description);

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
    setActive(null);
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
      const drawing = await request(`${base}/canvases/${canvas.id}`);
      setRenameValue(null);
      setActive({ ...canvas, drawing });
    });
  }

  async function addCanvas(name, drawing) {
    const created = await request(base + "/canvases", "POST", { name, scene: drawing });
    const saved = await request(`${base}/canvases/${created.id}`);
    setProject((current) => ({ ...current, canvases: [...current.canvases, created] }));
    setCanvasName("");
    setRenameValue(null);
    setActive({ ...created, drawing: saved });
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
      const imported = await loadFromBlob(file, null, null);
      const drawing = drawingData(imported.elements, imported.appState, imported.files ?? {});
      delete drawing.appState.scrollX;
      delete drawing.appState.scrollY;
      delete drawing.appState.zoom;
      const name = file.name.replace(/\.[^.]+$/, "").slice(0, 120) || "가져온 캔버스";
      await addCanvas(name, drawing);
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
      <header className="app-header">
        <button className="wordmark" type="button" onClick={home} disabled={busy} aria-label="MyCanvas 홈">
          <span className="mark" aria-hidden="true" /> MyCanvas
        </button>
        <span className="header-label">개인 작업 공간</span>
      </header>
      {error && <div className="banner" role="alert">{error}</div>}
      {!project ? (
        <main className="home">
          <div className="eyebrow">WORKSPACE</div>
          <h1>프로젝트</h1>
          <form className="create-project" onSubmit={newProject}>
            <label htmlFor="project-name">새 프로젝트</label>
            <div className="inline-form">
              <input id="project-name" value={projectName} onChange={(event) => setProjectName(event.target.value)}
                placeholder="프로젝트 이름" maxLength={120} required />
              <button className="primary" disabled={busy || loading || !projectName.trim()}>프로젝트 만들기</button>
            </div>
          </form>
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
        <div className="project">
          <aside className="sidebar" aria-label="프로젝트 탐색">
            <button className="back quiet" onClick={home} disabled={busy}>← 프로젝트 목록</button>
            <h1 title={project.name}>{project.name}</h1>
            <button className="nav-item" aria-current={!active ? "page" : undefined} disabled={busy}
              onClick={() => run(async () => { await saveBeforeLeaving(); setRenameValue(null); setActive(null); })}>
              프로젝트 설명
            </button>
            <div className="side-heading">캔버스 <span>{project.canvases.length}</span></div>
            <nav className="canvas-list" aria-label="캔버스">
              {project.canvases.map((canvas) => (
                <button className="nav-item" key={canvas.id} title={canvas.name}
                  aria-current={active?.id === canvas.id ? "page" : undefined}
                  onClick={() => openCanvas(canvas)} disabled={busy}>{canvas.name}</button>
              ))}
            </nav>
            <form className="add-canvas" onSubmit={createCanvas}>
              <input aria-label="새 캔버스 이름" placeholder="새 캔버스 이름" maxLength={120}
                value={canvasName} onChange={(event) => setCanvasName(event.target.value)} required />
              <button className="primary" disabled={busy || !canvasName.trim()}>캔버스 추가</button>
            </form>
            <input ref={importInput} type="file" hidden accept=".excalidraw,.json" onChange={importCanvas} />
            <button className="quiet import" disabled={busy}
              onClick={() => importInput.current.click()}>.excalidraw 가져오기</button>
          </aside>
          <main className="project-body">
            {active ? (
              <div className="canvas-page">
                <header className="canvas-header">
                  {renameValue === null ? (
                    <>
                      <h2>{active.name}</h2>
                      <button className="quiet" disabled={busy} onClick={() => setRenameValue(active.name)}>이름 변경</button>
                    </>
                  ) : (
                    <form className="inline-form rename" onSubmit={renameCanvas}>
                      <input aria-label="캔버스 이름" autoFocus maxLength={120} value={renameValue}
                        onChange={(event) => setRenameValue(event.target.value)} required />
                      <button className="primary" disabled={busy || !renameValue.trim()}>저장</button>
                      <button type="button" className="quiet" disabled={busy} onClick={() => setRenameValue(null)}>취소</button>
                    </form>
                  )}
                </header>
                <Canvas key={active.id} active={active} busy={busy} path={`${base}/canvases/${active.id}`} register={register} />
              </div>
            ) : (
              <Notes key={project.id} draft={draft} setDraft={setDraft} dirty={dirty} busy={busy} onSave={() => run(saveNotes)} />
            )}
          </main>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
