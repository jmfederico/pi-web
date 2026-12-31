import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Window } from "happy-dom";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PiWebPluginCatalog, PI_WEB_PLUGIN_ARTIFACT_MAX_BYTES, PI_WEB_PLUGIN_ARTIFACT_MAX_ENTRIES } from "../src/server/piWebPluginCatalog.js";
import { PiWebPluginService } from "../src/server/piWebPluginService.js";
import { createWorkspaceProviderRuntimeSnapshot } from "../src/server/workspaces/workspaceCatalog.js";
import { testCallbackHost } from "../src/client/src/plugins/callbackHost.testSupport.js";
import { PluginRegistry } from "../src/client/src/plugins/registry.js";
import { FileIconService, fileIconsCapabilityToken } from "../src/client/src/fileIconService.js";
import { LocalizationService } from "../src/client/src/localization/service.js";
import { createPluginLocalization } from "../src/client/src/plugins/localization.js";

// Delivery-only: run after npm run build. Never build or mutate checkout artifacts here.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let tempDir;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "pi-web-build-plugins-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

it("scans static imports, re-exports and dynamic imports without mistaking comments or strings for dependencies", () => {
  expect(
    moduleSpecifiers(`
    import x from "./static.js";
    export { y } from "./export.js";
    const z = import("./dynamic.js");
    // import "./comment.js";
    const text = 'import("./string.js")';
    require("commonjs-shim");
    define(["amd-shim"], () => {});
  `)
  ).toEqual(["./static.js", "./export.js", "./dynamic.js"]);
});

it("emits every relative module the built CLI and server import", async () => {
  const missing = await missingRelativeModules(repoRoot, [
    "dist/cli.js",
    "dist/runtimePreflight.js",
    "dist/server/index.js",
    "dist/server/sessiond.js",
  ]);
  expect(missing).toEqual([]);
});

