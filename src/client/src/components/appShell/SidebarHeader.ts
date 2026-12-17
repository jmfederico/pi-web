import { LitElement, css, html } from "lit";
import { customElement, property, query } from "lit/decorators.js";
import type { Machine, MachineHealth } from "../../api";
import { appShellMessages as messages } from "../../appShellMessages";
import { LocalizationController } from "../../localization/browser";
import { stylesheetIntegrationCapability } from "../../plugins/styles";
import type { MachineStatusSnapshot } from "../../../../shared/machineStatus";
import "../MachineSwitcher";
import type { MachineSwitcher } from "../MachineSwitcher";
import { uiButtonStyles } from "../ui/controlStyles";
import { renderPanelToggleButton } from "./panelToggleButton";

interface SidebarHeaderInputs {
  machines: Machine[];
  selectedMachine?: Machine | undefined;
  machineStatuses: Record<string, MachineHealth>;
  machineStatusSnapshots: Record<string, MachineStatusSnapshot>;
  refreshControl?: unknown;
  onShowActions?: (() => void) | undefined;
  onTogglePanel?: (() => void) | undefined;
  onSelectMachine?: ((machine: Machine) => void | Promise<void>) | undefined;
  onMachineDetails?: ((machine: Machine) => void) | undefined;
  onEditMachine?: ((machine: Machine) => void) | undefined;
  onRemoveMachine?: ((machine: Machine) => void | Promise<void>) | undefined;
  onFocusNextSection?: (() => void) | undefined;
  onCancelKeyboardNavigation?: (() => void) | undefined;
}

function renderSidebarHeader(inputs: SidebarHeaderInputs) {
  return html`<header>
    ${renderPanelToggleButton("navigation", false, inputs.onTogglePanel)}
    <machine-switcher
      .machines=${inputs.machines} .selected=${inputs.selectedMachine}
      .statuses=${inputs.machineStatuses} .statusSnapshots=${inputs.machineStatusSnapshots}
      .onSelect=${inputs.onSelectMachine} .onDetails=${inputs.onMachineDetails}
      .onEdit=${inputs.onEditMachine} .onRemove=${inputs.onRemoveMachine}
      .onFocusNextSection=${inputs.onFocusNextSection} .onCancelKeyboardNavigation=${inputs.onCancelKeyboardNavigation}
    ></machine-switcher>
    <div class="header-actions">
      ${inputs.refreshControl}
      <button type="button" class="ui-button actions-button" title=${messages.t("showActions")} aria-label=${messages.t("showActions")} @click=${inputs.onShowActions}>
        <svg class="actions-icon" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" fill="none" aria-hidden="true" focusable="false">
          <path d="M13 2 4 14h7l-1 8 10-13h-7V2Z"></path>
        </svg>
        <span class="actions-label">${messages.t("actions")}</span>
        <shortcut-hint action="core:actions.show"></shortcut-hint>
      </button>
    </div>
  </header>`;
}

const sidebarHeaderStyles = css`
  header { flex: 0 0 auto; display: flex; align-items: stretch; min-height: 44px; gap: 0; padding: 0; border-bottom: 1px solid var(--pi-border); }
  machine-switcher { flex: 1 1 auto; min-width: 0; }
  .header-actions { flex: 0 0 auto; display: flex; align-items: stretch; gap: 0; border-inline-start: 1px solid var(--pi-border-muted); }
  .header-actions > * + * { border-inline-start: 1px solid var(--pi-border-muted); }
  .panel-toggle { border-inline-end: 1px solid var(--pi-border-muted); }
  .actions-icon { flex: 0 0 auto; width: 18px; height: 18px; }
  @container navigation-panel (max-width: 400px) {
    .actions-label { display: none; }
    .actions-button { min-width: 44px; padding-inline: 0; }
  }
`;

@customElement("app-sidebar-header")
export class SidebarHeader extends LitElement implements SidebarHeaderInputs {
  @property({ attribute: false }) machines: Machine[] = [];
  @property({ attribute: false }) selectedMachine?: Machine;
  @property({ attribute: false }) machineStatuses: Record<string, MachineHealth> = {};
  @property({ attribute: false }) machineStatusSnapshots: Record<string, MachineStatusSnapshot> = {};
  @property({ attribute: false }) refreshControl: unknown;
  @property({ attribute: false }) onShowActions?: () => void;
  @property({ attribute: false }) onTogglePanel?: () => void;
  @property({ attribute: false }) onSelectMachine?: (machine: Machine) => void | Promise<void>;
  @property({ attribute: false }) onMachineDetails?: (machine: Machine) => void;
  @property({ attribute: false }) onEditMachine?: (machine: Machine) => void;
  @property({ attribute: false }) onRemoveMachine?: (machine: Machine) => void | Promise<void>;
  @property({ attribute: false }) onFocusNextSection?: () => void;
  @property({ attribute: false }) onCancelKeyboardNavigation?: () => void;
  @query("machine-switcher") private machineSwitcher?: MachineSwitcher;

  constructor() {
    super();
    new LocalizationController(this);
    stylesheetIntegrationCapability.createController(this);
  }

  async focusMachine(): Promise<boolean> {
    await this.updateComplete;
    await this.machineSwitcher?.updateComplete;
    return await this.machineSwitcher?.focusSelectedOrFirst() ?? false;
  }

  override render() { return renderSidebarHeader(this); }

  static override styles = [uiButtonStyles, sidebarHeaderStyles, css`
    :host { display: block; flex: none; container: navigation-panel / inline-size; }
  `];
}
