import type { PluginCallbackTarget, PluginMachineTarget } from "../../../plugin-api";

export const targetDepths = ["machineId", "projectId", "workspaceId", "sessionId"] as const;

/** A session can be identified even when no project/workspace has been discovered. */
export function snapshotTarget(value: unknown): PluginCallbackTarget {
  const target: Partial<Record<keyof PluginCallbackTarget, string>> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("Expected a helper target");
  for (const id of targetDepths) {
    const part: unknown = Reflect.get(value, id);
    if (part === undefined) continue;
    if (typeof part !== "string" || part === "") throw new TypeError(`Helper target ${id} must be a non-empty string`);
    if (id !== "machineId" && target.machineId === undefined) throw new TypeError(`Helper target ${id} requires machineId`);
    if (id === "workspaceId" && target.projectId === undefined) throw new TypeError("Helper target workspaceId requires projectId");
    target[id] = part;
  }
  return Object.freeze(target);
}

/** Copy IDs only. A caller cannot transfer a plugin binding or attest to a workspace. */
export function renderingTarget({ machineId, target = { machineId } }: { machineId: string; target?: PluginMachineTarget }): PluginMachineTarget {
  const ids = snapshotTarget(target);
  if (ids.machineId === undefined || ids.machineId !== machineId) throw new TypeError("Rendering target must match machineId");
  return Object.freeze({ ...ids, machineId });
}
