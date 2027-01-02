import type { PluginBrowserSessionList, PluginCatalog, PluginNavigationOrder, PluginNavigationOrderScope } from "../../../plugin-api";
import type { NavigationOrderController, NavigationOrderScope } from "../controllers/navigationOrderController";
import { moveOrderedId, orderItems } from "../navigationOrder";
import { helperError } from "./helperError";

export type PluginNavigationOrderHost = Pick<NavigationOrderController, "load" | "loadedIds" | "mutate">;

function requireId(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "") throw new TypeError(`Navigation order ${name} must be a non-empty string`);
  return value;
}

function requirePlacement(value: unknown): "before" | "after" {
  if (value !== "before" && value !== "after") throw new TypeError("Expected a before or after placement");
  return value;
}

function hostScope(machineId: string, scope: PluginNavigationOrderScope): NavigationOrderScope {
  switch (scope.kind) {
    case "projects": return { kind: "projects", machineId };
    case "workspaces": return { kind: "workspaces", machineId, projectId: requireId(scope.projectId, "projectId") };
    case "session-pins": return { kind: "sessionPins", machineId, projectId: requireId(scope.projectId, "projectId"), workspaceId: requireId(scope.workspaceId, "workspaceId") };
    default: throw new TypeError("Unknown navigation order scope");
  }
}

async function orderableRows(catalog: PluginCatalog, scope: NavigationOrderScope, signal: AbortSignal): Promise<readonly { id: string }[]> {
  switch (scope.kind) {
    case "projects": return catalog.projects.list({ signal });
    case "workspaces": return catalog.workspaces.list(scope.projectId, { signal });
    case "sessionPins": return (await catalog.sessions.list({ projectId: scope.projectId, workspaceId: scope.workspaceId }, { signal, archived: false }))
      .filter((row) => !row.archived && row.hasParent !== true && row.parentSessionId === undefined);
  }
}

export function createPluginNavigationOrder(
  machineId: string,
  lifetime: AbortSignal,
  catalog: PluginCatalog,
  getHost: () => PluginNavigationOrderHost,
  requireEligible: () => void,
  readBrowserSessions: () => PluginBrowserSessionList | undefined,
): PluginNavigationOrder {
  return Object.freeze<PluginNavigationOrder>({
    async load(scope) {
      lifetime.throwIfAborted();
      await getHost().load(hostScope(machineId, scope));
      lifetime.throwIfAborted();
    },
    ids(scope) {
      lifetime.throwIfAborted();
      return getHost().loadedIds(hostScope(machineId, scope));
    },
    async move(scope, move, options) {
      const signal = options?.signal === undefined ? lifetime : AbortSignal.any([lifetime, options.signal]);
      const check = () => { signal.throwIfAborted(); requireEligible(); };
      check();
      const target = hostScope(machineId, scope);
      const id = requireId(move.id, "id");
      const neighborId = requireId(move.neighborId, "neighborId");
      const placement = requirePlacement(move.placement);
      const host = getHost();
      const rows = await orderableRows(catalog, target, signal);
      check();
      const rowIds = new Set(rows.map((row) => row.id));
      if (target.kind !== "sessionPins" && (!rowIds.has(id) || !rowIds.has(neighborId))) {
        throw helperError("unavailable", "Both rows must be in the requested order scope");
      }
      const outcome: { rejected?: { reason: unknown } } = {};
      await host.mutate(target, (saved) => {
        try {
          // Recheck after queued writes finish, before submitting this write.
          check();
          let displayed: readonly string[];
          if (target.kind === "sessionPins") {
            // Creating and unsaved browser-only sessions may already have pins in this workspace.
            // Resolve them against the live selection after any earlier write has finished.
            const browser = readBrowserSessions();
            const eligibleIds = new Set(rowIds);
            if (browser?.workspace.projectId === target.projectId && browser.workspace.workspaceId === target.workspaceId) {
              for (const row of browser.sessions) {
                if (row.persistence === "transient" && !row.archived && !row.hasParent) eligibleIds.add(row.id);
              }
            }
            displayed = saved.filter((id) => eligibleIds.has(id));
            if (!displayed.includes(id) || !displayed.includes(neighborId)) {
              throw helperError("unavailable", "Both rows must already be pinned in this workspace");
            }
          } else {
            displayed = orderItems(rows, saved).map((row) => row.id);
          }
          return id === neighborId ? saved : moveOrderedId(saved, displayed, id, neighborId, placement);
        } catch (error) {
          // Rejection belongs to the calling plugin, not the controller's persistence-error surface.
          outcome.rejected = { reason: error };
          return saved;
        }
      });
      if (outcome.rejected !== undefined) throw outcome.rejected.reason;
    },
  });
}
