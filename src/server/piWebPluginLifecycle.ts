import {
  PI_WEB_PLUGIN_LIFECYCLE_VERSION,
  type PiWebPluginDiagnostic,
  type PiWebPluginInfo,
  type PiWebPluginRuntimeStatus,
  type PiWebPluginSafeStart,
  type PiWebPluginsResponse,
  type PiWebPluginServerInfo,
} from "../shared/apiTypes.js";
import { PI_WEB_PLUGIN_RECOVERY_COMMANDS, pluginDisableRecoveryCommand } from "../shared/pluginRecoveryCommands.js";
import { REQUIRED_TERMINAL_PLUGIN_ID } from "../shared/requiredTerminalPlugin.js";
import type { ServerPluginHealthInspection, ServerPluginRuntimeRecord } from "./plugins/serverPluginRuntime.js";
import type {
  PiWebPluginCatalogDiagnostic,
  PiWebPluginCatalogEntry,
  PiWebPluginCatalogSnapshot,
} from "./piWebPluginCatalog.js";
import type { WorkspaceProviderRuntimeSnapshot } from "./workspaces/workspaceCatalog.js";

export type ProviderRuntimeLoadResult =
  | { status: "available"; snapshot: WorkspaceProviderRuntimeSnapshot }
  | { status: Exclude<PiWebPluginRuntimeStatus, "available">; message: string };

export interface ReconciledBrowserPlugin {
  plugin: PiWebPluginCatalogEntry;
  assetMode: BrowserAssetMode;
  backendRevision?: string;
  pairedRequestVersion?: 1;
  pairedChannelVersion?: 1;
  pairedResourceVersion?: 1;
}

// A distributed backend update can only use assets already paired with the running backend.
type BrowserAssetMode = "current" | "mixed" | "cached";

export interface PiWebPluginLifecycleReconciliation {
  response: PiWebPluginsResponse;
  browserPlugins: readonly ReconciledBrowserPlugin[];
}

