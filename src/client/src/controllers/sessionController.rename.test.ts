import { describe, expect, it, vi } from "vitest";
import { initialAppState } from "../appState";
import { InMemorySessionSelectionMemory } from "./sessionSelection";
import { defaultApi, deferred, FakeSocket, oldSession, workspace, type AppState } from "./sessionController.testSupport";
import { SessionController } from "./sessionController";

const remoteMachine = { id: "remote-a", name: "Remote", kind: "remote" as const, createdAt: "2026-01-01", updatedAt: "2026-01-01" };
const accepted = { accepted: true } as const;

function setup() {
  let state: AppState = {
    ...initialAppState(),
    selectedMachine: remoteMachine,
    selectedWorkspace: workspace,
    selectedSession: oldSession,
    sessions: [oldSession],
  };
  const setState = (patch: Partial<AppState>) => { state = { ...state, ...patch }; };
  const setSessionName = vi.fn<typeof defaultApi.setSessionName>().mockResolvedValue(accepted);
  const sessions = vi.fn<typeof defaultApi.sessions>().mockResolvedValue([oldSession]);
  const controller = new SessionController(() => state, setState, () => undefined, new InMemorySessionSelectionMemory(), {
    api: { ...defaultApi, setSessionName, sessions },
    socket: new FakeSocket(),
  });
  return { controller, getState: () => state, setState, setSessionName, sessions };
}

describe("SessionController rename", () => {
  it("refreshes the saved name and metadata even if the rename event was missed", async () => {
    const { controller, getState, setSessionName, sessions } = setup();
    // The dialog opened on oldSession. Another save landed before this one.
    controller.applyGlobalEvent({ type: "session.name", sessionId: oldSession.id, name: "Another client" });
    const reloaded = { ...oldSession, name: "My  name", messageCount: 9 };
    sessions.mockResolvedValue([reloaded]);

    await controller.renameSession(oldSession, "My  name", remoteMachine.id);

    expect(setSessionName).toHaveBeenCalledExactlyOnceWith(oldSession, "My  name", remoteMachine.id);
    await vi.waitFor(() => {
      expect(getState().sessions).toEqual([reloaded]);
      expect(getState().selectedSession).toEqual(reloaded);
    });
  });

  it("does not refresh another machine's listing after a machine switch", async () => {
    const { controller, getState, setState, setSessionName, sessions } = setup();
    const response = deferred<typeof accepted>();
    setSessionName.mockReturnValue(response.promise);
    const pending = controller.renameSession(oldSession, "Release notes", remoteMachine.id);

    const otherMachineSession = { ...oldSession, cwd: "/other", messageCount: 42 };
    setState({ selectedMachine: { ...remoteMachine, id: "remote-b" }, sessions: [otherMachineSession] });
    response.resolve(accepted);
    await pending;

    expect(sessions).not.toHaveBeenCalled();
    expect(getState().sessions).toEqual([otherMachineSession]);
  });

  it("propagates a failed save without refreshing so the dialog can show the error", async () => {
    const { controller, setSessionName, sessions } = setup();
    setSessionName.mockRejectedValue(new Error("Session not found"));

    await expect(controller.renameSession(oldSession, "Release notes", remoteMachine.id)).rejects.toThrow("Session not found");
    expect(sessions).not.toHaveBeenCalled();
  });
});
