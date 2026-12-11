import { createHash, type Hash } from "node:crypto";
import { existsSync, type Dirent } from "node:fs";
import { open, opendir, readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { DefaultPackageManager, SettingsManager } from "../piSdk.js";
import { effectivePiWebConfig, piWebDataDir, type PiWebConfig } from "../config.js";
import type { PiWebPluginScope, PiWebPluginSettings } from "../shared/apiTypes.js";
import { isPiWebBundledPluginId, isPiWebPluginId, isReservedPiWebPluginId } from "../shared/pluginIds.js";
import { REQUIRED_TERMINAL_PLUGIN_ID } from "../shared/requiredTerminalPlugin.js";
import type { PiWebThemeMetadata, PiWebThemePairMetadata } from "../shared/themeCatalog.js";
import { parseThemeMetadata } from "./themeMetadata.js";
import { KNOWN_AUTO_INSTALLABLE_PI_PACKAGES, resolveShippedPiPackagePath } from "./knownAutoInstallPiPackages.js";

export interface ConfiguredPiPackage {
  source: string;
  scope: "user" | "project";
  installedPath?: string;
}

export interface PiPackageProvider {
  listPackages(): ConfiguredPiPackage[];
  getInstalledPath(source: string, scope: "user" | "project"): string | undefined;
}

export interface LocalPluginRoot {
  path: string;
  source: string;
  scope: PiWebPluginScope;
}

export interface PiWebPluginCatalogModule {
  /** Package-relative module path from piWeb.plugins metadata. */
  path: string;
  /** Canonical file path, already checked to remain inside packageRoot. */
  filePath: string;
  /** Content revision for this side of the plugin. */
  revision: string;
}

export interface PiWebPluginCatalogBrowserRoot {
  /** Package-relative directory whose contents are browser-public. */
  path: string;
  /** Canonical directory path, already checked to remain inside packageRoot. */
  directoryPath: string;
}

export interface PiWebPluginPackageEntry {
  id: string;
  /** Desired enabled state when configuration is absent; omission means true. */
  defaultEnabled?: boolean;
  packageRoot: string;
  browserRoot?: PiWebPluginCatalogBrowserRoot;
  browserModule?: PiWebPluginCatalogModule;
  serverModule?: PiWebPluginCatalogModule;
  /** Static gateway metadata; independent of sessiond activation. */
  themes?: PiWebThemeMetadata[];
  themePairs?: PiWebThemePairMetadata[];
  themeRevision?: string;
  source: string;
  scope: PiWebPluginScope;
  /** Set by discovery for live directories, not by package metadata. */
  localDirectory?: true;
  machineSpecific: boolean;
}

export interface PiWebPluginCatalogEntry extends PiWebPluginPackageEntry {
  enabled: boolean;
  settings: Readonly<PiWebPluginSettings>;
  /** Non-secret fingerprint of server settings captured by sessiond at startup. */
  settingsRevision: string;
}

export type PiWebPluginCatalogDiagnosticCode = "invalid-package" | "reserved-id" | "duplicate-id" | "required-plugin-config";

export interface PiWebPluginCatalogDiagnostic {
  code: PiWebPluginCatalogDiagnosticCode;
  source: string;
  message: string;
  pluginId?: string;
}

export interface PiWebPluginCatalogSnapshot {
  plugins: PiWebPluginCatalogEntry[];
  diagnostics: PiWebPluginCatalogDiagnostic[];
}

export interface PiWebPluginCatalogSnapshotOptions {
  scope?: PiWebPluginScope;
}

export interface PiWebPluginPackageArtifact {
  revision: string;
  files: ReadonlyMap<string, Buffer>;
  byteLength: number;
}

export interface PiWebPluginCatalogOptions {
  roots?: LocalPluginRoot[];
  cwd?: string;
  agentDir?: string;
  agentDirProvider?: () => string | Promise<string>;
  packageProvider?: PiPackageProvider | false;
  configProvider?: () => PiWebConfig | Promise<PiWebConfig>;
  /** Directory enumeration seam used to enforce exact browser metadata spelling. */
  directoryEntryNamesProvider?: (directoryPath: string) => Promise<readonly string[]>;
  warningSink?: (message: string) => void;
}

type DirectoryEntryNamesProvider = NonNullable<PiWebPluginCatalogOptions["directoryEntryNamesProvider"]>;

function defaultDirectoryEntryNamesProvider(directoryPath: string): Promise<string[]> {
  return readdir(directoryPath);
}

interface PiWebPackageConfig {
  plugins: PiWebPluginMetadataEntry[];
}

interface PiWebPluginMetadataEntry {
  id: string;
  defaultEnabled?: boolean;
  browserRoot?: string;
  module?: string;
  serverModule?: string;
  themes?: PiWebThemeMetadata[];
  themePairs?: PiWebThemePairMetadata[];
  machineSpecific: boolean;
}

type ReportDiagnostic = (
  source: string,
  error: unknown,
  details?: { code?: PiWebPluginCatalogDiagnosticCode; pluginId?: string },
) => void;

export class DefaultPiPackageProvider implements PiPackageProvider {
  constructor(
    private readonly cwd: string,
    private readonly agentDir: string,
  ) {}

  listPackages(): ConfiguredPiPackage[] {
    return this.createPackageManager().listConfiguredPackages();
  }

  getInstalledPath(source: string, scope: "user" | "project"): string | undefined {
    return this.createPackageManager().getInstalledPath(source, scope);
  }

  private createPackageManager(): DefaultPackageManager {
    return new DefaultPackageManager({
      cwd: this.cwd,
      agentDir: this.agentDir,
      settingsManager: SettingsManager.create(this.cwd, this.agentDir),
    });
  }
}

/**
 * Process-neutral package discovery shared by browser serving and sessiond's
 * startup activator. Catalog reads never import or execute plugin code.
 */
export class PiWebPluginCatalog {
  private readonly roots: LocalPluginRoot[];
  private readonly agentDir: string | undefined;
  private readonly agentDirProvider: (() => string | Promise<string>) | undefined;
  private readonly staticPackageProvider: PiPackageProvider | undefined;
  private readonly packageProviderForAgentDir: ((agentDir: string) => PiPackageProvider) | undefined;
  private readonly configProvider: () => PiWebConfig | Promise<PiWebConfig>;
  private readonly directoryEntryNamesProvider: DirectoryEntryNamesProvider;
  private readonly warningSink: (message: string) => void;

  constructor(options: PiWebPluginCatalogOptions = {}) {
    const cwd = options.cwd ?? process.cwd();
    this.roots = options.roots ?? defaultPluginRoots(cwd);
    this.agentDir = options.agentDir;
    this.agentDirProvider = options.agentDirProvider;
    const packageProvider = options.packageProvider;
    this.staticPackageProvider = packageProvider === false || packageProvider === undefined ? undefined : packageProvider;
    this.packageProviderForAgentDir = packageProvider === false || packageProvider !== undefined
      ? undefined
      : (agentDir) => new DefaultPiPackageProvider(cwd, agentDir);
    this.configProvider = options.configProvider ?? (() => effectivePiWebConfig({ cwd }).config);
    this.directoryEntryNamesProvider = options.directoryEntryNamesProvider ?? defaultDirectoryEntryNamesProvider;
    this.warningSink = options.warningSink ?? ((message) => { console.warn(message); });
  }

  async snapshot(options: PiWebPluginCatalogSnapshotOptions = {}): Promise<PiWebPluginCatalogSnapshot> {
    const config = await this.configProvider();
    const diagnostics: PiWebPluginCatalogDiagnostic[] = [];
    const plugins = await this.discoverPlugins(this.reporter(diagnostics), options.scope);
    if (config.plugins?.[REQUIRED_TERMINAL_PLUGIN_ID]?.enabled === false && plugins.some(isBundledTerminalPlugin)) {
      const message = `plugins[${JSON.stringify(REQUIRED_TERMINAL_PLUGIN_ID)}].enabled=false is ignored because Terminal is required; use serverPlugins.safeStart=none for recovery`;
      diagnostics.push({
        code: "required-plugin-config",
        source: "config",
        message,
        pluginId: REQUIRED_TERMINAL_PLUGIN_ID,
      });
      this.warningSink(message);
    }
    return {
      plugins: plugins.map((plugin) => applyDesiredState(plugin, config)),
      diagnostics,
    };
  }

  /**
   * Resolve the catalog winner for browser asset serving. A known local winner
   * remains readable even when active Pi-package discovery is unavailable.
   */
  async browserPlugin(pluginId: string): Promise<PiWebPluginPackageEntry | undefined> {
    if (!isPiWebPluginId(pluginId)
      || (isReservedPiWebPluginId(pluginId) && !isPiWebBundledPluginId(pluginId))) return undefined;
    const report = this.reporter([]);
    const localRecords = new Map<string, PiWebPluginPackageEntry>();
    for (const plugin of await this.discoverLocalPlugins(report)) addUnique(localRecords, plugin, report);
    const local = localRecords.get(pluginId);
    if (local !== undefined) return local.browserModule === undefined ? undefined : local;

    const packageProvider = await this.currentPackageProvider();
    if (packageProvider === undefined) return undefined;
    const packageRecords = new Map<string, PiWebPluginPackageEntry>();
    for (const plugin of await this.discoverPiPackagePlugins(packageProvider, report)) addUnique(packageRecords, plugin, report);
    const plugin = packageRecords.get(pluginId);
    return plugin?.browserModule === undefined ? undefined : plugin;
  }

  private reporter(diagnostics: PiWebPluginCatalogDiagnostic[]): ReportDiagnostic {
    return (source, error, details = {}) => {
      const message = error instanceof Error ? error.message : String(error);
      const reservedId = error instanceof ReservedPiWebPluginIdError ? error.pluginId : undefined;
      const pluginId = details.pluginId ?? reservedId;
      diagnostics.push({
        code: details.code ?? (reservedId === undefined ? "invalid-package" : "reserved-id"),
        source,
        message,
        ...(pluginId === undefined ? {} : { pluginId }),
      });
      this.warningSink(`Skipping PI WEB plugin from ${source}: ${message}`);
    };
  }

  private async discoverPlugins(report: ReportDiagnostic, scope: PiWebPluginScope | undefined): Promise<PiWebPluginPackageEntry[]> {
    const records = new Map<string, PiWebPluginPackageEntry>();
    for (const plugin of await this.discoverLocalPlugins(report, scope)) addUnique(records, plugin, report);
    const packageProvider = scope === "bundled" ? undefined : await this.currentPackageProvider();
    if (packageProvider !== undefined) {
      for (const plugin of await this.discoverPiPackagePlugins(packageProvider, report)) {
        if (scope === undefined || plugin.scope === scope) addUnique(records, plugin, report);
      }
    }
    return [...records.values()].sort((left, right) => left.id.localeCompare(right.id));
  }

  private async currentPackageProvider(): Promise<PiPackageProvider | undefined> {
    if (this.staticPackageProvider !== undefined) return this.staticPackageProvider;
    if (this.packageProviderForAgentDir === undefined) return undefined;
    return this.packageProviderForAgentDir(await this.currentAgentDir());
  }

  private async currentAgentDir(): Promise<string> {
    if (this.agentDirProvider !== undefined) return await this.agentDirProvider();
    if (this.agentDir !== undefined) return this.agentDir;
    throw new Error("Pi package plugin discovery requires an explicit active agent directory");
  }

  private async discoverLocalPlugins(report: ReportDiagnostic, scope?: PiWebPluginScope): Promise<PiWebPluginPackageEntry[]> {
    const plugins: PiWebPluginPackageEntry[] = [];
    for (const root of this.roots) {
      if (scope === undefined || root.scope === scope) {
        plugins.push(...await discoverLocalRoot(root, report, this.directoryEntryNamesProvider));
      }
    }
    return plugins;
  }

  private async discoverPiPackagePlugins(packageProvider: PiPackageProvider, report: ReportDiagnostic): Promise<PiWebPluginPackageEntry[]> {
    const plugins: PiWebPluginPackageEntry[] = [];
    for (const configuredPackage of packageProvider.listPackages()) {
      const root = configuredPackage.installedPath ?? packageProvider.getInstalledPath(configuredPackage.source, configuredPackage.scope);
      if (root === undefined) continue;
      try {
        plugins.push(...await discoverPackageRoot(root, configuredPackage, this.directoryEntryNamesProvider));
      } catch (error) {
        report(configuredPackage.source, error);
      }
    }
    return plugins;
  }
}

export function defaultPluginRoots(cwd: string): LocalPluginRoot[] {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = join(moduleDir, "..", "..");
  return [
    { path: bundledPluginRoot(packageRoot), source: "bundled", scope: "bundled" },
    ...sourceCheckoutPluginRoots(cwd),
    { path: join(piWebDataDir(), "plugins"), source: "local", scope: "local" },
  ];
}

function bundledPluginRoot(packageRoot: string): string {
  return join(packageRoot, "dist", "pi-web-plugins");
}

function sourceCheckoutPluginRoots(cwd: string): LocalPluginRoot[] {
  const pluginsRoot = join(cwd, "plugins");
  if (!existsSync(join(cwd, "src", "server", "index.ts")) || !existsSync(pluginsRoot)) return [];
  return [{ path: pluginsRoot, source: "dev", scope: "local" }];
}

async function discoverLocalRoot(
  root: LocalPluginRoot,
  report: ReportDiagnostic,
  directoryEntryNamesProvider: DirectoryEntryNamesProvider,
): Promise<PiWebPluginPackageEntry[]> {
  if (!existsSync(root.path)) return [];
  const entries = await readdir(root.path, { withFileTypes: true }).catch(() => []);
  const plugins: PiWebPluginPackageEntry[] = [];
  for (const entry of entries) {
    if (!isPiWebPluginId(entry.name)) continue;
    const pluginRoot = join(root.path, entry.name);
    const pluginStat = entry.isDirectory() ? undefined : entry.isSymbolicLink() ? await stat(pluginRoot).catch(() => undefined) : undefined;
    if (!entry.isDirectory() && pluginStat?.isDirectory() !== true) continue;
    try {
      plugins.push(...await discoverLocalPlugin(pluginRoot, root, directoryEntryNamesProvider));
    } catch (error) {
      report(pluginRoot, error);
    }
  }
  return plugins;
}

async function discoverLocalPlugin(
  root: string,
  localRoot: LocalPluginRoot,
  directoryEntryNamesProvider: DirectoryEntryNamesProvider,
): Promise<PiWebPluginPackageEntry[]> {
  const trustedBundledRoot = localRoot.source === "bundled" && localRoot.scope === "bundled";
  const config = await readPiWebPackageConfig(root, trustedBundledRoot);
  if (config === undefined) return [];
  const plugins = await discoverPluginEntries(root, config, directoryEntryNamesProvider);
  return plugins.map((plugin) => ({
    ...plugin, source: localRoot.source, scope: localRoot.scope,
    ...(localRoot.scope === "local" ? { localDirectory: true as const } : {}),
  }));
}

async function discoverPackageRoot(
  root: string,
  configuredPackage: ConfiguredPiPackage,
  directoryEntryNamesProvider: DirectoryEntryNamesProvider,
): Promise<PiWebPluginPackageEntry[]> {
  const config = await readPiWebPackageConfig(root);
  if (config === undefined) return [];
  const plugins = await discoverPluginEntries(root, config, directoryEntryNamesProvider);
  const localDirectory = await isLocalPackageDirectory(configuredPackage.source, plugins[0]?.packageRoot);
  return plugins.map((plugin) => ({
    ...plugin, source: configuredPackage.source, scope: configuredPackage.scope,
    ...(localDirectory ? { localDirectory: true as const } : {}),
  }));
}

async function isLocalPackageDirectory(source: string, canonicalRoot: string | undefined): Promise<boolean> {
  const path = source.trim();
  if (canonicalRoot === undefined || /\.(?:tgz|tar(?:\.gz)?)\/?$/iu.test(path)) return false;
  if (/^[a-z][\w+.-]*:/iu.test(path) && !path.startsWith("file:") && !win32.isAbsolute(path)) return false;
  // The host provisions these release packages with a directory path too.
  for (const known of KNOWN_AUTO_INSTALLABLE_PI_PACKAGES) {
    const shippedRoot = resolveShippedPiPackagePath(known);
    if (canonicalRoot === shippedRoot || canonicalRoot === await realpath(shippedRoot).catch(() => undefined)) return false;
  }
  return true;
}

async function discoverPluginEntries(
  root: string,
  config: PiWebPackageConfig,
  directoryEntryNamesProvider: DirectoryEntryNamesProvider,
): Promise<Omit<PiWebPluginPackageEntry, "source" | "scope">[]> {
  const packageRoot = await realpath(root);
  type PendingModule = Omit<PiWebPluginCatalogModule, "revision">;
  const plugins: (Omit<PiWebPluginPackageEntry, "source" | "scope" | "browserModule" | "serverModule"> & {
    browserModule?: PendingModule;
    serverModule?: PendingModule;
  })[] = [];
  for (const entry of config.plugins) {
    const browserRoot = entry.browserRoot === undefined
      ? undefined
      : await discoverBrowserRoot(packageRoot, entry.id, entry.browserRoot, directoryEntryNamesProvider);
    const browserModule = entry.module === undefined
      ? undefined
      : await discoverModule(packageRoot, entry.id, "browser", entry.module, directoryEntryNamesProvider, browserRoot);
    const serverModule = entry.serverModule === undefined
      ? undefined
      : await discoverModule(packageRoot, entry.id, "server", entry.serverModule, directoryEntryNamesProvider);
    for (const theme of entry.themes ?? []) {
      for (const sheet of theme.stylesheets) {
        const sheetPath = browserRoot?.path === "." ? sheet.path : `${browserRoot?.path ?? ""}/${sheet.path}`;
        await discoverModule(packageRoot, entry.id, "browser", sheetPath, directoryEntryNamesProvider, browserRoot);
      }
    }
    plugins.push({
      id: entry.id,
      ...(entry.themes === undefined ? {} : { themes: entry.themes }),
      ...(entry.themePairs === undefined ? {} : { themePairs: entry.themePairs }),
      packageRoot,
      ...(browserRoot === undefined ? {} : { browserRoot }),
      ...(browserModule === undefined ? {} : { browserModule }),
      ...(serverModule === undefined ? {} : { serverModule }),
      machineSpecific: entry.machineSpecific,
      ...(entry.defaultEnabled === undefined ? {} : { defaultEnabled: entry.defaultEnabled }),
    });
  }
  const serverModules = plugins.flatMap(({ serverModule }) => serverModule === undefined ? [] : [serverModule]);
  // A dedicated public directory is browser-owned. With a package-wide
  // browser root, only the explicitly declared browser entry is unambiguous.
  const browserRoots = plugins.flatMap(({ browserRoot }) => browserRoot === undefined || browserRoot.path === "."
    || serverModules.some((server) => isLogicalPathWithin(browserRoot.path, server.path)
      || isWithin(browserRoot.directoryPath, server.filePath)) ? [] : [browserRoot]);
  const browserEntries = new Set(plugins.flatMap(({ browserModule }) => browserModule === undefined
    || serverModules.some((server) => server.path === browserModule.path || server.filePath === browserModule.filePath)
    ? [] : [browserModule.filePath]));
  const backendHash = serverModules.length === 0 ? undefined : {
    hash: createHash("sha256"),
    isBrowserOnly: (filePath: string) => browserEntries.has(filePath) || browserRoots.some((root) => isWithin(root.directoryPath, filePath)),
  };
  const { revision } = await scanPiWebPluginPackage(packageRoot, undefined, backendHash);
  const backendRevision = backendHash === undefined ? revision : digestPackageHash(backendHash.hash);
  return plugins.map(({ browserModule, serverModule, ...plugin }) => ({
    ...plugin,
    ...(plugin.themes === undefined ? {} : { themeRevision: revision }),
    ...(browserModule === undefined ? {} : { browserModule: { ...browserModule, revision } }),
    ...(serverModule === undefined ? {} : { serverModule: { ...serverModule, revision: backendRevision } }),
  }));
}

async function discoverBrowserRoot(
  packageRoot: string,
  pluginId: string,
  path: string,
  directoryEntryNamesProvider: DirectoryEntryNamesProvider,
): Promise<PiWebPluginCatalogBrowserRoot> {
  const candidate = resolve(packageRoot, path);
  const [entryStat, directoryPath] = await Promise.all([
    stat(candidate).catch(() => undefined),
    realpath(candidate).catch(() => undefined),
  ]);
  if (entryStat?.isDirectory() !== true || directoryPath === undefined) throw new Error(`PI WEB plugin browser root not found for ${pluginId}: ${path}`);
  if (!isWithin(packageRoot, directoryPath)) throw new Error(`PI WEB plugin browser root escapes its package for ${pluginId}: ${path}`);
  const excludedDirectory = excludedArtifactDirectory(packageRoot, directoryPath);
  if (excludedDirectory !== undefined) {
    throw new Error(`PI WEB plugin browser root resolves inside excluded ${excludedDirectory} directory for ${pluginId}: ${path}`);
  }
  const pathSegments = path === "." ? [] : path.split("/");
  await validateBrowserDirectoryPrefixes(packageRoot, pluginId, "browser root", path, pathSegments);
  await validateBrowserPathSpelling(packageRoot, pluginId, "browser root", path, pathSegments, directoryEntryNamesProvider);
  return { path, directoryPath };
}

async function discoverModule(
  packageRoot: string,
  pluginId: string,
  kind: "browser" | "server",
  path: string,
  directoryEntryNamesProvider: DirectoryEntryNamesProvider,
  browserRoot?: PiWebPluginCatalogBrowserRoot,
): Promise<Omit<PiWebPluginCatalogModule, "revision">> {
  if (!isSafeRelativeModulePath(path)) throw new Error(`Unsafe PI WEB plugin ${kind} module path for ${pluginId}: ${path}`);
  const candidate = resolve(packageRoot, path);
  const [entryStat, filePath] = await Promise.all([
    stat(candidate).catch(() => undefined),
    realpath(candidate).catch(() => undefined),
  ]);
  if (entryStat?.isFile() !== true || filePath === undefined) throw new Error(`PI WEB plugin ${kind} module not found for ${pluginId}: ${path}`);
  if (!isWithin(packageRoot, filePath)) throw new Error(`PI WEB plugin ${kind} module escapes its package for ${pluginId}: ${path}`);
  const excludedDirectory = excludedArtifactDirectory(packageRoot, dirname(filePath));
  if (excludedDirectory !== undefined) {
    throw new Error(`PI WEB plugin ${kind} module resolves inside excluded ${excludedDirectory} directory for ${pluginId}: ${path}`);
  }
  if (browserRoot !== undefined && (!isLogicalPathWithin(browserRoot.path, path) || !isWithin(browserRoot.directoryPath, filePath))) {
    throw new Error(`PI WEB plugin browser module is outside browser root for ${pluginId}: ${path}`);
  }
  if (kind === "browser") {
    const pathSegments = path.split("/");
    await validateBrowserDirectoryPrefixes(packageRoot, pluginId, "browser module", path, pathSegments.slice(0, -1));
    await validateBrowserPathSpelling(packageRoot, pluginId, "browser module", path, pathSegments, directoryEntryNamesProvider);
  }
  return { path, filePath };
}

async function validateBrowserPathSpelling(
  packageRoot: string,
  pluginId: string,
  kind: "browser root" | "browser module",
  entryPath: string,
  pathSegments: readonly string[],
  directoryEntryNamesProvider: DirectoryEntryNamesProvider,
): Promise<void> {
  let directoryPath = packageRoot;
  for (const segment of pathSegments) {
    const entryNames = await directoryEntryNamesProvider(directoryPath);
    if (!entryNames.includes(segment)) {
      throw new Error(`PI WEB plugin ${kind} path does not exactly match package directory entries for ${pluginId}: ${entryPath}`);
    }
    directoryPath = join(directoryPath, segment);
  }
}

async function validateBrowserDirectoryPrefixes(
  packageRoot: string,
  pluginId: string,
  kind: "browser root" | "browser module",
  entryPath: string,
  directorySegments: readonly string[],
): Promise<void> {
  const canonicalAncestors = new Set([packageRoot]);
  let candidate = packageRoot;
  for (const segment of directorySegments) {
    candidate = join(candidate, segment);
    const [entryStat, directoryPath] = await Promise.all([
      stat(candidate).catch(() => undefined),
      realpath(candidate).catch(() => undefined),
    ]);
    if (entryStat?.isDirectory() !== true || directoryPath === undefined) {
      throw new Error(`PI WEB plugin ${kind} path cannot be traversed for ${pluginId}: ${entryPath}`);
    }
    if (!isWithin(packageRoot, directoryPath)) {
      throw new Error(`PI WEB plugin ${kind} path escapes its package for ${pluginId}: ${entryPath}`);
    }
    const excludedDirectory = excludedArtifactDirectory(packageRoot, directoryPath);
    if (excludedDirectory !== undefined) {
      throw new Error(`PI WEB plugin ${kind} path resolves inside excluded ${excludedDirectory} directory for ${pluginId}: ${entryPath}`);
    }
    // Keep discovery aligned with the artifact scanner, which skips a logical
    // directory cycle instead of capturing entries hidden behind that path.
    if ([...canonicalAncestors].some((ancestor) => isWithin(directoryPath, ancestor))) {
      throw new Error(`PI WEB plugin ${kind} path revisits a canonical ancestor for ${pluginId}: ${entryPath}`);
    }
    canonicalAncestors.add(directoryPath);
  }
}

export const PI_WEB_PLUGIN_ARTIFACT_MAX_ENTRIES = 4_096;
export const PI_WEB_PLUGIN_ARTIFACT_MAX_BYTES = 16 * 1024 * 1024;
const EXCLUDED_ARTIFACT_DIRECTORIES = new Set([".git", "node_modules"]);

interface PackageArtifactCapture {
  browserRoot: PiWebPluginCatalogBrowserRoot;
  files: Map<string, Buffer>;
}

interface PackageHashState {
  entries: number;
  byteLength: number;
  capture?: PackageArtifactCapture;
  backendHash?: BackendPackageHash;
}

interface BackendPackageHash {
  hash: Hash;
  isBrowserOnly(canonicalPath: string): boolean;
}

export async function computePiWebPluginPackageRevision(packageRoot: string): Promise<string> {
  return (await scanPiWebPluginPackage(packageRoot)).revision;
}

export async function readPiWebPluginPackageArtifact(
  packageRoot: string,
  browserRoot: PiWebPluginCatalogBrowserRoot,
): Promise<PiWebPluginPackageArtifact> {
  const files = new Map<string, Buffer>();
  const result = await scanPiWebPluginPackage(packageRoot, { browserRoot, files });
  return { ...result, files };
}

async function scanPiWebPluginPackage(
  packageRoot: string,
  capture?: PackageArtifactCapture,
  backendHash?: BackendPackageHash,
): Promise<{ revision: string; byteLength: number }> {
  const canonicalRoot = await realpath(packageRoot);
  const hash = createHash("sha256");
  const state: PackageHashState = {
    entries: 0, byteLength: 0,
    ...(capture === undefined ? {} : { capture }),
    ...(backendHash === undefined ? {} : { backendHash }),
  };
  await hashPackageDirectory(hash, canonicalRoot, canonicalRoot, "", new Set<string>(), state);
  return { revision: digestPackageHash(hash), byteLength: state.byteLength };
}

function digestPackageHash(hash: Hash): string {
  return `sha256:${hash.digest("hex")}`;
}

async function hashPackageDirectory(
  hash: Hash,
  packageRoot: string,
  directory: string,
  logicalDirectory: string,
  ancestors: Set<string>,
  state: PackageHashState,
): Promise<void> {
  const canonicalDirectory = await realpath(directory);
  if (!isWithin(packageRoot, canonicalDirectory)
    || excludedArtifactDirectory(packageRoot, canonicalDirectory) !== undefined
    || ancestors.has(canonicalDirectory)) return;
  const nextAncestors = new Set(ancestors).add(canonicalDirectory);
  const entries = await boundedDirectoryEntries(directory, state);

  for (const entry of entries) {
    const logicalPath = logicalDirectory === "" ? entry.name : `${logicalDirectory}/${entry.name}`;
    const candidate = join(directory, entry.name);
    const canonicalPath = await realpath(candidate).catch(() => undefined);
    const backendHash = state.backendHash;
    const record = (kind: string, ...values: (string | Buffer)[]) => {
      updatePackageHash(hash, kind, logicalPath, ...values);
      // Package metadata can change Node's backend resolution even when its target is public.
      if (backendHash !== undefined
        && (logicalPath === "package.json" || canonicalPath === undefined || !backendHash.isBrowserOnly(canonicalPath))) {
        updatePackageHash(backendHash.hash, kind, logicalPath, ...values);
      }
    };
    if (canonicalPath === undefined || !isWithin(packageRoot, canonicalPath)) {
      record("unavailable");
      continue;
    }
    const candidateStat = await stat(candidate).catch(() => undefined);
    if (candidateStat?.isDirectory() === true) {
      if (EXCLUDED_ARTIFACT_DIRECTORIES.has(entry.name)
        || excludedArtifactDirectory(packageRoot, canonicalPath) !== undefined) {
        record("excluded-directory");
        continue;
      }
      record("directory", relative(packageRoot, canonicalPath));
      await hashPackageDirectory(hash, packageRoot, candidate, logicalPath, nextAncestors, state);
      continue;
    }
    if (candidateStat?.isFile() === true) {
      if (excludedArtifactDirectory(packageRoot, dirname(canonicalPath)) !== undefined) {
        record("excluded-directory");
        continue;
      }
      const remainingBytes = PI_WEB_PLUGIN_ARTIFACT_MAX_BYTES - state.byteLength;
      const content = await readBoundedPackageFile(candidate, remainingBytes);
      state.byteLength += content.byteLength;
      if (state.capture !== undefined
        && isLogicalPathWithin(state.capture.browserRoot.path, logicalPath)
        && isWithin(state.capture.browserRoot.directoryPath, canonicalPath)) {
        state.capture.files.set(logicalPath, content);
      }
      record("file", relative(packageRoot, canonicalPath), content);
      continue;
    }
    record("other");
  }
}

async function boundedDirectoryEntries(directory: string, state: PackageHashState): Promise<Dirent[]> {
  const entries: Dirent[] = [];
  const handle = await opendir(directory);
  for await (const entry of handle) {
    state.entries += 1;
    if (state.entries > PI_WEB_PLUGIN_ARTIFACT_MAX_ENTRIES) {
      throw new Error(`PI WEB plugin package exceeds the ${String(PI_WEB_PLUGIN_ARTIFACT_MAX_ENTRIES)} artifact entry limit`);
    }
    entries.push(entry);
  }
  return entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
}

async function readBoundedPackageFile(filePath: string, remainingBytes: number): Promise<Buffer> {
  const handle = await open(filePath, "r");
  const chunks: Buffer[] = [];
  let byteLength = 0;
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytesRead: number;
    do {
      ({ bytesRead } = await handle.read(buffer, 0, buffer.byteLength));
      if (bytesRead > 0) {
        byteLength += bytesRead;
        if (byteLength > remainingBytes) {
          throw new Error(`PI WEB plugin package exceeds the ${String(PI_WEB_PLUGIN_ARTIFACT_MAX_BYTES)} byte artifact limit`);
        }
        chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
      }
    } while (bytesRead > 0);
  } finally {
    await handle.close();
  }
  return Buffer.concat(chunks, byteLength);
}