/** Pure desired/active reconciliation shared by the manifest and diagnostics API. */
export function reconcilePiWebPluginLifecycle(
  desired: PiWebPluginCatalogSnapshot,
  runtime: ProviderRuntimeLoadResult,
  browserModuleUrl: (plugin: PiWebPluginCatalogEntry) => string,
  desiredSafeStart?: PiWebPluginSafeStart | "off",
  relaxBrowserPairing = false,
): PiWebPluginLifecycleReconciliation {
  const activeSnapshot = runtime.status === "available" ? runtime.snapshot : undefined;
  const desiredById = new Map(desired.plugins.map((plugin) => [plugin.id, plugin]));
  const recordsById = new Map(activeSnapshot?.records.map((record) => [record.pluginId, record]) ?? []);
  const healthById = new Map(activeSnapshot?.health.map((inspection) => [inspection.pluginId, inspection]) ?? []);
  const diagnostics = publicDiagnostics(desired.diagnostics, activeSnapshot?.diagnostics ?? []);
  const conflictIds = new Set(diagnostics.flatMap((diagnostic) => diagnostic.kind === "conflict" && diagnostic.pluginId !== undefined ? [diagnostic.pluginId] : []));
  const pluginIds = new Set([...desiredById.keys(), ...recordsById.keys()]);
  const browserPlugins: ReconciledBrowserPlugin[] = [];
  const activeSafeStart = activeSnapshot?.safeStart ?? "off";
  const effectiveDesiredSafeStart = desiredSafeStart ?? activeSafeStart;
  // Only sessiond's immutable snapshot may declare intentional no-Terminal
  // recovery. Without one, normal required mode remains fail-closed.
  const terminalMode = activeSnapshot?.terminalMode ?? "required";

  const plugins = [...pluginIds]
    .sort(requiredTerminalIdFirst)
    .map((pluginId): PiWebPluginInfo => {
      const plugin = desiredById.get(pluginId);
      const record = recordsById.get(pluginId);
      const server = plugin?.serverModule !== undefined || record !== undefined
        ? serverInfo(pluginId, plugin, record, healthById.get(pluginId), runtime.status, activeSafeStart, effectiveDesiredSafeStart)
        : undefined;

      const browserSelection = activeSnapshot !== undefined
        && plugin?.browserModule !== undefined
        && (terminalMode === "required" || plugin.id !== REQUIRED_TERMINAL_PLUGIN_ID)
        ? selectBrowserArtifact(plugin, server, record, effectiveDesiredSafeStart, relaxBrowserPairing)
        : undefined;
      if (plugin !== undefined && browserSelection !== undefined) {
        browserPlugins.push({
          plugin,
          assetMode: browserSelection,
          ...(server?.activeRevision === undefined ? {} : { backendRevision: server.activeRevision }),
          ...(record?.pairedRequestVersion === undefined ? {} : { pairedRequestVersion: record.pairedRequestVersion }),
          ...(record?.pairedChannelVersion === undefined ? {} : { pairedChannelVersion: record.pairedChannelVersion }),
          ...(record?.pairedResourceVersion === undefined ? {} : { pairedResourceVersion: record.pairedResourceVersion }),
        });
      }

      if (plugin !== undefined) {
        return {
          id: plugin.id,
          ...(plugin.id === REQUIRED_TERMINAL_PLUGIN_ID ? { required: true as const } : {}),
          ...(activeSnapshot === undefined
            || plugin.browserModule === undefined
            || (terminalMode === "recovery-disabled" && plugin.id === REQUIRED_TERMINAL_PLUGIN_ID)
            ? {}
            : { module: browserModuleUrl(plugin) }),
          source: plugin.source,
          scope: plugin.scope,
          machineSpecific: plugin.machineSpecific,
          enabled: plugin.enabled,
          discovered: true,
          conflict: conflictIds.has(plugin.id),
          ...(server === undefined ? {} : { server }),
        };
      }

      if (record === undefined || server === undefined) throw new Error(`Missing active server plugin record: ${pluginId}`);
      return {
        id: record.pluginId,
        ...(record.pluginId === REQUIRED_TERMINAL_PLUGIN_ID ? { required: true as const } : {}),
        source: record.source,
        scope: record.scope,
        machineSpecific: record.machineSpecific,
        enabled: false,
        discovered: false,
        conflict: conflictIds.has(record.pluginId),
        server,
      };
    });

  const safeStartRestartRequired = desiredSafeStart === undefined
    ? false
    : runtime.status === "available"
      ? desiredSafeStart !== (activeSnapshot?.safeStart ?? "off")
      : desiredSafeStart !== "off";
  const restartRequired = safeStartRestartRequired || plugins.some((plugin) => plugin.server?.restartRequired === true);
  return {
    response: {
      lifecycleVersion: PI_WEB_PLUGIN_LIFECYCLE_VERSION,
      plugins,
      diagnostics,
      serverRuntime: {
        status: runtime.status,
        terminalMode,
        ...(activeSnapshot?.safeStart === undefined ? {} : { safeStart: activeSnapshot.safeStart }),
        ...(desiredSafeStart === undefined ? {} : { desiredSafeStart }),
        restartRequired,
        ...(runtime.status === "available" ? {} : { message: runtime.message }),
        recovery: PI_WEB_PLUGIN_RECOVERY_COMMANDS,
      },
    },
    browserPlugins: Object.freeze(browserPlugins),
  };
}

function serverInfo(
  pluginId: string,
  desired: PiWebPluginCatalogEntry | undefined,
  active: ServerPluginRuntimeRecord | undefined,
  health: ServerPluginHealthInspection | undefined,
  runtimeStatus: PiWebPluginRuntimeStatus,
  activeSafeStart: PiWebPluginSafeStart | "off",
  desiredSafeStart: PiWebPluginSafeStart | "off",
): PiWebPluginServerInfo {
  const staleRevision = revisionsAreStale(desired, active);
  const state = runtimeStatus !== "available"
    ? "unknown"
    : active?.state ?? (desired !== undefined && !serverEnabledForSafeStart(desired, activeSafeStart) ? "disabled" : "missing");
  const restartRequired = runtimeStatus === "available" && serverRestartRequired(desired, active, staleRevision, desiredSafeStart);
  const phase = active?.phase ?? health?.phase;
  const message = active?.message ?? health?.error;
  return {
    state,
    ...(desired?.serverModule === undefined ? {} : { desiredRevision: desired.serverModule.revision }),
    ...(active === undefined ? {} : { activeRevision: active.moduleRevision }),
    ...(phase === undefined ? {} : { phase }),
    ...(message === undefined ? {} : { message }),
    ...(health === undefined ? {} : {
      health: {
        status: health.health.status,
        ...(health.health.message === undefined ? {} : { message: health.health.message }),
      },
    }),
    staleRevision,
    restartRequired,
    disableCommand: pluginDisableRecoveryCommand(pluginId),
  };
}

