import { win32 } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseWindowsServicePlan, windowsBash, windowsServicePlan } from "./windowsPlan.js";
import { windowsProbeOptions, windowsServiceAction, type WindowsService } from "./windowsServices.js";

const input = {
  node: "C:\\Program Files\\nodejs\\node.exe",
  home: "C:\\Users\\a & b",
  packageRoot: "D:\\Pi's apps\\pi-web",
  dataDirectory: "D:\\PI WEB data",
  configPath: "D:\\test $(echo)\\config.json",
  piPackage: "D:\\npm\\node_modules\\@earendil-works\\pi-coding-agent",
  environment: {},
};
const npmCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";

describe("Windows service plan", () => {
  it("keeps paths as data and retains profile and tool overrides without persisting secrets or session identity", () => {
    const plan = windowsServicePlan({ ...input, environment: {
      Path: "C:\\tools", PI_WEB_AGENT_DIR: "C:\\preferred", PI_CODING_AGENT_DIR: "C:\\other",
      pi_coding_agent_session_dir: "D:\\sessions", PI_WEB_PORT: "9100", PI_WEB_SESSION: "1", GITHUB_TOKEN: "private",
    } });
    expect(plan.args).toEqual({
      web: ["D:\\Pi's apps\\pi-web\\dist\\server\\index.js"],
      sessiond: ["D:\\Pi's apps\\pi-web\\dist\\server\\sessiond.js"],
    });
    expect(plan.environment).toMatchObject({
      PI_WEB_CONFIG: input.configPath, PI_WEB_DATA_DIR: input.dataDirectory, PI_WEB_PI_PACKAGE_DIR: input.piPackage,
      PATH: "C:\\tools", PI_CODING_AGENT_DIR: "C:\\preferred", PI_CODING_AGENT_SESSION_DIR: "D:\\sessions", PI_WEB_PORT: "9100",
    });
    expect(plan.environment).not.toHaveProperty("PI_WEB_SESSION");
    expect(plan.environment).not.toHaveProperty("GITHUB_TOKEN");
    expect(plan.environment).not.toHaveProperty("PI_WEB_SESSIOND_PORT");
    const { configEnv } = windowsProbeOptions(plan.environment, "D:\\override.json");
    expect(configEnv["PI_WEB_CONFIG"]).toBe("D:\\override.json");
    expect(plan.environment["PI_WEB_CONFIG"]).toBe(input.configPath);
    expect(parseWindowsServicePlan(JSON.stringify(plan))).toEqual(plan);
    expect(() => parseWindowsServicePlan(JSON.stringify({ ...plan, args: { web: ["cmd.exe"] } }))).toThrow();
  });

  it.each(["PI_WEB_OFFLINE", "PI_OFFLINE", "PI_WEB_SKIP_VERSION_CHECK", "PI_SKIP_VERSION_CHECK"])("rejects explicitly empty %s", (key) => {
    expect(() => windowsServicePlan({ ...input, environment: { [key]: "" } })).toThrow(key);
  });

  it("pins registry overrides before the service changes working directory", () => {
    const plan = windowsServicePlan({ ...input, environment: {
      PI_WEB_PROJECTS_FILE: "state/projects.json", PI_WEB_MACHINES_FILE: "D:\\shared\\machines.json",
    } });
    expect(plan.environment).toMatchObject({
      PI_WEB_PROJECTS_FILE: win32.resolve("state/projects.json"), PI_WEB_MACHINES_FILE: "D:\\shared\\machines.json",
    });
  });

  it("uses npm's own hooks from the checkout for split development services", () => {
    const plan = windowsServicePlan({ ...input, npmCli, environment: { Path: "D:\\tools" } });
    expect(plan.environment).toMatchObject({ PI_WEB_WINDOWS_SERVICE_DEV: "1", PI_WEB_SERVICE_ORIGINAL_PATH: "D:\\tools" });
    expect(plan.workingDirectory).toBe(input.packageRoot);
    expect(plan.args).toEqual({ sessiond: [npmCli, "run", "start:sessiond"], uiDev: [npmCli, "run", "dev:ui"] });
  });

  it("only accepts local pipe names that survive ws+unix URL parsing", () => {
    const plan = (name: string) => windowsServicePlan({ ...input, environment: { PI_WEB_SESSIOND_SOCKET: `\\\\.\\pipe\\${name}` } });
    expect(plan("pi-web.1").environment["PI_WEB_SESSIOND_SOCKET"]).toBe("\\\\.\\pipe\\pi-web.1");
    for (const name of ["", "pi#web", "pi:web", "pi?web", "pi web", "pi\\web"]) expect(() => plan(name)).toThrow();
  });

  it("uses Git Bash instead of the System32 WSL launcher", () => {
    const shell = windowsBash({ PATH: "C:\\Windows\\System32;D:\\Git\\bin", SHELL: "/bin/bash" }, () => true);
    expect(shell).toBe("D:\\Git\\bin\\bash.exe");
  });

  it("uses the same loopback endpoint for the server and daemon, rejecting conflicting or exposed addresses", () => {
    const environment = { PI_WEB_SESSIOND_PORT: "8123" };
    const plan = windowsServicePlan({ ...input, environment });
    expect(windowsProbeOptions(plan.environment).configEnv).toMatchObject({
      PI_WEB_SESSIOND_HOST: "127.0.0.1", PI_WEB_SESSIOND_PORT: "8123", PI_WEB_SESSIOND_URL: "http://127.0.0.1:8123",
    });
    for (const invalid of [{ PI_WEB_SESSIOND_HOST: "0.0.0.0" }, { PI_WEB_SESSIOND_PORT: "70000" }, { PI_WEB_SESSIOND_URL: "http://other" }]) {
      expect(() => windowsServicePlan({ ...input, environment: { ...environment, ...invalid } })).toThrow();
    }
  });
});

