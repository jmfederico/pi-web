import type { PiWebPluginV5 } from "../../src/plugin-api";

export default {
  apiVersion: 5,
  name: "Fixture sidebar plugin",
  activate({ html }) {
    return { contributions: { sidebarPanels: [{
      id: "custom",
      title: "Fixture panel",
      render({ machine, selection, navigate }) {
        return html`<p>Current project: ${selection.selectedProject?.name ?? "none"}</p>
          <div aria-hidden="true" style="min-height: 100dvh"></div>
          <button type="button" @click=${() => navigate({ machineId: machine.id, projectId: "beta", workspaceId: "main-beta", view: "navigation" })}>
            Open Beta workspace
          </button>`;
      },
    }], sessionLabels: [{
      id: "fixture-workflow",
      items({ session, workspace, state, machine, files, navigate }) {
        const workflow = session.metadata?.["fixture"]?.["workflow"];
        if (typeof workflow !== "string" || files.capabilityVersion !== 1 || files.defaultUploadFolder !== "beta-uploads"
          || state?.selectedWorkspace?.id === workspace.id) return [];
        return [{ type: "render", render: () => html`<button type="button" @click=${() => navigate({
          machineId: machine.id, projectId: workspace.projectId, workspaceId: workspace.id, view: "navigation",
        })}>${workflow}</button>` }];
      },
    }] } };
  },
} satisfies PiWebPluginV5;
