export const itemSize = {
  scene: [244, 165],
  text: [210, 64],
  rect: [180, 100],
  ellipse: [160, 100],
  diamond: [160, 115],
  image: [240, 150],
  stroke: [1, 1],
};

export function safeColor(value, fallback) {
  const color = typeof value === "string" ? value.trim() : "";
  return /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|[a-z]{1,20}|rgba?\(\s*[\d.,%\s]+\s*\))$/i.test(color)
    ? color : fallback;
}

export function defaultLinkColor(kind, colorMode) {
  const dark = colorMode === "dark";
  return kind === "story"
    ? (dark ? "#bc9bee" : "#7454b1")
    : (dark ? "#a498b2" : "#746f80");
}

export function plainMarkdown(markdown) {
  return String(markdown || "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[#>*\-\t ]+/gm, "")
    .replace(/[*_`~]/g, "");
}

export function makeItem(type, position, fields = {}) {
  const [width, height] = itemSize[type];
  return {
    id: crypto.randomUUID(),
    type,
    ...position,
    width,
    height,
    ...(type === "scene" && { title: "새 장면", markdown: "" }),
    ...(type === "text" && { text: "텍스트", fontSize: 22 }),
    ...fields,
  };
}

export function insertItem(board, item, link) {
  return {
    ...board,
    items: [...board.items, item],
    links: link ? [...board.links, link] : board.links,
    startSceneId: item.type === "scene" && !board.items.some((other) => other.type === "scene")
      ? item.id : board.startSceneId,
  };
}

export function validLink(board, from, to, kind) {
  if (from === to) return false;
  const source = board.items.find((item) => item.id === from);
  const target = board.items.find((item) => item.id === to);
  if (!source || !target) return false;
  if (kind === "story" && (source.type !== "scene" || target.type !== "scene")) return false;
  return !board.links.some((link) => link.from === from && link.to === to && link.kind === kind);
}

export function keepUsedFiles(board) {
  const used = new Set(board.items.map((item) => item.fileId).filter(Boolean));
  return { ...board, files: Object.fromEntries(Object.entries(board.files).filter(([id]) => used.has(id))) };
}

export function deleteObjects(board, selection) {
  return keepUsedFiles({
    ...board,
    items: board.items.filter((item) => !selection.items.includes(item.id)),
    links: board.links.filter((link) => !selection.links.includes(link.id) &&
      !selection.items.includes(link.from) && !selection.items.includes(link.to)),
    startSceneId: selection.items.includes(board.startSceneId) ? null : board.startSceneId,
  });
}

export function placementItem(tool, points, byClick) {
  const first = points[0];
  const last = points.at(-1);
  if (tool === "stroke") {
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    const width = Math.max(1, Math.max(...xs) - x);
    const height = Math.max(1, Math.max(...ys) - y);
    return makeItem(tool, { x, y }, {
      width, height,
      points: points.map((point) => [(point.x - x) / width, (point.y - y) / height]),
      stroke: "#302b3c", strokeWidth: 2,
    });
  }
  return byClick ? makeItem(tool, first) : makeItem(tool, {
    x: Math.min(first.x, last.x), y: Math.min(first.y, last.y),
  }, { width: Math.max(30, Math.abs(last.x - first.x)), height: Math.max(28, Math.abs(last.y - first.y)) });
}

export async function readImage(file) {
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type)) {
    throw new Error("PNG, JPEG, GIF 또는 WebP 이미지를 선택하세요.");
  }
  if (file.size > 12 * 1024 * 1024) throw new Error("이미지 한 장은 12MB까지 추가할 수 있습니다.");
  const dataURL = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("이미지 파일을 읽을 수 없습니다."));
    reader.readAsDataURL(file);
  });
  const image = await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("이미지를 열 수 없습니다."));
    img.src = dataURL;
  });
  const scale = Math.min(1, 350 / image.naturalWidth, 270 / image.naturalHeight);
  return {
    id: crypto.randomUUID(),
    file: { dataURL, mimeType: file.type, name: file.name.slice(0, 300) },
    width: Math.max(1, image.naturalWidth * scale),
    height: Math.max(1, image.naturalHeight * scale),
  };
}
