// Interface language (FCV-049): the code keeps the Korean text as the key, and `en` holds its English entry.
// English is the default; the browser's own language is ignored on purpose.
const storageKey = "fronycanvas-language";

function storedLanguage() {
  try {
    return globalThis.localStorage?.getItem(storageKey) === "ko" ? "ko" : "en";
  } catch {
    return "en";
  }
}

export const language = storedLanguage();
export const locale = language === "ko" ? "ko-KR" : "en-US";
if (typeof document !== "undefined") document.documentElement.lang = language;

// The caller saves the open editor first: the page reloads into the new language.
export function setLanguage(next) {
  try {
    localStorage.setItem(storageKey, next === "ko" ? "ko" : "en");
  } catch {
    // Without storage the language cannot change; the page still reloads as it was.
  }
  window.location.reload();
}

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (match, name) =>
  Object.hasOwn(values, name) ? String(values[name]) : match);

// Server messages arrive already filled in (`캔버스 "A"의 …`), so a key with `{name}` slots also matches them
// as a pattern; a `{message}` slot holds another message and is translated in turn.
let patterns;
function matchPattern(message) {
  patterns ??= Object.keys(en).filter((key) => key.includes("{")).map((key) => {
    const names = [];
    const source = key.split(/\{(\w+)\}/).map((part, index) => {
      if (index % 2) {
        names.push(part);
        return "([\\s\\S]+?)";
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }).join("");
    return { key, names, regex: new RegExp(`^${source}$`), fixed: key.replace(/\{\w+\}/g, "").length };
  }).sort((a, b) => b.fixed - a.fixed); // The most specific key wins (`백업 파일의 {name} 항목이 …` over `{name}이 …`).
  for (const { key, names, regex } of patterns) {
    const found = regex.exec(message);
    if (!found) continue;
    const values = Object.fromEntries(names.map((name, index) =>
      [name, name === "message" ? t(found[index + 1]) : found[index + 1]]));
    return fill(en[key], values);
  }
  return null;
}

// `t(korean, values)`: the text for the interface language, with `{name}` slots filled from `values`.
export function t(key, values) {
  if (typeof key !== "string") return key;
  const text = language === "en" ? en[key] ?? (values ? null : matchPattern(key)) ?? key : key;
  return values ? fill(text, values) : text;
}

// Marks a Korean key the code stores or compares (a save status, a chip); `t()` translates it where shown.
export const k = (key) => key;

// Every key in `t()` and `k()` and every server message needs an entry (test/i18n.test.mjs).
export const en = {
  // Settings and header
  "설정": "Settings",
  "설정 열기": "Open settings",
  "설정 닫기": "Close settings",
  "닫기": "Close",
  "화면 테마": "Theme",
  "시스템 따르기": "Match system",
  "밝은 모드": "Light",
  "다크 모드": "Dark",
  "언어": "Language",
  "글자 수 한도": "Text limits",
  "{min}~{max}자. 모든 기기와 AI에 똑같이 적용돼요. 한도를 줄여도 이미 쓴 글은 그대로 남아요.": "{min} to {max} characters, on every device and for AI. Text already written stays when you lower a limit.",
  "글자 수 한도를 저장하지 못했습니다.": "Could not save the text limits.",
  "글자 수 한도는 1,000에서 20,000 사이로 정하세요.": "Set a text limit between 1,000 and 20,000.",
  "버전 {version}": "Version {version}",
  "위치": "Location",

  // Home and projects
  "프로젝트": "Projects",
  "새 프로젝트": "New project",
  "프로젝트 이름": "Project name",
  "프로젝트 만들기": "Create project",
  "예시 프로젝트 만들기": "Create example project",
  "프로젝트 백업 가져오기": "Import project backup",
  "프로젝트 휴지통": "Project trash",
  "복원": "Restore",
  "휴지통이 비어 있습니다.": "Trash is empty.",
  "불러오는 중…": "Loading…",
  "프로젝트를 만들면 설명과 캔버스를 추가할 수 있습니다.": "Create a project to add a description and canvases.",
  "{name} (복구본)": "{name} (recovered copy)",
  "{name} (복원본)": "{name} (restored copy)",
  "이 프로젝트를 휴지통으로 이동할까요? 나중에 복원할 수 있습니다.": "Move this project to the trash? You can restore it later.",
  "'{name}' 캔버스를 휴지통으로 이동할까요? 나중에 복원할 수 있습니다.": "Move the canvas '{name}' to the trash? You can restore it later.",
  "프로젝트 백업 zip 파일은 1GB까지 가져올 수 있습니다.": "A project backup zip can be up to 1 GB.",
  "JSON 프로젝트 백업은 96MB까지 가져올 수 있습니다.": "A JSON project backup can be up to 96 MB.",
  "읽을 수 있는 프로젝트 백업 파일이 아닙니다.": "This isn't a readable project backup.",
  "읽을 수 있는 캔버스 파일이 아닙니다.": "This isn't a readable canvas file.",
  "가져온 캔버스": "Imported canvas",
  "프로젝트 백업을 만들지 못했습니다. ({status})": "Couldn't make the project backup. ({status})",

  // Project sidebar and notes
  "프로젝트 탐색": "Project navigation",
  "← 프로젝트 목록": "← Projects",
  "사이드바 접기": "Collapse sidebar",
  "사이드바 열기": "Open sidebar",
  "프로젝트 메뉴": "Project menu",
  "이름 변경": "Rename",
  "저장": "Save",
  "취소": "Cancel",
  "프로젝트 설명": "Project description",
  "프로젝트 홈": "Project home",
  "노드 템플릿": "Node templates",
  "템플릿 {count}/{max}개": "{count} of {max} templates",
  "캔버스에서 노드를 우클릭해 ‘템플릿으로 저장’을 고르면 여기에 담겨요. 빈 곳을 우클릭하면 템플릿으로 노드를 만들 수 있어요.":
    "Right-click a node on a canvas and choose ‘Save as template’ to keep it here. Right-click an empty spot to make a node from a template.",
  "템플릿 이름": "Template name",
  "속성 {count}개": "{count} properties",
  "본문 보기": "Show body",
  "아직 템플릿이 없어요.": "No templates yet.",
  "'{name}' 템플릿을 삭제할까요?": "Delete the template '{name}'?",
  "템플릿으로 저장": "Save as template",
  "메모": "Memo",
  "노드 메모": "Node memo",
  "메모 닫기": "Close memo",
  "메모 열기": "Open memo",
  "이 노드에 남길 메모 (Markdown)": "A note on this node (Markdown)",
  "끌어서 옮기기": "Drag to move",
  "메모 위치 초기화": "Put the memo back",
  "메모 쓰기": "Write in the memo",
  "눌러서 메모를 쓰세요": "Click to write a memo",
  "템플릿": "Template",
  "ref가 ‘{ref}’인 노드가 없어요": "No node has the ref ‘{ref}’",
  "최종 이미지 없음": "No final image",
  "제목 없음": "Untitled",
  "이동": "Go",
  "⌘+클릭으로 바로 이동": "⌘+click to go straight there",
  "Ctrl+클릭으로 바로 이동": "Ctrl+click to go straight there",
  "같은 ref가 노드 {count}개에 있어요": "{count} nodes share this ref",
  "쓰이는 곳": "Used in",
  "참조 제안": "Ref suggestions",
  "연결된 노드가 부르는 그림": "Pictures named by connected nodes",
  "ref ‘{ref}’는 한 단어가 아니라 부를 수 없어요. 글자, 숫자, _만 써 주세요.": "The ref ‘{ref}’ is not one word, so nothing can name it. Use only letters, digits and _.",
  "아직 이 노드를 부르는 곳이 없어요": "No body names this node yet",
  "새 템플릿": "New template",
  "템플릿 ‘{name}’을 새 내용으로 바꿨어요": "Template ‘{name}’ updated",
  "템플릿 ‘{name}’을 저장했어요": "Saved template ‘{name}’",
  "템플릿이 올바르지 않습니다.": "This template isn't valid.",
  "템플릿 이름은 1~50자로 입력하세요.": "A template name takes 1 to 50 characters.",
  "템플릿의 제목은 50자, 본문은 20000자까지 담을 수 있습니다.": "A template holds a title of up to 50 characters and a body of up to 20,000.",
  "템플릿은 5개까지 저장할 수 있어요. 프로젝트 홈에서 하나를 지우면 더 저장할 수 있어요.":
    "A project keeps up to 5 templates. Delete one on the project home to save another.",
  "템플릿을 찾지 못했어요.": "Template not found.",
  "같은 이름의 템플릿이 있어요.": "A template with this name already exists.",
  "편집": "Edit",
  "미리보기": "Preview",
  "설명 저장": "Save description",
  "아직 작성한 설명이 없습니다.": "No description yet.",
  "프로젝트 설명 (Markdown)": "Project description (Markdown)",
  "# 프로젝트 요약\n\n목표, 참고 자료, 작업 메모를 Markdown으로 남겨보세요.":
    "# Project summary\n\nWrite down goals, references and working notes in Markdown.",
  "캔버스": "Canvases",
  "{name} · 두 번 클릭해 이름 바꾸기": "{name} · double-click to rename",
  "캔버스 추가": "Add canvas",
  "캔버스 이름 변경": "Rename canvas",
  "{name} 메뉴": "{name} menu",
  "새 캔버스 이름": "New canvas name",
  "흐름": "Flow",
  "캔버스 휴지통 목록": "Canvas trash list",
  "캔버스 파일 가져오기": "Import canvas file",
  "가져오기": "Import",
  "캔버스 휴지통": "Canvas trash",
  "휴지통": "Trash",
  "프로젝트 백업": "Back up project",
  "프로젝트 휴지통으로 이동": "Move project to trash",
  "변경 이력": "History",
  "휴지통으로 이동": "Move to trash",

  // Canvas editor
  "다른 곳에서 바뀐 내용을 불러왔어요": "Loaded changes made elsewhere",
  "축소": "Zoom out",
  "확대": "Zoom in",
  "선택 메뉴": "Selection menu",
  "캔버스 메뉴": "Canvas menu",
  "내용 편집": "Edit content",
  "이미지 작업": "Image work",
  "복사": "Copy",
  "붙여넣기": "Paste",
  "복제": "Duplicate",
  "컨테이너로 묶기": "Group into container",
  "컨테이너에서 빼기": "Take out of container",
  "삭제": "Delete",
  "노드 만들기": "Create node",
  "컨테이너 만들기": "Create container",
  "여기에": "here",
  "노드": "Node",
  "컨테이너": "Container",
  "연결": "Connection",
  "캔버스 도구": "Canvas tools",
  "실행 취소": "Undo",
  "다시 실행": "Redo",
  "전체 보기": "Fit to view",
  "내보내기": "Export",
  "PNG 이미지": "PNG image",
  "SVG 이미지": "SVG image",
  "FronyCanvas 파일": "FronyCanvas file",
  "Excalidraw 원본": "Excalidraw original",
  "원본 요소 {count}개를 변환하지 못했습니다. 내보내기 메뉴에서 Excalidraw 원본을 받을 수 있습니다.":
    "Original elements not converted: {count}. You can download the Excalidraw original from the Export menu.",
  "빈 곳을 우클릭해 노드를 만드세요.": "Right-click an empty spot to create a node.",
  "저장됨": "Saved",
  "저장 중…": "Saving…",
  "저장 실패": "Save failed",
  "저장 충돌": "Save conflict",
  "복구본으로 저장": "Save as recovered copy",
  "내 수정본 다운로드": "Download my version",
  "다시 저장": "Save again",
  "선택 정보": "Details",
  "선택 정보 열기": "Show details",
  "색": "Color",
  "기본 색": "Default color",
  "갈색": "Brown",
  "빨강": "Red",
  "주황": "Orange",
  "노랑": "Yellow",
  "초록": "Green",
  "청록": "Teal",
  "파랑": "Blue",
  "보라": "Purple",
  "분홍": "Pink",
  "회색": "Gray",
  "노드나 연결을 선택하면 여기에서 고칠 수 있습니다.": "Select a node or a connection to edit it here.",
  "선택 정보 접기": "Hide details",
  "접기": "Hide",
  "집중 편집": "Focus edit",
  "집중 편집 끝내기 (Esc)": "Leave focus edit (Esc)",
  "보기 방식": "View",
  "본문이 없습니다. 두 번 클릭해 쓰기 시작하세요.": "No body yet. Double-click to start writing.",
  "{count}개 선택됨": "{count} selected",
  "다른 곳(다른 탭이나 AI)에서 같은 부분을 먼저 저장했어요. 내 편집 내용을 복구본으로 저장할 수 있어요.":
    "The same part was saved elsewhere first (another tab or AI). You can save your edits as a recovered copy.",
  "원본에 저장할 수 없어요. 내 편집 내용을 복구본으로 보관하세요.": "Can't save to the original. Keep your edits as a recovered copy.",
  "요청에 실패했습니다. ({status})": "The request failed. ({status})",

  // Cards
  "노드 제목": "Node title",
  "제목 없는 노드": "Untitled node",
  "제목 없는 컨테이너": "Untitled container",
  "제목 없는 연결": "Untitled connection",
  "시작": "Start",
  "끝": "End",
  "두 번 클릭해 이미지 작업": "Double-click for image work",
  "노드 설명 (Markdown)": "Node description (Markdown)",
  "노드 설명": "Node description",
  "본문 {count} / {max}자": "Body {count} / {max}",
  "글자 수 한도({max}자)가 차서 더 들어가지 않아요": "This field is full at {max} characters, so nothing more goes in",
  "대표 이미지 변경": "Change cover image",
  "대표 이미지 추가": "Add cover image",
  "높이 맞춤": "Fit height",
  "노드를 끌어다 놓으세요": "Drag nodes here",
  "새 노드": "New node",
  "새 컨테이너": "New container",

  // Details panel
  "유형": "Type",
  "속성": "Properties",
  "속성 {number}": "Property {number}",
  "키": "Key",
  "값": "Value",
  "위로": "Move up",
  "아래로": "Move down",
  "속성 추가": "Add property",
  "서체": "Font",
  "손글씨": "Handwritten",
  "산세리프": "Sans-serif",
  "고정폭": "Monospace",
  "제목 크기": "Title size",
  "본문 크기": "Body size",
  "글자 색상": "Text color",
  "텍스트 정렬": "Text alignment",
  "왼쪽": "Left",
  "가운데": "Center",
  "오른쪽": "Right",
  "선 색상": "Line color",
  "선 두께": "Line width",
  "채우기 색상": "Fill",
  "요소": "Element",
  "연결 경로": "Connection path",
  "에서 다음으로": "to",
  "제목": "Title",
  "노드 삭제": "Delete node",
  "컨테이너 삭제": "Delete container",
  "연결 삭제": "Delete connection",
  "내용": "Content",
  "이미지": "Image",
  "최종 이미지": "Final image",
  "최종 미정": "No final yet",
  "후보 없음": "No candidates",
  "시작과 끝": "Start and end",
  "시작 노드": "Start node",
  "끝 노드": "End node",
  "모양": "Appearance",
  "노드 {count}개를 담고 있습니다.": "Nodes inside: {count}.",
  "방향 있음": "Directed",
  "속성 이름을 입력하세요.": "Enter a property name.",
  "\"{name}\" 속성이 이미 있습니다.": "The property \"{name}\" already exists.",

  // Flow outline
  "노드를 만들면 여기에 흐름이 보입니다.": "Create nodes to see the flow here.",
  "{title} 접기": "Collapse {title}",
  "{title} 펼치기": "Expand {title}",
  "노드 {count}개": "Nodes: {count}",

  // History
  "브라우저": "Browser",
  "변경 이력 닫기": "Close history",
  "저장할 때마다 바로 전 상태가 이 컴퓨터에만 남아요. 최근 100개까지 보관해요.":
    "Each save keeps the state just before it, on this computer only. The latest 100 are kept.",
  "이전 버전": "Earlier versions",
  "출처 모름": "Unknown source",
  "이 버전으로 되돌리기": "Restore this version",
  "되돌리기 확인": "Confirm restore",
  "이 버전으로 되돌릴까요? 지금 상태도 이력에 남아서 다시 돌아올 수 있어요.":
    "Restore this version? The current state stays in the history, so you can come back to it.",
  "되돌리기": "Restore",
  "아직 이력이 없어요. 캔버스가 저장되면 이전 상태가 여기에 쌓여요.":
    "No history yet. Earlier states collect here as the canvas is saved.",

  // Image curation
  "모델": "Model",
  "제공처": "Provider",
  "도구": "Tool",
  "버전": "Version",
  "생성 시각": "Created",
  "프롬프트": "Prompt",
  "제외 프롬프트": "Negative prompt",
  "시드": "Seed",
  "크기": "Size",
  "품질": "Quality",
  "스타일": "Style",
  "업스케일": "Upscale",
  "참조": "References",
  "최종": "Final",
  "없음": "None",
  "이미지 메타정보": "Image metadata",
  "이미지 정보": "Image details",
  "이미지를 고르면 생성 정보와 파일 정보가 여기 나와요.": "Choose an image to see how it was made and its file details here.",
  "{code} 정보": "{code} details",
  "생성": "Generation",
  "생성 정보가 없어요.": "No generation details.",
  "추가 정보": "Extra details",
  "파일": "File",
  "저장 크기": "Stored size",
  "저장 용량": "Stored bytes",
  "원본": "Original",
  "이름": "Name",
  "이미지 이름": "Image name",
  "다운로드": "Download",
  "파일 정보를 불러오지 못했어요.": "Couldn't load the file details.",
  "계보": "Lineage",
  "이 노드의 후보 밖 이미지": "An image outside this node's candidates",
  "{code} 보기": "View {code}",
  "다듬은 이미지 {count}장": "{count} refined images",
  "★ 최종": "★ Final",
  "이미지 추가": "Add image",
  "후보 밖 이미지": "An image outside the candidates",
  "최종 이미지: {code}": "Final image: {code}",
  "미정": "Not chosen",
  "후보에서 빼기": "Remove from candidates",
  "최종으로": "Make final",
  "시안 이미지 추가": "Add a draft",
  "시안": "Drafts",
  "다듬기": "Refine",
  "{code}에서 다듬은 이미지": "Images refined from {code}",
  "{code}에 다듬은 이미지 추가": "Add a refined image to {code}",
  "총 {total}장 · 시안 {retrieval} · 다듬기 {refine}": "{total} images · Drafts {retrieval} · Refined {refine}",
  "시안 {count}장": "Drafts {count}",
  "아직 다듬은 이미지가 없어요. ＋로 붙여요.": "No refined images yet. Add one with +.",
  "다듬은 이미지": "Refined image",
  "아직 이미지가 없어요. 이미지 추가를 누르거나 파일을 끌어다 놓으세요.": "No images yet. Click Add image or drop files here.",
  "{code} 미리보기": "{code} preview",
  "노드 정보": "Node details",
  "본문": "Body",
  "본문이 없어요.": "No body yet.",

  // Files, images and export
  "올바른 Excalidraw 파일이 아닙니다.": "This isn't a valid Excalidraw file.",
  "이미지 파일을 읽을 수 없습니다.": "Can't read the image file.",
  "이미지를 불러오지 못해 내보낼 수 없습니다. 잠시 후 다시 시도하세요.": "Couldn't load an image, so the export failed. Try again shortly.",
  "PNG, JPEG, GIF 또는 WebP 이미지를 선택하세요.": "Choose a PNG, JPEG, GIF or WebP image.",
  "이미지 한 장은 32MB까지 추가할 수 있습니다.": "Each image can be up to 32 MB.",
  "PNG 이미지를 만들지 못했습니다.": "Couldn't make the PNG image.",
  "지원하지 않는 내보내기 형식입니다.": "That export format isn't supported.",
  "내보내기용 글꼴을 불러오지 못했습니다.": "Couldn't load the fonts for the export.",

  // Server messages (backend/*.mjs and the shared helpers they use)
  "프로젝트 또는 캔버스를 찾을 수 없습니다.": "Project or canvas not found.",
  "올바른 Excalidraw 캔버스가 아닙니다.": "This isn't a valid Excalidraw canvas.",
  "올바른 Excalidraw 원본이 아닙니다.": "This isn't a valid Excalidraw original.",
  "보관된 프로젝트는 먼저 복원해야 합니다.": "Restore this project from the trash first.",
  "보관된 캔버스는 먼저 복원해야 합니다.": "Restore this canvas from the trash first.",
  "다른 곳에서 캔버스가 변경되었습니다.": "The canvas was changed elsewhere.",
  "이 캔버스는 아직 Excalidraw 원본뿐입니다. 앱에서 한 번 열어 저장하세요.":
    "This canvas is still only an Excalidraw original. Open it in the app once to save it.",
  "보관 여부를 선택하세요.": "Choose whether to move it to the trash.",
  "올바른 프로젝트 백업 파일이 아닙니다.": "This isn't a valid project backup.",
  "캔버스 저장 용량을 초과했습니다.": "The canvas is too large to save.",
  "이 주소로는 열 수 없습니다.": "FronyCanvas can't be opened at this address.",
  "다른 사이트의 요청은 받지 않습니다.": "Requests from other sites aren't accepted.",
  "JSON 요청만 허용됩니다.": "Only JSON requests are accepted.",
  "프로젝트 백업 zip 파일이 비어 있습니다.": "The project backup zip is empty.",
  "캔버스를 다시 열고 저장해 주세요.": "Open the canvas again and save.",
  "잠글 요소 목록이 올바르지 않습니다.": "The list of elements to lock isn't valid.",
  "다른 곳에서 프로젝트 설명이 바뀌었어요. 내 글을 복사해 두고 새로고침해 주세요.":
    "The project description changed elsewhere. Copy your text, then reload.",
  "높이 목록이 올바르지 않습니다.": "The list of heights isn't valid.",
  "보이는 영역이 올바르지 않습니다.": "The visible area isn't valid.",
  "서버에 연결할 수 없어 곧 다시 저장해요": "Can't reach the server; saving again shortly",
  "이 캔버스의 변경 이력에 없는 버전입니다. GET …/history로 목록을 다시 보세요.":
    "That version isn't in this canvas's history. Check the list again with GET …/history.",
  "이미지 id는 64자리 16진수(sha256)여야 합니다.": "An image id must be 64 hex digits (sha256).",
  "이미지를 찾을 수 없습니다. 먼저 POST /api/projects/:id/files로 올리세요.":
    "Image not found. Upload it first with POST /api/projects/:id/files.",
  "data에는 이미지 바이트를 base64로 넣으세요.": "Put the image bytes in data as base64.",
  "mimeType에는 image/png, image/jpeg, image/webp 또는 image/gif를 넣으세요.":
    "Set mimeType to image/png, image/jpeg, image/webp or image/gif.",
  "저장된 캔버스에 이 노드가 없습니다. 캔버스를 저장한 뒤 다시 시도하세요.":
    "This node isn't in the saved canvas. Save the canvas and try again.",
  "file에는 64자리 16진수(sha256) 이미지 id를 넣으세요.": "Set file to an image id of 64 hex digits (sha256).",
  "이 프로젝트에 없는 이미지입니다.": "This project has no such image.",
  "로그 형식이 올바르지 않습니다.": "The log format isn't valid.",
  "요청을 찾을 수 없습니다.": "Request not found.",
  "프로젝트 또는 캔버스 용량을 초과했습니다.": "The project or canvas is too large.",
  "JSON 본문을 읽을 수 없습니다.": "Can't read the JSON body.",
  "작업 파일을 읽거나 저장하지 못했습니다.": "Couldn't read or save the working files.",
  "이름은 1~120자로 입력하세요.": "Enter a name of 1 to 120 characters.",
  "프로젝트 설명은 50만 자까지 입력할 수 있습니다.": "A project description can be up to 500,000 characters.",
  "캔버스 \"{name}\"의 내용을 찾지 못해 백업할 수 없습니다.": "Couldn't find the content of the canvas \"{name}\", so it can't be backed up.",
  "캔버스 \"{name}\"에 아직 파일로 옮기지 않은 이미지가 있습니다. 캔버스를 한 번 열어 저장한 뒤 다시 백업하세요.":
    "The canvas \"{name}\" has images not yet moved into files. Open and save the canvas once, then back up again.",
  "백업할 이미지 파일을 찾지 못했습니다.": "Couldn't find an image file to back up.",
  "이미지 files/{id}.json의 메타데이터가 올바르지 않아 백업할 수 없습니다.":
    "The metadata in files/{id}.json isn't valid, so it can't be backed up.",
  "프로젝트가 백업 용량을 초과했습니다: {message}": "The project is too large to back up: {message}",
  "항목이 {count}개를 넘습니다.": "More than {count} entries.",
  "{name}이 {size}MiB를 넘습니다.": "{name} is over {size} MiB.",
  "압축을 푼 크기가 1GiB를 넘습니다.": "Over 1 GiB unpacked.",
  "zip 파일이 1GiB를 넘습니다.": "The zip file is over 1 GiB.",
  "백업 파일의 항목이 {count}개를 넘습니다.": "The backup has more than {count} entries.",
  "백업 파일에 허용되지 않는 경로가 있습니다: {path}": "The backup has a path that isn't allowed: {path}",
  "백업 파일에 알 수 없는 항목이 있습니다: {path}": "The backup has an unknown entry: {path}",
  "백업 파일에 같은 항목이 두 번 있습니다: {path}": "The backup has the same entry twice: {path}",
  "백업 파일의 {name} 항목이 {size}MiB를 넘습니다.": "The backup entry {name} is over {size} MiB.",
  "백업 파일의 압축을 푼 크기가 1GiB를 넘습니다.": "The backup is over 1 GiB unpacked.",
  "zip 파일을 읽을 수 없습니다. 손상되지 않은 FronyCanvas 프로젝트 백업인지 확인하세요.":
    "Can't read the zip file. Check that it's an undamaged FronyCanvas project backup.",
  "백업 파일의 {name} 항목이 손상되었습니다.": "The backup entry {name} is damaged.",
  "백업 파일의 {name}을 읽을 수 없습니다.": "Can't read {name} in the backup.",
  "백업 파일의 {name}이 올바르지 않습니다: {message}": "{name} in the backup isn't valid: {message}",
  "백업 파일의 {name}이 WebP 이미지가 아닙니다.": "{name} in the backup isn't a WebP image.",
  "백업 파일의 {name}을 WebP로 읽을 수 없습니다.": "Can't read {name} in the backup as WebP.",
  "백업 파일의 manifest.json이 FronyCanvas 프로젝트 백업 형식이 아닙니다.":
    "The backup's manifest.json isn't in the FronyCanvas project backup format.",
  "백업 파일의 canvases/{dir}가 manifest.json에 없습니다.": "canvases/{dir} in the backup isn't listed in manifest.json.",
  "백업 파일에 files/{id}{suffix}가 없습니다.": "The backup is missing files/{id}{suffix}.",
  "백업 파일의 {name}에 적힌 id가 파일 이름과 다릅니다.": "The id in {name} in the backup doesn't match its file name.",
  "백업 파일의 {name}에 적힌 크기가 이미지 파일과 다릅니다.": "The size in {name} in the backup doesn't match the image file.",
  "백업 파일의 {where}가 가리키는 이미지 files/{id}.webp가 없습니다.":
    "The image files/{id}.webp that {where} in the backup points to is missing.",
  "백업 파일에 canvases/{dir}/board.json이 없습니다.": "The backup is missing canvases/{dir}/board.json.",
  "백업 파일의 canvases/{dir}/images가 board.json이 없는 캔버스에 있습니다.":
    "canvases/{dir}/images in the backup belongs to a canvas without a board.json.",
  "백업 파일의 {name}에 파일로 옮기지 않은 이미지가 있습니다.": "{name} in the backup has images not yet moved into files.",
  "백업 파일의 {name}이 캔버스에 없는 노드를 가리킵니다.": "{name} in the backup points to a node that isn't on the canvas.",
  "노드를 찾을 수 없습니다.": "Node not found.",
  "올바른 이미지 id가 아닙니다.": "This isn't a valid image id.",
  "지원하지 않는 이미지 형식입니다.": "That image format isn't supported.",
  "이미지 내용이 형식과 맞지 않습니다.": "The image content doesn't match its format.",
  "이미지를 읽을 수 없습니다. 손상되지 않은 PNG, JPEG, WebP 또는 GIF 파일을 올려 주세요.":
    "Can't read the image. Upload an undamaged PNG, JPEG, WebP or GIF file.",
  "이미지 파일 이름은 500자까지 쓸 수 있습니다.": "An image file name can be up to 500 characters.",
  "이미지 내용이 비어 있습니다.": "The image is empty.",
  "이미지 한 장은 32MiB까지 올릴 수 있습니다.": "Each image can be up to 32 MiB.",
  "캔버스가 이 프로젝트에 없는 이미지 {count}개를 가리킵니다 ({ids}…). 이미지를 다시 넣거나, 이미지가 담긴 파일로 가져와 주세요.":
    "The canvas points to images that aren't in this project: {count} ({ids}…). Add the images again, or import a file that includes them.",
  "이미지 후보 파일의 형식이 올바르지 않습니다.": "The image candidates file isn't valid.",
  "이 노드의 시안에 없는 이미지입니다.": "This image isn't among this node's drafts.",
  "이미 시안에 있는 이미지입니다.": "This image is already among the drafts.",
  "다듬은 이미지를 먼저 빼세요": "Remove its refined images first",
  "이미 이 다듬기 묶음에 있는 이미지입니다.": "This image is already in this refine group.",
  "이 다듬기 묶음에 없는 이미지입니다.": "This image isn't in this refine group.",
  "올바른 FronyCanvas 캔버스가 아닙니다.": "This isn't a valid FronyCanvas canvas.",
  "찾기": "Find",
  "찾기 닫기 (Esc)": "Close find (Esc)",
  "캔버스에서 찾을 내용": "Text to find on the canvas",
  "이 캔버스에서 찾기": "Find on this canvas",
  "제목, 유형, 속성, 본문, 메모에서 찾습니다.": "Looks in titles, types, properties, bodies and memos.",
  "Enter 다음 · Shift+Enter 이전 · Esc 닫기": "Enter next · Shift+Enter previous · Esc close",
  "이 캔버스에는 없습니다.": "Not on this canvas.",
  "{count}곳에서 찾음": "{count} found",
  "이전 찾은 곳 (Shift+Enter)": "Previous match (Shift+Enter)",
  "다음 찾은 곳 (Enter)": "Next match (Enter)",
  "찾은 곳": "Matches",
  "{count}줄 더": "+{count} more",
};
