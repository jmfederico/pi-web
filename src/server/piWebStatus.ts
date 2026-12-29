import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DefaultPackageManager, SettingsManager, VERSION as PI_CODING_AGENT_VERSION } from "../piSdk.js";
import type { ActiveAgentProfileDescriptor, PiWebCapability, PiWebComponentStatus, PiWebDeprecatedAgentInput, PiWebInstallationInfo, PiWebReleaseStatus, PiWebRuntimeComponent, PiWebRuntimeResponse, PiWebServiceComponent, PiWebStatusMessage, PiWebStatusResponse, PiWebVersionResponse } from "../shared/apiTypes.js";
import { effectivePiWebCapabilities, WEB_RUNTIME_CAPABILITIES } from "../shared/capabilities.js";
import { piWebDockerCommand } from "../docker/piWebDockerCommandPlan.js";
import { piWebRuntimeIdentity } from "../shared/piWebRuntime.js";
import { parsePiWebRuntimeComponent } from "../shared/piWebStatusParsing.js";
import { lockedInstallationRoot } from "../lockedInstallation.js";
import { resolveNpmCommand } from "../npmCommand.js";
import { SessionDaemonClient } from "../sessiond/sessionDaemonClient.js";
import { isHostAbsoluteAgentDir, loadPiWebConfig, PI_CODING_AGENT_DIR_ENV, type LoadedPiWebConfig } from "../config.js";
import { versionChecksDisabled } from "../shared/versionCheckPolicy.js";
import { comparePackageVersions } from "../shared/packageVersions.js";
import { isOlderThanSupportedPi, loadedPiVersion, PI_SELF_UPDATE_COMMAND, supportedPiMinimumVersion, unsupportedPiSummary, type LoadedPiVersion } from "../shared/piSupport.js";
import { createPiWebReleaseLookupCache, type PiWebReleaseLookup } from "./piWebReleaseLookupCache.js";

const PI_WEB_PACKAGE_NAME = "@jmfederico/pi-web";
const DEFAULT_VERSION = "0.0.0-dev";
const VERSION_CHECK_TIMEOUT_MS = 5000;

type ServiceId = "sessiond" | "web" | "uiDev";
type NativeServiceBackendKind = "systemd" | "launchd";

interface NativeServiceRef {
  id: ServiceId;
  systemdName: string;
  launchdLabel: string;
  launchdPlistName: string;
}

interface NativeServiceCommands {
  restart?: string;
  restartWeb?: string;
  restartSessiond?: string;
  status?: string;
}

const execFileAsync = promisify(execFile);

const serviceRefs: Record<ServiceId, NativeServiceRef> = {
  sessiond: {
    id: "sessiond",
    systemdName: "pi-web-sessiond.service",
    launchdLabel: "com.pi-web.sessiond",
    launchdPlistName: "com.pi-web.sessiond.plist",
  },
  web: {
    id: "web",
    systemdName: "pi-web.service",
    launchdLabel: "com.pi-web.web",
    launchdPlistName: "com.pi-web.web.plist",
  },
  uiDev: {
    id: "uiDev",
    systemdName: "pi-web-ui-dev.service",
    launchdLabel: "com.pi-web.ui-dev",
    launchdPlistName: "com.pi-web.ui-dev.plist",
  },
};

const startServiceOrder: ServiceId[] = ["sessiond", "web", "uiDev"];
// Restart web/UI before sessiond: when the restart command runs in a pi-web
// terminal (owned by sessiond), restarting sessiond kills the command, so any
// services listed after it would never be restarted.
const restartServiceOrder: ServiceId[] = ["web", "uiDev", "sessiond"];

interface PackageInfo {
  name: string;
  version: string;
  path: string;
  supportedPiMinimum?: string;
}

interface PiWebStatusDaemon {
  request(method: string, path: string, body?: unknown): Promise<{ statusCode: number; headers: Record<string, string>; body: string }>;
}

export interface PiWebStatusOptions {
  platform?: NodeJS.Platform;
  forceReleaseCheck?: boolean;
  activeAgentProfile?: ActiveAgentProfileDescriptor;
  hasCommand?: (command: string) => Promise<boolean>;
}

const latestReleaseLookupCache = createPiWebReleaseLookupCache(fetchLatestNpmVersion);
const runtimePackageInfo = readPackageInfoSync();

