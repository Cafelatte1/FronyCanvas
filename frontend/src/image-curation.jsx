import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { generationFields } from "../../shared/image-meta.mjs";
import {
  finalCandidates, lineage, locate, maxPicks, maxRefine, maxRetrieval, picks, retrievalCode, summary,
} from "../../shared/image-set.mjs";
import { fileUrl, uploadBody } from "./image-files.js";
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
// The steps as the owner names them (FCV-068); the API and MCP keep calling them retrieval and refine, and a
// focus `picked`. Any image can be the final one, so 최종 is a mark rather than a step (FCV-070).
const stepNames = { 1: t("시안"), 2: t("다듬기") };
const stepMarks = { 1: "①", 2: "②" };

// The card's compact line: "시안 12/20 · 포커스 2 · 다듬기 7", or null without candidates.
export function imageStatus(set) {
  if (!set?.retrieval.length) return null;
  const { retrieval, picked, refine } = summary(set);
  return t("시안 {retrieval}/{max} · 포커스 {picked} · 다듬기 {refine}", { retrieval, max: maxRetrieval, picked, refine });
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

function MetaPanel({ item, info, set }) {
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
  const known = generationFields.filter(({ key }) => generation[key] !== undefined);
  return (
    <aside className="curation-meta" aria-label={t("이미지 메타정보")}>
      <h3>{t("{code} 정보", { code: item.code })}</h3>
      <div className="curation-meta-label">{t("생성")}</div>
      {known.length ? (
        <dl>
          {known.map(({ key }) => (
            <div key={key} className={wideFields.has(key) ? "is-wide" : undefined}>
              <dt>{fieldLabels[key]}</dt><dd>{fieldValue(key, generation[key], set)}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="curation-muted">{t("생성 정보가 없어요.")}</p>}
      {extra.length > 0 && <>
        <div className="curation-meta-label">{t("추가 정보")}</div>
        <dl>{extra.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl>
      </>}
      <div className="curation-meta-label">{t("파일")}</div>
      {info ? (
        <dl>
          <div><dt>{t("저장 크기")}</dt><dd>{info.stored.width} × {info.stored.height} · WebP</dd></div>
          <div><dt>{t("저장 용량")}</dt><dd>{formatBytes(info.stored.bytes)}</dd></div>
          <div><dt>{t("원본")}</dt><dd>{typeName(info.original.mimeType)} · {formatBytes(info.original.bytes)}</dd></div>
          {info.original.name && <div><dt>{t("원본 이름")}</dt><dd>{info.original.name}</dd></div>}
        </dl>
      ) : <p className="curation-muted">{t("파일 정보를 불러오지 못했어요.")}</p>}
      <div className="curation-meta-label">{t("계보")}</div>
      <p className="curation-lineage-line">{lineage(set, item.file) ?? t("이 노드의 후보 밖 이미지")}</p>
    </aside>
  );
}

// A 4:5 tile. On 시안 a click focuses the image (or lets it go) and shows it; on 다듬기 it only shows it.
function Tile({ item, src, current, compared, final, focusing, onSelect }) {
  return (
    <button type="button" className={`curation-tile${current ? " is-current" : ""}${compared ? " is-compared" : ""}${final ? " is-final" : ""}${item.picked ? " is-focused" : ""}`}
      aria-label={focusing ? t("{code} 포커스", { code: item.code }) : t("{code} 보기", { code: item.code })}
      aria-pressed={focusing ? item.picked : undefined} aria-current={current ? "true" : undefined} data-file={item.file}
      onClick={() => onSelect(item)}>
      <img src={src} alt="" draggable={false} />
      <span className="curation-tile-code">
        {item.code}
        {item.refines > 0 && <span className="curation-tile-links" title={t("다듬은 이미지 {count}장", { count: item.refines })}> +{item.refines}</span>}
      </span>
      <span className="curation-tags">
        {item.picked && <span className="curation-tag tag-pick">{t("포커스")}</span>}
        {final && <span className="curation-tag tag-final">{t("★ 최종")}</span>}
        {compared && <span className="curation-tag tag-compare">{t("비교")}</span>}
      </span>
    </button>
  );
}

function AddTile({ label, full, hint, inlineHint = true, onPick }) {
  return (
    <div className="curation-add-wrap">
      <button type="button" className="curation-add" disabled={full} onClick={onPick} aria-label={label}
        title={full ? hint : label}>
        <span aria-hidden="true">＋</span>
        <span>{full ? t("가득 참") : t("이미지 추가")}</span>
      </button>
      {full && inlineHint && <span className="curation-add-hint">{hint}</span>}
    </div>
  );
}

// The full-screen view for one node's candidates (FCV-024): 시안, where up to four are focused, and 다듬기, where
// each focused image leads a row of the images refined from it (FCV-070). Any image can be made the final one.
// `refresh` changes when the node's set changed elsewhere (an `images` event, FCV-025), to load it again.
export function ImageCuration({ path, projectPath, node, choose, onSet, close, refresh }) {
  const base = `${path}/images/${node.id}`;
  const finalId = node.image;
  const root = useRef(null);
  const fileInput = useRef(null);
  const addTarget = useRef(null);
  const [set, setSet] = useState(null);
  const [meta, setMeta] = useState({});
  const [step, setStep] = useState(1);
  const [focus, setFocus] = useState(null);
  const [compare, setCompare] = useState([]);
  const [layout, setLayout] = useState("one");
  const [filter, setFilter] = useState("all");
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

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

  // Every image with its code, whether it is focused and how many images were refined from it.
  const all = useMemo(() => !set ? [] : finalCandidates(set).map((item) => ({
    ...item,
    picked: !item.parent && Boolean(set.retrieval.find((entry) => entry.file === item.file)?.picked),
    refines: item.parent ? 0 : set.refine[item.file]?.length ?? 0,
  })), [set]);
  // 다듬기 rows: the focused images, then any other image something was refined from.
  const groups = useMemo(() => !set ? [] : [
    ...picks(set), ...set.retrieval.filter((item) => !item.picked && set.refine[item.file]?.length),
  ], [set]);
  const items = useMemo(() => step === 1
    ? all.filter((item) => !item.parent && (filter === "all" || item.picked))
    : groups.flatMap((group) => all.filter((item) => (item.parent ?? item.file) === group.file)), [all, groups, step, filter]);

  const current = items.find((item) => item.file === focus) ?? items[0] ?? null;
  const known = (file) => all.find((item) => item.file === file) ?? null;
  const srcOf = (item, thumb) => fileUrl(projectPath, item.file, { thumb });

  const shown = useMemo(() => {
    if (!current) return [];
    if (layout === "one") return [current];
    const pinned = compare.map(known).filter(Boolean);
    let pair;
    if (pinned.length >= 2) pair = pinned.slice(0, 2);
    else if (pinned.length === 1) pair = [pinned[0], current.file === pinned[0].file ? items.find((item) => item.file !== current.file) : current];
    else pair = [current, items[items.indexOf(current) + 1] ?? items.find((item) => item.file !== current.file)];
    return pair.filter(Boolean);
  }, [current, layout, compare, items, all]);

  function keepFocus() {
    requestAnimationFrame(() => {
      if (root.current && !root.current.contains(document.activeElement)) root.current.focus({ preventScroll: true });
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

  function goTo(next) {
    setStep(next);
    setFocus(null);
    setProblem("");
    setNotice("");
  }

  const togglePick = (item) => run(async () => {
    apply(await request(`${base}/retrieval/${item.file}/picked`, "PUT", { picked: !item.picked }));
  });

  const remove = (item) => run(async () => {
    apply(await request(item.parent ? `${base}/refine/${item.parent}/${item.file}` : `${base}/retrieval/${item.file}`, "DELETE"));
    setCompare((list) => list.filter((file) => file !== item.file));
  });

  function makeFinal(item) {
    if (!item) return;
    choose(item.file);
    setNotice(t("최종 이미지: {code}", { code: item.code }));
  }

  function toggleCompare(item) {
    setCompare((list) => list.includes(item.file) ? list.filter((file) => file !== item.file) : [...list, item.file].slice(-2));
  }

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

  function dropFiles(event) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    const files = [...event.dataTransfer.files];
    if (!files.length) return;
    if (step === 1) addFiles(files, null);
    else if (groups.length) {
      const parent = event.target.closest?.("[data-pick]")?.dataset.pick ?? current?.parent ?? current?.file;
      addFiles(files, parent);
    } else setProblem(t("먼저 시안에서 포커스하세요."));
  }

  function keyboard(event) {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest?.("input,textarea,select,[contenteditable]")) return;
    const index = current ? items.indexOf(current) : -1;
    let handled = true;
    switch (event.code === "Space" ? "Space" : event.key === "Escape" ? "Escape" : event.key.startsWith("Arrow") ? event.key : event.code) {
      case "Escape": close(); break;
      case "ArrowLeft": if (index > 0) setFocus(items[index - 1].file); break;
      case "ArrowRight": if (index >= 0 && index < items.length - 1) setFocus(items[index + 1].file); break;
      case "KeyP": if (current && !current.parent && !busy) togglePick(current); break;
      case "KeyF": makeFinal(current); break;
      case "Space": if (current) toggleCompare(current); break;
      case "Digit1": goTo(1); break;
      case "Digit2": goTo(2); break;
      default: handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  const counts = set ? summary(set) : { retrieval: 0, picked: 0, refine: 0 };
  const finalCode = finalId ? known(finalId)?.code ?? t("후보 밖 이미지") : t("미정");
  const stepDetail = {
    1: t("{retrieval}/{max} · 포커스 {picked}/{maxPicks}", { retrieval: counts.retrieval, max: maxRetrieval, picked: counts.picked, maxPicks }),
    2: `${counts.refine}`,
  };
  const stepDone = { 1: counts.picked > 0, 2: counts.refine > 0 };

  function figureActions(item) {
    const isFinal = item.file === finalId;
    return (
      <>
        {!item.parent && (
          <button type="button" className={`curation-pill${item.picked ? " is-on" : ""}`} aria-pressed={item.picked}
            disabled={busy} onClick={() => togglePick(item)}>{t("포커스")}</button>
        )}
        <button type="button" className="curation-ghost" disabled={busy} onClick={() => remove(item)}>{t("후보에서 빼기")}</button>
        <button type="button" className={`curation-final${isFinal ? " is-final" : ""}`} onClick={() => makeFinal(item)}
          aria-pressed={isFinal}>
          {isFinal ? t("★ 최종") : t("최종으로")}
        </button>
      </>
    );
  }

  const tile = (item) => (
    <Tile key={item.file} item={item} src={srcOf(item, true)} current={item.file === current?.file}
      compared={compare.includes(item.file)} final={item.file === finalId} focusing={step === 1}
      onSelect={(chosen) => {
        setFocus(chosen.file);
        if (step === 1 && !busy) togglePick(chosen);
        else keepFocus();
      }} />
  );

  let strip;
  if (!set) strip = <p className="curation-muted">{t("불러오는 중…")}</p>;
  else if (step === 1) {
    const full = set.retrieval.length >= maxRetrieval;
    const hint = t("시안은 {max}장까지예요. 하나를 빼면 더 넣을 수 있어요.", { max: maxRetrieval });
    strip = (
      <>
        <h4 className="curation-strip-head">
          {t("시안 {count}/{max}", { count: set.retrieval.length, max: maxRetrieval })} · {t("눌러서 {max}장까지 포커스", { max: maxPicks })}
          {full && <span> · {hint}</span>}
        </h4>
        <div className="curation-grid">
          {items.map(tile)}
          <AddTile label={t("시안 이미지 추가")} full={full} hint={hint} inlineHint={false} onPick={() => pickFiles(null)} />
        </div>
      </>
    );
  } else {
    strip = groups.length ? (
      <div className="curation-groups">
        {groups.map((group) => {
          const code = retrievalCode(set, group.file);
          const refines = set.refine[group.file] ?? [];
          const row = items.filter((item) => (item.parent ?? item.file) === group.file);
          return (
            <section key={group.file} className="curation-group" data-pick={group.file} aria-label={t("{code}에서 다듬은 이미지", { code })}>
              <h4>
                {t("{code}에서 다듬은 {count}/{max}", { code, count: refines.length, max: maxRefine })}
                {!group.picked && <span> · {t("포커스 밖")}</span>}
              </h4>
              <div className="curation-row">
                {tile(row[0])}
                <span className="curation-row-arrow" aria-hidden="true">→</span>
                {row.slice(1).map(tile)}
                <AddTile label={t("{code}에 다듬은 이미지 추가", { code })} full={refines.length >= maxRefine}
                  hint={t("시안 하나에 다듬은 이미지는 {max}장까지예요.", { max: maxRefine })} onPick={() => pickFiles(group.file)} />
              </div>
            </section>
          );
        })}
      </div>
    ) : (
      <div className="curation-empty">
        <p>{t("아직 포커스한 시안이 없어요. 시안에서 {max}장까지 포커스하면 여기서 다듬은 이미지를 모아요.", { max: maxPicks })}</p>
        <button type="button" className="board-tool" onClick={() => goTo(1)}>{t("시안으로 가기")}</button>
      </div>
    );
  }

  const emptyStage = !set ? "" : step === 1
    ? (filter === "picked" ? t("포커스한 이미지가 없어요.") : t("아직 이미지가 없어요. 이미지 추가를 누르거나 파일을 끌어다 놓으세요."))
    : t("포커스한 시안이 생기면 크게 볼 수 있어요.");

  return (
    <div className="curation" role="dialog" aria-modal="true" aria-label={t("이미지 작업")} tabIndex={-1} ref={root}
      onKeyDown={keyboard}
      onKeyUp={(event) => {
        if (event.code === "Space" && !event.target.closest?.("input,textarea,select,[contenteditable]")) event.preventDefault();
      }}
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
        <nav aria-label={t("단계")} className="curation-steps">
          {[1, 2].map((n) => (
            <React.Fragment key={n}>
              {n > 1 && <span className="curation-step-rule" aria-hidden="true" />}
              <button type="button" className={`curation-step${stepDone[n] ? " is-done" : ""}`}
                aria-current={step === n ? "step" : undefined} onClick={() => goTo(n)}>
                {stepMarks[n]} {stepNames[n]} <span className="curation-step-detail">{stepDetail[n]}</span>
              </button>
            </React.Fragment>
          ))}
        </nav>
        <p className={`curation-final-status${finalId ? " is-set" : ""}`}>{t("최종")} <strong>{finalCode}</strong></p>
        <button type="button" className="board-tool curation-close" onClick={close}>{t("닫기")}</button>
      </header>
      <div className="curation-main">
        <section className="curation-work" aria-label={stepNames[step]}>
          <div className="curation-bar">
            <span className="curation-muted">{t("보기")}</span>
            <button type="button" className={`curation-pill${layout === "one" ? " is-on" : ""}`} aria-pressed={layout === "one"}
              onClick={() => setLayout("one")}>{t("한 장")}</button>
            <button type="button" className={`curation-pill${layout === "two" ? " is-on" : ""}`} aria-pressed={layout === "two"}
              onClick={() => setLayout("two")}>{t("두 장 비교")}</button>
            {step === 1 && <>
              <span className="curation-bar-gap" />
              <button type="button" className={`curation-pill${filter === "all" ? " is-on" : ""}`} aria-pressed={filter === "all"}
                onClick={() => setFilter("all")}>{t("전체")}</button>
              <button type="button" className={`curation-pill${filter === "picked" ? " is-on" : ""}`} aria-pressed={filter === "picked"}
                onClick={() => setFilter("picked")}>{t("포커스만")}</button>
            </>}
            {compare.length > 0 && <span className="curation-compare-list">
              <span className="curation-muted">{t("비교")}</span>
              {compare.map((file) => <span key={file} className="curation-chip">{known(file)?.code ?? file.slice(0, 8)}</span>)}
            </span>}
          </div>
          {problem && <p className="curation-problem" role="alert">{t(problem)}</p>}
          <p className="curation-notice" role="status">{notice}</p>
          <div className={`curation-stage${shown.length === 2 ? " is-two" : ""}`}>
            {shown.length ? shown.map((item) => (
              <figure key={item.file} className={`curation-figure${item.file === current?.file ? " is-current" : ""}`}>
                <div className="curation-frame">
                  <img src={srcOf(item, false)} alt={t("{code} 미리보기", { code: item.code })} draggable={false} />
                </div>
                <figcaption>
                  <strong>{item.code}</strong>
                  <span className="curation-muted">
                    {item.parent ? lineage(set, item.file) : item.picked ? t("포커스한 시안") : ""}
                  </span>
                  <span className="curation-figure-actions">{figureActions(item)}</span>
                </figcaption>
              </figure>
            )) : <p className="curation-stage-empty curation-muted">{emptyStage}</p>}
          </div>
          <section className={`curation-strip${step === 2 ? " is-rows" : ""}`} aria-label={t("{step} 후보", { step: stepNames[step] })}>{strip}</section>
          <p className="curation-keys">
            <span><kbd>←</kbd> <kbd>→</kbd> {t("이동")}</span>
            <span><kbd>Space</kbd> {t("비교에 넣기")}</span>
            <span><kbd>P</kbd> {t("포커스")}</span>
            <span><kbd>F</kbd> {t("최종")}</span>
            <span><kbd>1</kbd> <kbd>2</kbd> {t("단계 전환")}</span>
            <span><kbd>Esc</kbd> {t("닫기")}</span>
          </p>
        </section>
        <MetaPanel item={current} info={current ? meta[current.file] : null} set={set ?? { retrieval: [], refine: {} }} />
      </div>
    </div>
  );
}
