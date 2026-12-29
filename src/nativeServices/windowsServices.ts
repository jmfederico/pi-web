import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { probeRunningComponentReady } from "../piWebVersionReport.js";
import { sessiondSocketPath } from "../sessiond/config.js";
import { SessionDaemonClient } from "../sessiond/sessionDaemonClient.js";
import { readinessComponentForService, serviceRestartOrder, serviceStartOrder, serviceStopOrder, type ServiceLifecycleAction } from "./serviceAction.js";
import type { NativeServiceId, ProductionNativeServiceId } from "./servicePlan.js";
import { parseWindowsServicePlan, type WindowsServicePlan } from "./windowsPlan.js";

export const windowsBackend = { kind: "windows", label: "Windows Service Control Manager" } as const;
interface WindowsServiceStatus {
  id: NativeServiceId;
  state: string;
  automatic: boolean;
}
export interface WindowsService extends WindowsServiceStatus {
  plan: WindowsServicePlan;
}

type ManagerAction = ServiceLifecycleAction | "inspect" | "install" | "uninstall" | "requestRestart";

function systemRoot(): string {
  return process.env["SystemRoot"] ?? "C:\\Windows";
}

// Keep the service image outside the npm package (Windows locks running executables).
function servicePaths() {
  const root = join(process.env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local"), "PI WEB", "Services");
  return { host: join(root, "PiWebService.exe"), plan: join(root, "services.json") };
}

function checked(command: string, args: string[], input?: string): string {
  const result = spawnSync(command, args, { windowsHide: true, encoding: "utf8", input, timeout: input === undefined ? 60_000 : 300_000 });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `${command} failed with status ${String(result.status)}.`);
  return result.stdout.trim();
}

export function compileWindowsServiceHost(outputExePath: string): void {
  const compiler = join(systemRoot(), "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe");
  if (!existsSync(compiler)) throw new Error(`Windows services require the .NET Framework compiler: ${compiler}`);
  const source = fileURLToPath(new URL("./windows/PiWebService.cs", import.meta.url));
  checked(compiler, ["/nologo", "/target:exe", "/platform:anycpu", "/reference:System.ServiceProcess.dll",
    "/reference:System.Web.Extensions.dll", `/out:${outputExePath}`, source]);
}

function whoami(kind: "user" | "groups"): string {
  return checked(join(systemRoot(), "System32", "whoami.exe"), [`/${kind}`, "/fo", "csv", "/nh"]);
}

