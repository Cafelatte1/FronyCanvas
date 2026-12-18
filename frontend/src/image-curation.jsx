import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { generationFields, imageNameLimit } from "../../shared/image-meta.mjs";
import { finalCandidates, lineage, locate, summary } from "../../shared/image-set.mjs";
import { fileUrl, uploadBody } from "./image-files.js";
import { MarkdownText } from "./markdown.jsx";
import { request } from "./storage.js";
import { t } from "./i18n.js";
import "./image-curation.css";

// Labels for every known `generation` field, in shared/image-meta.mjs order.
const fieldLabels = {
  model: t("모델"), provider: t("제공처"), tool: t("도구"), toolVersion: t("버전"), createdAt: t("생성 시각"), prompt: t("프롬프트"),
  negativePrompt: t("제외 프롬프트"), seed: t("시드"), size: t("크기"), quality: t("품질"), style: t("스타일"), upscale: t("업스케일"),
  references: t("참조"),
};
const wideFields = new Set(["prompt", "negativePrompt"]);

// "총 19장 · 시안 12 · 다듬기 7": the card's compact line and the view's count, or null without candidates; there is
// no limit to count against (FCV-079). The app names the API's retrieval and refine 시안 and 다듬기 (FCV-068).
const countLine = ({ retrieval, refine }) => t("총 {total}장 · 시안 {retrieval} · 다듬기 {refine}", { total: retrieval + refine, retrieval, refine });
export function imageStatus(set) {
  return set?.retrieval.length ? countLine(summary(set)) : null;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const typeName = (mimeType) => mimeType?.replace(/^image\//, "").toUpperCase() ?? "—";

function fieldValue(key, value, set) {
  if (key === "createdAt") return formatTime(value);
  if (key === "upscale") return `${value}×`;
  if (key === "references") {
    return value.length ? value.map((id) => locate(set, id)?.code ?? id.slice(0, 12)).join(", ") : t("없음");
  }
  return String(value);
}

// A box of long text (a prompt, the node's body) that folds under its label and scrolls past one height,
// the same for each, so a long one never pushes the rest of the panel away (FCV-075).
function Fold({ label, open, onToggle, className = "", children }) {
  return (
    <details className="curation-fold" open={open} onToggle={(event) => onToggle(event.currentTarget.open)}>
      <summary>{label}</summary>
      <div className={`curation-fold-box ${className}`.trim()}>{children}</div>
    </details>
  );
}

// The image's name (FCV-099), saved on Enter or when the field is left; Escape puts the saved name back. An
// empty name shows the node's Draft code, which the empty field shows as its placeholder.
function NameField({ item, name, onRename }) {
  const [value, setValue] = useState(name);
  useEffect(() => setValue(name), [name]);
  return (
    <input className="curation-name-input" aria-label={t("이미지 이름")} value={value} maxLength={imageNameLimit}
      placeholder={item.code} spellCheck={false}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => { if (value.trim() !== name) onRename(item.file, value); }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setValue(name);
        }
      }} />
  );
}

