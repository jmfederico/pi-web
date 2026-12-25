import { html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import type { PiPackageInfo, PiPackageInstallableSuggestion, PiPackageScope, PiPackagesResponse, PiWebConfigResponse, PiWebPluginsResponse } from "../../api";
import { LocalizationController, localization } from "../../localization/browser";
import { stylesheetIntegrationCapability } from "../../plugins/styles";
import { uiButtonStyles } from "../ui/controlStyles";
import { uiFormStyles } from "../ui/formStyles";
import { uiSettingsStyles } from "../ui/settingsStyles";
import "./SettingsPanelFrame";
import type { SettingsNotice } from "./SettingsPanelFrame";
import { canUpdatePiPackage, isPiPackageOperationPending, normalizePiPackageSource, piPackageSourceValidationMessage, piPackageTargetContext, type PiPackageOperationState, type PiPackageTargetContext, type PiPackageUpdateCheck } from "./piPackageSettings";
import { groupSettingsPlugins, settingsPluginRows, SettingsPluginPresentation, settingsPluginStyles, type SettingsPluginRow } from "./settingsPluginPresentation";
import source from "./settingsPackages.messages";
import { packageStyles } from "./settingsPackageStyles";

export const packagesMessages = localization.registerMessages("core.settingsPackages", source);
const messages = packagesMessages;
const strong = (chunks: readonly unknown[]) => html`<strong>${chunks}</strong>`;
const code = (chunks: readonly unknown[]) => html`<code dir="ltr">${chunks}</code>`;
const filters = ["all", "installed", "available", "updates", "plugins"] as const;
type Package = PiPackageInfo | PiPackageInstallableSuggestion;

function declaredId(pkg: Package): string | undefined {
  return "id" in pkg ? pkg.id : pkg.declaredName;
}

/** Identifies the same package before and after it is installed or removed. */
function packageIdentity(pkg: Package): string {
  return declaredId(pkg) ?? pkg.source;
}

function presentation(pkg: Package) {
  const id = declaredId(pkg);
  switch (id ?? "") {
    case "@jmfederico/pi-relay": return { label: messages.t("relayName"), description: messages.t("relayDescription") };
    case "@jmfederico/pi-web-workflows": return { label: messages.t("workflowsName"), description: messages.t("workflowsDescription") };
  }
  const sourceName = (id ?? pkg.source).replace(/^npm:/, "").split(/[?#]/)[0] ?? "";
  const leaf = sourceName.split(/[\\/]/).filter(Boolean).at(-1)?.replace(/(.+)@[^@]+$/, "$1").replace(/\.git$/, "");
  const label = [pkg.label?.trim(), leaf].find(value => value !== undefined && value !== "") ?? pkg.source;
  return { label, description: pkg.description };
}

/** The dialog's Tab order skips the popover itself, so start on a switch. If all are disabled, the popover keeps focus. */
function focusFirstSwitch({ currentTarget }: Event): void {
  if (currentTarget instanceof HTMLElement && currentTarget.matches(":popover-open")) currentTarget.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus();
}

function qualifiedName(pkg: Package, label: string): string {
  const scope = "scope" in pkg ? messages.t("scope", { scope: pkg.scope }) : messages.t("available");
  const qualifier = pkg.source.replace(/^npm:/, "").split(/[\\/]/).at(-2);
  return [label, qualifier, scope].filter(Boolean).join(" · ");
}

@customElement("settings-packages-panel")
export class SettingsPackagesPanel extends LitElement {
  constructor() {
    super();
    new LocalizationController(this);
    stylesheetIntegrationCapability.createController(this);
  }

  @property({ attribute: false }) packagesResponse: PiPackagesResponse | undefined;
  @property({ type: Boolean }) loading = false;
  @property({ attribute: false }) operation: PiPackageOperationState | undefined;
  @property({ attribute: false }) targetMachine: PiPackageTargetContext | undefined;
  @property() error = "";
  @property() operationMessage = "";
  @property({ attribute: false }) pluginsResponse: PiWebPluginsResponse | undefined;
  @property({ attribute: false }) configResponse: PiWebConfigResponse | undefined;
  @property({ type: Boolean }) pluginLoading = false;
  @property({ type: Boolean }) saving = false;
  @property({ type: Boolean }) recoveryCommandsSupported = false;
  @property() pluginError = "";
  @property() savedMessage = "";
  @property({ attribute: false }) restartAction: TemplateResult | undefined;
  @property({ attribute: false }) onResetPlugin?: (pluginId: string) => void | Promise<void>;
  @property({ attribute: false }) onTogglePlugin?: (pluginId: string, enabled: boolean) => void | Promise<void>;
  @property({ attribute: false }) onReload?: () => void | Promise<void>;
  @property({ attribute: false }) onInstallPackage?: (source: string) => void | Promise<void>;
  @property({ attribute: false }) onRemovePackage?: (source: string, scope: PiPackageScope) => void | Promise<void>;
  @property({ attribute: false }) onUpdatePackage?: (source: string) => void | Promise<void>;
  @property({ attribute: false }) updateCheck: PiPackageUpdateCheck | undefined;
  @property({ attribute: false }) onCheckUpdates?: () => void | Promise<void>;
  @state() private installSource = "";
  @state() private validationFailed = false;
  @state() private search = "";
  @state() private filter = "all";
  @state() private copyResult?: { source: string; message: "copied" | "copyFailed" };

  /**
   * Row order for this visit. It starts with installed packages first, then only
   * grows, so installing or removing a package never moves the other rows.
   */
  private rowOrder: string[] = [];

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("targetMachine") && changed.get("targetMachine")?.id !== this.targetMachine?.id) this.rowOrder = [];
    if (!changed.has("packagesResponse")) return;
    if (this.packagesResponse === undefined) this.rowOrder = [];
    else this.rowOrder = [...new Set([...this.rowOrder, ...this.inventory().map(packageIdentity)])];
  }

  private inventory(): Package[] {
    return [...(this.packagesResponse?.packages ?? []), ...(this.packagesResponse?.installableKnownPackages ?? [])];
  }

  private get isOperating(): boolean {
    return this.saving || this.operation !== undefined;
  }

  override render(): TemplateResult {
    const target = this.targetMachine ?? piPackageTargetContext(undefined);
    const targetLabel = messages.t("target", { name: target.name, kind: target.kind });
    const packages = this.packagesResponse?.packages ?? [];
    const plugins = settingsPluginRows(this.pluginsResponse, this.configResponse);
    const { byPackage, ungrouped } = groupSettingsPlugins(packages, plugins);
    const view = new SettingsPluginPresentation(this, targetLabel);
    const notices: SettingsNotice[] = [...view.notices(plugins.length > 0)];
    if (this.error) notices.push({ type: "error", content: this.error });
    if (this.operationMessage) notices.push({ type: "success", content: this.operationMessage });
    if (this.packagesResponse || plugins.length) notices.push({ type: "security", content: messages.t("trustNote") });

    const updates = new Set(this.updateCheck?.kind === "checked" ? this.updateCheck.updates.filter(p => p.scope === "user").map(p => p.source) : []);
    const inventory = this.inventory().sort((left, right) => this.rowOrder.indexOf(packageIdentity(left)) - this.rowOrder.indexOf(packageIdentity(right)));
    const occurrences = new Map<string, number>();
    const names = new Set<string>();
    const duplicates = new Set<string>();
    const rows = inventory.map(pkg => {
      const installed = "scope" in pkg;
      const attached = installed ? byPackage.get(pkg) ?? [] : [];
      const update = installed && canUpdatePiPackage(pkg) && updates.has(pkg.source);
      const { label, description } = presentation(pkg);
      if (names.has(label)) duplicates.add(label);
      names.add(label);
      // The same package can be configured in more than one scope.
      const identity = packageIdentity(pkg);
      const occurrence = occurrences.get(identity) ?? 0;
      occurrences.set(identity, occurrence + 1);
      return { key: `${String(occurrence)}:${identity}`, pkg, label, description, attached, update, installed };
    });
    const query = this.search.trim().toLowerCase();
    const matches = (...values: string[]) => values.some(value => value.toLowerCase().includes(query));
    const visible = rows.filter(({ pkg, label, update, attached, installed }) => {
      if (this.filter === "installed" && !installed) return false;
      if (this.filter === "available" && installed) return false;
      if (this.filter === "updates" && !update) return false;
      if (this.filter === "plugins" && !attached.length) return false;
      return matches(label, pkg.source, ...attached.map(p => p.id));
    });
    const standalone = this.filter === "all" || this.filter === "plugins" ? ungrouped.filter(p => matches(p.id, p.source)) : [];
    const checking = this.updateCheck?.kind === "checking";
    return html`
      <settings-panel-frame compact heading=${messages.t("heading")} .scope=${targetLabel}
        actionLabel=${messages.t("refresh")} actionTitle=${messages.t("refreshTitle", { target: targetLabel })}
        .actionDisabled=${this.loading || this.pluginLoading || this.isOperating} .notices=${notices} .onAction=${this.onReload}>
        ${this.packagesResponse ? this.renderInstallDialog(targetLabel) : html`
          <div class="ui-settings-summary">${messages.t(this.loading ? "loading" : "unavailable", { target: targetLabel })}</div>
          <a href="https://pi-web.dev/community-plugins" target="_blank" rel="noopener noreferrer">${messages.t("community")}</a>`}
        ${plugins.length ? nothing : view.inventoryNote()}
        <div class="package-toolbar">
          <input class="ui-input" type="search" aria-label=${messages.t("search")} placeholder=${messages.t("search")} .value=${this.search} @input=${(event: Event) => { if (event.target instanceof HTMLInputElement) this.search = event.target.value; }}>
          <select class="ui-select" aria-label=${messages.t("filter")} @change=${(event: Event) => { if (event.target instanceof HTMLSelectElement) this.filter = event.target.value; }}>
            ${filters.map(key => html`<option value=${key} .selected=${key === this.filter}>${messages.t(key)}</option>`)}
          </select>
          ${packages.some(canUpdatePiPackage) ? html`<button class="check ui-button ui-button--action" ?disabled=${this.isOperating || this.loading || checking} @click=${() => { void this.onCheckUpdates?.(); }}>${messages.t(checking ? "checkingUpdates" : "checkUpdates")}</button>` : nothing}
          ${this.packagesResponse ? html`<button class="ui-button ui-button--action" ?disabled=${this.isOperating} @click=${() => this.renderRoot.querySelector("dialog")?.showModal()}>+ ${messages.t("install")}</button>` : nothing}
        </div>
        <div class="update-check-status" role="status">${this.updateCheck?.kind === "checked" ? messages.t(rows.some(row => row.update) ? "updatesFound" : "noUpdatesFound") : ""}</div>
        ${this.updateCheck?.kind === "failed" ? html`<div class="update-check-error error" role="alert" dir="auto">${messages.t("checkUpdatesFailed", { detail: this.updateCheck.detail })}</div>` : nothing}
        ${this.loading && this.packagesResponse ? html`<div class="ui-settings-summary">${messages.t(packages.length ? "refreshing" : "loading", { target: targetLabel })}</div>` : nothing}
        ${!visible.length && !standalone.length && !this.loading && (this.packagesResponse || plugins.length) ? html`<div class="ui-settings-summary" role="status">${inventory.length || plugins.length ? messages.t("noMatches") : messages.t("empty", { target: targetLabel })}</div>` : nothing}
        ${!visible.length ? nothing : html`<section aria-label=${messages.t("configured")}>
          <div class="columns"><span>${messages.t("package")}</span><span>${messages.t("status")}</span><span>${messages.t("web")}</span></div>
          ${repeat(visible, row => row.key, ({ pkg, label, description, update, attached }) => {
            const name = duplicates.has(label) ? qualifiedName(pkg, label) : label;
            const installed = "scope" in pkg;
            const status = messages.t(installed ? pkg.filtered ? "filtered" : "installed" : "available");
            const action = installed ? (update ? this.updateButton(pkg, name) : nothing) : html`
              <button class="ui-button ui-button--action" title=${messages.t("installAria", { name })}
                aria-label=${messages.t("installAria", { name })} ?disabled=${this.isOperating}
                @click=${() => this.mutate(() => this.onInstallPackage?.(pkg.source))}>
                ${messages.t(isPiPackageOperationPending(this.operation, "install", pkg.source) ? "installing" : "install")}
              </button>`;
            return this.renderRow(view, name, attached, status, action, pkg, description, update);
          })}
        </section>`}
        ${standalone.length ? html`<section aria-labelledby="other-plugins-heading">
          <h3 id="other-plugins-heading">${messages.t("otherPlugins")}</h3>
          ${repeat(standalone, p => p.id, plugin => this.renderRow(view, plugin.id, [plugin], "", nothing))}
        </section>` : nothing}
        ${view.renderRecoveryCommands()}
      </settings-panel-frame>`;
  }

  private renderRow(view: SettingsPluginPresentation, name: string, plugins: SettingsPluginRow[], status: string, action: TemplateResult | typeof nothing, pkg?: Package, description?: string, update = false): TemplateResult {
    const single = plugins[0];
    return html`<article class=${pkg && !("scope" in pkg) ? "known-package-card" : "package-card"}>
      <details class="package-management">
        <summary aria-label=${messages.t(pkg ? "manageAria" : "pluginDetails", { name })}>
          <strong dir="auto" title=${name}>${name}</strong><small>${view.issue(plugins) ?? status}</small><span aria-hidden="true">⋯</span>
        </summary>
        <div class="package-details">
          ${description !== undefined ? html`<span dir="auto">${description}</span>` : nothing}
          ${pkg ? this.renderPackageDetails(pkg, name, update) : nothing}
          ${view.renderDetails(plugins)}
        </div>
      </details>
      <div class="action">${action}</div>
      ${single ? html`<div class="web" role="group" aria-label=${messages.t("packagedPlugins", { source: name })}>
        ${plugins.length === 1 ? view.renderToggle(single) : html`
          <button class="ui-button" popovertarget=${`plugins-${single.id}`}>${messages.t("pluginCount", { enabled: plugins.filter(p => view.enabled(p)).length, total: plugins.length })} ▾</button>
          <div popover autofocus tabindex="-1" id=${`plugins-${single.id}`} @toggle=${focusFirstSwitch} @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") event.stopPropagation(); }}>
            <strong>${name}</strong>
            ${plugins.map(plugin => html`<div class="plugin-option"><span>${plugin.id}</span>${view.renderToggle(plugin)}</div>`)}
          </div>`}
      </div>` : nothing}
    </article>`;
  }

  private renderPackageDetails(pkg: Package, name: string, update: boolean): TemplateResult {
    return html`<div class="source"><code dir="ltr">${pkg.source}</code>
      <button class="ui-button ui-button--compact" ?disabled=${this.isOperating} @click=${() => this.copySource(pkg.source)}>${messages.t("copy")}</button>
      <span role="status">${this.copyResult?.source === pkg.source ? messages.t(this.copyResult.message) : nothing}</span></div>
      ${"scope" in pkg ? html`
        <small>${messages.t("metadata", { scope: pkg.scope, filtered: pkg.filtered ? "yes" : "no" })}</small>
        ${pkg.installedPath === pkg.source ? nothing : html`<small>${messages.rich("installedPath", { path: pkg.installedPath ?? messages.t("pathUnknown"), code })}</small>`}
        ${canUpdatePiPackage(pkg) ? nothing : html`<small>${messages.t("projectUpdate")}</small>`}
        <div class="ui-settings-actions">
          ${!update && canUpdatePiPackage(pkg) ? this.updateButton(pkg, name) : nothing}
          <button class="danger ui-button ui-button--action" aria-label=${messages.t("removeAria", { name })} title=${messages.t("removeTitle")} ?disabled=${this.isOperating} @click=${() => this.mutate(() => this.onRemovePackage?.(pkg.source, pkg.scope))}>${messages.t(isPiPackageOperationPending(this.operation, "remove", pkg.source) ? "removing" : "remove")}</button>
        </div>` : nothing}`;
  }

  private updateButton(pkg: PiPackageInfo, name: string): TemplateResult {
    return html`<button class="secondary ui-button ui-button--action" aria-label=${messages.t("updateAria", { name })} title=${messages.t("updateTitle")} ?disabled=${this.isOperating} @click=${() => this.mutate(() => this.onUpdatePackage?.(pkg.source))}>${messages.t(isPiPackageOperationPending(this.operation, "update", pkg.source) ? "updating" : "update")}</button>`;
  }

  private async copySource(value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      this.copyResult = { source: value, message: "copied" };
    } catch {
      this.copyResult = { source: value, message: "copyFailed" };
    }
  }

  private renderInstallDialog(target: string): TemplateResult {
    return html`<dialog aria-labelledby="package-install-title" @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") event.stopPropagation(); }}>
      <form @submit=${(event: Event) => { this.installPackage(event); }}>
        <div class="dialog-heading"><strong id="package-install-title">${messages.t("installTitle")}</strong>
          <button type="button" class="ui-button" aria-label=${messages.t("close")} @click=${() => this.renderRoot.querySelector("dialog")?.close()}>×</button></div>
        <label for="package-source">${messages.t("source")}</label>
        <input class="ui-input" autofocus id="package-source" dir="ltr" aria-describedby="package-source-help package-source-error" aria-invalid=${String(this.validationFailed)} .value=${this.installSource} ?disabled=${this.isOperating} placeholder=${messages.t("placeholder")} @input=${(event: Event) => { if (event.target instanceof HTMLInputElement) this.installSource = event.target.value; this.validationFailed = false; }}>
        <div id="package-source-error" class="error" role="alert">${this.validationFailed ? messages.t("validation") : this.error}</div>
        <small id="package-source-help">${messages.rich("sourceHelp", { target, command: "pi install <source>", code })}</small>
        <a href="https://pi-web.dev/community-plugins" target="_blank" rel="noopener noreferrer">${messages.t("community")}</a>
        <small>${messages.rich("trusted", { strong })}</small>
        <button class="ui-button ui-button--action ui-button--primary" type="submit" ?disabled=${this.isOperating}>${messages.t(isPiPackageOperationPending(this.operation, "install") ? "installing" : "install")}</button>
      </form>
    </dialog>`;
  }

  private installPackage(event: Event): void {
    event.preventDefault();
    this.validationFailed = piPackageSourceValidationMessage(this.installSource) !== undefined;
    if (this.validationFailed) return;
    void this.mutate(async () => {
      await this.onInstallPackage?.(normalizePiPackageSource(this.installSource));
      this.installSource = "";
      this.renderRoot.querySelector("dialog")?.close();
    });
  }

  private async mutate(operation: () => void | Promise<void>): Promise<void> {
    try {
      await operation();
    } catch {
      // The parent owns network error presentation for all package operations.
    }
  }

  static override styles = [uiButtonStyles, uiFormStyles, uiSettingsStyles, settingsPluginStyles, packageStyles];
}
