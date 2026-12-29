import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, normalize, join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runPiWebUpdate, type PiWebUpdateDependencies } from "./piWebUpdate.js";
import type { PiWebInstallationInfo } from "./shared/apiTypes.js";

function fixture(installation: PiWebInstallationInfo = { kind: "docker", dockerMode: "runtime" }, interactive = true, platform: NodeJS.Platform = "linux") {
  const environment: NodeJS.ProcessEnv = { PATH: "/tools/bin" };
  const deps = {
    env: environment,
    nodeExecutable: "/tools/node",
    platform,
    home: "/home/test",
    userId: 501,
    cwd: "/project with spaces",
    uniqueId: vi.fn(() => "unique-id"),
    exists: vi.fn((path: string) => !path.includes("ui-dev")),
    readWindowsServices: vi.fn<PiWebUpdateDependencies["readWindowsServices"]>(() => []),
    mkdir: vi.fn<PiWebUpdateDependencies["mkdir"]>(() => Promise.resolve()),
    writeFile: vi.fn<PiWebUpdateDependencies["writeFile"]>(() => Promise.resolve()),
    removeFile: vi.fn<PiWebUpdateDependencies["removeFile"]>(() => Promise.resolve()),
    readFile: vi.fn<PiWebUpdateDependencies["readFile"]>(() => Promise.resolve(JSON.stringify({ version: "1.202610.2" }))),
    piCliPath: "/owned/pi/dist/cli.js",
    interactive,
    getActiveAgentProfile: vi.fn<PiWebUpdateDependencies["getActiveAgentProfile"]>().mockResolvedValue({
      status: "available", profile: { schemaVersion: 2, dir: "/profiles/active agent" },
    }),
    detectInstallation: vi.fn(() => Promise.resolve(installation)),
    realpath: vi.fn((path: string) => Promise.resolve(normalize(path))),
    capture: vi.fn<PiWebUpdateDependencies["capture"]>((command) => {
      if (command.executable === "npm") return Promise.resolve(command.args.includes("view") ? '"1.202610.3"' : "/opt/node/lib/node_modules");
      return Promise.resolve(command.executable === "systemctl" ? "loaded" : "");
    }),
    run: vi.fn<PiWebUpdateDependencies["run"]>(() => Promise.resolve()),
    confirm: vi.fn(() => Promise.resolve(true)),
    log: vi.fn(),
  } satisfies PiWebUpdateDependencies;
  return deps;
}
const globalInstall: PiWebInstallationInfo = {
  kind: "npm-global", path: "/opt/node/lib/node_modules/@jmfederico/pi-web", npmRoot: "/opt/node/lib/node_modules",
};
const piInstall: PiWebInstallationInfo = {
  kind: "pi-package", path: "/profiles/active agent/npm/node_modules/@jmfederico/pi-web", scope: "user", source: "npm:@jmfederico/pi-web",
};
const localInstall: PiWebInstallationInfo = { kind: "local", path: "/workspace/pi-web" };

function configureLocalCheckout(deps: ReturnType<typeof fixture>, status = "", branch = "main", upstream = "origin/main") {
  deps.capture.mockImplementation((command) => {
    if (command.executable === "systemctl") return Promise.resolve("loaded");
    if (command.executable !== "git") return Promise.resolve("");
    if (command.args.includes("--show-toplevel")) return Promise.resolve("/workspace/pi-web");
    if (command.args.includes("--porcelain=v1")) return Promise.resolve(status);
    if (command.args.includes("--short")) return Promise.resolve(branch);
    if (command.args.includes("@{upstream}")) return Promise.resolve(upstream);
    return Promise.resolve("");
  });
}

