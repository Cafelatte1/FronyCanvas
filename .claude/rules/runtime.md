---
paths:
  - "compose.yaml"
  - "Dockerfile"
  - "start-mac.sh"
  - "start-windows.bat"
  - ".github/workflows/ci.yml"
  - "playwright.config.mjs"
  - "vite.config.mjs"
  - "backend/index.mjs"
  - "compose.prod.yaml"
  - "test/browser-server.mjs"
  - "test/server.test.mjs"
---
# Configuration, containers and CI
- Settings: `FRONYCANVAS_DATA_DIR`, `FRONYCANVAS_HOST`, `FRONYCANVAS_PORT` (Compose host port), `FRONYCANVAS_CHROMIUM_CHANNEL` (Playwright) and `PORT`, plus the MCP listener's `FRONYCANVAS_MCP_*` and `FRONY_AUTH_*`/`FRONY_SERVICE_KEY` (see `mcp.md`); each `MYCANVAS_*` name stays a fallback when the new one is unset (FCV-001).
- The host port binds to `127.0.0.1` only and CI asserts it — the app has no authentication or TLS. `compose.prod.yaml` defaults both its ports to `127.0.0.1` too; only the server's own settings widen them, the UI to the private network only, and only `/mcp` goes public (FCV-022).
- The Compose service `fronycanvas` is named in both start scripts and in CI's `config.services.fronycanvas`; rename them together.
- `frontend/` imports `shared/`, which the Dockerfile build stage copies beside `frontend/` (and the runtime stage beside `backend/`); code the frontend imports from anywhere else needs its own COPY in the build stage.
- `start-windows.bat` must stay CRLF (`.gitattributes`) and has not been run on a Windows machine yet.
