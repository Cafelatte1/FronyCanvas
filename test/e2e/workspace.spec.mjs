import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { unzipSync } from "fflate";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mockTokens } from "../mock-introspect.mjs";
import { exampleProject } from "../../frontend/src/project-files.js";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const tool = (page, name) => button(page.getByRole("toolbar"), name);
// Canvas rows live in the 캔버스 nav; 흐름 rows elsewhere in the sidebar may carry the same names.
const canvasButton = (page, name) => button(page.getByRole("navigation", { name: "캔버스" }), name);
const panelOf = (page) => page.getByRole("complementary", { name: "선택 정보" });
// 선택 정보 starts folded and opens only by hand, whatever is selected (FCV-103).
const showDetails = (page) => page.getByRole("button", { name: "선택 정보 열기", exact: true }).click();
const creationTools = ["선택", "장면", "텍스트", "사각형", "원", "연결선", "펜", "이미지"];
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/pkAAAAASUVORK5CYII=";
// Stored images are named by the sha256 of the uploaded bytes (FCV-023).
const pixelId = createHash("sha256").update(Buffer.from(pixel, "base64")).digest("hex");
// A procedurally made noise PNG for the image checks (FCV-023); the 1×1 `pixel` stays in the older fixtures.
const noisePng = sharp({ create: { width: 96, height: 64, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 50 } } })
  .png().toBuffer();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
// A fresh noise PNG each call, with a full generation block: an image candidate's upload body (FCV-024).
const noiseImage = (width, height) => sharp({ create: { width, height, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 50 } } })
  .png().toBuffer();
async function candidateUpload(width, height) {
  return {
    data: (await noiseImage(width, height)).toString("base64"), mimeType: "image/png", name: `noise-${width}x${height}.png`,
    generation: {
      model: "gpt-image-1", provider: "OpenAI", tool: "Codex CLI", toolVersion: "0.171.0", createdAt: "2026-12-14T09:30:00Z",
      prompt: "눈 덮인 산장, 불빛", negativePrompt: "text", seed: width * height, size: `${width}x${height}`, quality: "high",
      style: "watercolor", upscale: 1, references: [],
    },
    extra: { 장면: "산장" },
  };
}
const filesOf = (projectId) => readdir(join(process.env.FRONYCANVAS_E2E_DATA_DIR, "projects", projectId, "files"));

async function open(page, project, canvas) {
  await page.goto("/");
  await button(page, project).click();
  await canvasButton(page, canvas).click();
  await page.getByRole("toolbar").waitFor();
}

async function addNode(page, title, x) {
  await page.locator(".board-surface").click({ button: "right", position: { x, y: 140 } });
  await page.getByRole("menuitem", { name: "노드 만들기" }).click();
  await page.getByRole("textbox", { name: "노드 제목" }).fill(title);
  await page.keyboard.press("Escape");
}

// A v2 board fixture; elements without layout are placed when the board loads.
function boardV2(fields) {
  return {
    type: "fronycanvas-board", version: 2, nodes: [], containers: [], edges: [], start: null, ends: [],
    layout: {}, decorations: [], files: {}, viewport: { x: 0, y: 0, zoom: 1 }, ...fields,
  };
}
const node = (id, title, fields = {}) => ({ id, title, body: "", props: [], ...fields });
const container = (id, title, nodes, fields = {}) => ({ id, title, nodes, props: [], ...fields });
const edge = (id, from, to, fields = {}) => ({ id, from, to, title: "", props: [], ...fields });

async function canvasWith(request, name, board) {
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const path = `/api/projects/${project.id}/canvases`;
  const canvas = await (await request.post(path, { data: { name: "Board", board } })).json();
  return { stored: async () => (await request.get(`${path}/${canvas.id}`)).json(), project: name, canvas: canvas.name };
}

// Records what React draws, through the DevTools hook it calls on every commit: a host element is drawn when it
// mounts or its props are a new object. A card is its `.flow-item.type-node` div (by item id), a connection its
// edge path (by edge id) and a mention its `.node-ref` span (counted). Add with page.addInitScript before the page
// loads, and reset once it has.
function countRenders() {
  const kinds = [["cards", "flow-item type-node", "data-item-id"], ["mentions", "node-ref"], ["edges", "react-flow__edge-path", "id"]];
  const seen = new WeakMap();
  window.__renders = { cards: [], mentions: 0, edges: [] };
  const visit = (root) => {
    const stack = [root.current];
    while (stack.length) {
      const fiber = stack.pop();
      if (fiber.child) stack.push(fiber.child);
      if (fiber.sibling) stack.push(fiber.sibling);
      const props = fiber.memoizedProps;
      if (typeof fiber.type !== "string" || typeof props?.className !== "string" || !fiber.stateNode) continue;
      const kind = kinds.find(([, name]) => props.className.includes(name));
      if (!kind || seen.get(fiber.stateNode) === props) continue;
      const [name, , key] = kind;
      if (key) window.__renders[name].push(props[key]);
      else window.__renders[name] += 1;
      seen.set(fiber.stateNode, props);
    }
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE() {},
    onCommitFiberRoot: (_id, root) => visit(root), onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
  };
}
const renders = (page) => page.evaluate(() => {
  const { cards, mentions, edges } = window.__renders;
  return { cards: [...new Set(cards)].sort(), mentions, edges: [...new Set(edges)].sort() };
});
const resetRenders = (page) => page.evaluate(() => { window.__renders = { cards: [], mentions: 0, edges: [] }; });

const savedPill = (page) => expect(page.locator(".board-status > span")).toHaveText("저장됨");

// Drags from the centre of `locator` (or `from`) to a point given in flow coordinates at zoom 1.
async function dragTo(page, locator, flow, from) {
  const box = await locator.boundingBox();
  const start = from ?? { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 40) };
  const surface = await page.locator(".react-flow__viewport").evaluate((element) => {
    const matrix = new DOMMatrix(getComputedStyle(element).transform);
    const area = element.closest(".react-flow").getBoundingClientRect();
    return { x: area.x + matrix.e, y: area.y + matrix.f, zoom: matrix.a };
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(surface.x + flow.x * surface.zoom, surface.y + flow.y * surface.zoom, { steps: 12 });
  await page.mouse.up();
}

// The canvas view: its pan in screen pixels and its zoom.
const viewOf = (page) => page.locator(".react-flow__viewport").evaluate((element) => {
  const matrix = new DOMMatrix(getComputedStyle(element).transform);
  return { x: matrix.e, y: matrix.f, zoom: matrix.a };
});

// A canvas opens fitted to its content (FCV-076); a test written for the view at the origin scrolls the
// pane back there first, as the owner would.
async function panToOrigin(page) {
  const { x, y } = await viewOf(page);
  const area = await page.locator(".board-surface").boundingBox();
  await page.mouse.move(area.x + 30, area.y + 30);
  await page.mouse.wheel(x * 2, y * 2);
  await expect.poll(async () => {
    const view = await viewOf(page);
    return [Math.round(view.x), Math.round(view.y)];
  }).toEqual([0, 0]);
}

async function dropImage(page, x, y, data = pixel) {
  await page.evaluate(({ x, y, data }) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([bytes], "drop.png", { type: "image/png" }));
    const target = document.elementFromPoint(x, y);
    for (const type of ["dragover", "drop"]) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer }));
    }
  }, { x, y, data });
}

test("a tab mid-edit takes in another tab's save, and only the same field changed on both sides goes to a 복구본", async ({ page, context, request }, testInfo) => {
  const name = `Concurrent save ${testInfo.project.name}`;
  const created = await request.post("/api/projects", { data: { name } });
  const project = await created.json();
  const base = `/api/projects/${project.id}`;
  const board = boardV2({ nodes: [node("seed", "seed")], layout: { seed: { x: 320, y: 260 } } });
  const boardResponse = await request.post(base + "/canvases", { data: { name: "Shared canvas", board } });
  const canvas = await boardResponse.json();
  const canvasPath = base + "/canvases/" + canvas.id;
  const other = await context.newPage();
  await open(page, name, canvas.name);
  await open(other, name, canvas.name);

  const getTitles = async (path) => (await (await request.get(path)).json()).nodes.map(i => i.title);
  // The second tab is mid-edit, so the first tab's save does not reload it (FCV-025): it is merged in, and the
  // second tab's own edit saves on top (FCV-041).
  await other.locator('[data-item-id="seed"]').dblclick();
  const title = other.getByRole("textbox", { name: "노드 제목" });
  await expect(title).toBeFocused();
  await addNode(page, "first tab", 100);
  await expect.poll(async () => getTitles(canvasPath)).toEqual(["seed", "first tab"]);
  await expect(other.locator(".scene-title", { hasText: "first tab" })).toBeVisible();
  await expect(title).toBeFocused();
  await title.fill("second tab");
  await expect.poll(async () => getTitles(canvasPath)).toEqual(["second tab", "first tab"]);
  await savedPill(other);

  // While the second tab cannot reach the server, the first renames the same node: that title conflicts.
  await other.route("**/canvases/*", (route) => route.request().method() === "PUT" ? route.abort() : route.continue());
  await title.fill("second again");
  await expect(button(other, "다시 저장")).toBeVisible();
  await page.locator('[data-item-id="seed"]').dblclick();
  await page.getByRole("textbox", { name: "노드 제목" }).fill("first again");
  await page.keyboard.press("Escape");
  await expect.poll(async () => getTitles(canvasPath)).toEqual(["first again", "first tab"]);
  await other.unroute("**/canvases/*");
  await button(other, "다시 저장").click();
  await expect(other.getByText(/다른 곳\(다른 탭이나 AI\)에서 같은 부분을 먼저 저장/)).toBeVisible();
  await button(other, "복구본으로 저장").click();
  await expect(other.getByRole("heading", { name: "Shared canvas (복구본)" })).toBeVisible();
  const copy = (await (await request.get(base)).json()).canvases.find(c => c.name.includes("복구본"));
  expect(copy.id).not.toBe(canvas.id);
  expect(await getTitles(canvasPath)).toEqual(["first again", "first tab"]);
  expect(await getTitles(base + "/canvases/" + copy.id)).toEqual(["second again", "first tab"]);
});

test("onboarding, whole-project recovery and trash", async ({ page }, info) => {
  page.on("dialog", dialog => dialog.accept());
  await page.goto("/");
  await button(page, "예시 프로젝트 만들기").click();
  const path = page.getByRole("complementary", { name: "프로젝트 탐색" });
  await button(path, "프로젝트 메뉴").click();
  await page.getByRole("menu", { name: "프로젝트 메뉴" }).getByRole("menuitem", { name: "이름 변경" }).click();
  const name = "백업 검증 " + info.project.name;
  await page.getByLabel("프로젝트 이름", { exact: true }).fill(name);
  await button(path, "저장").click();
  await expect(path.getByRole("heading", { name })).toBeVisible();

  await canvasButton(page, "이야기 흐름").click();
  const firstScene = page.locator(".type-node").first();
  await firstScene.dblclick();
  await expect(firstScene.getByRole("textbox", { name: "노드 제목" })).toHaveValue("막차를 놓치다");
  await page.keyboard.press("Escape");
  // Story playback is gone (FCV-052).
  await expect(tool(page, "스토리 재생")).toHaveCount(0);

  await button(page, "이야기 흐름 메뉴").click();
  await page.getByRole("menuitem", { name: "휴지통으로 이동" }).click();
  await expect(canvasButton(page, "이야기 흐름")).toHaveCount(0);
  await button(page, "캔버스 휴지통").click();
  await button(page.locator(".sidebar .trash-list"), "복원").click();
  await expect(canvasButton(page, "이야기 흐름")).toBeVisible();

  await button(path, "프로젝트 메뉴").click();
  const backup = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "프로젝트 백업" }).click();
  const file = await backup;
  expect(file.suggestedFilename()).toMatch(/\.fronycanvas-project\.zip$/);
  const raw = await readFile(await file.path());
  const entries = unzipSync(raw);
  const board = JSON.parse(new TextDecoder().decode(entries["canvases/c1/board.json"]));
  expect(board).toMatchObject({ version: 2, containers: [{ title: "1막" }] });
  expect(board.edges).toHaveLength(6);
  // The example brings the scene and script templates (FCV-102).
  expect(JSON.parse(new TextDecoder().decode(entries["templates.json"])).templates.map((item) => item.name)).toEqual(["장면", "대본"]);

  await button(path, "프로젝트 메뉴").click();
  await page.getByRole("menuitem", { name: "프로젝트 휴지통으로 이동" }).click();
  await button(page, "프로젝트 휴지통").click();
  await button(page.locator(".home .trash-row").filter({ hasText: name }), "복원").click();
  await expect(button(page, name)).toBeVisible();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    button(page, "프로젝트 백업 가져오기").click(),
  ]);
  // The home page still restores a JSON backup from before FCV-026, under the old name; the zip restore has its own test.
  const legacy = {
    type: "mycanvas-project", version: 1, project: { name, description: "" },
    canvases: [{ name: "이야기 흐름", board }],
  };
  await chooser.setFiles({
    name: "restore.mycanvas-project.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(legacy)),
  });
  await expect(path.getByRole("heading", { name: name + " (복원본)" })).toBeVisible();
  await expect(canvasButton(page, "이야기 흐름")).toBeVisible();
  await canvasButton(page, "이야기 흐름").click();
  await expect(page.locator(".type-node")).toHaveCount(7);
  await expect(page.locator(".type-container")).toHaveCount(1);
});

// FCV-026: the zip backup carries the image files and the candidate sets, not just the board.
test("a zip backup restores a node's image and its 이미지 작업 candidates", async ({ page, request }, info) => {
  const name = `Zip backup ${info.project.name}`;
  const fixture = await canvasWith(request, name, boardV2({
    nodes: [node("cabin", "산장 발견")], layout: { cabin: { x: 80, y: 60, width: 260, height: 260 } },
  }));
  const project = (await (await request.get("/api/projects")).json()).find((item) => item.name === name);
  const canvas = (await (await request.get(`/api/projects/${project.id}`)).json()).canvases[0];
  const set = `/api/projects/${project.id}/canvases/${canvas.id}/images/cabin`;
  const files = [];
  for (const size of [[60, 40], [61, 40], [62, 40]]) {
    files.push((await (await request.post(`${set}/retrieval`, { data: await candidateUpload(...size) })).json()).set.retrieval.at(-1).file);
  }
  await request.post(`${set}/refine/${files[0]}`, { data: await candidateUpload(70, 30) });
  const stored = await fixture.stored();
  const boardPath = `/api/projects/${project.id}/canvases/${canvas.id}`;
  const etag = (await request.get(boardPath)).headers().etag;
  await request.put(boardPath, { data: { ...stored, nodes: [{ ...stored.nodes[0], image: files[0] }] }, headers: { "If-Match": etag } });

  await page.goto("/");
  await button(page, name).click();
  const path = page.getByRole("complementary", { name: "프로젝트 탐색" });
  await button(path, "프로젝트 메뉴").click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "프로젝트 백업" }).click();
  const file = await download;
  // WebKit on Linux turns spaces in a download name into underscores.
  expect(file.suggestedFilename().replaceAll("_", " ")).toBe(`${name}.fronycanvas-project.zip`);
  const zip = await readFile(await file.path());
  expect(Object.keys(unzipSync(zip))).toContain("canvases/c1/images/cabin.json");

  await page.goto("/");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(page, "프로젝트 백업 가져오기").click()]);
  await chooser.setFiles({ name: file.suggestedFilename(), mimeType: "application/zip", buffer: zip });
  await expect(path.getByRole("heading", { name: `${name} (복원본)` })).toBeVisible();
  await canvasButton(page, "Board").click();
  const card = page.locator('[data-item-id="cabin"]');
  await expect(card.locator(".scene-card img")).toHaveAttribute("src", new RegExp(`/files/${files[0]}/thumb$`));
  await expect(card.locator(".scene-card img")).toHaveJSProperty("complete", true);
  expect(await card.locator(".scene-card img").evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(card.locator(".scene-image-status")).toHaveText("총 4장 · 시안 3 · 다듬기 1");
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "이미지 작업" }).click();
  const rail = page.getByRole("dialog", { name: "이미지 작업" }).getByRole("navigation", { name: "시안" });
  for (const code of ["Draft-01", "Draft-02", "Draft-03"]) await expect(button(rail, `${code} 보기`)).toBeVisible();
});

test("a theme and canvas file saved under the MyCanvas name still load", async ({ page, request }, info) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("fronycanvas-theme")) localStorage.setItem("mycanvas-theme", "dark");
  });
  const name = `Legacy files ${info.project.name}`;
  await request.post("/api/projects", { data: { name } });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => localStorage.getItem("fronycanvas-theme"))).toBe("dark");

  await button(page, name).click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    button(page, "캔버스 파일 가져오기").click(),
  ]);
  const board = {
    type: "mycanvas-board", version: 1, files: {}, links: [], startSceneId: null,
    viewport: { x: 0, y: 0, zoom: 1 },
    items: [{ id: "note", type: "text", x: 80, y: 80, width: 220, height: 64, text: "옛 메모" }],
  };
  await chooser.setFiles({
    name: "옛 캔버스.mycanvas.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(board)),
  });
  await expect(canvasButton(page, "옛 캔버스")).toBeVisible();
  // Its text item opens as a node (FCV-033).
  await expect(page.locator('.type-node[data-item-id="note"]').getByText("옛 메모")).toBeVisible();
  const exported = page.waitForEvent("download");
  await tool(page, "내보내기").click();
  await button(page, "FronyCanvas 파일").click();
  const file = await exported;
  // Browsers normalize suggested names differently (NFD on macOS WebKit, "_" for spaces on Linux WebKit).
  expect(file.suggestedFilename()).toMatch(/\.fronycanvas\.json$/);
  expect(JSON.parse(await readFile(await file.path(), "utf8"))).toMatchObject({
    type: "fronycanvas-board", version: 2, nodes: [{ id: "note", body: "옛 메모" }], decorations: [],
  });
});

test("dark outlines are readable, rounded, and exported in the artwork ink", async ({ page, request }, testInfo) => {
  const name = `Rounded test ${testInfo.project.name}`;
  const created = await (await request.post("/api/projects", { data: { name } })).json();
  const preview = boardV2({
    nodes: [node("card", "")],
    layout: { card: { x: 120, y: 130, width: 420, height: 220, stroke: "#101010", roughness: 0 } },
  });
  await request.post(`/api/projects/${created.id}/canvases`, { data: { name: "Rounded shape", board: preview } });
  await open(page, name, "Rounded shape");
  await button(page, "설정 열기").click();
  const settings = page.getByRole("dialog", { name: "설정" });
  await settings.getByRole("radio", { name: "다크 모드" }).check();
  await button(settings, "설정 닫기").click();
  const path = page.locator('[data-item-id="card"] svg.component-outline path').first();
  await expect(path).toHaveAttribute("stroke", "#EDE4D3");
  await expect(path).toHaveAttribute("d", /^M17 1.*C/);
  const exported = page.waitForEvent("download");
  await tool(page, "내보내기").click();
  await button(page, "SVG 이미지").click();
  const file = await exported;
  expect(await readFile(await file.path(), "utf8")).toContain('stroke="#101010"');
});

