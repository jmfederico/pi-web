// The locked delivery gate uses the real shell installer, two separately
// provisioned Pi hosts, and disposable PI WEB state. No user service is changed.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { projectRuntimeLock } from "./locked-runtime.mjs";

const exec = promisify(execFile);
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

export async function smokeLockedInstall({
  root, repoRoot, tarballPath, npm12ExecPath, globalPi, release,
  assertHostPeersOnly, smokeInstalledSessionDaemon, smokeInstalledTerminalService,
}) {
  assert.equal(process.platform, "linux", "The locked package delivery gate runs on Linux");
  const installer = join(repoRoot, "install.sh");
  const tools = join(root, "tools");
  await mkdir(tools);
  await symlink(process.execPath, join(tools, "node"));
  await symlink(npm12ExecPath, join(tools, "npm"));
  const baseEnv = {
    ...process.env, PATH: `${tools}:/usr/bin:/bin`, PI_WEB_RUNTIME: "node",
    npm_config_cache: join(root, "npm-cache"),
  };
  const execute = (file, args, env = baseEnv) => exec(file, args, {
    cwd: root, env, encoding: "utf8", timeout: 180_000,
  });
  await execute("sh", ["-c", "! command -v pi"]);
  const managedHome = join(root, "managed-home");
  const managedAgent = join(managedHome, ".pi", "agent");
  const managedEnv = { ...baseEnv, HOME: managedHome, PI_CODING_AGENT_DIR: managedAgent };
  const piInstaller = join(root, "pi-install.sh");
  await mkdir(managedHome);
  await execute("curl", ["-fsSL", "--max-time", "60", "https://pi.dev/install.sh", "-o", piInstaller]);
  // The upstream installer is noninteractive without a controlling terminal.
  await execute("setsid", ["--wait", "sh", piInstaller], managedEnv);
  const managedVersion = (await readFile(join(managedAgent, "install", "current-version"), "utf8")).trim();
  const managedPi = { prefix: managedAgent, version: managedVersion };

  const unpacked = join(root, "unpacked");
  await mkdir(unpacked);
  await execute("tar", ["-xzf", tarballPath, "-C", unpacked]);
  const packageJsonPath = join(unpacked, "package", "package.json");
  const packageJson = await readJson(packageJsonPath);
  const metadataDir = join(unpacked, "package", "dist", "locked-runtime");
  const manifestPath = join(metadataDir, "manifest.json");
  const lockPath = join(metadataDir, "lock.json");
  const projected = projectRuntimeLock(packageJson, await readJson(join(repoRoot, "package-lock.json")));
  if (release) {
    // Publication must exercise the packed release metadata, never a fallback.
    assert.deepEqual(await readJson(manifestPath), JSON.parse(JSON.stringify(projected.runtimeManifest)));
    assert.deepEqual(await readJson(lockPath), JSON.parse(JSON.stringify(projected.runtimeLock)));
  } else {
    // Preview the production projection without requiring release-age eligibility.
    await mkdir(metadataDir, { recursive: true });
    await writeJson(manifestPath, projected.runtimeManifest);
    await writeJson(lockPath, projected.runtimeLock);
    tarballPath = join(root, "candidate.tgz");
    await execute("tar", ["-czf", tarballPath, "-C", unpacked, "package"]);
  }
  // Before the first locked release (and to avoid a registry dependency on old
  // PI WEB releases), simulate a previous release with a distinct version.
  const previous = "0.0.0-locked-smoke";
  const previousTarball = join(root, "previous.tgz");
  const previousLock = projected.runtimeLock;
  await Promise.all([
    writeJson(packageJsonPath, { ...packageJson, version: previous }),
    writeJson(manifestPath, { ...projected.runtimeManifest, version: previous }),
    writeJson(lockPath, { ...previousLock, version: previous, packages: {
      ...previousLock.packages, "": { ...previousLock.packages[""], version: previous },
    } }),
  ]);
  await execute("tar", ["-czf", previousTarball, "-C", unpacked, "package"]);

  // Stub only npm pack's registry lookup of PI WEB itself. npm ci and the
  // native rebuild still run against the real npm and candidate lock.
  const updateTools = join(root, "update-tools");
  await mkdir(updateTools);
  await writeFile(join(updateTools, "npm"), `#!/bin/sh
case " $* " in
  *' pack @jmfederico/pi-web@latest '*) exec cp "$LOCKED_SMOKE_CANDIDATE" candidate.tgz ;;
esac
exec "$LOCKED_SMOKE_NPM" "$@"
`, { mode: 0o700 });

  for (const [layout, host, hostEnv] of [["global", globalPi, baseEnv], ["managed", managedPi, managedEnv]]) {
    const env = {
      ...hostEnv, PATH: `${join(host.prefix, "bin")}:${hostEnv.PATH}`,
      PI_WEB_PI_PACKAGE_DIR: undefined, XDG_DATA_HOME: join(root, `${layout} lock data`),
      PI_WEB_DOCKER_RUNTIME: undefined, PI_WEB_SKIP_VERSION_CHECK: "1",
      PI_WEB_SESSIOND_SOCKET: join(root, `unused-${layout}.sock`),
      PI_WEB_CONFIG: join(root, "unused-config.json"), PI_CODING_AGENT_DIR: join(root, `profile-${layout}`),
    };
    const lockRoot = join(env.XDG_DATA_HOME, "pi-web", "locked");
    const current = join(lockRoot, "current");
    const cli = join(lockRoot, "bin", "pi-web");
    const daemon = join(current, "package", "dist", "bin", "pi-web-sessiond.sh");
    const install = (tarball, installEnv = env) => execute("sh", [installer, "--tarball", tarball], installEnv);
    const verifyStatus = async (packageRoot, runtimeVersion, installedVersion) => {
      const moduleUrl = pathToFileURL(join(packageRoot, "dist", "server", "piWebStatus.js")).href;
      const { stdout } = await execute(process.execPath, ["--input-type=module", "--eval", `
        import { getPiWebStatus } from ${JSON.stringify(moduleUrl)};
        const status = await getPiWebStatus();
        console.log(JSON.stringify({ web: status.components.web, update: status.commands.update }));
      `], env);
      const { web, update } = JSON.parse(stdout);
      assert.deepEqual(web.installation, { kind: "locked", path: lockRoot });
      assert.equal(web.runtimeVersion, runtimeVersion);
      assert.equal(web.installedVersion, installedVersion);
      assert.equal(web.stale, runtimeVersion !== installedVersion);
      assert.equal(update, `'${cli}' update`);
    };
    const pi = join(host.prefix, "bin", "pi");
    const verifyPi = async () => assert.equal((await execute(pi, ["--version"], env)).stdout.trim(), host.version);
    await verifyPi();
    await install(previousTarball);
    const oldRelease = await realpath(current);
    const freshPackage = join(oldRelease, "package");
    await assertHostPeersOnly(freshPackage);
    await smokeInstalledTerminalService(freshPackage);
    await smokeInstalledSessionDaemon(freshPackage, host, `locked-${layout}-fresh`, {
      launcher: daemon, env, version: previous,
      whileRunning: async () => {
        await assert.rejects(install(tarballPath, { ...env, PI_WEB_PI_PACKAGE_DIR: join(root, "invalid-pi") }),
          { stderr: /PI_WEB_PI_PACKAGE_DIR/u });
        assert.equal(await realpath(current), oldRelease, "A failed update must not switch releases");
        assert.ok((await execute(cli, ["--version"], env)).stdout.includes(previous));
        const updateEnv = {
          ...env, PATH: `${updateTools}:${env.PATH}`, PI_WEB_SESSION: "1",
          XDG_DATA_HOME: join(root, "unrelated-data"),
          LOCKED_SMOKE_CANDIDATE: tarballPath, LOCKED_SMOKE_NPM: npm12ExecPath,
        };
        await execute(cli, ["update", "--yes"], updateEnv);
        assert.notEqual(await realpath(current), oldRelease);
        assert.equal(await realpath(oldRelease), oldRelease, "The running daemon's files must be retained");
        await verifyStatus(freshPackage, previous, packageJson.version);
      },
    });
    assert.ok((await execute(cli, ["--version"], env)).stdout.includes(packageJson.version));
    const upgradedPackage = join(await realpath(current), "package");
    await assertHostPeersOnly(upgradedPackage);
    await verifyLockedDependencies(await realpath(current), projected.runtimeLock);
    await smokeInstalledTerminalService(upgradedPackage);
    await smokeInstalledSessionDaemon(upgradedPackage, host, `locked-${layout}-upgraded`, {
      launcher: daemon, env, version: packageJson.version,
    });
    await execute("sh", [installer, "--rollback"], env);
    assert.equal(await realpath(current), oldRelease);
    assert.ok((await execute(cli, ["--version"], env)).stdout.includes(previous));
    await verifyStatus(upgradedPackage, packageJson.version, previous);
    await verifyPi();
    console.log(`Locked install (${layout} Pi ${host.version}): fresh, PTY, failed update, upgrade, locked versions, PTY, and rollback passed.`);
  }
}

async function verifyLockedDependencies(releaseDir, lock) {
  await Promise.all(Object.entries(lock.packages).filter(([path]) => path).map(async ([path, entry]) => {
    try {
      const installed = await readJson(join(releaseDir, path, "package.json"));
      assert.equal(installed.version, entry.version, path);
    } catch (error) {
      // A platform-specific optional package may legitimately be absent.
      if (error.code !== "ENOENT" || !entry.optional) throw error;
    }
  }));
}
