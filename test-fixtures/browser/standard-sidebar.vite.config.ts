import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Build the actual package entry in isolation so the manifest test cannot
// accidentally borrow the app's bootstrapped copy or its dependencies.
export default defineConfig({
  base: "./",
  publicDir: false,
  build: {
    outDir: fileURLToPath(new URL("../../node_modules/.cache/pi-web/browser-fixture/pi-web-plugins", import.meta.url)),
    emptyOutDir: false,
    rolldownOptions: {
      input: fileURLToPath(new URL("../../pi-web-plugins/standard-sidebar/pi-web-plugin.ts", import.meta.url)),
      preserveEntrySignatures: "strict",
      output: { format: "es", entryFileNames: "standard-sidebar-plugin.js" },
    },
  },
});
