import React from "react";
import ReactMarkdown from "react-markdown";
import { defaultLinkColor } from "./board-model.js";

const markdownComponents = {
  img: ({ alt }) => alt ? <span>[{alt}]</span> : null,
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
};

function previewImage(board, item) {
  const file = item?.fileId && board.files?.[item.fileId];
  if (!file || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.mimeType)) {
    return null;
  }
  const prefix = `data:${file.mimeType};base64,`;
  return typeof file.dataURL === "string" && file.dataURL.startsWith(prefix) ? file.dataURL : null;
}

function colorValue(value, fallback) {
  return /^#[0-9a-f]{6}$/i.test(value || "") ? value : fallback;
}

export function BoardInspector({
  item, link, board, updateItem, updateLink, setStart, remove, close, colorMode,
}) {
  if (!item && !link) return null;

  const shapes = ["rect", "ellipse", "diamond"];
  const isShape = item && shapes.includes(item.type);
  const hasText = item && (item.type === "scene" || item.type === "text" || isShape);
  const defaultFontSize = item?.type === "text" ? 22 : item?.type === "scene" ? 18 : 16;
  const defaultAlignment = isShape ? "center" : "left";
  const hasBorder = item && (item.type === "scene" || isShape || item.type === "stroke");
  const hasFill = item && (item.type === "scene" || isShape);
  const label = item
    ? ({ scene: "장면", text: "텍스트", rect: "사각형", ellipse: "원", diamond: "마름모", image: "이미지", stroke: "선" }[item.type] || "요소")
    : link.kind === "story" ? "장면 연결" : "일반 연결";
  const story = link?.kind === "story";
  const endpointName = (id) => {
    const endpoint = board.items.find((item) => item.id === id);
    return endpoint?.title || endpoint?.name || endpoint?.text || "이름 없는 컴포넌트";
  };

  return (
    <aside className="board-inspector" aria-label="컴포넌트 설정">
      <div className="board-inspector-head">
        <strong>{label}</strong>
        <button type="button" className="quiet" onClick={close} aria-label="편집 패널 닫기">닫기</button>
      </div>

      {item && (
        <label className="board-field">
          <span>컴포넌트 이름</span>
          <input type="text" value={item.name || ""} maxLength={120}
            placeholder={label}
            onChange={(event) => updateItem(item.id, { name: event.target.value })} />
        </label>
      )}

      {hasText && (
        <>
          <label className="board-field">
            <span>서체</span>
            <select value={item.fontFamily || "handwritten"}
              onChange={(event) => updateItem(item.id, { fontFamily: event.target.value })}>
              <option value="handwritten">손글씨</option>
              <option value="sans">산세리프</option>
              <option value="mono">고정폭</option>
            </select>
          </label>
          <label className="board-field">
            <span>글자 크기</span>
            <input type="number" min="8" max="120" value={item.fontSize ?? defaultFontSize}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value) && value >= 8 && value <= 120) {
                  updateItem(item.id, { fontSize: value });
                }
              }} />
          </label>
          <label className="board-field">
            <span>글자 색상</span>
            <input type="color" value={colorValue(item.color, "#1e1e1e")}
              onChange={(event) => updateItem(item.id, { color: event.target.value })} />
          </label>
          <label className="board-field">
            <span>텍스트 정렬</span>
            <select value={item.textAlign || defaultAlignment}
              onChange={(event) => updateItem(item.id, { textAlign: event.target.value })}>
              <option value="left">왼쪽</option>
              <option value="center">가운데</option>
              <option value="right">오른쪽</option>
            </select>
          </label>
        </>
      )}
      {hasBorder && (
        <>
          <label className="board-field">
            <span>선 색상</span>
            <input type="color" value={colorValue(item.stroke, "#1e1e1e")}
              onChange={(event) => updateItem(item.id, { stroke: event.target.value })} />
          </label>
          <label className="board-field">
            <span>선 두께</span>
            <input type="number" min="0.5" max="24" step="0.5" value={item.strokeWidth ?? 2}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (value >= 0.5 && value <= 24) updateItem(item.id, { strokeWidth: value });
              }} />
          </label>
        </>
      )}
      {hasFill && (
        <label className="board-field">
          <span>채우기 색상</span>
          <input type="color" value={colorValue(item.fill, "#ffffff")}
            onChange={(event) => updateItem(item.id, { fill: event.target.value })} />
        </label>
      )}
      {item?.type === "scene" && (
        <button type="button" className="quiet" onClick={() => setStart(item.id)}
          disabled={board.startSceneId === item.id}>
          {board.startSceneId === item.id ? "시작 장면" : "시작 장면으로 지정"}
        </button>
      )}
      {link && (
        <>
          <div className="edge-endpoints" aria-label="연결 경로">
            <span>{endpointName(link.from)}</span>
            <span aria-label="에서 다음으로">→</span>
            <span>{endpointName(link.to)}</span>
          </div>
          <label className="board-field">
            <span>연결선 이름</span>
            <input type="text" value={link.name || ""} maxLength={120}
              onChange={(event) => updateLink(link.id, { name: event.target.value })} />
          </label>
          <label className="board-field">
            <span>{story ? "선택지 문구" : "캔버스 라벨"}</span>
            <input type="text" value={link.label || ""} maxLength={5000}
              onChange={(event) => updateLink(link.id, { label: event.target.value })} />
          </label>
          <label className="board-field">
            <span>{story ? "조건·전환 메모" : "연결 메모"}</span>
            <textarea rows={3} maxLength={2000} value={link.note || ""}
              placeholder={story ? "예: 편지를 읽은 뒤에만 이어짐" : undefined}
              onChange={(event) => updateLink(link.id, { note: event.target.value })} />
          </label>
          {story && (
            <label className="board-field">
              <span>선택지 순서</span>
              <input type="number" min="1" max="9999" step="1" value={link.order ?? ""}
                placeholder="기본 순서" aria-describedby="edge-order-hint"
                onChange={(event) => {
                  const input = event.currentTarget;
                  if (input.validity.valid) {
                    updateLink(link.id, { order: input.value ? input.valueAsNumber : undefined });
                  }
                }} />
              <small id="edge-order-hint">숫자가 작을수록 재생에서 먼저 표시됩니다.</small>
            </label>
          )}
          <label className="board-field edge-color">
            <span>선 색상</span>
            <input type="color" value={colorValue(link.color, defaultLinkColor(link.kind, colorMode))}
              onChange={(event) => updateLink(link.id, { color: event.target.value })} />
          </label>
        </>
      )}
      <button type="button" className="quiet inspector-remove" onClick={remove}>
        {item ? "컴포넌트 삭제" : "연결선 삭제"}
      </button>
    </aside>
  );
}

