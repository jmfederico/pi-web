// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import type { PiPackagesResponse } from "../../api";
import { SettingsPackagesPanel, packagesMessages } from "./SettingsPackagesPanel";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

describe("settings-packages-panel installable known packages", () => {
  it("does not render the known-package section when there are no suggestions", async () => {
    const panel = await mountPanel({ packages: [] });

    expect(panel.shadowRoot?.querySelector(".known-package-card")).toBeNull();
  });

  it("offers a one-click install for a known package that is not currently configured", async () => {
    const onInstallPackage = vi.fn();
    const panel = await mountPanel(
      { packages: [], installableKnownPackages: [{ id: "@jmfederico/pi-relay", label: "Relays", description: "Relay method prompts and skill.", source: "/pi-web/dist/pi-packages/relays" }] },
      { onInstallPackage },
    );

    const section = panel.shadowRoot?.querySelector(".known-package-card");
    expect(section?.textContent).toContain("Relays");
    expect(section?.textContent).toContain(packagesMessages.t("relayDescription"));

    const installButton = knownPackageInstallButton(panel, "Relays");
    expect(onInstallPackage).not.toHaveBeenCalled();
    installButton.click();
    await panel.updateComplete;

    expect(onInstallPackage).toHaveBeenCalledExactlyOnceWith("/pi-web/dist/pi-packages/relays");
  });

  it("disables the known-package install button while any package operation is pending", async () => {
    const panel = await mountPanel(
      { packages: [], installableKnownPackages: [{ id: "@jmfederico/pi-relay", label: "Relays", description: "Relay method prompts and skill.", source: "/pi-web/dist/pi-packages/relays" }] },
    );
    panel.operation = { kind: "update", source: "npm:tools" };
    await panel.updateComplete;

    expect(knownPackageInstallButton(panel, "Relays").disabled).toBe(true);
  });

  it("keeps rows in place through install and removal, then regroups for a new visit or machine", async () => {
    const installed = (name: string) => ({ source: `/installed/${name}`, declaredName: name, scope: "user" as const, filtered: false });
    const available = (name: string) => ({ id: name, label: name, description: name, source: `/shipped/${name}` });
    const panel = await mountPanel({ packages: [installed("a"), installed("b")], installableKnownPackages: [available("c"), available("d")] });
    const rows = [...panel.renderRoot.querySelectorAll("article")];
    expect(rowNames(panel)).toEqual(["a", "b", "c", "d"]);

    // d is installed and a is removed; the server returns them in its own order.
    const changed = { packages: [installed("b"), installed("d")], installableKnownPackages: [available("a"), available("c")] };
    panel.packagesResponse = changed;
    await panel.updateComplete;
    expect(rowNames(panel)).toEqual(["a", "b", "c", "d"]);
    expect([...panel.renderRoot.querySelectorAll("article")]).toEqual(rows);
    expect(knownPackageInstallButton(panel, "a").disabled).toBe(false);

    // A package installed from a source must not push existing rows down.
    panel.packagesResponse = { ...changed, packages: [installed("new"), ...changed.packages] };
    await panel.updateComplete;
    expect(rowNames(panel)).toEqual(["a", "b", "c", "d", "new"]);

    expect(rowNames(await mountPanel(changed))).toEqual(["b", "d", "a", "c"]);

    panel.targetMachine = { id: "other", name: "Other", kind: "remote" };
    panel.packagesResponse = { ...changed };
    await panel.updateComplete;
    expect(rowNames(panel)).toEqual(["b", "d", "a", "c"]);
  });
});

function rowNames(panel: SettingsPackagesPanel): (string | undefined)[] {
  return [...panel.renderRoot.querySelectorAll("summary strong")].map((name) => name.textContent);
}

interface PanelCallbacks {
  onInstallPackage?: (source: string) => void | Promise<void>;
}

async function mountPanel(packagesResponse: PiPackagesResponse, callbacks: PanelCallbacks = {}): Promise<SettingsPackagesPanel> {
  const panel = new SettingsPackagesPanel();
  panel.packagesResponse = packagesResponse;
  Object.assign(panel, callbacks);
  document.body.append(panel);
  await panel.updateComplete;
  return panel;
}

function knownPackageInstallButton(panel: SettingsPackagesPanel, label: string): HTMLButtonElement {
  const button = panel.shadowRoot?.querySelector<HTMLButtonElement>(`button[title="Install ${label}"]`);
  if (button === undefined || button === null) throw new Error(`Install button for ${label} was not rendered`);
  return button;
}
