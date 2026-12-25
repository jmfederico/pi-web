import { activationServices, workspaceHelpers } from "../pluginHelpers";
import { LocalizationService } from "../../src/client/src/localization/service";
import { createPluginLocalization } from "../../src/client/src/plugins/localization";
import { html, render } from "lit";
import type { WorkspacePanelContextV6 } from "../../src/plugin-api";
import { ChatView } from "../../src/client/src/components/ChatView";
import { WorkspacePanel } from "../../src/client/src/components/WorkspacePanel";
import { normalizeMessages } from "../../src/client/src/chatMessages";
import { adaptPublicPlugin } from "../../src/client/src/plugins/publicContext";
import { PluginRegistry } from "../../src/client/src/plugins/registry";
import plugin from "../../pi-packages/relays-beta/browser/pi-web-plugin";
import "../../pi-web-plugins/themes/assets/classic.css";

const registry = new PluginRegistry();
const lifetime = new AbortController();
const activation = plugin.activate({ apiVersion: 6, ...activationServices, pluginId: "relays-beta", runtimePluginId: "relays-beta", signal: lifetime.signal, lifetimeSignal: lifetime.signal, html, svg: html,
  localization: createPluginLocalization(new LocalizationService(), "relays-beta", "relays-beta", lifetime.signal) });
activation.start({ signal: lifetime.signal, capabilities: { resolve: (token) => token.parse(registry.markdownRendering) } });
const [contribution] = activation.contributions.workspacePanels;
if (!contribution) throw new Error("Missing beta Relay panel");

const panel = new WorkspacePanel();
panel.style.cssText = "width: min(100%, 400px); height: 65dvh; border: 1px solid var(--pi-border); box-sizing: border-box";
panel.hideToolTabs = true;
document.body.style.cssText = "margin: 0; background: var(--pi-bg); color: var(--pi-text)";
document.body.append(panel);
const root = ".pi-web/relays";
const otherRelay = "follow-up-with-an-unusually-long-but-valid-relay-name";
const documents = new Map([
  [`${root}/draft/status.md`, "# Draft status\n\nWaiting for approval."],
  [`${root}/draft/charter.md`, "# Draft charter\n\nFinish the documented work."],
  [`${root}/${otherRelay}/status.md`, "# Follow-up status\n\nLeg 2."],
  [`${root}/${otherRelay}/charter.md`, "# Follow-up charter\n\n" + "LongReference".repeat(90)],
  [`${root}/${otherRelay}/log.md`, "# Follow-up log\n\nFirst checkpoint."],
  [`${root}/${otherRelay}/notes/checks/summary.txt`, "# Plain text notes"],
]);
let empty = false;
let relayQuery: string | undefined;
const mainWorkspace = { id: "main", path: "/fixture/main", projectId: "fixture", label: "Main", isMain: true };
const context: WorkspacePanelContextV6 = {
  machine: { id: "local", kind: "local", name: "Local" },
  workspace: mainWorkspace,
  state: {},
  navigation: { contributionId: "relays-beta:workspace.relays", query: {}, set: () => undefined, patch: () => undefined },
  helpers: {
    ...workspaceHelpers("relays-beta", { machineId: "local", projectId: mainWorkspace.projectId, workspaceId: mainWorkspace.id }, lifetime.signal, {
      listFiles(path) {
        if (empty) return Promise.reject(new Error("Path does not exist"));
        if (path === root) return Promise.resolve({ path, scannedAt: "", truncated: false, entries: [
          { name: "draft", path: `${root}/draft`, type: "directory", modifiedAt: "2026-01-01T00:00:00Z" },
          { name: otherRelay, path: `${root}/${otherRelay}`, type: "directory", modifiedAt: "2026-02-01T00:00:00Z" },
          { name: "linked", path: `${root}/linked`, type: "symlink" },
        ] });
        const entries = new Map<string, "directory" | "file">();
        for (const file of documents.keys()) {
          if (!file.startsWith(`${path}/`)) continue;
          const [name, rest] = file.slice(path.length + 1).split("/");
          if (name !== undefined) entries.set(name, rest === undefined ? "file" : "directory");
        }
        return Promise.resolve({ path, scannedAt: "", truncated: false, entries: [...entries].map(([name, type]) => ({ name, path: `${path}/${name}`, type })) });
      },
      readFile(path) {
        const content = documents.get(path);
        if (empty || content === undefined) return Promise.reject(new Error("Path does not exist"));
        return Promise.resolve({ path, content, encoding: "utf8", size: content.length, modifiedAt: "", truncated: false, binary: false });
      },
    }),
    requestRender: () => { panel.requestUpdate(); },
    navigate(destination) {
      if (destination.view !== "workspace" || destination.tool !== id || destination.workspaceId !== mainWorkspace.id) {
        return Promise.reject(new Error("Unexpected Relay navigation destination"));
      }
      const value = destination.query?.["relay"];
      if (typeof value !== "string") return Promise.reject(new Error("Missing Relay navigation target"));
      relayQuery = value;
      showWorkspace();
      return Promise.resolve();
    },
  },
};
const id = "relays-beta:workspace.relays";
const showWorkspace = (): void => {
  const workspace = empty ? { ...mainWorkspace, id: "empty", path: "/fixture/empty", label: "Empty" } : mainWorkspace;
  panel.workspace = { ...workspace, effectiveConfig: {} };
  panel.panels = [{ id, title: contribution.title, render: () => contribution.render({ ...context, workspace,
    navigation: { ...context.navigation, query: relayQuery === undefined || empty ? {} : { relay: relayQuery },
      set(key, value) {
        if (key !== "relay" || typeof value !== "string") throw new Error("Unexpected Relay selection");
        relayQuery = value;
        showWorkspace();
      } },
  }) }];
  panel.tool = id;
};
const switchWorkspace = document.createElement("button");
switchWorkspace.textContent = "Switch workspace";
switchWorkspace.onclick = () => { empty = !empty; showWorkspace(); };
const updateStatus = document.createElement("button");
updateStatus.textContent = "Save status externally";
updateStatus.onclick = () => {
  documents.set(`${root}/${otherRelay}/status.md`, "# Follow-up complete\n\nThe work was verified.");
  void contribution.onInvalidate?.(context, { reason: "agent-activity", resources: ["workspace.files"] });
};
const sessionRows = document.createElement("div");
const [sessionLabel] = activation.contributions.sessionLabels;
if (sessionLabel === undefined) throw new Error("Missing Relay session label");
const linkedSession = { id: "linked-session", cwd: mainWorkspace.path, name: "Renamed conversation", pending: false, archived: false,
  metadata: { "@jmfederico/pi-relays-beta": { version: 1, sessionId: "linked-session", name: "draft" } } };
