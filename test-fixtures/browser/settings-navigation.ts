import { css, html, LitElement } from "lit";
import { property } from "lit/decorators.js";
import { api, configApi, piPackagesApi, pluginsApi, type Machine, type PiWebConfigResponse, type PiWebConfigValues } from "../../src/client/src/api";
import { SettingsDialog } from "../../src/client/src/components/SettingsDialog";
import type { SettingsGeneralPanel } from "../../src/client/src/components/settings/SettingsGeneralPanel";
import { uiFormStyles } from "../../src/client/src/components/ui/formStyles";
import { PiWebApp } from "../../src/client/src/components/PiWebApp";
import { saveNavigationPreferences } from "../../src/client/src/navigationPreferences";
import type { RestartDialog } from "../../src/client/src/components/RestartDialog";
import { RestartController } from "../../src/client/src/controllers/restartController";
import { initialAppState } from "../../src/client/src/appState";
import { readSettingsSection } from "../../src/client/src/settingsRoute";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

const parameters = new URLSearchParams(location.search);
const routeSection = readSettingsSection();
const target = parameters.get("target") ?? (routeSection === undefined ? "host-access" : undefined);
const noticesMode = parameters.has("notices");
const machineDetailsMode = parameters.get("machineDetails");
const useAppShell = noticesMode || machineDetailsMode !== null;
const gateway: Machine = { id: "local", name: "Fixture Gateway", kind: "local", createdAt: "fixture", updatedAt: "fixture" };
const remote: Machine = { id: "remote", name: "Fixture Remote", nameOverride: "Fixture Remote", baseUrl: "https://remote.example.test", kind: "remote", createdAt: "fixture", updatedAt: "fixture" };
let remoteConfig: PiWebConfigValues = { installationName: "Remote installation", uploads: { defaultFolder: "remote/uploads" } };
const machineIdentityReads: string[] = [];
const configLoad = deferred();
const configSave = deferred();
const configUpdates: Parameters<typeof configApi.updateConfig>[0][] = [];
let response: PiWebConfigResponse = {
  path: "/fixture/config.json", exists: true,
  config: { port: 8504, allowedHosts: ["fixture.local"] },
  effectiveConfig: { port: 8504, allowedHosts: ["fixture.local"], ...(parameters.has("locked") ? { hostAccess: { mode: "restricted", hosts: ["fixture.local"] } as const } : {}) },
  activeHostAccess: null,
  configSources: { "/shortcuts": "config" },
  envOverrides: { host: false, port: false, allowedHosts: false, spawnSessions: false, subsessions: false, sessionMessages: false, askUser: false },
  ...(parameters.has("locked") ? { enforcedSettings: { "/hostAccess": "PI_WEB_HOST_ACCESS" } } : {}),
};

// Replace public API collaborators only; all dialog, panel, modal and target
// navigation code is real. The test controls completion rather than sleeping.
configApi.config = async (machineId = gateway.id) => {
  await configLoad.promise;
  if (machineId === gateway.id) return response;
  if (machineId !== remote.id) throw new Error(`Unknown fixture machine: ${machineId}`);
  return { ...response, path: "/remote/config.json", config: remoteConfig, effectiveConfig: remoteConfig };
};
configApi.updateConfig = async (update, machineId = gateway.id) => {
  if (machineId !== gateway.id && (machineDetailsMode !== "remote" || machineId !== remote.id)) throw new Error(`Unexpected config write for ${machineId}`);
  configUpdates.push(structuredClone(update));
  if (machineId === remote.id) {
    remoteConfig = { ...remoteConfig, ...update.set };
    if (update.unset?.includes("/installationName") === true) delete remoteConfig.installationName;
    return configApi.config(machineId);
  }
  document.body.dataset["save"] = "pending";
  await configSave.promise;
  response = { ...response, config: { ...response.config, ...update.set }, effectiveConfig: { ...response.effectiveConfig, ...update.set } };
  document.body.dataset["save"] = "complete";
  return response;
};
pluginsApi.plugins = () => Promise.resolve({
  lifecycleVersion: 2,
  plugins: parameters.has("packageInventory") ? [
    { id: "fixture-tools-web", source: "npm:@fixture/tools", scope: "user", machineSpecific: false, enabled: true, discovered: true, conflict: false },
    ...["alpha", "beta"].map(id => ({ id, source: "npm:multi", scope: "user" as const, machineSpecific: false, enabled: id === "alpha", discovered: true, conflict: false })),
    { id: "fixture-standalone", source: "bundled", scope: "bundled", machineSpecific: false, enabled: true, discovered: true, conflict: false },
  ] : [],
  diagnostics: [],
  serverRuntime: { status: "available", terminalMode: "recovery-disabled", restartRequired: false, recovery: {
    showSafeStart: "", bundledOnly: "", noServerPlugins: "", clearSafeStart: "",
  } },
});
piPackagesApi.checkUpdates = (machineId) => {
  document.body.dataset["checkedPackages"] = machineId;
  return Promise.resolve({ updates: [{ source: "npm:@fixture/tools", scope: "user" }] });
};
piPackagesApi.packages = () => Promise.resolve({ packages: parameters.has("packageInventory") ? [
  { source: "npm:@fixture/tools", scope: "user", filtered: false, installedPath: `/fixture/${"long-path-segment".repeat(10)}/tools` },
  { source: "npm:@fixture/pi-only", scope: "user", filtered: false },
  { source: "/usr/local/lib/node_modules/@jmfederico/pi-web/dist/pi-packages/workflows", declaredName: "@jmfederico/pi-web-workflows", scope: "user", filtered: false },
  { source: "npm:multi", scope: "user", filtered: false },
] : [], installableKnownPackages: parameters.has("packageInventory") ? [
  { id: "@jmfederico/pi-relay", source: "/fixture/relays", label: "Relays", description: "Relay prompts" },
] : [] });
api.machine = (machineId) => {
  machineIdentityReads.push(machineId);
  return Promise.resolve(machineId === remote.id ? remote : { ...gateway, name: response.config.installationName ?? gateway.name });
};
api.runtime = (machineId) => Promise.resolve({ machineId, ok: true, checkedAt: "fixture", capabilities: [] });
api.mcpAuthServers = (session, machineId) => Promise.resolve({
  servers: machineId === gateway.id && session.id === "fixture-session" ? [{ name: "Fixture session server" }] : [],
});
const terminalLaunches: { command: string; title: string }[] = [];
const restartTargets: { machineId: string; services: string }[] = [];

