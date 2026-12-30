import { LitElement, html, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import { LocalizationController } from "../localization/browser";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { DetailCopyController } from "./detailCopy";
import { projectRootTrustTarget, workspaceTrustTarget, type NavigationMenuTrust } from "./navigationMenuTrust";
import { renderProjectMenu, renderSessionMenu, renderWorkspaceMenu, type ProjectMenu, type SessionMenu, type WorkspaceMenu } from "./navigationRowMenus";
import { listStyles } from "./shared";

export type NavigationRowMenuModel = (ProjectMenu & { kind: "project" }) | (WorkspaceMenu & { kind: "workspace" }) | (SessionMenu & { kind: "session" });

const moveSelector = "button:is([data-move], [data-pin-move])";

/** Host presentation for one open navigation row menu. The shell owns the popup and actions. */
@customElement("navigation-row-menu")
export class NavigationRowMenu extends LitElement {
  static override styles = listStyles;

  @property({ attribute: false }) model?: NavigationRowMenuModel;
  @property({ attribute: false }) trust?: NavigationMenuTrust;
  private readonly copy = new DetailCopyController(this);
  private activeMove: HTMLButtonElement | undefined;
  private trustKey: string | undefined;

  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has("model")) return;
    const active = this.shadowRoot?.activeElement;
    this.activeMove = active instanceof HTMLButtonElement && active.matches(moveSelector) ? active : undefined;
    const row = this.model;
    const target = row?.kind === "project" ? projectRootTrustTarget(row.project, row.machineId)
      : row?.kind === "workspace" ? workspaceTrustTarget(row.workspace, row.machineId) : undefined;
    if (target !== undefined && target.key !== this.trustKey) void this.trust?.load(target);
    this.trustKey = target?.key;
  }

  protected override updated(): void {
    const active = this.activeMove;
    this.activeMove = undefined;
    if (active?.isConnected !== true) return;
    const target = active.disabled ? this.renderRoot.querySelector<HTMLElement>(`${moveSelector}:not(:disabled)`) : active;
    target?.focus({ preventScroll: true });
  }

  override render() {
    const row = this.model;
    if (row === undefined) return null;
    const body = row.kind === "session" ? renderSessionMenu(row, this.copy) : this.trust === undefined ? null
      : row.kind === "project" ? renderProjectMenu(row, this.trust, this.copy) : renderWorkspaceMenu(row, this.trust, this.copy);
    return html`<div class="ui-menu--grouped" data-ui-context=${`${row.kind}-actions`}>
      ${body}
    </div>`;
  }
}
