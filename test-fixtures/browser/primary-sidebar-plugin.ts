import type { PiWebPluginV6 } from "../../src/plugin-api";

export default {
  apiVersion: 6,
  name: "Fixture sidebar plugin",
  activate({ html }) {
    return { contributions: { sidebarPanels: [{
      id: "custom",
      title: "Fixture panel",
      render({ machine, state, helpers }) {
        return html`<p>Current project: ${state.selectedProject?.name ?? "none"}</p>
          <div aria-hidden="true" style="min-height: 100dvh"></div>
          <button type="button" @click=${() => helpers.navigate({ machineId: machine.id, projectId: "beta", workspaceId: "main-beta", view: "navigation" })}>
            Open Beta workspace
          </button>`;
      },
    }], sessionLabels: [{
      id: "fixture-workflow",
      items({ session, workspace, state, machine, helpers }) {
        const workflow = session.metadata?.["fixture"]?.["workflow"];
        if (typeof workflow !== "string" || helpers.files.defaultUploadFolder !== "beta-uploads"
          || state.selectedWorkspace?.id === workspace.id) return [];
        return [{ type: "render", render: () => html`<button type="button" @click=${() => helpers.navigate({
          machineId: machine.id, projectId: workspace.projectId, workspaceId: workspace.id, view: "navigation",
        })}>${workflow}</button>` }];
      },
    }] } };
  },
} satisfies PiWebPluginV6;
