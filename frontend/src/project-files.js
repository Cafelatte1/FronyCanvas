import { t } from "./i18n.js";

// The onboarding example: kept in Korean for a Korean interface; e2e and unit tests read this one.
export const exampleProject = {
  type: "fronycanvas-project",
  version: 1,
  project: {
    name: "예시 프로젝트",
    description: "# 예시 프로젝트\n\n노드를 컨테이너에 묶고 연결해 이야기를 짜 보세요.",
  },
  canvases: [{
    name: "이야기 흐름",
    board: {
      type: "fronycanvas-board", version: 2,
      nodes: [
        { id: "opening", title: "낯선 편지", body: "문 앞에서 **오래된 편지**를 발견한다.", type: "장면", props: [{ key: "장소", value: "현관" }] },
        { id: "read", title: "편지를 읽는다", body: "지도 한 장이 들어 있다.", type: "장면", props: [] },
        { id: "map", title: "지도를 펼친다", body: "산속 산장에 표시가 있다.", type: "장면", props: [{ key: "소품", value: "낡은 지도" }] },
        { id: "decide", title: "길을 고른다", body: "떠날지 남을지 정해야 한다.", type: "선택", props: [] },
        { id: "cabin", title: "산장 엔딩", body: "눈 덮인 산장에서 편지의 주인을 만난다.", type: "엔딩", props: [] },
        { id: "home", title: "일상 엔딩", body: "편지는 서랍 속에 잊힌다.", type: "엔딩", props: [] },
      ],
      containers: [
        { id: "act1", title: "1막", type: "시퀀스", nodes: ["read", "map", "decide"], props: [{ key: "분위기", value: "호기심" }] },
      ],
      edges: [
        { id: "read-choice", from: "opening", to: "act1", title: "열어 본다", props: [] },
        { id: "leave-choice", from: "opening", to: "home", title: "그대로 둔다", props: [] },
        { id: "go-cabin", from: "act1", to: "cabin", title: "산으로 떠난다", type: "선택", props: [] },
        { id: "stay-home", from: "act1", to: "home", title: "집에 남는다", type: "선택", props: [] },
        { id: "hint", from: "map", to: "cabin", title: "", type: "복선", directed: false, props: [] },
      ],
      start: "opening",
      ends: ["cabin", "home"],
      layout: {
        opening: { x: 40, y: 470, width: 244, height: 165 },
        act1: { x: 360, y: 40, width: 268 },
        read: { height: 120 },
        map: { height: 120 },
        decide: { height: 120 },
        cabin: { x: 720, y: 60, width: 244, height: 150 },
        home: { x: 720, y: 560, width: 244, height: 150 },
      },
      decorations: [],
      files: {}, viewport: { x: 30, y: 30, zoom: 0.85 },
    },
  }],
};

// The same example in English, for an English interface (FCV-049).
export const exampleProjectEnglish = {
  type: "fronycanvas-project",
  version: 1,
  project: {
    name: "Example project",
    description: "# Example project\n\nGroup nodes into containers and connect them to plan the story.",
  },
  canvases: [{
    name: "Story flow",
    board: {
      type: "fronycanvas-board", version: 2,
      nodes: [
        { id: "opening", title: "A strange letter", body: "You find an **old letter** at the front door.", type: "Scene", props: [{ key: "Place", value: "Front door" }] },
        { id: "read", title: "Read the letter", body: "There is a map inside.", type: "Scene", props: [] },
        { id: "map", title: "Unfold the map", body: "A cabin in the mountains is marked.", type: "Scene", props: [{ key: "Prop", value: "Worn map" }] },
        { id: "decide", title: "Choose a path", body: "You have to decide whether to go or stay.", type: "Choice", props: [] },
        { id: "cabin", title: "Cabin ending", body: "At the snowed-in cabin, you meet the person who wrote the letter.", type: "Ending", props: [] },
        { id: "home", title: "Everyday ending", body: "The letter lies forgotten in a drawer.", type: "Ending", props: [] },
      ],
      containers: [
        { id: "act1", title: "Act 1", type: "Sequence", nodes: ["read", "map", "decide"], props: [{ key: "Mood", value: "Curious" }] },
      ],
      edges: [
        { id: "read-choice", from: "opening", to: "act1", title: "Open it", props: [] },
        { id: "leave-choice", from: "opening", to: "home", title: "Leave it", props: [] },
        { id: "go-cabin", from: "act1", to: "cabin", title: "Head for the mountains", type: "Choice", props: [] },
        { id: "stay-home", from: "act1", to: "home", title: "Stay home", type: "Choice", props: [] },
        { id: "hint", from: "map", to: "cabin", title: "", type: "Foreshadowing", directed: false, props: [] },
      ],
      start: "opening",
      ends: ["cabin", "home"],
      layout: {
        opening: { x: 40, y: 470, width: 244, height: 165 },
        act1: { x: 360, y: 40, width: 268 },
        read: { height: 120 },
        map: { height: 120 },
        decide: { height: 120 },
        cabin: { x: 720, y: 60, width: 244, height: 150 },
        home: { x: 720, y: 560, width: 244, height: 150 },
      },
      decorations: [],
      files: {}, viewport: { x: 30, y: 30, zoom: 0.85 },
    },
  }],
};

// Downloads the project's zip backup (FCV-026) from `GET /api/projects/:id/backup`.
export async function downloadProject(projectId, name) {
  const response = await fetch(`/api/projects/${projectId}/backup`);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || t("프로젝트 백업을 만들지 못했습니다. ({status})", { status: response.status }));
  }
  const filename = (name || "project").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_");
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${filename}.fronycanvas-project.zip`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
