import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { generationFields } from "../../shared/image-meta.mjs";
import {
  finalCandidates, lineage, locate, maxPicks, maxRefine, maxRetrieval, picks, retrievalCode, summary,
} from "../../shared/image-set.mjs";
import { fileUrl, uploadBody } from "./image-files.js";
import { request } from "./storage.js";
import "./image-curation.css";

// Korean labels for every known `generation` field, in shared/image-meta.mjs order.
const fieldLabels = {
  model: "모델", provider: "제공처", tool: "도구", toolVersion: "버전", createdAt: "생성 시각", prompt: "프롬프트",
  negativePrompt: "제외 프롬프트", seed: "시드", size: "크기", quality: "품질", style: "스타일", upscale: "업스케일",
  references: "참조",
};
const wideFields = new Set(["prompt", "negativePrompt"]);
const stepNames = { 1: "Retrieval", 2: "Refine", 3: "최종" };
const stepMarks = { 1: "①", 2: "②", 3: "③" };
const sha256 = /^[0-9a-f]{64}$/;

// The card's compact line: "Retrieval 12/20 · 찜 2 · Refine 7", or null without candidates.
export function imageStatus(set) {
  if (!set?.retrieval.length) return null;
  const { retrieval, picked, refine } = summary(set);
  return `Retrieval ${retrieval}/${maxRetrieval} · 찜 ${picked} · Refine ${refine}`;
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
    return value.length ? value.map((id) => locate(set, id)?.code ?? id.slice(0, 12)).join(", ") : "없음";
  }
  return String(value);
}

