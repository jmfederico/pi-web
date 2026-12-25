import type { JsonObject, PiWebPluginV6, WorkspacePanelContextV6 as WorkspacePanelContext } from "@jmfederico/pi-web/plugin-api";

const summaries = new Map<string, string>();

const plugin = {
  apiVersion: 6,
  name: "Example Workspace Provider",
  activate: ({ pluginId, runtimePluginId, html }) => ({
    contributions: {
      actions: [
        {
          id: "workspace.open",
          title: "Open Example Workspace Provider",
          enabled: ({ state }) => state.selectedWorkspace?.provider?.pluginId === pluginId,
          run: ({ helpers }) => helpers.selection.selectWorkspaceTool(`${runtimePluginId}:workspace.example-provider`),
        },
      ],
      workspacePanels: [
        {
          id: "workspace.example-provider",
          title: "Example Provider",
          visible: ({ workspace }) => workspace.provider?.pluginId === pluginId,
          render: (context) => {
            const marker = stringMetadata(context.workspace.provider?.metadata, "marker") ?? "unknown";
            const summary = summaries.get(workspaceKey(context)) ?? "Request a summary from the package's server plugin.";
            return html`
              <section class="toolbar"><strong>Example workspace provider</strong></section>
              <section class="viewer">
                <p>This workspace is owned by <code>${pluginId}</code>.</p>
                <p class="muted">Claim marker: <code>${marker}</code></p>
                <button
                  ?disabled=${workspacePeer(context)?.request === undefined}
                  @click=${() => { void refreshSummary(context); }}
                >Request package summary</button>
                <p aria-live="polite">${summary}</p>
              </section>
            `;
          },
        },
      ],
    },
  }),
} satisfies PiWebPluginV6;

export default plugin;

async function refreshSummary(context: WorkspacePanelContext): Promise<void> {
  const key = workspaceKey(context);
  try {
    const peer = workspacePeer(context);
    if (peer?.request === undefined) throw new Error("The package peer is unavailable");
    const result = await peer.request("summary", null);
    if (typeof result !== "string") throw new Error("The package peer returned an invalid summary");
    summaries.set(key, result);
  } catch (error) {
    summaries.set(key, error instanceof Error ? error.message : String(error));
  }
  if (!context.helpers.signal.aborted) context.helpers.requestRender();
}

function workspacePeer({ workspace, helpers }: WorkspacePanelContext) {
  return helpers.machine.backend?.forScope({ kind: "workspace", projectId: workspace.projectId, workspaceId: workspace.id });
}

function workspaceKey(context: WorkspacePanelContext): string {
  return `${context.machine.id}:${context.workspace.id}`;
}

function stringMetadata(metadata: JsonObject | undefined, key: string): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" ? value : undefined;
}
