import { existsSync, statSync } from "node:fs";
import { win32 } from "node:path";
import { agentSessionDirEnvOverride, PI_CODING_AGENT_DIR_ENV, PI_CODING_AGENT_SESSION_DIR_ENV, PI_WEB_AGENT_DIR_ENV } from "../config.js";
import { PI_WEB_PI_PACKAGE_DIR_ENV } from "../piRuntime.js";
import { versionChecksDisabled } from "../shared/versionCheckPolicy.js";
import type { NativeServiceId } from "./servicePlan.js";

/** SCM runs Node directly. No login shell, npm shims or command strings at startup. */
export interface WindowsServicePlan {
  node: string;
  packageRoot: string;
  workingDirectory: string;
  logDirectory: string;
  environment: Record<string, string>;
  args: { sessiond: string[]; web?: string[]; uiDev?: string[] };
}

interface WindowsPlanInput {
  node: string;
  packageRoot: string;
  home: string;
  configPath: string;
  dataDirectory: string;
  piPackage: string;
  environment: NodeJS.ProcessEnv;
  /** Development services run npm's lifecycles in the checkout. */
  npmCli?: string;
}

export function windowsServicePlan(input: WindowsPlanInput): WindowsServicePlan {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(input.environment)) {
    if (value !== undefined) env[key.toUpperCase()] = value;
  }
  // Validate all four switches, including explicit empty values, before registration.
  versionChecksDisabled(env);
  if (env["PI_WEB_RUNTIME"] !== undefined && !["auto", "node"].includes(env["PI_WEB_RUNTIME"])) {
    throw new Error("Windows services require Node.js. Set PI_WEB_RUNTIME=node.");
  }
  if (env["PI_WEB_SERVER_EXEC"] !== undefined || env["PI_WEB_SESSIOND_EXEC"] !== undefined) {
    throw new Error("Windows services launch Node directly. Remove PI_WEB_SERVER_EXEC and PI_WEB_SESSIOND_EXEC before installing.");
  }
  const environment: Record<string, string> = {
    PI_WEB_WINDOWS_SERVICE: "1",
    PI_WEB_CONFIG: input.configPath,
    PI_WEB_DATA_DIR: input.dataDirectory,
    [PI_WEB_PI_PACKAGE_DIR_ENV]: input.piPackage,
    USERPROFILE: input.home,
    HOME: input.home,
  };
  // Pin tooling and profile selection, never a copy of the installer's secrets or session identity.
  for (const key of [
    "PATH", "APPDATA", "LOCALAPPDATA", "PI_SUBAGENTS_PI_CODING_AGENT_PACKAGE_ROOT",
    "PI_WEB_HOST", "PI_WEB_PORT", "PI_WEB_ALLOWED_HOSTS", "PI_WEB_HOST_ACCESS", "PI_WEB_BASE_PATHS", "PI_WEB_PATH_ACCESS",
    "PI_WEB_OFFLINE", "PI_WEB_SKIP_VERSION_CHECK", "PI_OFFLINE", "PI_SKIP_VERSION_CHECK",
  ]) {
    const value = env[key];
    if (value !== undefined) environment[key] = value;
  }
  for (const key of ["PI_WEB_DEFAULTS_CONFIG", "PI_WEB_SESSION_ARCHIVE_DIR", "PI_WEB_PROJECTS_FILE", "PI_WEB_MACHINES_FILE"]) {
    const value = env[key];
    if (value !== undefined && value !== "") environment[key] = win32.resolve(value);
  }
  const agentDir = [env[PI_WEB_AGENT_DIR_ENV], env[PI_CODING_AGENT_DIR_ENV]].find((value) => value !== undefined && value !== "");
  if (agentDir !== undefined) environment[PI_CODING_AGENT_DIR_ENV] = agentDir;
  const sessionDir = agentSessionDirEnvOverride(env);
  if (sessionDir !== undefined) environment[PI_CODING_AGENT_SESSION_DIR_ENV] = sessionDir;
  const port = env["PI_WEB_SESSIOND_PORT"];
  if (port !== undefined) {
    const url = `http://127.0.0.1:${port}`;
    if (!/^\d+$/u.test(port) || Number(port) < 1 || Number(port) > 65535
      || (env["PI_WEB_SESSIOND_HOST"] ?? "127.0.0.1") !== "127.0.0.1"
      || (env["PI_WEB_SESSIOND_URL"] ?? url) !== url || env["PI_WEB_SESSIOND_SOCKET"] !== undefined) {
      throw new Error("Set only PI_WEB_SESSIOND_PORT (1–65535) for loopback TCP or leave it unset to use a named pipe.");
    }
    Object.assign(environment, { PI_WEB_SESSIOND_HOST: "127.0.0.1", PI_WEB_SESSIOND_PORT: port, PI_WEB_SESSIOND_URL: url });
  } else {
    const pipe = env["PI_WEB_SESSIOND_SOCKET"];
    // ws+unix serializes the pipe into a URL and splits at the first colon.
    const prefix = "\\\\.\\pipe\\";
    if (env["PI_WEB_SESSIOND_URL"] !== undefined || (pipe !== undefined
      && (!pipe.startsWith(prefix) || !/^[a-zA-Z0-9._-]{1,247}$/u.test(pipe.slice(prefix.length))))) {
      throw new Error("Use a local named pipe with letters, digits, dots, underscores or hyphens, or set PI_WEB_SESSIOND_PORT.");
    }
    if (pipe !== undefined) environment["PI_WEB_SESSIOND_SOCKET"] = pipe;
  }
  if (input.npmCli !== undefined) {
    // Development services have no SCM crash recovery for a nested restart.
    environment["PI_WEB_WINDOWS_SERVICE_DEV"] = "1";
    if (env["PATH"] !== undefined) environment["PI_WEB_SERVICE_ORIGINAL_PATH"] = env["PATH"];
  }
  const server = win32.join(input.packageRoot, "dist", "server");
  return {
    node: input.node,
    packageRoot: input.packageRoot,
    workingDirectory: input.npmCli === undefined ? input.home : input.packageRoot,
    logDirectory: win32.join(input.dataDirectory, "logs"),
    environment,
    args: input.npmCli === undefined
      ? { sessiond: [win32.join(server, "sessiond.js")], web: [win32.join(server, "index.js")] }
      : { sessiond: [input.npmCli, "run", "start:sessiond"], uiDev: [input.npmCli, "run", "dev:ui"] },
  };
}

