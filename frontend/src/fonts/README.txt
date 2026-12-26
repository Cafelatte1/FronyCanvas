sketch/ holds unmodified WOFF2 subsets of Excalidraw's Excalifont and Xiaolai fonts, listed with their unicode ranges in slices.json.
Original subset metadata, copyright, and license terms: Excalifont-NOTICE.txt, Xiaolai-NOTICE.txt, OFL-1.1.txt.
Source: https://github.com/excalidraw/excalidraw/tree/a0351b808cc3c41286da8f0f0cc5e746dc7cccca/packages/excalidraw/fonts
Xiaolai assets are Excalidraw's modified font subsets as described in its source index. Only subsets covering Hangul are bundled, and their ranges leave out the conjoining jamo (U+1100-11FF): with them Chrome builds a syllable missing from one file, such as U+B154, out of its parts instead of taking it from the next file.

gaegu/ and gowun-dodum/ hold unmodified WOFF2 subsets of Gaegu Regular (400) and Bold (700) and of Gowun Dodum Regular (400) as served by Google Fonts (fonts.googleapis.com/css2). Gowun Dodum draws only the characters the other fonts lack.
The slices.json of each lists its files with their unicode ranges: Google's own for gowun-dodum, and for gaegu those narrowed to the characters each file really holds, so an export can tell which ones need the fallback.
Copyright and license terms: gaegu/OFL.txt and gowun-dodum/OFL.txt (SIL Open Font License 1.1), taken from https://github.com/google/fonts (ofl/gaegu, ofl/gowundodum).