// An extra consumer of the public target convention, placed in the real
// General panel's appearance slot. No copy of the target-navigation algorithm.
class FixtureSettingsPanel extends LitElement {
  @property({ type: Boolean }) ready = false;
  static override styles = [uiFormStyles, css`
    :host { display: block; padding: 16px; }
    .preceding-content { min-height: 100dvh; }
  `];
  override render() {
    return html`<div class="preceding-content">Additional settings above the destination</div>
      ${this.ready ? html`<div data-settings-target="fixture-preference" tabindex="-1" role="group" aria-label="Fixture preference">
        <label class="ui-form-field">Fixture preference
          <select class="ui-input"><option>First</option><option>Second</option></select>
        </label>
      </div>` : null}`;
  }
}
customElements.define("fixture-settings-panel", FixtureSettingsPanel);

const style = document.createElement("style");
style.textContent = `
  :root { color-scheme: dark; --pi-bg: #161616; --pi-surface: #252525; --pi-text: #eee; --pi-text-bright: #fff; --pi-border: #555; --pi-border-muted: #444; --pi-muted: #aaa; --pi-accent: #aaf; --pi-overlay: #0008; }
  body { margin: 0; background: var(--pi-bg); color: var(--pi-text); font: 14px system-ui; }
`;
document.head.append(style);
// Match the app's full-viewport shadow host without starting PiWebApp or services.
const host = document.createElement("main");
host.style.cssText = "position: fixed; inset: 0; height: 100dvh; overflow: hidden;";
const application = host.attachShadow({ mode: "open" });
document.body.append(host);
const opener = document.createElement("button");
opener.textContent = "Open settings";
if (!useAppShell) application.append(opener);
let app: PiWebApp | undefined;
let dialog: SettingsDialog | undefined;
let extraPanel: FixtureSettingsPanel | undefined;
opener.addEventListener("click", () => { void openSettings(); });
async function openSettings(): Promise<void> {
  dialog = new SettingsDialog();
  dialog.currentHostname = parameters.get("hostname") ?? location.hostname;
  dialog.target = target;
  dialog.section = routeSection ?? (target === "fixture-preference" ? "general" : "network");
  dialog.machines = [gateway, remote];
  dialog.machine = gateway;
  dialog.mcpContext = { machineId: gateway.id, session: { id: "fixture-session", cwd: "/repo" } };
  dialog.onClose = () => { dialog?.remove(); };
  dialog.onNavigate = (section) => { if (dialog) dialog.section = section; };
  dialog.onConfigSaved = (config) => { document.body.dataset["savedPort"] = String(config.port); };
  dialog.onRestart = (machineId, services) => {
    restartTargets.push({ machineId, services });
    return Promise.resolve();
  };
  application.append(dialog);
  await dialog.updateComplete;
  if (target === "fixture-preference") {
    const panel = dialog.renderRoot.querySelector<SettingsGeneralPanel>("settings-general-panel");
    if (!panel) throw new Error("General panel did not mount");
    extraPanel = new FixtureSettingsPanel();
    extraPanel.slot = "appearance";
    panel.append(extraPanel);
    await extraPanel.updateComplete;
  }
  document.body.dataset["opened"] = "true";
}

// Let Lit's nested asynchronous updates and target traversal finish before
// asserting a negative (no focus theft). These are paint barriers, not delays.
async function painted(): Promise<void> {
  await app?.updateComplete;
  await (app?.shadowRoot?.querySelector<SettingsDialog>("settings-dialog") ?? dialog)?.updateComplete;
  await new Promise<void>((resolve) => { requestAnimationFrame(() => { requestAnimationFrame(() => { resolve(); }); }); });
}

