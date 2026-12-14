// Hex values of the style.css tokens that SVG export, edge markers, colour
// inputs and dark-mode ink need in JavaScript. Keep both files in step.
export const palette = {
  light: {
    desk: "#ECE6DA", card: "#FFFDF8", ink: "#2A2520", muted: "#5E554B", line: "#C9BFAF",
    accent: "#23395B", start: "#3F7A5A", startInk: "#2F5E44", end: "#B5452F", endInk: "#963622",
    annotation: "#8C8275",
  },
  dark: {
    desk: "#2A2520", card: "#37302A", ink: "#EDE4D3", muted: "#B3A894", line: "#50473C",
    accent: "#A9BFE6", start: "#78B892", startInk: "#8CC7A3", end: "#DE8468", endInk: "#E8957B",
    annotation: "#8F8574",
  },
};

export const colorsFor = (colorMode) => palette[colorMode === "dark" ? "dark" : "light"];
