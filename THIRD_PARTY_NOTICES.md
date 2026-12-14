# Third-party notices

This file points to the notices for third-party material included in this repository or installed as dependencies. Retain the original license and copyright notices when redistributing those materials.

- The repository's [LICENSE](LICENSE) contains the existing Excalidraw MIT copyright and license notice. The project started from an Excalidraw-based personal workspace; this notice is preserved.
- The bundled Excalifont and Xiaolai WOFF2 files are distributed under the SIL Open Font License 1.1. Their original metadata, copyright statements, source reference, and license text are in [src/fonts/README.txt](src/fonts/README.txt), [Excalifont-NOTICE.txt](src/fonts/Excalifont-NOTICE.txt), [Xiaolai-NOTICE.txt](src/fonts/Xiaolai-NOTICE.txt), and [OFL-1.1.txt](src/fonts/OFL-1.1.txt).
- The bundled Gaegu Bold WOFF2 subsets (`src/fonts/gaegu/`) are Copyright 2018 The Gaegu Project Authors, and the bundled Gowun Dodum Regular WOFF2 subsets (`src/fonts/gowun-dodum/`) are Copyright 2021 The Gowun Dodum Project Authors (https://github.com/yangheeryu/Gowun-Dodum). Both are distributed under the SIL Open Font License 1.1; the license texts are in [src/fonts/gaegu/OFL.txt](src/fonts/gaegu/OFL.txt) and [src/fonts/gowun-dodum/OFL.txt](src/fonts/gowun-dodum/OFL.txt). The subsets are the unmodified files Google Fonts serves, and each folder's `slices.json` records their unicode ranges.
- React Flow (`@xyflow/react`), Rough.js (`roughjs`), React, React DOM, React Markdown, remark-gfm, and Express are MIT-licensed dependencies. Their copyright and license texts are supplied by their respective packages. See [package-lock.json](package-lock.json) for exact installed versions and the package license files for full notices.

Third-party dependencies may include additional transitive packages and licenses. Review the actual distribution and its dependency notices before a release.