function MetaPanel({ item, info, set, folds, onFold, onRename }) {
  if (!item) {
    return (
      <aside className="curation-meta" aria-label={t("이미지 메타정보")}>
        <h3>{t("이미지 정보")}</h3>
        <p className="curation-muted">{t("이미지를 고르면 생성 정보와 파일 정보가 여기 나와요.")}</p>
      </aside>
    );
  }
  const generation = info?.generation ?? {};
  const extra = Object.entries(info?.extra ?? {});
  const known = generationFields.filter(({ key }) => generation[key] !== undefined && !wideFields.has(key));
  const wide = generationFields.filter(({ key }) => generation[key] !== undefined && wideFields.has(key));
  return (
    <aside className="curation-meta" aria-label={t("이미지 메타정보")}>
      <h3>{t("{code} 정보", { code: item.code })}</h3>
      <div className="curation-meta-label">{t("생성")}</div>
      {known.length > 0 && (
        <dl>{known.map(({ key }) => <div key={key}><dt>{fieldLabels[key]}</dt><dd>{fieldValue(key, generation[key], set)}</dd></div>)}</dl>
      )}
      {wide.map(({ key }) => (
        <Fold key={key} label={fieldLabels[key]} open={folds[key] ?? false} onToggle={(open) => onFold(key, open)} className="curation-prompt">
          {generation[key]}
        </Fold>
      ))}
      {!known.length && !wide.length && <p className="curation-muted">{t("생성 정보가 없어요.")}</p>}
      {extra.length > 0 && <>
        <div className="curation-meta-label">{t("추가 정보")}</div>
        <dl>{extra.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl>
      </>}
      <div className="curation-meta-label">{t("파일")}</div>
      {info ? (
        <dl>
          <div><dt>{t("이름")}</dt><dd><NameField key={item.file} item={item} name={info.original.name ?? ""} onRename={onRename} /></dd></div>
          <div><dt>{t("저장 크기")}</dt><dd>{info.stored.width} × {info.stored.height} · WebP</dd></div>
          <div><dt>{t("저장 용량")}</dt><dd>{formatBytes(info.stored.bytes)}</dd></div>
          <div><dt>{t("원본")}</dt><dd>{typeName(info.original.mimeType)} · {formatBytes(info.original.bytes)}</dd></div>
        </dl>
      ) : <p className="curation-muted">{t("파일 정보를 불러오지 못했어요.")}</p>}
      <div className="curation-meta-label">{t("계보")}</div>
      <p className="curation-lineage-line">{lineage(set, item.file) ?? t("이 노드의 후보 밖 이미지")}</p>
    </aside>
  );
}

// The node the images are for, to judge them against: title, type, props and the body rendered as on the card.
function NodePanel({ node, folds, onFold }) {
  return (
    <section className="curation-meta curation-node" aria-label={t("노드 정보")}>
      <div className="curation-meta-label">{t("노드")}</div>
      <h3>{node.title || t("제목 없는 노드")}</h3>
      {node.type && <span className="type-chip">{node.type}</span>}
      {node.props.length > 0 && (
        <dl>{node.props.map(({ key, value }) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
      )}
      {node.body ? (
        <Fold label={t("본문")} open={folds.body ?? true} onToggle={(open) => onFold("body", open)} className="curation-node-body">
          <div className="canvas-markdown"><MarkdownText preserveBlankLines>{node.body}</MarkdownText></div>
        </Fold>
      ) : <p className="curation-muted">{t("본문이 없어요.")}</p>}
    </section>
  );
}

// A 4:5 tile showing the whole image; a click only shows it large (FCV-072).
// `related` marks the draft of a refined image being shown; `links` adds how many were refined from it.
function Tile({ item, src, current, related, final, links, onSelect }) {
  return (
    <button type="button" className={`curation-tile${current ? " is-current" : ""}${related ? " is-related" : ""}${final ? " is-final" : ""}`}
      aria-label={t("{code} 보기", { code: item.code })} aria-current={current ? "true" : undefined} data-file={item.file}
      onClick={() => onSelect(item)}>
      <img src={src} alt="" draggable={false} />
      <span className="curation-tile-code">
        {item.code}
        {links && item.refines > 0 && <span className="curation-tile-links" title={t("다듬은 이미지 {count}장", { count: item.refines })}> +{item.refines}</span>}
      </span>
      {final && <span className="curation-tag">{t("★ 최종")}</span>}
    </button>
  );
}

function AddTile({ label, text, onPick }) {
  return (
    <button type="button" className="curation-add" onClick={onPick} aria-label={label} title={label}>
      <span aria-hidden="true">＋</span>
      <span>{text}</span>
    </button>
  );
}

// The full-screen view for one node's candidates (FCV-024), one screen since FCV-072: the drafts (시안) down the
// left, the chosen image large in the middle with its draft and the images refined from it (다듬기) under it,
// and the node beside the image's details on the right. A click only shows an image; any image can be the
// final one (FCV-070).
// `refresh` changes when the node's set changed elsewhere (an `images` event, FCV-025), to load it again.
export function ImageCuration({ path, projectPath, node, choose, onSet, close, refresh }) {
  const base = `${path}/images/${node.id}`;
  const finalId = node.image;
  const root = useRef(null);
  const rail = useRef(null);
  const fileInput = useRef(null);
  const addTarget = useRef(null);
  const [set, setSet] = useState(null);
  const [meta, setMeta] = useState({});
  const [focus, setFocus] = useState(finalId ?? null);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  // Which long boxes are open, kept while the view is open: the prompts folded, the node's body open (FCV-075).
  const [folds, setFolds] = useState({});
  const fold = (key, open) => setFolds((current) => current[key] === open ? current : { ...current, [key]: open });

  function apply(answer) {
    setSet(answer.set);
    setMeta((previous) => ({ ...previous, ...answer.meta }));
    onSet(answer.set);
  }

  useLayoutEffect(() => { root.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    let live = true;
    request(base).then((answer) => { if (live) apply(answer); }).catch((error) => { if (live) setProblem(error.message); });
    return () => { live = false; };
  }, [base, refresh]);

  // Every image in order, each draft followed by what was refined from it, with how many that is.
  const all = useMemo(() => !set ? [] : finalCandidates(set).map((item) => ({
    ...item, refines: item.parent ? 0 : set.refine[item.file]?.length ?? 0,
  })), [set]);
  const drafts = all.filter((item) => !item.parent);
  const current = all.find((item) => item.file === focus) ?? drafts[0] ?? null;
  const draft = current ? all.find((item) => item.file === (current.parent ?? current.file)) : null;
  const family = draft ? all.filter((item) => (item.parent ?? item.file) === draft.file) : [];
  const srcOf = (item, thumb) => fileUrl(projectPath, item.file, { thumb });

  // Keep the current draft's tile in view when the rail scrolls (20 drafts do not fit).
  useEffect(() => {
    if (draft) rail.current?.querySelector(`[data-file="${draft.file}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [draft?.file]);

  // Keys keep working after a click: the view takes focus back when it left it, or when it sits on a button
  // the change disabled, which WebKit leaves focused (removing a refined image shows its draft, whose remove
  // button is off).
  function keepFocus() {
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (root.current && (!root.current.contains(active) || active.disabled)) root.current.focus({ preventScroll: true });
    });
  }

  async function run(action) {
    setProblem("");
    setNotice("");
    setBusy(true);
    try {
      await action();
    } catch (error) {
      setProblem(error.message);
    } finally {
      setBusy(false);
      keepFocus();
    }
  }

  // After a removal show the draft a refined image came from, or the draft beside a removed one.
  const remove = (item) => run(async () => {
    const index = drafts.indexOf(item);
    const next = item.parent ?? (drafts[index + 1] ?? drafts[index - 1])?.file ?? null;
    apply(await request(item.parent ? `${base}/refine/${item.parent}/${item.file}` : `${base}/retrieval/${item.file}`, "DELETE"));
    setFocus(next);
  });

  function makeFinal(item) {
    if (!item) return;
    choose(item.file);
    setNotice(t("최종 이미지: {code}", { code: item.code }));
  }

  // A name belongs to the file, so every node showing it gets it (FCV-099).
  const rename = (file, name) => run(async () => {
    const info = await request(`${projectPath}/files/${file}/meta`, "PATCH", { name });
    setMeta((previous) => ({ ...previous, [file]: info }));
  });

  const addFiles = (files, parent) => run(async () => {
    for (const file of files) {
      const answer = await request(parent ? `${base}/refine/${parent}` : `${base}/retrieval`, "POST", await uploadBody(file));
      apply(answer);
      const list = parent ? answer.set.refine[parent] : answer.set.retrieval;
      setFocus(list.at(-1)?.file ?? null);
    }
  });

  function pickFiles(parent) {
    addTarget.current = parent;
    fileInput.current.click();
  }

  // A drop on the row under the image adds what was refined from its draft; anywhere else, drafts.
  function dropFiles(event) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    const files = [...event.dataTransfer.files];
    if (files.length) addFiles(files, event.target.closest?.("[data-refine-of]")?.dataset.refineOf ?? null);
  }

  function keyboard(event) {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest?.("input,textarea,select,[contenteditable]")) return;
    const index = current ? all.indexOf(current) : -1;
    let handled = true;
    switch (event.key === "Escape" ? "Escape" : event.key.startsWith("Arrow") ? event.key : event.code) {
      case "Escape": close(); break;
      case "ArrowLeft": if (index > 0) setFocus(all[index - 1].file); break;
      case "ArrowRight": if (index >= 0 && index < all.length - 1) setFocus(all[index + 1].file); break;
      case "KeyF": makeFinal(current); break;
      default: handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  const finalCode = finalId ? locate(set ?? { retrieval: [], refine: {} }, finalId)?.code ?? t("후보 밖 이미지") : t("미정");
  const show = (item) => { setFocus(item.file); keepFocus(); };
  const tile = (item, links = true) => (
    <Tile key={item.file} item={item} src={srcOf(item, true)} current={item.file === current?.file}
      related={Boolean(current?.parent) && item.file === current.parent} final={item.file === finalId} links={links} onSelect={show} />
  );
  const refines = draft ? set.refine[draft.file] ?? [] : [];
  const isFinal = current?.file === finalId;

  return (
    <div className="curation" role="dialog" aria-modal="true" aria-label={t("이미지 작업")} tabIndex={-1} ref={root}
      onKeyDown={keyboard}
      onDragOver={(event) => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); }}
      onDrop={dropFiles}>
      <input ref={fileInput} type="file" hidden multiple accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={(event) => {
          const files = [...event.target.files];
          event.target.value = "";
          if (files.length) addFiles(files, addTarget.current);
        }} />
      <header className="curation-head">
        <h2><span>{node.title || t("제목 없는 노드")}</span> · {t("이미지 작업")}</h2>
        <p className="curation-count">{set && (imageStatus(set) ?? countLine({ retrieval: 0, refine: 0 }))}</p>
        <p className="curation-notice" role="status">{notice}</p>
        <p className={`curation-final-status${finalId ? " is-set" : ""}`}>{t("최종")} <strong>{finalCode}</strong></p>
        <button type="button" className="board-tool curation-close" onClick={close}>{t("닫기")}</button>
      </header>
      <div className="curation-main">
        <nav className="curation-rail" aria-label={t("시안")} ref={rail}>
          <h3>{t("시안 {count}장", { count: set?.retrieval.length ?? 0 })}</h3>
          <div className="curation-rail-grid">
            {drafts.map((item) => tile(item))}
            <AddTile label={t("시안 이미지 추가")} text={t("이미지 추가")} onPick={() => pickFiles(null)} />
          </div>
        </nav>
        <section className="curation-work" aria-label={t("이미지")}>
          {problem && <p className="curation-problem" role="alert">{t(problem)}</p>}
          {current ? (
            <figure className="curation-figure">
              <div className="curation-stage">
                <img src={srcOf(current, false)} alt={t("{code} 미리보기", { code: current.code })} draggable={false} />
              </div>
              <figcaption>
                <strong>{current.code}</strong>
                {meta[current.file]?.original.name && <span className="curation-name">{meta[current.file].original.name}</span>}
                <span className="curation-muted">
                  {current.parent ? t("{code}에서 다듬은 이미지", { code: current.parentCode }) : t("시안")}
                </span>
                <span className="curation-figure-actions">
                  {/* The stored WebP under the image's name, else the node's title and code (FCV-100). */}
                  <a className="curation-ghost" download
                    href={`${fileUrl(projectPath, current.file)}/download?fallback=${encodeURIComponent([node.title, current.code].filter(Boolean).join("-"))}`}>
                    {t("다운로드")}
                  </a>
                  <button type="button" className="curation-ghost" disabled={busy || current.refines > 0}
                    title={current.refines > 0 ? t("다듬은 이미지를 먼저 빼세요") : undefined}
                    onClick={() => remove(current)}>{t("후보에서 빼기")}</button>
                  <button type="button" className={`curation-final${isFinal ? " is-final" : ""}`} aria-pressed={isFinal}
                    onClick={() => makeFinal(current)}>{isFinal ? t("★ 최종") : t("최종으로")}</button>
                </span>
              </figcaption>
            </figure>
          ) : (
            <p className="curation-stage curation-stage-empty curation-muted">
              {set ? t("아직 이미지가 없어요. 이미지 추가를 누르거나 파일을 끌어다 놓으세요.") : t("불러오는 중…")}
            </p>
          )}
          {draft && (
            <section className="curation-family" data-refine-of={draft.file} aria-label={t("{code}에서 다듬은 이미지", { code: draft.code })}>
              <h3>
                {draft.code} <span className="curation-muted">· {refines.length
                  ? t("다듬은 이미지 {count}장", { count: refines.length })
                  : t("아직 다듬은 이미지가 없어요. ＋로 붙여요.")}</span>
              </h3>
              <div className="curation-row">
                {tile(family[0], false)}
                <span className="curation-row-arrow" aria-hidden="true">→</span>
                {family.slice(1).map((item) => tile(item))}
                <AddTile label={t("{code}에 다듬은 이미지 추가", { code: draft.code })} text={t("다듬은 이미지")}
                  onPick={() => pickFiles(draft.file)} />
              </div>
            </section>
          )}
        </section>
        <div className="curation-side">
          <NodePanel node={node} folds={folds} onFold={fold} />
          <MetaPanel item={current} info={current ? meta[current.file] : null} set={set ?? { retrieval: [], refine: {} }} folds={folds} onFold={fold} onRename={rename} />
        </div>
      </div>
    </div>
  );
}
