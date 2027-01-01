import type { LitElement } from "lit";
import type { ListReorderCapabilityV1, ListReorderInteraction, PluginNavigationOrderMove, PluginNavigationOrderScope } from "@jmfederico/pi-web/plugin-api";

interface TreeReorderItem {
  // Catalog IDs need only be unique within their own list.
  readonly id: string;
  readonly rowId: string;
  readonly label: string;
}

export interface TreeReorderRow {
  readonly id: string;
  readonly className: string;
  readonly begin: (event: PointerEvent) => void;
  readonly lostCapture: (event: PointerEvent) => void;
}

export class TreeReorder {
  readonly interaction: ListReorderInteraction<TreeReorderItem>;
  private active?: {
    readonly key: string;
    readonly scope: PluginNavigationOrderScope;
    readonly items: readonly TreeReorderItem[];
    readonly button: HTMLButtonElement;
    readonly list: HTMLElement;
  };

  constructor(host: LitElement, capability: ListReorderCapabilityV1,
    move: (scope: PluginNavigationOrderScope, request: PluginNavigationOrderMove) => void) {
    this.interaction = capability.createController(host, {
      listSelector: "nav",
      itemList: () => this.active?.list ?? null,
      handleSelector: ".tree-row",
      items: () => this.active?.items ?? [],
      enabled: () => this.active?.list.isConnected === true,
      label: (row) => row.label,
      onDrop: (row, neighbor, placement) => {
        if (this.active !== undefined) move(this.active.scope, { id: row.rowId, neighborId: neighbor.rowId, placement });
      },
    });
  }

  bind(scope: PluginNavigationOrderScope, rows: readonly { readonly id: string; readonly label: string }[]) {
    const key = JSON.stringify(scope);
    const items = rows.map(({ id, label }) => ({ id: JSON.stringify([scope, id]), rowId: id, label }));
    const active = this.active;
    if (active?.key === key && (items.length !== active.items.length || items.some((item, index) => item.id !== active.items[index]?.id))) {
      this.interaction.cancel();
    }
    if (items.length < 2) return undefined;
    return new Map(items.map((item): [string, TreeReorderRow] => [item.rowId, {
      id: item.id,
      className: this.interaction.rowClass(item.id),
      begin: (event) => {
        const button = event.currentTarget;
        if (!(button instanceof HTMLButtonElement) || button.disabled || !event.isPrimary || event.button !== 0 || this.interaction.draggingId !== undefined) return;
        const list = button.closest("li")?.parentElement;
        if (list === null || list === undefined) return;
        this.interaction.cancel();
        this.active = { key, scope, items, button, list };
        this.interaction.begin(event, item);
      },
      lostCapture: (event) => { this.interaction.handleLostPointerCapture(event); },
    }]));
  }

  checkConnected(): void {
    if (this.active !== undefined && !this.active.button.isConnected) this.reset();
  }

  clearDragClickOnPress(event: PointerEvent): void {
    // A fresh press may be on a row that lost its drag binding after cancellation.
    if (event.isPrimary && event.button === 0 && this.interaction.draggingId === undefined) this.interaction.consumeClick();
  }

  consumeClick(event: MouseEvent): boolean {
    return event.detail !== 0 && this.active?.button === event.currentTarget && this.interaction.consumeClick();
  }

  reset(): void {
    this.interaction.cancel();
    delete this.active;
  }
}
