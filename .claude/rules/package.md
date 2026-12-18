---
paths:
  - "bin/fronycanvas.mjs"
  - "backend/index.mjs"
  - "package.json"
  - "vite.config.mjs"
  - "server.json"
  - "glama.json"
  - ".github/workflows/ci.yml"
  - ".github/workflows/release.yml"
  - "test/package-smoke.mjs"
  - "test/local-mode.test.mjs"
  - "THIRD_PARTY_NOTICES.md"
---
# npm package and local mode
- npm package (FCV-093): `release.yml` publishes through npm trusted publishing (`id-token: write`, no token), which the owner sets up for `fronycanvas` on npmjs.com; never add an npm token to the repo. `mcpName` in `package.json` must equal `server.json`'s `name`, which the MCP Registry checks; the Registry, Glama and awesome-mcp-servers listings belong to the FronyClaude session.
- `files` in `package.json` whitelists what npm ships (`bin/`, `backend/`, `shared/`, `dist/`, the notices) and `test/package-smoke.mjs` packs, asserts that list, installs the tarball into an empty folder and runs it; CI's `package` job runs it on Node 20.19.0, the `engines` floor, so raise both together. Frontend packages are devDependencies, bundled into `dist/` with their licenses in `dist/.vite/license.md` (Vite `build.license`); anything `backend/` or `bin/` imports must be a dependency.
- Local mode (FCV-092): `bin/fronycanvas.mjs` starts `backend/index.mjs` as a child with an IPC channel and `FRONYCANVAS_LOCAL=1`, host `127.0.0.1`, `FRONYCANVAS_PORT` (default 8690) and data and logs under `%LOCALAPPDATA%\Frony\FronyCanvas` or `~/.Frony/FronyCanvas`; the child reports `{ listening }` and stops when the channel closes. The hosted start (compose, `Dockerfile`, tests) never sets the switch and keeps the `./data` fallback. The server finds `dist/` beside `backend/`, never by the working directory.
- `fronycanvas stdio` never opens the data itself: it finds the local server through `GET /api/about` (`local: true`) and posts each stdin line to `/mcp`, starting the server when none answers and again when it goes away, because locks, read revisions and the tab's live updates live in one process. Its stdout carries JSON-RPC only; the server's log goes to the log folder.