function manager(action: ManagerAction, target?: NativeServiceId, webId: "web" | "uiDev" = "web"): string {
  const paths = servicePaths();
  const sid = /"(S-1-\d+(?:-\d+)+)"$/u.exec(whoami("user"))?.[1];
  if (sid === undefined) throw new Error("Could not determine the current Windows user SID.");
  const shell = join(systemRoot(), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // Only service metadata crosses UAC, never the plan, credentials, or shell expressions from paths.
  const parameters = Buffer.from(JSON.stringify({ sid, host: paths.host, plan: paths.plan, target, webId, action })).toString("base64");
  // A caller running PowerShell 7 can export incompatible modules to 5.1.
  // Use only inbox cmdlets, including in the elevated registration process.
  const prelude = `$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\\Modules"`;
  if (action === "install" || action === "uninstall") {
    // The administrator provisions this file independently of the user's npm tree.
    // Only the base64 data argument is variable; never elevate the packaged script.
    return checked(shell, ["-NoProfile", "-NonInteractive", "-Command", `${prelude}
$helper = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'PI WEB\\register.ps1'
if (!(Test-Path -LiteralPath $helper -PathType Leaf)) { throw "Administrator setup required: missing $helper. See https://pi-web.dev/install#windows" }
$request = [Console]::In.ReadToEnd()
$process = Start-Process -FilePath "$PSHOME\\powershell.exe" -ArgumentList ('-NoProfile -ExecutionPolicy RemoteSigned -File "{0}" -Request {1}' -f $helper, $request) -WorkingDirectory $PSHOME -Verb RunAs -Wait -PassThru
if ($process.ExitCode -ne 0) { throw 'Windows service registration failed. Check the message in the elevated window.' }`], parameters);
  }
  const registration = readFileSync(new URL("./windows/register.ps1", import.meta.url), "utf8");
  const command = `${prelude}
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${parameters}')) | ConvertFrom-Json
& {
${registration}
} -Action $p.action -Sid $p.sid -HostPath $p.host -PlanPath $p.plan -WebId $p.webId ${target === undefined ? "" : "-Target $p.target"}`;
  return checked(shell, ["-NoProfile", "-NonInteractive", "-Command", command]);
}

function inspect(): WindowsServiceStatus[] {
  const rows: unknown = JSON.parse(manager("inspect"));
  if (Array.isArray(rows) && rows.every((row: unknown): row is WindowsServiceStatus => row !== null && typeof row === "object"
    && "id" in row && (row.id === "sessiond" || row.id === "web" || row.id === "uiDev")
    && "state" in row && typeof row.state === "string" && "automatic" in row && typeof row.automatic === "boolean")) {
    return rows;
  }
  throw new Error("Invalid response from the Windows Service Control Manager.");
}

export function readWindowsServices(): WindowsService[] {
  const services = inspect();
  if (services.length === 0) return [];
  const plan = parseWindowsServicePlan(readFileSync(servicePaths().plan, "utf8"));
  if (services.some(({ id }) => !Object.hasOwn(plan.args, id))) throw new Error("Inconsistent Windows service definitions. Uninstall and reinstall PI WEB services.");
  return services.map((service) => ({ ...service, plan }));
}

function nestedInWindowsService(): boolean {
  return process.env["PI_WEB_SESSION"] === "1" || process.env["PI_WEB_WINDOWS_SERVICE"] === "1";
}

function requireHostTerminal(action: string): void {
  if (nestedInWindowsService()) throw new Error(`Run pi-web ${action} in a Windows terminal outside PI WEB.`);
}

export async function registerWindowsServices(plan: WindowsServicePlan, writeConfig: () => Promise<void>): Promise<void> {
  requireHostTerminal("install");
  // UAC-filtered administrator tokens are still members of Administrators.
  // A service logon would restore their full privileges, unlike a normal terminal.
  if (/\bS-1-5-32-544\b/u.test(whoami("groups"))) {
    throw new Error("Install as a standard Windows user, not a member of Administrators. Windows will ask for administrator approval separately.");
  }
  if (inspect().length) throw new Error("Windows services already installed. Run pi-web uninstall before reinstalling; this interrupts active sessions.");
  const paths = servicePaths();
  mkdirSync(dirname(paths.host), { recursive: true });
  compileWindowsServiceHost(paths.host);
  await writeConfig();
  writeFileSync(paths.plan, JSON.stringify(plan));
  console.log("Approve Windows service registration, then enter your standard account password in the Windows prompt.");
  manager("install", undefined, plan.args.uiDev ? "uiDev" : "web");
  try {
    await windowsServiceAction("start", undefined, {
      services: readWindowsServices(), nested: false, control: manager, ready: waitForWindowsService,
    });
  } catch (cause) {
    throw new Error(`Windows services were registered but startup failed: ${cause instanceof Error ? cause.message : String(cause)}\nCheck pi-web status and pi-web logs. To change the service credentials, run pi-web uninstall and install again.`, { cause });
  }
}

export function uninstallWindowsServices(): void {
  requireHostTerminal("uninstall");
  // Removal must work even when the plan or compiled host has been lost.
  if (inspect().length !== 0) manager("uninstall");
  const paths = servicePaths();
  rmSync(paths.host, { force: true });
  rmSync(paths.plan, { force: true });
  for (const id of serviceStartOrder) rmSync(`${paths.plan}.${id}.instance`, { force: true });
}

interface WindowsActionDependencies {
  services: WindowsService[];
  nested: boolean;
  control(action: ServiceLifecycleAction | "requestRestart", id: NativeServiceId): void;
  ready(id: NativeServiceId, plan: WindowsServicePlan): Promise<boolean>;
}

export function windowsProbeOptions(environment: NodeJS.ProcessEnv, configOverride?: string) {
  const configEnv = configOverride === undefined || configOverride === "" ? environment : { ...environment, PI_WEB_CONFIG: configOverride };
  const baseUrl = configEnv["PI_WEB_SESSIOND_URL"];
  const sessiondClient = new SessionDaemonClient(baseUrl !== undefined && baseUrl !== "" ? { baseUrl } : { socketPath: sessiondSocketPath(configEnv) });
  return { configEnv, sessiondClient };
}

async function waitForWindowsService(id: NativeServiceId, plan: WindowsServicePlan, configOverride?: string): Promise<boolean> {
  const options = windowsProbeOptions(plan.environment, configOverride);
  const deadline = Date.now() + (id === "uiDev" ? 120_000 : 30_000);
  while (Date.now() < deadline) {
    const marker = `${servicePaths().plan}.${id}.instance`;
    if (existsSync(marker)) {
      const expectedInstance = readFileSync(marker, "utf8").trim();
      if (expectedInstance && await probeRunningComponentReady(readinessComponentForService(id), { ...options, expectedInstance })
        && inspect().some((service) => service.id === id && service.state === "Running")
        && readFileSync(marker, "utf8").trim() === expectedInstance) return true;
    }
    await sleep(1000);
  }
  return false;
}

export async function windowsServiceAction(action: ServiceLifecycleAction, target?: ProductionNativeServiceId, deps: WindowsActionDependencies = {
  services: readWindowsServices(), nested: nestedInWindowsService(), control: manager,
  ready: (id, plan) => waitForWindowsService(id, plan, process.env["PI_WEB_CONFIG"]),
}): Promise<void> {
  const plan = deps.services[0]?.plan;
  if (!plan || deps.services.length !== 2) throw new Error("Windows services are missing or incomplete. Run pi-web install (uninstall partial services first).");
  const development = plan.args.uiDev !== undefined;
  if (deps.nested && (action === "stop" || (action === "restart" && development && target !== "web"))) {
    throw new Error(`Run pi-web ${action} in a Windows terminal outside PI WEB.`);
  }
  const order = action === "stop" ? serviceStopOrder : action === "restart" || development ? serviceRestartOrder : serviceStartOrder;
  for (const id of order) {
    if (!plan.args[id] || (target && readinessComponentForService(id) !== target)) continue;
    if (id === "sessiond" && action === "restart" && deps.nested) {
      deps.control("requestRestart", id);
      console.log("Session daemon restart requested through Windows services.");
      return;
    }
    deps.control(action, id);
    if (action !== "stop" && !(await deps.ready(id, plan))) {
      throw new Error(`PI WEB ${id} did not become ready. Check pi-web status and pi-web logs.`);
    }
  }
}

export function windowsHostInstalled(): boolean {
  return existsSync(servicePaths().host);
}
