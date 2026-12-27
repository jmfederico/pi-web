import { existsSync } from "node:fs";
import { win32 } from "node:path";

interface NpmHost {
  platform: NodeJS.Platform;
  nodeExecutable: string;
  env: NodeJS.ProcessEnv;
  exists(path: string): boolean;
}

/** Resolve once so npm discovery, validation and installation use the same executable. */
export function resolveNpmCommand(host: NpmHost = {
  platform: process.platform, nodeExecutable: process.execPath, env: process.env, exists: existsSync,
}) {
  const cli = host.platform === "win32" ? windowsNpmCli(host) : undefined;
  return (args: string[]) => ({
    executable: cli === undefined ? "npm" : host.nodeExecutable,
    args: cli === undefined ? args : [cli, ...args],
    env: { ...host.env },
  });
}

function windowsNpmCli(host: NpmHost): string {
  // npm.cmd is a batch file. Run npm's JS entrypoint directly, never pass paths
  // or package arguments through cmd.exe. Prefer the selected Node's own npm.
  const nodeDir = win32.dirname(host.nodeExecutable);
  const path = Object.entries(host.env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  for (const dir of [nodeDir, ...path.split(win32.delimiter)]) {
    if (!win32.isAbsolute(dir) || (dir !== nodeDir && !host.exists(win32.join(dir, "npm.cmd")))) continue;
    const cli = win32.join(dir, "node_modules", "npm", "bin", "npm-cli.js");
    if (host.exists(cli)) return cli;
  }
  throw new Error("Cannot locate npm-cli.js beside Node or an npm.cmd on PATH. Install npm and retry.");
}