function serverRestartRequired(
  desired: PiWebPluginCatalogEntry | undefined,
  active: ServerPluginRuntimeRecord | undefined,
  staleRevision: boolean,
  desiredSafeStart: PiWebPluginSafeStart | "off",
): boolean {
  if (desired === undefined) {
    if (active === undefined) return false;
    return active.state !== "disabled";
  }
  const shouldBeActive = serverEnabledForSafeStart(desired, desiredSafeStart);
  if (active === undefined) return shouldBeActive;
  if (!shouldBeActive) return active.state !== "disabled";
  if (staleRevision) return true;
  return active.state !== "active";
}

function serverEnabledForSafeStart(plugin: PiWebPluginCatalogEntry, safeStart: PiWebPluginSafeStart | "off"): boolean {
  return plugin.enabled
    && safeStart !== "none"
    && (safeStart !== "bundled-only" || plugin.scope === "bundled");
}

function selectBrowserArtifact(
  plugin: PiWebPluginCatalogEntry,
  server: PiWebPluginServerInfo | undefined,
  active: ServerPluginRuntimeRecord | undefined,
  desiredSafeStart: PiWebPluginSafeStart | "off",
  relaxBrowserPairing: boolean,
): BrowserAssetMode | undefined {
  if (server === undefined) return plugin.enabled ? "current" : undefined;
  if (plugin.serverModule === undefined || active === undefined || server.state !== "active"
    || server.health?.status === "unhealthy" || !matchesActivePlugin(plugin, active)) return undefined;

  if (!serverEnabledForSafeStart(plugin, desiredSafeStart)) {
    // The exact startup pair can remain active until restart; never adopt a newer UI here.
    return !relaxBrowserPairing && !server.staleRevision && plugin.browserModule?.revision === active.browserRevision
      ? "current" : undefined;
  }
  if (!server.staleRevision) return "current";
  return plugin.localDirectory === true || relaxBrowserPairing ? "mixed" : "cached";
}

function matchesActivePlugin(desired: PiWebPluginCatalogEntry, active: ServerPluginRuntimeRecord): boolean {
  return desired.settingsRevision === active.settingsRevision
    && desired.source === active.source
    && desired.scope === active.scope
    && desired.machineSpecific === active.machineSpecific;
}

function revisionsAreStale(
  desired: PiWebPluginCatalogEntry | undefined,
  active: ServerPluginRuntimeRecord | undefined,
): boolean {
  if (desired === undefined) return false;
  if (active === undefined) return false;
  return desired.serverModule?.revision !== active.moduleRevision || !matchesActivePlugin(desired, active);
}

function requiredTerminalIdFirst(left: string, right: string): number {
  if (left === REQUIRED_TERMINAL_PLUGIN_ID) return right === REQUIRED_TERMINAL_PLUGIN_ID ? 0 : -1;
  if (right === REQUIRED_TERMINAL_PLUGIN_ID) return 1;
  return left.localeCompare(right);
}

function publicDiagnostics(
  desired: readonly PiWebPluginCatalogDiagnostic[],
  active: readonly PiWebPluginCatalogDiagnostic[],
): PiWebPluginDiagnostic[] {
  return [
    ...desired.map((diagnostic) => publicDiagnostic(diagnostic, "desired")),
    ...active.map((diagnostic) => publicDiagnostic(diagnostic, "active")),
  ];
}

function publicDiagnostic(
  diagnostic: PiWebPluginCatalogDiagnostic,
  snapshot: PiWebPluginDiagnostic["snapshot"],
): PiWebPluginDiagnostic {
  return {
    kind: diagnostic.code === "duplicate-id" ? "conflict" : "discovery",
    snapshot,
    source: diagnostic.source,
    message: diagnostic.message,
    ...(diagnostic.pluginId === undefined ? {} : { pluginId: diagnostic.pluginId }),
  };
}