function fixture(development = false) {
  const plan = windowsServicePlan(development ? { ...input, npmCli } : input);
  const services: WindowsService[] = [
    { id: "sessiond", state: "Running", automatic: true, plan },
    { id: development ? "uiDev" : "web", state: "Running", automatic: true, plan },
  ];
  return { services, nested: false, control: vi.fn(), ready: vi.fn().mockResolvedValue(true) };
}

describe("Windows service controls", () => {
  it("never disrupts sessiond when the web restart fails its health check", async () => {
    const deps = fixture();
    deps.ready.mockResolvedValue(false);
    await expect(windowsServiceAction("restart", undefined, deps)).rejects.toThrow("web");
    expect(deps.control).toHaveBeenCalledExactlyOnceWith("restart", "web");
  });

  it("starts production daemon first, but waits for a successful dev build before starting development sessiond", async () => {
    const prod = fixture();
    await windowsServiceAction("start", undefined, prod);
    expect(prod.control.mock.calls).toEqual([["start", "sessiond"], ["start", "web"]]);
    const dev = fixture(true);
    dev.ready.mockResolvedValue(false);
    await expect(windowsServiceAction("start", undefined, dev)).rejects.toThrow("uiDev");
    expect(dev.control).toHaveBeenCalledExactlyOnceWith("start", "uiDev");
  });

  it("rejects a nested development restart before stopping either service but permits restarting only the UI", async () => {
    const deps = { ...fixture(true), nested: true };
    await expect(windowsServiceAction("restart", undefined, deps)).rejects.toThrow("outside PI WEB");
    await windowsServiceAction("restart", "web", deps);
    expect(deps.control).toHaveBeenCalledExactlyOnceWith("restart", "uiDev");
  });

  it("delegates a nested daemon restart to SCM, but refuses a nested stop or an incomplete service set", async () => {
    const deps = { ...fixture(), nested: true };
    await windowsServiceAction("restart", "sessiond", deps);
    expect(deps.control).toHaveBeenCalledExactlyOnceWith("requestRestart", "sessiond");
    expect(deps.ready).not.toHaveBeenCalled();
    await expect(windowsServiceAction("stop", undefined, deps)).rejects.toThrow("outside PI WEB");
    deps.services.pop();
    await expect(windowsServiceAction("start", undefined, deps)).rejects.toThrow("incomplete");
    expect(deps.control).toHaveBeenCalledOnce();
  });
});
