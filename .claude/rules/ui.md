---
paths:
  - "src/**/*.jsx"
  - "test/e2e/**/*.mjs"
---
# Interface
- Labels are Korean, and e2e tests find controls by those accessible names (스토리 재생, 캔버스 파일 가져오기): changing a label or `aria-label` means updating `test/e2e/workspace.spec.mjs`.
- Check visible editing, save, restore and export changes in both Chromium and WebKit; the e2e config runs both.
