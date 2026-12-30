import type { MessageDefinition, MessageValues, PluginLocalization } from "@jmfederico/pi-web/plugin-api";

function text<Values extends MessageValues = Record<string, never>>(message: string, description: string): MessageDefinition<Values> {
  return { message, description };
}

const definitions = {
  panelTitle: text("Standard", "Sidebar panel picker option"),
  projects: text("Projects", "Project list heading"),
  workspaces: text("Workspaces", "Workspace list heading"),
  sessions: text("Sessions", "Session list heading"),
  pinned: text("Pinned", "Pinned session group heading"),
  recent: text("Recent", "Unpinned session group heading"),
  archived: text("Archived", "Archived session group heading"),
  addProject: text("Add project", "Open the project picker"),
  start: text("Start a new session", "New session button"),
  startAnother: text("Start another session", "New session button while an earlier session is starting"),
  noSelection: text("No selection", "Collapsed navigation section with no selected item"),
  unreadCount: text<{ count: number }>("{count, number} unread", "Number of unread sessions"),
  starting: text<{ count: number }>("{count, plural, one {Starting session…} other {Starting # sessions…}}", "Pending session creation status"),
  waiting: text<{ count: number }>("{count, plural, one {Waiting for the new session to be created} other {Waiting for new sessions to be created}}", "Pending session creation explanation"),
  resize: text<{ section: string }>("Resize {section}", "Name of the section resize handle"),
  resizeHint: text<{ label: string }>("{label}. Double-click or double-tap to reset.", "Tooltip for the section resize handle"),
  actions: text<{ label: string }>("Actions for {label}", "Open the actions for a navigation row"),
  loading: text("Loading…", "List loading status"),
  loadingSessions: text("Loading sessions…", "Session list loading status"),
  openingProject: text("Opening project…", "Project selection is loading its workspaces"),
  mainWorkspace: text<{ label: string }>("{label} · main", "Label of a project's main workspace"),
  workspaceSummary: text<{ label: string; path: string }>("{label} · {path}", "Collapsed workspace summary with the selected workspace's label and path"),
  removing: text("Removing…", "Workspace removal is in progress"),
  removalFailed: text("Removal failed", "Workspace removal command failed"),
  terminal: text("Terminal active", "Terminal activity accessibility label"),
  error: text<{ error: string }>("{error}", "Error reported by navigation"),
  unread: text("Unread session activity", "Session unread accessibility label"),
  sendingSubsession: text("Agent subsession sending", "Collapsed agent group activity"),
  activeSubsessions: text("Agent subsessions active", "Collapsed agent group activity"),
  unreadSubsession: text("Unread agent subsession activity", "Collapsed agent group unread label"),
  working: text("Session active", "Session activity accessibility label"),
  sending: text("Sending message", "Session activity accessibility label"),
  needsInput: text("Needs input", "Session activity accessibility label"),
  missingParent: text("Parent session is not available in this workspace", "Orphan session marker tooltip"),
  unavailableParent: text("Parent unavailable", "Orphan session marker accessible name"),
  depth: text<{ count: number }>("depth {count, number}", "Session tree nesting depth badge"),
  agentSubsessions: text<{ count: number }>("Agent subsessions ({count, number})", "Expand or collapse child sessions created by agents"),
  sessionMeta: text<{ state: string; count: number }>("{state, select, creating {creating · } error {error · } new {new · } archived {read-only · } other {}}{count, plural, one {# message} other {# messages}}", "Session state and message count"),
  cleanup: text("Clean up", "Open session cleanup preview"),
  cleanupPreview: text("Preview session cleanup", "Tooltip for opening the session cleanup dialog"),
  selectCurrent: text("Select current sessions", "Toggle bulk selection of current sessions"),
  selectArchived: text("Select archived sessions", "Toggle bulk selection of archived sessions"),
  closeCurrent: text("Close current session selection", "Exit bulk selection of current sessions"),
  closeArchived: text("Close archived session selection", "Exit bulk selection of archived sessions"),
  selectSession: text<{ label: string }>("Select {label}", "Session checkbox accessible name"),
  selectAll: text("Select all", "Select all sessions in this group"),
  clearSelected: text<{ count: number }>("Clear selected ({count, number})", "Clear bulk selection"),
  archive: text("Archive", "Archive selected sessions"),
  markRead: text("Mark read", "Mark selected sessions read"),
  delete: text("Delete", "Permanently delete selected sessions"),
  confirmDelete: text<{ count: number }>("Permanently delete {count, plural, one {# selected archived session} other {# selected archived sessions}}? This cannot be undone.", "Confirmation of bulk deletion"),
};

export default definitions;

export function standardSidebarMessages(localization: PluginLocalization) {
  return localization.registerMessages("navigation", definitions);
}

export type StandardSidebarMessages = ReturnType<typeof standardSidebarMessages>;
