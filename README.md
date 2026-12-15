# FronyCanvas

A local-first visual workspace for story planning. Write each scene as a card with a title, a Markdown body and an optional image, connect the cards into branches, then play the story.

[한국어 안내](docs/README.ko.md) · [Contributing](CONTRIBUTING.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## Start

Install and start Docker Desktop, then clone this repository and run one of the following commands from its directory.

**macOS**

```sh
./start-mac.sh
```

**Windows PowerShell**

```powershell
.\start-windows.bat
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000). Use `stop`, `status`, or `logs` as an argument to the same script. On Windows Command Prompt, run `start-windows.bat` without the `.\` prefix. The Windows launcher requires Docker Desktop with the Compose plugin. Its current implementation has not yet been verified on a Windows machine.

The app is an early beta. It is intended for a single person running it locally. There is no account, hosted service, or real-time collaboration. The published port binds to loopback only.

## Make a board

Create a project and add a canvas. Right-click an empty area and choose **노드 만들기** to add a node there, or **컨테이너 만들기** to add a container; an empty canvas also shows a **노드 만들기** button. Drag nodes into a container to stack them in order, or select several and choose **컨테이너로 묶기**. Drag from a handle to another node or container to connect them. Nodes, containers and connections each take a title (typed in the 선택 정보 header), a type and key-value properties in the inspector, and a node can be marked 시작 노드 or 끝 노드. To give a node an image, drop an image file onto it; to collect and compare candidates, choose **이미지 고르기** from its menu (see below). While a node is being edited, **높이 맞춤** sizes it to its whole content; a click on the empty canvas or Esc ends editing. Text, shapes and images in older boards or Excalidraw imports open as nodes in the same place, and their annotation links as undirected connections; pen strokes and Excalidraw lines are left out.

Double-click a card to edit its title and body on the canvas. Selecting a node, container or connection opens its details on the right: title, type, properties, start and end, image, font, size, alignment and colors. The left sidebar stays for navigation: the project, its canvases and a 흐름 outline of the open canvas. Right-click an element for actions, or use Backspace when focus is outside an editor. The settings button beside the canvas title offers system, light, and dark themes.

The current interface uses Korean labels. Canvas text and Markdown can be written in other languages.

## Files and recovery

Projects and their canvases live in the repository's `data/projects/` directory. Each project has a `description.md`, canvas metadata, and board data. The default Docker Compose bind mount maps this directory into the container. The directory is ignored by Git and Docker build context; do not commit personal content.

Boards save automatically after content changes; panning and zooming alone save nothing. An open tab reloads changes written elsewhere (another tab, an AI or another tool) as soon as you are not typing or saving. If you were mid-edit, your next save reports the conflict so your version can be saved as a new canvas. Each canvas's ⋯ menu opens **변경 이력** (edit history), which lists earlier versions kept on this computer only and restores any of them; backups leave this history out. Use the project backup action to download the project as a `.fronycanvas-project.zip` archive with its boards, preserved Excalidraw originals, image files, image metadata and image candidates. Older `.json` project backups still restore. Restoring a backup creates a new project. For a filesystem backup, stop the app and copy the whole `data/` directory.

Canvas exports include PNG, SVG, and the editable `.fronycanvas.json` format. Existing `.excalidraw` files can be imported; supported objects are converted and the original is retained. Some Excalidraw styling and objects do not have an exact equivalent. The canvas menu provides the original file when one is available.

FronyCanvas was previously named MyCanvas. Boards, project backups, and `.mycanvas.json` files from that version still open, and `MYCANVAS_*` environment variables are still read when the matching `FRONYCANVAS_*` variable is unset.

Ordinary board requests are limited to 48 MiB; zip project backups import up to 1 GiB and older JSON backups up to 96 MiB. Very large images or projects may need smaller files. Use the project's export and backup features before moving to a different computer or removing application data.

## 이미지 후보 넣기 (API)

Each scene card can collect image candidates: up to 20 **Retrieval** images, up to 2 of them picked (찜), and up to 5 **Refine** images per pick. Choose **이미지 고르기** from a card's menu (or double-click its image) to compare them and pick the **최종** image, which becomes the card's image. FronyCanvas makes no images itself; outside tools add them over the local API. `<p>` and `<c>` are the project and canvas ids from the app's URLs or from `GET /api/projects`, and `<node>` is the card's id in the saved board.

Upload an image and add it to Retrieval in one call, with what made it in `generation` (known keys only: `model`, `provider`, `tool`, `toolVersion`, `createdAt`, `prompt`, `negativePrompt`, `seed`, `size`, `quality`, `style`, `upscale`, `references`) and anything else in `extra`:

```sh
curl -X POST http://127.0.0.1:5000/api/projects/<p>/canvases/<c>/images/<node>/retrieval \
  -H 'Content-Type: application/json' \
  -d '{"data": "iVBORw0KGgo...", "mimeType": "image/png", "name": "cabin-01.png",
       "generation": {"model": "gpt-image-1", "provider": "OpenAI", "tool": "Codex CLI", "toolVersion": "0.171.0",
                      "createdAt": "2026-12-14T09:30:00Z", "prompt": "눈 덮인 산장, 창가의 불빛", "seed": 48213,
                      "size": "1536x1024", "quality": "high", "style": "watercolor"},
       "extra": {"batch": 1}}'
