import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// The app lives in frontend/; it imports shared/, and the server serves the root dist/.
export default defineConfig({
  root: "frontend",
  build: { outDir: fileURLToPath(new URL("dist", import.meta.url)), emptyOutDir: true },
  server: { fs: { allow: ["frontend", "shared", "node_modules"].map((dir) => fileURLToPath(new URL(dir, import.meta.url))) } },
});
