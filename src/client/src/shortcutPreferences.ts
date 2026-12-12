import { snapshotDisplayMetadata } from "./plugins/displayMetadata";
import { withShortcutLeader } from "./shortcutLeader";
import type { AppAction } from "./actions";
import type { PiWebShortcutConfig } from "./api";
import { resolveShortcutBindings, shortcutPreferenceForAction } from "./keyboardShortcuts";

export function applyShortcutPreferences(actions: AppAction[], shortcuts: PiWebShortcutConfig | undefined): AppAction[] {
  if (shortcuts === undefined) return actions;
  return withShortcutLeader(actions, shortcuts).map((action) => applyShortcutPreference(action, shortcuts));
}

export function applyActiveShortcutPreferences(actions: AppAction[], shortcuts: PiWebShortcutConfig | undefined): AppAction[] {
  const defaults = withShortcutLeader(actions, shortcuts);
  const activeShortcutActionIds = new Set(resolveShortcutBindings(defaults, shortcuts, { enabledOnly: true })
    .filter((binding) => binding.active)
    .map((binding) => binding.action.id));
  return defaults.map((action) => {
    const preferred = shortcuts === undefined ? action : applyShortcutPreference(action, shortcuts);
    return preferred.shortcut !== undefined && !activeShortcutActionIds.has(action.id) ? withoutShortcut(preferred) : preferred;
  });
}

export function applyShortcutPreference(action: AppAction, shortcuts: PiWebShortcutConfig): AppAction {
  const shortcut = shortcutPreferenceForAction(action, shortcuts);
  if (shortcut === undefined) return action;
  if (shortcut === null) return withoutShortcut(action);
  return snapshotDisplayMetadata(action, { ...action, shortcut });
}

function withoutShortcut(action: AppAction): AppAction {
  const copy = snapshotDisplayMetadata(action, { ...action });
  delete copy.shortcut;
  return copy;
}
