/// <reference types="vite/client" />
import { html, svg } from "lit";
import { describe, expect, it, vi } from "vitest";
import { machineHelpers } from "../../test-fixtures/pluginHelpers";
import { createCallbackHelpers } from "../../src/client/src/plugins/callbackHelpers";
import plugin from "./pi-web-plugin.js";
import { LocalizationService } from "../../src/client/src/localization/service.js";
import { createPluginLocalization } from "../../src/client/src/plugins/localization.js";

describe("Updates plugin actions", () => {
  it("keeps contribution labels live across language changes", async () => {
    const service = new LocalizationService({ development: true, preferences: { language: "en", formatLocale: "en-US" } });
    const contributions = plugin.activate({ ...activationContext(), localization: createPluginLocalization(service, "updates", "updates", new AbortController().signal) }).contributions;
    const action = contributions.actions[0];
    const panel = contributions.applicationPanels[0];
    if (action === undefined || panel === undefined) throw new Error("Missing Updates contributions");
    expect(panel.title).toBe("Updates");
    await service.setPreferences({ language: "en-XA", formatLocale: "en-US" });
    expect(panel.title).not.toBe("Updates");
    expect(action.title).not.toBe("Check for PI WEB Updates");
    expect(action.group).toBe(panel.title);
  });
  it("forces an update check through the host runtime context", async () => {
    const action = plugin.activate(activationContext()).contributions.actions.find((candidate) => candidate.id === "check");
    if (action === undefined) throw new Error("Expected update check action");
    const checkForPiWebUpdates = vi.fn(() => Promise.resolve());
    const base = machineHelpers("updates", { machineId: "local" }, new AbortController().signal);
    const context = { state: {}, helpers: { ...base, selection: { ...base.selection, checkForPiWebUpdates } } };

    expect(action.enabled(context)).toBe(true);
    await action.run(context);

    expect(checkForPiWebUpdates).toHaveBeenCalledOnce();
  });

  it("disables the action without a machine target", () => {
    const action = plugin.activate(activationContext()).contributions.actions.find((candidate) => candidate.id === "check");
    if (action === undefined) throw new Error("Expected update check action");
    const helpers = createCallbackHelpers(undefined, { registrationPluginId: "updates", sourcePluginId: "updates" }, undefined, {}, new AbortController().signal, () => false);
    const context = { state: {}, helpers };

    expect(action.enabled(context)).toBe(false);
  });
});

function activationContext() {
  return {
    localization: createPluginLocalization(new LocalizationService({ preferences: { language: "en", formatLocale: "en-US", timeZone: "UTC" } }), "updates", "updates", new AbortController().signal),
    apiVersion: 6 as const, selection: { getSnapshot: () => ({}), subscribe: () => () => undefined },
    pluginId: "updates",
    runtimePluginId: "updates",
    html,
    svg,
    signal: new AbortController().signal,
    lifetimeSignal: new AbortController().signal,
  };
}