function MetaPanel({ item, info, set }) {
  if (!item) {
    return (
      <aside className="curation-meta" aria-label="이미지 메타정보">
        <h3>이미지 정보</h3>
        <p className="curation-muted">이미지를 고르면 생성 정보와 파일 정보가 여기 나와요.</p>
      </aside>
    );
  }
  const generation = info?.generation ?? {};
  const extra = Object.entries(info?.extra ?? {});
  const known = generationFields.filter(({ key }) => generation[key] !== undefined);
  return (
    <aside className="curation-meta" aria-label="이미지 메타정보">
      <h3>{item.code} 정보</h3>
      <div className="curation-meta-label">생성</div>
      {known.length ? (
        <dl>
          {known.map(({ key }) => (
            <div key={key} className={wideFields.has(key) ? "is-wide" : undefined}>
              <dt>{fieldLabels[key]}</dt><dd>{fieldValue(key, generation[key], set)}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="curation-muted">생성 정보가 없어요.</p>}
      {extra.length > 0 && <>
        <div className="curation-meta-label">추가 정보</div>
        <dl>{extra.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl>
      </>}
      <div className="curation-meta-label">파일</div>
      {info ? (
        <dl>
          <div><dt>저장 크기</dt><dd>{info.stored.width} × {info.stored.height} · WebP</dd></div>
          <div><dt>저장 용량</dt><dd>{formatBytes(info.stored.bytes)}</dd></div>
          <div><dt>원본</dt><dd>{typeName(info.original.mimeType)} · {formatBytes(info.original.bytes)}</dd></div>
          {info.original.name && <div><dt>원본 이름</dt><dd>{info.original.name}</dd></div>}
        </dl>
      ) : <p className="curation-muted">파일 정보를 불러오지 못했어요.</p>}
      <div className="curation-meta-label">계보</div>
      <p className="curation-lineage-line">{lineage(set, item.file) ?? "이 노드의 후보 밖 이미지"}</p>
    </aside>
  );
}

function Tile({ item, src, current, compared, final, onSelect }) {
  return (
    <button type="button" className={`curation-tile${current ? " is-current" : ""}${compared ? " is-compared" : ""}${final ? " is-final" : ""}`}
      aria-label={`${item.code} 보기`} aria-current={current ? "true" : undefined} data-file={item.file}
      onClick={() => onSelect(item.file)}>
      <img src={src} alt="" draggable={false} />
      <span className="curation-tile-code">{item.code}</span>
      <span className="curation-tags">
        {item.picked && <span className="curation-tag tag-pick">찜</span>}
        {final && <span className="curation-tag tag-final">★ 최종</span>}
        {compared && <span className="curation-tag tag-compare">비교</span>}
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
        <span>{full ? "가득 참" : "이미지 추가"}</span>
      </button>
      {full && inlineHint && <span className="curation-add-hint">{hint}</span>}
    </div>
  );
}

// The full-screen view for one node's candidates (FCV-024, mockup B): Retrieval → Refine → 최종.
// `refresh` changes when the node's set changed elsewhere (an `images` event, FCV-025), to load it again.
export function ImageCuration({ path, projectPath, node, finalSrc, choose, onSet, close, refresh }) {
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
  // The final may sit outside the set (chosen before, or its pick removed since): fetch its metadata too.
  useEffect(() => {
    if (!finalId || !sha256.test(finalId) || meta[finalId] || !set) return;
    let live = true;
    request(`${projectPath}/files/${finalId}/meta`).then((info) => {
      if (live) setMeta((previous) => ({ ...previous, [finalId]: info }));
    }).catch(() => {});
    return () => { live = false; };
  }, [finalId, meta, projectPath, set]);

  const items = useMemo(() => {
    if (!set) return [];
    if (step === 1) {
      return set.retrieval.filter((item) => filter === "all" || item.picked)
        .map((item) => ({ file: item.file, code: retrievalCode(set, item.file), picked: item.picked, parent: null, parentCode: null }));
    }
    const list = finalCandidates(set).map((item) => ({ ...item, picked: !item.parent }));
    // A final outside the picks and their Refine images (an unpicked Retrieval image, or one chosen before) still shows.
    if (step === 3 && finalId && !list.some((item) => item.file === finalId)) {
      const place = locate(set, finalId);
      list.unshift(place ? { ...place, picked: false }
        : { file: finalId, code: "지금 이미지", picked: false, parent: null, parentCode: null, outside: true });
    }
    return list;
  }, [set, step, filter, finalId]);

  const current = items.find((item) => item.file === focus) ?? items[0] ?? null;
  const known = (file) => {
    if (!set) return null;
    const place = locate(set, file);
    if (place) return { ...place, picked: Boolean(set.retrieval.find((item) => item.file === file)?.picked) && !place.parent };
    return file === finalId ? { file, code: "지금 이미지", picked: false, parent: null, parentCode: null, outside: true } : null;
  };
  const srcOf = (item, thumb) => item.outside && finalSrc ? finalSrc : fileUrl(projectPath, item.file, { thumb });

  const shown = useMemo(() => {
    if (!current) return [];
    if (layout === "one") return [current];
    const pinned = compare.map(known).filter(Boolean);
    let pair;
    if (pinned.length >= 2) pair = pinned.slice(0, 2);
    else if (pinned.length === 1) pair = [pinned[0], current.file === pinned[0].file ? items.find((item) => item.file !== current.file) : current];
    else pair = [current, items[items.indexOf(current) + 1] ?? items.find((item) => item.file !== current.file)];
    return pair.filter(Boolean);
  }, [current, layout, compare, items, set]);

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
    setFocus(next === 3 ? finalId ?? null : null);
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
    if (!item || item.outside) return;
    choose(item.file);
    setNotice(`최종 이미지: ${item.code}`);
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
    else if (step === 2 && set && picks(set).length) {
      const parent = event.target.closest?.("[data-pick]")?.dataset.pick ?? current?.parent ?? current?.file;
      addFiles(files, parent);
    } else setProblem(step === 2 ? "먼저 Retrieval에서 찜하세요." : "최종 단계에서는 이미지를 넣을 수 없어요. Retrieval이나 Refine에 넣으세요.");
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
      case "KeyP": if (current?.picked !== undefined && !current.parent && !current.outside && !busy) togglePick(current); break;
      case "KeyF": makeFinal(current); break;
      case "Space": if (current) toggleCompare(current); break;
      case "Digit1": goTo(1); break;
      case "Digit2": goTo(2); break;
      case "Digit3": goTo(3); break;
      default: handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  const counts = set ? summary(set) : { retrieval: 0, picked: 0, refine: 0 };
  const finalCode = finalId ? (set && locate(set, finalId)?.code) ?? "지금 이미지" : "미정";
  const stepDetail = { 1: `${counts.retrieval}/${maxRetrieval} · 찜 ${counts.picked}/${maxPicks}`, 2: `${counts.refine}`, 3: finalCode };
  const stepDone = { 1: counts.picked > 0, 2: counts.refine > 0, 3: Boolean(finalId) };
  const pickedList = set ? picks(set) : [];

  function figureActions(item) {
    const isFinal = item.file === finalId;
    return (
      <>
        {step === 1 && (
          <button type="button" className={`curation-pill${item.picked ? " is-on" : ""}`} aria-pressed={item.picked}
            disabled={busy} onClick={() => togglePick(item)}>찜</button>
        )}
        {!item.outside && (
          <button type="button" className="curation-ghost" disabled={busy} onClick={() => remove(item)}>후보에서 빼기</button>
        )}
        {!item.outside && (
          <button type="button" className={`curation-final${isFinal ? " is-final" : ""}`} onClick={() => makeFinal(item)}
            aria-pressed={isFinal}>
            {isFinal ? "★ 최종" : step === 3 ? "이걸 최종으로" : "최종으로"}
          </button>
        )}
      </>
    );
  }

  const tile = (item) => (
    <Tile key={item.file} item={item} src={srcOf(item, true)} current={item.file === current?.file}
      compared={compare.includes(item.file)} final={item.file === finalId}
      onSelect={(file) => { setFocus(file); keepFocus(); }} />
  );

  let strip;
  if (!set) strip = <p className="curation-muted">불러오는 중…</p>;
  else if (step === 1) {
    const full = set.retrieval.length >= maxRetrieval;
    const hint = `Retrieval은 ${maxRetrieval}장까지예요. 하나를 빼면 더 넣을 수 있어요.`;
    strip = (
      <>
        <h4 className="curation-strip-head">
          Retrieval {set.retrieval.length}/{maxRetrieval}{full && <span> · {hint}</span>}
        </h4>
        <div className="curation-grid">
          {items.map(tile)}
          <AddTile label="Retrieval 이미지 추가" full={full} hint={hint} inlineHint={false} onPick={() => pickFiles(null)} />
        </div>
      </>
    );
  } else if (step === 2) {
    strip = pickedList.length ? (
      <div className="curation-groups">
        {pickedList.map((pick) => {
          const code = retrievalCode(set, pick.file);
          const refines = set.refine[pick.file] ?? [];
          return (
            <section key={pick.file} className="curation-group" data-pick={pick.file} aria-label={`${code}에서 다듬은 이미지`}>
              <h4>{code}에서 다듬은 {refines.length}/{maxRefine}</h4>
              <div className="curation-row">
                {items.filter((item) => item.file === pick.file && !item.parent || item.parent === pick.file).map(tile)}
                <AddTile label={`${code}에 Refine 이미지 추가`} full={refines.length >= maxRefine}
                  hint={`찜 하나에 Refine은 ${maxRefine}장까지예요.`} onPick={() => pickFiles(pick.file)} />
              </div>
            </section>
          );
        })}
      </div>
    ) : (
      <div className="curation-empty">
        <p>아직 찜한 이미지가 없어요. Retrieval에서 {maxPicks}장까지 찜하면 여기서 다듬은 이미지를 모아요.</p>
        <button type="button" className="board-tool" onClick={() => goTo(1)}>Retrieval로 가기</button>
      </div>
    );
  } else {
    strip = items.length ? (
      <ul className="curation-finals">
        {items.map((item) => (
          <li key={item.file} aria-label={item.code}>
            {tile(item)}
            {!item.outside && (
              <button type="button" className={`curation-final${item.file === finalId ? " is-final" : ""}`}
                aria-pressed={item.file === finalId} onClick={() => makeFinal(item)}>
                {item.file === finalId ? "★ 최종" : "이걸 최종으로"}
              </button>
            )}
          </li>
        ))}
      </ul>
    ) : (
      <div className="curation-empty">
        <p>최종 후보가 없어요. Retrieval에서 찜한 이미지와 Refine 이미지가 여기 모여요.</p>
        <button type="button" className="board-tool" onClick={() => goTo(1)}>Retrieval로 가기</button>
      </div>
    );
  }

  const emptyStage = !set ? "" : step === 1
    ? (filter === "picked" ? "찜한 이미지가 없어요." : "아직 이미지가 없어요. 이미지 추가를 누르거나 파일을 끌어다 놓으세요.")
    : step === 2 ? "찜한 이미지가 생기면 크게 볼 수 있어요." : "최종으로 고를 이미지가 없어요.";

  return (
    <div className="curation" role="dialog" aria-modal="true" aria-label="이미지 고르기" tabIndex={-1} ref={root}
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
        <h2><span>{node.title || "제목 없는 노드"}</span> · 이미지 고르기</h2>
        <nav aria-label="단계" className="curation-steps">
          {[1, 2, 3].map((n) => (
            <React.Fragment key={n}>
              {n > 1 && <span className="curation-step-rule" aria-hidden="true" />}
              <button type="button" className={`curation-step${stepDone[n] ? " is-done" : ""}`}
                aria-current={step === n ? "step" : undefined} onClick={() => goTo(n)}>
                {stepMarks[n]} {stepNames[n]} <span className="curation-step-detail">{stepDetail[n]}</span>
              </button>
            </React.Fragment>
          ))}
        </nav>
        <button type="button" className="board-tool curation-close" onClick={close}>닫기</button>
      </header>
      <div className="curation-main">
        <section className="curation-work" aria-label={stepNames[step]}>
          <div className="curation-bar">
            <span className="curation-muted">보기</span>
            <button type="button" className={`curation-pill${layout === "one" ? " is-on" : ""}`} aria-pressed={layout === "one"}
              onClick={() => setLayout("one")}>한 장</button>
            <button type="button" className={`curation-pill${layout === "two" ? " is-on" : ""}`} aria-pressed={layout === "two"}
              onClick={() => setLayout("two")}>두 장 비교</button>
            {step === 1 && <>
              <span className="curation-bar-gap" />
              <button type="button" className={`curation-pill${filter === "all" ? " is-on" : ""}`} aria-pressed={filter === "all"}
                onClick={() => setFilter("all")}>전체</button>
              <button type="button" className={`curation-pill${filter === "picked" ? " is-on" : ""}`} aria-pressed={filter === "picked"}
                onClick={() => setFilter("picked")}>찜만</button>
            </>}
            {compare.length > 0 && <span className="curation-compare-list">
              <span className="curation-muted">비교</span>
              {compare.map((file) => <span key={file} className="curation-chip">{known(file)?.code ?? file.slice(0, 8)}</span>)}
            </span>}
          </div>
          {problem && <p className="curation-problem" role="alert">{problem}</p>}
          <p className="curation-notice" role="status">{notice}</p>
          <div className={`curation-stage${shown.length === 2 ? " is-two" : ""}`}>
            {shown.length ? shown.map((item) => (
              <figure key={item.file} className={`curation-figure${item.file === current?.file ? " is-current" : ""}`}>
                <div className="curation-frame">
                  <img src={srcOf(item, false)} alt={`${item.code} 미리보기`} draggable={false} />
                </div>
                <figcaption>
                  <strong>{item.code}</strong>
                  <span className="curation-muted">
                    {step === 3 && !item.outside ? lineage(set, item.file)
                      : item.parentCode ? `${item.parentCode}에서 다듬음` : item.outside ? "후보 밖에서 고른 이미지" : item.picked ? "찜한 이미지" : ""}
                  </span>
                  <span className="curation-figure-actions">{figureActions(item)}</span>
                </figcaption>
              </figure>
            )) : <p className="curation-stage-empty curation-muted">{emptyStage}</p>}
          </div>
          <section className="curation-strip" aria-label={`${stepNames[step]} 후보`}>{strip}</section>
          <p className="curation-keys">
            <span><kbd>←</kbd> <kbd>→</kbd> 이동</span>
            <span><kbd>Space</kbd> 비교에 넣기</span>
            <span><kbd>P</kbd> 찜</span>
            <span><kbd>F</kbd> 최종</span>
            <span><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> 단계 전환</span>
            <span><kbd>Esc</kbd> 닫기</span>
          </p>
        </section>
        <MetaPanel item={current} info={current ? meta[current.file] : null} set={set ?? { retrieval: [], refine: {} }} />
      </div>
    </div>
  );
}
