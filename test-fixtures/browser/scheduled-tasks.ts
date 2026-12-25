import { machineHelpers } from "../pluginHelpers";
import { html, render } from "lit";
import type { ApplicationPanelContextV6, JsonValue } from "../../src/plugin-api";
import plugin from "../../pi-packages/scheduled-tasks/browser/pi-web-plugin";
import { LocalizationService } from "../../src/client/src/localization/service";
import { createPluginLocalization } from "../../src/client/src/plugins/localization";
import { stylesheetIntegrationCapability } from "../../src/client/src/plugins/styles";
import { patchContributionQueryRecord, readContributionQuery, readContributionQueryRecord, writeContributionQueryRecord } from "../../src/client/src/namespacedQueryArgs";
import "../../pi-web-plugins/themes/assets/classic.css";

const lifetime = new AbortController();
const service = new LocalizationService({ development: true, preferences: { language: "en", formatLocale: "en-GB" } });
const localization = createPluginLocalization(service, "scheduled-tasks", "@jmfederico/pi-web-scheduled-tasks", lifetime.signal);
const activation = plugin.activate({ apiVersion: 6, selection: { getSnapshot: () => ({}), subscribe: () => () => undefined }, pluginId: "scheduled-tasks", runtimePluginId: "scheduled-tasks", signal: lifetime.signal, lifetimeSignal: lifetime.signal, localization, html, svg: html });
activation.start({ signal: lifetime.signal, capabilities: { resolve: (token) => token.parse(stylesheetIntegrationCapability) } });
const task = { id: "review", name: "Daily issue classification and compatibility review", revision: 2, projectId: "project-with-a-long-registered-id", workspaceId: "main-workspace", schedule: { kind: "cron", expression: "0 9 * * *" }, timezone: "Europe/Madrid", paused: false, archived: false, nextDue: "2026-10-02T07:00:00Z" };
const project = { id: task.projectId, name: "PI WEB", path: "/fixture/pi-web" };
const otherProject = { id: "dependency-project", name: "Dependency tools", path: "/fixture/dependencies" };
const workspace = { id: task.workspaceId, projectId: project.id, path: project.path, label: "Main", isMain: true };
const investigation = { ...workspace, id: "investigation-workspace", label: "Investigation", isMain: false };
const otherWorkspace = { ...workspace, projectId: otherProject.id, path: otherProject.path };
const execution = { id: "execution-review", task, trigger: "scheduled", createdAt: "2026-10-01T07:00:00Z", status: "completed", sessionId: "review-conversation", dispatchError: null, latestReport: { summary: "Reviewed 18 issues. Classified 4 new reports and recorded compatibility findings.\nShared notes: docs/compatibility.md\n" + "Detailed findings are available in the conversation. ".repeat(35) } };
const fixtureOptions = new URLSearchParams(location.search);
const longHistory = fixtureOptions.has("longHistory");
const request = (operation: string, input: JsonValue): Promise<JsonValue> => {
  if (operation === "overview") return Promise.resolve({ tasks: [
    { ...task, latestExecution: execution },
    { ...task, id: "backup", name: "Check the nightly backup", latestExecution: { ...execution, status: "errored", sessionId: "backup-conversation", latestReport: { summary: "The backup could not be verified. The storage service needs your attention before tonight’s run." } } },
    { ...task, id: "pending", projectId: otherProject.id, name: "Weekly dependency review", latestExecution: { ...execution, task: { ...task, projectId: otherProject.id }, status: "dispatched", latestReport: null } },
    { ...task, id: "paused", workspaceId: investigation.id, name: "One-off investigation", schedule: { kind: "once", at: "2026-10-03T08:00:00Z" }, paused: true, nextDue: null, latestExecution: null },
    { ...task, id: "archived", name: "Archived compatibility check", archived: true, latestExecution: null },
  ] });
  if (operation === "history") {
    if (longHistory && input !== null && typeof input === "object" && !Array.isArray(input) && !("taskId" in input)) {
      const offset = "offset" in input && input["offset"] === 20 ? 20 : 0;
      const executions = Array.from({ length: 20 }, (_, index) => ({
        ...execution, id: `run-${String(offset + index)}`,
        latestReport: { summary: `Review number ${String(offset + index + 1)}` + (index === 15 ? "\nAdditional findings.".repeat(100) : "") },
      }));
      return Promise.resolve({ executions, nextOffset: offset === 0 ? 20 : null, snapshot: 40 });
    }
    return Promise.resolve({ executions: [execution], nextOffset: null });
  }
  if (operation === "inspect") return Promise.resolve({ ...task, prompt: "Review new issues.\n" + "LongReference".repeat(60) });
  if (operation === "execution") return Promise.resolve({ ...execution, task: { ...task, prompt: "Review the issues saved for this run.\nRecord the findings." } });
  throw new Error(`Dashboard attempted non-read operation ${operation}`);
};
const helpers = machineHelpers("scheduled-tasks", { machineId: "local" }, lifetime.signal);
const context: ApplicationPanelContextV6 = {
  machine: { id: "local", name: "Local", kind: "local" },
  state: fixtureOptions.has("standalone") ? {} : { selectedProject: project, selectedWorkspace: workspace },
  helpers: { ...helpers, machine: {
    ...helpers.machine,
    catalog: { version: 1, machineId: "local", projects: { list: () => Promise.resolve([project, otherProject]), get: () => Promise.reject(new Error("unused")) }, workspaces: { list: (projectId) => Promise.resolve(projectId === project.id ? [workspace, investigation] : [otherWorkspace]), get: () => Promise.reject(new Error("unused")) }, sessions: { list: () => Promise.resolve([]), get: () => Promise.reject(new Error("unused")) } },
    backend: { machineId: "local", forScope: () => ({ request }) },
  },
    navigate: (destination) => { document.body.dataset["destination"] = JSON.stringify(destination); return Promise.resolve(); },
  },
};
const style = document.createElement("style");
style.textContent = `body { margin:0; background:var(--pi-bg); color:var(--pi-text); font-family:system-ui; }
#fixture { display:flex; box-sizing:border-box; width:${longHistory ? "100%" : "min(100%, 420px)"}; height:calc(100dvh - 48px); border-inline-end:1px solid var(--pi-border); }
#language { margin:8px; }`;
document.head.append(style);
const language = document.createElement("button"); language.id = "language"; language.textContent = "RTL";
language.onclick = () => { void service.setPreferences({ language: "ar-XB", formatLocale: "ar-EG" }); };
const container = document.createElement("main"); container.id = "fixture";
document.body.append(language, container);
const panel = activation.contributions.applicationPanels[0];
if (!panel) throw new Error("Missing panel");
const contributionId = "scheduled-tasks:scheduled-tasks.overview";
function renderPanel(): void {
  if (!panel) return;
  render(panel.render({
    ...context,
    navigation: {
      version: 1, contributionId, query: readContributionQuery(contributionId),
      set: (key, value, options) => { updateQuery({ [key]: value }, options); },
      patch: updateQuery,
    },
  }), container);
}
function updateQuery(values: Parameters<typeof patchContributionQueryRecord>[3], options?: { replace?: boolean | undefined }): void {
  const next = patchContributionQueryRecord(readContributionQueryRecord(), contributionId, [], values);
  if (writeContributionQueryRecord(next, options)) renderPanel();
}
window.addEventListener("popstate", renderPanel);
renderPanel();
window.addEventListener("pagehide", () => { lifetime.abort(); }, { once: true });
