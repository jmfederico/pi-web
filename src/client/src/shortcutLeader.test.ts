import { describe, expect, it } from "vitest";
import { COMPOSER_SEND_DESKTOP } from "./composerShortcuts";
import { previewLeaderChange, shortcutLeader } from "./shortcutLeader";
import { applyActiveShortcutPreferences } from "./shortcutPreferences";

function action(id: string, shortcut: string) {
  return { id, title: id, shortcut, run: () => undefined };
}

describe("shortcut leader", () => {
  it("rewrites only the first chord of matching sequences, including custom, aliased and unloaded plugin bindings", () => {
    const actions = [
      action("core:palette", "w w"),
      { ...action("git:open", "alt+g"), shortcutAliases: ["core:git"] },
      action("files:open", "w f"),
      action("plugin:disabled", "w d"),
      action("plugin:plain", "w"),
      action("plugin:modified", "mod+w k"),
    ];
    const current = { "core:git": "W g s", "files:open": "a w", "plugin:disabled": null, "offline:edit": "w e", [COMPOSER_SEND_DESKTOP]: "w" };
    const result = previewLeaderChange(actions, current, "mod+j");
    expect(result.shortcuts).toEqual({
      $leader: "mod+j", "git:open": "mod+j g s", "files:open": "a w",
      "plugin:disabled": null, "offline:edit": "mod+j e", [COMPOSER_SEND_DESKTOP]: "w",
    });
    expect(current["core:git"]).toBe("W g s");
    expect(actions[0]?.shortcut).toBe("w w");
    const second = previewLeaderChange(actions, result.shortcuts, "z");
    expect(second.shortcuts).toMatchObject({ $leader: "z", "git:open": "z g s", "offline:edit": "z e" });
    expect(second.changes).toContainEqual({ id: "core:palette", title: "core:palette", before: "mod+j w", after: "z w" });
  });

  it("keeps custom shortcuts ahead of remapped defaults in preview and after saving", () => {
    const actions = [action("app:projects", "w p"), action("plugin:custom", "x"), action("plugin:fixed", "g f")];
    const result = previewLeaderChange(actions, { "plugin:custom": "g p" }, "g");
    expect(result.shortcuts).toEqual({ $leader: "g", "plugin:custom": "g p" });
    expect(result.resolutions.find((item) => item.action.id === "app:projects")?.shadowedBy?.action.id).toBe("plugin:custom");
    expect(applyActiveShortcutPreferences(actions, result.shortcuts).map((item) => item.shortcut)).toEqual([undefined, "g p", "g f"]);
    expect(previewLeaderChange(actions, result.shortcuts, "z").changes.map((change) => change.id)).not.toContain("plugin:fixed");
  });

  it("uses the leader for new defaults while honoring custom priority and literal overrides", () => {
    const actions = [action("plugin:new", "w k"), action("plugin:custom", "w c"), action("core:z", "w z")];
    const config = { $leader: "g", "core:z": "g k", "plugin:custom": "w q" };
    expect(applyActiveShortcutPreferences(actions, config).map((item) => item.shortcut)).toEqual([undefined, "w q", "g k"]);
    expect(shortcutLeader({ $leader: "bad sequence" })).toBe("w");
  });
});
