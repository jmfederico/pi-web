import { describe, expect, it } from "vitest";
import { parsePiWebComponentStatus, parsePiWebInstallationInfo, parsePiWebRuntimeComponent, parsePiWebRuntimeResponse, parsePiWebVersionResponse } from "./piWebStatusParsing";

describe("PI WEB status parsing", () => {
  it("preserves optional engine facts and accepts legacy or malformed optional metadata", () => {
    const legacy = { component: "sessiond", label: "Session daemon", available: true, stale: false, capabilities: [] };
    for (const parse of [parsePiWebComponentStatus, parsePiWebRuntimeComponent]) {
      expect(parse(legacy)).not.toHaveProperty("runtime");
      expect(parse({ ...legacy, runtime: { name: "bun", version: "1.3.0" } })?.runtime)
        .toEqual({ name: "bun", version: "1.3.0" });
      const malformed = parse({ ...legacy, runtime: { name: "future", version: false } });
      expect(malformed).toBeDefined();
      expect(malformed).not.toHaveProperty("runtime");
    }
  });

  it("preserves supported capabilities and filters obsolete or unknown capabilities", () => {
    expect(parsePiWebRuntimeResponse({
      packageName: "@jmfederico/pi-web",
      generatedAt: "now",
      components: {
        web: { component: "web", label: "Web/UI", runtimeVersion: "1.0.0", available: true, capabilities: ["plugins.lifecycle", "piPackages.manage", "future.capability"] },
        sessiond: { component: "sessiond", label: "Session daemon", runtimeVersion: "1.0.0", available: true, capabilities: ["future.sessiondCapability"] },
      },
      capabilities: ["plugins.lifecycle", "piPackages.manage", "future.capability"],
    })).toMatchObject({
      components: {
        web: { capabilities: ["plugins.lifecycle"] },
        sessiond: { capabilities: [] },
      },
      capabilities: ["plugins.lifecycle"],
    });
  });

  it("only forwards declared boolean reports from the session daemon", () => {
    const daemon = { component: "sessiond", label: "Daemon", available: true, capabilities: [] };
    const settings = {
      extensionDisplay: { value: false, enforced: true, extra: "private" },
      askUser: { value: true, enforced: false },
      agent: { dir: "/private" },
    };
    expect(parsePiWebRuntimeComponent({ ...daemon, settings })?.settings).toEqual({
      extensionDisplay: { value: false, enforced: true },
    });
    expect(parsePiWebRuntimeComponent({ ...daemon, component: "web", settings })).not.toHaveProperty("settings");
    for (const extensionDisplay of [{ value: true }, { value: "false", enforced: true }, { value: false, enforced: 1 }]) {
      const parsed = parsePiWebRuntimeComponent({ ...daemon, settings: { extensionDisplay } });
      expect(parsed).toEqual(daemon);
    }
  });

  it("rejects runtime responses with malformed component capability arrays", () => {
    expect(parsePiWebRuntimeResponse({
      packageName: "@jmfederico/pi-web",
      generatedAt: "now",
      components: {
        web: { component: "web", label: "Web/UI", available: true, capabilities: ["piPackages.manage", 1] },
        sessiond: { component: "sessiond", label: "Session daemon", available: true, capabilities: [] },
      },
      capabilities: ["piPackages.manage"],
    })).toBeUndefined();
  });

  it("parses and freezes a session daemon active agent profile", () => {
    const parsed = parsePiWebRuntimeResponse({
      packageName: "@jmfederico/pi-web",
      generatedAt: "now",
      components: {
        web: { component: "web", label: "Web/UI", available: true, capabilities: [] },
        sessiond: {
          component: "sessiond",
          label: "Session daemon",
          available: true,
          capabilities: [],
          activeAgentProfile: {
            schemaVersion: 2,
            dir: "/opt/pi/state",
          },
        },
      },
      capabilities: [],
    });

    expect(parsed?.components.sessiond.activeAgentProfile).toEqual({ schemaVersion: 2, dir: "/opt/pi/state" });
    expect(Object.isFrozen(parsed?.components.sessiond.activeAgentProfile)).toBe(true);
  });

  it("rejects malformed, secret-bearing, or web-owned active profile descriptors", () => {
    const profile = {
      schemaVersion: 2,
      dir: "/opt/pi/state",
    };
    const responseFor = (webProfile: unknown, sessiondProfile: unknown) => ({
      packageName: "@jmfederico/pi-web",
      generatedAt: "now",
      components: {
        web: { component: "web", label: "Web/UI", available: true, capabilities: [], ...(webProfile === undefined ? {} : { activeAgentProfile: webProfile }) },
        sessiond: { component: "sessiond", label: "Session daemon", available: true, capabilities: [], ...(sessiondProfile === undefined ? {} : { activeAgentProfile: sessiondProfile }) },
      },
      capabilities: [],
    });

    expect(parsePiWebRuntimeResponse(responseFor(undefined, { ...profile, token: "secret" }))).toBeUndefined();
    expect(parsePiWebRuntimeResponse(responseFor(undefined, { ...profile, dir: "relative/state" }))).toBeUndefined();
    expect(parsePiWebRuntimeResponse(responseFor(undefined, { ...profile, schemaVersion: 1 }))).toBeUndefined();
    expect(parsePiWebRuntimeResponse(responseFor(profile, undefined))).toBeUndefined();
  });

  it("carries per-component deprecated agent input reports through runtime responses", () => {
    const parsed = parsePiWebRuntimeResponse({
      packageName: "@jmfederico/pi-web",
      generatedAt: "now",
      components: {
        web: {
          component: "web",
          label: "Web/UI",
          available: true,
          capabilities: [],
          deprecatedAgentInputs: [
            { source: "environment", name: "PI_WEB_AGENT_DIR", replacement: "PI_CODING_AGENT_DIR" },
            { source: "config", name: "agent.command" },
          ],
        },
        sessiond: {
          component: "sessiond",
          label: "Session daemon",
          available: true,
          capabilities: [],
          deprecatedAgentInputs: [{ source: "environment", name: "PI_WEB_AGENT_SESSION_DIR", replacement: "PI_CODING_AGENT_SESSION_DIR" }],
        },
      },
      capabilities: [],
    });

    expect(parsed?.components.web.deprecatedAgentInputs).toEqual([
      { source: "environment", name: "PI_WEB_AGENT_DIR", replacement: "PI_CODING_AGENT_DIR" },
      { source: "config", name: "agent.command" },
    ]);
    expect(parsed?.components.sessiond.deprecatedAgentInputs).toEqual([
      { source: "environment", name: "PI_WEB_AGENT_SESSION_DIR", replacement: "PI_CODING_AGENT_SESSION_DIR" },
    ]);
  });

  it("drops malformed deprecated-input reports without failing the runtime response", () => {
    const parsed = parsePiWebRuntimeResponse({
      packageName: "@jmfederico/pi-web",
      generatedAt: "now",
      components: {
        web: {
          component: "web",
          label: "Web/UI",
          available: true,
          capabilities: [],
          deprecatedAgentInputs: [
            { source: "environment", name: "PI_WEB_AGENT_DIR", replacement: "PI_CODING_AGENT_DIR" },
            { source: "process", name: "PI_WEB_AGENT_DIR" },
            { source: "config" },
            { source: "config", name: "agent.dir", replacement: 42 },
            "PI_WEB_AGENT_DIR",
          ],
        },
        sessiond: { component: "sessiond", label: "Session daemon", available: true, capabilities: [], deprecatedAgentInputs: "PI_WEB_AGENT_DIR" },
      },
      capabilities: [],
    });

    expect(parsed?.components.web.deprecatedAgentInputs).toEqual([
      { source: "environment", name: "PI_WEB_AGENT_DIR", replacement: "PI_CODING_AGENT_DIR" },
    ]);
    expect(parsed?.components.sessiond).not.toHaveProperty("deprecatedAgentInputs");
  });

  it("carries reported Pi versions through component and runtime parsing", () => {
    expect(parsePiWebComponentStatus({
      component: "web",
      label: "Web/UI",
      runtimeVersion: "1.0.0",
      piVersion: "0.84.1",
      stale: false,
      available: true,
    })).toMatchObject({ runtimeVersion: "1.0.0", piVersion: "0.84.1" });

    expect(parsePiWebComponentStatus({
      component: "web",
      label: "Web/UI",
      stale: false,
      available: true,
    })).not.toHaveProperty("piVersion");

    const runtime = parsePiWebRuntimeResponse({
      packageName: "@jmfederico/pi-web",
      generatedAt: "now",
      components: {
        web: { component: "web", label: "Web/UI", runtimeVersion: "1.0.0", piVersion: "0.84.1", available: true, capabilities: [] },
        sessiond: { component: "sessiond", label: "Session daemon", runtimeVersion: "1.0.0", piVersion: "0.83.0", available: true, capabilities: [] },
      },
      capabilities: [],
    });

    expect(runtime?.components.web.piVersion).toBe("0.84.1");
    expect(runtime?.components.sessiond.piVersion).toBe("0.83.0");
  });

  it("parses Docker installation metadata", () => {
    expect(parsePiWebInstallationInfo({ kind: "docker", path: "/srv/pi-web-docker", dockerMode: "runtime" })).toEqual({
      kind: "docker",
      path: "/srv/pi-web-docker",
      dockerMode: "runtime",
    });
    expect(parsePiWebInstallationInfo({ kind: "docker", path: "/workspace/pi-web", dockerMode: "dev" })).toEqual({
      kind: "docker",
      path: "/workspace/pi-web",
      dockerMode: "dev",
    });
  });

  it("ignores invalid optional Docker modes without rejecting component status", () => {
    expect(parsePiWebComponentStatus({
      component: "web",
      label: "Web/UI",
      runtimeVersion: "1.0.0",
      stale: false,
      available: true,
      installation: { kind: "docker", path: "/workspace/pi-web", dockerMode: "hidden" },
    })?.installation).toEqual({ kind: "docker", path: "/workspace/pi-web" });
  });

  it("parses version responses that include Docker runtime and development components", () => {
    const parsed = parsePiWebVersionResponse({
      packageName: "@jmfederico/pi-web",
      generatedAt: "now",
      components: {
        web: { component: "web", label: "Web/UI", runtimeVersion: "1.0.0", stale: false, available: true, installation: { kind: "docker", path: "/srv/pi-web-docker", dockerMode: "runtime" } },
        sessiond: { component: "sessiond", label: "Session daemon", runtimeVersion: "1.0.0", stale: false, available: true, installation: { kind: "docker", path: "/workspace/pi-web", dockerMode: "dev" } },
      },
    });

    expect(parsed?.components.web.installation).toEqual({ kind: "docker", path: "/srv/pi-web-docker", dockerMode: "runtime" });
    expect(parsed?.components.sessiond.installation).toEqual({ kind: "docker", path: "/workspace/pi-web", dockerMode: "dev" });
  });
});
