import type { MessageDefinition, MessageValues, PluginLocalization } from "@jmfederico/pi-web/plugin-api";

function text<Values extends MessageValues = Record<string, never>>(message: string, description: string): MessageDefinition<Values> {
  return { message, description };
}

const definitions = {
  panelTitle: text("Project Tree (beta)", "Sidebar panel picker option"),
  projectTree: text("Project Tree", "Accessible name of the tree"),
  projects: text("Projects", "Project Tree navigation heading"),
  refresh: text("Refresh tree", "Refresh visible branches"),
  retry: text("Retry", "Load branch again"),
  loading: text("Loading…", "Loading projects, workspaces, or sessions"),
  loadFailed: text<{ error: string }>("Couldn’t load this list. {error}", "Catalog read error; error is the reason"),
  noProjects: text("No projects on this machine.", "Empty project list"),
  noWorkspaces: text("No workspaces in this project.", "Empty workspace list"),
  noSessions: text("No current sessions.", "Empty current session list"),
  noArchivedSessions: text("No archived sessions.", "Empty archived session list"),
  mainWorkspace: text("Main workspace", "Description of the house icon on the project's primary workspace"),
  showWorkspaceSessions: text<{ workspace: string }>("Show sessions for {workspace}", "Expand a workspace branch"),
  hideWorkspaceSessions: text<{ workspace: string }>("Hide sessions for {workspace}", "Collapse a workspace branch"),
  startSession: text<{ workspace: string }>("Start a session in {workspace}", "Start a new session from the workspace row"),
  rowActions: text<{ name: string }>("Actions for {name}", "Open the actions dropdown for a project, workspace, or session"),
  workspaceActions: text<{ workspace: string }>("Session controls for {workspace}", "Controls on an expanded workspace row"),
  agentSubsessions: text<{ count: number }>("Agent subsessions ({count, number})", "Toggle directly managed child sessions below this session"),
  archivedSessions: text("Archived sessions", "Toggle and heading for the workspace archive"),
  selectSessions: text("Select sessions", "Toggle workspace selection mode"),
  selectSession: text<{ session: string }>("Select {session}", "Checkbox label; session is the session name"),
  selected: text<{ count: number }>("{count, number} selected", "Number of checked sessions"),
  done: text("Done", "Exit session selection mode"),
  archive: text("Archive", "Archive the checked sessions"),
  restore: text("Restore", "Restore the checked sessions"),
  saving: text("Updating sessions…", "Batch archive or restore in progress"),
  archived: text<{ count: number }>("Archived: {count, number}", "Number of sessions successfully archived"),
  restored: text<{ count: number }>("Restored: {count, number}", "Number of sessions successfully restored"),
  failed: text<{ count: number; error: string }>("Couldn’t update {count, plural, one {# session} other {# sessions}}. {error}", "Number of sessions not updated and the first failure reason"),
  openFailed: text<{ error: string }>("Couldn’t open the session. {error}", "Host navigation error"),
  openWorkspaceFailed: text<{ error: string }>("Couldn’t open the workspace. {error}", "Workspace navigation error"),
  startFailed: text<{ error: string }>("Couldn’t start a session. {error}", "Session start action error"),
  changed: text("Some sessions changed. Check the list and try again.", "A checked session no longer supports the action"),
  untitled: text("Untitled session", "Fallback for a saved session without a name"),
  running: text("Session active", "Activity icon when a session is working"),
  terminalActive: text("Terminal active", "Project or workspace icon when a terminal is active"),
  sending: text("Sending prompt", "Session icon while sending a prompt"),
  needsInput: text("Needs input", "Activity icon when a session is waiting for input"),
  unread: text("Unread session activity", "Activity icon when there is unread session activity"),
  pinned: text("Pinned", "Pinned session icon"),
  pinSession: text<{ session: string }>("Pin {session}", "Session pin toggle label; session is the session name"),
  unpinSession: text<{ session: string }>("Unpin {session}", "Tooltip for a pressed session pin toggle"),
  reorderFailed: text<{ error: string }>("Couldn’t reorder this list. {error}", "Navigation order save error; error is the reason"),
  pinFailed: text<{ error: string }>("Couldn’t pin the session. {error}", "Session pin error"),
  unpinFailed: text<{ error: string }>("Couldn’t unpin the session. {error}", "Session unpin error"),
};

export default definitions;

export function projectTreeMessages(localization: PluginLocalization) {
  return localization.registerMessages("navigation", definitions);
}

export type ProjectTreeMessages = ReturnType<typeof projectTreeMessages>;
