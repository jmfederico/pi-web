import { PI_WEB_PLUGIN_LIFECYCLE_VERSION } from "../../../shared/apiTypes";
import { machineScopedManifestPluginId } from "../../../shared/machinePluginIds";
import { requirePluginBackendRevision } from "../../../shared/pluginBackendProtocol";
import { isPiWebBundledPluginId, isPiWebPluginId, isReservedPiWebPluginId } from "../../../shared/pluginIds";
import { REQUIRED_TERMINAL_PLUGIN_ID, type TerminalPluginMode } from "../../../shared/requiredTerminalPlugin";
import { resolveAppUrl, type AppUrlContext } from "../appUrl";
import { adaptPublicPlugin } from "./publicContext";
import { supportsBrowserPluginApi, unsupportedBrowserPluginApi } from "./browserPluginVersion";
import type { PiWebPlugin, PiWebPluginRegistration, PiWebPluginRegistrationDeclaration } from "./types";

export interface PluginManifestEntry {
  id: string;
  module: string;
  backendRevision?: string;
  pairedRequestVersion?: 1;
  pairedChannelVersion?: 1;
  pairedResourceVersion?: 1;
  source?: string;
  scope?: string;
  machineSpecific: boolean;
}

interface PluginManifest {
  terminalMode: TerminalPluginMode;
  plugins: PluginManifestEntry[];
}

export interface LoadExternalPluginsOptions {
  machineId?: string;
  shouldLoadPlugin?: (entry: PluginManifestEntry) => boolean;
  moduleLoader?: (moduleUrl: string) => Promise<unknown>;
}

export interface ExternalPluginLoadFailure {
  entry: PluginManifestEntry;
  error: unknown;
}

export interface ExternalPluginLoadResult {
  terminalMode: TerminalPluginMode;
  /** Validated manifest intent, retained even when the corresponding import fails. */
  declarations: PiWebPluginRegistrationDeclaration[];
  registrations: PiWebPluginRegistration[];
  failures: ExternalPluginLoadFailure[];
}

export async function loadExternalPlugins(manifestUrl = "pi-web-plugins/manifest.json", options: LoadExternalPluginsOptions = {}): Promise<ExternalPluginLoadResult> {
  const resolvedManifestUrl = resolveAppUrl(manifestUrl);
  const manifest = await fetchPluginManifest(resolvedManifestUrl);

  const declarations: PiWebPluginRegistrationDeclaration[] = [];
  const registrations: PiWebPluginRegistration[] = [];
  const failures: ExternalPluginLoadFailure[] = [];
  // Bundled defaults are discovered before installed/project plugins, which can
  // override automatic renderer defaults. Preserve manifest order within each group.
  const selected = manifest.plugins.filter((entry) => options.shouldLoadPlugin?.(entry) !== false)
    .sort((left, right) => Number(right.scope === "bundled") - Number(left.scope === "bundled"));
  const loadModule = options.moduleLoader ?? importPluginModule;
  const imports = new Map<PluginManifestEntry, Promise<PiWebPlugin>>();
  const startImport = (entry: PluginManifestEntry): Promise<PiWebPlugin> => {
    const existing = imports.get(entry);
    if (existing !== undefined) return existing;
    const moduleImport = (async () => {
      const moduleUrl = resolvePluginModuleUrl(entry.module, resolvedManifestUrl);
      return parsePluginModule(await loadModule(moduleUrl), moduleUrl);
    })();
    // Settled in discovery order below; this only prevents an early rejection being reported as unhandled.
    moduleImport.catch(() => undefined);
    imports.set(entry, moduleImport);
    return moduleImport;
  };
  // Download modules in parallel so startup costs one round trip per module depth rather than per
  // plugin, while still registering in discovery order. A required Terminal loads alone first so its
  // failure stops before any ordinary plugin module is imported.
  const terminalFirst = manifest.terminalMode === "required" && selected[0]?.id === REQUIRED_TERMINAL_PLUGIN_ID;
  if (!terminalFirst) selected.forEach((entry) => { void startImport(entry); });
  for (const [index, entry] of selected.entries()) {
    const declaration = registrationDeclaration(entry, options.machineId);
    declarations.push(declaration);
    try {
      const plugin = await startImport(entry);
      if (terminalFirst && index === 0) selected.slice(1).forEach((next) => { void startImport(next); });
      registrations.push({
        ...declaration,
        plugin,
        ...(entry.backendRevision === undefined ? {} : { backendRevision: entry.backendRevision }),
        ...(entry.pairedRequestVersion === undefined ? {} : { pairedRequestVersion: entry.pairedRequestVersion }),
        ...(entry.pairedChannelVersion === undefined ? {} : { pairedChannelVersion: entry.pairedChannelVersion }),
        ...(entry.pairedResourceVersion === undefined ? {} : { pairedResourceVersion: entry.pairedResourceVersion }),
      });
    } catch (error) {
      failures.push({ entry, error });
      if (manifest.terminalMode === "required" && entry.id === REQUIRED_TERMINAL_PLUGIN_ID) {
        return { terminalMode: manifest.terminalMode, declarations, registrations: [], failures };
      }
    }
  }
  return { terminalMode: manifest.terminalMode, declarations, registrations, failures };
}

