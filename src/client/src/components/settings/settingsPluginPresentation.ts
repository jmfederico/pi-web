import { css, html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { localization } from "../../localization/browser";
import source from "./settingsPlugins.messages";
import type { PiPackageInfo, PiWebConfigResponse, PiWebPluginInfo, PiWebPluginsResponse } from "../../api";
import { PI_WEB_PLUGIN_RECOVERY_COMMANDS } from "../../../../shared/pluginRecoveryCommands";
import { REQUIRED_TERMINAL_PLUGIN_ID } from "../../../../shared/requiredTerminalPlugin";
import { enforcedSetting, settingControls, settingPath } from "./settingsConfigUpdate";
import type { SettingsNotice } from "./SettingsPanelFrame";

export const pluginsMessages = localization.registerMessages("core.settingsPlugins", source);
const code = (parts: unknown[]): TemplateResult => html`<code dir="ltr">${parts}</code>`;

export type SettingsPluginRow = PiWebPluginInfo & { configOnly: boolean; editable: boolean };

interface PluginSettingsView {
  pluginsResponse: PiWebPluginsResponse | undefined;
  configResponse: PiWebConfigResponse | undefined;
  pluginLoading: boolean;
  saving: boolean;
  recoveryCommandsSupported: boolean;
  pluginError: string;
  savedMessage: string;
  restartAction: TemplateResult | undefined;
  onResetPlugin?: (pluginId: string) => void | Promise<void>;
  onTogglePlugin?: (pluginId: string, enabled: boolean) => void | Promise<void>;
}

export class SettingsPluginPresentation {
  constructor(private readonly view: PluginSettingsView, private readonly target: string) {}

  notices(hasPlugins: boolean): readonly SettingsNotice[] {
    const notices: SettingsNotice[] = [];
    if (this.view.pluginError !== "") notices.push({ type: "error", content: this.view.pluginError });
    if (hasPlugins && this.view.configResponse === undefined && !this.view.pluginLoading && this.view.pluginError === "") {
      notices.push({ type: "availability", content: pluginsMessages.t("unavailableConfig") });
    }
    if (this.view.savedMessage !== "") notices.push({ type: "success", content: this.savedNotice() });

    const runtime = this.view.pluginsResponse?.serverRuntime;
    if (runtime?.status === "unavailable") {
      notices.push({
        type: "availability",
        title: pluginsMessages.t("unavailableTitle"),
        content: pluginsMessages.t("unavailableRuntime", { detail: runtime.message ?? pluginsMessages.t("connectionHelp") }),
      });
    } else if (runtime?.status === "incompatible") {
      notices.push({
        type: "error",
        title: pluginsMessages.t("incompatibleTitle"),
        content: pluginsMessages.t("incompatible", { detail: runtime.message ?? pluginsMessages.t("incompatibleFallback") }),
      });
    }
    if (runtime?.safeStart !== undefined) {
      notices.push({
        type: "warning",
        title: pluginsMessages.t("safeTitle"),
        content: html`${pluginsMessages.rich(runtime.safeStart === "bundled-only" ? "safeBundled" : "safeNone", { command: runtime.recovery.clearSafeStart, code })}`,
      });
    }
    if (runtime?.desiredSafeStart !== undefined && runtime.desiredSafeStart !== (runtime.safeStart ?? "off")) {
      notices.push({
        type: "warning",
        title: pluginsMessages.t("pendingTitle"),
        content: runtime.desiredSafeStart === "off"
          ? pluginsMessages.t("pendingOff")
          : pluginsMessages.t("pendingSafe", { mode: runtime.desiredSafeStart }),
      });
    }
    if (runtime?.restartRequired === true) {
      notices.push({
        type: "warning",
        title: pluginsMessages.t("restartTitle"),
        content: this.view.restartAction ?? pluginsMessages.t("restart", { target: this.target }),
      });
    }
    for (const diagnostic of this.view.pluginsResponse?.diagnostics ?? []) {
      notices.push({
        type: diagnostic.kind === "conflict" ? "error" : "warning",
        title: pluginsMessages.t(diagnostic.kind === "conflict" ? "conflictTitle" : "diagnosticTitle"),
        content: pluginsMessages.t("diagnostic", { snapshot: diagnostic.snapshot, detail: diagnostic.message }),
      });
    }
    return notices;
  }

  private savedNotice(): string {
    const runtime = this.view.pluginsResponse?.serverRuntime;
    // A known pending restart has its own notice, so only the browser reload needs mentioning here.
    const restartCovered = runtime?.status === "available" || runtime?.restartRequired === true;
    return pluginsMessages.t(restartCovered ? "savedBrowser" : "savedRestart", { saved: this.view.savedMessage });
  }

  inventoryNote(): TemplateResult {
    const message = this.view.pluginLoading ? pluginsMessages.t("loading")
      : pluginsMessages.t(this.view.pluginsResponse === undefined ? "unavailableList" : "empty", { target: this.target });
    return html`<div class="plugin-note ui-settings-summary">${message}</div>`;
  }

  enabled(plugin: SettingsPluginRow): boolean {
    return plugin.required === true || (this.view.configResponse?.effectiveConfig.plugins?.[plugin.id]?.enabled ?? plugin.enabled);
  }

  renderToggle(plugin: SettingsPluginRow): TemplateResult {
    const { configResponse, pluginLoading, saving } = this.view;
    const path = settingPath("plugins", plugin.id, "enabled");
    const label = pluginsMessages.t(plugin.required === true ? "requiredAria" : "enableAria", { id: plugin.id });
    return html`<label class="toggle ui-checkbox-field" title=${label}>
      <input type="checkbox" aria-label=${label} .checked=${live(this.enabled(plugin))} ?disabled=${pluginLoading || saving || configResponse === undefined || !plugin.editable || enforcedSetting(configResponse, path) !== undefined} @change=${(event: Event) => { void this.togglePlugin(plugin, event); }}>
    </label>`;
  }

  issue(plugins: readonly SettingsPluginRow[]): TemplateResult | undefined {
    for (const { conflict, server } of plugins) {
      if (conflict) return html`<span class="error">${pluginsMessages.t("conflict")}</span>`;
      if (server?.state === "failed" || server?.state === "incompatible") return html`<span class="error">${pluginsMessages.t("serverState", { state: server.state })}</span>`;
      if (server?.health && server.health.status !== "healthy") return html`<span class="warning">${pluginsMessages.t("health", { status: server.health.status })}</span>`;
    }
    if (plugins.some(({ server }) => server?.restartRequired === true)) return html`<span class="warning">${pluginsMessages.t("restartRequired")}</span>`;
    return undefined;
  }

  renderDetails(plugins: readonly SettingsPluginRow[]): TemplateResult | typeof nothing {
    if (plugins.length === 0) return nothing;
    return html`<small>${pluginsMessages.t("automatic", { target: this.target })}</small>
      ${plugins.map(plugin => this.pluginDetails(plugin))}`;
  }

  private pluginDetails(plugin: SettingsPluginRow): TemplateResult {
    const { configResponse, pluginLoading, saving, onResetPlugin } = this.view;
    const path = settingPath("plugins", plugin.id, "enabled");
    const configured = configResponse?.config.plugins?.[plugin.id];
    const configuredState = plugin.required === true
      ? pluginsMessages.t("requiredState")
      : !plugin.discovered && configured === undefined
        ? pluginsMessages.t("missingState")
        : pluginsMessages.t(configured?.enabled === false ? "disabledState" : configured?.enabled === true ? "enabledState" : "defaultState");
    return html`
        <div class="plugin-main">
          <strong dir="auto">${plugin.id}</strong>
          <small>${plugin.configOnly ? pluginsMessages.t("configOnly") : pluginsMessages.t("provenance", { source: plugin.source, scope: plugin.scope, machine: plugin.machineSpecific ? "yes" : "no", required: plugin.required === true ? "yes" : "no", discovered: plugin.discovered ? "yes" : "no" })}</small>
          <small>${configuredState}</small>
          ${settingControls(configResponse, path, pluginLoading || saving || !plugin.editable, onResetPlugin ? () => onResetPlugin(plugin.id) : undefined)}
          ${this.renderPluginStatuses(plugin)}
          ${plugin.server?.message === undefined ? nothing : html`<small class="diagnostic" dir="auto">${plugin.server.message}</small>`}
          ${plugin.server?.health?.message === undefined ? nothing : html`<small class="diagnostic">${pluginsMessages.t("healthDetail", { detail: plugin.server.health.message })}</small>`}
          ${plugin.server === undefined || plugin.required === true ? nothing : html`<small class="command">${pluginsMessages.rich("offlineDisable", { command: plugin.server.disableCommand, code })}</small>`}
        </div>
    `;
  }

  private renderPluginStatuses(plugin: SettingsPluginRow): TemplateResult {
    const server = plugin.server;
    return html`
      <div class="status-list" aria-label=${pluginsMessages.t("statesAria", { id: plugin.id })}>
        ${server === undefined ? html`<span class="status neutral">${pluginsMessages.t(plugin.configOnly ? "configuredOnly" : "browserOnly")}</span>` : html`<span class=${`status ${serverStateTone(server.state)}`}>${pluginsMessages.t("serverState", { state: server.state })}</span>`}
        ${plugin.conflict ? html`<span class="status error">${pluginsMessages.t("conflict")}</span>` : nothing}
        ${server?.staleRevision === true ? html`<span class="status warning">${pluginsMessages.t("updatePending")}</span>` : nothing}
        ${server?.restartRequired === true ? html`<span class="status warning">${pluginsMessages.t("restartRequired")}</span>` : nothing}
        ${server?.health === undefined ? nothing : html`<span class=${`status ${healthTone(server.health.status)}`}>${pluginsMessages.t("health", { status: server.health.status })}</span>`}
      </div>
    `;
  }

  renderRecoveryCommands(): TemplateResult | typeof nothing {
    const runtime = this.view.pluginsResponse?.serverRuntime;
    const responseRecovery = runtime?.status === "incompatible" && !this.view.recoveryCommandsSupported ? undefined : runtime?.recovery;
    const recovery = responseRecovery ?? (this.view.recoveryCommandsSupported ? PI_WEB_PLUGIN_RECOVERY_COMMANDS : undefined);
    if (recovery === undefined) return nothing;
    return html`
      <details class="recovery"><summary>${pluginsMessages.t("recoveryTitle", { target: this.target })}</summary>
      <aside class="ui-settings-summary" aria-label=${pluginsMessages.t("recoveryAria")}>
        <small>${pluginsMessages.t("recoveryHelp", { target: this.target })}</small>
        <small>${pluginsMessages.rich("recoveryRestart", { code })}</small>
        <span>${pluginsMessages.t("showSafe")}</span><code dir="ltr">${recovery.showSafeStart}</code>
        <span>${pluginsMessages.t("bundledOnly")}</span><code dir="ltr">${recovery.bundledOnly}</code>
        <span>${pluginsMessages.t("noServer")}</span><code dir="ltr">${recovery.noServerPlugins}</code>
        <span>${pluginsMessages.t("clearSafe")}</span><code dir="ltr">${recovery.clearSafeStart}</code>
      </aside></details>
    `;
  }

  private async togglePlugin(plugin: SettingsPluginRow, event: Event): Promise<void> {
    const enabled = event.target instanceof HTMLInputElement ? event.target.checked : plugin.enabled;
    await this.view.onTogglePlugin?.(plugin.id, enabled);
  }
}

export const settingsPluginStyles = css`
    .plugin-note { color: var(--pi-muted); }
    .plugin-main { min-width: 0; display: grid; gap: 5px; }
    .plugin-main > strong, .plugin-main > small:not(.command) { overflow-wrap: anywhere; }
    .plugin-main small { color: var(--pi-muted); }
    .diagnostic { color: var(--pi-text) !important; }
    .command { line-height: 1.5; }
    .status-list { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 2px; }
    .status { border: 1px solid var(--pi-border-muted); border-radius: 999px; padding: 2px 7px; color: var(--pi-muted); font-size: 11px; line-height: 1.3; }
    .status.success { border-color: var(--pi-success-border); color: var(--pi-success); background: var(--pi-success-surface); }
    .status.warning { border-color: var(--pi-warning-border); color: var(--pi-text); background: var(--pi-warning-surface); }
    .status.error { border-color: var(--pi-danger); color: var(--pi-danger); }
    .toggle { justify-content: center; min-block-size: 44px; min-inline-size: 44px; }
    .toggle input { appearance: none; inline-size: 32px; block-size: 18px; border-radius: 12px; background: var(--pi-muted); padding: 3px; cursor: pointer; }
    .toggle input::before { content: ''; display: block; background: var(--pi-surface); block-size: 12px; inline-size: 12px; border-radius: 50%; }
    .toggle input:checked { background: var(--pi-accent); }
    .toggle input:checked::before { margin-inline-start: auto; }
    .toggle:has(:disabled) { opacity: .55; cursor: not-allowed; }
    .toggle input:disabled { cursor: not-allowed; }
    @media (forced-colors: active) { .toggle input { appearance: auto; } }
    .recovery > summary { padding: 12px 16px; color: var(--pi-muted); cursor: pointer; }
    .recovery small { color: var(--pi-muted); line-height: 1.4; }
    .recovery code { display: block; width: fit-content; max-width: 100%; }

`;

export function groupSettingsPlugins(packages: readonly PiPackageInfo[], plugins: readonly SettingsPluginRow[]): {
  byPackage: ReadonlyMap<PiPackageInfo, SettingsPluginRow[]>;
  ungrouped: SettingsPluginRow[];
} {
  const packagesBySource = new Map<string, PiPackageInfo | undefined>();
  const key = (scope: string, source: string) => `${scope}:${source}`;
  for (const pkg of packages) {
    const id = key(pkg.scope, pkg.source);
    // Duplicate settings entries do not give us a unique package to attach to.
    packagesBySource.set(id, packagesBySource.has(id) ? undefined : pkg);
  }
  const byPackage = new Map<PiPackageInfo, SettingsPluginRow[]>();
  const ungrouped: SettingsPluginRow[] = [];
  for (const plugin of plugins) {
    const pkg = plugin.discovered && !plugin.configOnly && !plugin.conflict
      ? packagesBySource.get(key(plugin.scope, plugin.source)) : undefined;
    if (pkg === undefined) {
      ungrouped.push(plugin);
      continue;
    }
    const rows = byPackage.get(pkg);
    if (rows === undefined) byPackage.set(pkg, [plugin]);
    else rows.push(plugin);
  }
  return { byPackage, ungrouped };
}

export function settingsPluginRows(
  response: PiWebPluginsResponse | undefined,
  config: PiWebConfigResponse | undefined,
): SettingsPluginRow[] {
  const configuredPlugins = config?.config.plugins ?? {};
  const rows = (response?.plugins ?? []).map((plugin): SettingsPluginRow => {
    const configured = configuredPlugins[plugin.id];
    const enabled = plugin.required === true ? true : configured?.enabled ?? plugin.enabled;
    return {
      ...plugin,
      enabled,
      configOnly: false,
      editable: plugin.required !== true && (plugin.discovered || configured !== undefined),
    };
  });
  const knownIds = new Set(rows.map(({ id }) => id));
  for (const [id, configured] of Object.entries(configuredPlugins)) {
    if (knownIds.has(id)) continue;
    const required = id === REQUIRED_TERMINAL_PLUGIN_ID;
    rows.push({
      id,
      ...(required ? { required: true as const } : {}),
      source: "config",
      scope: "local",
      machineSpecific: false,
      enabled: required || configured.enabled !== false,
      discovered: false,
      conflict: false,
      configOnly: true,
      editable: !required,
    });
  }
  return rows.sort((left, right) => left.id.localeCompare(right.id));
}

function serverStateTone(state: NonNullable<PiWebPluginInfo["server"]>["state"]): "success" | "warning" | "error" | "neutral" {
  switch (state) {
    case "active": return "success";
    case "disabled":
    case "missing": return "warning";
    case "failed":
    case "incompatible": return "error";
    case "unknown": return "neutral";
  }
}

function healthTone(status: NonNullable<NonNullable<PiWebPluginInfo["server"]>["health"]>["status"]): "success" | "warning" | "error" {
  switch (status) {
    case "healthy": return "success";
    case "degraded": return "warning";
    case "unhealthy": return "error";
  }
}
