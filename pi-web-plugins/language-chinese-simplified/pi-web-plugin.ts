import type { PiWebPlugin } from "@jmfederico/pi-web/plugin-api";

// Register metadata eagerly; translation text loads only when Simplified Chinese is requested.
const namespaces = [
  "core.appActions",
  "core.appFeedback",
  "core.appShell",
  "core.auth",
  "core.chatActions",
  "core.chatChrome",
  "core.chatTranscript",
  "core.commandResults",
  "core.askUser",
  "core.content-renderer",
  "core.conversationLayout",
  "core.runtimeActivity",
  "core.sessionNavigation",
  "core.sessionRename",
  "core.settingsDialog",
  "core.statusBar",
  "core.deprecatedAgentInputs",
  "core.banners",
  "core.settingsLocalization",
  "core.settingsMcp",
  "core.settingsPackages",
  "core.settingsPlugins",
  "core.settingsSessiond",
  "core.settingsConfigUpdate",
  "core.settingsFrame",
  "core.settingsTheme",
  "core.settingsShortcuts",
  "core.settingsFeedback",
  "core.restart",
  "core.settingsGeneral",
  "core.pendingSession",
  "core.piWebStatus",
  "core.projectWorkspaceFeedback",
  "core.sessionFeedback",
  "core.extensionDialogs",
  "core.formattedText",
  "core.images",
  "core.machines",
  "core.pickers",
  "core.pluginRecovery",
  "core.actions",
  "core.messageActions",
  "plugin:themes:themes",
  "core.copyId",
  "core.projectWorkspace",
  "core.promptEditor",
  "core.routeFeedback",
  "core.serverNotices",
  "core.sessionCleanup",
  "core.sessionNotifications",
  "core.sessionTree",
  "core.sessionTreeSummary",
  "core.toolExecution",
  "core.workspaceRemoval",
  "plugin:code-highlight:renderer",
  "plugin:files:files",
  "plugin:files:runtime",
  "plugin:git:panel",
  "plugin:info:panel",
  "plugin:mermaid:preview",
  "plugin:pi-web.terminal:terminal",
  "plugin:updates:panel",
  "plugin:workspace-tasks:tasks",
  "plugin:relays:browser",
  "plugin:workflows:worktree",
  "core.notices",
  "core.listReorder",
  "core.activityBadge",
  "core.conversationSyncNotice",
  "core.transcript-renderer",
  "core.settingsRestart",
  "core.settingsFileIconTheme"
];

const plugin = {
  apiVersion: 5,
  name: "Chinese (Simplified) / 简体中文",
  activate: ({ localization }) => {
    if (localization === undefined) throw new Error("Simplified Chinese requires a localization-capable PI WEB host");
    for (const namespace of namespaces) {
      localization.registerCatalog({
        id: namespace,
        namespace,
        locale: "zh-CN",
        load: async () => {
          const { default: catalogs } = await import("./catalogs.js");
          const catalog = catalogs[namespace];
          if (catalog === undefined) throw new Error(`Missing Simplified Chinese catalog: ${namespace}`);
          return catalog;
        },
      });
    }
    return { contributions: {} };
  },
} satisfies PiWebPlugin;

export default plugin;
