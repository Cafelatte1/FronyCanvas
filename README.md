# FronyCanvas

A story-planning canvas that you and an AI edit together. Every story is built from just three pieces, on purpose: **nodes**, each a scene with a title, a Markdown body and an image; **containers** that group nodes; and **connections** (edges) that branch them. That is few enough to arrange by hand and simple enough for Claude to read and change the same canvas while you work on it.

![Connecting scenes, grouping two of them in a container, then Claude adding the next three scenes over MCP while the canvas is open](docs/demo.gif)

<sub>Two branches drawn by hand, grouped into a container, then Claude adds the next three scenes over MCP and they appear in the open tab.</sub>

FronyCanvas is local-first and made for one person: it runs on your own computer or server, with no accounts and no hosted service.

[Contributing](CONTRIBUTING.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## Quick start

With Node.js 20.19 or later:

```sh
npx fronycanvas
```

It opens FronyCanvas in your browser at [http://127.0.0.1:8690](http://127.0.0.1:8690) and keeps your projects in `~/.Frony/FronyCanvas/data` (`%LOCALAPPDATA%\Frony\FronyCanvas\data` on Windows); Ctrl+C stops it. It listens on this computer only. `FRONYCANVAS_PORT` and `FRONYCANVAS_DATA_DIR` change the port and the folder. A new folder starts with an example project, a short branching story with **Scene** and **Script** node templates, in Korean when the system language is Korean and in English otherwise; `FRONYCANVAS_EXAMPLE=off` starts empty, and a deleted example does not come back.

Or with Docker Desktop: clone this repository and run the launcher from its folder:

```sh
./start-mac.sh          # macOS
.\start-windows.bat     # Windows PowerShell (start-windows.bat in Command Prompt)
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000). Pass `stop`, `status` or `logs` to the same script to manage it. The app listens on loopback only. The Windows launcher needs Docker Desktop with the Compose plugin and has not yet been tested on Windows.

## Using the canvas

- **Nodes.** Right-click an empty spot and choose **Create node**; an empty canvas also shows the button. Double-click a node to write its title and Markdown body in place: the caret lands on the line you double-clicked. A click on the empty canvas or Esc ends editing.
- **Templates.** A project keeps up to five. Right-click a node and choose **Save as template** to reuse its title, type, properties, body, size and colours; the menu on an empty spot then lists each template under **Create node**. Saving a node whose title matches a template replaces it. **Project home** shows the project's description and its templates, where you rename or delete them.
- **Containers.** Choose **Create container**, or select several nodes and choose **Group into container**. Nodes move freely inside a container, and it sizes itself around them; drop a node on a container to add it, and use **Take out of container** on the node to remove it.
- **Connections.** Drag from the handle on a node's right edge to another node; containers take no connections. A connection is directed by default, leading the story on; turn that off for a relation such as a friendship or a foreshadowing.
- **Selecting.** A click selects one element and shows its toolbar: **Add cover image**, **Choose image**, **Fit height**, **Memo** and, inside a container, **Take out of container**. **Memo** opens a yellow note beside the node for Markdown side notes kept apart from its body: click it to write, drag its top strip to move it (the place is kept), and **Put the memo back** returns it beside the card. A node with a memo keeps a small yellow tab on its top edge that opens it again. Ctrl+click (Cmd+click on a Mac) adds to the selection; Shift+click selects everything that connects the last clicked element to the clicked one; Shift+drag on the empty canvas draws a selection box.
- **Details.** **Show details**, the tab on the canvas's right edge, opens **Details** for what is selected, and it stays open or folded until you change it: title, type, a colour from presets (a node's top band and outline, a container's border), key-value properties, start and end node (marked only in the **Flow** outline), image, font, title and body size, alignment and colours. The left sidebar stays for navigation: the project, its canvases and the **Flow** outline of the open canvas.
- **Focus edit.** Select one node and choose **Focus edit** in its toolbar to write its title and body over the whole canvas area, switching between the Markdown and a **Preview** of the card; double-click the preview to write from that spot, and press Esc or **Close** to go back.
- **@ references.** Give a node a `ref` property of one word (`ref: harbour`) and write `@harbour` in any node's body. Hovering the mention previews the named node's picture and title; Ctrl+click (Cmd+click on a Mac) or **Go** in the preview takes you there, and **Details** lists every line that names the node under **Used in**. A mention no node answers to shows in red, and typing `@` suggests the canvas's refs. A node joined to another by an undirected connection, such as a scene and its script, shows a row of the pictures that node names.
- **Images.** Drop an image file on a node, or use **Image work** to compare candidates and choose the final one (see [Image candidates API](#image-candidates-api)). The final image shows large under the title, at its own ratio. **Fit height** sizes a node to its whole content.
- **Settings**, at the top right, switch the theme (system, light, dark) and the language (English, 한국어).

## Working with an AI (MCP)

Claude Desktop, Claude Code and other MCP clients on your computer (and, with [Self-hosting](#self-hosting), Claude on the web and phone) can list, create and rename your projects and canvases, read a canvas, search its text, make many changes in one edit, copy or move nodes to another canvas, write a project's description, curate a node's images, find any picture in a project by its name, prompt or scene and hand you a link to download it, rename images and restore an earlier version. They cannot upload images or delete projects and canvases.

- **Edits merge.** You and the AI can work on the same canvas at once. Changes combine element by element and field by field; only when both of you changed the same field of the same element does the second edit stop, and nothing is lost.
- **What you are editing is yours.** The node you are typing in, or the element whose details you are changing, is locked against AI edits until your last change is saved. The AI is told to try again a few seconds later.
- **Every AI edit is a version** in the canvas's **History**, so any of them can be undone.
- **Reading by heading.** When bodies share Markdown headings (`## Notes` in every scene), the AI can read just those sections across the canvas instead of every whole body.

### Connecting a client

`npx fronycanvas` serves MCP at `http://127.0.0.1:8690/mcp` with no sign-in: only programs on this computer reach it, and web pages cannot. Claude Desktop and other clients that start their own server use the `stdio` command, which starts FronyCanvas as well when it is not running, so the canvas is open in your browser while Claude works:

```json
{ "mcpServers": { "fronycanvas": { "command": "npx", "args": ["-y", "fronycanvas", "stdio"] } } }
```

In Claude Code: `claude mcp add fronycanvas -- npx -y fronycanvas stdio`. Any number of clients share one FronyCanvas: the first starts it and the others connect to it. A FronyCanvas a client started stops when that client closes, and the next one starts it again; run `npx fronycanvas` in a terminal first to keep the canvas open on its own. To run the MCP server in Docker instead, build `Dockerfile.mcp` (`docker build -f Dockerfile.mcp -t fronycanvas-mcp .`) and use `docker run -i --rm -v fronycanvas-data:/data fronycanvas-mcp` as the command; the canvas page then stays inside the container.

## Files, history and backups

Projects live in the data folder's `projects/`: the folder above with `npx fronycanvas`, or `data/projects/` in this repository, which Docker Compose mounts into the container. Git and the Docker build ignore `data/`; keep personal content out of commits.

- **Saving.** A canvas saves itself after every change; panning and zooming alone save nothing. A canvas opens fitted to all its content, and coming back to one in the same tab keeps the view it had. An open tab takes in changes made elsewhere, in another tab or by an AI, as they land.
- **History.** A canvas's ⋯ menu opens **History**: earlier versions kept on this computer, any of which **Restore this version** brings back. Backups leave the history out.
- **Backups.** **Back up project** downloads a `.fronycanvas-project.zip` with the project's canvases, templates, images and image candidates; importing one creates a new project. For a full copy, stop the app and copy the whole `data/` folder.
- **Export and import.** A canvas exports as PNG, SVG or an editable `.fronycanvas.json`. **Import canvas file** opens a `.fronycanvas.json`, or an `.excalidraw` drawing, whose objects become nodes and whose original is kept beside the canvas.

A board request is limited to 48 MiB and a project zip to 1 GiB.

## Image candidates API

Each node can collect any number of image candidates: **Retrieval** images (shown as **Drafts**, 시안) and **Refine** images (**Refine**, 다듬기) linked to any draft; the view counts them. **Image work** on a node, or a double-click on its image, lists the drafts as 4:5 tiles, shows the one you click large with its draft and the images refined from it underneath, and makes any of them the node's **Final** image. Each image keeps the name it was added with — Draft-01, Draft-02, and Draft-01a, Draft-01b for the images refined from Draft-01 — so taking one out leaves a gap instead of renaming the rest. FronyCanvas makes no images itself; other tools add them over the local API. `<p>` and `<c>` are the project and canvas ids from the app's URLs or from `GET /api/projects`, and `<node>` is the node's id in the saved board.

Upload an image to Retrieval in one call, with what made it in `generation` (known keys only: `model`, `provider`, `tool`, `toolVersion`, `createdAt`, `prompt`, `negativePrompt`, `seed`, `size`, `quality`, `style`, `upscale`, `references`) and anything else in `extra`:

```sh
curl -X POST http://127.0.0.1:5000/api/projects/<p>/canvases/<c>/images/<node>/retrieval \
  -H 'Content-Type: application/json' \
  -d '{"data": "iVBORw0KGgo...", "mimeType": "image/png", "name": "cabin-01.png",
       "generation": {"model": "gpt-image-1", "provider": "OpenAI", "tool": "Codex CLI", "toolVersion": "0.171.0",
                      "createdAt": "2026-12-14T09:30:00Z", "prompt": "a snowed-in cabin, light in the window", "seed": 48213,
                      "size": "1536x1024", "quality": "high", "style": "watercolor"},
       "extra": {"batch": 1}}'
```

`data` is the image file as base64 (PNG, JPEG, WebP or GIF, up to 32 MiB). An image already in the project can be added by id instead: `-d '{"file": "<sha256>"}'`. Every call answers `{ "set": …, "meta": { "<sha256>": … } }`.

Add a refined version of a Retrieval image:

```sh
curl -X POST http://127.0.0.1:5000/api/projects/<p>/canvases/<c>/images/<node>/refine/<draft sha256> \
  -H 'Content-Type: application/json' \
  -d '{"data": "iVBORw0KGgo...", "mimeType": "image/png",
       "generation": {"model": "gpt-image-1", "upscale": 2, "references": ["<draft sha256>"]}}'
```

`name` is the image's name. It belongs to the image file, so it is the same on every node that uses it, and **Image work** shows it and lets you change it, as does `PATCH /api/projects/<p>/files/<sha256>/meta` with `{"name": "harbour at dawn"}`; an empty name clears it and the image goes by its code. `GET /api/projects/<p>/files/<sha256>/download` (or **Download** in **Image work**) saves the stored WebP under that name. `GET …/images/<node>` reads the set; `DELETE …/retrieval/<sha256>` and `DELETE …/refine/<parent>/<sha256>` take an image out of it (the stored file stays). An error answers `{ "code": …, "message": … }`: `has_refines` (take the Refine images out before their draft), `duplicate`, `unknown_file`, `file_not_found` or `node_not_found` (save the canvas first).

## Self-hosting

To reach FronyCanvas from other machines, or from Claude on the web and phone, run it on a server of your own. The canvas page has no sign-in, so keep it on a private network, such as a [Tailscale](https://tailscale.com/) tailnet; only the MCP endpoint, which checks a token on every request, may face the internet.

**The canvas on a private network.** `npx fronycanvas --no-open` on the server listens on its `127.0.0.1` only; reach it through SSH port forwarding (`ssh -L 8690:127.0.0.1:8690 <server>`). Or build the image from a release tag and keep the data on the host:

```sh
docker build -t fronycanvas .
docker run -d --restart unless-stopped -p <private-ip>:8690:5001 -v /srv/fronycanvas/data:/data \
  -e FRONYCANVAS_ALLOWED_HOSTS=<server-name>:8690 fronycanvas
```

The page answers only to loopback host names and to each `name:port` listed in `FRONYCANVAS_ALLOWED_HOSTS` (comma-separated), as the browser shows it. The first entry is also the address of the download links Claude hands out. Never list a public name. `FRONYCANVAS_LOG_DIR` adds dated log files, kept under `FRONYCANVAS_LOG_MAX_MB` (default 10).

**MCP over HTTPS, with tokens.** With `FRONYCANVAS_MCP_PORT` set, the server opens a second listener (host `127.0.0.1` unless `FRONYCANVAS_MCP_HOST` says otherwise) that serves only `/mcp` and its OAuth resource metadata at `/.well-known/oauth-protected-resource/mcp`. Every request must carry `Authorization: Bearer <token>`. FronyCanvas does not judge tokens itself; it asks an OAuth token introspection service you run, and refuses to start without all of:

- `FRONY_AUTH_URL`: the service's base URL. FronyCanvas posts `{"token": "…"}` to its `/introspect`; a 200 answer of `{"active": true, "caller": "<name>"}` lets the request in and `{"active": false}` is a 401. An answer is reused for up to a minute, never past its `expires_at` if it gives one.
- `FRONY_SERVICE_KEY`: FronyCanvas's own key for that service, sent as `Authorization: Bearer …`.
- `FRONY_AUTH_ISSUER`: the OAuth authorization server whose tokens that introspection accepts, with no trailing slash; clients are sent there to sign in.
- `FRONYCANVAS_MCP_RESOURCE`: the endpoint's public HTTPS URL, ending in `/mcp`.

When the service cannot be reached or answers anything but 200, requests get 503, never 401. Keep the values in an env file on the server and publish only `/mcp` and the metadata path through your HTTPS proxy or tunnel:

```sh
docker run -d --restart unless-stopped -p <private-ip>:8690:5001 -p 127.0.0.1:8691:5002 \
  -v /srv/fronycanvas/data:/data --env-file /srv/fronycanvas/.env \
  -e FRONYCANVAS_MCP_PORT=5002 -e FRONYCANVAS_MCP_HOST=0.0.0.0 fronycanvas
```

To try the listener before you have a service, run the mock introspection from `test/`, which accepts the token `frony_mock_api_key`:

```sh
node test/mock-introspect.mjs 5533
FRONYCANVAS_DATA_DIR=/tmp/fronycanvas-mcp PORT=5531 FRONYCANVAS_MCP_PORT=5532 \
  FRONY_AUTH_URL=http://127.0.0.1:5533 FRONY_SERVICE_KEY=frony_mock_service \
  FRONY_AUTH_ISSUER=http://127.0.0.1:5533 FRONYCANVAS_MCP_RESOURCE=http://127.0.0.1:5532/mcp \
  node backend/index.mjs
claude mcp add --transport http fronycanvas http://127.0.0.1:5532/mcp --header "Authorization: Bearer frony_mock_api_key"
```

## Develop and test

Use Node.js 20.19 or later (CI and the Docker images use 24) and npm:

```sh
npm ci
npm test
npm run build
npx playwright install --with-deps chromium webkit
npm run test:e2e
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for running a second, isolated instance.

[LICENSE](LICENSE) keeps the upstream Excalidraw MIT notice; bundled fonts and other components carry their own terms in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
