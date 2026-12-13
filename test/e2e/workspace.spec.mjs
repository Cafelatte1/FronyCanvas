import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const tool = (page, name) => button(page.getByRole("toolbar"), name);

async function open(page, project, canvas) {
  await page.goto("/");
  await button(page, project).click();
  await button(page, canvas).click();
  await page.getByRole("toolbar").waitFor();
}

async function addText(page, text, x) {
  await tool(page, "텍스트").click();
  await page.locator(".board-placement").click({ position: { x, y: 140 } });
  await page.locator("#sidebar-component textarea").fill(text);
}

test("a stale tab keeps its own edits without replacing the original", async ({ page, context, request }, testInfo) => {
  const name = `Concurrent save ${testInfo.project.name}`;
  const created = await request.post("/api/projects", { data: { name } });
  const project = await created.json();
  const base = `/api/projects/${project.id}`;
  const boardResponse = await request.post(base + "/canvases", { data: { name: "Shared canvas" } });
  const canvas = await boardResponse.json();
  const canvasPath = base + "/canvases/" + canvas.id;
  const other = await context.newPage();
  await open(page, name, canvas.name);
  await open(other, name, canvas.name);

  await addText(page, "first tab", 100);
  await expect.poll(async () => (await (await request.get(canvasPath)).json()).items.some(i => i.text === "first tab")).toBe(true);
  await addText(other, "second tab", 260);
  await expect(other.getByText(/다른 탭에서 먼저 저장/)).toBeVisible();
  await button(other, "복구본으로 저장").click();
  await expect(other.getByRole("heading", { name: "Shared canvas (복구본)" })).toBeVisible();
  const copy = (await (await request.get(base)).json()).canvases.find(c => c.name.includes("복구본"));
  expect(copy.id).not.toBe(canvas.id);
  const getTexts = async (path) => (await (await request.get(path)).json()).items.map(i => i.text);
  expect(await getTexts(canvasPath)).toEqual(["first tab"]);
  expect(await getTexts(base + "/canvases/" + copy.id)).toEqual(["second tab"]);
});

test("onboarding, branching preview, whole-project recovery and trash", async ({ page }, info) => {
  page.on("dialog", dialog => dialog.accept());
  await page.goto("/");
  await button(page, "예시 프로젝트 만들기").click();
  const path = page.locator("#sidebar-project");
  await button(path, "이름 변경").click();
  const name = "백업 검증 " + info.project.name;
  await page.getByLabel("프로젝트 이름", { exact: true }).fill(name);
  await button(path, "저장").click();
  await expect(path.getByRole("heading", { name })).toBeVisible();

  await button(page, "이야기 흐름").click();
  await tool(page, "스토리 재생").click();
  const preview = page.getByRole("dialog", { name: "이야기 미리보기" });
  await expect(preview.getByRole("heading", { name: "낯선 편지" })).toBeVisible();
  await button(preview, "열어 본다").click();
  await expect(preview.getByRole("heading", { name: "편지를 읽는다" })).toBeVisible();
  await button(preview, "닫기").click();

  await button(page, "이야기 흐름 휴지통으로 이동").click();
  await button(page, "캔버스 휴지통").click();
  await button(page.locator(".sidebar-project .trash-list"), "복원").click();
  await expect(button(page, "이야기 흐름")).toBeVisible();

  const backup = page.waitForEvent("download");
  await button(page, "프로젝트 백업").click();
  const file = await backup;
  expect(file.suggestedFilename()).toMatch(/\.mycanvas-project\.json$/);
  const raw = await readFile(await file.path());
  expect(JSON.parse(raw).canvases[0].board.links).toHaveLength(2);

  await button(page, "프로젝트 휴지통으로 이동").click();
  await button(page, "프로젝트 휴지통").click();
  await button(page.locator(".home .trash-row").filter({ hasText: name }), "복원").click();
  await expect(button(page, name)).toBeVisible();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    button(page, "프로젝트 백업 가져오기").click(),
  ]);
  await chooser.setFiles({
    name: "restore.mycanvas-project.json", mimeType: "application/json", buffer: raw,
  });
  await expect(path.getByRole("heading", { name: name + " (복원본)" })).toBeVisible();
  await expect(button(page, "이야기 흐름")).toBeVisible();
  await button(page, "이야기 흐름").click();
  await expect(page.locator(".type-scene")).toHaveCount(3);
});

test("dark outlines are readable, rounded, and exported in the artwork ink", async ({ page, request }, testInfo) => {
  const name = `Rounded test ${testInfo.project.name}`;
  const created = await (await request.post("/api/projects", { data: { name } })).json();
  const preview = {
    type: "mycanvas-board", version: 1, files: {}, links: [], startSceneId: null,
    viewport: { x: 0, y: 0, zoom: 1 },
    items: [{ id: "rect", type: "rect", x: 120, y: 130, width: 420, height: 220, stroke: "#101010", roughness: 0 }],
  };
  await request.post(`/api/projects/${created.id}/canvases`, { data: { name: "Rounded shape", board: preview } });
  await open(page, name, "Rounded shape");
  await button(page, "설정 열기").click();
  const settings = page.getByRole("dialog", { name: "설정" });
  await settings.getByRole("radio", { name: "다크 모드" }).check();
  await button(settings, "설정 닫기").click();
  const path = page.locator(".type-rect svg path").first();
  await expect(path).toHaveAttribute("stroke", "#ebe2f3");
  await expect(path).toHaveAttribute("d", /^M33 1.*C/);
  const exported = page.waitForEvent("download");
  await tool(page, "내보내기").click();
  await button(page, "SVG 이미지").click();
  const file = await exported;
  expect(await readFile(await file.path(), "utf8")).toContain('stroke="#101010"');
});
