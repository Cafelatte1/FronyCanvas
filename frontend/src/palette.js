// Hex values of the style.css tokens that SVG export, edge markers, colour
// inputs and dark-mode ink need in JavaScript. Keep both files in step.
export const palette = {
  light: {
    desk: "#ECE6DA", card: "#FFFDF8", ink: "#2A2520", muted: "#5E554B", line: "#C9BFAF",
    accent: "#23395B", start: "#3F7A5A", startInk: "#2F5E44", end: "#B5452F", endInk: "#963622",
  },
  dark: {
    desk: "#2A2520", card: "#37302A", ink: "#EDE4D3", muted: "#B3A894", line: "#50473C",
    accent: "#A9BFE6", start: "#78B892", startInk: "#8CC7A3", end: "#DE8468", endInk: "#E8957B",
  },
};

export const colorsFor = (colorMode) => palette[colorMode === "dark" ? "dark" : "light"];

// 색 presets (FCV-106): the line colour one click in Details gives a node (its band and outline) or a container
// (its border). Stored as hex like any colour picked, so they read the same in both themes.
export const colorPresets = {
  brown: "#A0673A", red: "#E5383B", orange: "#F26B1D", yellow: "#F2A20C", green: "#23A55A", teal: "#14A89A",
  blue: "#2F7BE5", purple: "#8B5CF6", pink: "#E0458F", gray: "#7A7470",
};
