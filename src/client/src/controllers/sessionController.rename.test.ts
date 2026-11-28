import { describe, expect, it } from "vitest";
import { initialAppState } from "../appState";
import { InMemorySessionSelectionMemory } from "./sessionSelection";
import { defaultApi, deferred, FakeSocket, oldSession, workspace, type AppState, type SessionInfo } from "./sessionController.testSupport";
import { SessionController } from "./sessionController";

const otherSession = { ...oldSession, id: "other-session", path: "/sessions/other.jsonl" };
const remoteMachine = { id: "remote-a", name: "Remote", kind: "remote" as const, createdAt: "2026-01-01", updatedAt: "2026-01-01" };
const secondRemoteMachine = { ...remoteMachine, id: "remote-b", name: "Remote B" };

function controllerWith(
  state: () => AppState,
  setState: (patch: Partial<AppState>) => void,
  setSessionName: typeof defaultApi.setSessionName,
): SessionController {
  return new SessionController(state, setState, () => undefined, new InMemorySessionSelectionMemory(), {
    api: { ...defaultApi, setSessionName },
    socket: new FakeSocket(),
  });
}

describe("SessionController rename", () => {
  it("renames on the machine that listed the session and merges into the row as it is now", async () => {
    let state: AppState = {
      ...initialAppState(),
      selectedMachine: remoteMachine,
      selectedWorkspace: workspace,
      selectedSession: oldSession,
      sessions: [oldSession, otherSession],
    };
    const calls: { sessionId: string; name: string; machineId: string | undefined }[] = [];
    const renamed = deferred<{ name: string }>();
    const controller = controllerWith(() => state, (patch) => { state = { ...state, ...patch }; }, (session, name, machineId) => {
      calls.push({ sessionId: session.id, name, machineId });
      // The server normalizes the label it stores; the controller must display
      // that value rather than the raw input.
      return renamed.promise;
    });

    const pending = controller.renameSession(oldSession, "  Release \n notes ", "remote-a");
    // A live status update advances the row while the dialog request is in flight.
    const advanced: SessionInfo = { ...oldSession, messageCount: 9, modified: "2026-06-10T00:00:00.000Z" };
    state = { ...state, sessions: [advanced, otherSession], selectedSession: advanced };
    renamed.resolve({ name: "Release notes" });

    await expect(pending).resolves.toEqual({ ...advanced, name: "Release notes" });
    expect(calls).toEqual([{ sessionId: oldSession.id, name: "  Release \n notes ", machineId: "remote-a" }]);
    expect(state.sessions.find((session) => session.id === oldSession.id)).toEqual({ ...advanced, name: "Release notes" });
    expect(state.selectedSession).toEqual({ ...advanced, name: "Release notes" });
    expect(state.sessions.find((session) => session.id === otherSession.id)).toBe(otherSession);
  });

  it("keeps a name from another client that arrived while the request was pending", async () => {
    let state: AppState = {
      ...initialAppState(),
      selectedWorkspace: workspace,
      selectedSession: oldSession,
      sessions: [oldSession],
    };
    const renamed = deferred<{ name: string }>();
    const controller = controllerWith(() => state, (patch) => { state = { ...state, ...patch }; }, () => renamed.promise);

    const pending = controller.renameSession(oldSession, "This client");
    // Another client stores its own name while this request is in flight; the
    // session.name event has already reached this browser.
    const newerRow: SessionInfo = { ...oldSession, name: "Another client" };
    state = { ...state, sessions: [newerRow], selectedSession: newerRow };
    renamed.resolve({ name: "This client" });

    await expect(pending).resolves.toEqual(newerRow);
    expect(state.sessions).toEqual([newerRow]);
    expect(state.selectedSession).toEqual(newerRow);
  });

  it("returns the stored name without touching another machine's list after a machine switch", async () => {
    let state: AppState = {
      ...initialAppState(),
      selectedMachine: remoteMachine,
      selectedWorkspace: workspace,
      selectedSession: oldSession,
      sessions: [oldSession],
    };
    const renamed = deferred<{ name: string }>();
    const controller = controllerWith(() => state, (patch) => { state = { ...state, ...patch }; }, () => renamed.promise);

    const pending = controller.renameSession(oldSession, "Release notes", "remote-a");
    // The browser moves to another machine, which lists a session with the same id.
    const otherMachineSession: SessionInfo = { ...oldSession, cwd: "/other", messageCount: 42 };
    state = { ...state, selectedMachine: secondRemoteMachine, selectedSession: undefined, sessions: [otherMachineSession] };
    renamed.resolve({ name: "Release notes" });

    await expect(pending).resolves.toEqual({ ...oldSession, name: "Release notes" });
    expect(state.sessions).toEqual([otherMachineSession]);
    expect(state.selectedSession).toBeUndefined();
  });

  it("propagates the failure without changing the row, so the dialog can report and retry it", async () => {
    let state: AppState = {
      ...initialAppState(),
      selectedWorkspace: workspace,
      sessions: [oldSession],
    };
    const controller = controllerWith(() => state, (patch) => { state = { ...state, ...patch }; }, () => Promise.reject(new Error("Session not found")));

    await expect(controller.renameSession(oldSession, "Release notes")).rejects.toThrow("Session not found");

    expect(state.sessions).toEqual([oldSession]);
  });
});
