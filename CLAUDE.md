# CLAUDE.md
FronyCanvas: a story-planning canvas of nodes (title, Markdown body, image), list-like containers of nodes and edges, each with a type and key-value props, playable as story branches and meant to be read and edited by AI; one person, no accounts or collaboration. Stack: Node 24 ESM, Docker Compose; `backend/` is the Express 5 API, `frontend/` the React 18 + @xyflow/react app built by Vite, and `shared/` the board format and graph helpers both use.
## Commands
- `npm ci`; `npm test` (unit and API); `npm run build && npm run test:e2e` (e2e serves `dist/`, so build first; once per machine: `npx playwright install chromium webkit`)
- `./start-mac.sh [stop|status|logs]` (Windows: `start-windows.bat`) with Docker Desktop running → http://127.0.0.1:5000
- Develop and check changes on the dev instance at http://127.0.0.1:5001: `FRONYCANVAS_PORT=5001 FRONYCANVAS_DATA_DIR=../fronycanvas-dev-data docker compose -p fronycanvas-dev up --build --wait` (`ps`, `down`); 5000 is the owner's own instance
- Ship: merge to `main`; CI (`.github/workflows/ci.yml`) runs unit, e2e, the Compose check and a Docker smoke test. Nothing is deployed.
## Rules
- `data/` is the owner's personal content, bind-mounted at `/data`: never commit, publish, rewrite or delete it, and stopping containers must keep it.
- Never point a test server, preview or smoke container at `data/`: give it a temp directory through `FRONYCANVAS_DATA_DIR`, because the server falls back to `./data` when that is unset (FCV-001).
## FronyBoard
This project is tracked by FronyBoard (project key: FCV); manage tasks through its MCP tools. Tags: `frontend` / `backend` / `infra` / `docs`, plus `design` or `test`.
