export const exampleProject = {
  type: "fronycanvas-project",
  version: 1,
  project: {
    name: "예시 프로젝트",
    description: "# 예시 프로젝트\n\n장면 카드를 연결하고 재생해 보세요.",
  },
  canvases: [{
    name: "이야기 흐름",
    board: {
      type: "fronycanvas-board", version: 1,
      items: [
        { id: "opening", type: "scene", x: 80, y: 180, width: 244, height: 165, title: "낯선 편지", markdown: "문 앞에서 **오래된 편지**를 발견한다." },
        { id: "read", type: "scene", x: 440, y: 80, width: 244, height: 165, title: "편지를 읽는다", markdown: "지도 한 장이 들어 있다." },
        { id: "leave", type: "scene", x: 440, y: 300, width: 244, height: 165, title: "편지를 둔다", markdown: "다음 날 편지가 사라져 있다." },
        { id: "box", type: "rect", x: 45, y: 30, width: 300, height: 85, text: "" },
        { id: "note", type: "text", x: 90, y: 35, width: 230, height: 75, text: "여기에 자유롭게 메모해요", fontSize: 20 },
      ],
      links: [
        { id: "read-choice", from: "opening", to: "read", kind: "story", label: "열어 본다" },
        { id: "leave-choice", from: "opening", to: "leave", kind: "story", label: "그대로 둔다" },
      ],
      files: {}, startSceneId: "opening", viewport: { x: 30, y: 30, zoom: 0.85 },
    },
  }],
};

export function downloadProject(data, name) {
  const filename = (name || "project").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_");
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${filename}.fronycanvas-project.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