/** Use Git for Windows, not the System32 WSL launcher. */
export function windowsBash(env: NodeJS.ProcessEnv, exists: (file: string) => boolean = existsSync): string {
  const dirs = (env["PATH"] ?? "").split(";");
  const candidates = [env["SHELL"], ...dirs.map((dir) => win32.join(dir, "bash.exe")),
    win32.join(env["ProgramFiles"] ?? "C:\\Program Files", "Git", "bin", "bash.exe")];
  const bash = candidates.find((file) => file !== undefined && /^[a-z]:[\\/]/iu.test(file)
    && /[\\/]bash\.exe$/iu.test(file) && !/[\\/](?:system32|WindowsApps)[\\/]/iu.test(file) && exists(file));
  if (bash === undefined) throw new Error("Install Git for Windows and add its bin directory to PATH for Bash and terminals.");
  return bash;
}

export function windowsPlanFiles(plan: WindowsServicePlan): void {
  const files = [plan.node, plan.environment["SHELL"], ...Object.values(plan.args).map(([file]) => file)];
  for (const file of files) {
    if (file === undefined || statSync(file, { throwIfNoEntry: false })?.isFile() !== true) {
      throw new Error(`Missing Windows service executable or entrypoint: ${file ?? "unknown"}. Run pi-web install again.`);
    }
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseWindowsServicePlan(text: string): WindowsServicePlan {
  const plan: unknown = JSON.parse(text);
  if (!isWindowsServicePlan(plan)) throw new Error("Invalid Windows service plan. Uninstall and reinstall PI WEB services.");
  return plan;
}

function isWindowsServicePlan(plan: unknown): plan is WindowsServicePlan {
  if (!record(plan)) return false;
  const args = plan["args"];
  const env = plan["environment"];
  const path = (value: unknown): value is string => typeof value === "string" && win32.isAbsolute(value);
  const command = (id: NativeServiceId) => record(args) && Array.isArray(args[id]) && path(args[id][0])
    && args[id].every((arg: unknown) => typeof arg === "string");
  return path(plan["node"]) && path(plan["packageRoot"]) && path(plan["logDirectory"]) && path(plan["workingDirectory"])
    && record(env) && Object.values(env).every((value) => typeof value === "string")
    && path(env["PI_WEB_CONFIG"]) && path(env["PI_WEB_DATA_DIR"]) && env["PI_WEB_WINDOWS_SERVICE"] === "1"
    && record(args) && Object.keys(args).length === 2 && command("sessiond") && (command("web") || command("uiDev"));
}
