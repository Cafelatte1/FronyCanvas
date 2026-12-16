---
paths:
  - "frontend/src/**/*.jsx"
  - "frontend/src/**/*.css"
  - "frontend/src/i18n.js"
  - "test/i18n.test.mjs"
  - "frontend/src/palette.js"
  - "frontend/src/sketch-fonts.js"
  - "frontend/src/card-fonts.js"
  - "frontend/src/board-export.js"
  - "test/e2e/**/*.mjs"
---
# Interface
- Interface strings are Korean keys in `t()` (or `k()` for one the code stores or compares) from `frontend/src/i18n.js` with an English entry there, and English is the default; e2e pins Korean through `storageState` in `playwright.config.mjs`, so tests keep finding controls by their Korean names, and `test/i18n.test.mjs` fails on a missing entry or Hangul left outside `t()` (FCV-049).
- Check visible editing, save, restore and export changes in both Chromium and WebKit; the e2e config runs both.
- Colours come only from the light and dark token blocks in `frontend/src/style.css`; `frontend/src/palette.js` mirrors the hex values JavaScript needs (export, markers, colour inputs), so change both together and keep the e2e contrast test passing in both themes (FCV-016).
- Fonts are bundled woff2 slices, never a CDN: the app is local-first, and exports embed only the slices their text needs (FCV-016). Node and container titles and bodies on the canvas and in exports use the sketch font (`--font-sketch`, Excalifont with its Xiaolai Hangul fallback, `frontend/src/sketch-fonts.js`); the interface, chips, props and edge labels keep Gaegu and Gowun Dodum (`frontend/src/card-fonts.js`) (FCV-034).
- The left sidebar is navigation only (project, canvases, 흐름 outline) and never changes with the selection; the selection's details live in the right panel `선택 정보`. UI words are 노드, 컨테이너 and 연결, never 컴포넌트 (FCV-019).
- Title, 유형, 속성 key and body inputs take `maxLength` from `textLimits` (`shared/board-graph.js`), and the card shows the body count while editing, since a paste past the limit is cut off without a word (FCV-044).
