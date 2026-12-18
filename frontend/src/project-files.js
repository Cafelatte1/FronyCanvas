import { t } from "./i18n.js";

// The onboarding example in Korean and English (FCV-102), shared with the server that seeds a fresh install.
export { exampleProject, exampleProjectEnglish } from "../../shared/example-projects.mjs";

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