export function resolvePluginModuleUrl(moduleReference: string, manifestUrl: string, appUrlContext?: AppUrlContext): string {
  if (!moduleReference.startsWith("/")) return new URL(moduleReference, manifestUrl).toString();
  return appUrlContext === undefined ? resolveAppUrl(moduleReference) : resolveAppUrl(moduleReference, appUrlContext);
}

async function importPluginModule(moduleUrl: string): Promise<unknown> {
  return import(/* @vite-ignore */ moduleUrl);
}

async function fetchPluginManifest(manifestUrl: string): Promise<PluginManifest> {
  const response = await fetch(manifestUrl, { cache: "no-store" });
  if (!response.ok) throw new Error(await pluginManifestResponseError(response));
  return parseManifest(await response.json());
}

function parseManifest(value: unknown): PluginManifest {
  if (!isRecord(value) || !Array.isArray(value["plugins"])) throw new Error("Invalid plugin manifest");
  if (value["lifecycleVersion"] !== PI_WEB_PLUGIN_LIFECYCLE_VERSION) throw new Error("Unsupported plugin manifest lifecycle version");
  const terminalMode = parseTerminalMode(value["terminalMode"]);
  const plugins = value["plugins"].map((entry) => {
    if (!isRecord(entry) || typeof entry["id"] !== "string" || typeof entry["module"] !== "string" || entry["module"] === "") throw new Error("Invalid plugin manifest entry");
    const id = entry["id"];
    if (!isPiWebPluginId(id)) throw new Error(`Invalid plugin manifest id: ${id}`);
    const source = optionalString(entry["source"]);
    const scope = optionalString(entry["scope"]);
    if (isReservedPiWebPluginId(id)
      && !(isPiWebBundledPluginId(id) && source === "bundled" && scope === "bundled")) {
      throw new Error(`Reserved plugin manifest id: ${id}`);
    }
    const backendRevision = parseBackendRevision(entry["backendRevision"]);
    const pairedRequestVersion = parsePairedCapabilityVersion(entry["pairedRequestVersion"]);
    const pairedChannelVersion = parsePairedCapabilityVersion(entry["pairedChannelVersion"]);
    const pairedResourceVersion = parsePairedCapabilityVersion(entry["pairedResourceVersion"]);
    if ((pairedRequestVersion !== undefined || pairedChannelVersion !== undefined || pairedResourceVersion !== undefined) && backendRevision === undefined) throw new Error("Invalid plugin manifest entry");
    return {
      id,
      module: entry["module"],
      ...(backendRevision === undefined ? {} : { backendRevision }),
      ...(pairedRequestVersion === undefined ? {} : { pairedRequestVersion }),
      ...(pairedChannelVersion === undefined ? {} : { pairedChannelVersion }),
      ...(pairedResourceVersion === undefined ? {} : { pairedResourceVersion }),
      ...(source === undefined ? {} : { source }),
      ...(scope === undefined ? {} : { scope }),
      machineSpecific: parseMachineSpecific(entry["machineSpecific"]),
    };
  });
  const ids = new Set<string>();
  for (const plugin of plugins) {
    if (ids.has(plugin.id)) throw new Error(`Duplicate plugin manifest id: ${plugin.id}`);
    ids.add(plugin.id);
  }
  const terminal = plugins.find(({ id }) => id === REQUIRED_TERMINAL_PLUGIN_ID);
  if (terminalMode === "required") {
    if (terminal === undefined || plugins[0] !== terminal || !terminal.machineSpecific) {
      throw new Error("Required Terminal plugin manifest entry is unavailable or out of order");
    }
    if (terminal.backendRevision === undefined || terminal.pairedRequestVersion !== 1 || terminal.pairedChannelVersion !== 1) {
      throw new Error("Required Terminal plugin manifest entry is incompatible");
    }
  } else if (terminal !== undefined) {
    throw new Error("Recovery-disabled plugin manifest must not publish Terminal");
  }
  return { terminalMode, plugins };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseTerminalMode(value: unknown): TerminalPluginMode {
  if (value === "required" || value === "recovery-disabled") return value;
  throw new Error("Invalid plugin manifest Terminal mode");
}

async function pluginManifestResponseError(response: Response): Promise<string> {
  let detail: string | undefined;
  try {
    const value: unknown = await response.json();
    if (isRecord(value)) {
      const error = value["error"];
      const responseDetail = value["detail"];
      const message = value["message"];
      detail = typeof responseDetail === "string"
        ? `${typeof error === "string" ? `${error}: ` : ""}${responseDetail}`
        : typeof message === "string" ? message
          : typeof error === "string" ? error : undefined;
    }
  } catch {
    // Status metadata remains a useful bounded error when the body is not JSON.
  }
  const status = `${String(response.status)}${response.statusText === "" ? "" : ` ${response.statusText}`}`;
  return `Failed to load plugin manifest (${status})${detail === undefined ? "" : `: ${detail}`}`;
}

function parseBackendRevision(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  try {
    return requirePluginBackendRevision(value);
  } catch {
    throw new Error("Invalid plugin manifest entry");
  }
}

function parsePairedCapabilityVersion(value: unknown): 1 | undefined {
  if (value === undefined) return undefined;
  if (value !== 1) throw new Error("Invalid plugin manifest entry");
  return value;
}

function parseMachineSpecific(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new Error("Invalid plugin manifest entry");
  return value;
}

function registrationDeclaration(entry: PluginManifestEntry, machineId: string | undefined): PiWebPluginRegistrationDeclaration {
  return Object.freeze({
    id: machineId === undefined ? entry.id : machineScopedManifestPluginId(machineId, entry.id),
    machineSpecific: entry.machineSpecific,
    ...(entry.source === undefined ? {} : { manifestSource: entry.source }),
    ...(entry.scope === undefined ? {} : { manifestScope: entry.scope }),
    ...(machineId === undefined ? {} : { machineId, sourcePluginId: entry.id }),
  });
}

export function parsePluginModule(module: unknown, moduleUrl: string): PiWebPlugin {
  if (!isRecord(module)) throw new Error(`Plugin module ${moduleUrl} did not export an object`);
  const plugin = module["default"];
  if (isRecord(plugin) && !supportsBrowserPluginApi(plugin["apiVersion"])) {
    throw new Error(unsupportedBrowserPluginApi(moduleUrl, plugin["apiVersion"]));
  }
  if (!isPiWebPlugin(plugin)) throw new Error(`Plugin module ${moduleUrl} default export is not a PiWebPlugin`);
  return adaptPublicPlugin(plugin);
}

function isPiWebPlugin(value: unknown): value is PiWebPlugin {
  return isRecord(value) && supportsBrowserPluginApi(value["apiVersion"]) && typeof value["name"] === "string" && typeof value["activate"] === "function";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
