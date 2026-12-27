#!/usr/bin/env node
// All package bins share one runtime-selection template, independent of installer.
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const templatePath = join(repoRoot, "scripts", "pi-web-launcher.sh");
const launcherMode = 0o755;

/**
 * Node.js/Bun discovery locations tried after `PATH`. `$HOME` is written as a
 * literal so the generated shell expands it when the command starts.
 */
export const defaultRuntimeCandidates = Object.freeze({
  // `${HOME:-…}` rather than `$HOME`: the generated script runs under `set -u` and a service can
  // start with no HOME at all.
  bun: ['"${HOME:-/nonexistent}/.bun/bin/bun"', "/usr/local/bin/bun", "/opt/homebrew/bin/bun", "/usr/bin/bun"],
  node: ["/usr/bin/node", "/usr/local/bin/node", "/opt/homebrew/bin/node"],
});

/** bin name -> entrypoint path relative to dist/bin/. */
export const launcherTargets = {
  "pi-web": "../cli.js",
  "pi-web-server": "../server/index.js",
  "pi-web-sessiond": "../server/sessiond.js",
};

if (isDirectExecution()) {
  const outDir = process.argv[2] === undefined ? join(repoRoot, "dist", "bin") : resolve(process.argv[2]);
  const written = await buildLaunchers({ outDir, minimumNodeVersion: await minimumSupportedNodeVersion() });
  const windowsAssets = join(outDir, "..", "nativeServices", "windows");
  await mkdir(windowsAssets, { recursive: true });
  for (const asset of ["PiWebService.cs", "register.ps1"]) {
    await copyFile(join(repoRoot, "src", "nativeServices", "windows", asset), join(windowsAssets, asset));
  }
  console.log(`[launchers] built ${String(written.length)} runtime launchers into ${relative(repoRoot, outDir)}`);
}

/** Reads the Node floor from package.json engines so the launcher cannot drift from it. */
export async function minimumSupportedNodeVersion() {
  const manifest = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
  const range = String(manifest["engines"]?.["node"] ?? "");
  const version = range.match(/\d+\.\d+\.\d+/u)?.[0];
  if (version === undefined) throw new Error("package.json engines.node must state an exact minimum version");
  return version;
}

export async function renderLauncher(target, minimumNodeVersion, candidates = defaultRuntimeCandidates) {
  const template = await readFile(templatePath, "utf8");
  return template
    .replaceAll("__TARGET__", target)
    .replaceAll("__MIN_NODE_VERSION__", minimumNodeVersion)
    .replaceAll("__BUN_CANDIDATES__", candidates.bun.join(" "))
    .replaceAll("__NODE_CANDIDATES__", candidates.node.join(" "));
}

export async function buildLaunchers({ outDir, minimumNodeVersion, candidates = defaultRuntimeCandidates }) {
  await mkdir(outDir, { recursive: true });
  const written = [];
  for (const [name, target] of Object.entries(launcherTargets)) {
    const path = join(outDir, `${name}.sh`);
    await writeFile(path, await renderLauncher(target, minimumNodeVersion, candidates), { encoding: "utf8", mode: launcherMode });
    await chmod(path, launcherMode);
    written.push(path);
  }
  return written;
}

function isDirectExecution() {
  const entryPath = process.argv[1];
  if (entryPath === undefined) return false;
  return pathToFileURL(resolve(entryPath)).href === import.meta.url;
}
