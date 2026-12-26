import { machineHelpers } from "../../test-fixtures/pluginHelpers";
import { describe, expect, it, vi } from "vitest";
import type { PluginBackendScope, PluginPeer } from "@jmfederico/pi-web/plugin-api";
import { applicationTerminalContext, terminalBinding, terminalBindings } from "./TerminalContext";

const machine = { id: "remote", name: "Remote", kind: "remote" as const };
const base = machineHelpers("pi-web.terminal", { machineId: machine.id }, new AbortController().signal);

describe("Terminal application context", () => {
  it("keeps workspace navigation and distinct workspace/machine authority", () => {
    const workspace = { id: "workspace", projectId: "project", path: "/repo", label: "main", isMain: true };
    const navigation = { contributionId: "pi-web.terminal:workspace.terminal", query: { terminal: "selected" }, set: vi.fn(), patch: vi.fn() };
    const workspacePeer: PluginPeer = { request: vi.fn() };
    const maintenancePeer: PluginPeer = { request: vi.fn() };
    const forScope = vi.fn((scope: PluginBackendScope) => scope.kind === "machine" ? maintenancePeer : workspacePeer);
    const context = applicationTerminalContext({ machine, workspace, navigation, helpers: { ...base, machine: { ...base.machine, backend: { machineId: machine.id, forScope } } } });
    expect(context.workspace?.navigation).toMatchObject({ contributionId: navigation.contributionId, query: navigation.query });
    expect(context.workspace?.navigation?.set("terminal", "next")).toBe(true);
    navigation.set.mockImplementationOnce(() => { throw Object.assign(new Error("Stale"), { code: "not-selected" }); });
    expect(context.workspace?.navigation?.set("terminal", "late")).toBe(false);
    navigation.set.mockImplementationOnce(() => { throw new Error("Broken"); });
    expect(() => context.workspace?.navigation?.set("terminal", "late")).toThrow("Broken");
    expect(forScope.mock.calls).toEqual([[{ kind: "machine" }], [{ kind: "workspace", projectId: "project", workspaceId: "workspace" }]]);
    expect(terminalBinding(context, "maintenance")).toEqual({ scope: "maintenance", peer: maintenancePeer });
    expect(terminalBinding(context, "workspace")).toEqual({ scope: "workspace", workspace, peer: workspacePeer, navigation: context.workspace?.navigation });
    expect(terminalBindings(context).map((binding) => binding.scope)).toEqual(["workspace", "maintenance"]);
  });

  it("does not invent workspace authority when no workspace is selected", () => {
    const forScope = vi.fn(() => ({ request: vi.fn() }));
    const context = applicationTerminalContext({ machine, helpers: { ...base, machine: { ...base.machine, backend: { machineId: machine.id, forScope } } } });
    expect(forScope).toHaveBeenCalledExactlyOnceWith({ kind: "machine" });
    expect(context.workspace).toBeUndefined();
    expect(terminalBindings(context).map((binding) => binding.scope)).toEqual(["maintenance"]);
    expect(() => terminalBinding(context, "workspace")).toThrow("workspace binding is unavailable");
  });
});
