import { expect, it } from "vitest";
import { CORE_STATUS_FLAGS } from "../../../shared/machineStatus";
import type { Project, Workspace } from "../api";
import { initialAppState } from "../appState";
import { browserNavigationRows } from "./browserNavigationRows";

it("projects only loaded rows, preserves the folder distinction, and keeps work and attention independent", () => {
  const timestamp = "2026-01-01T00:00:00Z";
  const project: Project = { id: "alpha", name: "Alpha", path: "/alpha", createdAt: timestamp };
  const workspace: Workspace = { id: "main", projectId: project.id, path: "/alpha", label: "Alpha", isMain: true, effectiveConfig: {} };
  const state = initialAppState();
  state.projects = [project];
  state.isLoadingProjects = true;
  expect(browserNavigationRows(state, "local")).toMatchObject({ loadingProjects: true });
  expect(browserNavigationRows(state, "local").project).toBeUndefined();

  state.selectedProject = project;
  state.workspaces = [workspace, { ...workspace, id: "other", projectId: "beta" }];
  state.workspaceResolution = { status: "folder", projectId: project.id, workspaces: [workspace], diagnostics: [] };
  state.machineStatusSnapshots["local"] = {
    epochId: "fixture", revision: 1, generatedAt: timestamp, machine: {}, unattributed: {},
    projects: { alpha: { [CORE_STATUS_FLAGS.working]: true } },
    workspaces: { main: { [CORE_STATUS_FLAGS.interventionRequired]: true, [CORE_STATUS_FLAGS.terminal]: true, [CORE_STATUS_FLAGS.unread]: true } },
  };
  const folder = browserNavigationRows(state, "local");
  expect(folder.projects[0]?.attention).toEqual({ work: "session", busy: true, needsInput: false, unread: false });
  expect(folder.project).toMatchObject({ id: "alpha", loadingWorkspaces: false, workspaceSelectionVisible: false, workspaces: [{
    id: "main", attention: { work: "terminal", busy: false, needsInput: true, unread: true },
  }] });
  expect(folder.project?.workspaces[0]).not.toHaveProperty("effectiveConfig");

  state.workspaceResolution = { ...state.workspaceResolution, status: "provider" };
  state.isLoadingWorkspaces = true;
  project.name = "New name";
  expect(folder.projects[0]?.name).toBe("Alpha");
  expect(browserNavigationRows(state, "local").project).toMatchObject({ workspaceSelectionVisible: true, loadingWorkspaces: true });
});
