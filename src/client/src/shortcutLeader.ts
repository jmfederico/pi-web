import type { AppAction } from "./actions";
import type { PiWebShortcutConfig } from "./api";
import { isComposerShortcut } from "./composerShortcuts";
import { normalizeShortcut, resolveShortcutBindings, shortcutPreferenceForAction } from "./keyboardShortcuts";
import { snapshotDisplayMetadata } from "./plugins/displayMetadata";

// Action IDs are plugin-qualified. This entry records the prefix, not a binding.
export const leaderPreference = "$leader";
export const defaultLeader = "w";

// Like action bindings, absent means default (shown), null means disabled.
export const hintPreferences = { contextualHints: "$contextualHints", shortcutPanel: "$shortcutPanel" } as const;

export function parseLeader(input: string): string | undefined {
  const tokens = normalizeShortcut(input);
  return tokens.length === 1 ? tokens[0] : undefined;
}

export function shortcutLeader(shortcuts: PiWebShortcutConfig | undefined): string {
  return parseLeader(shortcuts?.[leaderPreference] ?? "") ?? defaultLeader;
}

function remap(shortcut: string | undefined, from: string, to: string): string | undefined {
  if (shortcut === undefined) return undefined;
  const tokens = normalizeShortcut(shortcut);
  return tokens.length > 1 && tokens[0] === from ? [to, ...tokens.slice(1)].join(" ") : undefined;
}

// A restored default or newly registered plugin has no persisted override.
export function withShortcutLeader(actions: AppAction[], shortcuts: PiWebShortcutConfig | undefined): AppAction[] {
  const leader = shortcutLeader(shortcuts);
  if (leader === defaultLeader) return actions;
  return actions.map((action) => {
    const shortcut = remap(action.shortcut, defaultLeader, leader);
    return shortcut === undefined ? action : snapshotDisplayMetadata(action, { ...action, shortcut });
  });
}

export function previewLeaderChange(actions: AppAction[], current: PiWebShortcutConfig, next: string) {
  const from = shortcutLeader(current);
  const entries = new Map(Object.entries(current));
  const changes: { id: string; title: string; before: string; after: string }[] = [];
  if (from === next) return { shortcuts: current, changes, resolutions: [] };
  if (next === defaultLeader) entries.delete(leaderPreference);
  else entries.set(leaderPreference, next);

  const known = new Set<string>([leaderPreference]);
  for (const action of actions) {
    known.add(action.id);
    for (const alias of action.shortcutAliases ?? []) known.add(alias);
    const configured = shortcutPreferenceForAction(action, current);
    // Only defaults defined with the built-in leader follow the preference.
    const before = configured === undefined ? remap(action.shortcut, defaultLeader, from) : configured;
    if (before == null || isComposerShortcut(action.id)) continue;
    const after = remap(before, from, next);
    if (after === undefined) continue;
    if (configured !== undefined) {
      for (const alias of action.shortcutAliases ?? []) entries.delete(alias);
      entries.set(action.id, after);
    }
    changes.push({ id: action.id, title: action.title, before, after });
  }
  // Keep saved bindings in sync even when their plugin isn't loaded.
  for (const [id, before] of Object.entries(current)) {
    if (before === null || known.has(id) || isComposerShortcut(id)) continue;
    const after = remap(before, from, next);
    if (after === undefined) continue;
    entries.set(id, after);
    changes.push({ id, title: id, before, after });
  }
  const shortcuts = Object.fromEntries(entries);
  const resolutions = resolveShortcutBindings(withShortcutLeader(actions, shortcuts), shortcuts, { enabledOnly: true });
  return { shortcuts, changes, resolutions };
}