test("writes card text in the sketch font and the rest in Gaegu, on screen and in exports, with Gowun Dodum for what they lack (FCV-111, FCV-113)", async ({ page, request }) => {
  const name = `글꼴 ${Date.now()}`;
  const boards = {
    plain: boardV2({
      nodes: [node("a", "첫 장면", { body: "## 개요\n문을 연다", type: "장면" })], layout: { a: { x: 80, y: 140, height: 240 } },
    }),
    rare: boardV2({
      nodes: [node("a", "뷁의 장면", { body: "숲 → 강", type: "뷁" })], layout: { a: { x: 80, y: 140, height: 240 } },
    }),
  };
  // The faces an exported SVG carries, whether one of them draws 뷁, and the families its text asks for.
  const exportFonts = async () => {
    const exported = page.waitForEvent("download");
    await tool(page, "내보내기").click();
    await button(page, "SVG 이미지").click();
    const svg = (await readFile(await (await exported).path(), "utf8")).replaceAll("&quot;", '"');
    return {
      faces: new Set([...svg.matchAll(/@font-face \{ font-family: "([^"]+)".*?font-weight: (\d+)/g)].map((face) => `${face[1]} ${face[2]}`)),
      rare: [...svg.matchAll(/font-family: "Gowun Dodum".*?unicode-range: ([^;]+);/g)].some((face) => face[1].split(",").some((part) => {
        const [start, end = start] = part.slice(2).split("-").map((code) => parseInt(code, 16));
        return start <= 0xbdc1 && 0xbdc1 <= end;
      })),
      text: new Set([...svg.matchAll(/<text[^>]* font-family=""?([^",]+)/g)].map((match) => match[1])),
    };
  };
  const loaded = () => page.evaluate(async () => {
    await document.fonts.ready;
    return [...new Set([...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replace(/"/g, "")))].sort();
  });

  await canvasWith(request, `${name} 가`, boards.plain);
  await open(page, `${name} 가`, "Board");
  await expect.poll(loaded).toContain("FronyCanvasSketch");
  const plain = await exportFonts();
  // The card in the sketch font, its type chip in Gaegu; Gowun Dodum goes in for the "…" that ends a cut label.
  expect([...plain.text].sort()).toEqual(["FronyCanvasSketch", "Gaegu Text"]);
  expect([...plain.faces].sort()).toEqual(["FronyCanvasSketch 400", "Gaegu Text 400", "Gowun Dodum 400"]);
  expect(plain.rare).toBe(false);

  await canvasWith(request, `${name} 나`, boards.rare);
  await open(page, `${name} 나`, "Board");
  await expect.poll(() => page.evaluate(() => document.fonts.check('400 14px "Gowun Dodum"', "뷁→"))).toBe(true);
  await expect.poll(loaded).toEqual(["FronyCanvasSketch", "Gaegu", "Gaegu Text", "Gowun Dodum"]);
  expect((await exportFonts()).rare).toBe(true);
});

test("a syllable whose first part is in another font file is still drawn as one (FCV-116)", async ({ page, request }, info) => {
  const name = `Syllables ${info.project.name}`;
  // The two places where the sketch font's files cut a syllable off from its own beginning.
  const split = "녑녒녓녔눵눶눷눸눹눺눻";
  await liveCanvas(request, name, [node("a", "녀눠", { body: `녀눠${split}` })]);
  await open(page, name, "Board");
  const widths = () => page.locator('[data-item-id="a"] .canvas-markdown p').evaluate(async (paragraph) => {
    await document.fonts.ready;
    const range = document.createRange();
    const text = paragraph.firstChild;
    return [...text.data].map((_, index) => {
      range.setStart(text, index);
      range.setEnd(text, index + 1);
      return range.getBoundingClientRect().width;
    });
  });
  await expect.poll(() => page.evaluate((text) => document.fonts.check("14px FronyCanvasSketch", text), split)).toBe(true);
  await expect.poll(async () => {
    const [first, , ...rest] = await widths();
    return Math.max(...rest) / first;
  }).toBeLessThan(1.2);
});

test("a connection's label box fits its text once the label's font has arrived (FCV-113)", async ({ page, request }) => {
  const name = `연결 이름 ${Date.now()}`;
  await canvasWith(request, name, boardV2({
    nodes: [node("a", "첫 장면"), node("b", "다음 장면")], edges: [edge("ab", "a", "b", { title: "아침이 온다, 이윽고" })],
    layout: { a: { x: 80, y: 140 }, b: { x: 620, y: 140 } },
  }));
  await page.route("**/*.woff2", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.continue();
  });
  await open(page, name, "Board");
  const spare = () => page.locator(".react-flow__edge-textwrapper").evaluate((label) =>
    document.fonts.check('12px "Gaegu Text"', label.textContent)
      && Math.round(label.querySelector("rect").getBBox().width - label.querySelector("text").getBBox().width));
  await expect.poll(spare).toBe(16);
});

test("scene text edits in place and its separate settings persist", async ({ page, request }, info) => {
  const name = "Inline test " + info.project.name;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const path = `/api/projects/${project.id}/canvases`;
  const canvas = await (await request.post(path, { data: { name: "Scene editing" } })).json();
  await open(page, name, canvas.name);
  await showDetails(page);

  for (const label of creationTools) await expect(tool(page, label)).toHaveCount(0);
  const row = page.locator(".sidebar-toolbar");
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(button(row, "사이드바 접기")).toBeVisible();

  await page.locator(".board-surface").click({ button: "right", position: { x: 185, y: 145 } });
  await page.getByRole("menuitem", { name: "노드 만들기" }).click();
  const scene = page.locator(".type-node");
  const markdown = "## 개요\n\n**첫차**가 들어온다.\n*다음 줄*이다.\n\n- 마지막 항목";
  await scene.getByRole("textbox", { name: "노드 제목" }).fill("지하철역");
  await scene.getByRole("textbox", { name: "노드 설명 (Markdown)" }).fill(markdown);
  await page.keyboard.press("Escape");
  await expect(scene.locator("svg.component-outline path")).toHaveAttribute("d", /C/);
  // Card text is in the sketch font, the app around it in Gaegu, Gowun Dodum filling in (FCV-113).
  await expect(scene.locator(".scene-title")).toHaveCSS("font-family", /^"?FronyCanvasSketch"?, "?Gowun Dodum/);
  await expect(scene.locator(".canvas-markdown")).toHaveCSS("font-family", /^"?FronyCanvasSketch"?, "?Gowun Dodum/);
  await expect(page.locator(".brand-name")).toHaveCSS("font-family", /^Gaegu/);
  // The version reads in the same hand font, on the name's baseline.
  await expect(page.locator(".brand-version")).toHaveCSS("font-family", /^Gaegu/);
  const baselines = await page.locator(".brand-title > span").evaluateAll((spans) => spans.map((span) => {
    const probe = document.createElement("span");
    probe.style.cssText = "display: inline-block; width: 0; height: 0; vertical-align: baseline";
    span.append(probe);
    const top = probe.getBoundingClientRect().top;
    probe.remove();
    return top;
  }));
  expect(Math.abs(baselines[0] - baselines[1])).toBeLessThan(0.6);
  await expect(page.locator(".selection-title-input")).toHaveCSS("font-family", /^Gaegu/);
  const body = scene.locator(".canvas-markdown");
  await expect(body.getByRole("heading", { name: "개요" })).toBeVisible();
  await expect(body.getByRole("listitem")).toHaveText("마지막 항목");
  const bold = await body.locator("strong").boundingBox();
  const italic = await body.locator("em").boundingBox();
  expect(italic.y).toBeGreaterThan(bold.y);
  expect(await body.getByRole("listitem").evaluate((line) => {
    const container = line.closest(".canvas-markdown");
    container.scrollTop = container.scrollHeight;
    return line.getBoundingClientRect().bottom - container.getBoundingClientRect().bottom;
  })).toBeLessThanOrEqual(1);

  const settings = panelOf(page);
  await expect(settings.locator(".selection-kind")).toHaveText("노드");
  await expect(settings.locator("textarea")).toHaveCount(0);
  await expect(settings.getByLabel("컴포넌트 이름")).toHaveCount(0);
  await expect(settings.getByLabel("서체")).toBeHidden();
  await settings.getByText("모양", { exact: true }).click();
  await settings.getByLabel("서체").selectOption("mono");
  await settings.getByLabel("텍스트 정렬").selectOption("right");
  // Title and body sizes are set apart (FCV-048); the panel shows what a node without them draws at.
  await expect(settings.getByLabel("제목 크기")).toHaveValue("25");
  await expect(settings.getByLabel("본문 크기")).toHaveValue("14");
  await settings.getByLabel("제목 크기").fill("33");
  await settings.getByLabel("본문 크기").fill("19");
  await expect(scene.locator(".scene-card")).toHaveCSS("text-align", "right");
  await expect(scene.locator(".scene-card")).toHaveCSS("font-family", /monospace/);
  await expect(scene.locator(".scene-title")).toHaveCSS("font-size", "33px");
  await expect(scene.locator(".canvas-markdown")).toHaveCSS("font-size", "19px");

  await scene.dblclick();
  await expect(scene.getByRole("textbox", { name: "노드 제목" })).toHaveValue("지하철역");
  await expect(scene.getByRole("textbox", { name: "노드 설명 (Markdown)" })).toHaveValue(markdown);
  await scene.getByRole("textbox", { name: "노드 제목" }).fill("막차");
  await page.keyboard.press("Escape");
  await expect(scene.getByRole("textbox")).toHaveCount(0);
  const stored = async () => {
    const board = await (await request.get(path + "/" + canvas.id)).json();
    return { ...board.nodes[0], ...board.layout[board.nodes[0]?.id] };
  };
  await expect.poll(stored).toMatchObject({
    title: "막차", body: markdown, fontFamily: "mono", titleSize: 33, bodySize: 19, textAlign: "right",
  });
  await open(page, name, canvas.name);
  await expect(scene.getByText("막차")).toBeVisible();
  await expect(scene.getByRole("heading", { name: "개요" })).toBeVisible();
  await expect(scene.locator(".scene-card")).toHaveCSS("text-align", "right");
});

test("Markdown pipe tables render with readable cells in a dark canvas", async ({ page, request }, info) => {
  const name = "Markdown tables " + info.project.name;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const markdown = [
    "## 카메라 각도", "",
    "| 용어 | 영문 키워드 | 화면 특징 |",
    "| --- | :---: | --- |",
    "| **탑뷰** | Top-down view | 90도 위에서 테이블의 소품과 인물의 위치를 보여준다. |",
    "| 쿼터뷰 | Isometric | 약 30~45도 위에서 아래로 내려다본다. |",
  ].join("\n");
  const board = boardV2({
    nodes: [node("angles", "각도", { body: markdown })],
    layout: { angles: { x: 75, y: 100, width: 310, height: 220 } },
  });
  await request.post("/api/projects/" + project.id + "/canvases", { data: { name: "Markdown", board } });
  await page.emulateMedia({ colorScheme: "dark" });
  await open(page, name, "Markdown");

  const item = page.locator('[data-item-id="angles"]');
  const table = item.getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText(["용어", "영문 키워드", "화면 특징"]);
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(table.getByRole("columnheader").first()).toHaveCSS("background-color", "rgb(43, 54, 80)");
  await expect(table.getByRole("cell", { name: "Top-down view" })).toHaveCSS("text-align", "center");
  await expect(table.getByRole("cell", { name: /30~45도/ })).toBeVisible();
  expect(await table.evaluate((element) => element.offsetWidth)).toBeLessThanOrEqual(296);
  const longCell = table.getByRole("cell", { name: /90도 위에서/ });
  expect(await longCell.evaluate((cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    return range.getClientRects().length;
  })).toBeGreaterThan(1);

  const content = item.locator(".canvas-markdown");
  const bounds = await content.boundingBox();
  const viewport = page.locator(".react-flow__viewport");
  const position = () => viewport.evaluate((element) => getComputedStyle(element).transform);
  const original = await position();
  const remaining = () => content.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
  expect(await remaining()).toBeGreaterThan(0);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, 350);
  await expect.poll(remaining).toBeLessThan(2);
  await expect.poll(position).toBe(original);
  await page.mouse.wheel(0, 60);
  await expect.poll(position).not.toBe(original);

  await item.dblclick();
  await expect(item.getByRole("textbox", { name: "노드 설명 (Markdown)" })).toHaveValue(markdown);
  await page.keyboard.press("Escape");
  await expect(table.getByRole("row")).toHaveCount(3);
});

test("Markdown tables break lines at <br>, even in a row an AI chat copied with a blank line inside", async ({ page, request }, info) => {
  const markdown = [
    "| 단위 (영문) | 개념 정의 |",
    "| --- | --- |",
    "| **프레임**<br>", "", "<br>(Frame) | 최소 정지 화상 1장 |",
    "| **샷 / 컷**<br>", "", "<br>(Shot / Cut) | 연속 화면<br/>한 번에 찍은 |",
    "", "줄<br>바꿈과 <b>다른 태그</b>",
  ].join("\n");
  const board = await canvasWith(request, "Table breaks " + info.project.name, boardV2({
    nodes: [node("units", "단위", { body: markdown })],
    layout: { units: { x: 75, y: 100, width: 360, height: 300 } },
  }));
  await open(page, board.project, board.canvas);
  const item = page.locator('[data-item-id="units"]');
  const table = item.getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(table.getByRole("cell").first()).toHaveText("프레임(Frame)");
  await expect(table.locator("td br")).toHaveCount(3);
  await expect(table.getByRole("cell", { name: /연속 화면/ })).not.toContainText("<br");
  const paragraph = item.locator(".canvas-markdown > p");
  await expect(paragraph.locator("br")).toHaveCount(1);
  await expect(paragraph).toContainText("<b>다른 태그</b>");
});

test("canvas Markdown lists keep markers beside their text and inside the component", async ({ page, request }, info) => {
  const name = "Markdown lists " + info.project.name;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const loose = ["### Assets", "- 연출/배경: 산장을 발견", "", "- 인물: 주인공", "", "- **바람**", "  *거친* 숨소리"].join("\n");
  const numbered = ["1. 하나", "2. 둘", "   - 안쪽", "3. 셋", "4. 넷", "5. 다섯", "6. 여섯", "7. 일곱", "8. 여덟", "9. 아홉", "10. 열"].join("\n");
  const board = boardV2({
    start: "scene",
    nodes: [node("scene", "장면", { body: loose }), node("hand", "손글씨", { body: numbered }), node("mono", "고정폭", { body: numbered })],
    layout: {
      scene: { x: 40, y: 30, width: 320, height: 300 },
      hand: { x: 400, y: 30, width: 220, height: 400 },
      mono: { x: 660, y: 30, width: 220, height: 400, fontFamily: "mono" },
    },
  });
  await request.post(`/api/projects/${project.id}/canvases`, { data: { name: "Lists", board } });
  await open(page, name, "Lists");

  const lines = (item) => item.locator(".canvas-markdown").evaluate((content) =>
    [...content.querySelectorAll(":scope > ul > li")].map((li) => {
      return Math.round(li.getBoundingClientRect().height / parseFloat(getComputedStyle(li).lineHeight));
    }));
  expect(await lines(page.locator('[data-item-id="scene"]'))).toEqual([1, 1, 2]);
  const gaps = await page.locator('[data-item-id="scene"] .canvas-markdown li').evaluateAll((items) =>
    items.slice(1).map((li, index) => li.getBoundingClientRect().top - items[index].getBoundingClientRect().bottom));
  for (const gap of gaps) expect(gap).toBeGreaterThan(4);

  for (const id of ["hand", "mono"]) {
    const markers = await page.locator(`[data-id="${id}"] .canvas-markdown`).evaluate((content) => {
      const left = content.getBoundingClientRect().left;
      return [...content.querySelectorAll(":scope > ol > li")].map((li, index) => {
        const probe = document.createElement("span");
        probe.style.cssText = "position: absolute; white-space: pre";
        probe.textContent = `${index + 1}. `;
        li.append(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        return Math.floor(li.getBoundingClientRect().left - left - width);
      });
    });
    expect(markers, id).toHaveLength(10);
    for (const room of markers) expect(room, id).toBeGreaterThanOrEqual(0);
  }
});

test("canvas Markdown keeps consecutive blank lines around rendered blocks", async ({ page, request }, info) => {
  const name = "Markdown spacing " + info.project.name;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const markdown = [
    "", "첫 문단", "", "둘째 문단", "", "", "셋째 문단", "", " ", "", "넷째 문단", "",
    "```txt", "코드 시작", "", "", "코드 끝", "```", "",
    "| 열 | 값 |", "| --- | --- |", "| 이름 | 메모 |", "", "",
  ].join("\n");
  const board = {
    type: "fronycanvas-board", version: 1, files: {}, links: [], startSceneId: "scene",
    viewport: { x: 0, y: 0, zoom: 1 },
    items: [{ id: "scene", type: "scene", x: 60, y: 50, width: 235, height: 420, title: "장면", markdown }],
  };
  await request.post("/api/projects/" + project.id + "/canvases", { data: { name: "Blank lines", board } });
  await open(page, name, "Blank lines");

  {
    const body = page.locator(".type-node .canvas-markdown");
    await expect(body.getByRole("table")).toBeVisible();
    const gaps = await body.evaluate((container) => {
      const paragraphs = [...container.querySelectorAll(":scope > p")].map((p) => p.getBoundingClientRect());
      const line = paragraphs[0].height;
      const blankLines = (pixels) => Math.round(pixels / line);
      const bounds = container.getBoundingClientRect();
      return [
        blankLines(paragraphs[0].top - bounds.top),
        ...paragraphs.slice(1).map((paragraph, index) => blankLines(paragraph.top - paragraphs[index].bottom)),
        blankLines(container.lastElementChild.getBoundingClientRect().bottom - container.querySelector("table").getBoundingClientRect().bottom),
      ];
    });
    expect(gaps).toEqual([1, 1, 2, 3, 1]);
    expect(await body.locator("pre code").textContent()).toBe("코드 시작\n\n\n코드 끝\n");
  }
});

test("resize works near corners and along edges", async ({ page, request }, info) => {
  const name = "Resize targets " + info.project.name;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const path = "/api/projects/" + project.id + "/canvases";
  const board = {
    type: "fronycanvas-board", version: 1, files: {}, links: [], startSceneId: null,
    viewport: { x: 0, y: 0, zoom: 1 },
    items: [{ id: "rectangle", type: "rect", x: 120, y: 160, width: 160, height: 100 }],
  };
  const canvas = await (await request.post(path, { data: { name: "Resize", board } })).json();
  await open(page, name, canvas.name);
  // The v1 rectangle opens as a node (FCV-033).
  const item = page.locator('[data-item-id="rectangle"]');
  await item.click();
  const bounds = await item.boundingBox();
  const drag = async (x, y, dx, dy, control) => {
    await page.mouse.move(x, y);
    expect(await page.evaluate(({ x, y, control }) =>
      document.elementFromPoint(x, y)?.classList.contains(control), { x, y, control })).toBe(true);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
  };
  await drag(bounds.x + bounds.width + 8, bounds.y + bounds.height + 8, 45, 35, "board-resize-handle");
  const resized = await item.boundingBox();
  expect(resized.width).toBeGreaterThan(bounds.width + 30);
  expect(resized.height).toBeGreaterThan(bounds.height + 25);
  await drag(resized.x + 40, resized.y + resized.height + 5, 0, 33, "board-resize-edge");
  await expect.poll(async () => {
    const saved = await (await request.get(path + "/" + canvas.id)).json();
    return saved.layout.rectangle.height;
  }).toBeGreaterThan(resized.height + 25);
});

test("copy and paste carry components, attachments, and their links across canvases", async ({ page, request }, info) => {
  const name = "Clipboard " + info.project.name;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const path = "/api/projects/" + project.id + "/canvases";
  const image = {
    mimeType: "image/png", name: "cover.png",
    dataURL: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/pkAAAAASUVORK5CYII=",
  };
  const board = {
    type: "fronycanvas-board", version: 1, files: { cover: image },
    viewport: { x: 0, y: 0, zoom: 1 }, startSceneId: "two",
    items: [
      { id: "one", type: "scene", x: 50, y: 100, width: 155, height: 90, title: "선택 장면", fileId: "cover" },
      { id: "two", type: "scene", x: 275, y: 100, width: 155, height: 90, title: "이동 장면" },
      { id: "outside", type: "scene", x: 530, y: 100, width: 155, height: 90, title: "나머지 장면" },
    ],
    links: [
      { id: "inside", from: "one", to: "two", kind: "story", label: "이어가기", note: "분기 메모" },
      { id: "outside-link", from: "two", to: "outside", kind: "story", label: "다른 길" },
    ],
  };
  const source = await (await request.post(path, { data: { name: "Clipboard source", board } })).json();
  const target = await (await request.post(path, { data: { name: "Clipboard destination" } })).json();
  await open(page, name, source.name);
  await page.locator('[data-item-id="one"]').click();
  await page.locator('[data-item-id="two"]').click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator(".flow-item.is-selected")).toHaveCount(2);
  await page.evaluate(() => {
    let clipboard = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => { clipboard = text; },
        readText: async () => clipboard,
      },
    });
  });
  await page.locator('[data-item-id="one"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "복사" }).click();
  const text = await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    document.activeElement.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
    return clipboardData.getData("text/plain");
  });
  expect(text).toContain("FronyCanvas selection v1");
  // What leaves the app carries the stored image inline.
  expect(JSON.parse(text.slice(text.indexOf("\n") + 1)).files[pixelId].dataURL).toMatch(/^data:image\/webp;base64,/);

  await button(page, target.name).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  // The node count is already 0 while the destination is still loading; paste only once its editor is up.
  await expect(page.getByText("빈 곳을 우클릭해 노드를 만드세요.")).toBeVisible();
  const paste = () => page.evaluate((text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, text);
  await paste();
  await expect(page.locator(".flow-item.is-selected")).toHaveCount(2);
  await expect(page.locator(".scene-card img")).toBeVisible();
  const saved = async () => (await request.get(path + "/" + target.id)).json();
  await expect.poll(async () => (await saved()).nodes.length).toBe(2);
  const copy = await saved();
  expect(copy.nodes.map(({ title }) => title)).toEqual(["선택 장면", "이동 장면"]);
  expect(copy.nodes[0].id).not.toBe("one");
  expect(copy.layout[copy.nodes[1].id].x - copy.layout[copy.nodes[0].id].x).toBe(225);
  expect(copy.edges).toEqual([expect.objectContaining({
    from: copy.nodes[0].id, to: copy.nodes[1].id, title: "이어가기", props: [{ key: "메모", value: "분기 메모" }],
  })]);
  // The pasted image is the stored file again, not a second copy.
  expect(copy.nodes[0].image).toBe(pixelId);
  expect(copy.files).toEqual({});
  expect((await filesOf(project.id)).toSorted()).toEqual([`${pixelId}.json`, `${pixelId}.thumb.webp`, `${pixelId}.webp`]);
  expect(copy.start).toBe(copy.nodes[1].id);

  await tool(page, "실행 취소").click();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await page.locator(".board-surface").click({ button: "right", position: { x: 80, y: 80 } });
  await page.getByRole("menuitem", { name: "붙여넣기" }).click();
  await expect(page.locator(".flow-item.is-selected")).toHaveCount(2);
  await expect.poll(async () => (await saved()).edges.length).toBe(1);
});

test("selection, panning, and zoom work without choosing a tool", async ({ page, request }, info) => {
  const name = "Navigation " + info.project.name;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const board = {
    type: "fronycanvas-board", version: 1, files: {}, links: [], startSceneId: null,
    viewport: { x: 0, y: 0, zoom: 1 },
    items: [
      { id: "one", type: "rect", x: 120, y: 160, width: 100, height: 80 },
      { id: "two", type: "rect", x: 320, y: 160, width: 100, height: 80 },
    ],
  };
  await request.post("/api/projects/" + project.id + "/canvases", { data: { name: "Navigation", board } });
  await open(page, name, "Navigation");
  await panToOrigin(page);
  for (const label of [...creationTools, "손"]) await expect(tool(page, label)).toHaveCount(0);

  const surface = await page.locator(".board-surface").boundingBox();
  const viewport = () => page.locator(".react-flow__viewport").evaluate((element) => {
    const transform = new DOMMatrix(getComputedStyle(element).transform);
    return { x: transform.e, y: transform.f, scale: transform.a };
  });
  // Left of the cards: the selection panel opens on the right once something is selected.
  const empty = { x: surface.x + 40, y: surface.y + 50 };
  async function drag(x, y, targetX, targetY) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(targetX, targetY, { steps: 8 });
    await page.mouse.up();
  }

  await drag(empty.x, empty.y, empty.x + 50, empty.y + 20);
  await expect.poll(viewport).toMatchObject({ x: 50, y: 20, scale: 1 });
  await page.mouse.wheel(0, 100);
  await expect.poll(viewport).toMatchObject({ x: 50, y: -30, scale: 1 });

  const nodes = page.locator(".react-flow__node");
  const first = await nodes.first().boundingBox();
  const last = await nodes.last().boundingBox();
  await page.keyboard.down("Shift");
  await drag(first.x - 20, first.y - 20, last.x + last.width + 20, last.y + last.height + 20);
  await page.keyboard.up("Shift");
  await expect(page.locator(".flow-item.is-selected")).toHaveCount(2);
  await page.mouse.click(empty.x, empty.y);

  await drag(first.x + 50, first.y + 40, first.x + 85, first.y + 50);
  await expect(page.locator(".flow-item.is-selected")).toHaveCount(1);
  await expect.poll(async () => (await nodes.first().boundingBox()).x).toBeGreaterThan(first.x + 25);
  await expect.poll(viewport).toMatchObject({ x: 50, y: -30, scale: 1 });

  await page.mouse.move(empty.x, empty.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await viewport()).scale).toBeGreaterThan(1);
});

test("connection settings persist and control choice order on a narrow screen", async ({ page, request }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const project = await (await request.post("/api/projects/import", {
    data: { ...exampleProject, project: { ...exampleProject.project, name: "연결선 검증 " + info.project.name } },
  })).json();
  const path = "/api/projects/" + project.id;
  const canvas = project.canvases[0];
  await open(page, project.name, canvas.name);
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(panelOf(page)).toHaveCount(0);
  await expect.poll(() => page.locator(".type-node").first().evaluate((node) => {
    const item = node.getBoundingClientRect();
    const board = node.closest(".board-surface").getBoundingClientRect();
    return item.left >= board.left && item.right <= board.right;
  })).toBe(true);

  const edge = page.locator('.react-flow__edge[aria-label="택시를 부른다"]');
  const point = await edge.locator(".react-flow__edge-path").evaluate((path) => {
    const middle = path.getPointAtLength(path.getTotalLength() / 2);
    const screen = middle.matrixTransform(path.getScreenCTM());
    return { x: screen.x, y: screen.y };
  });
  await page.mouse.click(point.x, point.y);
  await showDetails(page);
  await expect(panelOf(page)).toBeVisible();
  await expect.poll(() => edge.locator(".react-flow__edge-path").evaluate((path) => {
    const source = path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
    const handle = document.querySelector('[data-item-id="opening"] .handle-out').getBoundingClientRect();
    return Math.abs(source.y - (handle.top + handle.height / 2));
  })).toBeLessThan(2);
  const settings = panelOf(page);
  await expect(settings.locator(".selection-kind")).toHaveText("연결");
  await expect(settings.getByLabel("연결 경로")).toContainText("막차를 놓치다");
  await expect(settings.getByLabel("연결 경로")).toContainText("평범한 아침");
  for (const removed of ["연결선 이름", "조건·전환 메모", "선택지 순서", "재생 순서"]) await expect(settings.getByLabel(removed)).toHaveCount(0);
  await settings.getByLabel("제목", { exact: true }).fill("걸어서 간다");
  await settings.getByLabel("유형").fill("선택");
  await button(settings, "속성 추가").click();
  await settings.getByLabel("키").fill("메모");
  await settings.getByLabel("값").fill("열차를 타지 않은 상태");
  await settings.getByText("모양", { exact: true }).click();
  await settings.getByLabel("선 색상").fill("#217055");
  await expect(page.locator('.react-flow__edge[aria-label="걸어서 간다"] .react-flow__edge-path'))
    .toHaveCSS("stroke", "rgb(33, 112, 85)");

  await expect.poll(async () => {
    const board = await (await request.get(path + "/canvases/" + canvas.id)).json();
    const edge = board.edges.find(({ id }) => id === "leave-choice");
    return { ...edge, color: board.layout[edge.id]?.color };
  }).toMatchObject({
    title: "걸어서 간다", type: "선택", props: [{ key: "메모", value: "열차를 타지 않은 상태" }], color: "#217055",
  });
  await savedPill(page);
});

test("node cards come from the canvas menu, the empty-canvas button and image drops", async ({ page, request }, info) => {
  const name = "Card creation " + info.project.name;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const path = `/api/projects/${project.id}/canvases`;
  const canvas = await (await request.post(path, { data: { name: "Cards" } })).json();
  await open(page, name, canvas.name);
  for (const label of creationTools) await expect(tool(page, label)).toHaveCount(0);

  const surface = page.locator(".board-surface");
  const scenes = page.locator(".type-node");
  const title = page.getByRole("textbox", { name: "노드 제목" });
  await expect(surface.getByText("빈 곳을 우클릭해 노드를 만드세요.")).toBeVisible();
  await button(surface, "노드 만들기").click();
  await expect(scenes).toHaveCount(1);
  await expect(title).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(surface, "노드 만들기")).toHaveCount(0);

  const box = await surface.boundingBox();
  const click = { x: box.x + 60, y: box.y + 60 };
  await page.mouse.click(click.x, click.y, { button: "right" });
  const menu = page.getByRole("menu", { name: "캔버스 메뉴" });
  await expect(menu.getByRole("menuitem")).toHaveText([/^노드 만들기/, /^컨테이너 만들기/, /^붙여넣기/]);
  await menu.getByRole("menuitem", { name: "노드 만들기" }).click();
  await expect(scenes).toHaveCount(2);
  await expect(title).toBeFocused();
  await title.fill("우클릭 노드");
  const card = scenes.filter({ has: title });
  const placed = await card.boundingBox();
  expect(Math.abs(placed.x - click.x)).toBeLessThan(3);
  expect(Math.abs(placed.y - click.y)).toBeLessThan(3);
  await page.keyboard.press("Escape");

  const stored = async () => (await (await request.get(path + "/" + canvas.id)).json());
  const png = await noisePng;
  const pngId = sha256(png);
  await dropImage(page, box.x + 60, box.y + 260, png.toString("base64"));
  await expect(scenes).toHaveCount(3);
  await expect(page.locator(".scene-card img")).toHaveCount(1);
  await expect(page.locator(".scene-card img")).toBeVisible();
  await expect(page.locator(".type-image")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect.poll(async () => {
    const board = await stored();
    return [board.nodes.filter((item) => item.image).length, board.decorations.length];
  }).toEqual([1, 0]);

  const target = await page.locator(".type-node").filter({ hasText: "우클릭 노드" }).boundingBox();
  await dropImage(page, target.x + target.width / 2, target.y + target.height / 2, png.toString("base64"));
  await expect(page.locator(".scene-card img")).toHaveCount(2);
  await expect(scenes).toHaveCount(3);
  await expect.poll(async () => {
    const board = await stored();
    return board.nodes.find((item) => item.title === "우클릭 노드").image;
  }).toBe(pngId);
  // board.json holds refs only; the store holds the WebP, its thumbnail and the metadata.
  const board = await stored();
  expect(board.files).toEqual({});
  expect(board.nodes.filter((item) => item.image).map((item) => item.image)).toEqual([pngId, pngId]);
  expect((await filesOf(project.id)).toSorted()).toEqual([`${pngId}.json`, `${pngId}.thumb.webp`, `${pngId}.webp`]);
  // A reload reopens the canvas by itself.
  await page.reload();
  await expect(page.locator(".scene-card img")).toHaveCount(2);
  for (const image of await page.locator(".scene-card img").all()) {
    await expect(image).toHaveAttribute("src", `/api/projects/${project.id}/files/${pngId}/thumb`);
    await expect.poll(() => image.evaluate((element) => element.complete && element.naturalWidth)).toBe(96);
  }

  // A duplicate refers to the same stored image.
  await page.locator(".type-node").filter({ hasText: "우클릭 노드" }).click();
  await page.keyboard.press("ControlOrMeta+d");
  await expect(page.locator(".scene-card img")).toHaveCount(3);
  await expect.poll(async () => (await stored()).nodes.filter((item) => item.image === pngId).length).toBe(3);
  expect((await filesOf(project.id)).length).toBe(3);
});

test("a legacy clipboard with an inline image pastes, stores the image and keeps showing it", async ({ page, request }, info) => {
  const name = "Legacy paste " + info.project.name;
  const { project, canvas, stored } = await canvasWith(request, name, boardV2({}));
  await open(page, project, canvas);
  await expect(page.getByText("빈 곳을 우클릭해 노드를 만드세요.")).toBeVisible();
  const png = await noisePng;
  const text = "MyCanvas selection v1\n" + JSON.stringify({
    type: "mycanvas-board", version: 1, startSceneId: "a", viewport: { x: 0, y: 0, zoom: 1 },
    items: [{ id: "a", type: "scene", x: 0, y: 0, width: 244, height: 200, title: "옛 장면", fileId: "old" }],
    links: [], files: { old: { mimeType: "image/png", dataURL: "data:image/png;base64," + png.toString("base64") } },
  });
  await page.evaluate((text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, text);
  const image = page.locator(".scene-card img");
  await expect(image).toBeVisible();
  // The save stores the image; the editor then shows the stored file instead of the inline copy.
  await expect(image).toHaveAttribute("src", new RegExp(`/files/${sha256(png)}/thumb$`));
  await expect.poll(async () => (await stored()).nodes[0]?.image).toBe(sha256(png));
  const board = await stored();
  expect(board.files).toEqual({});
  await expect.poll(() => image.evaluate((element) => element.complete && element.naturalWidth)).toBe(96);
});

test("the final image shows whole between title and body, even on a card that chose the old thumbnail view (FCV-069, FCV-080)", async ({ page, request }, info) => {
  const name = "Image view " + info.project.name;
  const wide = await noiseImage(200, 80);
  const { project, canvas } = await canvasWith(request, name, boardV2({
    nodes: [node("cover", "표지", { image: "pic", body: "비 오는 밤의 산장" }), node("small", "작은 표지", { image: "pic" })], start: "cover",
    layout: { cover: { x: 80, y: 80, width: 260, height: 420 }, small: { x: 420, y: 80, width: 260, height: 300, imageView: "thumb" } },
    files: { pic: { mimeType: "image/png", name: "wide.png", dataURL: "data:image/png;base64," + wide.toString("base64") } },
  }));
  await open(page, project, canvas);
  for (const id of ["cover", "small"]) {
    const card = page.locator(`[data-item-id="${id}"] .scene-card`);
    const large = card.locator(".scene-image img");
    await expect(large).toBeVisible();
    await expect.poll(() => large.evaluate((image) => image.complete && image.naturalWidth)).toBeGreaterThan(0);
    // Below the title, which stays, at the image's own ratio, never cropped.
    await expect(card.locator(".scene-title")).toBeVisible();
    const [title, picture] = await Promise.all([card.locator(".scene-title"), large].map((item) => item.boundingBox()));
    expect(picture.y).toBeGreaterThan(title.y + title.height);
    expect(await large.evaluate((image) => getComputedStyle(image).objectFit)).toBe("contain");
    expect(Math.abs(picture.width / picture.height - 200 / 80)).toBeLessThan(0.1);
    await large.hover();
    await expect(card.getByRole("group", { name: "이미지 보기" })).toHaveCount(0);
  }
  const body = await page.locator('[data-item-id="cover"] .canvas-markdown').boundingBox();
  const picture = await page.locator('[data-item-id="cover"] .scene-image img').boundingBox();
  expect(body.y).toBeGreaterThan(picture.y + picture.height - 1);
});

test("a JSON export carries its images inline and imports back into another project", async ({ page, request }, info) => {
  const name = "Image export " + info.project.name;
  const png = await noisePng;
  const { project, canvas } = await canvasWith(request, name, boardV2({
    nodes: [node("cover", "표지", { image: "pic" })], start: "cover",
    files: { pic: { mimeType: "image/png", name: "noise.png", dataURL: "data:image/png;base64," + png.toString("base64") } },
  }));
  await open(page, project, canvas);
  await expect(page.locator(".scene-card img")).toBeVisible();
  const exported = page.waitForEvent("download");
  await tool(page, "내보내기").click();
  await button(page, "FronyCanvas 파일").click();
  const raw = await readFile(await (await exported).path());
  const board = JSON.parse(raw);
  expect(board.nodes[0].image).toBe(sha256(png));
  expect(board.files[sha256(png)].dataURL).toMatch(/^data:image\/webp;base64,/);

  const other = "Image import " + info.project.name;
  await request.post("/api/projects", { data: { name: other } });
  await page.goto("/");
  await button(page, other).click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(page, "캔버스 파일 가져오기").click()]);
  await chooser.setFiles({ name: "표지.fronycanvas.json", mimeType: "application/json", buffer: raw });
  await expect(canvasButton(page, "표지")).toBeVisible();
  const image = page.locator(".scene-card img");
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute("src", /\/files\/[0-9a-f]{64}\/thumb$/);
  await expect.poll(() => image.evaluate((element) => element.complete && element.naturalWidth)).toBe(96);
});

for (const theme of ["light", "dark"]) {
  test(`index-card look is readable in the ${theme} theme and loads its fonts`, async ({ page, request }, info) => {
    const name = `Index cards ${theme} ${info.project.name}`;
    const project = await (await request.post("/api/projects", { data: { name } })).json();
    const board = boardV2({
      start: "start", ends: ["end"],
      nodes: [
        node("start", "눈보라 속 조난", {
          body: "## Overview\n길을 잃은 주인공이 헤맨다.\n\n## Assets\n- 연출: 화이트아웃",
          type: "장면", props: [{ key: "장소", value: "설산" }],
        }),
        node("middle", "산장 발견", { body: "불빛이 보인다." }),
        node("end", "사냥꾼 엔딩", { body: "총성이 울린다.", memo: "엔딩 연출을 다시 볼 것" }),
      ],
      containers: [container("act", "2막", ["middle"], { type: "시퀀스", props: [{ key: "분위기", value: "긴장" }] })],
      edges: [
        { id: "go", from: "start", to: "act", title: "불빛을 따라간다", props: [] },
        { id: "finish", from: "act", to: "end", title: "", props: [] },
      ],
      layout: {
        start: { x: 40, y: 40, width: 280, height: 300 },
        act: { x: 400, y: 40, width: 284 },
        middle: { height: 200 },
        end: { x: 780, y: 40, width: 240, height: 160 },
      },
    });
    const look = await (await request.post(`/api/projects/${project.id}/canvases`, { data: { name: "Look", board } })).json();
    await request.post(`/api/projects/${project.id}/canvases`, { data: { name: "Other notes" } });
    await page.goto("/");
    await button(page, "설정 열기").click();
    const settings = page.getByRole("dialog", { name: "설정" });
    await settings.getByRole("radio", { name: theme === "dark" ? "다크 모드" : "밝은 모드" }).check();
    await button(settings, "설정 닫기").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await button(page, name).click();
    await canvasButton(page, "Look").click();
    await page.getByRole("toolbar").waitFor();

    // Start and end show only in 흐름, never on a card or in its band's colour (FCV-106).
    await expect(page.locator(".scene-chip")).toHaveCount(0);
    const band = (id) => page.locator(`[data-item-id="${id}"] .scene-band`).evaluate((element) => getComputedStyle(element).backgroundColor);
    expect([await band("start"), await band("end")]).toEqual([await band("middle"), await band("middle")]);
    await page.locator('[data-item-id="middle"]').click();
    await showDetails(page);
    const surface = await page.locator(".board-surface").boundingBox();
    await page.mouse.click(surface.x + 200, surface.y + surface.height - 120, { button: "right" });
    await expect(page.getByRole("menu", { name: "캔버스 메뉴" })).toBeVisible();

    const ratios = await page.evaluate(() => {
      const rgb = (value) => {
        const parts = value.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/);
        if (!parts) throw new Error(`unparsed colour ${value}`);
        return { channels: parts.slice(1, 4).map(Number), alpha: parts[4] === undefined ? 1 : Number(parts[4]) };
      };
      const luminance = ({ channels }) => {
        const [r, g, b] = channels.map((channel) => {
          const c = channel / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const find = (selector) => {
        const element = document.querySelector(selector);
        if (!element) throw new Error(`missing ${selector}`);
        return element;
      };
      const background = (element) => {
        for (let node = element; node; node = node.parentElement) {
          const color = rgb(getComputedStyle(node).backgroundColor);
          if (color.alpha === 1) return color;
          if (color.alpha > 0) throw new Error(`translucent background on ${node.className}`);
        }
        throw new Error("no opaque background");
      };
      const contrast = (foreground, behind) => {
        const [a, b] = [luminance(foreground), luminance(behind)].sort((x, y) => y - x);
        return Math.round((a + 0.05) / (b + 0.05) * 100) / 100;
      };
      const text = (selector, behind) => {
        const element = find(selector);
        return contrast(rgb(getComputedStyle(element).color), behind ? background(find(behind)) : background(element));
      };
      const card = '[data-item-id="start"]';
      const results = {
        "card title": text(`${card} .scene-title`, `${card} .scene-backing`),
        "card body": text(`${card} .canvas-markdown p`, `${card} .scene-backing`),
        "card section label": text(`${card} .canvas-markdown h2`, `${card} .scene-backing`),
        "card type chip": text(`${card} .type-chip`),
        "card prop key": text(`${card} .prop-row dt`, `${card} .scene-backing`),
        "card prop value": text(`${card} .prop-row dd`, `${card} .scene-backing`),
        "container title": text('[data-item-id="act"] .container-title'),
        "container type chip": text('[data-item-id="act"] .type-chip'),
        "container prop key": text('[data-item-id="act"] .prop-row dt'),
        "container prop value": text('[data-item-id="act"] .prop-row dd'),
        "header canvas name": text(".crumbs h2"),
        "header button": text(".board-toolbar .board-tool:not(:disabled)"),
        "sidebar text": text(".canvas-list .nav-item:not([aria-current])"),
        "sidebar heading": text(".side-label"),
        "selected canvas pill": text('.canvas-list .nav-item[aria-current="page"]'),
        "muted text on panel": text(".side-count"),
        "current canvas menu button": text(".canvas-list-row.is-current .more-button", ".canvas-list-row.is-current"),
        "flow container row": text(".flow-container:not(.is-current) .flow-title"),
        "flow container type chip": text(".flow-container .type-chip"),
        "flow container count": text(".flow-count"),
        "flow node row": text(".flow-node:not(.is-current) .flow-title"),
        "flow selected row": text(".flow-node.is-current .flow-title"),
        "flow selected number": text(".flow-node.is-current .flow-number"),
        "flow start mark": text(".mark-start"),
        "flow end mark": text(".mark-end"),
        "sidebar footer action": text(".sidebar-file-actions .quiet"),
        "panel kind": text(".selection-kind"),
        "panel title": text(".selection-title-input"),
        "panel close": text(".selection-head .quiet"),
        "panel section label": text(".selection-body .inspector-section h3"),
        "panel field label": text(".selection-body .board-field span"),
        "panel image placeholder": text(".inspector-image-empty"),
        "panel note": text(".selection-body .inspector-note"),
        "panel image button": text(".inspector-image-open"),
        "panel remove": text(".inspector-remove"),
        "status pill": text(".board-status > span"),
        "edge label": contrast(
          rgb(getComputedStyle(find(".react-flow__edge-text")).fill),
          rgb(getComputedStyle(find(".react-flow__edge-textbg")).fill),
        ),
      };
      document.querySelectorAll('[role="menu"] [role="menuitem"]').forEach((item, index) => {
        results[`menu item ${index + 1}`] = contrast(rgb(getComputedStyle(item).color), background(item));
        const hint = item.querySelector(".menu-hint, kbd");
        if (hint) results[`menu hint ${index + 1}`] = contrast(rgb(getComputedStyle(hint).color), background(hint));
      });
      const desk = background(find(".react-flow"));
      results["card outline vs desk"] = contrast(rgb(getComputedStyle(find(`${card} .component-outline path`)).stroke), desk);
      results["selected outline vs desk"] = contrast(rgb(getComputedStyle(find('[data-item-id="middle"] .component-outline path')).stroke), desk);
      return results;
    });
    info.annotations.push({ type: "contrast", description: JSON.stringify(ratios) });
    expect(Object.keys(ratios)).toEqual(expect.arrayContaining(["menu item 2", "menu hint 1", "menu hint 2"]));
    for (const [label, ratio] of Object.entries(ratios)) {
      expect(ratio, label).toBeGreaterThanOrEqual(label.includes("outline") ? 3 : 4.5);
    }

    await page.keyboard.press("Escape");
    // The sidebar's ⋯ menus, one per kind.
    const menus = {};
    for (const [trigger, name] of [["프로젝트 메뉴", "project"], ["Look 메뉴", "canvas"]]) {
      await button(page, trigger).click();
      Object.assign(menus, await contrastOf(page, [
        [`${name} menu item`, ".action-menu button:not(.error-text)"],
        [`${name} menu danger item`, ".action-menu button.error-text"],
      ]));
      await page.keyboard.press("Escape");
      await expect(page.locator(".action-menu")).toHaveCount(0);
    }
    info.annotations.push({ type: "sidebar menu contrast", description: JSON.stringify(menus) });
    for (const [label, ratio] of Object.entries(menus)) expect(ratio, label).toBeGreaterThanOrEqual(4.5);

    // A node's memo (FCV-078): the tab on its card, then the open note, with the panel folded so it covers neither.
    await page.keyboard.press("Escape");
    await button(panelOf(page), "선택 정보 접기").click();
    await expect(panelOf(page)).toHaveCount(0);
    const memoMark = '[data-item-id="end"] .node-memo-mark';
    const memo = await contrastOf(page, [["memo tab", memoMark]]);
    await page.locator(memoMark).click();
    Object.assign(memo, await contrastOf(page, [["memo text", ".node-memo-text p"], ["memo button", ".node-memo-bar button"]]));
    info.annotations.push({ type: "memo contrast", description: JSON.stringify(memo) });
    for (const [label, ratio] of Object.entries(memo)) expect(ratio, label).toBeGreaterThanOrEqual(4.5);
    await button(page, "메모 닫기").click();
    await page.locator('[data-item-id="middle"] .scene-title').click();
    await showDetails(page);
    await expect(panelOf(page)).toBeVisible();

    const zoom = page.locator(".board-zoom output");
    const percent = async () => parseInt(await zoom.textContent());
    const opened = await percent();
    await button(page, "확대").click();
    await expect.poll(percent).toBeGreaterThan(opened);
    await button(page, "축소").click();
    await button(page, "축소").click();
    await expect.poll(percent).toBeLessThan(opened);

    await expect.poll(() => page.evaluate(async () => {
      await document.fonts.ready;
      const loaded = (family) => [...document.fonts].some((face) =>
        face.family.replace(/"/g, "") === family && face.status === "loaded");
      return loaded("Gaegu") && loaded("Gaegu Text") && loaded("FronyCanvasSketch") &&
        document.fonts.check('400 25px FronyCanvasSketch', "눈보라 속 조난") &&
        document.fonts.check('400 14px FronyCanvasSketch', "길을 잃은 주인공이 헤맨다") &&
        document.fonts.check('400 14px "Gaegu Text"', "선택 정보");
    })).toBe(true);

    // The image view (FCV-024, one screen since FCV-072): header, buttons, tiles, metadata labels and values.
    const set = `/api/projects/${project.id}/canvases/${look.id}/images/middle`;
    const added = [];
    for (const [width, height] of [[90, 60], [60, 90], [70, 70]]) {
      const response = await request.post(`${set}/retrieval`, { data: await candidateUpload(width, height) });
      expect(response.status()).toBe(200);
      added.push((await response.json()).set.retrieval.at(-1).file);
    }
    // A refined image under Draft-02, so the view opens on Draft-01 with its remove button on.
    await request.post(`${set}/refine/${added[1]}`, { data: await candidateUpload(50, 80) });
    await page.locator('[data-item-id="middle"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "이미지 작업" }).click();
    const view = page.getByRole("dialog", { name: "이미지 작업" });
    await expect(view.getByText("모델")).toBeVisible();
    const before = await contrastOf(page, [
      ["count", ".curation-count"],
      ["close button", ".curation-close"],
      ["remove button", ".curation-ghost:not(:disabled)"],
      ["final button", ".curation-figure .curation-final"],
      ["add tile", ".curation-add:not(:disabled)"],
      ["rail heading", ".curation-rail h3"],
      ["family heading", ".curation-family h3"],
      ["family note", ".curation-family h3 .curation-muted"],
      ["tile code", ".curation-tile:not(.is-current) .curation-tile-code"],
      ["current tile code", ".curation-tile.is-current .curation-tile-code"],
      ["figure code", ".curation-figure figcaption strong"],
      ["figure note", ".curation-figure figcaption .curation-muted"],
      ["metadata heading", ".curation-meta h3"],
      ["metadata section", ".curation-meta-label"],
      ["metadata label", ".curation-meta dt"],
      ["metadata value", ".curation-meta dd"],
      ["fold label", ".curation-fold > summary"],
      ["prompt box", ".curation-prompt"],
      ["node body", ".curation-node-body"],
      ["metadata lineage", ".curation-lineage-line"],
      ["node heading", ".curation-node h3"],
      ["node section", ".curation-node .curation-meta-label"],
    ]);
    await page.keyboard.press("f");
    await expect(view.locator(".curation-tag")).toHaveCount(2);
    const after = await contrastOf(page, [
      ["final tag", ".curation-tag"],
      ["chosen final button", ".curation-final.is-final"],
      ["final mark", ".curation-final-status"],
      ["notice", ".curation-notice"],
    ]);
    info.annotations.push({ type: "image view contrast", description: JSON.stringify({ ...before, ...after }) });
    for (const [label, ratio] of Object.entries({ ...before, ...after })) expect(ratio, label).toBeGreaterThanOrEqual(4.5);

    // 변경 이력 (FCV-025): an entry per source, and the in-app confirm of a restore.
    await view.locator(".curation-close").click();
    await expect(view).toHaveCount(0);
    await savedPill(page);
    const lookPath = `/api/projects/${project.id}/canvases/${look.id}`;
    for (const source of ["mcp", "api", "browser"]) {
      const stored = await request.get(lookPath);
      const document = await stored.json();
      const response = await request.put(lookPath, {
        data: { ...document, nodes: document.nodes.map((item) => item.id === "end" ? { ...item, body: `${source} 메모` } : item) },
        headers: { "If-Match": stored.headers().etag, "X-FronyCanvas-Source": source },
      });
      expect(response.status()).toBe(204);
    }
    await expect(page.getByText("browser 메모")).toBeVisible();
    await button(page, "Look 메뉴").click();
    await page.getByRole("menuitem", { name: "변경 이력" }).click();
    const historyView = page.getByRole("dialog", { name: "변경 이력" });
    await expect(historyView.locator(".history-source")).toHaveText(["API", "AI", "브라우저", "출처 모름"]);
    await historyView.getByRole("button", { name: "이 버전으로 되돌리기" }).first().click();
    const history = await contrastOf(page, [
      ["history title", "#history-title"],
      ["history canvas name", ".history-canvas"],
      ["history close", ".history-dialog header .quiet"],
      ["history note", ".history-note"],
      ["history time", ".history-entry time"],
      ["history detail", ".history-detail"],
      ["history source browser", ".history-source.source-browser"],
      ["history source ai", ".history-source.source-mcp"],
      ["history source api", ".history-source.source-api"],
      ["history source unknown", ".history-source.source-unknown"],
      ["history restore", ".history-entry .history-entry-line .quiet"],
      ["history confirm text", ".history-confirm p"],
      ["history confirm button", ".history-confirm .primary"],
      ["history cancel", ".history-confirm .quiet"],
    ]);
    info.annotations.push({ type: "history contrast", description: JSON.stringify(history) });
    for (const [label, ratio] of Object.entries(history)) expect(ratio, label).toBeGreaterThanOrEqual(4.5);
  });
}

// WCAG contrast of each check's text colour against the first opaque background behind it.
function contrastOf(page, checks) {
  return page.evaluate((checks) => {
    const rgb = (value) => {
      const parts = value.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/);
      if (!parts) throw new Error(`unparsed colour ${value}`);
      return { channels: parts.slice(1, 4).map(Number), alpha: parts[4] === undefined ? 1 : Number(parts[4]) };
    };
    const luminance = ({ channels }) => {
      const [r, g, b] = channels.map((channel) => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const background = (element) => {
      for (let node = element; node; node = node.parentElement) {
        const color = rgb(getComputedStyle(node).backgroundColor);
        if (color.alpha === 1) return color;
        if (color.alpha > 0) throw new Error(`translucent background on ${node.className}`);
      }
      throw new Error("no opaque background");
    };
    const results = {};
    for (const [label, selector] of checks) {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`missing ${selector}`);
      const [a, b] = [luminance(rgb(getComputedStyle(element).color)), luminance(background(element))].sort((x, y) => y - x);
      results[label] = Math.round((a + 0.05) / (b + 0.05) * 100) / 100;
    }
    return results;
  }, checks);
}

const childOrder = (board, id) => board.containers.find((item) => item.id === id)?.nodes;
// Titles of a container's cards on screen, top to bottom.
const shownOrder = (page, id) => page.locator(`.react-flow__node[data-id="${id}"]`).evaluate((folder) => {
  const nodes = [...document.querySelectorAll(".react-flow__node-node")].filter((card) => {
    const a = card.getBoundingClientRect();
    const b = folder.getBoundingClientRect();
    return a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
  });
  return nodes.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((card) => card.dataset.id);
});

test("a reload reopens the project and canvas that were open, and falls back when they are gone", async ({ page, request }, info) => {
  const name = "Reload " + info.project.name;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const path = `/api/projects/${project.id}/canvases`;
  const board = boardV2({ nodes: [node("a", "가")], layout: { a: { x: 40, y: 40 } } });
  const canvas = await (await request.post(path, { data: { name: "남는 캔버스", board } })).json();
  const reopen = async (url) => {
    await page.goto("about:blank");
    await page.goto(url);
  };
  await open(page, name, canvas.name);
  await expect(page).toHaveURL(new RegExp(`/#/${project.id}/${canvas.id}$`));
  await page.reload();
  await expect(canvasButton(page, canvas.name)).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[data-item-id="a"]')).toBeVisible();

  await button(page, "프로젝트 홈").click();
  await expect(page).toHaveURL(new RegExp(`/#/${project.id}$`));
  await page.reload();
  await expect(button(page, "프로젝트 홈")).toHaveAttribute("aria-current", "page");

  // A canvas in the trash leaves its project open; a project that does not exist leaves the list.
  await request.put(`${path}/${canvas.id}/archive`, { data: { archived: true } });
  await reopen(`/#/${project.id}/${canvas.id}`);
  await expect(button(page, "프로젝트 홈")).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveURL(new RegExp(`/#/${project.id}$`));
  await reopen("/#/00000000-0000-0000-0000-000000000000/missing");
  await expect(page.locator(".project-card").filter({ hasText: name })).toBeVisible();
  await expect(page).toHaveURL(/:\d+\/$/);
});

test("a container comes from the canvas menu and shows its empty state", async ({ page, request }, info) => {
  const board = await canvasWith(request, "Container menu " + info.project.name, boardV2({ nodes: [node("a", "가")], layout: { a: { x: 40, y: 40 } } }));
  await open(page, board.project, board.canvas);
  await showDetails(page);
  await page.locator(".board-surface").click({ button: "right", position: { x: 420, y: 120 } });
  await page.getByRole("menuitem", { name: "컨테이너 만들기" }).click();
  await expect.poll(async () => (await board.stored()).containers).toEqual([expect.objectContaining({ title: "새 컨테이너", nodes: [] })]);
  await savedPill(page);
  const folder = page.locator(".type-container");
  await expect(folder.getByText("노드를 끌어다 놓으세요")).toBeVisible();
  await expect(panelOf(page).locator(".selection-kind")).toHaveText("컨테이너");
  await page.reload();
  await open(page, board.project, board.canvas);
  await expect(page.locator(".type-container .container-title")).toHaveText("새 컨테이너");
});

test("the panel header renames in place, and 높이 맞춤 fits a card to its content, inside a container too", async ({ page, request }, info) => {
  const long = Array.from({ length: 14 }, (_, index) => `${index + 1}번째 줄`).join("\n");
  const board = await canvasWith(request, "Fit height " + info.project.name, boardV2({
    nodes: [node("free", "홀로", { body: long }), node("kept", "담긴", { body: "짧은 설명" })],
    containers: [container("box", "상자", ["kept"])],
    layout: { free: { x: 40, y: 40 }, box: { x: 400, y: 40 }, kept: { height: 300 } },
  }));
  await open(page, board.project, board.canvas);
  await showDetails(page);
  await panToOrigin(page);
  const panel = panelOf(page);

  // The header's title is the one 제목 field, and it renames the element in place.
  await page.locator('[data-item-id="box"] .container-title').click();
  await expect(panel.locator(".selection-kind")).toHaveText("컨테이너");
  await expect(panel.getByLabel("제목", { exact: true })).toHaveCount(1);
  await panel.getByLabel("제목", { exact: true }).fill("새 상자");
  await page.keyboard.press("Enter");
  await expect(panel.getByLabel("제목", { exact: true })).not.toBeFocused();
  await expect(page.locator('[data-item-id="box"] .container-title')).toHaveText("새 상자");
  await expect.poll(async () => (await board.stored()).containers[0].title).toBe("새 상자");

  // A long body overflows the default card until 높이 맞춤, which took the old check button's place.
  const free = page.locator('[data-item-id="free"]');
  const overflow = () => free.locator(".canvas-markdown").evaluate((body) => body.scrollHeight - body.clientHeight);
  expect(await overflow()).toBeGreaterThan(20);
  await free.dblclick();
  await expect(button(free, "편집 완료")).toHaveCount(0);
  await button(free, "높이 맞춤").click();
  // A click on the empty canvas leaves editing.
  await page.locator(".board-surface").click({ position: { x: 340, y: 600 } });
  await expect(free.getByRole("textbox")).toHaveCount(0);
  expect(await overflow()).toBeLessThanOrEqual(1);
  await expect.poll(async () => (await board.stored()).layout.free.height).toBeGreaterThan(165);

  // A short body in a container shrinks its card, the container follows, and one undo brings both back.
  const kept = page.locator('[data-item-id="kept"]');
  const folder = page.locator('[data-item-id="box"]');
  const tall = (await folder.boundingBox()).height;
  await kept.dblclick();
  await button(kept, "높이 맞춤").click();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await folder.boundingBox()).height).toBeLessThan(tall - 100);
  await expect.poll(async () => (await board.stored()).layout.kept.height).toBeLessThan(200);
  await tool(page, "실행 취소").click();
  await expect.poll(async () => (await folder.boundingBox()).height).toBe(tall);
});

test("entering editing moves nothing on the card, even a wrapped title", async ({ page, request }, info) => {
  const board = await canvasWith(request, "Still edit " + info.project.name, boardV2({
    nodes: [
      node("wrapped", "주인공이 산장에 도착한다", { body: "눈보라가 친다.\n문이 열려 있다.", type: "장면", props: [{ key: "장소", value: "산장" }] }),
      node("pictured", "짧은 제목", { body: "본문 한 줄", image: "pic" }),
    ],
    start: "wrapped",
    files: { pic: { mimeType: "image/png", dataURL: "data:image/png;base64," + (await noisePng).toString("base64") } },
    layout: { wrapped: { x: 40, y: 40, height: 260 }, pictured: { x: 360, y: 40, height: 320 } },
  }));
  await page.setViewportSize({ width: 1400, height: 720 });
  await open(page, board.project, board.canvas);
  await panToOrigin(page);
  for (const id of ["wrapped", "pictured"]) {
    const card = page.locator(`[data-item-id="${id}"]`);
    const parts = () => card.evaluate((root) => Object.fromEntries([
      ["title", ".scene-title, .node-inline-title"], ["type", ".type-chip"], ["props", ".prop-rows"],
      ["divider", ".scene-divider"], ["image", ".scene-card-content > img"], ["body", ".scene-card-content > .canvas-markdown, .node-inline-body"],
    ].map(([name, selector]) => {
      const box = root.querySelector(selector)?.getBoundingClientRect();
      // The body box may grow downward to give room to type; its top and every other part stay put.
      return [name, box && [box.left, box.top, box.width, name === "body" ? 0 : box.height]];
    })));
    await card.click();
    const before = await parts();
    if (id === "wrapped") expect(before.title[3]).toBeGreaterThan(50);
    await card.locator(".scene-title").dblclick();
    const title = card.getByRole("textbox", { name: "노드 제목" });
    await expect(title).toBeFocused();
    const after = await parts();
    for (const [name, box] of Object.entries(before)) {
      if (!box) continue;
      box.forEach((value, index) => expect(Math.abs(after[name][index] - value), `${id} ${name}`).toBeLessThan(0.6));
    }
    // A title stays one line: Enter adds no break.
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await expect(title).not.toHaveValue(/\n/);
    await page.keyboard.press("Escape");
  }
});

test("nodes move freely in a container that wraps them, join it where dropped and leave it by its button (FCV-053)", async ({ page, request }, info) => {
  const board = await canvasWith(request, "Container drag " + info.project.name, boardV2({
    nodes: [node("a", "가"), node("b", "나"), node("c", "다"), node("d", "라")],
    layout: {
      a: { x: 160, y: 120, height: 100 }, b: { x: 160, y: 280, height: 100 },
      c: { x: 520, y: 120, height: 100 }, d: { x: 900, y: 120, height: 100 },
    },
  }));
  await open(page, board.project, board.canvas);
  const card = (id) => page.locator(`[data-item-id="${id}"]`);
  const folder = page.locator(".type-container");
  const frame = async (locator) => {
    const box = await locator.boundingBox();
    return Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value)]));
  };
  const inside = async (id) => {
    const [item, around] = [await frame(card(id)), await frame(folder)];
    return item.x >= around.x && item.x + item.width <= around.x + around.width && item.y >= around.y && item.y + item.height <= around.y + around.height;
  };

  // Grouped nodes stay where they were drawn; the container goes around them.
  const grouped = { a: await frame(card("a")), b: await frame(card("b")) };
  await card("a").click();
  await card("b").click({ modifiers: ["ControlOrMeta"] });
  await card("b").click({ button: "right" });
  await page.getByRole("menuitem", { name: "컨테이너로 묶기" }).click();
  await expect.poll(async () => (await board.stored()).containers.length).toBe(1);
  const id = (await board.stored()).containers[0].id;
  expect({ a: await frame(card("a")), b: await frame(card("b")) }).toEqual(grouped);
  expect([await inside("a"), await inside("b")]).toEqual([true, true]);

  // A free node dropped on the container joins it there.
  await dragTo(page, card("c"), { x: 300, y: 230 });
  await expect.poll(async () => childOrder(await board.stored(), id)).toEqual(["a", "b", "c"]);
  await expect.poll(() => inside("c")).toBe(true);

  // Dragged past the edge, below and right or above and left, a node stays in its container, which grows
  // around it while the others stay put (compared as stored, since a drag near the edge pans the view).
  const placeOf = async (key) => (await board.stored()).layout[key];
  const [a, anchor] = [await placeOf("a"), await placeOf(id)];
  await dragTo(page, card("b"), { x: 520, y: 520 });
  await expect.poll(async () => (await board.stored()).layout.b.dx).toBeGreaterThan(200);
  await expect.poll(() => inside("b")).toBe(true);
  await dragTo(page, card("c"), { x: 110, y: 60 });
  await expect.poll(async () => (await board.stored()).layout.c.dx).toBeLessThan(0);
  await expect.poll(() => inside("c")).toBe(true);
  expect(childOrder(await board.stored(), id)).toEqual(["a", "b", "c"]);
  expect([await placeOf("a"), await placeOf(id)]).toEqual([a, anchor]);

  // The node's toolbar takes it out, beside the container.
  await card("b").dblclick();
  await card("b").getByRole("button", { name: "컨테이너에서 빼기" }).click();
  await expect.poll(async () => childOrder(await board.stored(), id)).toEqual(["a", "c"]);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await frame(card("b"))).x > (await frame(folder)).x + (await frame(folder)).width).toBe(true);

  // A reload draws everything where it was, measured from a in canvas units: it opens fitted again (FCV-076).
  const shown = async () => {
    const { zoom } = await viewOf(page);
    const from = await card("a").boundingBox();
    const relative = async (locator) => {
      const { x, y, width, height } = await locator.boundingBox();
      return [x - from.x, y - from.y, width, height].map((value) => value / zoom);
    };
    return [...await relative(card("b")), ...await relative(card("c")), ...await relative(folder)];
  };
  const before = await shown();
  await savedPill(page);
  await page.reload();
  await open(page, board.project, board.canvas);
  await expect.poll(async () => (await shown()).every((value, index) => Math.abs(value - before[index]) < 1.5)).toBe(true);
});

test("높이 맞춤 on a node in an old stacked container pushes the nodes below it down (FCV-053)", async ({ page, request }, info) => {
  const lines = Array.from({ length: 24 }, (_, index) => `${index + 1}번째 줄`).join("\n");
  const board = await canvasWith(request, "Container grow " + info.project.name, boardV2({
    nodes: [node("a", "위", { body: lines }), node("b", "아래")],
    containers: [container("box", "상자", ["a", "b"])],
    layout: { box: { x: 60, y: 60 }, a: { height: 120 }, b: { height: 120 } },
  }));
  await open(page, board.project, board.canvas);
  const box = (id) => page.locator(`[data-item-id="${id}"]`).boundingBox();
  const [a, b] = [await box("a"), await box("b")];
  await page.locator('[data-item-id="a"]').click();
  await button(page.locator('[data-item-id="a"]'), "높이 맞춤").click();
  await expect.poll(async () => (await box("a")).height).toBeGreaterThan(a.height + 100);
  const [grownA, movedB] = [await box("a"), await box("b")];
  expect(movedB.y - b.y).toBeCloseTo(grownA.height - a.height, 0);
  expect(movedB.y).toBeGreaterThan(grownA.y + grownA.height);
});

test("a height an AI asked to fit is measured by the open tab and saved, pushing the nodes below it (FCV-059)", async ({ page, request }, info) => {
  const lines = Array.from({ length: 24 }, (_, index) => `${index + 1}번째 줄`).join("\n");
  const board = await canvasWith(request, "AI fit " + info.project.name, boardV2({
    nodes: [node("a", "위", { body: lines }), node("b", "아래"), node("c", "옆")],
    containers: [container("box", "상자", ["a", "b"])],
    layout: { box: { x: 60, y: 60 }, a: { dx: 0, dy: 0, height: 200, fit: true }, b: { dx: 0, dy: 212, height: 120 }, c: { x: 600, y: 60, fit: true } },
  }));
  await open(page, board.project, board.canvas);
  await expect.poll(async () => {
    const stored = await board.stored();
    return [stored.layout.a.fit, stored.layout.c.fit, stored.layout.a.height > 500, stored.layout.c.height];
  }).toEqual([undefined, undefined, true, expect.any(Number)]);
  const stored = await board.stored();
  expect(stored.layout.b.dy - 212).toBe(stored.layout.a.height - 200);
  // The tab takes the measured board in, so its own next save carries it and nothing conflicts.
  await expect(page.locator('[data-item-id="a"]')).toHaveCSS("height", `${stored.layout.a.height}px`);
  await expect(page.getByText("저장 충돌")).toHaveCount(0);
  // Measured with the card's own fonts: 높이 맞춤 pressed now finds the same height.
  await page.locator('[data-item-id="a"]').click();
  await button(page.locator('[data-item-id="a"]'), "높이 맞춤").click();
  await savedPill(page);
  expect((await board.stored()).layout.a.height).toBe(stored.layout.a.height);
});

test("the open tab reports the canvas area it shows, and again after a wheel pan (FCV-060)", async ({ page, request }, info) => {
  const board = await canvasWith(request, "Owner view " + info.project.name, boardV2({
    nodes: [node("a", "가")], layout: { a: { x: 0, y: 0 } },
  }));
  const reported = [];
  page.on("request", (sent) => {
    if (sent.method() === "PUT" && sent.url().includes("/view/")) reported.push(JSON.parse(sent.postData()).view);
  });
  await open(page, board.project, board.canvas);
  await expect.poll(() => reported.length).toBeGreaterThan(0);
  const first = reported.at(-1);
  expect(first.width).toBeGreaterThan(100);
  expect(first.height).toBeGreaterThan(100);
  const pane = page.locator(".react-flow__pane");
  const box = await pane.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => reported.at(-1)?.y).toBeGreaterThan(first.y + 100);
  expect(reported.at(-1).height).toBeCloseTo(first.height, 0);
});

test("deleting a container keeps its nodes, and undo restores both", async ({ page, request }, info) => {
  const board = await canvasWith(request, "Container delete " + info.project.name, boardV2({
    nodes: [node("a", "가"), node("b", "나")],
    containers: [container("box", "상자", ["a", "b"])],
    layout: { box: { x: 60, y: 60 } },
  }));
  await open(page, board.project, board.canvas);
  await page.locator(".type-container .container-title").click();
  await page.keyboard.press("Delete");
  await expect.poll(async () => {
    const stored = await board.stored();
    return [stored.containers.length, stored.nodes.map((item) => [item.id, stored.layout[item.id]?.x])];
  }).toEqual([0, [["a", 72], ["b", 72]]]);
  await savedPill(page);
  await expect(page.locator(".type-node")).toHaveCount(2);

  await tool(page, "실행 취소").click();
  await expect.poll(async () => childOrder(await board.stored(), "box")).toEqual(["a", "b"]);
  await savedPill(page);
  await page.reload();
  await open(page, board.project, board.canvas);
  await expect.poll(() => shownOrder(page, "box")).toEqual(["a", "b"]);
});

test("connections join nodes only: a container offers no handle, and one an older board holds still draws (FCV-097)", async ({ page, request }, info) => {
  const board = await canvasWith(request, "Container edges " + info.project.name, boardV2({
    nodes: [node("n", "시작점"), node("m", "다음")],
    containers: [container("one", "하나", []), container("two", "둘", [])],
    edges: [{ id: "old", from: "two", to: "m", title: "", props: [] }],
    layout: { n: { x: 40, y: 60 }, one: { x: 400, y: 60 }, two: { x: 760, y: 60 }, m: { x: 40, y: 400 } },
  }));
  await open(page, board.project, board.canvas);
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await expect(page.locator('[data-item-id="one"] .react-flow__handle')).toHaveClass([/handle-off/, /handle-off/]);
  async function connect(from, to) {
    const start = await page.locator(`[data-item-id="${from}"] .handle-out`).boundingBox();
    const end = await page.locator(`[data-item-id="${to}"] .react-flow__handle-left`).boundingBox();
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 10 });
    await page.mouse.up();
  }
  // Dropped on a container, the drag makes neither a connection nor a new node; node to node still connects.
  await connect("n", "one");
  await connect("n", "m");
  await expect.poll(async () => (await board.stored()).edges.map(({ from, to }) => [from, to])).toEqual([["two", "m"], ["n", "m"]]);
  expect((await board.stored()).nodes.map(({ id }) => id)).toEqual(["n", "m"]);
  await savedPill(page);
  await page.reload();
  await open(page, board.project, board.canvas);
  await expect(page.locator(".react-flow__edge")).toHaveCount(2);
});

