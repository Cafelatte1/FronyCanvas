---
paths:
  - "server/board.mjs"
  - "server/index.mjs"
  - "src/board-clipboard.js"
  - "src/board-export.js"
  - "src/board-import.js"
  - "src/project-files.js"
  - "src/main.jsx"
  - "test/server.test.mjs"
  - "test/board-clipboard.test.mjs"
  - "test/e2e/workspace.spec.mjs"
---
# Board, backup and clipboard formats
- `validateBoard` in `server/board.mjs` is the one gate for saves, canvas imports, backup restores and clipboard pastes; it returns the board with `type: "fronycanvas-board"`.
- Readers keep accepting the names from before the rename (`mycanvas-board`, `mycanvas-project`, the `MyCanvas selection v1` clipboard prefix, `.mycanvas.json` file names, the `mycanvas-theme` key); writers emit only the FronyCanvas names — the owner's `data/` and old exports still carry them (FCV-001).
- `GET /api/projects/:id/canvases/:canvasId` returns `board.json` (or a legacy `drawing.excalidraw`) exactly as stored, so the client can receive either board id until the next save.
- A downloaded project backup must re-import through `POST /api/projects/import` as the same JSON: backups stay within the 96 MiB import limit and boards within the 48 MiB save limit.
- Tests keep fixtures in the old names to prove they still load; do not convert them.
