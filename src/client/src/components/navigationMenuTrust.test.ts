import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trustApi, workspacesApi, type Project, type Workspace } from "../api";
import { deferred } from "../controllers/sessionController.testSupport";
import { NavigationMenuTrust, projectRootTrustTarget } from "./navigationMenuTrust";

const project: Project = { id: "project", name: "Plain folder", path: "/repo", createdAt: "" };
const root: Workspace = { id: "root", projectId: project.id, path: project.path, label: "Root", isMain: false, effectiveConfig: {} };
const other: Workspace = { ...root, id: "other", path: "/worktrees/other", isMain: true };
const decision = (trusted: boolean) => ({ path: root.path, decision: trusted, trusted });
const controller = () => new NavigationMenuTrust({
  addController: vi.fn(), removeController: vi.fn(), requestUpdate: vi.fn(), updateComplete: Promise.resolve(true),
});

beforeEach(() => {
  vi.spyOn(workspacesApi, "workspaces").mockResolvedValue([root]);
  vi.spyOn(trustApi, "workspaceTrust").mockResolvedValue(decision(false));
  vi.spyOn(trustApi, "setWorkspaceTrust").mockImplementation((_projectId, _workspaceId, trusted) => Promise.resolve(decision(trusted)));
});
afterEach(() => { vi.restoreAllMocks(); });

describe("navigation menu trust", () => {
  it("resolves the selected machine's exact project root, not the provider main or a different project", async () => {
    vi.mocked(workspacesApi.workspaces).mockResolvedValue([other, { ...root, id: "wrong-project", projectId: "unrelated" }, root]);
    const trust = controller();
    const target = projectRootTrustTarget(project, "remote");
    await trust.load(target);
    expect(workspacesApi.workspaces).toHaveBeenCalledExactlyOnceWith(project.id, "remote");
    expect(trustApi.workspaceTrust).toHaveBeenCalledExactlyOnceWith(project.id, root.id, "remote");
    await trust.set(target, true);
    expect(trustApi.setWorkspaceTrust).toHaveBeenCalledExactlyOnceWith(project.id, root.id, true, "remote");
    expect(trust.state(target)).toMatchObject({ trusted: true });
  });

  it.each(["missing root", "failed read"])("keeps trust unavailable after %s until the menu retries", async (failure) => {
    if (failure === "missing root") vi.mocked(workspacesApi.workspaces).mockResolvedValueOnce([other]);
    else vi.mocked(trustApi.workspaceTrust).mockRejectedValueOnce(new Error("Offline"));
    const trust = controller();
    const target = projectRootTrustTarget(project, "local");
    await trust.load(target);
    expect(trust.state(target)?.error).toBeTruthy();
    expect(trust.state(target)?.trusted).toBeUndefined();
    if (failure === "missing root") expect(trustApi.workspaceTrust).not.toHaveBeenCalled();
    await trust.set(target, true);
    expect(trustApi.setWorkspaceTrust).not.toHaveBeenCalled();
    await trust.load(target);
    expect(trust.state(target)).toMatchObject({ trusted: false });
  });

  it("does not refresh or submit again while saving, rolls back failure and allows retry", async () => {
    const save = deferred<Awaited<ReturnType<typeof trustApi.setWorkspaceTrust>>>();
    vi.mocked(trustApi.setWorkspaceTrust).mockReturnValueOnce(save.promise);
    const trust = controller();
    const target = projectRootTrustTarget(project, "local");
    await trust.load(target);
    const pending = trust.set(target, true);
    expect(trust.state(target)).toMatchObject({ trusted: true, saving: true });
    await trust.load(target);
    await trust.set(target, false);
    expect(trustApi.workspaceTrust).toHaveBeenCalledTimes(1);
    expect(trustApi.setWorkspaceTrust).toHaveBeenCalledTimes(1);
    save.reject(new Error("Cannot save trust"));
    await pending;
    expect(trust.state(target)).toMatchObject({ trusted: false, error: "Cannot save trust" });
    await trust.set(target, true);
    expect(trust.state(target)).toEqual({ workspaceId: root.id, trusted: true });
    expect(trustApi.setWorkspaceTrust).toHaveBeenCalledTimes(2);
  });

  it("isolates late results across machines with matching project IDs", async () => {
    const lookup = deferred<Workspace[]>();
    vi.mocked(workspacesApi.workspaces).mockReturnValueOnce(lookup.promise);
    const trust = controller();
    const local = projectRootTrustTarget(project, "local");
    const remote = projectRootTrustTarget(project, "remote");
    const pendingLocal = trust.load(local);
    await trust.load(remote);
    vi.mocked(trustApi.workspaceTrust).mockResolvedValueOnce(decision(true));
    lookup.resolve([{ ...root, id: "local-root" }]);
    await pendingLocal;
    expect(trust.state(local)).toMatchObject({ trusted: true });
    expect(trust.state(remote)).toMatchObject({ trusted: false });
    await trust.set(remote, true);
    expect(trustApi.setWorkspaceTrust).toHaveBeenCalledExactlyOnceWith(project.id, root.id, true, "remote");
  });
});