test("props, type, and end node are edited in the inspector; props and type show on the card, the end in 흐름", async ({ page, request }, info) => {
  const board = await canvasWith(request, "Inspector props " + info.project.name, boardV2({
    nodes: [node("a", "출발"), node("b", "도착")],
    edges: [{ id: "go", from: "a", to: "b", title: "간다", props: [] }],
    start: "a",
    layout: { a: { x: 40, y: 60 }, b: { x: 400, y: 60 } },
  }));
  await open(page, board.project, board.canvas);
  await showDetails(page);
  await page.locator('[data-item-id="b"]').click();
  const settings = panelOf(page);
  await expect(settings.locator(".selection-kind")).toHaveText("노드");
  await expect(settings.getByText(/장면|컴포넌트/)).toHaveCount(0);

  await settings.getByLabel("유형").fill("엔딩 장면 ");
  await button(settings, "속성 추가").click();
  await settings.getByRole("group", { name: "속성 1" }).getByLabel("키").fill(" 장소 ");
  await settings.getByRole("group", { name: "속성 1" }).getByLabel("값").fill("설산");
  await button(settings, "속성 추가").click();
  await settings.getByRole("group", { name: "속성 2" }).getByLabel("키").fill("장소");
  await expect(settings.getByRole("alert")).toHaveText('"장소" 속성이 이미 있습니다.');
  await expect.poll(async () => (await board.stored()).nodes[1]).toMatchObject({ type: "엔딩 장면", props: [{ key: "장소", value: "설산" }] });
  await settings.getByRole("group", { name: "속성 2" }).getByLabel("키").fill("날씨");
  await settings.getByRole("group", { name: "속성 2" }).getByLabel("값").fill("눈보라");
  await expect(settings.getByRole("alert")).toHaveCount(0);
  await button(settings.getByRole("group", { name: "속성 2" }), "위로").click();
  await settings.getByLabel("끝 노드").check();
  await expect.poll(async () => {
    const stored = await board.stored();
    return [stored.nodes[1].props, stored.ends];
  }).toEqual([[{ key: "날씨", value: "눈보라" }, { key: "장소", value: "설산" }], ["b"]]);
  await savedPill(page);

  await page.reload();
  await open(page, board.project, board.canvas);
  const card = page.locator('[data-item-id="b"]');
  await expect(card.locator(".scene-chip")).toHaveCount(0);
  await expect(page.getByRole("list", { name: "흐름" }).locator(".mark-end")).toHaveCount(1);
  await expect(card.locator(".type-chip")).toHaveText("엔딩 장면");
  await expect(card.locator(".prop-row")).toHaveText(["날씨:눈보라", "장소:설산"]);
});

