import type { PluginProjects } from "../../../plugin-api";
import type { projectsApi } from "../api/clients";

type ProjectDiscoveryClient = Pick<typeof projectsApi, "projects" | "projectDirectories" | "projectSettings">;

/** Capture the host context's machine once; never read live selection or substitute local data. */
export function createPluginProjects(client: ProjectDiscoveryClient, machineId: string, signal?: AbortSignal): Required<PluginProjects> {
  const read = async <Result,>(request: () => Promise<Result>): Promise<Result> => {
    signal?.throwIfAborted();
    const result = await request();
    signal?.throwIfAborted();
    return result;
  };
  return Object.freeze({
    machineId,
    listProjects: async () => (await read(() => client.projects(machineId))).map(({ id, name, path }) => ({ id, name, path })),
    suggestDirectories: async (query: string) => (await read(() => client.projectDirectories(query, machineId))).map(({ path }) => ({ path })),
    getWorktreeFolder: async (projectId: string) => {
      const { worktreeFolder } = await read(() => client.projectSettings(projectId, machineId));
      return { path: worktreeFolder.path, configured: worktreeFolder.source !== "suggested" };
    },
  });
}