function updatePackageHash(hash: Hash, ...values: (string | Buffer)[]): void {
  for (const value of values) {
    const content = typeof value === "string" ? Buffer.from(value) : value;
    hash.update(String(content.byteLength));
    hash.update(":");
    hash.update(content);
    hash.update(";");
  }
}

async function readPiWebPackageConfig(root: string, allowPiWebBundledIds = false): Promise<PiWebPackageConfig | undefined> {
  const packagePath = join(root, "package.json");
  const canonicalPackagePath = await realpath(packagePath).catch(() => undefined);
  if (canonicalPackagePath === undefined) return undefined;
  const packageRoot = await realpath(root);
  if (!isWithin(packageRoot, canonicalPackagePath)) {
    throw new Error(`PI WEB plugin package metadata escapes its package: ${packagePath}`);
  }
  const excludedDirectory = excludedArtifactDirectory(packageRoot, dirname(canonicalPackagePath));
  if (excludedDirectory !== undefined) {
    throw new Error(`PI WEB plugin package metadata resolves inside excluded ${excludedDirectory} directory: ${packagePath}`);
  }
  const content = await readFile(canonicalPackagePath, "utf8").catch(() => undefined);
  if (content === undefined) return undefined;
  const parsed: unknown = JSON.parse(content);
  if (!isRecord(parsed)) return undefined;
  const piWeb = parsed["piWeb"];
  if (!isRecord(piWeb)) return undefined;

  const plugins = parsePluginEntries(piWeb, packagePath, allowPiWebBundledIds);
  if (plugins.length === 0) return undefined;
  return { plugins };
}

