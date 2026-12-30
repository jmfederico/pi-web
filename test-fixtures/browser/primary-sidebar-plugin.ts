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
    }], workspaceLabels: [{
      id: "fixture-workspace-label",
      items: ({ workspace }) => workspace.id === "w1"
        ? [{ type: "link", text: "Workspace guide", href: "https://example.com/workspace" }]
        : [],
    }], sessionLabels: [{
      id: "fixture-inline",
      items({ session }) {
        if (session.metadata?.["fixture"]?.["inlineLabels"] !== true) return [];
        return [
          { type: "render", render: () => html`<span role="button" tabindex="0" @click=${(event: Event) => {
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.textContent = "Inspected";
          }}>Inspect</span>` },
          { type: "text", text: "Leg 2", title: "Workflow membership" },
          { type: "link", text: "Saved packet", href: "https://example.com/packet" },
          { type: "link", text: "Unsafe link", href: "javascript:alert(1)" },
          { type: "render", render: () => html`<button type="button" @click=${(event: Event) => {
            if (event.currentTarget instanceof HTMLButtonElement) event.currentTarget.textContent = "Workflow opened";
          }}>Open workflow</button>` },
        ];
      },
    }, {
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
