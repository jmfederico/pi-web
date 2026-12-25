import type { TemplateResult } from "lit";
import type { SidebarFocusTarget } from "../../../../plugin-api";

/** Host-private widgets behind Standard. Plugins render their own rows; see `SidebarPanelContextV6`. */
export interface SidebarNavigationLists {
  readonly compact: boolean;
  readonly visible: (section: SidebarFocusTarget) => boolean;
  readonly collapsed: (section: SidebarFocusTarget) => boolean;
  readonly render: (section: SidebarFocusTarget, options: { readonly id: string; readonly height?: number }) => TemplateResult;
  /** Focus a list rendered directly inside the supplied element or its shadow root. */
  readonly focus: (section: SidebarFocusTarget, body: HTMLElement) => Promise<boolean>;
  readonly renderResizeHandle: (options: {
    readonly label: string;
    readonly controls: string;
    readonly height: number;
    readonly maxHeight: number;
    readonly resize: (height: number) => void;
    readonly reset: () => void;
  }) => TemplateResult;
}
