// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, configApi, piPackagesApi, pluginsApi } from "../api";
import { SettingsDialog, settingsDialogMessages } from "./SettingsDialog";
import * as themeCatalog from "../themeCatalog";
import { builtInThemeCatalog } from "../themeCatalog.testSupport";
import { configResponse, pluginsResponse, remoteMachine, secondRemoteMachine } from "./SettingsDialog.testSupport";
import type { SettingsMcpPanel } from "./settings/SettingsMcpPanel";

beforeEach(() => {
  vi.spyOn(themeCatalog, "loadThemeCatalog").mockResolvedValue(builtInThemeCatalog());
  vi.spyOn(configApi, "config").mockResolvedValue(configResponse({}));
  vi.spyOn(pluginsApi, "plugins").mockResolvedValue(pluginsResponse([]));
  vi.spyOn(piPackagesApi, "packages").mockResolvedValue({ packages: [] });
  vi.spyOn(api, "mcpAuthServers").mockResolvedValue({ servers: [{ name: "docs" }] });
});

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

async function settle(dialog: SettingsDialog): Promise<void> {
  await dialog.updateComplete;
  await dialog.updateComplete;
  const panel = dialog.shadowRoot?.querySelector("settings-mcp-panel");
  await panel?.updateComplete;
  await panel?.updateComplete;
}

function panel(dialog: SettingsDialog): SettingsMcpPanel {
  const result = dialog.shadowRoot?.querySelector("settings-mcp-panel");
  if (!result) throw new Error("Missing MCP panel");
  return result;
}

async function mount(section: "general" | "files" = "general"): Promise<SettingsDialog> {
  const dialog = new SettingsDialog();
  dialog.section = section;
  dialog.machine = remoteMachine;
  dialog.machines = [remoteMachine, secondRemoteMachine];
  dialog.mcpContext = { session: { id: "session-a", cwd: "/workspace/a" }, machineId: remoteMachine.id };
  dialog.onMcpAuth = vi.fn();
  dialog.onNavigate = (section) => { dialog.section = section; };
  document.body.append(dialog);
  await settle(dialog);
  return dialog;
}

async function openMcp(dialog: SettingsDialog): Promise<HTMLButtonElement> {
  const nav = Array.from(dialog.shadowRoot?.querySelectorAll<HTMLButtonElement>("nav button") ?? [])
    .find((button) => button.textContent.trim() === settingsDialogMessages.t("mcp"));
  if (!nav) throw new Error("Missing MCP navigation");
  nav.click();
  await settle(dialog);
  return nav;
}

async function selectMachine(dialog: SettingsDialog, id: string): Promise<void> {
  const select = dialog.shadowRoot?.querySelector<HTMLSelectElement>("#settings-machine");
  if (!select) throw new Error("Missing machine selector");
  select.value = id;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await settle(dialog);
}

describe("settings MCP integration", () => {
  it("navigates to MCP and forwards server actions with their origin", async () => {
    const dialog = await mount();
    const nav = await openMcp(dialog);
    expect(dialog.section).toBe("mcp");
    expect(nav.getAttribute("aria-current")).toBe("page");
    const login = panel(dialog).shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Login to docs"]');
    if (!login) throw new Error("Missing login");
    login.click();
    expect(dialog.onMcpAuth).toHaveBeenCalledWith("login", "docs", dialog.mcpContext);
  });

  it("keeps MCP on the open session's machine even when settings targets another machine", async () => {
    const dialog = await mount("files");
    await selectMachine(dialog, secondRemoteMachine.id);
    expect(dialog.shadowRoot?.querySelector<HTMLSelectElement>("#settings-machine")?.value).toBe(secondRemoteMachine.id);
    dialog.machine = secondRemoteMachine;
    await settle(dialog);
    expect(api.mcpAuthServers).not.toHaveBeenCalled();
    await openMcp(dialog);
    expect(dialog.shadowRoot?.querySelector("#settings-machine")).toBeNull();
    expect(panel(dialog).context).toBe(dialog.mcpContext);
    expect(panel(dialog).shadowRoot?.textContent).toContain(remoteMachine.name);
    expect(panel(dialog).shadowRoot?.textContent).not.toContain(secondRemoteMachine.name);
    expect(api.mcpAuthServers).toHaveBeenCalledExactlyOnceWith(dialog.mcpContext?.session, remoteMachine.id);
  });

  it("removes controls when the parent withdraws an archived or missing session", async () => {
    const dialog = await mount();
    await openMcp(dialog);
    dialog.mcpContext = undefined;
    await settle(dialog);
    expect(panel(dialog).context).toBeUndefined();
    expect(panel(dialog).shadowRoot?.querySelector("li")).toBeNull();
  });
});
