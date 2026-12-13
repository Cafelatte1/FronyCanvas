import { cpSync, readdirSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    {
      name: "local-excalidraw-fonts",
      closeBundle() {
        const source = "node_modules/@excalidraw/excalidraw/dist/prod/fonts";
        for (const family of readdirSync(source)) {
          cpSync(`${source}/${family}`, `dist/mycanvas-sdk/${family}`, { recursive: true });
        }
      },
    },
  ],
});