```

`data` is the image file as base64 (PNG, JPEG, WebP or GIF, up to 32 MiB). An image already in the project can be added by id instead: `-d '{"file": "<sha256>"}'`. Every call answers `{ "set": …, "meta": { "<sha256>": … } }`.

Pick a Retrieval image, then add a refined version of it:

```sh
curl -X PUT http://127.0.0.1:5000/api/projects/<p>/canvases/<c>/images/<node>/retrieval/<sha256>/picked \
  -H 'Content-Type: application/json' -d '{"picked": true}'

curl -X POST http://127.0.0.1:5000/api/projects/<p>/canvases/<c>/images/<node>/refine/<picked sha256> \
  -H 'Content-Type: application/json' \
  -d '{"data": "iVBORw0KGgo...", "mimeType": "image/png",
       "generation": {"model": "gpt-image-1", "upscale": 2, "references": ["<picked sha256>"]}}'
```

`GET …/images/<node>` reads the set, `DELETE …/retrieval/<sha256>` and `DELETE …/refine/<parent>/<sha256>` take an image out of it (the stored file stays). An error answers `{ "code": …, "message": … }`: `retrieval_full`, `picks_full`, `refine_full`, `not_picked`, `has_refines` (take the Refine images out first), `duplicate`, `unknown_file`, `file_not_found` or `node_not_found` (save the canvas first).

## AI 연결 (MCP)

The backend can also serve an MCP server, so Claude (claude.ai on the web and phone, or Claude Code) reads and edits boards: list projects, read a canvas, make many changes in one revision-checked edit, look at image candidates, pick one and set the final image, and restore earlier versions. Uploading images, editing a project's description and deleting projects or canvases are not offered over MCP.

It is off unless `FRONYCANVAS_MCP_PORT` is set, and it listens on its own port (default host `127.0.0.1`, `FRONYCANVAS_MCP_HOST` to change it), serving only `/mcp` and `/.well-known/oauth-protected-resource/mcp`. Every request needs `Authorization: Bearer <token>`; FronyAuth decides whether the token (an OAuth token or a `frony_` key) is valid. With the port set, all of these are required, and the server refuses to start without them:

- `FRONY_AUTH_URL`: FronyAuth's base URL, which the server calls at `/introspect`
- `FRONY_SERVICE_KEY`: FronyCanvas's own key for calling FronyAuth
- `FRONY_AUTH_ISSUER`: the authorization server clients are sent to, with no trailing slash
- `FRONYCANVAS_MCP_RESOURCE`: the public URL of the MCP endpoint, ending in `/mcp`

Keep the values in the deployment's env file, never in the repository. To try it locally, run the mock introspection server in `test/` and point the backend at it:

```sh
node test/mock-introspect.mjs 5533
FRONYCANVAS_DATA_DIR=/tmp/fronycanvas-mcp PORT=5531 FRONYCANVAS_MCP_PORT=5532 \
  FRONY_AUTH_URL=http://127.0.0.1:5533 FRONY_SERVICE_KEY=frony_mock_service \
  FRONY_AUTH_ISSUER=http://127.0.0.1:5533 FRONYCANVAS_MCP_RESOURCE=http://127.0.0.1:5532/mcp \
  node backend/index.mjs
claude mcp add --transport http fronycanvas http://127.0.0.1:5532/mcp --header "Authorization: Bearer frony_mock_api_key"
```

The mock accepts `frony_mock_api_key` and `fbat_mock_oauth_token`. The default Compose file publishes no MCP port.

### Home-server deployment

`compose.prod.yaml` runs the app with the MCP listener on. Build it from a release tag checkout:

```sh
docker compose -f compose.prod.yaml -p fronycanvas-prod up -d --build --wait
```

It reads `FRONY_AUTH_URL` and `FRONY_SERVICE_KEY` from the server's env file (`FRONYCANVAS_ENV_FILE`, default `/srv/fronycanvas-prod/.env`) and keeps data in `FRONYCANVAS_DATA_DIR` (default `/srv/fronycanvas-prod/data`). The UI is published on `FRONYCANVAS_UI_PORT` (default 8690) and MCP on `FRONYCANVAS_MCP_PUBLISHED_PORT` (default 8691), both bound to `127.0.0.1` unless `FRONYCANVAS_UI_BIND` or `FRONYCANVAS_MCP_BIND` widen them. The UI has no authentication, so it should only be reachable on a private network; only `/mcp` and its metadata path belong on the public tunnel. The UI answers only to loopback host names; to open it by a private-network name or address, list each `name:port` exactly as the browser shows it in `FRONYCANVAS_ALLOWED_HOSTS` (comma-separated) in the same env file. Never list the public tunnel's name.

## Develop and test

Use Node.js 24 and npm.

```sh
npm ci
npm test
npm run build
npx playwright install --with-deps chromium webkit
npm run test:e2e
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for isolated development and verification. For a second local instance, set `FRONYCANVAS_PORT=5001` and use a separate checkout and data directory.

The repository's existing [LICENSE](LICENSE) retains the upstream Excalidraw MIT notice. Bundled fonts and other components have their own attribution and license details in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