export function getPiWebRuntimeComponent(component: PiWebServiceComponent, capabilities: readonly PiWebCapability[] = [], deprecatedAgentInputs: readonly PiWebDeprecatedAgentInput[] = []): PiWebRuntimeComponent {
  return {
    component,
    label: component === "web" ? "Web/UI" : "Session daemon",
    runtimeVersion: runtimePackageInfo?.version ?? DEFAULT_VERSION,
    runtime: piWebRuntimeIdentity(),
    piVersion: PI_CODING_AGENT_VERSION,
    available: true,
    capabilities: [...capabilities],
    ...(deprecatedAgentInputs.length === 0 ? {} : { deprecatedAgentInputs }),
  };
}

export interface PiWebRuntimeOptions {
  /**
   * Config loader behind the web component's deprecated-input detection. The
   * loader reads this process's environment and the config file, so a config
   * edit clears the web-reported warning on the next runtime check.
   */
  loadConfig?: () => LoadedPiWebConfig;
}

/**
 * The web component's runtime report with deprecated-input detection contained
 * at the component boundary: a malformed config file must not blank the whole
 * runtime report (the endpoint has no error handler, and federation peers
 * would mark the machine failed). Version and capabilities stay intact and
 * only the undetectable web-sourced deprecated inputs are omitted; the failure
 * travels through the component error channel, the same channel
 * `unavailableSessiondRuntime` uses for the daemon.
 */
