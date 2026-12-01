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
    }] } };
  },
} satisfies PiWebPluginV5;
