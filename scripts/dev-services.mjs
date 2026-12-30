import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { startDevelopmentProcess, superviseDevelopmentProcesses } from "./dev-processes.mjs";

/** npm owns each service's pre/main/post hooks; this owner only supervises the group. */
export function runDevelopmentServices(scripts, { env = process.env, launch = startDevelopmentProcess, signals = process, stop, stdin = process.stdin } = {}) {
  if (scripts.length === 0) throw new Error("At least one development npm script is required.");
  const npmCli = env.npm_execpath;
  if (!npmCli) throw new Error("Start development services through npm run so their lifecycle hooks are available.");
  const childEnv = { ...env, PI_WEB_DEV_SUPERVISED: "1" };
  // SCM's shutdown line belongs to the group owner. tsx watch would read it
  // as a reload request and leave the UI alive until the host timeout.
  const shutdownInput = env.PI_WEB_WINDOWS_SERVICE_DEV === "1" && env.PI_WEB_WINDOWS_SERVICE_INSTANCE ? stdin : undefined;
  return superviseDevelopmentProcesses((add) => {
    for (const script of scripts) add(launch(npmCli, ["run", script], childEnv, { stdin: shutdownInput ? "ignore" : "inherit" }));
  }, { signals, shutdownInput, ...(stop === undefined ? {} : { stop }) });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runDevelopmentServices(process.argv.slice(2));
}
