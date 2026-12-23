import { describe, expect, it, vi } from "vitest";
import type { PtyHandlers, PtyProvider, PtySpawnOptions } from "./ptyProvider.js";
import { TerminalService } from "./terminalService.js";

function fakeProvider() {
  const processes: { options: PtySpawnOptions; handlers: PtyHandlers; write: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }[] = [];
  const provider: PtyProvider = {
    kind: "node",
    spawn(options, handlers) {
      const child = { options, handlers, write: vi.fn(), resize: vi.fn(), dispose: vi.fn() };
      processes.push(child);
      return child;
    },
  };
  return { provider, processes };
}
const scope = { projectId: "p", workspaceId: "w", cwd: "/fake/project" };
const command = { ...scope, origin: "test", title: "Command", command: "printf done" };

describe("TerminalService with an injected PTY provider", () => {
  it("exposes generated shell-name metadata without marking caller-provided names", () => {
    const service = new TerminalService(fakeProvider().provider);
    try {
      const shell = service.create(scope);
      expect(shell).toMatchObject({ name: "Shell 1", defaultShellNumber: 1 });
      expect(service.list(scope)[0]?.defaultShellNumber).toBe(1);
      expect(service.create({ ...scope, name: "Shell 999" }).defaultShellNumber).toBeUndefined();
      expect(service.runCommand(command).title).toBe(command.title);
      expect(service.list(scope).find((item) => item.name === command.title)?.defaultShellNumber).toBeUndefined();
    } finally { service.dispose(); }
  });
  it("snapshots generated command titles on the run and terminal through exit and continuation", () => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    const titlePresentation = { kind: "workspaceRemoval" as const, label: "feature/<img>" };
    try {
      const run = service.runCommand({ ...command, titlePresentation });
      titlePresentation.label = "mutated";
      expect(run.titlePresentation).toEqual({ kind: "workspaceRemoval", label: "feature/<img>" });
      expect(service.list(scope)[0]?.titlePresentation).toEqual(run.titlePresentation);
      fake.processes[0]?.handlers.exit(7);
      expect(service.getCommandRun(run.id)?.titlePresentation).toEqual(run.titlePresentation);
      expect(service.continue(scope, run.terminalId).titlePresentation).toEqual(run.titlePresentation);
      expect(service.get(scope, run.terminalId)?.name).toBe(command.title);
      expect(service.runCommand(command)).not.toHaveProperty("titlePresentation");
      for (const invalid of [{ kind: "future", label: "x" }, { kind: "workspaceRemoval", label: 1 }, { kind: "workspaceRemoval", label: "x".repeat(4097) }]) {
        const options = { ...command };
        Object.defineProperty(options, "titlePresentation", { value: invalid });
        const fallback = service.runCommand(options);
        expect(fallback).not.toHaveProperty("titlePresentation");
        expect(service.get(scope, fallback.terminalId)).not.toHaveProperty("titlePresentation");
      }
    } finally { service.dispose(); }
  });

  it("replays output before exit, releases natural exits, and ignores stale callbacks after continue", () => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    try {
      const run = service.runCommand(command);
      const first = fake.processes[0];
      if (first === undefined) throw new Error("Expected spawned command");
      first.handlers.output("final output");
      first.handlers.exit(0);
      expect(first.dispose).toHaveBeenCalledTimes(1);
      expect(service.getCommandRun(run.id)).toMatchObject({ status: "succeeded", exitCode: 0 });
      const events: string[] = [];
      service.attach(scope, run.terminalId, {
        output(data, replay) { events.push(`${replay ? "replay" : "live"}:${data}`); },
        exit(code) { events.push(`exit:${String(code)}`); },
      });
      expect(events).toEqual(["replay:final output", "exit:0"]);
      service.continue(scope, run.terminalId);
      const second = fake.processes[1];
      if (second === undefined) throw new Error("Expected continued shell");
      expect(second.options.env["PI_WEB_TERMINAL"]).toBe("1");
      first.handlers.output("stale");
      first.handlers.exit(9);
      expect(service.get(scope, run.terminalId)).toMatchObject({ exited: false });
      expect(events.join("")).not.toContain("stale");
      second.handlers.output("new output");
      second.handlers.exit(3);
      expect(events.at(-2)).toBe("live:new output");
      expect(events.at(-1)).toBe("exit:3");
      expect(service.getCommandRun(run.id)).toMatchObject({ status: "succeeded", exitCode: 0 });
    } finally { service.dispose(); }
  });

  const recordAttach = (service: TerminalService, id: string) => {
    const events: string[] = [];
    const detach = service.attach(scope, id, {
      output(data, replay) { events.push(`${replay ? "replay" : "live"}:${data}`); },
      exit: vi.fn(),
    });
    return { events, detach };
  };

  it("sends a shell's startup output as live to the first view and only replays after that", () => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    try {
      const { id } = service.create(scope);
      const shell = fake.processes[0];
      if (shell === undefined) throw new Error("Expected spawned shell");
      shell.handlers.output("\x1b[c");
      const first = recordAttach(service, id);
      expect(first.events).toEqual(["live:\x1b[c"]);
      const second = recordAttach(service, id);
      expect(second.events).toEqual(["replay:\x1b[c"]);
      shell.handlers.output("prompt");
      first.detach();
      second.detach();
      shell.handlers.output("\x1b[c");
      shell.handlers.output("shell prompt");
      expect(recordAttach(service, id).events).toEqual(["replay:\x1b[cprompt\x1b[cshell prompt"]);
    } finally { service.dispose(); }
  });

  it("replays output that arrives after a view attached to a silent shell and left", () => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    try {
      const { id } = service.create(scope);
      recordAttach(service, id).detach();
      fake.processes[0]?.handlers.output("\x1b[c");
      expect(recordAttach(service, id).events).toEqual(["replay:\x1b[c"]);
    } finally { service.dispose(); }
  });

  it("replays the output of a running command to its first view", () => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    try {
      const run = service.runCommand(command);
      fake.processes[0]?.handlers.output("\x1b[c");
      expect(recordAttach(service, run.terminalId).events).toEqual(["replay:\x1b[c"]);
    } finally { service.dispose(); }
  });

  it("keeps startup output live when the replay buffer is trimmed", () => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    try {
      const { id } = service.create(scope);
      const shell = fake.processes[0];
      if (shell === undefined) throw new Error("Expected spawned shell");
      shell.handlers.output("a".repeat(150_000));
      shell.handlers.output("b".repeat(150_000));
      const chunks: { length: number; replay: boolean }[] = [];
      service.attach(scope, id, { output(data, replay) { chunks.push({ length: data.length, replay }); }, exit: vi.fn() });
      expect(chunks).toEqual([{ length: 200_000, replay: false }]);
    } finally { service.dispose(); }
  });

  it("gives a continued shell its own first attachment and replays the previous process's output", () => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    try {
      const run = service.runCommand(command);
      fake.processes[0]?.handlers.output("\x1b[c");
      fake.processes[0]?.handlers.exit(0);
      recordAttach(service, run.terminalId).detach();
      service.continue(scope, run.terminalId);
      fake.processes[1]?.handlers.output("\x1b[>c");
      const old = "\x1b[c\r\n[continued in interactive shell]\r\n";
      const first = recordAttach(service, run.terminalId);
      expect(first.events).toEqual([`replay:${old}`, "live:\x1b[>c"]);
      first.detach();
      expect(recordAttach(service, run.terminalId).events).toEqual([`replay:${old}\x1b[>c`]);
    } finally { service.dispose(); }
  });

  it("counts a view that is already attached when a terminal continues", () => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    try {
      const run = service.runCommand(command);
      fake.processes[0]?.handlers.exit(0);
      const view = recordAttach(service, run.terminalId);
      service.continue(scope, run.terminalId);
      view.detach();
      fake.processes[1]?.handlers.output("\x1b[c");
      expect(recordAttach(service, run.terminalId).events).toEqual(["replay:\r\n[continued in interactive shell]\r\n\x1b[c"]);
    } finally { service.dispose(); }
  });

  it.each(["close", "dispose"] as const)("%s finalizes running commands even without a provider exit and suppresses late notices", (action) => {
    const fake = fakeProvider();
    const notice = vi.fn();
    const service = new TerminalService(fake.provider, notice);
    const run = service.runCommand({ ...command, failureNotice: { message: "Failed", context: {} } });
    const first = fake.processes[0];
    if (first === undefined) throw new Error("Expected spawned command");
    const closed = vi.fn();
    const exit = vi.fn();
    service.attach(scope, run.terminalId, { output: vi.fn(), exit, closed });
    if (action === "close") service.close(scope, run.terminalId);
    else service.dispose();
    first.handlers.exit(0);
    first.handlers.output("late");
    service.dispose();
    expect(service.getCommandRun(run.id)?.status).toBe("failed");
    expect(typeof service.getCommandRun(run.id)?.completedAt).toBe("string");
    expect(service.getCommandRun(run.id)?.exitCode).toBeUndefined();
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
    expect(service.list(scope)).toEqual([]);
    expect(() => service.create(scope)).toThrow("stopped");
  });

  it.each(["closed", "continued"] as const)("dismisses history when the original terminal was already %s", (state) => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    try {
      const { run, dismissalToken } = service.runDismissibleWorkspaceCommand(command);
      fake.processes[0]?.handlers.exit(0);
      if (state === "continued") service.continue(scope, run.terminalId);
      else service.close(scope, run.terminalId);
      expect(service.getCommandRun(run.id)?.status).toBe("succeeded");
      service.dismissWorkspaceCommandRun(scope, run.id, dismissalToken);
      expect(service.getCommandRun(run.id)).toBeUndefined();
      if (state === "continued") {
        expect(service.get(scope, run.terminalId)).toMatchObject({ exited: false });
        expect(fake.processes[1]?.dispose).not.toHaveBeenCalled();
      } else {
        expect(service.get(scope, run.terminalId)).toBeUndefined();
      }
    } finally { service.dispose(); }
  });

  it("preserves the exited record and command association when continue cannot spawn", () => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    try {
      const run = service.runCommand(command);
      fake.processes[0]?.handlers.exit(7);
      fake.provider.spawn = () => { throw new Error("spawn failed"); };
      expect(() => service.continue(scope, run.terminalId)).toThrow("spawn failed");
      expect(service.get(scope, run.terminalId)).toMatchObject({ exited: true, exitCode: 7, commandRunId: run.id });
    } finally { service.dispose(); }
  });

  it("rolls back failed creation and handles synchronous initial output/exit without losing replay", () => {
    const dispose = vi.fn();
    const provider: PtyProvider = {
      kind: "node",
      spawn(_options, handlers) {
        handlers.output("immediate");
        handlers.exit(0);
        return { write: vi.fn(), resize: vi.fn(), dispose };
      },
    };
    const service = new TerminalService(provider);
    try {
      const run = service.runCommand(command);
      expect(run.status).toBe("succeeded");
      expect(dispose).toHaveBeenCalledTimes(1);
      const output = vi.fn();
      service.attach(scope, run.terminalId, { output, exit: vi.fn() });
      expect(output).toHaveBeenCalledWith("immediate", true);
      provider.spawn = () => { throw new Error("bad cwd"); };
      expect(() => service.runCommand(command)).toThrow("bad cwd");
      expect(service.list(scope)).toHaveLength(1);
      expect(service.listCommandRuns()).toHaveLength(1);
    } finally { service.dispose(); }
  });

  it("forwards writes, cancellation and floored sizes, and attempts all cleanup even if one handle fails", () => {
    const fake = fakeProvider();
    const service = new TerminalService(fake.provider);
    const run = service.runCommand(command);
    service.create(scope);
    const first = fake.processes[0];
    const second = fake.processes[1];
    if (first === undefined || second === undefined) throw new Error("Expected two PTYs");
    service.write(scope, run.terminalId, "input");
    service.resize(scope, run.terminalId, 90.7, 25.9);
    service.cancelCommandRun(run.id);
    expect(first.write.mock.calls).toEqual([["input"], ["\x03"]]);
    expect(first.resize).toHaveBeenCalledWith(90, 25);
    first.dispose.mockImplementation(() => { throw new Error("close failed"); });
    expect(() => { service.dispose(); }).toThrow(AggregateError);
    expect(second.dispose).toHaveBeenCalledTimes(1);
    expect(service.list(scope)).toEqual([]);
    service.dispose();
  });
});