function parsePluginEntries(
  piWeb: Record<string, unknown>,
  packagePath: string,
  allowPiWebBundledIds: boolean,
): PiWebPluginMetadataEntry[] {
  if (piWeb["plugin"] !== undefined) {
    throw new Error(`Unsupported PI WEB plugin metadata in ${packagePath}: use piWeb.plugins with { id, module?, browserRoot?, serverModule?, machineSpecific?, defaultEnabled? } entries`);
  }
  const plugins = piWeb["plugins"];
  if (plugins === undefined) return [];
  if (!Array.isArray(plugins)) throw new Error(`PI WEB plugins must be an array in ${packagePath}`);

  return plugins.map((entry, index): PiWebPluginMetadataEntry => {
    if (!isRecord(entry)) throw new Error(`PI WEB plugin entry ${String(index + 1)} must be an object in ${packagePath}`);
    const id = entry["id"];
    if (typeof id !== "string" || !isPiWebPluginId(id)) throw new Error(`Invalid PI WEB plugin id in ${packagePath}: ${String(id)}`);
    if (isReservedPiWebPluginId(id) && !(allowPiWebBundledIds && (isPiWebBundledPluginId(id) || id === "themes"))) {
      throw new ReservedPiWebPluginIdError(id, packagePath);
    }
    const module = parseOptionalModule(entry["module"], "browser", packagePath, id);
    const serverModule = parseOptionalModule(entry["serverModule"], "server", packagePath, id);
    const themeMetadata = parseThemeMetadata(entry, packagePath);
    const hasThemes = (themeMetadata.themes?.length ?? 0) > 0;
    if (module === undefined && serverModule === undefined && !hasThemes) throw new Error(`PI WEB plugin ${id} must declare module, serverModule, or themes in ${packagePath}`);
    const browserRoot = parseBrowserRoot(entry["browserRoot"], packagePath, id, module !== undefined || hasThemes);

    const defaultEnabled = entry["defaultEnabled"];
    if (defaultEnabled !== undefined && typeof defaultEnabled !== "boolean") {
      throw new Error(`Invalid PI WEB plugin defaultEnabled value for ${id} in ${packagePath}: ${formatUnknownValue(defaultEnabled)}`);
    }
    const configuredMachineSpecific = parseMachineSpecific(entry["machineSpecific"], packagePath, id);
    if (module !== undefined && serverModule !== undefined && configuredMachineSpecific === false) {
      throw new Error(`PI WEB plugin ${id} has browser and server modules and must be machine-specific in ${packagePath}`);
    }
    const machineSpecific = configuredMachineSpecific ?? (module !== undefined && serverModule !== undefined);
    return {
      id,
      ...themeMetadata,
      ...(browserRoot === undefined ? {} : { browserRoot }),
      ...(module === undefined ? {} : { module }),
      ...(serverModule === undefined ? {} : { serverModule }),
      machineSpecific,
      ...(defaultEnabled === undefined ? {} : { defaultEnabled }),
    };
  });
}

