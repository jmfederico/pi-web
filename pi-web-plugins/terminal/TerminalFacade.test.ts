import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonObject, JsonValue, PluginPeer, AnyTerminalCommandRun, MaintenanceTerminalCommandRun, TerminalCommandRun, Workspace } from "@jmfederico/pi-web/plugin-api";
import { TerminalFacade } from "./TerminalFacade";
import { TerminalBrowserRuntime } from "./TerminalBrowserRuntime";
import { InMemoryTerminalSelectionMemory } from "./terminalSelection";

const workspace: Workspace = {
  id: "w1",
  projectId: "p1",
  path: "/repo",
  label: "repo",
  isMain: true,
};

const runningRun: TerminalCommandRun = {
  id: "run1",
  origin: "actions",
  projectId: "p1",
  workspaceId: "w1",
  terminalId: "t1",
  title: "Build",
  command: "npm run build",
  status: "running",
  createdAt: "2026-05-25T00:00:00.000Z",
  metadata: {},
};

const succeededRun: TerminalCommandRun = {
  ...runningRun,
  status: "succeeded",
  exitCode: 0,
  completedAt: "2026-05-25T00:00:01.000Z",
};

afterEach(() => {
  vi.useRealTimers();
});

describe("Terminal facade", () => {
  it("runs maintenance commands and opens their output without workspace navigation", async () => {
    const maintenanceRun: MaintenanceTerminalCommandRun = {
      id: "maintenance-run", scope: "maintenance", origin: "updates", terminalId: "maintenance-terminal",
      title: "Update", command: "pi-web update", status: "succeeded", createdAt: "now", metadata: {},
    };
    const request = vi.fn<NonNullable<PluginPeer["request"]>>(() => Promise.resolve(runJson(maintenanceRun)));
    const navigateApplicationContribution = vi.fn(() => true);
    const selection = new InMemoryTerminalSelectionMemory();
    const runtime = new TerminalBrowserRuntime(selection);
    const facade = new TerminalFacade({ requestMaintenanceTerminal: (machineId, terminalId) => { runtime.requestMaintenanceTerminal(machineId, terminalId); } });
    const terminal = facade.createMaintenanceTerminal({ origin: "updates", machineId: "remote", registrationPluginId: "machine.remote.pi-web.terminal", peer: peer(request), host: { navigateApplicationContribution } });
    const handle = await terminal.runCommand({ title: "Update", command: "pi-web update", open: true });
    expect(navigateApplicationContribution).toHaveBeenCalledExactlyOnceWith("machine.remote.pi-web.terminal:workspace.terminal");
    expect(request.mock.calls[0]?.slice(0, 2)).toEqual(["terminal.run", { origin: "updates", title: "Update", command: "pi-web update", metadata: {} }]);
    await expect(handle.completed).resolves.toEqual(maintenanceRun);
    expect(runtime.selectedTerminalId({
      machine: { id: "remote", name: "Remote", kind: "remote" },
      workspace: { scope: "workspace", workspace, peer: peer(request), navigation: { version: 1, contributionId: "machine.remote.pi-web.terminal:workspace.terminal", query: { terminal: "workspace-terminal" }, set: vi.fn() } },
      maintenance: { scope: "maintenance", peer: peer(request) }, host: { requestRender: vi.fn() },
    })).toBe("maintenance-terminal");
    runtime.dispose();
    facade.dispose();
    await expect(terminal.runCommand({ title: "Update", command: "pi-web update" })).rejects.toThrow("disposed");
  });

  it("does not store selection when command completion outlives its navigation context", async () => {
    const run: MaintenanceTerminalCommandRun = {
      id: "maintenance-run", scope: "maintenance", origin: "updates", terminalId: "maintenance-terminal",
      title: "Update", command: "pi-web update", status: "succeeded", createdAt: "now", metadata: {},
    };
    let complete: (value: JsonValue) => void = () => undefined;
    const response = new Promise<JsonValue>((resolve) => { complete = resolve; });
    const requestMaintenanceTerminal = vi.fn();
    let current = true;
    const navigateApplicationContribution = vi.fn(() => current);
    const facade = new TerminalFacade({ requestMaintenanceTerminal });
    const terminal = facade.createMaintenanceTerminal({
      origin: "updates", machineId: "local", registrationPluginId: "pi-web.terminal",
      peer: peer(vi.fn(() => response)), host: { navigateApplicationContribution },
    });
    const pending = terminal.runCommand({ title: "Update", command: "pi-web update", open: true });
    current = false;
    complete(runJson(run));
    await pending;
    expect(navigateApplicationContribution).toHaveReturnedWith(false);
    expect(requestMaintenanceTerminal).not.toHaveBeenCalled();
    facade.dispose();
  });

  it("rejects maintenance results through workspace-only list and parse ports", async () => {
    const maintenance: MaintenanceTerminalCommandRun = {
      id: "maintenance-run", scope: "maintenance", origin: "updates", terminalId: "maintenance-terminal",
      title: "Update", command: "true", status: "succeeded", createdAt: "now", metadata: {},
    };
    const facade = new TerminalFacade();
    expect(() => facade.parseCommandRun(maintenance)).toThrow("Expected workspace");
    const request = vi.fn<NonNullable<PluginPeer["request"]>>(() => Promise.resolve([runJson(maintenance)]));
    await expect(facade.listCommandRuns({ peer: peer(request) })).rejects.toThrow("scope does not match");
    facade.dispose();
  });

  it("shares maintenance completion polling and disposal with workspace commands", async () => {
    vi.useFakeTimers();
    const run: MaintenanceTerminalCommandRun = {
      id: "maintenance-run", scope: "maintenance", origin: "updates", terminalId: "maintenance-terminal",
      title: "Update", command: "true", status: "running", createdAt: "now", metadata: {},
    };
    const request = vi.fn<NonNullable<PluginPeer["request"]>>(() => Promise.resolve(runJson(run)));
    const facade = new TerminalFacade({ pollIntervalMs: 25 });
    const terminal = facade.createMaintenanceTerminal({
      origin: "updates", machineId: "local", registrationPluginId: "pi-web.terminal",
      peer: peer(request), host: { navigateApplicationContribution: () => true },
    });
    const handle = await terminal.runCommand({ title: "Update", command: "true" });
    await vi.advanceTimersByTimeAsync(25);
    expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual(["terminal.get-run", { runId: "maintenance-run" }]);
    expect(request.mock.calls.at(-1)?.[2]?.signal).toBeInstanceOf(AbortSignal);
    facade.dispose();
    await expect(handle.completed).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenCalledTimes(2);
    expect(() => { terminal.open(); }).toThrow("disposed");
  });

  it("runs a command through the peer and opens its terminal when requested", async () => {
    const request = vi.fn<NonNullable<PluginPeer["request"]>>((operation: string): Promise<JsonValue> => {
      if (operation === "terminal.run") return Promise.resolve(runJson(succeededRun));
      return Promise.reject(new Error(`unexpected operation ${operation}`));
    });
    const navigateWorkspaceContribution = vi.fn();
    const terminal = new TerminalFacade().createWorkspaceTerminal({
      origin: "actions",
      registrationPluginId: "pi-web.terminal",
      workspace,
      peer: peer(request),
      host: { navigateWorkspaceContribution },
    });

    const handle = await terminal.runCommand({ title: "Build", command: "npm run build", metadata: { source: "task" }, open: true });

    expect(request.mock.calls[0]?.slice(0, 2)).toEqual(["terminal.run", {
      origin: "actions",
      title: "Build",
      command: "npm run build",
      metadata: { source: "task" },
      dismissible: true,
    }]);
    expect(request.mock.calls[0]?.[2]?.signal).toBeInstanceOf(AbortSignal);
    expect(navigateWorkspaceContribution).toHaveBeenCalledWith(workspace, {
      contributionId: "pi-web.terminal:workspace.terminal",
      query: { terminal: "t1", start: undefined },
    });
    await expect(handle.completed).resolves.toEqual(succeededRun);
    expect(handle).not.toHaveProperty("dismiss");
  });

  it("waits for scoped command completion before dismissing with the original credential", async () => {
    vi.useFakeTimers();
    const request = vi.fn<NonNullable<PluginPeer["request"]>>((operation: string): Promise<JsonValue> => {
      if (operation === "terminal.run") return Promise.resolve({ ...runJson(runningRun), dismissalToken: "private-token" });
      if (operation === "terminal.get-run") return Promise.resolve(runJson(succeededRun));
      if (operation === "terminal.dismiss-run") return Promise.resolve({ dismissed: true });
      return Promise.reject(new Error(`unexpected operation ${operation}`));
    });
    const facade = new TerminalFacade({ pollIntervalMs: 25 });
    const terminal = facade.createWorkspaceTerminal({
      origin: "actions",
      registrationPluginId: "pi-web.terminal",
      workspace,
      peer: peer(request),
      host: { navigateWorkspaceContribution: vi.fn() },
    });

    const handle = await terminal.runCommand({ title: "Build", command: "npm run build" });
    expect(handle.run).toEqual(runningRun);
    if (handle.dismiss === undefined) throw new Error("Expected a dismissible handle");
    const dismissed = handle.dismiss();
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(25);

    await expect(handle.completed).resolves.toEqual(succeededRun);
    await expect(dismissed).resolves.toBeUndefined();
    expect(request.mock.calls.slice(1).map((call) => call.slice(0, 2))).toEqual([
      ["terminal.get-run", { runId: "run1" }],
      ["terminal.dismiss-run", { runId: "run1", dismissalToken: "private-token" }],
    ]);
    expect(request.mock.calls[2]?.[2]?.signal).toBe(request.mock.calls[0]?.[2]?.signal);
  });

  it("rejects completion when a known command run disappears instead of polling forever", async () => {
    vi.useFakeTimers();
    const request = vi.fn((operation: string): Promise<JsonValue> => {
      if (operation === "terminal.run") return Promise.resolve(runJson(runningRun));
      if (operation === "terminal.get-run") return Promise.resolve(null);
      return Promise.reject(new Error(`unexpected operation ${operation}`));
    });
    const terminal = new TerminalFacade({ pollIntervalMs: 25 }).createWorkspaceTerminal({
      origin: "actions",
      registrationPluginId: "pi-web.terminal",
      workspace,
      peer: peer(request),
      host: { navigateWorkspaceContribution: vi.fn() },
    });

    const handle = await terminal.runCommand({ title: "Build", command: "npm run build" });
    const completion = expect(handle.completed).rejects.toThrow("run1 is no longer available");
    await vi.advanceTimersByTimeAsync(25);
    await completion;
    expect(request.mock.calls.filter(([operation]) => operation === "terminal.get-run")).toHaveLength(1);
  });

  it("owns explicit-open start sequencing and Terminal navigation query semantics", () => {
    const navigateWorkspaceContribution = vi.fn();
    const terminal = new TerminalFacade().createWorkspaceTerminal({
      origin: "actions",
      registrationPluginId: "machine.remote.pi-web.terminal",
      workspace,
      peer: peer(vi.fn(() => Promise.resolve(null))),
      host: { navigateWorkspaceContribution },
    });

    terminal.open();
    terminal.open();
    terminal.open({ terminalId: "selected" });

    expect(navigateWorkspaceContribution.mock.calls).toEqual([
      [workspace, {
        contributionId: "machine.remote.pi-web.terminal:workspace.terminal",
        query: { start: "1" },
      }],
      [workspace, {
        contributionId: "machine.remote.pi-web.terminal:workspace.terminal",
        query: { start: "2" },
      }],
      [workspace, {
        contributionId: "machine.remote.pi-web.terminal:workspace.terminal",
        query: { terminal: "selected", start: undefined },
      }],
    ]);
  });

  it("lists command runs with only plugin-owned scoped filters", async () => {
    const request = vi.fn<NonNullable<PluginPeer["request"]>>((): Promise<JsonValue> => Promise.resolve([runJson(runningRun)]));
    const controller = new AbortController();
    const facade = new TerminalFacade();

    await expect(facade.listCommandRuns({
      peer: peer(request),
      filter: { statuses: ["running"], metadata: { "pi.operation": "workspace.delete" } },
      signal: controller.signal,
    })).resolves.toEqual([runningRun]);

    expect(request.mock.calls[0]?.slice(0, 2)).toEqual(["terminal.list-runs", {
      statuses: ["running"],
      metadata: { "pi.operation": "workspace.delete" },
    }]);
    const requestSignal = request.mock.calls[0]?.[2]?.signal;
    expect(requestSignal).toBeInstanceOf(AbortSignal);
    expect(requestSignal).not.toBe(controller.signal);
  });

  it("does not re-arm command polling when an in-flight response settles after disposal", async () => {
    vi.useFakeTimers();
    let resolveGetRun: (value: JsonValue) => void = () => undefined;
    const getRun = new Promise<JsonValue>((resolve) => { resolveGetRun = resolve; });
    const request = vi.fn<NonNullable<PluginPeer["request"]>>((operation): Promise<JsonValue> => {
      if (operation === "terminal.run") return Promise.resolve(runJson(runningRun));
      if (operation === "terminal.get-run") return getRun;
      return Promise.reject(new Error(`unexpected operation ${operation}`));
    });
    const facade = new TerminalFacade({ pollIntervalMs: 25 });
    const terminal = facade.createWorkspaceTerminal({
      origin: "actions",
      registrationPluginId: "pi-web.terminal",
      workspace,
      peer: peer(request),
      host: { navigateWorkspaceContribution: vi.fn() },
    });
    const handle = await terminal.runCommand({ title: "Build", command: "npm run build" });
    await vi.advanceTimersByTimeAsync(25);
    expect(request.mock.calls.filter(([operation]) => operation === "terminal.get-run")).toHaveLength(1);

    facade.dispose();
    await expect(handle.completed).rejects.toMatchObject({ name: "AbortError" });
    resolveGetRun(runJson(runningRun));
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(100);

    expect(request.mock.calls.filter(([operation]) => operation === "terminal.get-run")).toHaveLength(1);
  });

  it("aborts an in-flight command-run listing when disposed", async () => {
    let requestSignal: AbortSignal | undefined;
    const request = vi.fn<NonNullable<PluginPeer["request"]>>((_operation, _input, options): Promise<JsonValue> => new Promise((_resolve, reject) => {
      requestSignal = options?.signal;
      requestSignal?.addEventListener("abort", () => { reject(new DOMException("Listing aborted", "AbortError")); }, { once: true });
    }));
    const facade = new TerminalFacade();
    const listing = facade.listCommandRuns({ peer: peer(request) });
    await Promise.resolve();

    facade.dispose();

    expect(requestSignal?.aborted).toBe(true);
    await expect(listing).rejects.toMatchObject({ name: "AbortError" });
  });

  it("cancels command polling and rejects retained helpers when disposed", async () => {
    const timer = globalThis.setTimeout(() => undefined, 60_000);
    const setTimer = vi.fn((handler: () => void, timeout: number) => {
      void handler;
      void timeout;
      return timer;
    });
    const clearTimer = vi.fn((id: ReturnType<typeof globalThis.setTimeout>) => { globalThis.clearTimeout(id); });
    const request = vi.fn((operation: string): Promise<JsonValue> => {
      if (operation === "terminal.run") return Promise.resolve(runJson(runningRun));
      return Promise.reject(new Error(`unexpected operation ${operation}`));
    });
    const facade = new TerminalFacade({ pollIntervalMs: 25, setTimeout: setTimer, clearTimeout: clearTimer });
    const terminal = facade.createWorkspaceTerminal({
      origin: "actions",
      registrationPluginId: "pi-web.terminal",
      workspace,
      peer: peer(request),
      host: { navigateWorkspaceContribution: vi.fn() },
    });
    const handle = await terminal.runCommand({ title: "Build", command: "npm run build" });

    expect(setTimer).toHaveBeenCalledOnce();
    facade.dispose();

    await expect(handle.completed).rejects.toMatchObject({ name: "AbortError" });
    expect(clearTimer).toHaveBeenCalledWith(timer);
    expect(() => { terminal.open(); }).toThrow(expect.objectContaining({ name: "AbortError" }));
    await expect(terminal.runCommand({ title: "Again", command: "true" })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("fails closed when the peer request capability is absent", () => {
    const facade = new TerminalFacade();
    expect(() => facade.createWorkspaceTerminal({
      origin: "actions",
      registrationPluginId: "pi-web.terminal",
      workspace,
      // @ts-expect-error Exercise the runtime guard against a malformed host capability.
      peer: {},
      host: { navigateWorkspaceContribution: vi.fn() },
    })).toThrow("Required Terminal peer request capability is unavailable");
  });
});

function peer(request: NonNullable<PluginPeer["request"]>): PluginPeer {
  return { request };
}

function runJson(run: AnyTerminalCommandRun): JsonObject {
  return {
    id: run.id,
    origin: run.origin,
    ...(run.scope === "maintenance" ? { scope: "maintenance" } : { projectId: run.projectId, workspaceId: run.workspaceId }),
    terminalId: run.terminalId,
    title: run.title,
    command: run.command,
    status: run.status,
    ...(run.exitCode === undefined ? {} : { exitCode: run.exitCode }),
    createdAt: run.createdAt,
    ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
    ...(run.completedAt === undefined ? {} : { completedAt: run.completedAt }),
    metadata: { ...run.metadata },
  };
}
