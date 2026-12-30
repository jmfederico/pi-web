// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { machineScopedManifestPluginId } from "../../../shared/machinePluginIds";
import { readSidebarPanelPreference, sidebarPanelsInPreferenceOrder } from "./sidebarPanelPreference";

const storageKey = "pi-web.sidebar-panel";
const standard = "standard-sidebar:standard";
const tree = "project-tree:tree";
const remoteStandard = machineScopedManifestPluginId("remote", "standard-sidebar") + ":standard";

const order = (ids: string[], preference?: string) => sidebarPanelsInPreferenceOrder(ids.map((id) => ({ id })), "remote", preference).map(({ id }) => id);

afterEach(() => { localStorage.clear(); });

it.each(["core:sidebar.standard", "pi-web.standard-sidebar:sidebar.standard"])("reads legacy preference %s without rewriting it", (legacy) => {
  localStorage.setItem(storageKey, legacy);
  expect(readSidebarPanelPreference()).toBe(standard);
  expect(localStorage.getItem(storageKey)).toBe(legacy);
});

it("uses an available preference before Standard, and retains other panels as fallbacks", () => {
  expect(order([tree, standard, remoteStandard])).toEqual([standard, remoteStandard, tree]);
  expect(order([standard, tree], tree)).toEqual([tree, standard]);
  expect(order([tree, remoteStandard], standard)).toEqual([remoteStandard, tree]);
  expect(order([tree], standard)).toEqual([tree]);
});