class ReservedPiWebPluginIdError extends Error {
  override name = "ReservedPiWebPluginIdError";

  constructor(readonly pluginId: string, packagePath: string) {
    super(`Reserved PI WEB plugin id in ${packagePath}: ${pluginId}. Choose a different id; pi-web, pi-web.*, core, themes, and machine.* are host-owned.`);
  }
}

function parseOptionalModule(value: unknown, kind: "browser" | "server", packagePath: string, pluginId: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "") throw new Error(`Invalid PI WEB plugin ${kind} module for ${pluginId} in ${packagePath}`);
  return value;
}

function parseBrowserRoot(value: unknown, packagePath: string, pluginId: string, hasBrowserAssets: boolean): string | undefined {
  if (value === undefined) {
    if (hasBrowserAssets) throw new Error(`PI WEB plugin ${pluginId} with a browser module or themes must declare browserRoot in ${packagePath}`);
    return undefined;
  }
  if (!hasBrowserAssets) throw new Error(`PI WEB plugin ${pluginId} must not declare browserRoot without a browser module or themes in ${packagePath}`);
  if (typeof value !== "string" || value === "") throw new Error(`Invalid PI WEB plugin browserRoot for ${pluginId} in ${packagePath}`);
  if (!isSafeRelativeBrowserRootPath(value)) throw new Error(`Unsafe PI WEB plugin browser root for ${pluginId}: ${value}`);
  return value;
}