describe("runPiWebUpdate", () => {
  it.each([["--force", "--force"], ["--yes", "--yes"], ["latest"], ["--help", "--yes"], ["--dev"], ["--all"]])("rejects invalid arguments %j before inspecting or changing anything", async (...args) => {
    const deps = fixture();
    await expect(runPiWebUpdate(args, deps)).rejects.toThrow("Invalid update arguments");
    expect(deps.getActiveAgentProfile).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("help does not inspect the installation", async () => {
    const deps = fixture();
    await runPiWebUpdate(["--help"], deps);
    expect(deps.getActiveAgentProfile).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining("Usage:"));
  });

  it.each(["runtime", "dev"] as const)("delegates %s Docker update, including inside a session", async (dockerMode) => {
    const deps = fixture({ kind: "docker", dockerMode });
    deps.env = { ...deps.env, ...{ PI_WEB_SESSION: "1" } };
    await runPiWebUpdate([], deps);
    expect(deps.run.mock.calls).toEqual([[{
      executable: "pi-web-docker", args: dockerMode === "dev" ? ["--dev", "update"] : ["update"], env: deps.env,
    }]]);
    expect(deps.confirm).toHaveBeenCalledOnce();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining("interrupt active sessions and terminals"));
    expect(deps.log.mock.invocationCallOrder[0]).toBeLessThan(deps.confirm.mock.invocationCallOrder[0] ?? 0);
    expect(deps.confirm.mock.invocationCallOrder[0]).toBeLessThan(deps.run.mock.invocationCallOrder[0] ?? 0);
  });

  it("does not guess an unknown Docker mode", async () => {
    const deps = fixture({ kind: "docker" });
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("mode is unknown");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("requires --yes without a TTY", async () => {
    const deps = fixture();
    deps.interactive = false;
    await expect(runPiWebUpdate([], deps)).rejects.toThrow("explicit --yes");
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
    await runPiWebUpdate(["--yes"], deps);
    expect(deps.run).toHaveBeenCalledOnce();
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it("cancels without mutation", async () => {
    const deps = fixture();
    deps.confirm.mockResolvedValue(false);
    await runPiWebUpdate([], deps);
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith("Update cancelled. Nothing changed.");
  });

  it("activates only the detected locked installation, with no service-manager preflight or restart", async () => {
    const path = "/custom data/pi-web/locked";
    const deps = fixture({ kind: "locked", path });
    deps.env = { ...deps.env, PI_WEB_SESSION: "1", XDG_DATA_HOME: "/somewhere-else" };

    await runPiWebUpdate(["--yes"], deps);

    expect(deps.capture).not.toHaveBeenCalled();
    expect(deps.run.mock.calls).toEqual([[{
      executable: "sh", args: [join(path, "current", "package", "install.sh"), "--update-root", path], env: deps.env,
    }]]);
  });

  it("does not run the locked installer when confirmation is declined or --force is used", async () => {
    const deps = fixture({ kind: "locked", path: "/data/pi-web/locked" });
    deps.confirm.mockResolvedValue(false);
    await runPiWebUpdate([], deps);
    await expect(runPiWebUpdate(["--yes", "--force"], deps)).rejects.toThrow("--force is not supported");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("only prints instructions for unknown installations", async () => {
    const deps = fixture({ kind: "unknown" });
    await runPiWebUpdate(["--yes"], deps);
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining("original tooling"));
  });

  it("fast-forwards, installs, and builds the detected local checkout when invoked from another project", async () => {
    const deps = fixture(localInstall);
    configureLocalCheckout(deps);
    expect(deps.cwd).not.toBe(localInstall.path);

    await runPiWebUpdate(["--yes"], deps);

    expect(deps.run.mock.calls.map(([command]) => [command.executable, command.args])).toEqual([
      ["git", ["-C", "/workspace/pi-web", "pull", "--ff-only"]],
      ["npm", ["--prefix", "/workspace/pi-web", "install"]],
      ["npm", ["--prefix", "/workspace/pi-web", "run", "build"]],
      ["/tools/node", [join("/workspace/pi-web", "dist", "cli.js"), "restart"]],
    ]);
    expect(deps.run.mock.calls[0]?.[0].env).toEqual({ PATH: "/tools/bin", GIT_TERMINAL_PROMPT: "0" });
  });

  it("refuses a dirty local checkout before confirmation or mutation", async () => {
    const deps = fixture(localInstall);
    configureLocalCheckout(deps, " M src/cli.ts\\n?? scratch.txt");

    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("uncommitted or untracked changes");
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("refuses a local checkout without an upstream branch", async () => {
    const deps = fixture(localInstall);
    configureLocalCheckout(deps, "", "main", "");

    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("has no upstream branch");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("does not pull a local checkout when confirmation is declined", async () => {
    const deps = fixture(localInstall);
    configureLocalCheckout(deps);
    deps.confirm.mockResolvedValue(false);

    await runPiWebUpdate([], deps);

    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith("Update cancelled. Nothing changed.");
  });

  it.each(["install", "build"])("does not restart when the local %s fails", async (failure) => {
    const deps = fixture(localInstall);
    configureLocalCheckout(deps);
    deps.run.mockImplementation((command) => {
      if (command.executable === "npm" && command.args.includes(failure)) return Promise.reject(new Error(`${failure} failed`));
      return Promise.resolve();
    });

    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow(`${failure} failed`);
    expect(deps.run.mock.calls.some(([command]) => command.args.includes("restart"))).toBe(false);
    if (failure === "install") expect(deps.run.mock.calls.some(([command]) => command.args.includes("build"))).toBe(false);
  });

  it("stops before install when a local checkout cannot fast-forward", async () => {
    const deps = fixture(localInstall);
    configureLocalCheckout(deps);
    deps.run.mockRejectedValueOnce(new Error("non-fast-forward"));

    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("Could not fast-forward the local checkout");
    expect(deps.run).toHaveBeenCalledOnce();
    expect(deps.run.mock.calls[0]?.[0].args).toEqual(["-C", "/workspace/pi-web", "pull", "--ff-only"]);
  });

  it.each(["PI_WEB_SESSION", "PI_WEB_WINDOWS_SERVICE"])("refuses nested Windows updates marked by %s even with --yes", async (marker) => {
    const deps = fixture(globalInstall, false, "win32");
    deps.env[marker] = "1";
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("host terminal outside PI WEB");
    expect(deps.capture).not.toHaveBeenCalled();
    expect(deps.readWindowsServices).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("classifies and updates a Windows Pi package with the profile from the saved daemon endpoint", async ({ onTestFinished }) => {
    const deps = fixture(piInstall, true, "win32");
    const endpoint = "http://127.0.0.1:8123";
    const plan = {
      packageRoot: piInstall.path ?? "",
      environment: { PI_WEB_SESSIOND_URL: endpoint, PI_CODING_AGENT_DIR: "/profiles/configured", PI_WEB_WINDOWS_SERVICE: "1" },
    };
    deps.readWindowsServices.mockReturnValue([{ id: "sessiond", plan }, { id: "web", plan }]);
    deps.getActiveAgentProfile.mockImplementation((client) => client.getActiveAgentProfile());
    const dir = resolve("profiles", "running agent");
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
      component: "sessiond", label: "Session daemon", available: true, capabilities: [], activeAgentProfile: { schemaVersion: 2, dir },
    }));
    onTestFinished(() => { request.mockRestore(); });

    await runPiWebUpdate(["--yes"], deps);

    expect(request).toHaveBeenCalledWith(new URL("/runtime", endpoint), expect.objectContaining({ method: "GET" }));
    expect(deps.detectInstallation).toHaveBeenCalledWith(dir, plan.packageRoot);
    expect(deps.run.mock.calls[0]?.[0].env).toEqual({ ...deps.env, PI_CODING_AGENT_DIR: dir });
    expect(deps.run.mock.calls[1]?.[0].env).toEqual(deps.env);
  });

  it("uses the saved Windows config and profile override when the managed daemon is unavailable", async ({ onTestFinished }) => {
    const deps = fixture(piInstall, true, "win32");
    const root = await mkdtemp(join(tmpdir(), "pi-web-update-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const config = join(root, "managed.json");
    const configuredDir = join(root, "configured");
    await writeFile(config, JSON.stringify({ agent: { dir: configuredDir } }));
    const environment: NodeJS.ProcessEnv = { PI_WEB_CONFIG: config };
    deps.env["PI_WEB_CONFIG"] = join(root, "unrelated.json");
    const plan = { packageRoot: piInstall.path ?? "", environment };
    deps.readWindowsServices.mockReturnValue([{ id: "sessiond", plan }, { id: "web", plan }]);
    deps.getActiveAgentProfile.mockResolvedValue({ status: "unavailable", error: "stopped" });

    await runPiWebUpdate(["--yes"], deps);
    expect(deps.detectInstallation).toHaveBeenCalledWith(configuredDir, plan.packageRoot);
    expect(deps.run.mock.calls[1]?.[0].env["PI_WEB_CONFIG"]).toBe(config);
    expect(deps.env["PI_WEB_CONFIG"]).toBe(join(root, "unrelated.json"));

    const override = join(root, "service override");
    environment["PI_CODING_AGENT_DIR"] = override;
    deps.env["PI_CODING_AGENT_DIR"] = join(root, "shell override");
    await runPiWebUpdate(["--yes"], deps);
    expect(deps.detectInstallation).toHaveBeenLastCalledWith(override, plan.packageRoot);
    expect(deps.run.mock.calls[2]?.[0].env["PI_CODING_AGENT_DIR"]).toBe(override);
  });

  it("pins Windows global npm to the managed installation and invokes npm-cli.js without a shell", async () => {
    const prefix = resolve("user & tools", "lib");
    const npmRoot = join(prefix, "node_modules");
    const packageRoot = join(npmRoot, "@jmfederico", "pi-web");
    const deps = fixture({ kind: "npm-global", path: packageRoot, npmRoot }, true, "win32");
    deps.nodeExecutable = String.raw`C:\Program Files\nodejs\node.exe`;
    const npmCli = String.raw`C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js`;
    deps.exists.mockImplementation((path) => path === npmCli);
    deps.capture.mockResolvedValueOnce(npmRoot).mockResolvedValueOnce('"1.202610.3"');
    deps.env["Pi_Web_Config"] = "unrelated.json";
    const plan = { packageRoot, environment: {} };
    deps.readWindowsServices.mockReturnValue([{ id: "sessiond", plan }, { id: "web", plan }]);

    await runPiWebUpdate([], deps);

    expect(deps.capture.mock.calls.map(([command]) => [command.executable, ...command.args])).toEqual([
      [deps.nodeExecutable, npmCli, "root", "--global", "--prefix", prefix],
      [deps.nodeExecutable, npmCli, "view", "--global", "--prefix", prefix, "@jmfederico/pi-web@latest", "version", "--json"],
    ]);
    expect(deps.readWindowsServices.mock.invocationCallOrder[0]).toBeLessThan(deps.confirm.mock.invocationCallOrder[0] ?? 0);
    expect(deps.run.mock.calls[1]?.[0].env).not.toHaveProperty("Pi_Web_Config");
    expect(deps.run.mock.calls[1]?.[0].env).not.toHaveProperty("PI_WEB_CONFIG");
    expect(deps.run.mock.calls.map(([command]) => [command.executable, ...command.args])).toEqual([
      [deps.nodeExecutable, npmCli, "install", "--global", "--prefix", prefix, "@jmfederico/pi-web@1.202610.3", "--allow-scripts=node-pty"],
      [deps.nodeExecutable, join(packageRoot, "dist", "cli.js"), "restart"],
    ]);
  });

  it("locates npm beside a Windows PATH shim for a development checkout", async () => {
    const deps = fixture(localInstall, true, "win32");
    configureLocalCheckout(deps);
    deps.nodeExecutable = String.raw`C:\tools\node.exe`;
    deps.env = { Path: String.raw`.;C:\my npm` };
    const npmCli = String.raw`C:\my npm\node_modules\npm\bin\npm-cli.js`;
    deps.exists.mockImplementation((path) => path === String.raw`C:\my npm\npm.cmd` || path === npmCli);
    const plan = { packageRoot: "/workspace/pi-web", environment: {} };
    deps.readWindowsServices.mockReturnValue([{ id: "sessiond", plan }, { id: "uiDev", plan }]);

    await runPiWebUpdate(["--yes"], deps);

    expect(deps.run.mock.calls.slice(1, 3).map(([command]) => [command.executable, ...command.args])).toEqual([
      [deps.nodeExecutable, npmCli, "--prefix", plan.packageRoot, "install"],
      [deps.nodeExecutable, npmCli, "--prefix", plan.packageRoot, "run", "build"],
    ]);
  });

  it("does not run a Windows batch shim or pull when npm-cli.js cannot be located", async () => {
    const deps = fixture(localInstall, true, "win32");
    configureLocalCheckout(deps);
    deps.env = { PATH: String.raw`.;C:\tools` };
    deps.exists.mockImplementation((path) => path.endsWith("npm.cmd"));
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("npm-cli.js");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it.each([
    ["partial", "missing or incomplete"],
    ["mismatched", "do not match"],
    ["unmanaged", "not managed"],
  ])("refuses %s Windows service registrations before mutation", async (state, reason) => {
    const deps = fixture(piInstall, true, "win32");
    const plan = { packageRoot: piInstall.path ?? "", environment: {} };
    if (state === "unmanaged") deps.readWindowsServices.mockImplementation(() => { throw new Error("not managed by PI WEB"); });
    else if (state === "partial") deps.readWindowsServices.mockReturnValue([{ id: "sessiond", plan }]);
    else deps.readWindowsServices.mockReturnValue([{ id: "sessiond", plan }, { id: "web", plan: { ...plan, packageRoot: "/another/pi-web" } }]);

    await expect(runPiWebUpdate([], deps)).rejects.toThrow(reason);
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
  });

  it.each([globalInstall, piInstall])("hands off nested macOS update to a one-shot launchd agent ($kind)", async (installation) => {
    const deps = fixture(installation);
    deps.platform = "darwin";
    deps.env = {
      ...deps.env,
      PI_WEB_SESSION: "1",
      PI_WEB_CONFIG: "relative/config.json",
      PI_WEB_DATA_DIR: "/data/custom",
      HOME: "/home/test",
      SECRET_TOKEN: "do not forward",
    };

    await runPiWebUpdate(["--yes"], deps);

    const handoffPath = join("/home/test", ".pi-web", "update-handoffs", "com.pi-web.update-unique-id.plist");
    expect(deps.run).toHaveBeenCalledWith({
      executable: "launchctl",
      args: ["bootstrap", "gui/501", handoffPath],
      env: {
        PATH: "/tools/bin",
        PI_WEB_CONFIG: "relative/config.json",
        PI_WEB_DATA_DIR: "/data/custom",
        HOME: "/home/test",
      },
    });
    expect(deps.writeFile).toHaveBeenCalledWith(handoffPath, expect.stringContaining("<key>RunAtLoad</key>"));
    const plist = deps.writeFile.mock.calls[0]?.[1] ?? "";
    expect(plist).toContain(`<string>${deps.nodeExecutable}</string>`);
    expect(plist).toContain(`<string>${join(installation.path ?? "", "dist", "cli.js")}</string>`);
    expect(plist).toContain("<string>update</string>");
    expect(plist).toContain("<string>--yes</string>");
    expect(plist).toContain("<key>KeepAlive</key>\n  <false/>");
    expect(plist).not.toContain("PI_WEB_SESSION");
    expect(plist).not.toContain("SECRET_TOKEN");
    expect(deps.removeFile).toHaveBeenCalledWith(handoffPath);
    expect(deps.run).toHaveBeenCalledOnce();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining("completion is not verified"));
  });

  it("does not create a macOS handoff when confirmation is declined", async () => {
    const deps = fixture(piInstall);
    deps.platform = "darwin";
    deps.env = { ...deps.env, PI_WEB_SESSION: "1" };
    deps.confirm.mockResolvedValue(false);

    await runPiWebUpdate([], deps);

    expect(deps.mkdir).not.toHaveBeenCalled();
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith("Update cancelled. Nothing changed.");
  });

  it("refuses a nested macOS handoff when launchd rejects the bootstrap", async () => {
    const deps = fixture(piInstall);
    deps.platform = "darwin";
    deps.env = { ...deps.env, PI_WEB_SESSION: "1" };
    deps.run.mockRejectedValue(new Error("bootstrap failed"));

    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("Cannot safely dispatch a detached launchd update");
    expect(deps.writeFile).toHaveBeenCalledOnce();
    expect(deps.removeFile).toHaveBeenCalledWith(expect.stringContaining("update-handoffs"));
    expect(deps.run).toHaveBeenCalledOnce();
  });

  it.each([globalInstall, piInstall])("dispatches nested Linux restart only after successful installation ($kind)", async (installation) => {
    const deps = fixture(installation);
    deps.env = { ...deps.env, ...{ PI_WEB_SESSION: "1", PI_WEB_CONFIG: "relative/config.json", PI_WEB_DATA_DIR: "/data/custom", PI_WEB_SESSIOND_SOCKET: "/custom.sock", HOME: "/home/test", XDG_RUNTIME_DIR: "/run/user/500", SECRET_TOKEN: "do not forward" } };
    await runPiWebUpdate([], deps);
    const probe = deps.capture.mock.calls.find(([command]) => command.executable === "systemd-run")?.[0];
    expect(probe?.args).toEqual(expect.arrayContaining(["--user", "--collect", "--wait", "--unit=pi-web-update-restart-unique-id-preflight", "--eval", "process.exit(0)"]));
    expect(deps.capture.mock.invocationCallOrder.at(-1)).toBeLessThan(deps.run.mock.invocationCallOrder[0] ?? 0);
    const restart = deps.run.mock.calls[1]?.[0];
    expect(restart?.executable).toBe("systemd-run");
    expect(restart?.args).toEqual(expect.arrayContaining(["--user", "--collect", "--expand-environment=no", "--working-directory=/project with spaces", "--setenv=PI_WEB_CONFIG", "--setenv=PI_WEB_DATA_DIR", "--setenv=PI_WEB_SESSIOND_SOCKET", "--setenv=HOME", "--setenv=XDG_RUNTIME_DIR", "--unit=pi-web-update-restart-unique-id"]));
    expect(restart?.env).toEqual(deps.env);
    expect(restart?.args.slice(-4)).toEqual(["--", "/tools/node", join(installation.path ?? "", "dist", "cli.js"), "restart"]);
    expect(restart?.args).not.toContain("--wait");
    expect(restart?.args).not.toContain("--scope");
    expect(restart?.args).not.toContain("--setenv=SECRET_TOKEN");
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining("not verified complete"));
    const planIndex = deps.log.mock.calls.findIndex(([line]) => String(line).startsWith("Install:"));
    expect(deps.log.mock.invocationCallOrder[planIndex]).toBeLessThan(deps.confirm.mock.invocationCallOrder[0] ?? 0);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(installation.path ?? ""));
  });

  it("refuses before installation when detached dispatch preflight fails", async () => {
    const deps = fixture(piInstall);
    deps.env = { ...deps.env, ...{ PI_WEB_SESSION: "1" } };
    deps.capture.mockImplementation((command) => command.executable === "systemd-run" ? Promise.reject(new Error("no user bus")) : Promise.resolve("loaded"));
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("nothing changed");
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it.each(["missing", "partial", "not-loaded"])("refuses native update with %s services before mutation", async (state) => {
    const deps = fixture(piInstall);
    if (state === "not-loaded") deps.capture.mockResolvedValue("not-found");
    else deps.exists.mockImplementation((path) => state === "partial" && path.includes("sessiond"));
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("nothing changed");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("never dispatches nested restart after install failure", async () => {
    const deps = fixture(globalInstall);
    deps.env = { ...deps.env, ...{ PI_WEB_SESSION: "1" } };
    deps.run.mockRejectedValueOnce(new Error("install failed"));
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("install failed");
    expect(deps.run).toHaveBeenCalledOnce();
    expect(deps.run.mock.calls[0]?.[0].executable).toBe("npm");
  });

  it("reports dispatch failure after install without claiming restart success", async () => {
    const deps = fixture(piInstall);
    deps.env = { ...deps.env, ...{ PI_WEB_SESSION: "1" } };
    deps.run.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("dispatch failed"));
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("dispatch failed");
    expect(deps.log).not.toHaveBeenCalledWith(expect.stringContaining("Restart dispatched"));
  });

  it("cancels nested update after preflight without installing or dispatching restart", async () => {
    const deps = fixture(piInstall);
    deps.env = { ...deps.env, ...{ PI_WEB_SESSION: "1" } };
    deps.confirm.mockResolvedValue(false);
    await runPiWebUpdate([], deps);
    expect(deps.capture).toHaveBeenCalledWith(expect.objectContaining({ executable: "systemd-run" }));
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("pins global npm to the detected installation and restarts that CLI only afterwards", async () => {
    const deps = fixture(globalInstall);
    await runPiWebUpdate(["--yes"], deps);
    const npmPrefix = basename(dirname(globalInstall.npmRoot ?? "")) === "lib" ? dirname(dirname(globalInstall.npmRoot ?? "")) : dirname(globalInstall.npmRoot ?? "");
    expect(deps.capture).toHaveBeenCalledWith({ executable: "npm", args: ["root", "--global", "--prefix", npmPrefix], env: deps.env });
    expect(deps.capture).toHaveBeenCalledWith({ executable: "npm", args: ["view", "--global", "--prefix", resolve(npmPrefix), "@jmfederico/pi-web@latest", "version", "--json"], env: deps.env });
    expect(deps.run.mock.calls.map(([command]) => [command.executable, command.args])).toEqual([
      ["npm", ["install", "--global", "--prefix", resolve(npmPrefix), "@jmfederico/pi-web@1.202610.3", "--allow-scripts=node-pty"]],
      ["/tools/node", [join("/opt/node/lib/node_modules/@jmfederico/pi-web", "dist", "cli.js"), "restart"]],
    ]);
  });

  it.each([[], ["--yes"]])("skips an already-current npm installation without confirmation or service effects (%j)", async (...args) => {
    const deps = fixture(globalInstall, false);
    deps.env = { ...deps.env, PI_WEB_SESSION: "1" };
    deps.readFile.mockResolvedValue(JSON.stringify({ version: "1.202610.3" }));
    deps.exists.mockReturnValue(false);

    await runPiWebUpdate(args, deps);

    expect(deps.readFile).toHaveBeenCalledWith(join(globalInstall.path ?? "", "package.json"));
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining("already up to date (1.202610.3)"));
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.exists).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.capture.mock.calls.every(([command]) => command.executable === "npm")).toBe(true);
  });

  it.each([["--force", "--yes"], ["--yes", "--force"]])("reinstalls the current npm version with force (%j)", async (...args) => {
    const deps = fixture(globalInstall, false);
    deps.readFile.mockResolvedValue(JSON.stringify({ version: "1.202610.3" }));

    await runPiWebUpdate(args, deps);

    expect(deps.run.mock.calls[0]?.[0].args).toContain("@jmfederico/pi-web@1.202610.3");
    expect(deps.run.mock.calls[1]?.[0].args).toContain("restart");
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it("still requires consent for a forced reinstall", async () => {
    const deps = fixture(globalInstall, false);
    await expect(runPiWebUpdate(["--force"], deps)).rejects.toThrow("explicit --yes");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("preserves force in the detached macOS updater", async () => {
    const deps = fixture(globalInstall, true, "darwin");
    deps.env = { ...deps.env, PI_WEB_SESSION: "1" };
    deps.readFile.mockResolvedValue(JSON.stringify({ version: "1.202610.3" }));

    await runPiWebUpdate(["--yes", "--force"], deps);

    expect(deps.writeFile.mock.calls[0]?.[1]).toContain("<string>--force</string>");
    expect(deps.run.mock.calls[0]?.[0].executable).toBe("launchctl");
  });

  it.each(["", "null", "{}", '"not-a-version"', '["1.202610.3"]'])("fails closed on an invalid registry version %j", async (response) => {
    const deps = fixture(globalInstall);
    deps.capture.mockImplementation((command) => Promise.resolve(command.args.includes("view") ? response : "/opt/node/lib/node_modules"));

    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("Cannot determine the latest");
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("does not install or restart when the registry lookup fails", async () => {
    const deps = fixture(globalInstall);
    deps.capture.mockImplementation((command) => command.args.includes("view") ? Promise.reject(new Error("registry offline")) : Promise.resolve("/opt/node/lib/node_modules"));

    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("Cannot determine the latest");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it.each(["null", "{}", '{"version":123}'])("refuses an installed manifest without a version (%s)", async (manifest) => {
    const deps = fixture(globalInstall);
    deps.readFile.mockResolvedValue(manifest);

    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("Cannot determine the installed");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("does not guess the installed version when its manifest cannot be read", async () => {
    const deps = fixture(globalInstall);
    deps.readFile.mockRejectedValue(new Error("manifest unreadable"));

    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("manifest unreadable");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("refuses a changed npm root rather than updating another global installation", async () => {
    const deps = fixture(globalInstall);
    deps.capture.mockResolvedValue("/other/node_modules");
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("does not match");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("refuses a package nested inside a global package", async () => {
    const deps = fixture({ ...globalInstall, path: join(globalInstall.path ?? "", "nested") });
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("does not match");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("updates the explicit Pi package with this installation's Pi, active profile, and project scope disabled", async () => {
    const deps = fixture(piInstall);
    await runPiWebUpdate(["--yes"], deps);
    expect(deps.detectInstallation).toHaveBeenCalledWith("/profiles/active agent");
    expect(deps.run.mock.calls[0]).toEqual([{
      executable: "/tools/node", args: ["/owned/pi/dist/cli.js", "update", "--no-approve", "--extension", "npm:@jmfederico/pi-web"],
      env: { PATH: "/tools/bin", PI_CODING_AGENT_DIR: "/profiles/active agent" },
    }]);
    expect(deps.run.mock.calls[1]?.[0].args).toEqual([join(piInstall.path ?? "", "dist", "cli.js"), "restart"]);
  });

  it.each([{ scope: "project" as const }, { source: "/local/checkout" }, { source: "" }])("refuses unsafe Pi package metadata %j", async (override) => {
    const deps = fixture({ ...piInstall, ...override });
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("Only user-scope remote Pi packages");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it.each([globalInstall, piInstall])("never restarts after an install failure ($kind)", async (installation) => {
    const deps = fixture(installation);
    deps.run.mockRejectedValueOnce(new Error("install failed"));
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("install failed");
    expect(deps.run).toHaveBeenCalledOnce();
  });

  it("does not silently succeed when restart fails", async () => {
    const deps = fixture(piInstall);
    deps.run.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("restart failed"));
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("restart failed");
  });

  it("fails closed if the active profile cannot be resolved", async () => {
    const deps = fixture(piInstall);
    deps.getActiveAgentProfile.mockResolvedValue({ status: "invalid", error: "invalid active profile" });
    await expect(runPiWebUpdate(["--yes"], deps)).rejects.toThrow("invalid active profile");
    expect(deps.detectInstallation).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
  });
});