test("a directed connection shows an arrow and a relation none", async ({ page, request }, info) => {
  const project = await (await request.post("/api/projects/import", {
    data: { ...exampleProject, project: { ...exampleProject.project, name: "화살표 검증 " + info.project.name } },
  })).json();
  await open(page, project.name, project.canvases[0].name);
  const arrow = (label) => page.locator(`.react-flow__edge[aria-label="${label}"] .react-flow__edge-path`);
  await expect(arrow("열차에 탄다")).toHaveAttribute("marker-end", /url/);
  await expect(arrow("연결")).not.toHaveAttribute("marker-end", /./);
});

test("image view: the prompt and the node's body fold at one height and scroll past it, the prompt folded and the body open (FCV-075)", async ({ page, request }, info) => {
  const name = `Folds ${info.project.name}`;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const body = Array.from({ length: 40 }, (_, n) => `${n + 1}번째 줄`).join("\n");
  const canvas = await (await request.post(`/api/projects/${project.id}/canvases`, { data: { name: "Board", board: boardV2({
    nodes: [node("cabin", "산장 발견", { body })], layout: { cabin: { x: 80, y: 60, width: 260, height: 320 } },
  }) } })).json();
  const set = `/api/projects/${project.id}/canvases/${canvas.id}/images/cabin`;
  for (const size of [70, 80]) {
    const upload = await candidateUpload(size, size);
    upload.generation.prompt = Array.from({ length: 30 }, (_, n) => `프롬프트 ${n + 1}행`).join("\n");
    expect((await request.post(`${set}/retrieval`, { data: upload })).status()).toBe(200);
  }
  await open(page, name, "Board");
  await page.locator('[data-item-id="cabin"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "이미지 작업" }).click();
  const view = page.getByRole("dialog", { name: "이미지 작업" });
  const prompt = view.locator(".curation-fold").filter({ has: page.locator("summary", { hasText: /^프롬프트$/ }) });
  const bodyFold = view.locator(".curation-fold").filter({ has: page.locator("summary", { hasText: "본문" }) });

  // By default the prompts are folded and the body is open.
  await expect(bodyFold).toHaveAttribute("open", "");
  await expect(view.locator(".curation-node-body")).toBeVisible();
  await expect(prompt).not.toHaveAttribute("open");
  await expect(view.locator(".curation-prompt").first()).toBeHidden();
  await prompt.locator("summary").click();
  await expect(view.locator(".curation-prompt").first()).toBeVisible();

  // Both boxes stop at one height and scroll the rest.
  const size = (locator) => locator.evaluate((box) => ({ height: box.clientHeight, scroll: box.scrollHeight }));
  const [promptBox, bodyBox] = [await size(view.locator(".curation-prompt").first()), await size(view.locator(".curation-node-body"))];
  expect(promptBox.height).toBe(bodyBox.height);
  expect(promptBox.scroll).toBeGreaterThan(promptBox.height);
  expect(bodyBox.scroll).toBeGreaterThan(bodyBox.height);

  // What is folded or open stays so while other images are shown.
  await bodyFold.locator("summary").click();
  await expect(view.locator(".curation-node-body")).toBeHidden();
  await button(view.getByRole("navigation", { name: "시안" }), "Draft-01 보기").click();
  await expect(view.locator(".curation-figure figcaption strong")).toHaveText("Draft-01");
  await expect(view.locator(".curation-prompt").first()).toBeVisible();
  await expect(view.locator(".curation-node-body")).toBeHidden();
});

test("image view: an image's name is edited in its details, cleared back to its code, follows a rename made elsewhere, and names its download (FCV-099, FCV-100)", async ({ page, request }, info) => {
  const name = `Image names ${info.project.name}`;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const canvas = await (await request.post(`/api/projects/${project.id}/canvases`, { data: { name: "Board", board: boardV2({
    nodes: [node("cabin", "산장 발견")], layout: { cabin: { x: 80, y: 60, width: 260, height: 320 } },
  }) } })).json();
  const set = `/api/projects/${project.id}/canvases/${canvas.id}/images/cabin`;
  const added = await (await request.post(`${set}/retrieval`, { data: { ...(await candidateUpload(70, 70)), name: "부두-01.png" } })).json();
  const file = added.set.retrieval[0].file;
  const stored = async () => (await (await request.get(`/api/projects/${project.id}/files/${file}/meta`)).json()).original.name ?? null;
  await open(page, name, "Board");
  await page.locator('[data-item-id="cabin"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "이미지 작업" }).click();
  const view = page.getByRole("dialog", { name: "이미지 작업" });
  const field = view.getByLabel("이미지 이름");
  const caption = view.locator(".curation-figure figcaption .curation-name");
  await expect(field).toHaveValue("부두-01.png");
  await expect(caption).toHaveText("부두-01.png");

  await field.fill("새벽 부두");
  await field.press("Enter");
  await expect.poll(stored).toBe("새벽 부두");
  await expect(caption).toHaveText("새벽 부두");
  // Escape puts the saved name back and leaves the view open; arrow keys in the field move the caret, not the image.
  await field.fill("잘못 쓴 이름");
  await field.press("ArrowLeft");
  await field.press("Escape");
  await expect(field).toHaveValue("새벽 부두");
  await expect(view).toBeVisible();
  // An empty name shows the code again.
  await field.fill("");
  await field.press("Enter");
  await expect.poll(stored).toBe(null);
  await expect(caption).toHaveCount(0);
  await expect(field).toHaveAttribute("placeholder", "Draft-01");
  // A rename made elsewhere, by the AI over MCP for one, shows in the open view.
  expect((await request.patch(`/api/projects/${project.id}/files/${file}/meta`, { data: { name: "바깥에서 바꿈" } })).status()).toBe(200);
  await expect(field).toHaveValue("바깥에서 바꿈");
  await expect(caption).toHaveText("바깥에서 바꿈");
  // 다운로드 saves the stored WebP under the name, or without one under the node's title and code (FCV-100).
  const save = async () => {
    const [download] = await Promise.all([page.waitForEvent("download"), view.getByRole("link", { name: "다운로드" }).click()]);
    // WebKit hands the name over as it would save it: decomposed (NFD) on a Mac, spaces as "_" on Linux.
    return download.suggestedFilename().normalize("NFC").replaceAll("_", " ");
  };
  expect(await save()).toBe("바깥에서 바꿈.webp");
  await field.fill("");
  await field.press("Enter");
  await expect.poll(stored).toBe(null);
  expect(await save()).toBe("산장 발견-Draft-01.webp");
});

test("image candidates: a click only shows an image, refined images line up under their draft, any image is the final, and it all persists (FCV-072)", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, `Image candidates ${info.project.name}`, boardV2({
    nodes: [node("cabin", "산장 발견", { body: "**불빛**이 보인다\n\n- 문은 열려 있다" })], layout: { cabin: { x: 80, y: 60, width: 260, height: 320 } },
  }));
  await open(page, fixture.project, fixture.canvas);
  await page.locator('[data-item-id="cabin"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "이미지 작업" }).click();
  const view = page.getByRole("dialog", { name: "이미지 작업" });
  await expect(view).toBeFocused();
  const rail = view.getByRole("navigation", { name: "시안" });
  const shown = view.locator(".curation-figure figcaption strong");
  // One screen: no steps to switch and no focus.
  await expect(view.getByRole("navigation", { name: "단계" })).toHaveCount(0);
  await expect(view.getByText("포커스")).toHaveCount(0);

  const pngs = await Promise.all([[96, 64], [64, 96], [80, 80]].map(([w, h]) => noiseImage(w, h)));
  const [retrieval] = await Promise.all([page.waitForEvent("filechooser"), button(view, "시안 이미지 추가").click()]);
  await retrieval.setFiles(pngs.map((buffer, index) => ({ name: `noise-${index + 1}.png`, mimeType: "image/png", buffer })));
  for (const code of ["Draft-01", "Draft-02", "Draft-03"]) await expect(button(rail, `${code} 보기`)).toBeVisible();
  await expect(view.locator(".curation-count")).toHaveText("총 3장 · 시안 3 · 다듬기 0");
  await expect(shown).toHaveText("Draft-03");
  // Tiles are 4:5 and show the whole image.
  const tileImage = rail.locator("[data-file] img").first();
  const tileBox = await tileImage.boundingBox();
  expect(Math.abs(tileBox.width / tileBox.height - 4 / 5)).toBeLessThan(0.02);
  expect(await tileImage.evaluate((image) => getComputedStyle(image).objectFit)).toBe("contain");

  // A click only shows the draft, large, with its own row of refined images under it.
  await button(rail, "Draft-01 보기").click();
  await expect(button(rail, "Draft-01 보기")).toHaveAttribute("aria-current", "true");
  expect(await button(rail, "Draft-01 보기").getAttribute("aria-pressed")).toBeNull();
  await expect(shown).toHaveText("Draft-01");
  const stageBox = await view.locator(".curation-stage").boundingBox();
  expect(stageBox.width).toBeGreaterThan(tileBox.width * 4);
  const family = view.getByRole("region", { name: "Draft-01에서 다듬은 이미지" });
  await expect(family).toContainText("아직 다듬은 이미지가 없어요");
  const refines = await Promise.all([[120, 80], [80, 120]].map(([w, h]) => noiseImage(w, h)));
  const [refine] = await Promise.all([page.waitForEvent("filechooser"), button(family, "Draft-01에 다듬은 이미지 추가").click()]);
  await refine.setFiles(refines.map((buffer, index) => ({ name: `refine-${index + 1}.png`, mimeType: "image/png", buffer })));
  await expect(family).toContainText("다듬은 이미지 2장");
  const [draftBox, refinedBox] = [await button(family, "Draft-01 보기").boundingBox(), await button(family, "Draft-01a 보기").boundingBox()];
  expect(refinedBox.x).toBeGreaterThan(draftBox.x + draftBox.width);
  expect(Math.abs(refinedBox.y - draftBox.y)).toBeLessThan(2);
  await expect(button(rail, "Draft-01 보기")).toContainText("+2");
  // The refined image just added shows alone, naming its draft.
  await expect(shown).toHaveText("Draft-01b");
  await expect(view.locator(".curation-figure")).toHaveCount(1);
  await expect(view.locator(".curation-figure figcaption")).toContainText("Draft-01에서 다듬은 이미지");

  // Another draft brings its own row; the arrows walk every image, refined ones after their draft.
  await button(rail, "Draft-02 보기").click();
  await expect(view.getByRole("region", { name: "Draft-02에서 다듬은 이미지" })).toBeVisible();
  await expect(family).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await expect(shown).toHaveText("Draft-01b");
  // The node's body shows as Markdown, on the same white box as the prompt (FCV-073).
  const nodePanel = view.getByRole("region", { name: "노드 정보" });
  await expect(nodePanel).toContainText("산장 발견");
  await expect(nodePanel.locator(".curation-node-body strong")).toHaveText("불빛");
  await expect(nodePanel.locator(".curation-node-body li")).toHaveText("문은 열려 있다");
  const boxColor = (locator) => locator.evaluate((element) => getComputedStyle(element).backgroundColor);
  // The prompt box and the tiles share the card colour; these images carry no prompt, so compare with a tile.
  expect(await boxColor(nodePanel.locator(".curation-node-body"))).toBe(await boxColor(rail.locator(".curation-tile").first()));
  // Any image can be the final one; here a refined one.
  await page.keyboard.press("f");
  await expect(view.locator(".curation-final-status")).toContainText("Draft-01b");
  await expect(view.locator(".curation-lineage-line")).toHaveText("Draft-01 → Draft-01b");
  await button(view, "닫기").click();
  await expect(view).toHaveCount(0);

  const finalId = sha256(refines[1]);
  const card = page.locator('[data-item-id="cabin"]');
  await expect(card.locator(".scene-card img")).toHaveAttribute("src", new RegExp(`/files/${finalId}/thumb$`));
  await expect(card.locator(".scene-image-status")).toHaveText("총 5장 · 시안 3 · 다듬기 2");
  await savedPill(page);
  expect((await fixture.stored()).nodes[0].image).toBe(finalId);
  // Undo takes the final back off the card.
  await tool(page, "실행 취소").click();
  await expect(card.locator(".scene-card img")).toHaveCount(0);
  await tool(page, "다시 실행").click();
  await savedPill(page);

  await page.reload();
  await open(page, fixture.project, fixture.canvas);
  await expect(card.locator(".scene-card img")).toHaveAttribute("src", new RegExp(`/files/${finalId}/thumb$`));
  await expect(card.locator(".scene-image-status")).toHaveText("총 5장 · 시안 3 · 다듬기 2");
  // The view opens on the final image.
  await card.locator(".scene-card img").dblclick();
  await expect(shown).toHaveText("Draft-01b");
  await expect(view.locator(".curation-final-status")).toContainText("Draft-01b");
  // Taking a refined image out shows the draft it came from.
  await page.keyboard.press("ArrowLeft");
  await expect(shown).toHaveText("Draft-01a");
  await button(view.locator(".curation-figure"), "후보에서 빼기").click();
  await expect(shown).toHaveText("Draft-01");
  await expect(family).toContainText("다듬은 이미지 1장");
  // The one left keeps its name (FCV-074).
  await expect(button(family, "Draft-01b 보기")).toBeVisible();
  await expect(button(family, "Draft-01a 보기")).toHaveCount(0);
  // The removed image's button is gone, so the view takes the keys back.
  await expect(view).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
});

test("the image view takes more than 20 drafts and 4 refined images, and counts them (FCV-079)", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, `Image counts ${info.project.name}`, boardV2({ nodes: [node("cabin", "산장 발견")] }));
  const project = (await (await request.get("/api/projects")).json()).find((item) => item.name === fixture.project);
  const canvas = (await (await request.get(`/api/projects/${project.id}`)).json()).canvases[0];
  const set = `/api/projects/${project.id}/canvases/${canvas.id}/images/cabin`;
  const files = [];
  for (let n = 0; n < 21; n += 1) {
    const response = await request.post(`${set}/retrieval`, { data: { data: (await noiseImage(12 + n, 10)).toString("base64"), mimeType: "image/png" } });
    expect(response.status()).toBe(200);
    files.push((await response.json()).set.retrieval.at(-1).file);
  }
  for (let n = 0; n < 5; n += 1) {
    const response = await request.post(`${set}/refine/${files[0]}`, { data: { data: (await noiseImage(40, 12 + n)).toString("base64"), mimeType: "image/png" } });
    expect(response.status()).toBe(200);
  }

  await open(page, fixture.project, fixture.canvas);
  await page.locator('[data-item-id="cabin"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "이미지 작업" }).click();
  const view = page.getByRole("dialog", { name: "이미지 작업" });
  await expect(view.locator(".curation-count")).toHaveText("총 26장 · 시안 21 · 다듬기 5");
  await expect(view.locator(".curation-rail h3")).toHaveText("시안 21장");
  await expect(button(view, "시안 이미지 추가")).toBeEnabled();
  await expect(view.locator(".curation-family")).toContainText("다듬은 이미지 5장");
  await expect(button(view, "Draft-01에 다듬은 이미지 추가")).toBeEnabled();
  await expect(button(view, "Draft-21 보기")).toBeVisible();
  await expect(button(view, "Draft-01e 보기")).toBeVisible();
});