export function StoryPreview({ board, nodeId, history, choose, previous, restart, close }) {
  const scene = board.items.find((item) => item.id === nodeId && item.type === "scene");
  const image = previewImage(board, scene);
  const choices = scene
    ? board.links.filter((link) => link.kind === "story" && link.from === scene.id)
      .map((link) => ({ link, target: board.items.find((item) => item.id === link.to && item.type === "scene") }))
      .filter(({ target }) => target)
      .sort((a, b) => (a.link.order ?? 10_000) - (b.link.order ?? 10_000))
    : [];

  return (
    <div className="board-preview" role="dialog" aria-modal="true" aria-label="이야기 미리보기">
      <div className="board-preview-sheet">
        <div className="board-preview-actions">
          <button type="button" className="quiet" onClick={close}>닫기</button>
        </div>
        {scene ? (
          <>
            <h2>{scene.title || "제목 없는 장면"}</h2>
            {image && <img src={image} alt={scene.title || "장면 이미지"} />}
            <div className="markdown">
              <ReactMarkdown components={markdownComponents}>{scene.markdown || ""}</ReactMarkdown>
            </div>
            {choices.length ? (
              <div className="board-choice-list">
                {choices.map(({ link, target }) => (
                  <button type="button" key={link.id} onClick={() => choose(target.id)}>
                    {link.label || target.title || "다음 장면"}
                  </button>
                ))}
              </div>
            ) : <p>이야기 끝</p>}
          </>
        ) : <p>시작할 장면이 없습니다.</p>}
        <div className="board-preview-actions">
          <button type="button" className="quiet" disabled={!history?.length} onClick={previous}>이전 장면</button>
          <button type="button" className="quiet" onClick={restart}>처음부터</button>
        </div>
      </div>
    </div>
  );
}