declare global {
  interface Window {
    settingsNavigationFixture: {
      releaseConfig: () => Promise<void>;
      rerender: () => Promise<void>;
      releaseSave: () => Promise<void>;
      configUpdates: () => typeof configUpdates;
      machineIdentityReads: () => string[];
      selection: () => { session: unknown; workspace: unknown };
      terminalLaunches: () => { command: string; title: string }[];
      restartTargets: () => { machineId: string; services: string }[];
    };
  }
}
window.settingsNavigationFixture = {
  releaseConfig: async () => {
    if (extraPanel) extraPanel.ready = true;
    configLoad.resolve();
    await painted();
  },
  rerender: async () => {
    if (!dialog) throw new Error("Settings is not open");
    dialog.actions = [...dialog.actions];
    await painted();
  },
  releaseSave: async () => { configSave.resolve(); await painted(); },
  configUpdates: () => configUpdates,
  machineIdentityReads: () => machineIdentityReads,
  terminalLaunches: () => terminalLaunches,
  restartTargets: () => restartTargets,
  selection: () => {
    const state: unknown = Reflect.get(app ?? {}, "state");
    if (typeof state !== "object" || state === null || !("selectedSession" in state) || !("selectedWorkspace" in state)) {
      throw new Error("Expected mounted app selection");
    }
    return { session: state.selectedSession, workspace: state.selectedWorkspace };
  },
};

if (useAppShell) {
  // Keep the actual shell, plugin registration, Notices navigation, Settings
  // action and config callbacks. Omit only unrelated transport/discovery startup;
  // loadClientConfig still reads through the public fake config API above.
  class FixtureNoticesApp extends PiWebApp {
    override connectedCallback(): void { LitElement.prototype.connectedCallback.call(this); }
  }
  customElements.define("fixture-notices-app", FixtureNoticesApp);
  saveNavigationPreferences({ pinnedIds: ["chat", "core:notices"], mobileCollapsed: false });
  app = new FixtureNoticesApp();
  if (machineDetailsMode === "locked") {
    response = { ...response, config: { ...response.config, installationName: "Saved name" },
      effectiveConfig: { ...response.effectiveConfig, installationName: "Enforced name" }, enforcedSettings: { "/installationName": "PI_WEB_INSTALLATION_NAME" } };
  }
  const state = { ...initialAppState(), machines: machineDetailsMode === "remote" ? [gateway, remote] : [gateway], selectedMachine: gateway };
  if (parameters.has("chat")) {
    const workspace = { id: "workspace", projectId: "project", path: "/repo", label: "main", isMain: true, effectiveConfig: {} };
    const session = { id: "session", path: "/repo/session.jsonl", cwd: "/repo", name: "Current chat", created: "now", modified: "now", messageCount: 1, firstMessage: "hello" };
    state.selectedWorkspace = workspace;
    state.workspaces = [workspace];
    state.selectedSession = session;
    state.sessions = [session];
    state.mainView = "chat";
    response.effectiveConfig.shortcuts = { "core:prompt.focus": "w ." };
  }
  Reflect.set(app, "state", state);
  Reflect.set(app, "restarts", new RestartController({
    loadCommands: () => Promise.resolve({ restartWeb: "pi-web-docker --dev restart-web" }),
    confirm: (request) => {
      const restart = app?.renderRoot.querySelector<RestartDialog>("restart-dialog");
      if (!restart) throw new Error("Missing restart dialog");
      return restart.show(request);
    },
    launch: (_machineId, command, title) => {
      terminalLaunches.push({ command, title });
      return Promise.resolve();
    },
  }));
  application.append(app);
  // The fixture skips connectedCallback, including the app's keyboard listener.
  const onKeyDown: unknown = Reflect.get(app, "onKeyDown");
  if (typeof onKeyDown !== "function") throw new Error("Missing app keyboard handler");
  window.addEventListener("keydown", (event) => { Reflect.apply(onKeyDown, app, [event]); }, { capture: true });
  const resetSequence: unknown = Reflect.get(app, "resetKeyboardSequence");
  if (typeof resetSequence !== "function") throw new Error("Missing keyboard reset handler");
  window.addEventListener("pointerdown", (event) => { Reflect.apply(resetSequence, app, [event]); }, { capture: true });
  window.addEventListener("focusin", (event) => { Reflect.apply(resetSequence, app, [event]); });
  configLoad.resolve();
  const load: unknown = Reflect.get(app, "loadClientConfig");
  if (typeof load !== "function") throw new Error("Missing gateway config loading boundary");
  await Reflect.apply(load, app, []);
  if (parameters.has("chat")) {
    const loadPlugins: unknown = Reflect.get(app, "loadExternalPlugins");
    if (typeof loadPlugins !== "function" || await Reflect.apply(loadPlugins, app, []) !== true) {
      throw new Error("Could not load the sidebar fixture manifest");
    }
  }
  await app.updateComplete;
  document.body.dataset["ready"] = "true";
}
window.addEventListener("pagehide", () => { dialog?.remove(); app?.remove(); }, { once: true });
