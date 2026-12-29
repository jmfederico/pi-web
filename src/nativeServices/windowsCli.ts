import { closeSync, existsSync, fstatSync, openSync, readSync, watchFile } from "node:fs";
import { homedir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import { join } from "node:path";
import { effectivePiWebConfig, piWebDataDir } from "../config.js";
import { resolveNpmCommand } from "../npmCommand.js";
import { selectPiRuntimePackageDir, stablePiPackageSelection } from "../piRuntime.js";
import { VERSION as piVersion } from "../piSdk.js";
import { installedSupportedPiMinimum, piSupportCheckLines, printPiWebVersionReport, probeRunningComponentReady, runningComponentsReady, type PiWebVersionReportOptions } from "../piWebVersionReport.js";
import { checkTerminalPrerequisites } from "../server/diagnostics/terminalPrerequisites.js";
import { formatTerminalServiceStatus, getSessionDaemonTerminalStatus } from "../sessiond/sessionDaemonTerminalStatus.js";
import { comparePackageVersions } from "../shared/packageVersions.js";
import { piWebRuntimeIdentity } from "../shared/piWebRuntime.js";
import { minimumSupportedNodeVersion, productionNativeServiceIds } from "./servicePlan.js";
import { windowsBash, windowsPlanFiles, windowsServicePlan } from "./windowsPlan.js";
import { readWindowsServices, registerWindowsServices, windowsBackend, windowsHostInstalled, windowsProbeOptions, windowsServiceAction, type WindowsService } from "./windowsServices.js";

function checkNode(): void {
  if (piWebRuntimeIdentity().name !== "node" || (comparePackageVersions(process.versions.node, minimumSupportedNodeVersion) ?? -1) < 0) {
    throw new Error(`Windows services require Node.js >= ${minimumSupportedNodeVersion}.`);
  }
}

export async function installWindows(input: {
  packageRoot: string;
  configPath: string;
  development: boolean;
  host: string;
  port: string;
  writeConfig: () => Promise<void>;
}): Promise<void> {
  checkNode();
  const npmCli = input.development ? resolveNpmCommand()([]).args[0] : undefined;
  const plan = windowsServicePlan({
    node: process.execPath, home: homedir(), configPath: input.configPath, packageRoot: input.packageRoot,
    piPackage: stablePiPackageSelection(await selectPiRuntimePackageDir()), dataDirectory: piWebDataDir(),
    environment: process.env, ...(npmCli === undefined ? {} : { npmCli }),
  });
  plan.environment["SHELL"] = windowsBash(process.env);
  windowsPlanFiles(plan);
  console.log(`Pi: ${await selectPiRuntimePackageDir({ env: plan.environment })}`);
  if (!input.development) {
    const terminal = await checkTerminalPrerequisites();
    if (!terminal.ok) throw new Error(terminal.lines.join("\n"));
  }
  const env = { ...plan.environment };
  if (!existsSync(input.configPath)) {
    env["PI_WEB_HOST"] ??= input.host;
    env["PI_WEB_PORT"] ??= input.port;
  }
  // Surface config errors before issuing a UAC prompt or registering boot services.
  const { config } = effectivePiWebConfig({ env });
  for (const id of productionNativeServiceIds) {
    if (await probeRunningComponentReady(id, windowsProbeOptions(env))) {
      throw new Error(`A PI WEB ${id} is already responding. Stop the previous installation or startup script before installing services.`);
    }
  }
  await registerWindowsServices(plan, input.writeConfig);
  console.log(`PI WEB Windows services are ready. Config: ${input.configPath}`);
  console.log(`Web port: ${String(input.development ? 8505 : config.port ?? 8504)}. Run pi-web status or pi-web logs to inspect the services.`);
}

function printStatus(services: WindowsService[]): boolean {
  console.log(windowsBackend.label);
  if (services.length === 0) console.log("Not installed. Run pi-web install.");
  for (const service of services) {
    console.log(`  ${service.id}: ${service.state} (${service.automatic ? "automatic" : "not automatic"})`);
  }
  return services.length === 2 && services.every((service) => service.state === "Running" && service.automatic);
}

export async function windowsStatusOrStop(action: "stop" | "status"): Promise<void> {
  if (action === "stop") await windowsServiceAction(action);
  else if (!printStatus(readWindowsServices())) process.exitCode = 1;
}

export async function windowsReadiness(command: "start" | "restart" | "doctor" | "version", options: PiWebVersionReportOptions): Promise<void> {
  if (command === "start" || command === "restart") return windowsServiceAction(command);
  const services = readWindowsServices();
  const plan = services[0]?.plan;
  const probes = windowsProbeOptions(plan?.environment ?? process.env, process.env["PI_WEB_CONFIG"]);
  const info = await printPiWebVersionReport({ ...options, ...probes });
  if (info.release?.status === "error") process.exitCode = 1;
  if (command === "version") return;

  checkNode();
  const running = printStatus(services);
  if (plan) {
    console.log(`Config: ${String(plan.environment["PI_WEB_CONFIG"])}\nNode: ${plan.node}\nLogs: ${plan.logDirectory}`);
    if (!windowsHostInstalled()) throw new Error("Missing Windows service host. Uninstall and reinstall PI WEB services.");
    windowsPlanFiles(plan);
    await selectPiRuntimePackageDir({ env: plan.environment });
    if (!running || !runningComponentsReady(info, productionNativeServiceIds)) {
      console.error("Installed services are unavailable, not automatic, or stale. Check pi-web logs and restart the services.");
      process.exitCode = 1;
    }
  } else {
    console.log(`Bash: ${windowsBash(process.env)}`);
  }
  for (const line of piSupportCheckLines(info, piVersion, installedSupportedPiMinimum())) console.log(line);
  const terminal = info.sessiond?.available === true
    ? formatTerminalServiceStatus(await getSessionDaemonTerminalStatus(probes.sessiondClient))
    : await checkTerminalPrerequisites();
  for (const line of terminal.lines) console.log(line);
  if (!terminal.ok) process.exitCode = 1;
}

/** A bounded snapshot for the Pi extension, followed by both streams in a terminal. */
export function windowsLogs(): void {
  const services = readWindowsServices();
  if (!services.length) throw new Error("No PI WEB Windows services installed.");
  for (const { id, plan } of services) {
    const path = join(plan.logDirectory, `${id}.log`);
    let offset = 0;
    let decoder = new StringDecoder("utf8");
    const show = (snapshot: boolean) => {
      if (!existsSync(path)) return;
      const file = openSync(path, "r");
      try {
        const size = fstatSync(file).size;
        if (size === offset) return;
        if (size < offset) { offset = 0; decoder = new StringDecoder("utf8"); }
        if (snapshot) offset = Math.max(0, size - 64 * 1024);
        const bytes = Buffer.alloc(Math.min(size - offset, 64 * 1024));
        console.log(`==> ${path} <==`);
        while (offset < size) {
          const length = readSync(file, bytes, 0, Math.min(bytes.length, size - offset), offset);
          if (!length) break;
          const text = decoder.write(bytes.subarray(0, length));
          process.stdout.write(snapshot ? text.split("\n").slice(-101).join("\n") : text);
          offset += length;
        }
      } finally { closeSync(file); }
    };
    show(true);
    if (process.stdout.isTTY) watchFile(path, { interval: 500 }, () => { show(false); });
  }
}
