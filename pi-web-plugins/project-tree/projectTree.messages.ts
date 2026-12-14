import type { PluginLocalization } from "@jmfederico/pi-web/plugin-api";

export function projectTreeMessages(localization: PluginLocalization) {
  const { message } = localization;
  return localization.registerMessages("navigation", {
    projectTree: message("Project Tree", "Sidebar panel picker option"),
    projects: message("Projects", "Project Tree navigation heading"),
    refresh: message("Refresh tree", "Refresh visible branches"),
    retry: message("Retry", "Load branch again"),
    loading: message("Loading…", "Loading projects, workspaces, or sessions"),
    loadFailed: message<{ error: string }>("Couldn’t load this list. {error}", "Catalog read error; error is the reason"),
    noProjects: message("No projects on this machine.", "Empty project list"),
    noWorkspaces: message("No workspaces in this project.", "Empty workspace list"),
    noSessions: message("No current sessions.", "Empty current session list"),
    noArchivedSessions: message("No archived sessions.", "Empty archived session list"),
    showWorkspaceSessions: message<{ workspace: string }>("Show sessions for {workspace}", "Expand a workspace branch"),
    hideWorkspaceSessions: message<{ workspace: string }>("Hide sessions for {workspace}", "Collapse a workspace branch"),
    startSession: message<{ workspace: string }>("Start a session in {workspace}", "Start a new session from the workspace row"),
    rowActions: message<{ name: string }>("Actions for {name}", "Open the actions dropdown for a project, workspace, or session"),
    workspaceActions: message<{ workspace: string }>("Session controls for {workspace}", "Controls on an expanded workspace row"),
    archivedSessions: message("Archived sessions", "Toggle and heading for the workspace archive"),
    selectSessions: message("Select sessions", "Toggle workspace selection mode"),
    selectSession: message<{ session: string }>("Select {session}", "Checkbox label; session is the session name"),
    selected: message<{ count: number }>("{count, number} selected", "Number of checked sessions"),
    done: message("Done", "Exit session selection mode"),
    archive: message("Archive", "Archive the checked sessions"),
    restore: message("Restore", "Restore the checked sessions"),
    saving: message("Updating sessions…", "Batch archive or restore in progress"),
    archived: message<{ count: number }>("Archived: {count, number}", "Number of sessions successfully archived"),
    restored: message<{ count: number }>("Restored: {count, number}", "Number of sessions successfully restored"),
    failed: message<{ count: number; error: string }>("Couldn’t update {count, plural, one {# session} other {# sessions}}. {error}", "Number of sessions not updated and the first failure reason"),
    openFailed: message<{ error: string }>("Couldn’t open the session. {error}", "Host navigation error"),
    openWorkspaceFailed: message<{ error: string }>("Couldn’t open the workspace. {error}", "Workspace navigation error"),
    startFailed: message<{ error: string }>("Couldn’t start a session. {error}", "Session start action error"),
    changed: message("Some sessions changed. Check the list and try again.", "A checked session no longer supports the action"),
    untitled: message("Untitled session", "Fallback for a saved session without a name"),
    running: message("Session active", "Active session icon"),
    sending: message("Sending prompt", "Session icon while sending a prompt"),
    needsInput: message("Needs input", "Session icon when waiting for input"),
    unread: message("Unread session activity", "Session icon when there is unread activity"),
    pinned: message("Pinned", "Pinned session icon"),
    pinSession: message<{ session: string }>("Pin {session}", "Session pin toggle label; session is the session name"),
    unpinSession: message<{ session: string }>("Unpin {session}", "Tooltip for a pressed session pin toggle"),
    pinFailed: message<{ error: string }>("Couldn’t pin the session. {error}", "Session pin error"),
    unpinFailed: message<{ error: string }>("Couldn’t unpin the session. {error}", "Session unpin error"),
  });
}

export type ProjectTreeMessages = ReturnType<typeof projectTreeMessages>;