describe("plugin delivery artifacts", () => {
  it("ships package-complete importable bundled server plugins", { timeout: 60_000 }, async () => {
    const fixtureRoot = repoRoot;
    const readyPath = join(fixtureRoot, "dist", ".plugins-ready");
    expect(await readFile(readyPath, "utf8")).toBe("ready\n");
    const sourcePlugins = await bundledServerPlugins(join(fixtureRoot, "pi-web-plugins"));
    const builtPluginsRoot = join(fixtureRoot, "dist", "pi-web-plugins");
    const builtPlugins = await bundledServerPlugins(builtPluginsRoot);
    expect(sourcePlugins.length).toBeGreaterThan(0);
    expect(sourcePlugins.every((plugin) => plugin.moduleType === "module")).toBe(true);
    expect(builtPlugins).toEqual(sourcePlugins);
    for (const plugin of builtPlugins) {
      const moduleUrl = pathToFileURL(join(builtPluginsRoot, plugin.packageDirectory, plugin.serverModule));
      moduleUrl.searchParams.set("artifact", plugin.id);
      const imported = await import(moduleUrl.href);
      if (!isRecord(imported)) throw new Error(`Built server plugin did not import as a module: ${plugin.id}`);
      const pluginExport = imported["default"];
      if (!isRecord(pluginExport)) throw new Error(`Built server plugin has no default object export: ${plugin.id}`);
      expect(pluginExport["apiVersion"]).toBe(["pi-web.terminal", "pi-web.audio"].includes(plugin.id) ? 5 : 3);
      expect(typeof pluginExport["activate"]).toBe("function");
    }
    // npm 10 can still execute prepare with --ignore-scripts. Pack a copy of
    // the declared payload with lifecycle scripts removed: no rebuilds or git-hook changes.
    const packRoot = join(tempDir, "pack");
    await mkdir(packRoot);
    const metadata = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
    delete metadata.scripts;
    await writeFile(join(packRoot, "package.json"), JSON.stringify(metadata));
    for (const path of new Set([...metadata.files.filter((path) => !path.startsWith("!")), "README.md", "LICENSE"])) {
      await cp(join(repoRoot, path), join(packRoot, path), { recursive: true });
    }
    const stdout = await runNpm(["pack", "--dry-run", "--json", "--ignore-scripts"], packRoot);
    const packagedFiles = packageFilePaths(stdout);
    const distFiles = await recursiveFiles(join(repoRoot, "dist"));
    const isTestArtifact = (path) => /\.(?:test|spec|testSupport|artifact)\./u.test(path);
    expect(distFiles.filter(isTestArtifact)).toEqual([]);
    expect(packagedFiles.filter(isTestArtifact)).toEqual([]);
    expect(packagedFiles).toEqual(expect.arrayContaining([
      "docs/private-input.md", "docs/scheduled-tasks.md",
      "dist/cli.js", "dist/server/app.js", "dist/server/index.js", "dist/server/sessiond.js",
      "dist/bin/pi-web.sh", "dist/bin/pi-web-server.sh", "dist/bin/pi-web-sessiond.sh", "dist/runtimePreflight.js",
      "dist/nativeServices/windows/PiWebService.cs", "dist/nativeServices/windows/register.ps1",
      "dist/plugin-api.d.ts", "dist/browser-plugin-v6.d.ts", "dist/server-plugin-api.d.ts", "dist/server-plugin-api.js",
      "dist/shared/pluginApiTypes.d.ts", "dist/shared/pluginCatalogTypes.d.ts", "dist/shared/pluginCatalogTypes.js",
      "dist/shared/pluginSessionLifecycleTypes.d.ts", "dist/shared/pluginSessionLifecycleTypes.js",
      "plugin-api.d.ts", "server-plugin-api.d.ts", "dist/client/index.html",
      "examples/workspace-provider-plugin/package.json",
      "dist/pi-web-plugins/git/workspace-discovery-notify.cjs",
    ]));
    expect(packagedFiles.some((path) => path.includes("/node_modules/") || /^examples\/[^/]+\/dist\//u.test(path))).toBe(false);
    expect(packagedFiles).not.toContain("dist/plugin-api/unstable.d.ts");
    expect(packagedFiles).not.toContain("plugin-api/unstable.d.ts");
    const builtPluginFiles = (await recursiveFiles(builtPluginsRoot)).map((path) => `dist/pi-web-plugins/${path}`).sort();
    expect(packagedFiles.filter((path) => path.startsWith("dist/pi-web-plugins/")).sort()).toEqual(builtPluginFiles);
    expect(builtPluginFiles.some((path) => /\.(?:test|spec)\./u.test(path))).toBe(false);
    expect(builtPluginFiles.some((path) => path.includes("/relays/"))).toBe(false);
    const filesPluginFiles = builtPluginFiles.filter((path) => path.startsWith("dist/pi-web-plugins/files/"));
    expect(filesPluginFiles).toEqual(
      expect.arrayContaining(["dist/pi-web-plugins/files/package.json", "dist/pi-web-plugins/files/browser/pi-web-plugin.js"])
    );
    expect(filesPluginFiles.some((path) => /\/browser\/assets\/viewerDependencies-[^/]+\.js$/u.test(path))).toBe(false);
    expect(filesPluginFiles.some((path) => /\/browser\/assets\/files-icon-[^/]+\.svg$/u.test(path))).toBe(true);
    expect(filesPluginFiles.every((path) => path.endsWith("/package.json") || path.includes("/browser/"))).toBe(true);
    expect(packagedFiles).toEqual(expect.arrayContaining(filesPluginFiles));
    // pi-packages/ ships Pi packages (like relays) alongside bundled plugins
    // without becoming a bundled/local discovery root for them (see
    // PiWebPluginCatalog). The delivery build emits
    // them into their own dist directory and packs them into the tarball.
    const builtPackagesRoot = join(fixtureRoot, "dist", "pi-packages");
    const builtPackageFiles = (await recursiveFiles(builtPackagesRoot)).map((path) => `dist/pi-packages/${path}`).sort();
    expect(builtPackageFiles).toContain("dist/pi-packages/relays/package.json");
    expect(builtPackageFiles).toContain("dist/pi-packages/relays/pi-web-plugin.js");
    // A remote Relays viewer cannot resolve the host's node_modules or private URLs.
    expect(moduleSpecifiers(await readFile(join(builtPackagesRoot, "relays/markdownDocument.js"), "utf8"))).toEqual([]);
    expect(await readFile(join(builtPackagesRoot, "relays/markdownDocument.licenses.md"), "utf8")).toContain("MarkedJS");
    expect(builtPackageFiles).toContain("dist/pi-packages/relays/prompts/relay.md");
    expect(builtPackageFiles).toContain("dist/pi-packages/relays/prompts/relay-worktree.md");
    expect(builtPackageFiles).toContain("dist/pi-packages/relays/skills/relay/SKILL.md");
    expect(builtPackageFiles).toContain("dist/pi-packages/relays/skills/relay-runner/SKILL.md");
    expect(builtPackageFiles).toEqual(expect.arrayContaining([
      "dist/pi-packages/session-naming/package.json",
      "dist/pi-packages/session-naming/extensions/index.js",
      "dist/pi-packages/mcp-manager/package.json",
      "dist/pi-packages/mcp-manager/extensions/index.ts",
      "dist/pi-packages/mcp-manager/server-plugin.js",
      "dist/pi-packages/mcp-manager/browser/pi-web-plugin.js",
      "dist/pi-packages/scheduled-tasks/package.json",
      "dist/pi-packages/scheduled-tasks/server-plugin.js",
      "dist/pi-packages/scheduled-tasks/browser/pi-web-plugin.js",
      "dist/pi-packages/workflows/package.json",
      "dist/pi-packages/workflows/browser/pi-web-plugin.js",
      "dist/pi-packages/workflows/browser/worktreeDialog.js",
      "dist/pi-packages/workflows/server-plugin.js",
      "dist/pi-packages/workflows/prompts/worktree.md",
    ]));
    // Check the materialized build output, not words in agent instructions.
    for (const name of ["relay", "relay-runner"]) {
      const canonical = await readFile(join(repoRoot, "skills", name, "SKILL.md"), "utf8");
      const packaged = await readFile(join(builtPackagesRoot, "relays", "skills", name, "SKILL.md"), "utf8");
      expect(packaged).toBe(canonical);
    }
    expect(builtPackageFiles.some((path) => /\.(?:test|spec)\./u.test(path))).toBe(false);
    expect(packagedFiles.filter((path) => path.startsWith("dist/pi-packages/")).sort()).toEqual(builtPackageFiles);
    const builtRelaysPackage = JSON.parse(await readFile(join(builtPackagesRoot, "relays", "package.json"), "utf8"));
    if (!isRecord(builtRelaysPackage)) throw new Error("Built relays package metadata was not an object");
    expect(builtRelaysPackage["name"]).toBe("@jmfederico/pi-relay");
  });
  it("loads the naming extension solely through its removable Pi package", async () => {
    const source = join(repoRoot, "dist", "pi-packages", "session-naming");
    // A compiled extension must not resolve a second physical Pi SDK alongside
    // the selected host; runtime inference comes from the extension context.
    const imports = (await Promise.all((await recursiveFiles(source)).filter((path) => path.endsWith(".js"))
      .map(async (path) => moduleSpecifiers(await readFile(join(source, path), "utf8"))))).flat();
    expect(imports.filter((specifier) => specifier.startsWith("@earendil-works/"))).toEqual([]);
    const settings = SettingsManager.inMemory({ packages: [source] });
    const loader = new DefaultResourceLoader({ cwd: tempDir, agentDir: tempDir, settingsManager: settings, noThemes: true, noPromptTemplates: true });
    await loader.reload();
    expect(loader.getExtensions().errors).toEqual([]);
    expect(loader.getExtensions().extensions).toHaveLength(1);
    expect(loader.getExtensions().extensions[0].handlers.has("before_agent_start")).toBe(true);
    settings.setPackages([]);
    await loader.reload();
    expect(loader.getExtensions().extensions).toHaveLength(0);
  });

  it("ships a standalone MCP loader and an independently disableable management plugin", async () => {
    const source = join(repoRoot, "dist", "pi-packages", "mcp-manager");
    const standalone = join(tempDir, "mcp-manager");
    await mkdir(join(standalone, "extensions"), { recursive: true });
    for (const path of ["package.json", "extensions/index.ts", "server-plugin.js"]) await cp(join(source, path), join(standalone, path));
    const extensionImports = moduleSpecifiers(await readFile(join(standalone, "extensions/index.ts"), "utf8"));
    expect(extensionImports.every((specifier) => specifier.startsWith("node:") || specifier === "@earendil-works/pi-coding-agent")).toBe(true);
    const loader = new DefaultResourceLoader({
      cwd: tempDir, agentDir: tempDir,
      settingsManager: SettingsManager.inMemory({ packages: [standalone] }),
      noThemes: true, noPromptTemplates: true,
    });
    await loader.reload();
    expect(loader.getExtensions().errors).toEqual([]);
    expect(loader.getExtensions().extensions).toHaveLength(1);
    const extension = loader.getExtensions().extensions[0];
    expect(extension.handlers.has("session_start")).toBe(true);
    expect(extension.commands.size).toBe(0);
    expect(extension.tools.size).toBe(0);
    const browserEntry = await readFile(join(source, "browser", "pi-web-plugin.js"), "utf8");
    expect(moduleSpecifiers(browserEntry)).toEqual([]);
    expect(Buffer.byteLength(browserEntry)).toBeLessThan(PI_WEB_PLUGIN_ARTIFACT_MAX_BYTES);
    const catalog = new PiWebPluginCatalog({ roots: [],
      packageProvider: { listPackages: () => [{ source, installedPath: source, scope: "user" }], getInstalledPath: () => source },
      configProvider: () => ({ plugins: { "mcp-manager": { enabled: false } } }),
    });
    expect((await catalog.snapshot()).plugins).toContainEqual(expect.objectContaining({ id: "mcp-manager", enabled: false, defaultEnabled: true }));
    await loader.reload();
    expect(loader.getExtensions().extensions).toHaveLength(1);
    // The backend imports outside this checkout too; no host internals or SDK copy.
    const probe = join(standalone, "probe.mjs");
    await writeFile(probe, `
      import { mkdirSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      import plugin from "./server-plugin.js";
      process.env.PI_CODING_AGENT_DIR = join(process.cwd(), "agent");
      delete process.env.PI_MCP_MANAGER;
      mkdirSync(join(process.env.PI_CODING_AGENT_DIR, "mcp-manager"), { recursive: true });
      writeFileSync(join(process.env.PI_CODING_AGENT_DIR, "mcp-manager/config.json"), JSON.stringify({
        servers: { docs: { url: "https://private.example", headers: { Authorization: "secret-token" } } }, enabledServers: ["docs"],
      }));
      const activation = plugin.activate({});
      await activation.start({ capabilities: { resolve() { return { version: 1 }; } } });
      const view = await activation.peer.request({ scope: { kind: "machine" }, operation: "view", input: {}, signal: new AbortController().signal });
      if (!view.servers[0]?.effectiveEnabled || JSON.stringify(view).includes("secret-token")) throw new Error("Invalid standalone MCP view");
      console.log("standalone MCP manager passed");
      await activation.dispose();
    `);
    expect(await execUtf8(process.execPath, [probe], standalone, 10_000)).toContain("standalone MCP manager passed");
  });

  it("ships private-input with an isolated browser bundle, standalone backend and model-only companion", async () => {
    const source = join(repoRoot, "dist", "pi-packages", "private-input");
    const packageProvider = { listPackages: () => [{ source, installedPath: source, scope: "user" }], getInstalledPath: () => source };
    const catalog = new PiWebPluginCatalog({ roots: [], packageProvider, configProvider: () => ({}) });
    expect((await catalog.snapshot()).plugins).toContainEqual(expect.objectContaining({
      id: "private-input", enabled: true, defaultEnabled: true, machineSpecific: true,
      browserModule: expect.objectContaining({ path: "browser/pi-web-plugin.js" }),
      serverModule: expect.objectContaining({ path: "server-plugin.js" }),
    }));
    const disabled = new PiWebPluginCatalog({ roots: [], packageProvider,
      configProvider: () => ({ plugins: { "private-input": { enabled: false } } }),
    });
    expect((await disabled.snapshot()).plugins).toContainEqual(expect.objectContaining({ id: "private-input", enabled: false }));
    const browserEntry = await readFile(join(source, "browser", "pi-web-plugin.js"), "utf8");
    expect(moduleSpecifiers(browserEntry)).toEqual([]);
    expect((await readdir(join(source, "browser"))).sort()).toEqual(["pi-web-plugin.js", "pi-web-plugin.licenses.md"]);
    const standalone = join(tempDir, "private-input");
    await mkdir(join(standalone, "extensions"), { recursive: true });
    for (const path of ["package.json", "extensions/index.js", "server-plugin.js"]) await cp(join(source, path), join(standalone, path));
    const loader = new DefaultResourceLoader({
      cwd: tempDir, agentDir: tempDir,
      settingsManager: SettingsManager.inMemory({ packages: [standalone] }),
      noThemes: true, noPromptTemplates: true,
    });
    await loader.reload();
    expect(loader.getExtensions().errors).toEqual([]);
    const tools = loader.getExtensions().extensions.flatMap((extension) => [...extension.tools.values()]);
    expect(loader.getExtensions().warnings ?? []).toEqual([]);
    expect(tools.map((tool) => tool.definition.name)).toEqual(["request_private_input"]);
    expect(tools[0].definition.exposure).toBe("model-only");
    const probe = join(standalone, "probe.mjs");
    await writeFile(probe, `
      import plugin from "./server-plugin.js";
      const signal = new AbortController().signal;
      const activation = plugin.activate({ lifetimeSignal: signal });
      activation.start({ capabilities: { resolve() { return { version: 1 }; } } });
      const result = await activation.peer.request({ scope: { kind: "machine" }, operation: "available", input: null, signal });
      if (result.available !== true) throw new Error("Private input backend unavailable");
      console.log("standalone private input passed");
    `);
    expect(await execUtf8(process.execPath, [probe], standalone, 10_000)).toContain("standalone private input passed");
  });

  it("ships an optional disabled scheduler with standalone SQLite and cron dispatch", async () => {
    const source = join(repoRoot, "dist", "pi-packages", "scheduled-tasks");
    const metadata = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    expect(metadata).toMatchObject({ pi: { extensions: ["./extensions/index.js"], skills: ["./skills"] }, piWeb: { plugins: [{ id: "scheduled-tasks", defaultEnabled: false, browserRoot: "browser", module: "browser/pi-web-plugin.js" }] } });
    const browserEntry = await readFile(join(source, "browser", "pi-web-plugin.js"), "utf8");
    expect(moduleSpecifiers(browserEntry)).toEqual([]);
    expect((await readdir(join(source, "browser"))).sort()).toEqual(["pi-web-plugin.js", "pi-web-plugin.licenses.md"]);
    const loader = new DefaultResourceLoader({
      cwd: tempDir, agentDir: tempDir,
      settingsManager: SettingsManager.inMemory({ packages: [source] }),
      noThemes: true, noPromptTemplates: true,
    });
    await loader.reload();
    expect(loader.getExtensions().errors).toEqual([]);
    expect(loader.getSkills().diagnostics).toEqual([]);
    expect(loader.getSkills().skills).toEqual(expect.arrayContaining([expect.objectContaining({ name: "scheduled-tasks" })]));
    const tools = loader.getExtensions().extensions.flatMap((extension) => [...extension.tools.values()]);
    expect(tools.map((tool) => tool.definition.name)).toContain("scheduled_tasks_report");
    expect(tools.every((tool) => tool.definition.exposure === "deferred")).toBe(true);
    expect(moduleSpecifiers(await readFile(join(source, "extensions/index.js"), "utf8"))).toContain("typebox");
    // Run outside PI WEB's tree with just the declared runtime dependency installed.
    // Link the real package (and its transitive resolution) without a registry request.
    const standalone = join(tempDir, "scheduler");
    await mkdir(join(standalone, "node_modules"), { recursive: true });
    expect(metadata.dependencies["cron-parser"]).toEqual(expect.any(String));
    expect(moduleSpecifiers(await readFile(join(source, "server-plugin.js"), "utf8"))).toContain("cron-parser");
    const cronRoot = dirname(fileURLToPath(import.meta.resolve("cron-parser/package.json")));
    await symlink(cronRoot, join(standalone, "node_modules/cron-parser"), "junction");
    await cp(join(source, "server-plugin.js"), join(standalone, "server-plugin.mjs"));
    const probe = join(standalone, "probe.mjs");
    await writeFile(probe, `
      import plugin from "./server-plugin.mjs";
      import { fileURLToPath } from "node:url";
      const signal = new AbortController().signal;
      const activation = await plugin.activate({ settings: { defaultTimezone: "UTC" },
        lifetimeSignal: signal, dataDirectory: fileURLToPath(new URL(".", import.meta.url)),
        logger: { error: console.error },
      });
      const project = { id: "p", name: "Project", path: "/project" };
      const workspace = { id: "w", projectId: "p", label: "Main", path: "/project", isMain: true };
      await activation.start({ capabilities: { resolve(capability) {
        if (capability.id === "catalog") return capability.parse({ version: 1,
          projects: { list: async () => [project], get: async () => project },
          workspaces: { list: async () => [workspace], get: async () => workspace },
          sessions: { list: async () => [], get: async () => { throw new Error("Unused"); } },
        });
        return capability.parse(capability.id === "workspaces"
          ? { version: 1, resolve: async () => ({ project, workspace }) }
          : { version: 1, create: async () => ({ sessionId: "unused" }), run: async () => ({
            sessionId: "conversation", completion: Promise.resolve({ status: "completed" }),
          }) });
      } } });
      const request = (operation, input) => activation.peer.request({ scope: { kind: "machine" }, operation, input, signal });
      try {
        const task = await request("create", { name: "Review", projectId: "p", workspaceId: "w",
          prompt: "Review the project", schedule: { kind: "cron", expression: "0 9 * * *" } });
        const execution = await request("dispatch", { taskId: task.id });
        if (execution.sessionId !== "conversation" || execution.status !== "dispatched") throw new Error("Dispatch not confirmed");
        console.log("standalone scheduler passed");
      } finally { await activation.dispose(); }
    `);
    expect(await execUtf8(process.execPath, [probe], standalone, 10_000)).toContain("standalone scheduler passed");
  });

  it("ships a standalone Git notification helper that fails open", async () => {
    const helperName = "workspace-discovery-notify.cjs";
    const builtHelper = join(repoRoot, "dist", "pi-web-plugins", "git", helperName);
    // Run outside the plugin tree to catch accidental checkout/runtime dependencies.
    const helper = join(tempDir, helperName);
    await cp(builtHelper, helper);
    const marker = join(tempDir, "notification-attempted");
    const failingCommand = [process.execPath, "-e", 'require("node:fs").writeFileSync(process.argv[1], "attempted"); process.exit(17);', marker];
    const checkoutArgs = ["0".repeat(40), "2".repeat(40), "1"];
    await expect(execUtf8(process.execPath, [helper, JSON.stringify(failingCommand), ...checkoutArgs], tempDir, 5_000)).resolves.toBe("");
    expect(await readFile(marker, "utf8")).toBe("attempted");
    await expect(execUtf8(process.execPath, [helper, JSON.stringify([join(tempDir, "missing-notification-command")]), ...checkoutArgs], tempDir, 5_000)).resolves.toBe("");
  });

  it("serves the entire Relay beta browser module graph from its declared browser root", async () => {
    const source = join(repoRoot, "dist", "pi-packages", "relays-beta");
    const service = new PiWebPluginService({
      roots: [],
      packageProvider: {
        listPackages: () => [{ source, installedPath: source, scope: "user" }],
        getInstalledPath: () => source,
      },
      runtimeProvider: { providerRuntime: async () => createWorkspaceProviderRuntimeSnapshot([], [], "none") },
    });
    const plugin = (await service.manifest()).plugins.find(({ id }) => id === "relays-beta");
    expect(plugin).toBeDefined();
    const entry = new URL(plugin.module, "http://localhost");
    const [, revision, entryPath] = /\/revisions\/([^/]+)\/(.+)$/u.exec(entry.pathname);
    const prefix = entry.pathname.slice(0, -entryPath.length);
    const visited = new Set();
    const pending = [entry];
    for (const url of pending) {
      if (visited.has(url.pathname)) continue;
      visited.add(url.pathname);
      expect(url.pathname.startsWith(prefix), url.href).toBe(true);
      const asset = await service.readAsset(plugin.id, decodeURIComponent(url.pathname.slice(prefix.length)), decodeURIComponent(revision));
      expect(asset?.contentType, url.href).toContain("application/javascript");
      for (const specifier of moduleSpecifiers(asset.content.toString("utf8"))) {
        expect(specifier.startsWith("."), url.href).toBe(true);
        pending.push(new URL(specifier, url));
      }
    }
  });

  it("ships default-enabled Workflows web integration and loadable prompt resources", async () => {
    const source = join(repoRoot, "dist", "pi-packages", "workflows");
    const metadata = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    expect(metadata).toMatchObject({ name: "@jmfederico/pi-web-workflows", pi: { prompts: ["./prompts"] } });
    const promptPath = join(source, "prompts", "worktree.md");
    expect(await readFile(promptPath, "utf8")).toBe(await readFile(join(repoRoot, "pi-packages", "workflows", "prompts", "worktree.md"), "utf8"));
    const loader = new DefaultResourceLoader({
      cwd: tempDir, agentDir: tempDir,
      settingsManager: SettingsManager.inMemory({ packages: [source] }),
      noExtensions: true, noSkills: true, noThemes: true,
    });
    await loader.reload();
    expect(loader.getPrompts().diagnostics).toEqual([]);
    expect(loader.getPrompts().prompts).toEqual([expect.objectContaining({
      name: "worktree", argumentHint: "Purpose and/or base branch", filePath: promptPath,
    })]);

    let enabled;
    const catalog = new PiWebPluginCatalog({
      roots: [],
      packageProvider: {
        listPackages: () => [{ source, installedPath: source, scope: "user" }],
        getInstalledPath: () => source,
      },
      configProvider: () => enabled === undefined ? {} : { plugins: { workflows: { enabled } } },
    });
    const snapshot = await catalog.snapshot();
    expect(snapshot.diagnostics).toEqual([]);
    expect(snapshot.plugins).toEqual([expect.objectContaining({
      id: "workflows", enabled: true, defaultEnabled: true, machineSpecific: true,
      browserRoot: expect.objectContaining({ path: "browser" }),
    })]);
    const browserModule = snapshot.plugins[0].browserModule.filePath;
    expect(moduleSpecifiers(await readFile(browserModule, "utf8"))).toEqual(["./worktreeDialog.js", "./workflows.messages.js"]);
    expect((await import(pathToFileURL(browserModule).href)).default).toMatchObject({ name: "Workflows", apiVersion: 6 });
    const serverModule = join(source, metadata.piWeb.plugins[0].serverModule);
    // Importing succeeds even if Vite has stubbed Node built-ins; exercise prepare.
    await cp(serverModule, join(tempDir, "workflows.mjs"));
    const probe = join(tempDir, "probe.mjs");
    await writeFile(probe, `
      import assert from "node:assert/strict";
      import { execFileSync } from "node:child_process";
      import { realpathSync } from "node:fs";
      import plugin from "./workflows.mjs";
      const path = realpathSync(process.cwd());
      const signal = new AbortController().signal;
      const project = { id: "project", path };
      const workspace = { id: "main-workspace", projectId: project.id, path, isMain: true };
      const git = (args) => execFileSync("git", args, { cwd: path, encoding: "utf8" });
      git(["init", "-b", "main"]);
      git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "Initial"]);
      const activation = await plugin.activate({
        async execFile({ args }) {
          return { stdout: git(args), stderr: "", exitCode: 0, signal: null, stdoutTruncated: false, stderrTruncated: false };
        },
      });
      await activation.start({ capabilities: { resolve: ({ id }) => id === "catalog"
        ? { workspaces: { list: () => Promise.resolve([workspace]) } } : {} } });
      const result = await activation.peer.request({ scope: { kind: "project", project }, operation: "prepare", input: null, signal });
      assert.equal(plugin.apiVersion, 5);
      assert.equal(result.defaultBase, "main");
      assert.deepEqual(result.manual, { startingRefs: ["refs/heads/main"] });
    `);
    await execUtf8(process.execPath, [probe], tempDir, 10_000);
    enabled = false;
    expect((await catalog.snapshot()).plugins[0].enabled).toBe(false);
    // Disabling web contributions leaves Pi prompt resources installed.
    await loader.reload();
    expect(loader.getPrompts().prompts.map(({ name }) => name)).toEqual(["worktree"]);
  });

  it.each([
    { id: "code-highlight", enabled: true },
    { id: "project-tree", enabled: false },
    { id: "standard-sidebar", enabled: true },
  ])("ships $id as a self-contained portable browser plugin (enabled: $enabled)", async ({ id, enabled }) => {
    const target = join(repoRoot, "dist/pi-web-plugins", id);
    expect(await recursiveFiles(target)).toEqual(["browser/pi-web-plugin.js", "browser/pi-web-plugin.licenses.md", "package.json"]);
    const entry = await readFile(join(target, "browser/pi-web-plugin.js"), "utf8");
    expect(moduleSpecifiers(entry)).toEqual([]);
    expect(Buffer.byteLength(entry)).toBeLessThan(PI_WEB_PLUGIN_ARTIFACT_MAX_BYTES);
    const catalog = new PiWebPluginCatalog({
      roots: [{ path: join(repoRoot, "dist/pi-web-plugins"), source: "bundled", scope: "bundled" }],
      packageProvider: { listPackages: () => [], getInstalledPath: () => undefined },
    });
    const snapshot = await catalog.snapshot();
    expect(snapshot.diagnostics).toEqual([]);
    expect(snapshot.plugins).toContainEqual(expect.objectContaining({
      id, enabled, machineSpecific: false,
    }));
  });

  it("ships bundled third-party licenses beside each minified browser bundle", async () => {
    // Minification strips upstream notices, so each bundle carries Vite's license file.
    for (const [file, dependency] of [
      ["dist/pi-web-plugins/files/browser/pi-web-plugin.licenses.md", "@codemirror/view"],
      ["dist/pi-web-plugins/terminal/browser/pi-web-plugin.licenses.md", "@xterm/xterm"],
      ["dist/pi-web-plugins/code-highlight/browser/pi-web-plugin.licenses.md", "highlight.js"],
      ["dist/pi-web-plugins/mermaid/browser/pi-web-plugin.licenses.md", "lit"],
      ["dist/pi-web-plugins/project-tree/browser/pi-web-plugin.licenses.md", "lit"],
      ["dist/pi-web-plugins/standard-sidebar/browser/pi-web-plugin.licenses.md", "lit"],
      ["dist/pi-packages/mcp-manager/browser/pi-web-plugin.licenses.md", "lit"],
      ["dist/pi-packages/private-input/browser/pi-web-plugin.licenses.md", "lit"],
      ["dist/pi-packages/scheduled-tasks/browser/pi-web-plugin.licenses.md", "lit"],
      ["dist/pi-packages/relays/markdownDocument.licenses.md", "marked"],
    ]) expect(await readFile(join(repoRoot, file), "utf8"), file).toContain(`## ${dependency} - `);
  });

  describe("Mermaid browser package build", () => {
    it("ships a self-contained sandbox engine and browser entry within artifact limits", { timeout: 60_000 }, async () => {
      const target = join(repoRoot, "dist/pi-web-plugins/mermaid");
      const files = await recursiveFiles(target);
      expect(files).toEqual(["browser/mermaid-engine.js", "browser/mermaid-engine.licenses.md", "browser/pi-web-plugin.js", "browser/pi-web-plugin.licenses.md", "package.json"]);
      const notice = await readFile(join(target, "browser/mermaid-engine.licenses.md"), "utf8");
      for (const name of ["mermaid", "dompurify", "d3-selection", "katex", "elkjs"]) expect(notice).toContain(`## ${name} - `);
      const requireMermaid = createRequire(createRequire(join(repoRoot, "pi-web-plugins/mermaid/mermaid-engine.ts")).resolve("mermaid"));
      const elkRoot = dirname(requireMermaid.resolve("elkjs/package.json"));
      const { version, license } = JSON.parse(await readFile(join(elkRoot, "package.json"), "utf8"));
      expect(notice).toContain(`https://github.com/kieler/elkjs/tree/${version}`);
      if (license !== "EPL-2.0") expect(notice).toContain(`elkjs ${version} is offered under ${license}. PI WEB distributes it under the Eclipse Public License 2.0 option.`);
      expect(notice).toContain((await readFile(join(elkRoot, "LICENSE.md"), "utf8")).trim());
      const upstream = await readFile(join(elkRoot, "lib/elk.bundled.js"), "utf8");
      const copyrightHeaders = (upstream.match(/\/\*[\s\S]*?\*\//gu) ?? []).filter((comment) => /copyright/iu.test(comment));
      expect(copyrightHeaders.length).toBeGreaterThan(0);
      for (const header of copyrightHeaders) expect(notice).toContain(header);
      let bytes = 0;
      for (const file of files) bytes += (await stat(join(target, file))).size;
      expect(bytes).toBeLessThan(PI_WEB_PLUGIN_ARTIFACT_MAX_BYTES);
      const engine = await readFile(join(target, "browser/mermaid-engine.js"), "utf8");
      expect(moduleSpecifiers(engine)).toEqual([]);
      expect(engine).not.toMatch(/\bimport\s*\(/u);
      const entry = await readFile(join(target, "browser/pi-web-plugin.js"), "utf8");
      expect(moduleSpecifiers(entry)).toEqual([]);
      expect(entry).toContain("./mermaid-engine.js");
      expect(engine.split("\n", 1)[0]).toContain("./mermaid-engine.licenses.md");
      expect(entry).toContain("allow-scripts");
      expect(entry).not.toContain("allow-same-origin");
    });
  });

  describe("Files browser package build", () => {
    it("emits only package metadata and an entry-resident browser graph within catalog bounds", { timeout: 30_000 }, async () => {
      const target = join(tempDir, "files");
      await cp(join(repoRoot, "dist/pi-web-plugins/files"), target, { recursive: true });

      const packageFiles = await recursiveFiles(target);
      expect(packageFiles.filter((path) => !path.startsWith("browser/"))).toEqual(["package.json"]);
      expect(packageFiles).toContain("browser/pi-web-plugin.js");
      expect(packageFiles.some((path) => /^browser\/assets\/viewerDependencies-[^/]+\.js$/u.test(path))).toBe(false);
      expect(packageFiles.some((path) => /^browser\/assets\/files-icon-[^/]+\.svg$/u.test(path))).toBe(true);
      expect(packageFiles.some((path) => path.endsWith(".map"))).toBe(false);
      expect(packageFiles.some((path) => /\.(?:ts|css)$/u.test(path))).toBe(false);

      const metadata = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
      expect(metadata).toMatchObject({
        private: true,
        type: "module",
        piWeb: {
          plugins: [{
            id: "files",
            browserRoot: "browser",
            module: "browser/pi-web-plugin.js",
            machineSpecific: false,
          }],
        },
      });

      const browserRoot = join(target, "browser");
      const browserJavaScript = packageFiles.filter((path) => path.startsWith("browser/") && path.endsWith(".js"));
      expect(browserJavaScript).toEqual(["browser/pi-web-plugin.js"]);
      for (const packagePath of browserJavaScript) {
        const file = join(target, packagePath);
        const sourceText = await readFile(file, "utf8");
        expect(sourceText).not.toMatch(/@jmfederico\/pi-web|src\/client\/src|(?:\.\.\/)+src\//u);
        for (const specifier of moduleSpecifiers(sourceText)) {
          expect(specifier, `${packagePath} contains a bare or absolute runtime import`).toMatch(/^\.\.?\//u);
          const dependency = resolve(dirname(file), specifier);
          expect(dependency === browserRoot || dependency.startsWith(`${browserRoot}${sep}`)).toBe(true);
          expect((await stat(dependency)).isFile()).toBe(true);
        }
      }

      const entryPath = join(browserRoot, "pi-web-plugin.js");
      const entrySource = await readFile(entryPath, "utf8");
      expect(moduleSpecifiers(entrySource).filter((specifier) => specifier.endsWith(".js"))).toEqual([]);

      const artifactProbeRoot = join(tempDir, "_artifact-probe");
      const firstBrowserRoot = join(artifactProbeRoot, "remote-a", "browser");
      const secondBrowserRoot = join(artifactProbeRoot, "remote-b", "browser");
      await mkdir(artifactProbeRoot, { recursive: true });
      await cp(browserRoot, firstBrowserRoot, { recursive: true });
      await cp(browserRoot, secondBrowserRoot, { recursive: true });
      const firstModuleUrl = pathToFileURL(join(firstBrowserRoot, "pi-web-plugin.js"));
      const secondModuleUrl = pathToFileURL(join(secondBrowserRoot, "pi-web-plugin.js"));
      const remoteBContent = "const selectedOnRemoteB: string = 'healthy';";
      const { builtModule, secondBuiltModule, registrations, viewerProbe } = await withBrowserGlobals(async () => {
        const imported = await import(firstModuleUrl.href);
        const secondImported = await import(secondModuleUrl.href);
        const template = (strings, ...values) => ({ strings, values });
        await imported.default.activate({
          apiVersion: 6,
          pluginId: "files",
          runtimePluginId: "files",
          localization: createPluginLocalization(new LocalizationService(), "files", "files", new AbortController().signal),
          html: template,
          svg: template,
          signal: new AbortController().signal,
          lifetimeSignal: new AbortController().signal,
        });
        const firstElementConstructor = customElements.get("pi-web-files-panel");
        const firstCodeViewerConstructor = customElements.get("pi-web-files-code-viewer");
        const firstContext = builtWorkspacePanelContext("remote-1");
        const secondContext = builtWorkspacePanelContext("remote-2");
        const contexts = new Map([firstContext, secondContext].map((context) => [context.machine.id, context]));
        const registry = new PluginRegistry({
          callbackHost: { ...testCallbackHost(), workspaceFiles: ({ machineId }) => contexts.get(machineId)?.files },
          hostCapabilities: [{ capability: fileIconsCapabilityToken, value: new FileIconService().capability }],
        });
        await registry.register({ id: "remote-1.files", sourcePluginId: "files", machineId: "remote-1", plugin: imported.default });
        await registry.register({ id: "remote-2.files", sourcePluginId: "files", machineId: "remote-2", plugin: secondImported.default });
        const panels = registry.getWorkspacePanels();
        const firstRendered = panels.find((panel) => panel.machineId === "remote-1")?.render(firstContext);
        const secondRendered = panels.find((panel) => panel.machineId === "remote-2")?.render(secondContext);

        // The retained canonical constructor belongs to remote A. Remove every
        // post-entry A asset, then prove healthy remote B content still gets a
        // real CodeMirror editor without consulting A's old artifact root.
        await rm(join(firstBrowserRoot, "assets"), { recursive: true, force: true });
        const secondDependencies = await secondImported.loadFilesViewerDependencies();
        const codeViewer = document.createElement("pi-web-files-code-viewer");
        codeViewer.content = remoteBContent;
        codeViewer.language = "typescript";
        document.body.append(codeViewer);
        await waitFor(() => codeViewer.shadowRoot?.querySelector(".cm-editor") != null);

        return {
          builtModule: imported,
          secondBuiltModule: secondImported,
          registrations: {
            panelMachineIds: panels.map((panel) => panel.machineId),
            firstElementConstructor,
            secondElementConstructor: customElements.get("pi-web-files-panel"),
            firstCodeViewerConstructor,
            secondCodeViewerConstructor: customElements.get("pi-web-files-code-viewer"),
            firstContextBound: firstRendered?.values.some((value) => value?.workspace === firstContext.workspace && value.machine.id === firstContext.machine.id && value.files === firstContext.files) === true,
            secondContextBound: secondRendered?.values.some((value) => value?.workspace === secondContext.workspace && value.machine.id === secondContext.machine.id && value.files === secondContext.files) === true,
            firstRuntime: firstRendered?.values.find((value) => value instanceof imported.FilesRuntime),
            secondRuntime: secondRendered?.values.find((value) => value instanceof secondImported.FilesRuntime),
          },
          viewerProbe: {
            firstAssetsUnavailable: await stat(join(firstBrowserRoot, "assets")).then(() => false, () => true),
            secondLoaderSucceeded: typeof secondDependencies.EditorView === "function",
            rendered: codeViewer.shadowRoot?.querySelector(".cm-editor") != null,
            text: codeViewer.shadowRoot?.textContent ?? "",
          },
        };
      });
      expect(builtModule.default).toMatchObject({ apiVersion: 6, name: "Files" });
      expect(secondBuiltModule.default).toMatchObject({ apiVersion: 6, name: "Files" });
      expect(secondBuiltModule.FilesRuntime).not.toBe(builtModule.FilesRuntime);
      expect(registrations.panelMachineIds).toEqual(["remote-1", "remote-2"]);
      expect(registrations.firstElementConstructor).toBeDefined();
      expect(registrations.secondElementConstructor).toBe(registrations.firstElementConstructor);
      expect(registrations.firstCodeViewerConstructor).toBeDefined();
      expect(registrations.secondCodeViewerConstructor).toBe(registrations.firstCodeViewerConstructor);
      expect(registrations.firstContextBound).toBe(true);
      expect(registrations.secondContextBound).toBe(true);
      expect(registrations.firstRuntime).toBeInstanceOf(builtModule.FilesRuntime);
      expect(registrations.secondRuntime).toBeInstanceOf(secondBuiltModule.FilesRuntime);
      expect(registrations.secondRuntime).not.toBe(registrations.firstRuntime);
      expect(viewerProbe).toMatchObject({
        firstAssetsUnavailable: true,
        secondLoaderSucceeded: true,
        rendered: true,
      });
      expect(viewerProbe.text).toContain("selectedOnRemoteB");
      expect(typeof secondBuiltModule.filesIconUrl).toBe("string");
      expect((await stat(fileURLToPath(secondBuiltModule.filesIconUrl))).isFile()).toBe(true);

      let bytes = 0;
      for (const file of packageFiles) bytes += (await stat(join(target, file))).size;
      expect(bytes).toBeLessThan(PI_WEB_PLUGIN_ARTIFACT_MAX_BYTES);
      expect(await recursiveEntryCount(target)).toBeLessThan(PI_WEB_PLUGIN_ARTIFACT_MAX_ENTRIES);

    });
  });
});

async function bundledServerPlugins(pluginsRoot) {
  const plugins = [];
  for (const entry of await readdir(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const metadata = JSON.parse(await readFile(join(pluginsRoot, entry.name, "package.json"), "utf8"));
    if (!isRecord(metadata)) throw new Error(`Bundled plugin package metadata is invalid: ${entry.name}`);
    const piWeb = metadata["piWeb"];
    if (!isRecord(piWeb)) continue;
    const declarations = piWeb["plugins"];
    if (!Array.isArray(declarations)) throw new Error(`Bundled plugin declarations are invalid: ${entry.name}`);
    for (const declaration of declarations) {
      if (!isRecord(declaration)) throw new Error(`Bundled plugin declaration is invalid: ${entry.name}`);
      const serverModule = declaration["serverModule"];
      if (serverModule === undefined) continue;
      const id = declaration["id"];
      if (typeof id !== "string" || typeof serverModule !== "string") {
        throw new Error(`Bundled server plugin declaration is invalid: ${entry.name}`);
      }
      plugins.push({ packageDirectory: entry.name, id, serverModule, moduleType: metadata["type"] });
    }
  }
  return plugins.sort(
    (left, right) =>
      left.packageDirectory.localeCompare(right.packageDirectory) ||
      left.id.localeCompare(right.id) ||
      left.serverModule.localeCompare(right.serverModule)
  );
}
function runNpm(args, cwd, timeoutMs = 30_000) {
  const npmExecPath = process.env["npm_execpath"];
  if (npmExecPath === undefined || npmExecPath.length === 0) {
    throw new Error("npm_execpath is required to verify npm package contents");
  }
  return execUtf8(process.execPath, [npmExecPath, ...args], cwd, timeoutMs);
}
function execUtf8(file, args, cwd, timeoutMs) {
  return new Promise((resolvePromise, reject) => {
    execFile(file, args, { cwd, encoding: "utf8", maxBuffer: 10 * 1024 * 1024, timeout: timeoutMs }, (error, stdout) => {
      if (error !== null) {
        reject(error instanceof Error ? error : new Error("Command failed"));
        return;
      }
      resolvePromise(stdout);
    });
  });
}
function packageFilePaths(output) {
  const parsed = JSON.parse(output);
  if (!Array.isArray(parsed) || parsed.length !== 1) throw new Error("npm pack returned an unexpected result");
  const packResult = parsed[0];
  if (!isRecord(packResult)) throw new Error("npm pack result was not an object");
  const filesValue = packResult["files"];
  if (!Array.isArray(filesValue)) throw new Error("npm pack result did not include files");
  const files = filesValue;
  return files.map((file) => {
    if (!isRecord(file) || typeof file["path"] !== "string") {
      throw new Error("npm pack returned an invalid file entry");
    }
    return file["path"];
  });
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function missingRelativeModules(root, entrypoints) {
  const missing = [];
  const seen = new Set();
  async function walk(file) {
    if (seen.has(file)) return;
    seen.add(file);
    let source;
    try {
      source = await readFile(file, "utf8");
    } catch {
      missing.push(relative(root, file).split(sep).join("/"));
      return;
    }
    for (const specifier of moduleSpecifiers(source)) {
      if (!specifier.startsWith(".")) continue;
      await walk(resolve(dirname(file), specifier));
    }
  }
  for (const entry of entrypoints) await walk(resolve(root, entry));
  return missing.sort((left, right) => left.localeCompare(right));
}

function moduleSpecifiers(source) {
  // Dependency scanning is the contract here, not a full AST for multi-MB bundles.
  // Leave CommonJS/AMD detection off: bundled shims can contain require/define,
  // whereas this check has always covered ESM imports and re-exports only.
  return ts.preProcessFile(source, true, false).importedFiles.map((file) => file.fileName);
}

async function recursiveFiles(root, base = root) {
  const files = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...await recursiveFiles(path, base));
    else if (entry.isFile()) files.push(relative(base, path).split(sep).join("/"));
  }
  return files.sort((left, right) => left.localeCompare(right));
}

async function recursiveEntryCount(root) {
  let count = 0;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    count += 1;
    if (entry.isDirectory()) count += await recursiveEntryCount(join(root, entry.name));
  }
  return count;
}

function builtWorkspacePanelContext(machineId) {
  return {
    state: {},
    machine: { id: machineId, name: machineId, kind: "remote" },
    workspace: { id: "workspace-1", projectId: "project-1", path: "/repo", label: "repo", isMain: true },
    files: {
      capabilityVersion: 1,
      defaultUploadFolder: ".pi-web/uploads",
      maxInlinePreviewBytes: 1024,
      readFile: () => Promise.reject(new Error("not used")),
      listFiles: () => Promise.reject(new Error("not used")),
      writeFile: () => Promise.reject(new Error("not used")),
      deleteFile: () => Promise.reject(new Error("not used")),
      moveFile: () => Promise.reject(new Error("not used")),
      previewUrl: () => "about:blank",
      downloadUrl: () => "about:blank",
      uploadFile: () => { throw new Error("not used"); },
    },
    host: { requestRender: () => undefined },
    prompt: { insertText: () => undefined, getText: () => "", getSelection: () => null },
    terminal: { open: () => undefined, runCommand: () => Promise.reject(new Error("not used")) },
    navigation: { version: 1, contributionId: "files:workspace.files", query: {}, set: () => undefined },
  };
}

async function waitFor(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolvePromise) => { setTimeout(resolvePromise, 10); });
  }
  throw new Error(`Timed out after ${String(timeoutMs)}ms waiting for built browser behavior`);
}

async function withBrowserGlobals(action) {
  const browser = new Window({ url: "http://localhost/" });
  const names = [
    "window",
    "document",
    "customElements",
    "Window",
    "HTMLElement",
    "HTMLDivElement",
    "HTMLDialogElement",
    "HTMLInputElement",
    "Element",
    "Node",
    "Text",
    "ShadowRoot",
    "Document",
    "DocumentFragment",
    "Range",
    "Selection",
    "CSSStyleSheet",
    "CSS",
    "DOMRect",
    "DOMRectReadOnly",
    "MutationObserver",
    "ResizeObserver",
    "EventTarget",
    "CustomEvent",
    "Event",
    "FocusEvent",
    "KeyboardEvent",
    "MouseEvent",
    "InputEvent",
    "CompositionEvent",
    "File",
    "DOMException",
    "navigator",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ];
  const ownersKey = Symbol.for("pi-web.files.custom-element-owners.v1");
  const previousOwners = Object.getOwnPropertyDescriptor(globalThis, ownersKey);
  Reflect.deleteProperty(globalThis, ownersKey);
  const previous = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of names) {
    let value = name === "window" ? browser : name === "document" ? browser.document : browser[name];
    if (typeof value === "function" && ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"].includes(name)) {
      value = value.bind(browser);
    }
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  try {
    return await action();
  } finally {
    for (const name of names) {
      const descriptor = previous.get(name);
      if (descriptor === undefined) delete globalThis[name];
      else Object.defineProperty(globalThis, name, descriptor);
    }
    if (previousOwners === undefined) Reflect.deleteProperty(globalThis, ownersKey);
    else Object.defineProperty(globalThis, ownersKey, previousOwners);
    await browser.happyDOM.abort();
  }
}
