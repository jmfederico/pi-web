import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Exercise built components without a daemon, user config, HMR, or dev-server
// dependency optimization. Keep test output separate from the published app.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  build: {
    outDir: fileURLToPath(new URL("../../node_modules/.cache/pi-web/browser-fixture", import.meta.url)),
    emptyOutDir: true,
    // Fixtures are not shipped; their chunk sizes are not a production budget.
    chunkSizeWarningLimit: Infinity,
    rolldownOptions: {
      preserveEntrySignatures: "exports-only",
      input: {
        shellViewport: fileURLToPath(new URL("shell-viewport.html", import.meta.url)),
        overlays: fileURLToPath(new URL("overlays.html", import.meta.url)),
        imageGallery: fileURLToPath(new URL("image-gallery.html", import.meta.url)),
        modelPicker: fileURLToPath(new URL("model-picker.html", import.meta.url)),
        viewport: fileURLToPath(new URL("viewport.html", import.meta.url)),
        questions: fileURLToPath(new URL("questions.html", import.meta.url)),
        extensionDialogs: fileURLToPath(new URL("extension-dialogs.html", import.meta.url)),
        codeScroll: fileURLToPath(new URL("code-scroll.html", import.meta.url)),
        cleanup: fileURLToPath(new URL("cleanup.html", import.meta.url)),
        navigationReorder: fileURLToPath(new URL("navigation-reorder.html", import.meta.url)),
        navigationTabs: fileURLToPath(new URL("navigation-tabs.html", import.meta.url)),
        primarySidebar: fileURLToPath(new URL("primary-sidebar.html", import.meta.url)),
        "primary-sidebar-plugin": fileURLToPath(new URL("primary-sidebar-plugin.ts", import.meta.url)),
        "project-tree-plugin": fileURLToPath(new URL("../../pi-web-plugins/project-tree/pi-web-plugin.ts", import.meta.url)),
        "standard-sidebar-plugin": fileURLToPath(new URL("../../pi-web-plugins/standard-sidebar/pi-web-plugin.ts", import.meta.url)),
        "workflows-plugin": fileURLToPath(new URL("../../pi-packages/workflows/browser/pi-web-plugin.ts", import.meta.url)),
        terminal: fileURLToPath(new URL("terminal.html", import.meta.url)),
        localization: fileURLToPath(new URL("localization.html", import.meta.url)),
        themes: fileURLToPath(new URL("themes.html", import.meta.url)),
        recovery: fileURLToPath(new URL("recovery.html", import.meta.url)),
        settingsNavigation: fileURLToPath(new URL("settings-navigation.html", import.meta.url)),
        restart: fileURLToPath(new URL("restart.html", import.meta.url)),
        updates: fileURLToPath(new URL("updates.html", import.meta.url)),
        managedMcp: fileURLToPath(new URL("managed-mcp.html", import.meta.url)),
        filePreviews: fileURLToPath(new URL("file-previews.html", import.meta.url)),
        scheduledTasks: fileURLToPath(new URL("scheduled-tasks.html", import.meta.url)),
        relayBeta: fileURLToPath(new URL("relay-beta.html", import.meta.url)),
        transcriptRenderers: fileURLToPath(new URL("transcript-renderers.html", import.meta.url)),
        privateInput: fileURLToPath(new URL("private-input.html", import.meta.url)),
        markdownExtensions: fileURLToPath(new URL("markdown-extensions.html", import.meta.url)),
        transcriptExample: fileURLToPath(new URL("transcript-example.html", import.meta.url)),
      },
      output: {
        // The fixture manifest discovers this entry at runtime, as plugins do in production.
        entryFileNames: (chunk) => ["primary-sidebar-plugin", "project-tree-plugin", "standard-sidebar-plugin", "workflows-plugin"].includes(chunk.name)
          ? "pi-web-plugins/[name].js" : "assets/[name]-[hash].js",
      },
    },
  },
});