function parseMachineSpecific(value: unknown, packagePath: string, pluginId: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error(`Invalid PI WEB plugin machineSpecific value for ${pluginId} in ${packagePath}: ${formatUnknownValue(value)}`);
  return value;
}

function applyDesiredState(plugin: PiWebPluginPackageEntry, config: PiWebConfig): PiWebPluginCatalogEntry {
  const pluginConfig = config.plugins?.[plugin.id];
  const settings = { ...(pluginConfig?.settings ?? {}) };
  return {
    ...plugin,
    enabled: isBundledTerminalPlugin(plugin) || (pluginConfig?.enabled ?? plugin.defaultEnabled ?? true),
    settings,
    settingsRevision: pluginSettingsRevision(settings),
  };
}

function isBundledTerminalPlugin(plugin: PiWebPluginPackageEntry): boolean {
  return plugin.id === REQUIRED_TERMINAL_PLUGIN_ID
    && plugin.scope === "bundled"
    && plugin.source === "bundled";
}

function pluginSettingsRevision(settings: Readonly<PiWebPluginSettings>): string {
  const canonical = JSON.stringify(canonicalJson(settings));
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalJson(value[key])]),
  );
}

function addUnique(records: Map<string, PiWebPluginPackageEntry>, plugin: PiWebPluginPackageEntry, report: ReportDiagnostic): void {
  if (records.has(plugin.id)) {
    report(plugin.source, `Duplicate PI WEB plugin id: ${plugin.id}`, { code: "duplicate-id", pluginId: plugin.id });
    return;
  }
  records.set(plugin.id, plugin);
}