test("the image view opens from the card's edit actions, takes dropped files and makes a draft the final", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, `Image drop ${info.project.name}`, boardV2({
    nodes: [node("cabin", "산장 발견", { body: "불빛" })], layout: { cabin: { x: 80, y: 60, width: 260, height: 260 } },
  }));
  await open(page, fixture.project, fixture.canvas);
  await page.locator('[data-item-id="cabin"] .canvas-markdown').dblclick();
  await button(page.locator('[data-item-id="cabin"]'), "이미지 작업").click();
  const view = page.getByRole("dialog", { name: "이미지 작업" });
  await expect(view).toBeVisible();
  const png = await noiseImage(72, 48);
  await view.evaluate((element, data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([bytes], "drop.png", { type: "image/png" }));
    const target = element.querySelector(".curation-stage");
    for (const type of ["dragover", "drop"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  }, png.toString("base64"));
  await expect(button(view.getByRole("navigation", { name: "시안" }), "Draft-01 보기")).toBeVisible();
  // A draft can be the final too, under its own code.
  await page.keyboard.press("f");
  await expect(view.locator(".curation-final-status")).toContainText("Draft-01");
  await expect(view.locator(".curation-figure").getByRole("button", { name: "★ 최종" })).toHaveAttribute("aria-pressed", "true");
  await expect(view.locator(".curation-lineage-line")).toHaveText("Draft-01");
  await page.keyboard.press("Escape");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  await expect(page.locator('[data-item-id="cabin"] .scene-card img')).toHaveAttribute("src", new RegExp(`/files/${sha256(png)}/thumb$`));
});

// FCV-019: the sidebar is navigation only, the selection's details open on the right.
test("a canvas is added with ＋ and Enter, renamed and trashed from its ⋯ menu, and restored", async ({ page, request }, info) => {
  page.on("dialog", (dialog) => dialog.accept());
  const name = "Canvas menu " + info.project.name;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const stored = async () => (await request.get(`/api/projects/${project.id}`)).json();
  await page.goto("/");
  await button(page, name).click();
  const sidebar = page.getByRole("complementary", { name: "프로젝트 탐색" });
  await expect(sidebar.getByRole("tab")).toHaveCount(0);
  await expect(sidebar.getByText("프로젝트 관리")).toHaveCount(0);
  await expect(page.getByLabel("새 캔버스 이름")).toHaveCount(0);

  // Esc, or leaving the field empty, cancels the new row.
  await button(sidebar, "캔버스 추가").click();
  await expect(page.getByLabel("새 캔버스 이름")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("새 캔버스 이름")).toHaveCount(0);
  await button(sidebar, "캔버스 추가").click();
  await button(sidebar, "캔버스 휴지통").click();
  await expect(page.getByLabel("새 캔버스 이름")).toHaveCount(0);

  await button(sidebar, "캔버스 추가").click();
  await page.getByLabel("새 캔버스 이름").fill("첫 장");
  await page.keyboard.press("Enter");
  await expect(canvasButton(page, "첫 장")).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".crumbs h2")).toHaveText("첫 장");
  await expect(page.getByText("빈 곳을 우클릭해 노드를 만드세요.")).toBeVisible();
  expect((await stored()).canvases.map((canvas) => canvas.name)).toEqual(["첫 장"]);

  await button(sidebar, "첫 장 메뉴").click();
  const menu = page.getByRole("menu", { name: "첫 장 메뉴" });
  await expect(menu.getByRole("menuitem")).toHaveText(["이름 변경", "변경 이력", "휴지통으로 이동"]);
  await menu.getByRole("menuitem", { name: "이름 변경" }).click();
  await expect(page.getByLabel("캔버스 이름 변경")).toBeFocused();
  // Esc cancels the row rename without saving.
  await page.getByLabel("캔버스 이름 변경").fill("버릴 이름");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("캔버스 이름 변경")).toHaveCount(0);
  await expect(canvasButton(page, "첫 장")).toBeVisible();
  await savedPill(page);
  expect((await stored()).canvases.map((canvas) => canvas.name)).toEqual(["첫 장"]);
  await button(sidebar, "첫 장 메뉴").click();
  await menu.getByRole("menuitem", { name: "이름 변경" }).click();
  await page.getByLabel("캔버스 이름 변경").fill("둘째 장");
  await page.keyboard.press("Enter");
  await expect(canvasButton(page, "둘째 장")).toBeVisible();
  await expect(page.locator(".crumbs h2")).toHaveText("둘째 장");
  expect((await stored()).canvases.map((canvas) => canvas.name)).toEqual(["둘째 장"]);
  // A double-click on the row renames it too; the header has no rename of its own (FCV-062).
  await expect(page.locator(".crumbs").getByRole("button", { name: "이름 변경" })).toHaveCount(0);
  await canvasButton(page, "둘째 장").dblclick();
  await expect(page.getByLabel("캔버스 이름 변경")).toBeFocused();
  await page.getByLabel("캔버스 이름 변경").fill("셋째 장");
  await page.keyboard.press("Enter");
  await expect(page.locator(".crumbs h2")).toHaveText("셋째 장");
  await expect.poll(async () => (await stored()).canvases.map((canvas) => canvas.name)).toEqual(["셋째 장"]);
  // A row that is not open renames on a double-click too, and opens.
  await button(sidebar, "캔버스 추가").click();
  await page.getByLabel("새 캔버스 이름").fill("넷째 장");
  await page.keyboard.press("Enter");
  await expect(page.locator(".crumbs h2")).toHaveText("넷째 장");
  await canvasButton(page, "셋째 장").dblclick();
  await expect(page.getByLabel("캔버스 이름 변경")).toBeFocused();
  await page.keyboard.press("Escape");
  await canvasButton(page, "넷째 장").click();
  await expect(page.locator(".crumbs h2")).toHaveText("넷째 장");
  await button(sidebar, "넷째 장 메뉴").click();
  await page.getByRole("menuitem", { name: "휴지통으로 이동" }).click();
  await expect(canvasButton(page, "넷째 장")).toHaveCount(0);

  await button(sidebar, "셋째 장 메뉴").click();
  await page.getByRole("menuitem", { name: "휴지통으로 이동" }).click();
  await expect(canvasButton(page, "셋째 장")).toHaveCount(0);
  await expect(page.getByRole("toolbar")).toHaveCount(0);
  await expect.poll(async () => (await stored()).canvases.length).toBe(0);
  await button(sidebar, "캔버스 휴지통").click();
  await button(sidebar.locator(".trash-row").filter({ hasText: "셋째 장" }), "복원").click();
  await expect(canvasButton(page, "셋째 장")).toBeVisible();
  await expect.poll(async () => (await stored()).canvases.map((canvas) => canvas.name)).toEqual(["셋째 장"]);
});

test("the project ⋯ menu renames the project and closes with Esc", async ({ page, request }, info) => {
  const name = "Project menu " + info.project.name;
  await request.post("/api/projects", { data: { name } });
  await page.goto("/");
  await button(page, name).click();
  const sidebar = page.getByRole("complementary", { name: "프로젝트 탐색" });
  await expect(button(sidebar, "이름 변경")).toHaveCount(0);
  const trigger = button(sidebar, "프로젝트 메뉴");
  await trigger.click();
  const menu = page.getByRole("menu", { name: "프로젝트 메뉴" });
  await expect(menu.getByRole("menuitem")).toHaveText(["이름 변경", "프로젝트 백업", "프로젝트 휴지통으로 이동"]);
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await menu.getByRole("menuitem", { name: "이름 변경" }).click();
  await page.getByLabel("프로젝트 이름", { exact: true }).fill(name + " 개정");
  await page.keyboard.press("Enter");
  await expect(sidebar.getByRole("heading", { name: name + " 개정" })).toBeVisible();
  await expect(page.locator(".crumb-link")).toHaveText(name + " 개정");
});

const flowBoard = () => boardV2({
  start: "s", ends: ["e"],
  nodes: [node("s", "시작점"), node("a", "가"), node("b", "나"), node("e", "끝점"), node("rel", "관계"), node("far", "멀리")],
  containers: [container("act", "1막", ["b", "a"], { type: "시퀀스" })],
  edges: [
    { id: "in", from: "s", to: "act", title: "", props: [] },
    { id: "out", from: "a", to: "e", title: "", props: [] },
    { id: "tie", from: "s", to: "rel", title: "", props: [], directed: false },
  ],
  layout: {
    s: { x: 40, y: 60 }, act: { x: 360, y: 40 }, e: { x: 700, y: 60 },
    rel: { x: -400, y: 60 }, far: { x: 1900, y: 900 },
  },
});

test("흐름 lists a container with its children in order; a row selects and centres, and Esc clears the selection", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, "Flow outline " + info.project.name, flowBoard());
  await open(page, fixture.project, fixture.canvas);
  const flow = page.getByRole("list", { name: "흐름" });
  await expect(flow.locator(".flow-title")).toHaveText(["시작점", "1막", "나", "가", "끝점", "관계", "멀리"]);
  const act = flow.locator(".flow-container");
  await expect(act.locator(".type-chip")).toHaveText("시퀀스");
  await expect(act.locator(".flow-count")).toHaveText("2");
  await expect(flow.locator(".flow-children .flow-number")).toHaveText(["1", "2"]);
  await expect(flow.getByRole("button", { name: "시작점 시작" }).locator(".mark-start")).toBeVisible();
  await expect(flow.getByRole("button", { name: "끝점 끝" }).locator(".mark-end")).toBeVisible();
  await expect(panelOf(page)).toHaveCount(0);

  await button(flow, "1막 접기").click();
  await expect(flow.locator(".flow-title")).toHaveText(["시작점", "1막", "끝점", "관계", "멀리"]);
  await button(flow, "1막 펼치기").click();
  await showDetails(page);
  await expect(panelOf(page).locator(".selection-empty")).toBeVisible();

  // 멀리 sits far outside the view; its row selects it and centres it beside the open panel.
  const row = button(flow, "멀리");
  await row.click();
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".flow-item.is-selected")).toHaveCount(1);
  await expect(page.locator('[data-item-id="far"].is-selected')).toHaveCount(1);
  const panel = panelOf(page);
  await expect(panel.locator(".selection-kind")).toHaveText("노드");
  await expect(panel.getByLabel("제목", { exact: true })).toHaveValue("멀리");
  await expect.poll(async () => {
    const card = await page.locator('[data-item-id="far"]').boundingBox();
    const area = await page.locator(".board-surface").boundingBox();
    return Math.round(Math.abs(card.x + card.width / 2 - (area.x + area.width / 2)) + Math.abs(card.y + card.height / 2 - (area.y + area.height / 2)));
  }).toBeLessThan(3);
  const panelBox = await panel.boundingBox();
  const surfaceBox = await page.locator(".board-surface").boundingBox();
  expect(Math.round(panelBox.width)).toBe(320);
  expect(surfaceBox.x + surfaceBox.width).toBeLessThanOrEqual(panelBox.x + 1);

  // The highlight and the titles follow the canvas.
  await button(flow, "끝점 끝").click();
  await expect(button(flow, "끝점 끝")).toHaveAttribute("aria-current", "true");
  await expect(row).not.toHaveAttribute("aria-current", "true");
  await panel.getByLabel("제목", { exact: true }).fill("마지막");
  await expect(button(flow, "마지막 끝")).toBeVisible();

  // Esc in a text field stays in the field; elsewhere it clears the selection and the panel stays open, empty.
  await page.keyboard.press("Escape");
  await expect(panel.locator(".selection-kind")).toHaveText("노드");
  await button(flow, "1막").click();
  await expect(panel.locator(".selection-kind")).toHaveText("컨테이너");
  await expect(act).toHaveClass(/is-current/);
  await page.keyboard.press("Escape");
  await expect(panel.locator(".selection-empty")).toBeVisible();
  await expect(page.locator(".flow-item.is-selected")).toHaveCount(0);
  await expect(flow.locator("[aria-current]")).toHaveCount(0);

  // Folding it keeps the selection, and opening it again shows it.
  await button(flow, "관계").click();
  await button(panel, "선택 정보 접기").click();
  await expect(panel).toHaveCount(0);
  await expect(button(flow, "관계")).toHaveAttribute("aria-current", "true");
  await showDetails(page);
  await expect(panel.getByLabel("제목", { exact: true })).toHaveValue("관계");
});

test("an empty canvas says how its 흐름 appears", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, "Flow empty " + info.project.name, boardV2({}));
  await open(page, fixture.project, fixture.canvas);
  await expect(page.getByText("노드를 만들면 여기에 흐름이 보입니다.")).toBeVisible();
  await addNode(page, "첫 노드", 120);
  await expect(page.getByRole("list", { name: "흐름" }).locator(".flow-title")).toHaveText(["첫 노드"]);
});

test("two selected nodes show 2개 선택됨, and the panel groups them into a container", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, "Multi select " + info.project.name, boardV2({
    nodes: [node("a", "가"), node("b", "나")],
    layout: { a: { x: 40, y: 40, height: 100 }, b: { x: 40, y: 200, height: 100 } },
  }));
  await open(page, fixture.project, fixture.canvas);
  await showDetails(page);
  await page.locator('[data-item-id="a"]').click();
  await page.locator('[data-item-id="b"]').click({ modifiers: ["ControlOrMeta"] });
  const panel = panelOf(page);
  await expect(panel.getByRole("heading", { name: "2개 선택됨" })).toBeVisible();
  await expect(panel.locator(".selection-body").getByRole("button")).toHaveText(["컨테이너로 묶기", "삭제"]);
  await button(panel, "컨테이너로 묶기").click();
  await expect.poll(async () => (await fixture.stored()).containers.map((item) => item.nodes)).toEqual([["a", "b"]]);
  await expect(panel.locator(".selection-kind")).toHaveText("컨테이너");
  await expect(page.getByRole("list", { name: "흐름" }).locator(".flow-title")).toHaveText(["새 컨테이너", "가", "나"]);
});

test("a node's final image shows in the panel and its 흐름 row, and 이미지 작업 opens the image view", async ({ page, request }, info) => {
  const png = await noisePng;
  const fixture = await canvasWith(request, "Panel image " + info.project.name, boardV2({
    nodes: [node("cover", "표지", { image: "pic" }), node("plain", "본문")],
    layout: { cover: { x: 40, y: 40 }, plain: { x: 400, y: 40 } },
    files: { pic: { mimeType: "image/png", name: "noise.png", dataURL: "data:image/png;base64," + png.toString("base64") } },
  }));
  await open(page, fixture.project, fixture.canvas);
  await showDetails(page);
  const flow = page.getByRole("list", { name: "흐름" });
  await expect(flow.locator(".flow-thumb")).toHaveCount(1);
  await expect(button(flow, "표지").locator(".flow-thumb")).toHaveAttribute("src", new RegExp(`/files/${sha256(png)}/thumb$`));
  const panel = panelOf(page);
  await button(flow, "본문").click();
  await expect(panel.getByText("최종 미정")).toBeVisible();
  await expect(panel.getByText("후보 없음")).toBeVisible();
  await button(flow, "표지").click();
  await expect(panel.getByRole("img", { name: "최종 이미지" })).toHaveAttribute("src", new RegExp(`/files/${sha256(png)}/thumb$`));
  await button(panel, "이미지 작업").click();
  await expect(page.getByRole("dialog", { name: "이미지 작업" })).toBeVisible();
});

// Live reload and edit history (FCV-025).
async function liveCanvas(request, name, nodes) {
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const layout = Object.fromEntries(nodes.map((item, index) => [item.id, { x: 60 + index * 300, y: 80 }]));
  const canvas = await (await request.post(`/api/projects/${project.id}/canvases`, {
    data: { name: "Board", board: boardV2({ nodes, layout }) },
  })).json();
  const path = `/api/projects/${project.id}/canvases/${canvas.id}`;
  // An outside writer (AI through MCP): reads the stored board, changes it and writes it back with If-Match.
  const write = async (change, source = "mcp") => {
    const stored = await request.get(path);
    const response = await request.put(path, {
      data: change(await stored.json()), headers: { "If-Match": stored.headers().etag, "X-FronyCanvas-Source": source },
    });
    expect(response.status()).toBe(204);
    return response.headers().etag;
  };
  return { project, canvas, path, write };
}

const viewportOf = (page) => page.locator(".react-flow__viewport").evaluate((element) => getComputedStyle(element).transform);

async function panBy(page, dx, dy) {
  const surface = await page.locator(".board-surface").boundingBox();
  // Above and left of the nodes `liveCanvas` places, clear of the status pill and zoom panel.
  const at = { x: surface.x + 30, y: surface.y + 30 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 8 });
  await page.mouse.up();
}

test("a node saved as a template makes new nodes from the canvas menu, and the project home renames and deletes it (FCV-077)", async ({ page, request }, info) => {
  const name = `Templates ${info.project.name}`;
  const { project, canvas, stored } = await canvasWith(request, name, boardV2({
    nodes: [node("model", "Scene form", { type: "scene", body: "## Overview\n- place:\n\n## Beats\n1. ", props: [{ key: "mood", value: "calm" }] })],
    layout: { model: { x: 40, y: 40, width: 420, height: 300, fill: "#fff3c4" } },
  }));
  await open(page, project, canvas);
  await panToOrigin(page);
  const menu = page.getByRole("menu");
  await page.locator('[data-item-id="model"]').click({ button: "right" });
  await menu.getByRole("menuitem", { name: "템플릿으로 저장" }).click();
  await expect(page.locator(".board-status")).toContainText("템플릿 ‘Scene form’을 저장했어요");

  // The canvas menu offers it under 노드 만들기, and the node it makes carries its content, size and look.
  await page.locator(".board-surface").click({ button: "right", position: { x: 620, y: 120 } });
  await expect(menu.getByRole("menuitem")).toHaveText([/노드 만들기/, /Scene form/, /컨테이너 만들기/, /붙여넣기/]);
  await menu.getByRole("menuitem", { name: "Scene form" }).click();
  await expect(page.getByRole("textbox", { name: "노드 제목" })).toHaveValue("Scene form");
  await page.keyboard.press("Escape");
  await savedPill(page);
  const board = await stored();
  expect(board.nodes).toHaveLength(2);
  const made = board.nodes.find((item) => item.id !== "model");
  expect(made).toMatchObject({ title: "Scene form", type: "scene", body: "## Overview\n- place:\n\n## Beats\n1. ", props: [{ key: "mood", value: "calm" }] });
  expect(board.layout[made.id]).toMatchObject({ width: 420, height: 300, fill: "#fff3c4" });

  // Saving a node of the same name again replaces the template.
  await page.locator('[data-item-id="model"]').click({ button: "right" });
  await menu.getByRole("menuitem", { name: "템플릿으로 저장" }).click();
  await expect(page.locator(".board-status")).toContainText("템플릿 ‘Scene form’을 새 내용으로 바꿨어요");

  await button(page, "프로젝트 홈").click();
  const templates = page.getByRole("region", { name: "노드 템플릿" });
  await expect(templates.getByRole("heading", { name: "Scene form" })).toBeVisible();
  await expect(templates.locator(".templates-count")).toHaveText("템플릿 1/5개");
  await expect(templates.locator(".template-meta")).toHaveText("scene · 속성 1개");
  await templates.getByRole("button", { name: "이름 변경" }).click();
  await templates.getByRole("textbox", { name: "템플릿 이름" }).fill("장면");
  await page.keyboard.press("Enter");
  await expect(templates.getByRole("heading", { name: "장면" })).toBeVisible();
  await page.reload();
  await expect(templates.getByRole("heading", { name: "장면" })).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await templates.getByRole("button", { name: "삭제" }).click();
  await expect(templates.getByText("아직 템플릿이 없어요.")).toBeVisible();
  await page.reload();
  await expect(templates.getByText("아직 템플릿이 없어요.")).toBeVisible();
});

test("a node's memo opens from its toolbar as a yellow Markdown note, moves where dragged until reset, and leaves a tab when closed (FCV-078)", async ({ page, request }, info) => {
  const name = `Memo ${info.project.name}`;
  const { project, canvas, stored } = await canvasWith(request, name, boardV2({
    nodes: [node("a", "Scene A", { body: "The body stays." }), node("b", "Scene B")], edges: [edge("ab", "a", "b")],
    layout: { a: { x: 40, y: 40, width: 260, height: 180 }, b: { x: 420, y: 40, width: 260, height: 180 } },
  }));
  await open(page, project, canvas);
  await panToOrigin(page);
  const card = page.locator('[data-item-id="a"]');
  const memo = card.getByRole("complementary", { name: "메모" });
  const note = card.getByRole("textbox", { name: "노드 메모" });
  await expect(card.getByRole("button", { name: "메모 열기" })).toHaveCount(0);
  await card.click();
  const toggle = card.getByRole("button", { name: "메모", exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  // An empty memo opens to write in, with no title.
  await expect(note).toBeFocused();
  await expect(memo.getByRole("heading")).toHaveCount(0);
  // A connection moves to its layer when the selection changes, drawn again a frame later.
  await expect(page.locator('.react-flow__edge[data-id="ab"]')).toHaveCount(1);
  // The note lies over the next card and over the selected card's connection to it, wherever the two cross.
  const crossing = await memo.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const path = document.querySelector('.react-flow__edge[data-id="ab"] path');
    const matrix = path.getScreenCTM();
    const points = [];
    for (let at = 0; at <= path.getTotalLength(); at += 3) {
      const point = path.getPointAtLength(at).matrixTransform(matrix);
      if (point.x > box.left + 2 && point.x < box.right - 2 && point.y > box.top + 2 && point.y < box.bottom - 2) points.push(point);
    }
    return { points: points.length, covered: points.every((point) => element.contains(document.elementFromPoint(point.x, point.y))) };
  });
  expect(crossing.points).toBeGreaterThan(5);
  expect(crossing.covered).toBe(true);

  // Esc ends writing and shows the Markdown; a click writes in it again.
  await page.keyboard.type("Check the **ending** lines");
  await page.keyboard.press("Escape");
  await expect(note).toHaveCount(0);
  await expect(memo.locator("strong")).toHaveText("ending");
  await showDetails(page);
  await expect(panelOf(page)).toBeVisible();
  await savedPill(page);
  expect((await stored()).nodes[0]).toMatchObject({ body: "The body stays.", memo: "Check the **ending** lines" });
  await memo.getByRole("button", { name: "메모 쓰기" }).click();
  await expect(note).toBeFocused();
  await page.keyboard.press("Escape");

  // Dragged by its top strip, it stays where it was put, after a reload too, until put back.
  const offset = async () => {
    const [from, to] = [await card.boundingBox(), await memo.boundingBox()];
    return [Math.round(to.x - from.x), Math.round(to.y - from.y)];
  };
  const [startX, startY] = await offset();
  const strip = await memo.locator(".node-memo-bar").boundingBox();
  await page.mouse.move(strip.x + 20, strip.y + strip.height / 2);
  await page.mouse.down();
  await page.mouse.move(strip.x + 20 - 300, strip.y + strip.height / 2 + 220, { steps: 10 });
  await page.mouse.up();
  await expect.poll(offset).toEqual([startX - 300, startY + 220]);
  await savedPill(page);
  expect((await stored()).layout.a).toMatchObject({ memoX: startX - 300, memoY: startY + 220 });
  await memo.getByRole("button", { name: "메모 닫기" }).click();
  await expect(memo).toHaveCount(0);
  await page.reload();
  await card.getByRole("button", { name: "메모 열기" }).click();
  await expect(memo.locator("strong")).toHaveText("ending");
  // A reload opens fitted again (FCV-076), so the place is measured at the canvas's zoom.
  const { zoom } = await viewOf(page);
  const [x, y] = await offset();
  expect([Math.round(x / zoom), Math.round(y / zoom)]).toEqual([startX - 300, startY + 220]);
  await memo.getByRole("button", { name: "메모 위치 초기화" }).click();
  await savedPill(page);
  expect((await stored()).layout.a.memoX).toBeUndefined();
  await expect(memo.getByRole("button", { name: "메모 위치 초기화" })).toHaveCount(0);

  // Emptied, the memo leaves the node and so does its tab.
  await memo.getByRole("button", { name: "메모 쓰기" }).click();
  await note.fill("");
  await memo.getByRole("button", { name: "메모 닫기" }).click();
  await savedPill(page);
  expect((await stored()).nodes[0].memo).toBeUndefined();
  await expect(card.getByRole("button", { name: "메모 열기" })).toHaveCount(0);
});

test("a memo being written closes as it is, from its toolbar button or its close button (FCV-081)", async ({ page, request }, info) => {
  const name = `Memo close ${info.project.name}`;
  const { project, canvas } = await canvasWith(request, name, boardV2({
    nodes: [node("a", "Scene A")], layout: { a: { x: 40, y: 40, width: 260, height: 180 } },
  }));
  await open(page, project, canvas);
  await panToOrigin(page);
  const card = page.locator('[data-item-id="a"]');
  const memo = card.getByRole("complementary", { name: "메모" });
  const note = card.getByRole("textbox", { name: "노드 메모" });
  const toggle = card.getByRole("button", { name: "메모", exact: true });
  // Pressing a button takes no focus from the note, so the note never turns to its click-to-write prompt first.
  const pressAndCheck = async (button) => {
    await expect(note).toBeFocused();
    const box = await button.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(note).toBeFocused();
    await expect(memo.getByText("눌러서 메모를 쓰세요")).toHaveCount(0);
    await page.mouse.up();
    await expect(memo).toHaveCount(0);
  };
  await card.click();
  await toggle.click();
  await pressAndCheck(toggle);
  await toggle.click();
  await pressAndCheck(memo.getByRole("button", { name: "메모 닫기" }));
});

