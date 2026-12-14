---
paths:
  - "compose.yaml"
  - "Dockerfile"
  - "start-mac.sh"
  - "start-windows.bat"
  - ".github/workflows/ci.yml"
  - "playwright.config.mjs"
  - "server/index.mjs"
  - "test/browser-server.mjs"
  - "test/server.test.mjs"
---
# Configuration, containers and CI
- Settings: `FRONYCANVAS_DATA_DIR`, `FRONYCANVAS_HOST`, `FRONYCANVAS_PORT` (Compose host port), `FRONYCANVAS_CHROMIUM_CHANNEL` (Playwright) and `PORT`; each `MYCANVAS_*` name stays a fallback when the new one is unset (FCV-001).
- The host port binds to `127.0.0.1` only and CI asserts it — the app has no authentication or TLS.
- The Compose service `fronycanvas` is named in both start scripts and in CI's `config.services.fronycanvas`; rename them together.
- `src/` imports `server/board.mjs`, which the Dockerfile build stage copies by itself; any other `server/` file imported from `src/` needs its own COPY there.
- `start-windows.bat` must stay CRLF (`.gitattributes`) and has not been run on a Windows machine yet.