const WINDOWS_DRIVE_QUALIFIER = /^[A-Za-z]:/u;

function isSafeRelativeModulePath(path: string): boolean {
  if (path === "" || path.includes("\\") || hasControlCharacter(path) || isAbsolute(path) || win32.isAbsolute(path) || WINDOWS_DRIVE_QUALIFIER.test(path)) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".." && !EXCLUDED_ARTIFACT_DIRECTORIES.has(segment));
}

function isSafeRelativeBrowserRootPath(path: string): boolean {
  if (path === ".") return true;
  return isSafeRelativeModulePath(path) && path.split("/").every((segment) => segment !== "" && segment !== ".");
}

function isLogicalPathWithin(root: string, candidate: string): boolean {
  return root === "." || candidate.startsWith(`${root}/`);
}

function excludedArtifactDirectory(packageRoot: string, directoryPath: string): string | undefined {
  const relativeDirectory = relative(packageRoot, directoryPath);
  if (relativeDirectory === "") return undefined;
  return relativeDirectory.split(sep).find((segment) => EXCLUDED_ARTIFACT_DIRECTORIES.has(segment));
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function formatUnknownValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint" || typeof value === "symbol" || typeof value === "function" || value === null || value === undefined) return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

type PathPlatform = Pick<typeof win32, "isAbsolute" | "relative" | "sep">;

const nativePathPlatform: PathPlatform = { isAbsolute, relative, sep };

export function isWithin(root: string, candidate: string, pathPlatform: PathPlatform = nativePathPlatform): boolean {
  const rel = pathPlatform.relative(root, candidate);
  // Windows returns an absolute relative() result when the paths are on different volumes.
  return rel === "" || (!pathPlatform.isAbsolute(rel) && !rel.startsWith("..") && !rel.startsWith(pathPlatform.sep));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