const unrelatedSession = { ...linkedSession, id: "separate-session", name: "Relay draft", metadata: {} };
render(html`${[linkedSession, unrelatedSession].map((session) => html`<div>${session.name}
  ${sessionLabel.items({ ...context, session, helpers: { ...context.helpers, target: { ...context.helpers.target, sessionId: session.id } } }).map((item) => item.render())}</div>`)}`, sessionRows);
document.body.prepend(switchWorkspace, updateStatus, sessionRows);
const chat = new ChatView();
chat.style.cssText = "display: block; width: min(100%, 400px); height: 320px; border: 1px solid var(--pi-border); box-sizing: border-box; margin-top: 12px";
chat.sessionId = "linked-session";
chat.machineId = "local";
await registry.register({ id: "relays-beta", plugin: adaptPublicPlugin(plugin) });
chat.transcriptRenderers = registry.getTranscriptRenderers("local");
chat.messages = normalizeMessages([
  {
    role: "custom", customType: "relay-beta.v1", display: true, entryId: "relay-leg",
    content: "Bootstrap instructions hidden in marker.",
    details: { kind: "relay-beta.v1", name: "draft", phase: "active", leg: 1 },
  },
  {
    role: "custom", customType: "relay-beta.v1", display: true, entryId: "relay-complete",
    content: [
      "The work is split into two PRs.",
      "",
      "| Order | PR | Contents | CI and review |",
      "|---|---|---|---|",
      "| 1 | [#1567](https://example.test/pull/1567) | Only the bank deltas, 0393-0396 | Green, approved |",
      "| 2 | [#1550](https://example.test/pull/1550) | The feature implementation with a wide verification note | Green, approved |",
      "",
      "**How to merge**",
      "1. Merge #1567 and let it deploy.",
      "2. Sync #1550 with `main`, then merge it.",
    ].join("\n"),
    details: { kind: "relay-beta.v1", name: "draft", phase: "complete", leg: 2 },
  },
]);
document.body.append(chat);
showWorkspace();
window.addEventListener("pagehide", () => { lifetime.abort(); void registry.dispose(); }, { once: true });