function webRuntimeComponent(loadConfig: () => LoadedPiWebConfig): PiWebRuntimeComponent {
  try {
    return getPiWebRuntimeComponent("web", WEB_RUNTIME_CAPABILITIES, loadConfig().deprecatedAgentInputs);
  } catch (error) {
    return {
      ...getPiWebRuntimeComponent("web", WEB_RUNTIME_CAPABILITIES),
      error: `Could not check for deprecated agent configuration inputs: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function getPiWebRuntime(daemon: PiWebStatusDaemon = new SessionDaemonClient(), options: PiWebRuntimeOptions = {}): Promise<PiWebRuntimeResponse> {
  const web = webRuntimeComponent(options.loadConfig ?? loadPiWebConfig);
  const sessiond = await getSessiondRuntimeComponent(daemon);
  return {
    packageName: PI_WEB_PACKAGE_NAME,
    generatedAt: new Date().toISOString(),
    components: { web, sessiond },
    capabilities: effectivePiWebCapabilities({ web, sessiond }),
  };
}

export async function getPiWebComponentStatus(component: PiWebServiceComponent, options: PiWebStatusOptions = {}): Promise<PiWebComponentStatus> {
  const installation = await detectPiWebInstallation(options.activeAgentProfile?.dir);
  const installed = await readInstalledPackageInfo(installation);
  const runtimeVersion = runtimePackageInfo?.version ?? DEFAULT_VERSION;
  const installedVersion = installed?.version;
  return {
    component,
    label: component === "web" ? "Web/UI" : "Session daemon",
    runtimeVersion,
    runtime: piWebRuntimeIdentity(),
    ...(installedVersion === undefined ? {} : { installedVersion }),
    piVersion: PI_CODING_AGENT_VERSION,
    stale: isInstalledVersionStale(installation, installedVersion, runtimeVersion),
    available: true,
    installation,
  };
}

export async function getPiWebVersionStatus(daemon: PiWebStatusDaemon = new SessionDaemonClient(), options: PiWebStatusOptions = {}): Promise<PiWebVersionResponse> {
  const [web, sessiond] = await Promise.all([
    getPiWebComponentStatus("web", options),
    getSessiondComponentStatus(daemon, options),
  ]);
  return {
    packageName: PI_WEB_PACKAGE_NAME,
    generatedAt: new Date().toISOString(),
    components: { web, sessiond },
  };
}

export async function getPiWebStatus(daemon: PiWebStatusDaemon = new SessionDaemonClient(), options: PiWebStatusOptions = {}): Promise<PiWebStatusResponse> {
  const versionStatus = await getPiWebVersionStatus(daemon, options);
  const { web, sessiond } = versionStatus.components;
  const release = await getLatestReleaseStatus(web.installedVersion ?? web.runtimeVersion ?? DEFAULT_VERSION, options.forceReleaseCheck === true);
  const components = { web, sessiond };
  const supportedPiMinimum = runtimePackageInfo?.supportedPiMinimum;
  const unsupportedPi = unsupportedLoadedPi(components, supportedPiMinimum);
  const commands = await commandsFor(components, {
    platform: options.platform ?? process.platform,
    activeAgentProfile: options.activeAgentProfile,
    hasCommand: options.hasCommand ?? hasCommand,
    piUpdateRecommended: unsupportedPi !== undefined,
  });
  const messages = buildMessages(components, release, commands, unsupportedPi === undefined || supportedPiMinimum === undefined ? undefined : { loaded: unsupportedPi, minimum: supportedPiMinimum });
  return {
    ...versionStatus,
    release,
    commands,
    messages,
  };
}

function readPackageInfoSync(): PackageInfo | undefined {
  const path = packageJsonPath();
  try {
    return parsePackageInfo(JSON.parse(readFileSync(path, "utf8")), path);
  } catch {
    return undefined;
  }
}

async function readInstalledPackageInfo(installation: PiWebInstallationInfo): Promise<PackageInfo | undefined> {
  const path = installation.kind === "locked" && installation.path !== undefined
    ? join(installation.path, "current", "package", "package.json") : packageJsonPath();
  try {
    await stat(path);
    return parsePackageInfo(JSON.parse(await readFile(path, "utf8")), path);
  } catch {
    return undefined;
  }
}

function packageJsonPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
}

function parsePackageInfo(value: unknown, path: string): PackageInfo | undefined {
  if (!isRecord(value)) return undefined;
  const name = value["name"];
  const version = value["version"];
  if (typeof name !== "string" || name === "" || typeof version !== "string" || version === "") return undefined;
  const supportedPiMinimum = supportedPiMinimumVersion(value);
  return { name, version, path, ...(supportedPiMinimum === undefined ? {} : { supportedPiMinimum }) };
}

export async function detectPiWebInstallation(agentDir?: string, registeredRoot?: string): Promise<PiWebInstallationInfo> {
  const docker = detectDockerInstallation();
  if (docker !== undefined) return docker;
  const root = packageRootPath();
  const realRoot = await realPathOrSelf(root);
  const locked = lockedInstallationRoot(realRoot);
  if (locked !== undefined) return { kind: "locked", path: locked };
  if (agentDir !== undefined) {
    const piPackage = await detectPiPackageInstallation(realRoot, root, agentDir);
    if (piPackage !== undefined) return piPackage;
  }
  const npmGlobal = await detectNpmGlobalInstallation(realRoot, root, registeredRoot);
  if (npmGlobal !== undefined) return npmGlobal;
  return { kind: "local", path: root };
}

function detectDockerInstallation(): PiWebInstallationInfo | undefined {
  if (!isTruthyEnv("PI_WEB_DOCKER_RUNTIME")) return undefined;
  const dockerMode = dockerModeFromEnv(process.env["PI_WEB_DOCKER_MODE"]) ?? inferredDockerModeFromRoots();
  const path = dockerRootPathFromEnv(dockerMode);
  return {
    kind: "docker",
    ...(path === undefined ? {} : { path }),
    ...(dockerMode === undefined ? {} : { dockerMode }),
  };
}

function dockerModeFromEnv(value: string | undefined): PiWebInstallationInfo["dockerMode"] | undefined {
  return value === "runtime" || value === "dev" ? value : undefined;
}

function inferredDockerModeFromRoots(): PiWebInstallationInfo["dockerMode"] | undefined {
  if (firstNonEmptyEnv("PI_WEB_DOCKER_DEV_REPO_ROOT") !== undefined) return "dev";
  if (firstNonEmptyEnv("PI_WEB_DOCKER_INSTALL_DIR") !== undefined) return "runtime";
  return undefined;
}

function dockerRootPathFromEnv(mode: PiWebInstallationInfo["dockerMode"] | undefined): string | undefined {
  if (mode === "dev") return firstNonEmptyEnv("PI_WEB_DOCKER_DEV_REPO_ROOT", "PI_WEB_DOCKER_INSTALL_DIR");
  if (mode === "runtime") return firstNonEmptyEnv("PI_WEB_DOCKER_INSTALL_DIR", "PI_WEB_DOCKER_DEV_REPO_ROOT");
  return firstNonEmptyEnv("PI_WEB_DOCKER_INSTALL_DIR", "PI_WEB_DOCKER_DEV_REPO_ROOT");
}

function firstNonEmptyEnv(...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}

function isTruthyEnv(key: string): boolean {
  const value = process.env[key];
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

async function detectPiPackageInstallation(realRoot: string, displayPath: string, agentDir: string): Promise<PiWebInstallationInfo | undefined> {
  try {
    const packageManager = new DefaultPackageManager({
      cwd: process.cwd(),
      agentDir,
      settingsManager: SettingsManager.create(process.cwd(), agentDir),
    });
    for (const configuredPackage of packageManager.listConfiguredPackages()) {
      const installedPath = configuredPackage.installedPath ?? packageManager.getInstalledPath(configuredPackage.source, configuredPackage.scope);
      if (installedPath === undefined) continue;
      const realInstalledPath = await realPathOrSelf(installedPath);
      // PI WEB is a Pi package only when its own root is the installed package or
      // sits inside it. The reverse never holds: a package vendored *inside* the
      // checkout (PI WEB ships one at dist/pi-packages/relays) is a payload PI WEB
      // carries, not the installation PI WEB was delivered by.
      if (isSameOrWithin(realInstalledPath, realRoot)) {
        return { kind: "pi-package", path: displayPath, source: configuredPackage.source, scope: configuredPackage.scope };
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function detectNpmGlobalInstallation(realRoot: string, displayPath: string, registeredRoot?: string): Promise<PiWebInstallationInfo | undefined> {
  // Windows global shims live beside node_modules. Never infer a global
  // installation from an arbitrary checkout or a different service target.
  let prefix: string | undefined;
  if (registeredRoot !== undefined && isAbsolute(registeredRoot)) {
    const candidate = dirname(dirname(dirname(registeredRoot)));
    if (relative(registeredRoot, join(candidate, "node_modules", PI_WEB_PACKAGE_NAME)) === ""
      && relative(realRoot, await realPathOrSelf(registeredRoot)) === "" && existsSync(join(candidate, "pi-web.cmd"))) {
      prefix = candidate;
    }
  }
  const npmRoot = await npmGlobalRoot(prefix);
  if (npmRoot === undefined) return undefined;
  const realNpmRoot = await realPathOrSelf(npmRoot);
  if (!isSameOrWithin(realNpmRoot, realRoot)) return undefined;
  return { kind: "npm-global", path: displayPath, npmRoot };
}

async function npmGlobalRoot(prefix?: string): Promise<string | undefined> {
  try {
    const npm = resolveNpmCommand();
    const { executable, args, env } = npm(prefix === undefined ? ["root", "-g"] : ["root", "-g", "--prefix", prefix]);
    const { stdout } = await execFileAsync(executable, args, { env, encoding: "utf8" });
    const root = stdout.trim();
    return root === "" ? undefined : root;
  } catch {
    return undefined;
  }
}

function packageRootPath(): string {
  return dirname(packageJsonPath());
}

async function realPathOrSelf(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path));
}

function isSameOrWithin(parent: string, candidate: string): boolean {
  const rel = relative(parent, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function getSessiondRuntimeComponent(daemon: PiWebStatusDaemon): Promise<PiWebRuntimeComponent> {
  try {
    const upstream = await daemon.request("GET", "/runtime");
    if (upstream.statusCode < 200 || upstream.statusCode >= 300) {
      return unavailableSessiondRuntime(`runtime check returned HTTP ${String(upstream.statusCode)}`);
    }
    const parsed: unknown = upstream.body === "" ? undefined : JSON.parse(upstream.body);
    const runtime = parsePiWebRuntimeComponent(parsed);
    if (runtime !== undefined) return runtime;
    return unavailableSessiondRuntime("runtime response did not include valid runtime information");
  } catch (error) {
    return unavailableSessiondRuntime(error instanceof Error ? error.message : String(error));
  }
}

async function getSessiondComponentStatus(daemon: PiWebStatusDaemon, options: PiWebStatusOptions = {}): Promise<PiWebComponentStatus> {
  try {
    const upstream = await daemon.request("GET", "/runtime");
    if (upstream.statusCode < 200 || upstream.statusCode >= 300) {
      return unavailableSessiond(`runtime check returned HTTP ${String(upstream.statusCode)}`);
    }
    const parsed: unknown = upstream.body === "" ? undefined : JSON.parse(upstream.body);
    const runtime = parsePiWebRuntimeComponent(parsed);
    if (runtime?.available !== true) return unavailableSessiond(runtime?.error ?? "runtime response did not include valid runtime information");
    const status = await getPiWebComponentStatus("sessiond", options);
    // A legacy daemon's engine and Pi are unknown, never this web process's.
    delete status.runtime;
    delete status.piVersion;
    const runtimeVersion = runtime.runtimeVersion ?? status.runtimeVersion;
    return {
      ...status,
      ...(runtime.runtime === undefined ? {} : { runtime: runtime.runtime }),
      ...(runtimeVersion === undefined ? {} : { runtimeVersion }),
      // Only the daemon knows the Pi it loaded; services can restart at
      // different times, so this process's Pi is not a substitute.
      ...(runtime.piVersion === undefined ? {} : { piVersion: runtime.piVersion }),
      stale: isInstalledVersionStale(status.installation, status.installedVersion, runtimeVersion),
      available: true,
    };
  } catch (error) {
    return unavailableSessiond(error instanceof Error ? error.message : String(error));
  }
}

function unavailableSessiondRuntime(error: string): PiWebRuntimeComponent {
  return {
    component: "sessiond",
    label: "Session daemon",
    available: false,
    capabilities: [],
    error,
  };
}

function unavailableSessiond(error: string): PiWebComponentStatus {
  return {
    component: "sessiond",
    label: "Session daemon",
    stale: false,
    available: false,
    error,
  };
}

async function getLatestReleaseStatus(currentVersion: string, force: boolean): Promise<PiWebReleaseStatus> {
  const checkedAtMs = Date.now();
  if (skipVersionCheck()) {
    return { packageName: PI_WEB_PACKAGE_NAME, updateAvailable: false, checkedAt: new Date(checkedAtMs).toISOString(), skipped: true };
  }

  return releaseStatusFromCache(await latestReleaseLookupCache.get(currentVersion, { force }), currentVersion);
}

function releaseStatusFromCache(cache: PiWebReleaseLookup, currentVersion: string): PiWebReleaseStatus {
  return {
    packageName: PI_WEB_PACKAGE_NAME,
    ...(cache.latestVersion === undefined ? {} : { latestVersion: cache.latestVersion }),
    updateAvailable: cache.latestVersion === undefined ? false : isNewerPackageVersion(cache.latestVersion, currentVersion),
    checkedAt: new Date(cache.checkedAtMs).toISOString(),
    ...(cache.error === undefined ? {} : { error: cache.error }),
  };
}

async function fetchLatestNpmVersion(currentVersion: string): Promise<string> {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(PI_WEB_PACKAGE_NAME)}/latest`, {
    headers: {
      accept: "application/json",
      "user-agent": `${PI_WEB_PACKAGE_NAME}/${currentVersion}`,
    },
    signal: AbortSignal.timeout(VERSION_CHECK_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`npm registry returned HTTP ${String(response.status)}`);
  const data: unknown = await response.json();
  const version = isRecord(data) ? data["version"] : undefined;
  if (typeof version !== "string" || version === "") throw new Error("npm registry response did not include a version");
  return version;
}

async function commandsFor(components: PiWebStatusResponse["components"], options: {
  platform: NodeJS.Platform;
  activeAgentProfile: ActiveAgentProfileDescriptor | undefined;
  hasCommand: (command: string) => Promise<boolean>;
  piUpdateRecommended: boolean;
}): Promise<PiWebStatusResponse["commands"]> {
  const installation = preferredInstallation(components);
  if (installation?.kind === "docker") return dockerCommands(installation);
  // These commands run inside sessiond. Windows can hand off service control,
  // but cannot safely complete an update from the process tree it replaces.
  if (options.platform === "win32") return windowsServiceCommands();

  const [serviceCommands, cliCommands, updatePi] = await Promise.all([
    nativeServiceCommands(),
    piWebCliCommands(installation),
    piUpdateCommandFor(installation, options),
  ]);
  const restart = restartCommandFor(installation, serviceCommands, cliCommands);
  const restartWeb = serviceCommands.restartWeb;
  const restartSessiond = serviceCommands.restartSessiond;
  const status = serviceCommands.status ?? cliCommands.status;
  const update = updateCommandFor(installation, options);

  return {
    ...(update === undefined ? {} : { update }),
    ...(restart === undefined ? {} : { restart }),
    ...(restartWeb === undefined ? {} : { restartWeb }),
    ...(restartSessiond === undefined ? {} : { restartSessiond }),
    ...(status === undefined ? {} : { status }),
    ...(updatePi === undefined ? {} : { updatePi }),
  };
}

/**
 * Offer Pi's self-update only where PI WEB runs on the user's own Pi: a global
 * npm install, locked install, or a Pi package. Docker images ship their own Pi, and local
 * checkouts load Pi from their development dependencies, so `pi update` would
 * not change the Pi those installations run.
 */
async function piUpdateCommandFor(installation: PiWebInstallationInfo | undefined, options: {
  hasCommand: (command: string) => Promise<boolean>;
  piUpdateRecommended: boolean;
}): Promise<string | undefined> {
  if (!options.piUpdateRecommended) return undefined;
  if (installation?.kind !== "npm-global" && installation?.kind !== "pi-package" && installation?.kind !== "locked") return undefined;
  return await options.hasCommand("pi") ? PI_SELF_UPDATE_COMMAND : undefined;
}

function unsupportedLoadedPi(components: PiWebStatusResponse["components"], minimum: string | undefined): LoadedPiVersion | undefined {
  const loaded = loadedPiVersion(components);
  if (loaded === undefined || minimum === undefined || !isOlderThanSupportedPi(loaded.version, minimum)) return undefined;
  return loaded;
}

function preferredInstallation(components: PiWebStatusResponse["components"]): PiWebInstallationInfo | undefined {
  const web = components.web.installation;
  const sessiond = components.sessiond.installation;
  if (web?.kind === "docker" || sessiond?.kind === "docker") return web?.kind === "docker" ? web : sessiond;
  if (web?.kind === "local" || sessiond?.kind === "local") return web?.kind === "local" ? web : sessiond;
  return web ?? sessiond;
}

function dockerCommands(installation: PiWebInstallationInfo): PiWebStatusResponse["commands"] {
  return {
    update: `${shellQuote(process.execPath)} ${shellQuote(join(packageRootPath(), "dist", "cli.js"))} update`,
    restart: piWebDockerCommand(installation.dockerMode, "restart"),
    restartWeb: piWebDockerCommand(installation.dockerMode, "restart-web"),
    restartSessiond: piWebDockerCommand(installation.dockerMode, "restart-sessiond"),
    status: piWebDockerCommand(installation.dockerMode, "status"),
  };
}

function windowsServiceCommands(): NativeServiceCommands {
  if (process.env["PI_WEB_WINDOWS_SERVICE"] !== "1" || (process.env["PI_WEB_WINDOWS_SERVICE_INSTANCE"] ?? "") === "") return {};
  // Git Bash may start outside the checkout, and dev services do not build dist/cli.js.
  const development = process.env["PI_WEB_WINDOWS_SERVICE_DEV"] === "1";
  const entry = development
    ? [fileURLToPath(import.meta.resolve("tsx/cli")), join(packageRootPath(), "src", "cli.ts")]
    : [join(packageRootPath(), "dist", "cli.js")];
  const cli = [process.execPath, ...entry].map((path) => shellQuote(path.replaceAll("\\", "/"))).join(" ");
  const commands = { status: `${cli} status`, restartWeb: `${cli} restart web` };
  if (development) return commands;
  return { ...commands, restart: `${cli} restart`, restartSessiond: `${cli} restart sessiond` };
}

async function piWebCliCommands(installation: PiWebInstallationInfo | undefined): Promise<NativeServiceCommands> {
  if (installation?.kind === "locked" && installation.path !== undefined) {
    return { status: `${shellQuote(join(installation.path, "bin", "pi-web"))} status` };
  }
  if (installation?.kind !== "npm-global" || !(await hasCommand("pi-web"))) return {};
  return { restart: "pi-web restart", status: "pi-web status" };
}

function restartCommandFor(installation: PiWebInstallationInfo | undefined, serviceCommands: NativeServiceCommands, cliCommands: NativeServiceCommands): string | undefined {
  if (installation?.kind === "local" || installation?.kind === "pi-package") return serviceCommands.restart ?? cliCommands.restart;
  return cliCommands.restart ?? serviceCommands.restart;
}

export function updateCommandFor(installation: PiWebInstallationInfo | undefined, options: {
  activeAgentProfile: ActiveAgentProfileDescriptor | undefined;
  hasCommand: (command: string) => Promise<boolean>;
}): string | undefined {
  const profile = options.activeAgentProfile;
  if (profile !== undefined && !isHostAbsoluteAgentDir(profile.dir)) return undefined;
  if (installation?.kind === "locked") {
    if (installation.path === undefined || !isAbsolute(installation.path)) return undefined;
    return `${shellQuote(join(installation.path, "bin", "pi-web"))} update`;
  }
  if (installation?.kind === "pi-package" && profile === undefined) return undefined;

  let cli: string;
  if (installation?.kind === "pi-package" || installation?.kind === "local" || installation?.kind === "npm-global") {
    if (installation.path === undefined || !isAbsolute(installation.path)) return undefined;
    // These installations need not expose pi-web on PATH. Invoke this exact
    // installation, leaving update policy and safe restart planning to the CLI.
    cli = `${shellQuote(process.execPath)} ${shellQuote(join(installation.path, "dist", "cli.js"))}`;
  } else {
    return undefined;
  }
  const profileEnv = profile === undefined ? "" : `${PI_CODING_AGENT_DIR_ENV}=${shellQuote(profile.dir)} `;
  return `${profileEnv}${cli} update`;
}

async function nativeServiceCommands(): Promise<NativeServiceCommands> {
  const backend = await nativeServiceBackend();
  if (backend === undefined) return {};
  const installed = installedServiceIds(backend);
  if (installed.size === 0) return {};
  const web = installedServiceRefs(installed, ["web", "uiDev"]);
  const sessiond = installedServiceRefs(installed, ["sessiond"]);
  const restartable = web.length === 0 ? [] : installedServiceRefs(installed, restartServiceOrder, restartServiceOrder);
  const status = installedServiceRefs(installed);
  return {
    ...(restartable.length === 0 ? {} : { restart: restartNativeServicesCommand(backend, restartable, "pi-web-restart") }),
    ...(web.length === 0 ? {} : { restartWeb: restartNativeServicesCommand(backend, web, "pi-web-restart-web") }),
    ...(sessiond.length === 0 ? {} : { restartSessiond: restartNativeServicesCommand(backend, sessiond, "pi-web-restart-sessiond") }),
    ...(status.length === 0 ? {} : { status: statusNativeServicesCommand(backend, status) }),
  };
}

async function nativeServiceBackend(): Promise<NativeServiceBackendKind | undefined> {
  if (process.platform === "linux" && await hasCommand("systemctl")) return "systemd";
  if (process.platform === "darwin" && await hasCommand("launchctl")) return "launchd";
  return undefined;
}

function installedServiceIds(backend: NativeServiceBackendKind): Set<ServiceId> {
  return new Set(startServiceOrder.filter((id) => existsSync(serviceFilePath(backend, serviceRefs[id]))));
}

function installedServiceRefs(installed: Set<ServiceId>, candidates: ServiceId[] = startServiceOrder, order: ServiceId[] = startServiceOrder): NativeServiceRef[] {
  return order.filter((id) => candidates.includes(id) && installed.has(id)).map((id) => serviceRefs[id]);
}

function serviceFilePath(backend: NativeServiceBackendKind, ref: NativeServiceRef): string {
  return backend === "systemd" ? join(systemdServiceDir(), ref.systemdName) : join(launchdServiceDir(), ref.launchdPlistName);
}

function systemdServiceDir(): string {
  return join(homedir(), ".config", "systemd", "user");
}

function launchdServiceDir(): string {
  return join(homedir(), "Library", "LaunchAgents");
}

function restartNativeServicesCommand(backend: NativeServiceBackendKind, refs: NativeServiceRef[], systemdUnit: string): string {
  // On systemd, run the restart inside a transient, detached `.service` unit
  // (the default `systemd-run` mode, not `--scope`). A scope would stay a child
  // of the calling shell and die with the terminal; a transient service is
  // reparented to the user service manager, so the restart finishes even when
  // restarting the session daemon kills the pi-web terminal that launched it.
  // `--collect` cleans the unit up afterwards, and the fixed `--unit` name makes
  // logs easy to find with `journalctl --user -u <unit>`.
  if (backend === "systemd") {
    const names = refs.map((ref) => ref.systemdName).join(" ");
    return `systemd-run --user --collect --unit=${systemdUnit} -- systemctl --user restart ${names}`;
  }
  return refs.map((ref) => `launchctl kickstart -k gui/$(id -u)/${ref.launchdLabel}`).join(" && ");
}

function statusNativeServicesCommand(backend: NativeServiceBackendKind, refs: NativeServiceRef[]): string {
  if (backend === "systemd") return `systemctl --user status ${refs.map((ref) => ref.systemdName).join(" ")}`;
  return refs.map((ref) => `launchctl print gui/$(id -u)/${ref.launchdLabel}`).join(" && ");
}

function hasCommand(command: string): Promise<boolean> {
  return commandSucceeds("/usr/bin/env", ["sh", "-c", `command -v ${shellQuote(command)}`]);
}

async function commandSucceeds(command: string, args: string[]): Promise<boolean> {
  try {
    await execFileAsync(command, args, { encoding: "utf8" });
    return true;
  } catch {
    return false;
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function buildMessages(
  components: PiWebStatusResponse["components"],
  release: PiWebReleaseStatus,
  commands: PiWebStatusResponse["commands"],
  unsupportedPi: { loaded: LoadedPiVersion; minimum: string } | undefined,
): PiWebStatusMessage[] {
  const messages: PiWebStatusMessage[] = [];
  const installedVersion = components.web.installedVersion ?? components.web.runtimeVersion;

  if (release.updateAvailable && release.latestVersion !== undefined) {
    messages.push({
      id: "update-available",
      severity: "info",
      title: "PI WEB update available",
      body: commands.update === undefined
        ? `PI WEB ${release.latestVersion} is available${installedVersion === undefined ? "" : `; installed version is ${installedVersion}`}. Update PI WEB, then restart the services or processes for this installation.`
        : components.web.installation?.kind === "locked"
          ? `PI WEB ${release.latestVersion} is available. Run the update command to install it without restarting services. Restart separately to use the new release.`
          : `PI WEB ${release.latestVersion} is available${installedVersion === undefined ? "" : `; installed version is ${installedVersion}`}. Run the update command to review the installation-specific plan and confirm. Updates may interrupt active sessions; if this terminal cannot safely run the update, the CLI will provide instructions.`,
    });
  }

  if (components.web.stale) {
    const command = commands.restartWeb ?? commands.restart;
    messages.push({
      id: "web-stale",
      severity: "warning",
      title: "Web/UI service restart needed",
      body: command === undefined
        ? `The Web/UI service is running ${formatVersion(components.web.runtimeVersion)}, but ${formatVersion(components.web.installedVersion)} is installed. Restart the Web/UI service or process to use the installed version.`
        : `The Web/UI service is running ${formatVersion(components.web.runtimeVersion)}, but ${formatVersion(components.web.installedVersion)} is installed. Restart the service to use the installed version.`,
    });
  }

  if (!components.sessiond.available) {
    messages.push({
      id: "sessiond-unavailable",
      severity: "info",
      title: "Session daemon version unknown",
      body: `The last check could not determine the session daemon version. This can happen during an update or restart. If checks keep failing, check the session daemon service or process.${components.sessiond.error === undefined ? "" : ` Last check: ${components.sessiond.error}`}`,
    });
  } else if (components.sessiond.stale) {
    const command = commands.restartSessiond ?? commands.restart;
    messages.push({
      id: "sessiond-stale",
      severity: "warning",
      title: "Session daemon restart needed",
      body: command === undefined
        ? `The session daemon is running ${formatVersion(components.sessiond.runtimeVersion)}, but ${formatVersion(components.sessiond.installedVersion)} is installed. Restart the session daemon service or process to use the installed version.`
        : `The session daemon is running ${formatVersion(components.sessiond.runtimeVersion)}, but ${formatVersion(components.sessiond.installedVersion)} is installed. Restart the daemon to use the installed version.`,
    });
  }

  if (unsupportedPi !== undefined) {
    messages.push({
      id: "pi-unsupported",
      severity: "warning",
      title: "Pi update recommended",
      body: `${unsupportedPiSummary(unsupportedPi.loaded, unsupportedPi.minimum)} ${commands.restart === undefined
        ? "Update Pi, then restart the PI WEB services or processes."
        : "Update Pi, then restart PI WEB."}`,
    });
  }

  return messages;
}

function skipVersionCheck(): boolean {
  return versionChecksDisabled(process.env);
}

function isInstalledVersionStale(installation: PiWebInstallationInfo | undefined, installedVersion: string | undefined, runtimeVersion: string | undefined): boolean {
  if (installedVersion === undefined || runtimeVersion === undefined) return false;
  // An intentional rollback makes the running version newer than `current`.
  return installation?.kind === "locked" ? installedVersion !== runtimeVersion : isNewerPackageVersion(installedVersion, runtimeVersion);
}

function isNewerPackageVersion(candidateVersion: string, currentVersion: string): boolean {
  const comparison = comparePackageVersions(candidateVersion, currentVersion);
  if (comparison !== undefined) return comparison > 0;
  return candidateVersion.trim() !== currentVersion.trim();
}

function formatVersion(version: string | undefined): string {
  return version ?? "unknown";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
