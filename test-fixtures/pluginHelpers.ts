import type { PluginActivationContextV6, PluginCallbackTarget, PluginWorkspaceFilesV6, PluginWorkspaceTarget } from "../src/plugin-api";
import { PluginObservations } from "../src/client/src/plugins/selection";
import { createCallbackHelpers } from "../src/client/src/plugins/callbackHelpers";

/** Activation services that most direct contribution tests don't exercise. */
export const activationServices: Pick<PluginActivationContextV6, "apiMinor" | "selection" | "helpersFor"> = {
  apiMinor: 0,
  selection: { getSnapshot: () => ({}), subscribe: () => () => undefined },
  helpersFor: (): Promise<never> => Promise.reject(new Error("Unexpected helper lookup")),
};

/** For direct contribution tests without an application shell. Inject only the operations the test exercises. */
export function callbackHelpers(pluginId: string, target: PluginCallbackTarget, signal: AbortSignal) {
  return createCallbackHelpers({ host: undefined, binding: { registrationPluginId: pluginId, sourcePluginId: pluginId },
    ownerMachineId: undefined, lifetimeSignal: signal, canContribute: (id) => id === target.machineId,
    observations: new PluginObservations(() => ({})), backgroundFor: activationServices.helpersFor }, target, signal);
}

export function machineHelpers<T extends PluginCallbackTarget & { machineId: string }>(pluginId: string, target: T, signal: AbortSignal) {
  const helpers = callbackHelpers(pluginId, target, signal);
  if (!helpers.machine) throw new Error("Expected machine helpers");
  return { ...helpers, target, machine: helpers.machine };
}

export function workspaceHelpers<T extends PluginWorkspaceTarget>(pluginId: string, target: T, signal: AbortSignal, overrides: Partial<PluginWorkspaceFilesV6> = {}) {
  const unused = (): never => { throw new Error("Unexpected workspace files operation"); };
  const files: PluginWorkspaceFilesV6 = {
    capabilityVersion: 1, defaultUploadFolder: "uploads", maxInlinePreviewBytes: 1024,
    readFile: unused, listFiles: unused, writeFile: unused, deleteFile: unused, moveFile: unused,
    deleteDirectory: unused, moveDirectory: unused, previewUrl: unused, downloadUrl: unused, uploadFile: unused,
    ...overrides,
  };
  return { ...machineHelpers(pluginId, target, signal), files };
}
