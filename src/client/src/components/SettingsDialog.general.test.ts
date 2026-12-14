import { afterEach, describe, expect, it, vi } from "vitest";
import { configApi, pluginsApi, type PiWebConfigResponse } from "../api";
import { SettingsDialog, settingsDialogMessages } from "./SettingsDialog";
import { callDialogPromise, callDialogUpdated, configResponse, deferred, getDialogProperty, pluginsResponse, remoteMachine, secondRemoteMachine, setDialogProperty, stubWindowTimers } from "./SettingsDialog.testSupport";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("settings-dialog gateway and machine config targeting", () => {
  it("keeps gateway server config saves on the gateway config endpoint", async () => {
    stubWindowTimers();
    const savedConfig = configResponse({ host: "0.0.0.0", port: 9000, hostAccess: { mode: "any" } });
    const saveSpy = vi.spyOn(configApi, "updateConfig").mockResolvedValue(savedConfig);
    const onConfigSaved = vi.fn();
    const dialog = new SettingsDialog();
    dialog.onConfigSaved = onConfigSaved;
    const onGatewayConfigLoaded = vi.fn();
    dialog.onGatewayConfigLoaded = onGatewayConfigLoaded;

    await callDialogPromise(dialog, "saveConfig", { host: "0.0.0.0", port: 9000, hostAccess: { mode: "any" } });

    expect(saveSpy.mock.calls).toEqual([[{ set: { host: "0.0.0.0", port: 9000, hostAccess: { mode: "any" } }, unset: [] }]]);
    expect(getDialogProperty(dialog, "configResponse")).toBe(savedConfig);
    expect(onGatewayConfigLoaded).toHaveBeenCalledExactlyOnceWith(savedConfig);
    expect(onConfigSaved).toHaveBeenCalledWith({ host: "0.0.0.0", port: 9000, hostAccess: { mode: "any" } });
    expect(getDialogProperty(dialog, "savedMessage")).toBe(settingsDialogMessages.t("gatewaySaved"));
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("saves only quiet mode on the gateway endpoint without reading or replacing unrelated settings", async () => {
    stubWindowTimers();
    const current = configResponse({ host: "127.0.0.1", shortcuts: { "core:view.chat": "mod+1" } });
    const savedConfig = configResponse({ ...current.config, quietMode: true });
    const configSpy = vi.spyOn(configApi, "config").mockResolvedValue(current);
    const saveSpy = vi.spyOn(configApi, "updateConfig").mockResolvedValue(savedConfig);
    const onConfigSaved = vi.fn();
    const dialog = new SettingsDialog();
    dialog.onConfigSaved = onConfigSaved;

    await callDialogPromise(dialog, "saveQuietMode", true);

    expect(configSpy).not.toHaveBeenCalled();
    expect(saveSpy.mock.calls).toEqual([[{ set: { quietMode: true } }]]);
    expect(getDialogProperty(dialog, "configResponse")).toBe(savedConfig);
    expect(onConfigSaved).toHaveBeenCalledWith(savedConfig.effectiveConfig);
    expect(getDialogProperty(dialog, "savedMessage")).toBe(settingsDialogMessages.t("quietSaved", { enabled: "true" }));
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("reports a failed quiet-mode save without claiming it was saved", async () => {
    stubWindowTimers();
    vi.spyOn(configApi, "config").mockResolvedValue(configResponse({ host: "127.0.0.1" }));
    vi.spyOn(configApi, "updateConfig").mockRejectedValue(new Error("Disk is read-only"));
    const dialog = new SettingsDialog();

    await callDialogPromise(dialog, "saveQuietMode", false);

    expect(getDialogProperty(dialog, "error")).toContain("Disk is read-only");
    expect(getDialogProperty(dialog, "savedMessage")).toBe("");
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("combines explicit gateway changes and resets without touching hidden env-controlled overrides", async () => {
    stubWindowTimers();
    const current = { ...configResponse({ host: "hidden", port: 8504, quietMode: true }), enforcedSettings: { "/host": "PI_WEB_HOST" } };
    const save = vi.spyOn(configApi, "updateConfig").mockResolvedValue(configResponse({ host: "hidden", port: 9000 }));
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    setDialogProperty(dialog, "configResponse", current);
    await callDialogPromise(dialog, "saveConfig", { host: "effective-env", port: 9000 }, ["/quietMode", "/host"]);
    expect(save).toHaveBeenCalledExactlyOnceWith({ set: { port: 9000 }, unset: ["/quietMode"] });
  });

  it("loads file access and upload config from the selected machine", async () => {
    const config = configResponse({ pathAccess: { allowedPaths: ["/mnt/share"] }, uploads: { defaultFolder: "manual/uploads" } });
    const configSpy = vi.spyOn(configApi, "config").mockResolvedValue(config);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    await callDialogPromise(dialog, "loadAccessConfigForTarget");

    expect(configSpy.mock.calls).toEqual([["remote-a"]]);
    expect(getDialogProperty(dialog, "accessConfigResponse")).toBe(config);
    expect(getDialogProperty(dialog, "accessError")).toBe("");
    expect(getDialogProperty(dialog, "accessLoading")).toBe(false);
  });

  it("saves selected-machine file access and upload config through the selected-machine endpoint", async () => {
    stubWindowTimers();
    const patch = { pathAccess: { allowedPaths: ["/mnt/share", "~/SDKs"] }, uploads: { defaultFolder: "manual/uploads" } };
    const savedConfig = configResponse(patch);
    const saveSpy = vi.spyOn(configApi, "updateConfig").mockResolvedValue(savedConfig);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    await callDialogPromise(dialog, "saveMachineAccessConfig", patch);

    expect(saveSpy.mock.calls).toEqual([[{ set: patch, unset: [] }, "remote-a"]]);
    expect(getDialogProperty(dialog, "accessConfigResponse")).toBe(savedConfig);
    expect(getDialogProperty(dialog, "configResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "savedMessage")).toBe(settingsDialogMessages.t("machineSaved", { name: remoteMachine.name }));
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("merges local selected-machine access saves into gateway config without dropping gateway-only values", async () => {
    stubWindowTimers();
    const gatewayConfig = configResponse({
      host: "127.0.0.1",
      port: 8504,
      allowedHosts: ["gateway.local"],
      shortcuts: { "core:view.chat": "mod+1" },
      plugins: { info: { enabled: true } },
      spawnSessions: false,
      pathAccess: { allowedPaths: ["/old"] },
      uploads: { defaultFolder: "old/uploads" },
      maxUploadBytes: 1234,
    });
    const patch = { pathAccess: { allowedPaths: ["~/SDKs"] } };
    const savedConfig = configResponse({ pathAccess: { allowedPaths: ["~/SDKs"] }, uploads: {}, maxUploadBytes: 5678 });
    const saveSpy = vi.spyOn(configApi, "updateConfig").mockResolvedValue(savedConfig);
    const onConfigSaved = vi.fn();
    const dialog = new SettingsDialog();
    dialog.onConfigSaved = onConfigSaved;
    setDialogProperty(dialog, "configResponse", gatewayConfig);

    await callDialogPromise(dialog, "saveMachineAccessConfig", patch);

    expect(saveSpy.mock.calls).toEqual([[{ set: patch, unset: [] }, "local"]]);
    expect(getDialogProperty(dialog, "accessConfigResponse")).toBe(savedConfig);
    expect(getDialogProperty(dialog, "configResponse")).toMatchObject({
      config: {
        host: "127.0.0.1",
        port: 8504,
        allowedHosts: ["gateway.local"],
        shortcuts: { "core:view.chat": "mod+1" },
        plugins: { info: { enabled: true } },
        spawnSessions: false,
        pathAccess: { allowedPaths: ["~/SDKs"] },
        uploads: {},
        maxUploadBytes: 5678,
      },
      effectiveConfig: {
        host: "127.0.0.1",
        port: 8504,
        allowedHosts: ["gateway.local"],
        shortcuts: { "core:view.chat": "mod+1" },
        plugins: { info: { enabled: true } },
        spawnSessions: false,
        pathAccess: { allowedPaths: ["~/SDKs"] },
        uploads: {},
        maxUploadBytes: 5678,
      },
    });
    expect(onConfigSaved).toHaveBeenCalledWith({
      host: "127.0.0.1",
      port: 8504,
      allowedHosts: ["gateway.local"],
      shortcuts: { "core:view.chat": "mod+1" },
      plugins: { info: { enabled: true } },
      spawnSessions: false,
      pathAccess: { allowedPaths: ["~/SDKs"] },
      uploads: {},
      maxUploadBytes: 5678,
    });
  });

  it("ignores stale file access load responses after the selected machine changes", async () => {
    const load = deferred<PiWebConfigResponse>();
    vi.spyOn(configApi, "config").mockReturnValue(load.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    const loadPromise = callDialogPromise(dialog, "loadAccessConfigForTarget");
    expect(getDialogProperty(dialog, "accessLoading")).toBe(true);

    dialog.machine = secondRemoteMachine;
    callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
    load.resolve(configResponse({ pathAccess: { allowedPaths: ["/stale"] } }));
    await loadPromise;

    expect(getDialogProperty(dialog, "accessConfigResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "accessError")).toBe("");
    expect(getDialogProperty(dialog, "accessLoading")).toBe(false);
  });

  it("does not install a file settings response after the target has changed", async () => {
    const save = deferred<PiWebConfigResponse>();
    vi.spyOn(configApi, "updateConfig").mockReturnValue(save.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    const savePromise = callDialogPromise(dialog, "saveMachineAccessConfig", { pathAccess: { allowedPaths: ["/mnt/share"] }, uploads: { defaultFolder: "manual" } });
    expect(getDialogProperty(dialog, "saving")).toBe(true);

    dialog.machine = secondRemoteMachine;
    callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
    save.resolve(configResponse({ pathAccess: { allowedPaths: ["/mnt/share"] }, uploads: { defaultFolder: "manual" } }));
    await savePromise;

    expect(getDialogProperty(dialog, "accessConfigResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "savedMessage")).toBe("");
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("keeps a local file settings save in the gateway snapshot after changing targets and rejects older gateway loads", async () => {
    const load = deferred<PiWebConfigResponse>();
    const save = deferred<PiWebConfigResponse>();
    vi.spyOn(configApi, "config").mockReturnValue(load.promise);
    vi.spyOn(pluginsApi, "plugins").mockResolvedValue(pluginsResponse([]));
    vi.spyOn(configApi, "updateConfig").mockReturnValue(save.promise);
    const dialog = new SettingsDialog();
    const onConfigSaved = vi.fn();
    dialog.onConfigSaved = onConfigSaved;
    setDialogProperty(dialog, "configResponse", configResponse({ defaultWorktreeFolder: "/old", host: "gateway.local" }));
    const loading = callDialogPromise(dialog, "loadConfig");
    const saving = callDialogPromise(dialog, "saveMachineAccessConfig", { defaultWorktreeFolder: "/new" });
    dialog.machine = remoteMachine;
    save.resolve(configResponse({ defaultWorktreeFolder: "/new" }));
    await saving;
    load.resolve(configResponse({ defaultWorktreeFolder: "/old" }));
    await loading;
    expect(getDialogProperty(dialog, "configResponse")).toMatchObject({ config: { defaultWorktreeFolder: "/new", host: "gateway.local" } });
    expect(onConfigSaved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ defaultWorktreeFolder: "/new" }));
    expect(getDialogProperty(dialog, "accessConfigResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "savedMessage")).toBe("");
  });

  it("does not let an outstanding settings load restore file settings replaced by a save", async () => {
    stubWindowTimers();
    const load = deferred<PiWebConfigResponse>();
    vi.spyOn(configApi, "config").mockReturnValue(load.promise);
    const saved = configResponse({ defaultWorktreeFolder: "/new" });
    vi.spyOn(configApi, "updateConfig").mockResolvedValue(saved);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    const loading = callDialogPromise(dialog, "loadAccessConfigForTarget");
    await callDialogPromise(dialog, "saveMachineAccessConfig", { defaultWorktreeFolder: "/new" });
    load.resolve(configResponse({ defaultWorktreeFolder: "/old" }));
    await loading;
    expect(getDialogProperty(dialog, "accessConfigResponse")).toBe(saved);
    expect(getDialogProperty(dialog, "accessLoading")).toBe(false);
  });

  it("shows selected-machine file access errors with the selected target name", async () => {
    vi.spyOn(configApi, "config").mockRejectedValue(new Error("Remote machine unavailable"));
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    await callDialogPromise(dialog, "loadAccessConfigForTarget");

    expect(getDialogProperty(dialog, "accessError")).toContain(remoteMachine.name);
    expect(getDialogProperty(dialog, "accessError")).toContain("Remote machine unavailable");
    expect(getDialogProperty(dialog, "accessLoading")).toBe(false);
  });
});
