import { cpSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const demo = fileURLToPath(new URL("../../../../demo/", import.meta.url));
const frontend = fileURLToPath(new URL("./", import.meta.url));

export default defineConfig({
  root: demo,
  cacheDir: `${frontend}node_modules/.vite-demo`,
  // Relative URLs support both a GitHub project subpath and a custom domain.
  base: "./",
  publicDir: `${frontend}public`,
  plugins: [react(), {
    name: "demo-data",
    writeBundle() {
      cpSync(`${demo}data`, `${demo}dist/data`, { recursive: true });
      for (const name of ["LICENSE", "CITATION.cff"]) {
        cpSync(fileURLToPath(new URL(`../../../../${name}`, import.meta.url)), `${demo}dist/${name}`);
      }
    },
  }],
  resolve: {
    // Demo source shares the existing frontend's dependencies and lockfile.
    alias: {
      "react-dom/client": `${frontend}node_modules/react-dom/client.js`,
      "react-dom": `${frontend}node_modules/react-dom`,
      "react/jsx-runtime": `${frontend}node_modules/react/jsx-runtime.js`,
      react: `${frontend}node_modules/react`,
    },
  },
  server: { host: "127.0.0.1", fs: { allow: [demo, `${frontend}../content`, frontend] } },
  build: { outDir: `${demo}dist`, emptyOutDir: true },
});
