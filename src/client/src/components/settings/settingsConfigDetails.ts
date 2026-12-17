import { html, type TemplateResult } from "lit";
import type { PiWebConfigResponse } from "../../api";
import { frameMessages as messages } from "./settingsAppearanceMessages";

export { frameMessages as settingsConfigDetailsMessages } from "./settingsAppearanceMessages";

export function renderSettingsConfigFile(config: Pick<PiWebConfigResponse, "path" | "exists">): TemplateResult {
  return html`
    <div>
      <dt>${messages.t("configFile")}</dt>
      <dd>
        <bdi dir="ltr" class="ui-settings-detail-value--path">${config.path}</bdi>
        ${config.exists ? null : html`<small class="ui-settings-field-note">${messages.t("createFile")}</small>`}
      </dd>
    </div>
  `;
}
