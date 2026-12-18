import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const { version } = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8"));

// The app lives in frontend/; it imports shared/, and the server serves the root dist/.
export default defineConfig({
  root: "frontend",
  // The release version (package.json, FCV-030), shown beside the brand.
  define: { __APP_VERSION__: JSON.stringify(version) },
  // The bundle carries React and the other frontend packages, so their licenses ship beside it in the npm
  // package, where those packages are not installed (FCV-093).
  build: { outDir: fileURLToPath(new URL("dist", import.meta.url)), emptyOutDir: true, license: true },
  server: { fs: { allow: ["frontend", "shared", "node_modules"].map((dir) => fileURLToPath(new URL(dir, import.meta.url))) } },
});