test("@ref mentions on a card show what they name, preview it on hover, move there on Ctrl/Cmd+click or 이동, and list where a node is used (FCV-085)", async ({ page, request }, info) => {
  const name = `Refs ${info.project.name}`;
  const picture = await noiseImage(160, 100);
  const body = "@등대지기 [미소]: 어서 와.\n[배경: @부두]\n@등대지 오타";
  const ref = (value) => [{ key: "ref", value }];
  const { project, canvas } = await canvasWith(request, name, boardV2({
    nodes: [
      node("script", "대본 1", { body }), node("keeper", "등대지기 서 있음", { props: ref("등대지기") }),
      node("smile", "등대지기 미소", { props: ref("등대지기_미소"), image: "pic" }), node("dock", "부두 밤", { props: ref("부두") }),
    ],
    layout: {
      script: { x: 40, y: 40, width: 320, height: 220 }, keeper: { x: 420, y: 40, width: 220, height: 140 },
      smile: { x: 420, y: 240, width: 220, height: 260 }, dock: { x: 700, y: 40, width: 220, height: 140 },
    },
    files: { pic: { mimeType: "image/png", name: "noise.png", dataURL: "data:image/png;base64," + picture.toString("base64") } },
  }));
  await open(page, project, canvas);
  const script = page.locator('[data-item-id="script"]');
  const mentions = script.locator(".node-ref");
  await expect(mentions).toHaveText(["@등대지기", "@부두", "@등대지"]);
  // A tag picks the node named ref_tag; a name no node has shows as broken.
  await expect(mentions.nth(0)).toHaveClass(/is-linked/);
  await expect(mentions.nth(1)).toHaveClass(/is-linked/);
  await expect(mentions.nth(2)).toHaveClass(/is-broken/);
  const selected = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);

  // Hovering shows the named node's picture and title, over every card, with its 이동.
  await mentions.nth(0).hover();
  const preview = page.getByRole("tooltip");
  await expect(preview.getByText("등대지기 미소")).toBeVisible();
  await expect.poll(() => preview.locator("img").evaluate((image) => image.complete && image.naturalWidth)).toBeGreaterThan(0);
  await expect(preview.getByText(/^(⌘|Ctrl)\+클릭으로 바로 이동$/)).toBeVisible();
  await preview.getByRole("button", { name: "이동" }).click();
  await expect(preview).toHaveCount(0);
  await expect(selected("smile")).toHaveClass(/selected/);
  await expect(selected("script")).not.toHaveClass(/selected/);

  // 이동 centred the named node; the whole canvas again, with the panel closed so it covers no card.
  await page.keyboard.press("Escape");
  await expect(panelOf(page)).toHaveCount(0);
  await tool(page, "전체 보기").click();
  // A plain click on a mention is the card's own; Ctrl/Cmd+click moves to the named node instead of adding the card.
  await mentions.nth(1).click();
  await expect(selected("script")).toHaveClass(/selected/);
  await expect(selected("dock")).not.toHaveClass(/selected/);
  await mentions.nth(1).click({ modifiers: ["ControlOrMeta"] });
  await expect(selected("dock")).toHaveClass(/selected/);
  await expect(selected("script")).not.toHaveClass(/selected/);

  // 선택 정보 lists where the node is named, and a row takes you there.
  await showDetails(page);
  const uses = panelOf(page).locator(".ref-uses");
  await expect(uses.getByRole("heading", { name: "쓰이는 곳" })).toBeVisible();
  await expect(uses.getByText("@부두", { exact: true })).toBeVisible();
  const row = uses.getByRole("button", { name: /대본 1/ });
  await expect(row).toContainText("[배경: @부두]");
  await row.click();
  await expect(selected("script")).toHaveClass(/selected/);

  await mentions.nth(2).hover();
  await expect(page.getByRole("tooltip")).toContainText("ref가 ‘등대지’인 노드가 없어요");
  await page.mouse.move(5, 5);
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  // Mentions split the lines into pieces, yet a double-click still starts editing where it landed (FCV-051).
  const field = page.getByRole("textbox", { name: "노드 설명 (Markdown)" });
  await script.locator(".canvas-markdown span", { hasText: "오타" }).last().dblclick();
  await expect(field).toBeFocused();
  const caret = await field.evaluate((element) => element.selectionStart);
  expect(body.slice(0, caret).split("\n").length).toBe(3);
  expect(body.slice(caret - 1, caret + 2)).toContain("오");
  await page.keyboard.press("Escape");
  // On a mention itself too: the caret lands in its name, on its line.
  await expect(field).toHaveCount(0);
  await mentions.nth(1).dblclick();
  await expect(field).toBeFocused();
  const onName = await field.evaluate((element) => element.selectionStart);
  expect(body.slice(0, onName).split("\n").length).toBe(2);
  expect(onName).toBeGreaterThanOrEqual(body.indexOf("@부두"));
  expect(onName).toBeLessThanOrEqual(body.indexOf("@부두") + 3);
  await page.keyboard.press("Escape");

  // Readable in both themes.
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("fronycanvas-theme", value), theme);
    await page.reload();
    await canvasButton(page, canvas).click();
    await expect(mentions).toHaveCount(3);
    const ratios = await contrastOf(page, [["linked mention", '[data-item-id="script"] .node-ref.is-linked'], ["broken mention", '[data-item-id="script"] .node-ref.is-broken']]);
    info.annotations.push({ type: `mention contrast ${theme}`, description: JSON.stringify(ratios) });
    for (const [label, ratio] of Object.entries(ratios)) expect(ratio, `${theme} ${label}`).toBeGreaterThanOrEqual(4.5);
  }
});

test("typing @ in a body offers the canvas's refs, picked by keys or a click, and Escape closes only the list (FCV-086)", async ({ page, request }, info) => {
  const name = `Ref suggest ${info.project.name}`;
  const ref = (value) => [{ key: "ref", value }];
  const { project, canvas, stored } = await canvasWith(request, name, boardV2({
    nodes: [
      node("script", "대본 2", { body: "첫 줄\n끝 줄" }), node("dock", "부두 밤", { props: ref("부두") }),
      node("dock2", "부두 새벽", { props: ref("부두_새벽") }), node("keeper", "등대지기", { props: ref("등대지기") }),
    ],
    layout: { script: { x: 40, y: 40, width: 360, height: 260 }, dock: { x: 460, y: 40 }, dock2: { x: 460, y: 240 }, keeper: { x: 760, y: 40 } },
  }));
  await open(page, project, canvas);
  const script = page.locator('[data-item-id="script"]');
  await script.locator(".canvas-markdown").dblclick();
  const field = page.getByRole("textbox", { name: "노드 설명 (Markdown)" });
  await expect(field).toBeFocused();
  // Typed in the middle of the body: the caret stays where the typing is, the list open or not.
  await field.evaluate((element) => element.setSelectionRange(3, 3));
  await page.keyboard.type("\n[배경: @부");
  const list = page.getByRole("listbox", { name: "참조 제안" });
  await expect(list.getByRole("option")).toHaveText(["@부두부두 밤", "@부두_새벽부두 새벽"]);
  await expect(field).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option", { selected: true })).toContainText("@부두_새벽");
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await page.keyboard.type("]\n@등");
  // A click picks too; the field keeps its focus and the caret follows the name.
  await list.getByRole("option", { name: /@등대지기/ }).click();
  await expect(field).toBeFocused();
  await page.keyboard.type(": 안녕.");
  await expect(field).toHaveValue("첫 줄\n[배경: @부두_새벽]\n@등대지기: 안녕.\n끝 줄");
  // No @ after a letter, and Escape closes the list but not the editing.
  await page.keyboard.type(" mail@부");
  await expect(list).toHaveCount(0);
  await page.keyboard.type(" @부");
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(field).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await savedPill(page);
  expect((await stored()).nodes[0].body).toBe("첫 줄\n[배경: @부두_새벽]\n@등대지기: 안녕. mail@부 @부\n끝 줄");
});

test("a scene card shows the pictures its related script names as a row that previews and leads to them (FCV-087)", async ({ page, request }, info) => {
  const name = `Picture row ${info.project.name}`;
  const ref = (value) => [{ key: "ref", value }];
  const [a, b] = await Promise.all([noiseImage(120, 80), noiseImage(80, 120)]);
  const file = (data) => ({ mimeType: "image/png", name: "noise.png", dataURL: "data:image/png;base64," + data.toString("base64") });
  const { project, canvas } = await canvasWith(request, name, boardV2({
    nodes: [
      node("scene", "부두 장면", { body: "밤의 부두." }), node("script", "부두 대본", { body: "@등대지기 [미소]: 어서 와.\n[배경: @부두]\n@부두" }),
      node("smile", "등대지기 미소", { props: ref("등대지기_미소"), image: "fa" }), node("dock", "부두 밤", { props: ref("부두"), image: "fb" }),
    ],
    edges: [edge("rel", "scene", "script", { directed: false })],
    layout: {
      scene: { x: 40, y: 40, width: 300, height: 260 }, script: { x: 40, y: 360, width: 300, height: 200 },
      smile: { x: 420, y: 40, width: 220, height: 240 }, dock: { x: 420, y: 340, width: 220, height: 240 },
    },
    files: { fa: file(a), fb: file(b) },
  }));
  await open(page, project, canvas);
  const scene = page.locator('[data-item-id="scene"]');
  const row = scene.getByRole("list", { name: "연결된 노드가 부르는 그림" });
  await expect(row.getByRole("img")).toHaveCount(2);
  expect(await row.getByRole("img").evaluateAll((images) => images.map((image) => image.alt))).toEqual(["@등대지기_미소", "@부두"]);
  // The script's own mentions show in its body, not as a row.
  await expect(page.locator('[data-item-id="script"] .ref-strip')).toHaveCount(0);

  await row.getByRole("img").nth(1).hover();
  await expect(page.getByRole("tooltip").getByText("부두 밤")).toBeVisible();
  await row.getByRole("img").nth(1).click();
  const selected = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
  await expect(selected("scene")).toHaveClass(/selected/);
  await row.getByRole("img").nth(1).click({ modifiers: ["ControlOrMeta"] });
  await expect(selected("dock")).toHaveClass(/selected/);
  await expect(selected("scene")).not.toHaveClass(/selected/);
});

test("the @ list works while a Hangul syllable is still being composed: it opens, the keys and a click pick once (FCV-086)", async ({ page, request }, info) => {
  // Composition is driven through Chromium's DevTools protocol, as a Korean input method would.
  test.skip(info.project.name !== "chromium", "IME composition is simulated through CDP");
  const name = `Ref IME ${info.project.name}`;
  const ref = (value) => [{ key: "ref", value }];
  const { project, canvas } = await canvasWith(request, name, boardV2({
    nodes: [
      node("script", "대본 3", { body: "첫 줄" }), node("dock", "부두 밤", { props: ref("부두") }),
      node("dock2", "부두 새벽", { props: ref("부두_새벽") }), node("keeper", "등대지기", { props: ref("등대지기") }),
    ],
    layout: { script: { x: 40, y: 40, width: 360, height: 260 }, dock: { x: 460, y: 40 }, dock2: { x: 460, y: 240 }, keeper: { x: 760, y: 40 } },
  }));
  await open(page, project, canvas);
  await page.locator('[data-item-id="script"] .canvas-markdown').dblclick();
  const field = page.getByRole("textbox", { name: "노드 설명 (Markdown)" });
  await expect(field).toBeFocused();
  await field.evaluate((element) => element.setSelectionRange(element.value.length, element.value.length));
  const cdp = await page.context().newCDPSession(page);
  const compose = (text) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  const list = page.getByRole("listbox", { name: "참조 제안" });

  await page.keyboard.type("\n@");
  await compose("부");
  await expect(list.getByRole("option")).toHaveCount(2);
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option", { selected: true })).toContainText("@부두_새벽");
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(field).toHaveValue("첫 줄\n@부두_새벽");

  await page.keyboard.type(" @");
  await compose("드");
  await compose("등");
  await list.getByRole("option", { name: /@등대지기/ }).click();
  await expect(field).toHaveValue("첫 줄\n@부두_새벽 @등대지기");
  await page.keyboard.type(":");
  await expect(field).toHaveValue("첫 줄\n@부두_새벽 @등대지기:");
});

test("a zoom keeps the canvas's picture while it runs and draws it again once it stops; a pan never does (FCV-088)", async ({ page, request }, info) => {
  const name = `Zoom raster ${info.project.name}`;
  const { project, canvas } = await canvasWith(request, name, boardV2({
    nodes: [node("a", "Scene A", { body: "Some words." }), node("b", "Scene B")],
    layout: { a: { x: 40, y: 40, width: 260, height: 180 }, b: { x: 420, y: 40, width: 260, height: 180 } },
  }));
  await open(page, project, canvas);
  // Every value the viewport's will-change takes, as the zoom runs.
  const watch = () => page.locator(".react-flow__viewport").evaluate((element) => {
    window.__seen = [];
    new MutationObserver(() => window.__seen.push(element.style.willChange)).observe(element, { attributes: true, attributeFilter: ["style"] });
  });
  const seen = () => page.evaluate(() => [...new Set(window.__seen)]);
  const viewport = page.locator(".react-flow__viewport");
  await watch();
  await page.getByRole("button", { name: "확대", exact: true }).click();
  await expect.poll(seen).toContain("transform");
  await expect.poll(() => viewport.evaluate((element) => element.style.willChange)).toBe("");
  // A pan moves the same picture: nothing to hold.
  await watch();
  const area = await page.locator(".board-surface").boundingBox();
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  for (let step = 0; step < 5; step += 1) await page.mouse.wheel(0, 40);
  await expect.poll(async () => (await viewOf(page)).y).not.toBe(0);
  expect(await seen()).not.toContain("transform");
});

test("zoomed out past reading size, a card keeps its title and place but draws no body or picture row (FCV-089)", async ({ page, request }, info) => {
  const name = `Far zoom ${info.project.name}`;
  const { project, canvas } = await canvasWith(request, name, boardV2({
    nodes: [
      node("a", "Scene A", { body: "Words nobody reads from afar." }),
      node("b", "Mira", { image: "pic", props: [{ key: "ref", value: "mira" }] }),
      node("c", "Scene C", { body: "Then @mira speaks." }),
    ],
    edges: [edge("ac", "a", "c", { directed: false })],
    layout: { a: { x: 40, y: 40, width: 260, height: 220 }, b: { x: 420, y: 40, width: 220, height: 220 }, c: { x: 40, y: 320, width: 260, height: 180 } },
    files: { pic: { mimeType: "image/png", name: "noise.png", dataURL: "data:image/png;base64," + (await noiseImage(100, 80)).toString("base64") } },
  }));
  await open(page, project, canvas);
  const card = page.locator('[data-item-id="a"]');
  const body = card.locator(".canvas-markdown");
  const strip = card.locator(".ref-strip");
  const shown = async () => parseInt(await page.locator(".board-zoom output").textContent());
  // The zoom once a button's short animation has run its course.
  const zoom = async () => {
    let last = await shown();
    for (;;) {
      await page.waitForTimeout(150);
      const now = await shown();
      if (now === last) return now;
      last = now;
    }
  };
  await expect(body).toBeVisible();
  await expect(strip).toBeVisible();
  const box = await card.boundingBox();
  while (await zoom() >= 35) await page.getByRole("button", { name: "축소", exact: true }).click();
  await expect(body).toBeHidden();
  await expect(strip).toBeHidden();
  await expect(card.locator(".scene-title")).toBeVisible();
  // The hidden parts keep their room: the card is as tall, for its scale, as before.
  const far = await card.boundingBox();
  expect(Math.abs(far.height / far.width - box.height / box.width)).toBeLessThan(0.02);
  while (await zoom() < 35) await page.getByRole("button", { name: "확대", exact: true }).click();
  await expect(body).toBeVisible();
  await expect(strip).toBeVisible();
});

// A small canvas of cards whose bodies name each other, joined by connections: what the render counts run on.
async function mentionCanvas(request, name) {
  const ref = (value) => [{ key: "ref", value }];
  return canvasWith(request, name, boardV2({
    nodes: [
      node("a", "Scene A", { body: "@mira walks in.\n@oak [rain] is wet." }), node("b", "Scene B", { body: "@mira leaves." }),
      node("c", "Scene C", { body: "Nobody here." }), node("mira", "Mira", { props: ref("mira") }), node("oak", "Oak", { props: ref("oak") }),
    ],
    edges: [edge("ab", "a", "b"), edge("bc", "b", "c"), edge("am", "a", "mira", { directed: false })],
    layout: {
      a: { x: 40, y: 40, width: 260, height: 200 }, b: { x: 380, y: 40, width: 260, height: 200 }, c: { x: 720, y: 40, width: 260, height: 200 },
      mira: { x: 40, y: 320, width: 220, height: 160 }, oak: { x: 380, y: 320, width: 220, height: 160 },
    },
  }));
}

test("a pan or a zoom redraws no card, mention or connection, and the view still rides along with the next save (FCV-090)", async ({ page, request }, info) => {
  const { project, canvas, stored } = await mentionCanvas(request, `Quiet view ${info.project.name}`);
  await page.addInitScript(countRenders);
  await open(page, project, canvas);
  await expect(page.locator(".node-ref")).toHaveCount(3);
  await page.waitForTimeout(500);
  await resetRenders(page);
  const area = await page.locator(".board-surface").boundingBox();
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  for (let step = 0; step < 4; step += 1) await page.mouse.wheel(10, 15);
  await page.waitForTimeout(400);
  // Around card b, which stays on screen for the edit below.
  const middle = await page.locator('[data-item-id="b"]').boundingBox();
  await page.mouse.move(middle.x + middle.width / 2, middle.y + middle.height / 2);
  await page.keyboard.down("Control");
  for (let step = 0; step < 3; step += 1) await page.mouse.wheel(0, -20);
  await page.keyboard.up("Control");
  await page.waitForTimeout(400);
  expect(await renders(page)).toEqual({ cards: [], mentions: 0, edges: [] });
  // The view is no revision, but the next content save carries it.
  const view = await viewOf(page);
  await page.locator('[data-item-id="b"] .canvas-markdown').dblclick();
  await page.keyboard.type(" Still.");
  await page.keyboard.press("Escape");
  await savedPill(page);
  const { viewport } = await stored();
  expect(viewport.x).toBeCloseTo(view.x, 0);
  expect(viewport.y).toBeCloseTo(view.y, 0);
  expect(viewport.zoom).toBeCloseTo(view.zoom, 2);
});

test("selecting, typing and dragging redraw only the cards and connections they touch, and a ref change only the mentions it changes (FCV-091)", async ({ page, request }, info) => {
  const { project, canvas, stored } = await mentionCanvas(request, `Quiet cards ${info.project.name}`);
  await page.addInitScript(countRenders);
  await open(page, project, canvas);
  await expect(page.locator(".node-ref")).toHaveCount(3);
  await page.waitForTimeout(500);
  const card = (id) => page.locator(`[data-item-id="${id}"]`);
  await resetRenders(page);
  await card("b").locator(".scene-title").click();
  await expect(card("b")).toHaveClass(/is-selected/);
  await page.waitForTimeout(300);
  expect(await renders(page)).toMatchObject({ cards: ["b"], mentions: 0 });
  await card("b").locator(".canvas-markdown").dblclick();
  await page.waitForTimeout(300);
  await resetRenders(page);
  await page.keyboard.type(" Rain.");
  await page.waitForTimeout(300);
  expect(await renders(page)).toMatchObject({ cards: ["b"], mentions: 0 });
  await page.keyboard.press("Escape");
  await savedPill(page);
  await page.waitForTimeout(300);
  // The dragged card and its own connections are drawn again, nothing else.
  await resetRenders(page);
  await dragTo(page, card("b").locator(".scene-title"), { x: 500, y: 100 });
  await page.waitForTimeout(300);
  expect(await renders(page)).toEqual({ cards: ["b"], mentions: 0, edges: ["ab", "bc"] });
  // Deleting oak breaks the one mention naming it; the two naming mira stay as drawn.
  await card("oak").locator(".scene-title").click();
  await page.waitForTimeout(300);
  await resetRenders(page);
  await page.keyboard.press("Backspace");
  await expect(card("oak")).toHaveCount(0);
  await expect(card("a").locator('.node-ref[data-ref="oak"]')).toHaveClass(/is-broken/);
  await expect(card("a").locator('.node-ref[data-ref="mira"]')).toHaveClass(/is-linked/);
  expect((await renders(page)).mentions).toBe(1);
  await savedPill(page);
  expect((await stored()).nodes.map((node) => node.id)).toEqual(["a", "b", "c", "mira"]);
});

test("a canvas opens fitted to its content, far from the origin too, and again after a reload (FCV-076)", async ({ page, request }, info) => {
  const name = `Fit open ${info.project.name}`;
  const { project, canvas } = await canvasWith(request, name, boardV2({
    nodes: [node("far", "멀리 있는 장면"), node("farther", "더 먼 장면")],
    layout: { far: { x: 4000, y: 3000 }, farther: { x: 5600, y: 3900 } },
  }));
  await open(page, project, canvas);
  for (const id of ["far", "farther"]) await expect(page.locator(`[data-item-id="${id}"]`)).toBeInViewport();
  await page.reload();
  await page.getByRole("toolbar").waitFor();
  for (const id of ["far", "farther"]) await expect(page.locator(`[data-item-id="${id}"]`)).toBeInViewport();
});

test("switching canvases and back keeps the view, the selection and the undo steps (FCV-063)", async ({ page, request }, info) => {
  const name = `Switch back ${info.project.name}`;
  const { project } = await liveCanvas(request, name, [node("a", "한 장면")]);
  await request.post(`/api/projects/${project.id}/canvases`, { data: { name: "Other", board: boardV2({ nodes: [node("o", "다른 곳")], layout: { o: { x: 0, y: 0 } } }) } });
  await open(page, name, "Board");
  await showDetails(page);
  await addNode(page, "새 장면", 520);
  await savedPill(page);
  await panBy(page, 120, 60);
  await page.locator('[data-item-id="a"]').click();
  const view = await viewportOf(page);
  await canvasButton(page, "Other").click();
  await expect(page.locator(".crumbs h2")).toHaveText("Other");
  await canvasButton(page, "Board").click();
  await expect(page.locator(".crumbs h2")).toHaveText("Board");
  expect(await viewportOf(page)).toBe(view);
  await expect(page.locator('[data-item-id="a"]')).toHaveClass(/selected/);
  await expect(panelOf(page).getByRole("heading", { name: "내용" })).toBeVisible();
  await tool(page, "실행 취소").click();
  await expect(page.getByText("새 장면")).toHaveCount(0);
});

test("a node an AI adds with a pending fit while the canvas is open lands measured in the open tab (FCV-059)", async ({ page, request }, info) => {
  const name = `AI fit live ${info.project.name}`;
  const { write, path } = await liveCanvas(request, name, [node("a", "한 장면")]);
  await open(page, name, "Board");
  const lines = Array.from({ length: 18 }, (_, index) => `${index + 1}번째 줄`).join("\n");
  await write((board) => ({
    ...board, nodes: [...board.nodes, node("ai", "AI 장면", { body: lines })],
    layout: { ...board.layout, ai: { x: 60, y: 400, height: 200, fit: true } },
  }));
  await expect.poll(async () => (await (await request.get(path)).json()).layout.ai.fit).toBeUndefined();
  const measured = (await (await request.get(path)).json()).layout.ai.height;
  expect(measured).toBeGreaterThan(400);
  await expect(page.locator('[data-item-id="ai"]')).toHaveCSS("height", `${measured}px`);
  await expect(page.getByText("저장 충돌")).toHaveCount(0);
  await savedPill(page);
  await page.screenshot({ path: test.info().outputPath("ai-fit-live.png") });
});

test("a save that failed while the server was unreachable goes through by itself once it is back (FCV-066)", async ({ page, request }, info) => {
  const name = `Save retry ${info.project.name}`;
  const { project, canvas, path } = await liveCanvas(request, name, [node("a", "한 장면")]);
  await open(page, name, "Board");
  // A deploy: the server does not answer for a moment.
  let down = true;
  await page.route(`**/api/projects/${project.id}/canvases/${canvas.id}`, (route) => (
    down && route.request().method() === "PUT" ? route.abort("connectionrefused") : route.continue()
  ));
  await addNode(page, "배포 중에 만든 노드", 420);
  await expect(page.locator(".board-status > span")).toHaveText("서버에 연결할 수 없어 곧 다시 저장해요");
  down = false;
  // No further edit: the retry alone saves it.
  await expect.poll(async () => (await (await request.get(path)).json()).nodes.map((item) => item.title), { timeout: 15_000 })
    .toContain("배포 중에 만든 노드");
  await savedPill(page);
});

// Share (%) of points along the middle of each edge's path, by edge id, where the edge is what shows (FCV-064).
async function edgeVisibility(page) {
  return page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".react-flow__edge")].map((group) => {
    const path = group.querySelector(".react-flow__edge-path");
    const length = path.getTotalLength();
    const matrix = path.getScreenCTM();
    let shown = 0;
    const samples = 30;
    for (let index = 0; index < samples; index += 1) {
      const point = path.getPointAtLength(length * (0.15 + 0.7 * index / (samples - 1)));
      const top = document.elementFromPoint(point.x * matrix.a + point.y * matrix.c + matrix.e, point.x * matrix.b + point.y * matrix.d + matrix.f);
      if (top && group.contains(top)) shown += 1;
    }
    return [group.dataset.id, Math.round(100 * shown / samples)];
  })));
}

