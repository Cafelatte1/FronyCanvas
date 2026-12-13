import React, { useEffect, useRef } from "react";
import ReactMarkdown from "react-markdown";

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
  item, link, board, focusId, updateItem, updateLink, setStart, pickImage, remove, close,
}) {
  const titleRef = useRef(null);
  useEffect(() => {
    if (item && item.id === focusId) {
      titleRef.current?.focus();
      titleRef.current?.select();
    }
  }, [item?.id, item?.type, focusId]);

  if (!item && !link) return null;

  const shapes = ["rect", "ellipse", "diamond"];
  const isShape = item && shapes.includes(item.type);
  const editableText = item && (item.type === "text" || isShape);
  const label = item
    ? ({ scene: "장면", text: "텍스트", rect: "사각형", ellipse: "원", diamond: "마름모", image: "이미지", stroke: "선" }[item.type] || "요소")
    : "연결선";

  return (
    <aside className="board-inspector" aria-label="선택 항목 편집">
      <div className="board-inspector-head">
        <strong>{label}</strong>
        <button type="button" className="quiet" onClick={close} aria-label="편집 패널 닫기">닫기</button>
      </div>

      {item?.type === "scene" && (
        <>
          <label className="board-field">
            <span>장면 제목</span>
            <input ref={titleRef} type="text" value={item.title || ""} maxLength={500}
              onChange={(event) => updateItem(item.id, { title: event.target.value })} />
          </label>
          <label className="board-field">
            <span>장면 설명 (Markdown)</span>
            <textarea value={item.markdown || ""} rows={9} maxLength={500000}
              onChange={(event) => updateItem(item.id, { markdown: event.target.value })} />
          </label>
          <button type="button" className="quiet" onClick={() => pickImage(item.id)}>
            {item.fileId ? "대표 이미지 변경" : "대표 이미지 추가"}
          </button>
          <button type="button" className="quiet" onClick={() => setStart(item.id)}
            disabled={board.startSceneId === item.id}>
            {board.startSceneId === item.id ? "시작 장면" : "시작 장면으로 지정"}
          </button>
        </>
      )}

      {editableText && (
        <label className="board-field">
          <span>텍스트</span>
          <textarea ref={item.type === "text" ? titleRef : undefined} value={item.text || ""} rows={4} maxLength={500000}
            onChange={(event) => updateItem(item.id, { text: event.target.value })} />
        </label>
      )}
      {item?.type === "text" && (
        <>
          <label className="board-field">
            <span>글자 크기</span>
            <input type="number" min="8" max="120" value={item.fontSize || 22}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value) && value >= 8 && value <= 120) {
                  updateItem(item.id, { fontSize: value });
                }
              }} />
          </label>
          <label className="board-field">
            <span>글자 색상</span>
            <input type="color" value={colorValue(item.color, "#272034")}
              onChange={(event) => updateItem(item.id, { color: event.target.value })} />
          </label>
        </>
      )}
      {(isShape || item?.type === "stroke") && (
        <label className="board-field">
          <span>선 색상</span>
          <input type="color" value={colorValue(item.stroke, "#423b50")}
            onChange={(event) => updateItem(item.id, { stroke: event.target.value })} />
        </label>
      )}
      {isShape && (
        <label className="board-field">
          <span>채우기 색상</span>
          <input type="color" value={colorValue(item.fill, "#ffffff")}
            onChange={(event) => updateItem(item.id, { fill: event.target.value })} />
        </label>
      )}
      {item?.type === "image" && (
        <button type="button" className="quiet" onClick={() => pickImage(item.id)}>이미지 변경</button>
      )}
      {link && (
        <>
          <p>{link.kind === "story" ? "장면 연결" : "일반 연결"}</p>
          <label className="board-field">
            <span>연결선 이름</span>
            <input type="text" value={link.label || ""} maxLength={5000}
              onChange={(event) => updateLink(link.id, { label: event.target.value })} />
          </label>
        </>
      )}
      <button type="button" className="quiet" onClick={remove}>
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
