import type { LitElement } from "lit";
import type { ListReorderCapabilityV1, PluginNavigationOrderMove, PluginNavigationOrderScope, SidebarFocusTarget } from "@jmfederico/pi-web/plugin-api";

export interface ReorderRow { readonly id: string; readonly label: string }

export function createSectionReorder(host: LitElement, capability: ListReorderCapabilityV1, section: SidebarFocusTarget,
  move: (scope: PluginNavigationOrderScope, request: PluginNavigationOrderMove) => void) {
  let scope: PluginNavigationOrderScope | undefined;
  let rows: readonly ReorderRow[] = [];
  let membership = "";
  const interaction = capability.createController(host, {
    listSelector: `#rows-${section}`,
    items: () => rows,
    enabled: () => scope !== undefined,
    onDrop: (row, neighbor, placement) => {
      if (scope !== undefined) move(scope, { id: row.id, neighborId: neighbor.id, placement });
    },
    label: (row) => row.label,
  });
  return {
    interaction,
    bind(nextScope: PluginNavigationOrderScope | undefined, nextRows: readonly ReorderRow[]) {
      const next = JSON.stringify([nextScope, nextRows.map(({ id }) => id)]);
      if (membership !== next) interaction.cancel();
      membership = next;
      scope = nextScope;
      rows = nextRows;
    },
    row(id: string) { return scope === undefined ? undefined : rows.find((row) => row.id === id); },
  };
}