test("connections face each other and go round the cards in their way: a stack, a backward one, one past a card (FCV-064)", async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const board = await canvasWith(request, "Edge routes " + info.project.name, boardV2({
    nodes: ["s1", "s2", "s3", "back", "front", "r1", "r2", "r3"].map((id) => node(id, id)),
    containers: [container("stack", "쌓임", ["s1", "s2", "s3"])],
    edges: [edge("s12", "s1", "s2"), edge("s23", "s2", "s3"), edge("s13", "s1", "s3"), edge("bf", "back", "front"),
      edge("r13", "r1", "r3", { title: "건너뛰기" }), edge("r12", "r1", "r2")],
    layout: {
      stack: { x: 0, y: 0 }, s1: { dx: 0, dy: 0 }, s2: { dx: 0, dy: 177 }, s3: { dx: 0, dy: 354 },
      back: { x: 900, y: 0 }, front: { x: 500, y: 0 },
      r1: { x: 500, y: 400 }, r2: { x: 880, y: 400 }, r3: { x: 1260, y: 400 },
    },
  }));
  await open(page, board.project, board.canvas);
  await tool(page, "전체 보기").click();
  await page.waitForTimeout(300);
  const seen = await edgeVisibility(page);
  for (const id of ["s12", "s23", "s13", "bf", "r13", "r12"]) expect(seen[id], `${id}: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(90);
});

test("connections both ways between two cards sit apart, their labels too (FCV-064)", async ({ page, request }, info) => {
  const board = await canvasWith(request, "Edge pair " + info.project.name, boardV2({
    nodes: [node("a", "가"), node("b", "나")],
    edges: [edge("ab", "a", "b", { title: "간다" }), edge("ba", "b", "a", { title: "돌아온다" })],
    layout: { a: { x: 0, y: 0 }, b: { x: 450, y: 0 } },
  }));
  await open(page, board.project, board.canvas);
  // A label's backing rect is sized once its text is measured.
  const label = (id) => page.locator(`[data-id="${id}"] .react-flow__edge-textbg`);
  for (const id of ["ab", "ba"]) await expect(label(id)).toBeVisible();
  const there = await label("ab").boundingBox();
  const back = await label("ba").boundingBox();
  expect(there.y + there.height <= back.y || back.y + back.height <= there.y, JSON.stringify([there, back])).toBe(true);
  const seen = await edgeVisibility(page);
  expect(Math.min(seen.ab, seen.ba), JSON.stringify(seen)).toBeGreaterThanOrEqual(90);
});

test("a selected card's connections are drawn over the cards they pass, and only then (FCV-064)", async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  // Cards above, in and below the way leave no way round.
  const board = await canvasWith(request, "Edge over " + info.project.name, boardV2({
    nodes: [node("a", "가"), node("b", "나"), node("m", "가운데"), node("t", "위"), node("u", "아래")],
    edges: [edge("ab", "a", "b")],
    layout: { a: { x: 0, y: 0 }, b: { x: 1000, y: 0 }, m: { x: 500, y: 0 }, t: { x: 500, y: -190 }, u: { x: 500, y: 190 } },
  }));
  await open(page, board.project, board.canvas);
  await tool(page, "전체 보기").click();
  await page.waitForTimeout(300);
  expect((await edgeVisibility(page)).ab).toBeLessThan(90);
  await page.locator('[data-item-id="a"]').click();
  await tool(page, "전체 보기").click();
  await page.waitForTimeout(300);
  expect((await edgeVisibility(page)).ab).toBeGreaterThanOrEqual(95);
  await expect(page.locator('[data-id="ab"]')).toHaveClass(/is-related/);
});

test("the description takes in an AI's change on focus, and a stale save is refused with the draft kept (FCV-067)", async ({ page, request }, info) => {
  const name = `Description ${info.project.name}`;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  const outside = async (text) => {
    const { descriptionRevision } = await (await request.get(`/api/projects/${project.id}`)).json();
    expect((await request.put(`/api/projects/${project.id}/description`, { data: { description: text, revision: descriptionRevision } })).status()).toBe(200);
  };
  await page.goto("/");
  await button(page, name).click();
  const notes = page.getByRole("textbox", { name: "프로젝트 설명 (Markdown)" });
  await outside("AI가 쓴 소개");
  await notes.focus();
  await expect(notes).toHaveValue("AI가 쓴 소개");
  await notes.fill("내가 고친 소개");
  await page.getByRole("heading", { name: "프로젝트 설명" }).click();
  await outside("AI가 다시 쓴 소개");
  await button(page, "설명 저장").click();
  await expect(page.getByText("다른 곳에서 프로젝트 설명이 바뀌었어요")).toBeVisible();
  await expect(notes).toHaveValue("내가 고친 소개");
  expect((await (await request.get(`/api/projects/${project.id}`)).json()).description).toBe("AI가 다시 쓴 소개");
});

test("a pan alone saves nothing, so the stored revision stays", async ({ page, request }, info) => {
  const name = `Pan ${info.project.name}`;
  const { path } = await liveCanvas(request, name, [node("a", "한 장면")]);
  await open(page, name, "Board");
  const before = (await request.get(path)).headers().etag;
  const puts = [];
  // The visible-area report (FCV-060) is no write to the board.
  page.on("request", (sent) => { if (sent.method() === "PUT" && !sent.url().includes("/view/")) puts.push(sent.url()); });
  const start = await viewportOf(page);
  await panBy(page, 80, -40);
  await expect.poll(() => viewportOf(page)).not.toBe(start);
  await page.waitForTimeout(900);
  expect(puts).toEqual([]);
  expect((await request.get(path)).headers().etag).toBe(before);
  await savedPill(page);
});

test("own edits keep their undo history: the tab does not reload its own save", async ({ page, request }, info) => {
  const name = `Own edits ${info.project.name}`;
  const { path } = await liveCanvas(request, name, [node("a", "한 장면")]);
  await open(page, name, "Board");
  await addNode(page, "내가 만든 노드", 420);
  await expect.poll(async () => (await (await request.get(path)).json()).nodes.length).toBe(2);
  await savedPill(page);
  await page.waitForTimeout(800);
  await expect(tool(page, "실행 취소")).toBeEnabled();
  await expect(page.locator(".board-status > span")).toHaveText("저장됨");
});

test("an outside write shows up in an idle tab without a page reload, keeping its viewport", async ({ page, request }, info) => {
  const name = `Outside idle ${info.project.name}`;
  const { write } = await liveCanvas(request, name, [node("a", "한 장면")]);
  await open(page, name, "Board");
  await addNode(page, "브라우저 노드", 420);
  await savedPill(page);
  await expect(tool(page, "실행 취소")).toBeEnabled();
  await panBy(page, 60, 30);
  const view = await viewportOf(page);
  await page.evaluate(() => { window.__samePage = true; });

  await write((board) => ({ ...board, nodes: [...board.nodes, node("ai", "AI가 쓴 노드")], layout: { ...board.layout, ai: { x: 60, y: 420 } } }));
  await expect(page.locator('[data-item-id="ai"]')).toContainText("AI가 쓴 노드");
  await expect(page.locator(".board-status > span")).toHaveText("다른 곳에서 바뀐 내용을 불러왔어요");
  await expect(tool(page, "실행 취소")).toBeDisabled();
  expect(await viewportOf(page)).toBe(view);
  expect(await page.evaluate(() => window.__samePage)).toBe(true);
  await expect(page.locator('[data-item-id]')).toHaveCount(3);
});

test("an outside write while typing shows at once, keeps the typed text, and later saves and undo keep it (FCV-041)", async ({ page, request }, info) => {
  const name = `Outside typing ${info.project.name}`;
  const { path, write } = await liveCanvas(request, name, [node("a", "한 장면")]);
  await open(page, name, "Board");
  await page.locator('[data-item-id="a"]').dblclick();
  const body = page.getByRole("textbox", { name: "노드 설명 (Markdown)" });
  await body.click();
  await body.pressSequentially("타이핑 중");
  await savedPill(page);
  await expect.poll(async () => (await (await request.get(path)).json()).nodes[0].body).toBe("타이핑 중");

  await write((board) => ({ ...board, nodes: [...board.nodes, node("ai", "AI가 쓴 노드")], layout: { ...board.layout, ai: { x: 60, y: 420 } } }));
  await expect(page.locator('[data-item-id="ai"]')).toContainText("AI가 쓴 노드");
  await expect(body).toBeFocused();
  await expect(body).toHaveValue("타이핑 중");
  await body.pressSequentially(" 계속");
  await expect(body).toHaveValue("타이핑 중 계속");
  await savedPill(page);
  const bodies = async () => (await (await request.get(path)).json()).nodes.map((item) => [item.id, item.body]);
  await expect.poll(bodies).toEqual([["a", "타이핑 중 계속"], ["ai", ""]]);

  // The undo steps took the outside node in too: undoing the typing leaves it on the canvas and stored.
  await page.keyboard.press("Escape");
  await tool(page, "실행 취소").click();
  await expect(page.locator('[data-item-id="a"]')).not.toContainText("타이핑 중 계속");
  await expect(page.locator('[data-item-id="ai"]')).toContainText("AI가 쓴 노드");
  await savedPill(page);
  await expect.poll(async () => (await bodies()).map(([id]) => id)).toEqual(["a", "ai"]);
});

// An edit over MCP (FCV-021) on 5512, as claude.ai would make it, with a bearer the mock introspection accepts.
test("an edit_canvas call over MCP shows its new nodes in the open tab without a reload, clear of the existing cards", async ({ page, request }, info) => {
  const name = `MCP edit ${info.project.name}`;
  const { project, canvas } = await liveCanvas(request, name, [node("a", "한 장면"), node("b", "다음 장면")]);
  await open(page, name, "Board");
  await page.evaluate(() => { window.__samePage = true; });

  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:5512/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${mockTokens.key}` } },
  }));
  try {
    const read = JSON.parse((await client.callTool({ name: "read_canvas", arguments: { project_id: project.id, canvas_id: canvas.id } })).content[0].text);
    const edit = await client.callTool({
      name: "edit_canvas",
      arguments: {
        project_id: project.id, canvas_id: canvas.id, revision: read.revision,
        changes: {
          add_nodes: [{ ref: "x", title: "MCP 첫째" }, { ref: "y", title: "MCP 둘째" }, { ref: "z", title: "MCP 셋째" }],
          add_containers: [{ ref: "box", title: "MCP 묶음", children: ["y", "z"] }],
          add_edges: [{ from: "a", to: "x" }],
        },
      },
    });
    expect(edit.isError).toBeFalsy();
  } finally {
    await client.close();
  }

  const surface = page.locator(".board-surface");
  for (const title of ["MCP 첫째", "MCP 둘째", "MCP 셋째", "MCP 묶음"]) await expect(surface.getByText(title, { exact: true })).toBeVisible();
  await expect(page.locator(".board-status > span")).toHaveText("다른 곳에서 바뀐 내용을 불러왔어요");
  expect(await page.evaluate(() => window.__samePage)).toBe(true);
  const boxOf = (id) => page.locator(`[data-item-id="${id}"]`).boundingBox();
  const existing = [await boxOf("a"), await boxOf("b")];
  const added = [
    await surface.locator('[data-kind="node"]', { hasText: "MCP 첫째" }).boundingBox(),
    await surface.locator('[data-kind="container"]', { hasText: "MCP 묶음" }).boundingBox(),
  ];
  const overlaps = (one, two) => one.x < two.x + two.width && two.x < one.x + one.width && one.y < two.y + two.height && two.y < one.y + one.height;
  for (const fresh of added) for (const old of existing) expect(overlaps(fresh, old)).toBe(false);
});

// lodge's acceptance test (FCV-041, FCV-042): the owner types in one node while an AI adds a long, placed node
// on the revision it read before; the node being typed in stays locked until editing stops.
test("while the owner types in a node, an MCP edit adds a long node beside it and cannot touch the typed one", async ({ page, request }, info) => {
  const name = `MCP while typing ${info.project.name}`;
  const { project, canvas, path } = await liveCanvas(request, name, [node("idea", "아이디어"), node("b", "다음 장면")]);
  await open(page, name, "Board");
  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:5512/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${mockTokens.key}` } },
  }));
  const tool = async (toolName, args) => JSON.parse((await client.callTool({ name: toolName, arguments: { project_id: project.id, canvas_id: canvas.id, ...args } })).content[0].text);
  try {
    const read = await tool("read_canvas", {});
    await page.locator('[data-item-id="idea"]').dblclick();
    const body = page.getByRole("textbox", { name: "노드 설명 (Markdown)" });
    await body.click();
    await body.pressSequentially("산장에 불이 꺼진다");
    await savedPill(page);
    await expect.poll(async () => (await tool("read_canvas", { bodies: [] })).nodes.find((item) => item.id === "idea").locked_by).toBe("owner");

    // As long as a body may be (FCV-044).
    const long = "눈보라가 산장을 덮었다. ".repeat(230).slice(0, 3000);
    const added = await tool("edit_canvas", {
      revision: read.revision, changes: { add_nodes: [{ ref: "n", title: "LLM 대화 연출", body: long, x: 700, y: 80, width: 860, height: 600 }] },
    });
    expect(added.created?.n, JSON.stringify(added)).toBeTruthy();
    expect(added.changed_since_read).toEqual([{ id: "idea", parts: ["body"] }]);
    await expect(page.locator(`[data-item-id="${added.created.n}"]`)).toContainText("LLM 대화 연출");
    await body.pressSequentially(", 누군가 계단을 오른다");
    await expect(body).toBeFocused();

    const refused = await tool("edit_canvas", { revision: added.revision, changes: { update_nodes: [{ id: "idea", title: "AI 제목" }] } });
    expect([refused.code, refused.locked?.[0]?.id]).toEqual(["node_locked", "idea"]);

    await savedPill(page);
    const stored = await (await request.get(path)).json();
    expect(stored.nodes.find((item) => item.id === "idea").body).toBe("산장에 불이 꺼진다, 누군가 계단을 오른다");
    expect(stored.nodes.find((item) => item.id === added.created.n).body).toBe(long);
    expect(stored.layout[added.created.n]).toEqual({ x: 700, y: 80, width: 860, height: 600 });

    // Editing stops: the lock goes, and the same change now saves.
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await tool("read_canvas", { bodies: [] })).nodes.find((item) => item.id === "idea").locked_by).toBeUndefined();
    const renamed = await tool("edit_canvas", { revision: added.revision, changes: { update_nodes: [{ id: "idea", title: "AI 제목" }] } });
    expect(renamed.code, JSON.stringify(renamed)).toBeUndefined();
    await expect(page.locator('[data-item-id="idea"]')).toContainText("AI 제목");
  } finally {
    await client.close();
  }
});

// The owner's example (FCV-045): leave editing with a click on the empty canvas while the last keystrokes still
// wait to be saved, and an MCP edit of the same body lands in that moment. The save is held back on purpose.
test("leaving edit mode keeps the node locked until its last keystrokes are saved", async ({ page, request }, info) => {
  const name = `Edit race ${info.project.name}`;
  const { project, canvas, path } = await liveCanvas(request, name, [node("a", "한 장면")]);
  await open(page, name, "Board");
  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:5512/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${mockTokens.key}` } },
  }));
  const tool = async (toolName, args) => JSON.parse((await client.callTool({ name: toolName, arguments: { project_id: project.id, canvas_id: canvas.id, ...args } })).content[0].text);
  const aiWrite = async () => tool("edit_canvas", { revision: (await tool("read_canvas", {})).revision, changes: { update_nodes: [{ id: "a", body: "AI가 쓴 본문" }] } });
  let letSaveThrough;
  const held = new Promise((resolve) => { letSaveThrough = resolve; });
  await page.route(`**/api/projects/${project.id}/canvases/${canvas.id}`, async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue();
  });
  try {
    await page.locator('[data-item-id="a"]').dblclick();
    await page.getByRole("textbox", { name: "노드 설명 (Markdown)" }).pressSequentially("사용자가 쓴 글");
    await page.locator(".react-flow__pane").click({ position: { x: 30, y: 30 } });
    await expect(page.getByRole("textbox", { name: "노드 설명 (Markdown)" })).toHaveCount(0);

    const refused = await aiWrite();
    expect(refused.code, JSON.stringify(refused)).toBe("node_locked");
    letSaveThrough();
    await savedPill(page);
    await expect.poll(async () => (await (await request.get(path)).json()).nodes[0].body).toBe("사용자가 쓴 글");
    await expect.poll(async () => (await aiWrite()).code ?? "ok").toBe("ok");
    await expect(page.locator('[data-item-id="a"]')).toContainText("AI가 쓴 본문");
    await expect(page.getByText("저장 충돌")).toHaveCount(0);
  } finally {
    letSaveThrough();
    await client.close();
  }
});

test("a long body opens where it was read when editing starts, and where it was edited when editing ends (FCV-046)", async ({ page, request }, info) => {
  const name = `Body scroll ${info.project.name}`;
  const lines = Array.from({ length: 80 }, (_, index) => `${index + 1}번째 줄`).join("\n");
  const { stored } = await canvasWith(request, name, boardV2({ nodes: [node("a", "긴 장면", { body: lines })], layout: { a: { x: 80, y: 80, height: 260 } } }));
  await open(page, name, "Board");
  const ratio = (box) => box.evaluate((element) => element.scrollTop / (element.scrollHeight - element.clientHeight));
  const read = page.locator('[data-item-id="a"] .canvas-markdown');
  await read.evaluate((element) => { element.scrollTop = (element.scrollHeight - element.clientHeight) / 2; element.dispatchEvent(new Event("scroll")); });
  await page.locator('[data-item-id="a"] .scene-title').dblclick();
  const field = page.getByRole("textbox", { name: "노드 설명 (Markdown)" });
  await expect.poll(() => ratio(field)).toBeCloseTo(0.5, 1);

  await field.evaluate((element) => { element.scrollTop = element.scrollHeight; element.dispatchEvent(new Event("scroll")); });
  await page.locator(".react-flow__pane").click({ position: { x: 30, y: 30 } });
  await expect(field).toHaveCount(0);
  await expect.poll(() => ratio(read)).toBeGreaterThan(0.95);
  expect((await stored()).nodes[0].body).toBe(lines);
});

test("a double-click starts editing where it landed: on the body line clicked, or in the title (FCV-051)", async ({ page, request }, info) => {
  const name = `Edit at ${info.project.name}`;
  const body = "첫째 줄\n둘째 줄 **굵게** 끝\n\n- 목록 하나\n- 목록 둘";
  await canvasWith(request, name, boardV2({ nodes: [node("a", "산장의 밤", { body })], layout: { a: { x: 80, y: 80, width: 320, height: 300 } } }));
  await open(page, name, "Board");
  const card = page.locator('[data-item-id="a"]');
  const field = page.getByRole("textbox", { name: "노드 설명 (Markdown)" });
  // The line of the body the caret is on, counted from 0.
  const caretLine = () => field.evaluate((element) => element.value.slice(0, element.selectionStart).split("\n").length - 1);

  await card.locator(".canvas-markdown li", { hasText: "목록 둘" }).dblclick();
  await expect(field).toBeFocused();
  expect(await caretLine()).toBe(4);
  await page.keyboard.press("Escape");

  await card.locator(".canvas-markdown strong", { hasText: "굵게" }).dblclick();
  await expect(field).toBeFocused();
  expect(await caretLine()).toBe(1);
  const offset = await field.evaluate((element) => element.selectionStart);
  expect(body.slice(offset - 2, offset + 2)).toContain("굵");
  await page.keyboard.press("Escape");

  // On the title's first letters, not past its end: the caret lands there instead of selecting the whole title.
  const box = await card.locator(".scene-title").boundingBox();
  await card.locator(".scene-title").dblclick({ position: { x: 30, y: box.height / 2 } });
  const title = page.getByRole("textbox", { name: "노드 제목" });
  await expect(title).toBeFocused();
  const [start, end] = await title.evaluate((element) => [element.selectionStart, element.selectionEnd]);
  expect(start).toBe(end);
  expect(start).toBeGreaterThan(0);
  expect(start).toBeLessThan(4);
});

