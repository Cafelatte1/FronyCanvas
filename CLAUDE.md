# CLAUDE.md
FronyCanvas: a local-first story-planning canvas (scene cards, shapes, text, images, pen strokes, playable story branches) that one person runs on their own machine; no accounts, hosting or collaboration. Stack: Node 24 ESM, Express 5 API in `server/`, React 18 + @xyflow/react built by Vite in `src/`, Docker Compose.
## Commands
- `npm ci`; `npm test` (unit and API); `npm run build && npm run test:e2e` (e2e serves `dist/`, so build first; once per machine: `npx playwright install chromium webkit`)
- `./start-mac.sh [stop|status|logs]` (Windows: `start-windows.bat`) with Docker Desktop running → http://127.0.0.1:5000
- Second instance, from a separate checkout: `FRONYCANVAS_PORT=5001 docker compose -p fronycanvas-preview up --build --wait` (`ps`, `down`)
- Ship: merge to `main`; CI (`.github/workflows/ci.yml`) runs unit, e2e, the Compose check and a Docker smoke test. Nothing is deployed.
## Rules
- `data/` is the owner's personal content, bind-mounted at `/data`: never commit, publish, rewrite or delete it, and stopping containers must keep it.
- Never point a test server, preview or smoke container at `data/`: give it a temp directory through `FRONYCANVAS_DATA_DIR`, because the server falls back to `./data` when that is unset (FCV-001).
## FronyBoard
This project is tracked by FronyBoard (project key: FCV); manage tasks through its MCP tools. Tags: `frontend` / `backend` / `infra` / `docs`, plus `design` or `test`.
