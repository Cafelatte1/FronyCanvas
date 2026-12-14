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

Create a project and add a canvas. Right-click an empty area and choose **장면 만들기** to add a scene card there; an empty canvas also shows a **장면 만들기** button. Drag from a card's right handle to another card to connect them, or drop the connection on an empty area to create the next card. To give a card an image, drop an image file onto it or use the image button while editing the card; dropping an image on an empty area creates a new card with that image. Select **스토리 재생** to follow the story from its starting scene. Text, shapes, images, pen strokes, and annotation links in older boards or Excalidraw imports still open and can be edited, moved, copied, and deleted, but new ones cannot be created.

Double-click a card to edit its title and body on the canvas. Open the Component tab in the left sidebar for its independent name, font, size, alignment, and colors. The Project and Component tabs share one row with the sidebar toggle. Right-click a component for actions, or use Backspace when focus is outside an editor. The settings button beside the canvas title offers system, light, and dark themes.

The current interface uses Korean labels. Canvas text and Markdown can be written in other languages.

## Files and recovery

Projects and their canvases live in the repository's `data/projects/` directory. Each project has a `description.md`, canvas metadata, and board data. The default Docker Compose bind mount maps this directory into the container. The directory is ignored by Git and Docker build context; do not commit personal content.

Boards save automatically after changes. When editing the same board in two tabs, a conflicting save is reported so the unsaved version can be saved as a new canvas. Use the project backup action to download a portable project including board content, embedded images, and any preserved Excalidraw originals. Restoring a backup creates a new project. For a filesystem backup, stop the app and copy the whole `data/` directory.

Canvas exports include PNG, SVG, and the editable `.fronycanvas.json` format. Existing `.excalidraw` files can be imported; supported objects are converted and the original is retained. Some Excalidraw styling and objects do not have an exact equivalent. The canvas menu provides the original file when one is available.

FronyCanvas was previously named MyCanvas. Boards, project backups, and `.mycanvas.json` files from that version still open, and `MYCANVAS_*` environment variables are still read when the matching `FRONYCANVAS_*` variable is unset.

Ordinary board requests are limited to 48 MiB and project backup imports to 96 MiB. Very large images or projects may need smaller files. Use the project's export and backup features before moving to a different computer or removing application data.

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