test("a node selected alone shows its toolbar, whose buttons work without editing and name themselves at once (FCV-054)", async ({ page, request }, info) => {
  const name = `Toolbar ${info.project.name}`;
  const lines = Array.from({ length: 30 }, (_, index) => `${index + 1}번째 줄`).join("\n");
  const { stored } = await canvasWith(request, name, boardV2({
    nodes: [node("a", "긴 장면", { body: lines }), node("b", "다른 장면")],
    layout: { a: { x: 80, y: 140, height: 200 }, b: { x: 440, y: 140 } },
  }));
  await open(page, name, "Board");
  const card = page.locator('[data-item-id="a"]');
  const fit = card.getByRole("button", { name: "높이 맞춤" });
  await expect(fit).toHaveCount(0);
  await card.click();
  await expect(fit).toBeVisible();
  await expect(card.getByRole("button", { name: "이미지 작업" })).toBeVisible();
  await expect(card.getByRole("textbox")).toHaveCount(0);

  // The name shows as a tooltip in the interface font, not as the browser's late title.
  await expect(fit).not.toHaveAttribute("title", /./);
  await fit.hover();
  await expect.poll(() => fit.evaluate((element) => {
    const tip = getComputedStyle(element, "::after");
    return [tip.content, tip.opacity, /^"?Gaegu Text/.test(tip.fontFamily)];
  }), { timeout: 1000 }).toEqual(['"높이 맞춤"', "1", true]);

  await fit.click();
  await expect.poll(async () => (await stored()).layout.a.height).toBeGreaterThan(200);
  await expect(card.getByRole("textbox")).toHaveCount(0);

  // With a second element selected there is no single node to act on.
  await page.locator('[data-item-id="b"]').click({ modifiers: ["ControlOrMeta"] });
  await expect(fit).toHaveCount(0);
});

test("Ctrl or Cmd adds to the selection, and Shift selects what connects the last selected element to the clicked one (FCV-056)", async ({ page, request }, info) => {
  const name = `Select keys ${info.project.name}`;
  await canvasWith(request, name, boardV2({
    nodes: [node("a", "가"), node("b", "나"), node("c", "다"), node("d", "라")],
    edges: [edge("ab", "a", "b"), edge("bc", "b", "c")],
    layout: { a: { x: 40, y: 140, width: 180 }, b: { x: 260, y: 140, width: 180 }, c: { x: 480, y: 140, width: 180 }, d: { x: 40, y: 420, width: 180 } },
  }));
  await open(page, name, "Board");
  await showDetails(page);
  await panToOrigin(page);
  const card = (id) => page.locator(`[data-item-id="${id}"]`);
  const selected = () => page.locator(".flow-item.is-selected").evaluateAll((items) => items.map((item) => item.dataset.itemId).sort());
  const selectedLinks = () => page.locator(".react-flow__edge.selected").evaluateAll((items) => items.map((item) => item.dataset.id).sort());

  await card("a").click();
  await card("d").click({ modifiers: ["ControlOrMeta"] });
  await expect.poll(selected).toEqual(["a", "d"]);
  await card("d").click({ modifiers: ["ControlOrMeta"] });
  await expect.poll(selected).toEqual(["a"]);

  // a → b → c: Shift on c takes b and both connections with it.
  await card("c").click({ modifiers: ["Shift"] });
  await expect.poll(selected).toEqual(["a", "b", "c"]);
  await expect.poll(selectedLinks).toEqual(["ab", "bc"]);
  await expect(panelOf(page).getByRole("heading", { name: "5개 선택됨" })).toBeVisible();
  // Nothing connects d: Shift selects the two alone.
  await card("a").click();
  await card("d").click({ modifiers: ["Shift"] });
  await expect.poll(selected).toEqual(["a", "d"]);
  await expect.poll(selectedLinks).toEqual([]);
});

test("a connection starts from beside a handle and lands near the other one (FCV-055)", async ({ page, request }, info) => {
  const name = `Handle reach ${info.project.name}`;
  const { stored } = await canvasWith(request, name, boardV2({
    nodes: [node("a", "출발"), node("b", "도착")], layout: { a: { x: 80, y: 140 }, b: { x: 520, y: 140 } },
  }));
  await open(page, name, "Board");
  const centre = async (locator) => {
    const box = await locator.boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const out = await centre(page.locator('[data-item-id="a"] .handle-out'));
  const into = await centre(page.locator('[data-item-id="b"] .board-handle:not(.handle-out)'));
  // Grabbed 14 px outside the dot and let go 25 px short of the other one.
  await page.mouse.move(out.x + 14, out.y + 8);
  await page.mouse.down();
  await page.mouse.move(into.x - 25, into.y + 10, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await stored()).edges.map(({ from, to }) => [from, to])).toEqual([["a", "b"]]);
  expect((await stored()).nodes).toHaveLength(2);
});

test("focus in 선택 정보 locks its element only while it stays there (FCV-042)", async ({ page, request }, info) => {
  const name = `Panel lock ${info.project.name}`;
  const { project, canvas } = await liveCanvas(request, name, [node("a", "한 장면"), node("b", "다음 장면")]);
  await open(page, name, "Board");
  await showDetails(page);
  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:5512/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${mockTokens.key}` } },
  }));
  const lockedNodes = async () => JSON.parse((await client.callTool({ name: "read_canvas", arguments: { project_id: project.id, canvas_id: canvas.id, bodies: [] } })).content[0].text)
    .nodes.filter((item) => item.locked_by).map((item) => item.id);
  try {
    await page.locator('[data-item-id="a"]').click();
    await panelOf(page).getByRole("textbox", { name: "제목" }).click();
    await expect.poll(lockedNodes).toEqual(["a"]);
    // Esc leaves the field; another node picked with one click is selected, not edited.
    await page.keyboard.press("Escape");
    await page.locator('[data-item-id="b"]').click();
    await expect.poll(lockedNodes).toEqual([]);
    await page.waitForTimeout(500);
    expect(await lockedNodes()).toEqual([]);
    // 집중 편집 holds its node the same way, and leaving it lets go (FCV-103).
    // Framed with room around it, so the card's toolbar above it is on the canvas.
    await tool(page, "전체 보기").click();
    await page.locator('[data-item-id="b"]').getByRole("button", { name: "집중 편집" }).click();
    await expect.poll(lockedNodes).toEqual(["b"]);
    await page.keyboard.press("Escape");
    await expect.poll(lockedNodes).toEqual([]);
  } finally {
    await client.close();
  }
});

test("a node's title stops at 50 characters and its body at 5000, with the count shown while editing (FCV-044)", async ({ page, request }, info) => {
  const name = `Limits ${info.project.name}`;
  const { path } = await liveCanvas(request, name, [node("a", "한 장면")]);
  await open(page, name, "Board");
  await page.locator('[data-item-id="a"]').dblclick();
  await page.getByRole("textbox", { name: "노드 제목" }).fill("제".repeat(60));
  await expect(page.getByRole("textbox", { name: "노드 제목" })).toHaveValue("제".repeat(50));
  const body = page.getByRole("textbox", { name: "노드 설명 (Markdown)" });
  await body.fill("본".repeat(2000));
  const count = page.locator(".node-body-count");
  await expect(count).toHaveText("본문 2,000 / 5,000자");
  await expect(count).not.toHaveClass(/is-full/);
  await body.fill("본".repeat(5100));
  await expect(body).toHaveValue("본".repeat(5000));
  await expect(count).toHaveText("본문 5,000 / 5,000자");
  await expect(count).toHaveClass(/is-full/);
  await page.keyboard.press("Escape");
  await expect(count).toHaveCount(0);
  await savedPill(page);
  const stored = (await (await request.get(path)).json()).nodes[0];
  expect([stored.title.length, stored.body.length]).toEqual([50, 5000]);
});

test("a full field says so when a space, a paste or a Hangul syllable no longer goes in, and keeps quiet with room left (FCV-114)", async ({ page, request }, info) => {
  const name = `Full ${info.project.name}`;
  await liveCanvas(request, name, [node("a", "한 장면", { body: "본".repeat(4998) })]);
  await open(page, name, "Board");
  await page.locator('[data-item-id="a"] .scene-title').dblclick();
  const body = page.getByRole("textbox", { name: "노드 설명 (Markdown)" });
  const notice = page.getByText("글자 수 한도(5,000자)가 차서 더 들어가지 않아요");
  const toEnd = () => body.evaluate((field) => { field.focus(); field.setSelectionRange(field.value.length, field.value.length); });
  await toEnd();
  await page.keyboard.type("a ");
  await expect(body).toHaveValue(`${"본".repeat(4998)}a `);
  await expect(notice).toHaveCount(0);
  await page.keyboard.press("Space");
  await expect(notice).toBeVisible();
  await expect(body).toHaveValue(`${"본".repeat(4998)}a `);
  await expect(notice).toHaveCount(0, { timeout: 6000 });

  // An input method starts a syllable the field will not keep; replacing a selection leaves room.
  await body.evaluate((field) => field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
  await expect(notice).toBeVisible();
  await expect(notice).toHaveCount(0, { timeout: 6000 });
  await body.evaluate((field) => field.setSelectionRange(0, 3));
  await page.keyboard.type("가");
  await expect(body).toHaveValue(`가${"본".repeat(4995)}a `);
  await expect(notice).toHaveCount(0);
  // Two more fit, so three pasted lose one.
  await body.evaluate((field) => field.setSelectionRange(0, 3));
  await page.keyboard.press("ControlOrMeta+c");
  await toEnd();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(body).toHaveValue(`가${"본".repeat(4995)}a 가본`);
  await expect(notice).toBeVisible();

  // The title's own limit counts too, in 집중 편집 as on the card.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "집중 편집", exact: true }).click();
  await page.getByRole("textbox", { name: "노드 제목" }).fill("제".repeat(50));
  await page.getByRole("textbox", { name: "노드 제목" }).press("End");
  await page.keyboard.press("Space");
  await expect(page.getByText("글자 수 한도(50자)가 차서 더 들어가지 않아요")).toBeVisible();
});

test("a lowered body limit keeps the longer text, shows its count in red and lets it only shrink (FCV-115)", async ({ page, request }, info) => {
  const name = `Lowered ${info.project.name}`;
  // The setting holds for the whole server, which the other tests share, so this one keeps its own.
  let textLimits = { body: 5000, memo: 5000 };
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() === "PUT") ({ textLimits } = route.request().postDataJSON());
    await route.fulfill({ json: { textLimits } });
  });
  const long = "본".repeat(3200);
  const { path } = await liveCanvas(request, name, [node("a", "긴 장면", { body: long })]);
  await open(page, name, "Board");
  await button(page, "설정 열기").click();
  const settings = page.getByRole("dialog", { name: "설정" });
  const field = settings.getByRole("spinbutton", { name: "본문" });
  await expect(field).toHaveValue("5000");
  await field.fill("30");
  await field.press("Enter");
  await expect(field).toHaveValue("1000");
  // Backspace works in the field, and closing keeps what was typed.
  await field.fill("30000");
  await field.press("Backspace");
  await expect(field).toHaveValue("3000");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect.poll(() => textLimits).toEqual({ body: 3000, memo: 5000 });

  await page.locator('[data-item-id="a"] .scene-title').dblclick();
  const body = page.getByRole("textbox", { name: "노드 설명 (Markdown)" });
  const count = page.locator(".node-body-count");
  await expect(count).toHaveText("본문 3,200 / 3,000자");
  await expect(count).toHaveClass(/is-full/);
  await body.evaluate((element) => { element.focus(); element.setSelectionRange(element.value.length, element.value.length); });
  await page.keyboard.type("a ");
  await expect(page.getByText("글자 수 한도(3,000자)가 차서 더 들어가지 않아요")).toBeVisible();
  await expect(body).toHaveValue(long);
  await page.keyboard.press("Backspace");
  await expect(count).toHaveText("본문 3,199 / 3,000자");
  await page.keyboard.press("Escape");
  await savedPill(page);
  expect((await (await request.get(path)).json()).nodes[0].body.length).toBe(3199);
});

test("변경 이력 lists the version before an outside write and restores it", async ({ page, request }, info) => {
  const name = `History ${info.project.name}`;
  const { write } = await liveCanvas(request, name, [node("a", "원래 제목")]);
  await open(page, name, "Board");
  await addNode(page, "브라우저 노드", 420);
  await savedPill(page);
  await write((board) => ({ ...board, nodes: board.nodes.map((item) => item.id === "a" ? { ...item, title: "AI가 바꾼 제목" } : item) }));
  await expect(page.locator('[data-item-id="a"]')).toContainText("AI가 바꾼 제목");

  await button(page, "Board 메뉴").click();
  await page.getByRole("menuitem", { name: "변경 이력" }).click();
  const dialog = page.getByRole("dialog", { name: "변경 이력" });
  const entries = dialog.getByRole("listitem");
  // Newest first: the board just before the AI write (made in this browser), then the canvas as created.
  await expect(entries).toHaveCount(2);
  await expect(entries.first()).toContainText("브라우저");
  await expect(entries.first()).toContainText("노드 2개");
  await expect(entries.last()).toContainText("노드 1개");
  await entries.first().getByRole("button", { name: "이 버전으로 되돌리기" }).click();
  await expect(entries.first().getByText("이 버전으로 되돌릴까요?")).toBeVisible();
  await expect(entries.first().getByRole("button", { name: "되돌리기", exact: true })).toBeFocused();
  await entries.first().getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-item-id="a"]')).toContainText("원래 제목");
  await expect(page.locator(".scene-title", { hasText: "브라우저 노드" })).toBeVisible();

  // The restore kept the AI's version, so it can be undone in turn.
  await button(page, "Board 메뉴").click();
  await page.getByRole("menuitem", { name: "변경 이력" }).click();
  await expect(entries).toHaveCount(3);
  await expect(entries.first()).toContainText("AI");
  await button(dialog, "변경 이력 닫기").click();
});

test("with 이미지 작업 open, a draft added through the API appears without a reload", async ({ page, request }, info) => {
  const name = `Live candidates ${info.project.name}`;
  const { project, canvas } = await liveCanvas(request, name, [node("a", "산장")]);
  await open(page, name, "Board");
  await page.locator('[data-item-id="a"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "이미지 작업" }).click();
  const view = page.getByRole("dialog", { name: "이미지 작업" });
  await expect(view).toBeVisible();
  const tiles = view.getByRole("navigation", { name: "시안" }).locator(".curation-tile");
  await expect(tiles).toHaveCount(0);
  await page.evaluate(() => { window.__samePage = true; });

  const set = `/api/projects/${project.id}/canvases/${canvas.id}/images/a`;
  expect((await request.post(`${set}/retrieval`, { data: await candidateUpload(90, 60) })).status()).toBe(200);
  await expect(tiles).toHaveCount(1);
  expect((await request.post(`${set}/retrieval`, { data: await candidateUpload(60, 90) })).status()).toBe(200);
  await expect(tiles).toHaveCount(2);
  expect(await page.evaluate(() => window.__samePage)).toBe(true);
  await view.locator(".curation-close").click();
  await expect(page.locator('[data-item-id="a"] .scene-image-status')).toHaveText("총 2장 · 시안 2 · 다듬기 0");
});

test("a write made while the event stream was down shows up once it reconnects", async ({ page, request }, info) => {
  const name = `Reconnect ${info.project.name}`;
  const { write } = await liveCanvas(request, name, [node("a", "한 장면")]);
  await page.route("**/events", (route) => route.abort());
  await open(page, name, "Board");
  await write((board) => ({ ...board, nodes: [...board.nodes, node("ai", "끊긴 동안 쓴 노드")] }));
  await page.waitForTimeout(500);
  await expect(page.locator('[data-item-id="ai"]')).toHaveCount(0);
  // EventSource retries on its own; the first successful connection checks the stored revision.
  await page.unroute("**/events");
  await expect(page.locator('[data-item-id="ai"]')).toContainText("끊긴 동안 쓴 노드", { timeout: 15_000 });
});

// The rest of the suite runs in Korean through the storageState in playwright.config.mjs; these start empty (FCV-049).
test("집중 편집 opens one node over the canvas to write and preview it, and Esc closes the @ list, then the mode (FCV-103)", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, "Focus edit " + info.project.name, boardV2({
    nodes: [
      node("script", "대본 1", { body: "## 시작\n첫 줄 @부두" }),
      node("dock", "부두 밤", { props: [{ key: "ref", value: "부두" }] }),
    ],
    layout: { script: { x: 40, y: 40, width: 300, height: 200 }, dock: { x: 420, y: 40 } },
  }));
  await open(page, fixture.project, fixture.canvas);
  // It opens from the toolbar of a node selected alone (FCV-104), never from the header; selecting never unfolds 선택 정보.
  await expect(tool(page, "집중 편집")).toHaveCount(0);
  const card = page.locator('[data-item-id="script"]');
  const focusTool = card.getByRole("button", { name: "집중 편집" });
  await card.click();
  await expect(panelOf(page)).toHaveCount(0);
  await focusTool.click();

  const view = page.getByRole("dialog", { name: "집중 편집" });
  await expect(button(page, "선택 정보 열기")).toHaveCount(0);
  const body = view.getByRole("textbox", { name: "노드 설명 (Markdown)" });
  await expect(body).toBeFocused();
  // Typed in the middle of the body, the caret stays where the typing is (FCV-086).
  await body.evaluate((field) => field.setSelectionRange(5, 5));
  await page.keyboard.type("\n둘째 줄 @부");
  const list = page.getByRole("listbox", { name: "참조 제안" });
  await expect(list.getByRole("option")).toHaveText(["@부두부두 밤"]);
  expect(await body.evaluate((field) => [field.value, field.selectionStart])).toEqual(["## 시작\n둘째 줄 @부\n첫 줄 @부두", 13]);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(view).toBeVisible();
  await view.getByRole("textbox", { name: "노드 제목" }).fill("대본 1 고침");

  await button(view, "미리보기").click();
  const preview = view.locator(".node-focus-preview");
  await expect(preview.getByRole("heading", { name: "시작" })).toBeVisible();
  await expect(preview.locator(".node-ref")).toHaveText(["@부", "@부두"]);
  // A double-click in the preview writes again from there.
  await preview.getByText("첫 줄").dblclick();
  await expect(body).toBeFocused();
  expect(await body.evaluate((field) => field.selectionStart)).toBeGreaterThanOrEqual(14);
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await expect(card.locator(".scene-title")).toHaveText("대본 1 고침");
  await expect(card.locator(".canvas-markdown")).toContainText("둘째 줄");
  await expect.poll(async () => (await fixture.stored()).nodes[0]).toMatchObject({ title: "대본 1 고침", body: "## 시작\n둘째 줄 @부\n첫 줄 @부두" });

  // A mention's 이동 in the preview opens the node it names in the mode, and 닫기 ends it.
  await card.click();
  await focusTool.click();
  await expect(view.getByRole("textbox", { name: "노드 제목" })).toHaveValue("대본 1 고침");
  await button(view, "미리보기").click();
  await preview.locator(".node-ref", { hasText: "@부두" }).click({ modifiers: ["ControlOrMeta"] });
  await expect(view.getByRole("textbox", { name: "노드 제목" })).toHaveValue("부두 밤");
  await button(view, "집중 편집 끝내기 (Esc)").click();
  await expect(view).toHaveCount(0);
  await expect(page.locator('[data-item-id="dock"]')).toHaveClass(/is-selected/);
});

test("clicking the empty canvas leaves no caret in the canvas controls and selects no card text (FCV-107)", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, "Caret " + info.project.name, boardV2({ nodes: [node("a", "한 장면")], layout: { a: { x: 40, y: 40 } } }));
  await open(page, fixture.project, fixture.canvas);
  const surface = await page.locator(".board-surface").boundingBox();
  const empty = [surface.x + surface.width - 260, surface.y + surface.height / 2];
  // Where the selection sits: Chromium put the caret in the zoom control's − after editing ended on the canvas.
  const selection = () => page.evaluate(() => {
    const current = getSelection();
    const anchor = current.anchorNode?.nodeType === 3 ? current.anchorNode.parentElement : current.anchorNode;
    return { text: String(current), inControls: Boolean(anchor?.closest?.(".board-zoom, .board-status")) };
  });
  await page.locator('[data-item-id="a"]').dblclick();
  await expect(page.getByRole("textbox", { name: "노드 제목" })).toBeFocused();
  await page.mouse.click(...empty);
  await expect(page.getByRole("textbox", { name: "노드 제목" })).toHaveCount(0);
  expect(await selection()).toEqual({ text: "", inControls: false });
  await page.mouse.dblclick(...empty);
  expect(await selection()).toEqual({ text: "", inControls: false });
  await page.locator(".board-zoom output").click();
  expect(await selection()).toEqual({ text: "", inControls: false });
  await expect(page.locator(".board-zoom output")).toHaveCSS("cursor", "default");
});

test("the save pill and the zoom control sit level in the bottom corners and fade while nothing is done (FCV-105)", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, "Corners " + info.project.name, boardV2({ nodes: [node("a", "한 장면")] }));
  await open(page, fixture.project, fixture.canvas);
  await expect(page.locator(".react-flow__attribution")).toHaveCount(0);
  await savedPill(page);
  const pill = page.locator(".board-status");
  const zoom = page.locator(".board-zoom");
  const [left, right, surface] = await Promise.all([pill.boundingBox(), zoom.boundingBox(), page.locator(".board-surface").boundingBox()]);
  expect(Math.abs(left.y + left.height - (right.y + right.height))).toBeLessThan(1);
  expect(Math.abs(left.height - right.height)).toBeLessThan(1);
  expect(Math.abs(left.x - surface.x - (surface.x + surface.width - right.x - right.width))).toBeLessThan(1);
  // Left alone, both fade; a move brings them back.
  await expect(pill).toHaveCSS("opacity", "0", { timeout: 8000 });
  await expect(zoom).toHaveCSS("opacity", "0");
  await page.mouse.move(300, 300);
  await page.mouse.move(320, 330);
  await expect(pill).toHaveCSS("opacity", "1");
  await expect(zoom).toHaveCSS("opacity", "1");
});

test("색 presets in Details colour a node's band and outline and a container's border, and 기본 clears them (FCV-106)", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, "Presets " + info.project.name, boardV2({
    nodes: [node("a", "한 장면"), node("b", "다음 장면")], containers: [container("box", "묶음", ["b"])],
    layout: { a: { x: 40, y: 40 }, box: { x: 400, y: 40 } },
  }));
  await open(page, fixture.project, fixture.canvas);
  await showDetails(page);
  const presets = page.getByRole("group", { name: "색" });
  await page.locator('[data-item-id="a"]').click();
  await expect(button(presets, "기본 색")).toHaveAttribute("aria-pressed", "true");
  await button(presets, "빨강").click();
  await expect(button(presets, "빨강")).toHaveAttribute("aria-pressed", "true");
  await page.locator('[data-item-id="box"] .container-title').click();
  await button(presets, "파랑").click();
  await expect.poll(async () => {
    const { layout } = await fixture.stored();
    return [layout.a.stroke, layout.box.stroke];
  }).toEqual(["#E5383B", "#2F7BE5"]);
  // Drawn when not selected, since a selection draws its own colour.
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-item-id="a"] .scene-band')).toHaveCSS("background-color", "rgb(229, 56, 59)");
  await expect(page.locator('[data-item-id="box"] .container-folder')).toHaveCSS("border-top-color", "rgb(47, 123, 229)");
  await page.locator('[data-item-id="a"]').click();
  await button(presets, "기본 색").click();
  await expect.poll(async () => (await fixture.stored()).layout.a.stroke).toBeUndefined();
});

// What 찾기 paints (FCV-109): each highlight's ranges as text, and the flow nodes it marks.
function findState(page) {
  return page.evaluate(() => ({
    all: [...(CSS.highlights.get("fc-find") ?? [])].map((range) => range.toString()),
    current: [...(CSS.highlights.get("fc-find-current") ?? [])].map((range) => range.toString()),
    marked: Object.fromEntries([...document.querySelectorAll(".react-flow__node[data-find]")].map((element) => [element.dataset.id, element.dataset.find])),
    finding: document.querySelector(".board-surface").hasAttribute("data-finding"),
  }));
}
const findField = (page) => page.getByRole("textbox", { name: "캔버스에서 찾을 내용" });

test("Ctrl+F swaps the sidebar for 찾기, which lists what the cards show in 흐름 order and paints it on the canvas (FCV-109)", async ({ page, request }, info) => {
  const fixture = await canvasWith(request, "Find " + info.project.name, boardV2({
    nodes: [
      node("harbor", "등대 항구", { type: "장면", props: [{ key: "분위기", value: "조용한 등불" }], body: "미라가 **등불** 부두를 걷는다.\n노인이 손을 흔든다." }),
      node("storm", "바다 폭풍", { body: "파도가 갑판을 덮친다.", memo: "여기서 등불이 떨어질까?" }),
      node("cabin", "오두막", { body: "- 심지 없는 등불\n- 편지" }),
      node("dawn", "새벽", { body: "안개가 걷힌다." }),
    ],
    containers: [container("act", "둘째 막", ["storm", "cabin"])],
    edges: [edge("e1", "harbor", "storm")],
    start: "harbor",
    layout: { harbor: { x: 0, y: 0 }, act: { x: 360, y: -40 }, dawn: { x: 1100, y: 0 } },
  }));
  await open(page, fixture.project, fixture.canvas);
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findField(page)).toBeFocused();
  await expect(page.getByRole("navigation", { name: "캔버스" })).toBeHidden();
  await expect(page.getByText("제목, 유형, 속성, 본문, 메모에서 찾습니다.")).toBeVisible();

  await page.keyboard.type("등불");
  const list = page.getByRole("list", { name: "찾은 곳" });
  await expect(list.locator(".find-title")).toHaveText(["등대 항구", "바다 폭풍", "오두막"]);
  await expect(list.locator(".find-hit-count")).toHaveText(["2", "1", "1"]);
  await expect(page.getByText("3곳에서 찾음")).toBeVisible();
  // A body line reads as the card shows it, without its Markdown marks.
  await expect(list.locator(".find-row").nth(1)).toHaveText("본문미라가 등불 부두를 걷는다.");
  // A closed memo is listed but not drawn, so not painted; what holds nothing fades.
  await expect.poll(() => findState(page)).toEqual({
    all: ["등불", "등불", "등불"], current: [], finding: true, marked: { harbor: "hit", storm: "hit", cabin: "hit" },
  });
  await expect(page.locator('.react-flow__node[data-id="dawn"]')).toHaveCSS("opacity", "0.3");

  await page.keyboard.press("Enter");
  await expect(page.locator(".find-count")).toHaveText("1 / 3");
  await expect(page.locator('[data-item-id="harbor"]')).toHaveClass(/is-selected/);
  await expect.poll(async () => (await findState(page)).current).toEqual(["등불", "등불"]);
  // Going to a match in a memo opens the memo, where it is painted.
  await page.keyboard.press("Enter");
  await expect(page.locator(".find-count")).toHaveText("2 / 3");
  await expect(page.locator('[data-item-id="storm"] .node-memo-text')).toBeVisible();
  await expect.poll(async () => (await findState(page)).current).toEqual(["등불"]);
  await expect.poll(async () => (await findState(page)).marked.storm).toBe("current");
  await page.keyboard.press("Shift+Enter");
  await expect(page.locator(".find-count")).toHaveText("1 / 3");
  await list.locator(".find-hit").nth(2).click();
  await expect(page.locator(".find-count")).toHaveText("3 / 3");

  await findField(page).fill("없는 말");
  await expect(page.getByText("이 캔버스에는 없습니다.")).toBeVisible();
  await expect.poll(() => findState(page)).toEqual({ all: [], current: [], finding: false, marked: {} });
  await findField(page).fill("등불");
  await page.keyboard.press("Escape");
  await expect(findField(page)).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "캔버스" })).toBeVisible();
  await expect.poll(() => findState(page)).toEqual({ all: [], current: [], finding: false, marked: {} });
  // Opening again keeps the query, selected.
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findField(page)).toHaveValue("등불");
  expect(await findField(page).evaluate((field) => [field.selectionStart, field.selectionEnd])).toEqual([0, 2]);
});

test("찾기 opens from a card being written and from 집중 편집, goes to the match in a long body, and a sidebar it opened folds back (FCV-109)", async ({ page, request }, info) => {
  const long = [...Array.from({ length: 30 }, (_, index) => `줄 ${index + 1}`), "끝에 숨은 등불"].join("\n");
  const fixture = await canvasWith(request, "Find modes " + info.project.name, boardV2({
    nodes: [node("lamp", "등대", { body: "등불 하나" }), node("pier", "부두", { body: long })],
    layout: { lamp: { x: 40, y: 40 }, pier: { x: 400, y: 40, width: 240, height: 160 } },
  }));
  await open(page, fixture.project, fixture.canvas);
  await button(page, "사이드바 접기").click();

  // From a card being written: the field keeps its text unpainted (no browser paints inside a field), but the card
  // is marked, and going to it ends the writing so its text is drawn and painted.
  await page.locator('[data-item-id="lamp"] .scene-title').dblclick();
  await expect(page.getByRole("textbox", { name: "노드 설명 (Markdown)" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findField(page)).toBeFocused();
  await page.keyboard.type("등불");
  await expect(page.getByRole("textbox", { name: "노드 설명 (Markdown)" })).toBeVisible();
  await expect.poll(() => findState(page)).toEqual({ all: ["등불"], current: [], finding: true, marked: { lamp: "hit", pier: "hit" } });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "노드 설명 (Markdown)" })).toHaveCount(0);
  await expect.poll(async () => (await findState(page)).current).toEqual(["등불"]);
  // A match far down a body that scrolls is brought into view.
  const body = page.locator('[data-item-id="pier"] .canvas-markdown');
  expect(await body.evaluate((box) => box.scrollTop)).toBe(0);
  await page.keyboard.press("Enter");
  await expect.poll(() => body.evaluate((box) => box.scrollTop)).toBeGreaterThan(0);
  const shown = await page.evaluate(() => {
    const range = [...CSS.highlights.get("fc-find-current")][0];
    const place = range.getBoundingClientRect();
    const box = document.querySelector('[data-item-id="pier"] .canvas-markdown').getBoundingClientRect();
    return place.top >= box.top && place.bottom <= box.bottom;
  });
  expect(shown).toBe(true);
  await page.keyboard.press("Escape");
  await expect(findField(page)).toHaveCount(0);
  await expect(button(page, "사이드바 열기")).toBeVisible();

  // From 집중 편집: going to what was found leaves it for the canvas, zoomed in enough to read.
  const zoom = async () => parseInt(await page.locator(".board-zoom output").textContent());
  // Each step zooms from where the last one's animation ended.
  for (let step = 0; step < 10 && await zoom() >= 50; step += 1) {
    await button(page, "축소").click();
    await page.waitForTimeout(200);
  }
  expect(await zoom()).toBeLessThan(50);
  await page.locator('[data-item-id="pier"]').click();
  await page.locator('[data-item-id="pier"]').getByRole("button", { name: "집중 편집" }).click();
  const view = page.getByRole("dialog", { name: "집중 편집" });
  await expect(view.getByRole("textbox", { name: "노드 설명 (Markdown)" })).toBeFocused();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findField(page)).toBeFocused();
  await expect(findField(page)).toHaveValue("등불");
  await expect(view).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(view).toHaveCount(0);
  await expect(page.locator('[data-item-id="lamp"]')).toHaveClass(/is-selected/);
  await expect.poll(zoom).toBeGreaterThanOrEqual(60);
});

test("찾기 keeps its query and field through an outside write, paints nothing anew on a zoom, and leaves no text selected on the canvas (FCV-109)", async ({ page, request }, info) => {
  const name = "Find live " + info.project.name;
  const { write } = await liveCanvas(request, name, [node("a", "등불 하나"), node("b", "어둠")]);
  await open(page, name, "Board");
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("등불");
  await expect.poll(() => findState(page)).toEqual({ all: ["등불"], current: [], finding: true, marked: { a: "hit" } });
  // The zoom percent is text on the canvas page too, but only what the cards draw paints again.
  await page.evaluate(() => { window.foundBefore = CSS.highlights.get("fc-find"); });
  await button(page, "확대").click();
  await button(page, "축소").click();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => CSS.highlights.get("fc-find") === window.foundBefore)).toBe(true);

  await findField(page).click();
  await write((board) => ({ ...board, nodes: board.nodes.map((item) => item.id === "b" ? { ...item, title: "등불 둘" } : item) }));
  await expect(page.getByRole("list", { name: "찾은 곳" }).locator(".find-title")).toHaveText(["등불 하나", "등불 둘"]);
  await expect(findField(page)).toBeFocused();
  await expect(findField(page)).toHaveValue("등불");
  await expect.poll(() => findState(page)).toEqual({ all: ["등불", "등불"], current: [], finding: true, marked: { a: "hit", b: "hit" } });

  // A found card's text is selectable while finding, for WebKit to paint it; the canvas still selects none (FCV-107).
  const surface = await page.locator(".board-surface").boundingBox();
  const empty = [surface.x + surface.width - 260, surface.y + surface.height - 120];
  const selected = () => page.evaluate(() => String(getSelection()));
  await page.locator('[data-item-id="a"] .scene-title').dblclick();
  await expect(page.getByRole("textbox", { name: "노드 제목" })).toBeFocused();
  await page.mouse.click(...empty);
  await expect(page.getByRole("textbox", { name: "노드 제목" })).toHaveCount(0);
  expect(await selected()).toBe("");
  await page.mouse.dblclick(...empty);
  expect(await selected()).toBe("");

  // Folding the sidebar ends 찾기, so nothing stays faded.
  await button(page, "사이드바 접기").click();
  await expect.poll(() => findState(page)).toEqual({ all: [], current: [], finding: false, marked: {} });
});

test.describe("interface language", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("a fresh browser gets the English interface", async ({ page, request }, info) => {
    const name = `English default ${info.project.name}`;
    await canvasWith(request, name, boardV2({ nodes: [node("a", "")] }));
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    await expect(button(page, "Create example project")).toBeVisible();
    await expect(button(page, "Import project backup")).toBeVisible();

    await button(page, name).click();
    await button(page.getByRole("navigation", { name: "Canvases" }), "Board").click();
    await expect(tool(page, "Export")).toBeVisible();
    await expect(page.locator('[data-item-id="a"] .scene-title')).toHaveText("Untitled node");
    await expect(page.getByRole("heading", { name: "Flow", exact: true })).toBeVisible();
    await expect(page.locator(".board-status > span")).toHaveText("Saved");
  });

  test("choosing 한국어 in the settings reloads into Korean, which stays, and English goes back", async ({ page }) => {
    await page.goto("/");
    await button(page, "Open settings").click();
    await page.getByRole("dialog", { name: "Settings" }).getByRole("radio", { name: "한국어" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "ko");
    await expect(page.getByRole("heading", { name: "프로젝트", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "ko");
    await expect(button(page, "예시 프로젝트 만들기")).toBeVisible();

    await button(page, "설정 열기").click();
    await page.getByRole("dialog", { name: "설정" }).getByRole("radio", { name: "English" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(button(page, "Create example project")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  });
});
