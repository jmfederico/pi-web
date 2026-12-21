import { afterEach, describe, expect, it, vi } from "vitest";
import { configApi, piPackagesApi, pluginsApi, type PiPackageMutationResponse, type PiPackageUpdatesResponse } from "../api";
import { SettingsDialog } from "./SettingsDialog";
import { callDialogPromise, callDialogUpdated, configResponse, deferred, getDialogProperty, packageInfo, packageMutationResponse, pluginInfo, pluginsResponse, remoteMachine, secondRemoteMachine } from "./SettingsDialog.testSupport";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("settings-dialog Pi package orchestration", () => {
  it("loads package data from the selected machine and ignores stale target responses", async () => {
    const remotePackages = { packages: [packageInfo("npm:@acme/tools")] };
    const staleLoad = deferred<typeof remotePackages>();
    const packagesSpy = vi.spyOn(piPackagesApi, "packages").mockReturnValue(staleLoad.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    const loadPromise = callDialogPromise(dialog, "loadPackagesForTarget");
    expect(packagesSpy.mock.calls).toEqual([["remote-a"]]);
    expect(getDialogProperty(dialog, "packageLoading")).toBe(true);

    dialog.machine = secondRemoteMachine;
    callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
    staleLoad.resolve(remotePackages);
    await loadPromise;

    expect(getDialogProperty(dialog, "packagesResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "packageError")).toBe("");
    expect(getDialogProperty(dialog, "packageMessage")).toBe("");
    expect(getDialogProperty(dialog, "packageLoading")).toBe(false);
  });

  it("checks only on request and does not apply an old machine’s result after changing targets", async () => {
    const pending = deferred<PiPackageUpdatesResponse>();
    const check = vi.spyOn(piPackagesApi, "checkUpdates").mockReturnValueOnce(pending.promise);
    vi.spyOn(piPackagesApi, "packages").mockResolvedValue({ packages: [packageInfo("npm:@acme/tools")] });
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    await callDialogPromise(dialog, "loadPackagesForTarget");
    expect(check).not.toHaveBeenCalled();

    const result = callDialogPromise(dialog, "checkPiPackageUpdates");
    expect(check).toHaveBeenCalledExactlyOnceWith("remote-a");
    expect(getDialogProperty(dialog, "packageUpdateCheck")).toEqual({ kind: "checking" });
    dialog.machine = secondRemoteMachine;
    callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
    pending.resolve({ updates: [{ source: "npm:@acme/tools", scope: "user" }] });
    await result;
    expect(getDialogProperty(dialog, "packageUpdateCheck")).toBeUndefined();
  });

  it("runs remote package mutations against the selected machine without refreshing gateway plugins", async () => {
    const installedPackages = [packageInfo("npm:@acme/new-tools")];
    const install = deferred<PiPackageMutationResponse>();
    const installSpy = vi.spyOn(piPackagesApi, "install").mockReturnValue(install.promise);
    const refreshedPlugins = pluginsResponse([{ ...pluginInfo("new-tools", true), source: "npm:@acme/new-tools", scope: "user" }]);
    const pluginsSpy = vi.spyOn(pluginsApi, "plugins").mockResolvedValue(refreshedPlugins);
    vi.spyOn(configApi, "config").mockResolvedValue(configResponse({}));
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    const installPromise = callDialogPromise(dialog, "installPiPackage", "npm:@acme/new-tools");

    expect(installSpy.mock.calls).toEqual([["npm:@acme/new-tools", "remote-a"]]);
    expect(getDialogProperty(dialog, "saving")).toBe(true);
    expect(getDialogProperty(dialog, "packageOperation")).toEqual({ kind: "install", source: "npm:@acme/new-tools" });

    install.resolve(packageMutationResponse("install", installedPackages, "npm:@acme/new-tools"));
    await installPromise;

    expect(pluginsSpy.mock.calls).toEqual([["remote-a"]]);
    expect(getDialogProperty(dialog, "selectedPluginsResponse")).toBe(refreshedPlugins);
    expect(getDialogProperty(dialog, "packagesResponse")).toEqual({ packages: installedPackages });
    expect(getDialogProperty(dialog, "packageMessage")).toContain("Pi package installed on Lab Mac");
    expect(getDialogProperty(dialog, "packageMessage")).toContain("each idle PI WEB session on Lab Mac");
    expect(getDialogProperty(dialog, "packageError")).toBe("");
    expect(getDialogProperty(dialog, "packageOperation")).toBeUndefined();
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("refreshes plugins without treating a completed update request as a verified result", async () => {
    const updatedPackages = [packageInfo("npm:@acme/tools")];
    const refreshedPlugins = pluginsResponse([pluginInfo("browser-helper", true)]);
    const updateSpy = vi.spyOn(piPackagesApi, "update").mockResolvedValue(packageMutationResponse("update", updatedPackages));
    const pluginsSpy = vi.spyOn(pluginsApi, "plugins").mockResolvedValue(refreshedPlugins);
    vi.spyOn(configApi, "config").mockResolvedValue(configResponse({}));
    vi.spyOn(piPackagesApi, "packages").mockResolvedValue({ packages: updatedPackages });
    const check = vi.spyOn(piPackagesApi, "checkUpdates").mockResolvedValue({ updates: [{ source: "npm:@acme/tools", scope: "user" }] });
    const dialog = new SettingsDialog();
    await callDialogPromise(dialog, "loadPackagesForTarget");
    await callDialogPromise(dialog, "checkPiPackageUpdates");
    expect(getDialogProperty(dialog, "packageUpdateCheck")).toMatchObject({ kind: "checked" });

    await callDialogPromise(dialog, "updatePiPackage", "npm:@acme/tools");

    expect(check).toHaveBeenCalledOnce();
    expect(getDialogProperty(dialog, "packageUpdateCheck")).toBeUndefined();
    expect(getDialogProperty(dialog, "packageMessage")).toContain("Check for updates again to verify the result.");

    expect(updateSpy.mock.calls).toEqual([["npm:@acme/tools", "local"]]);
    expect(pluginsSpy.mock.calls).toEqual([["local"]]);
    expect(getDialogProperty(dialog, "packagesResponse")).toEqual({ packages: updatedPackages });
    expect(getDialogProperty(dialog, "selectedPluginsResponse")).toBe(refreshedPlugins);
    expect(getDialogProperty(dialog, "packageMessage")).toContain("Reload this browser tab for PI WEB browser plugin changes");
    expect(getDialogProperty(dialog, "packageError")).toBe("");
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });
});
