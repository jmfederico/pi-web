// Skeleton of a PI WEB plugin: metadata plus contribution definitions.
//
// Everything the bundled Info panel and action actually render lives in
// infoInternals.ts. That file is replaceable implementation detail — when
// copying this plugin as a starting point, keep this file's shape and swap
// the internals for your own.

import type { PiWebPluginV6 } from "@jmfederico/pi-web/plugin-api";
import { createInfoContent } from "./infoInternals.js";

const plugin = {
  apiVersion: 6,
  name: "Info Plugin",
  activate: ({ html, svg, localization }) => {
    const { messages, copyDiagnostics, renderInfoPanel } = createInfoContent(localization);
    return { contributions: {
      actions: [
        {
          id: "copy-diagnostics",
          get title() { return messages.t("copyDiagnostics"); },
          get description() { return messages.t("copyDescription"); },
          get group() { return messages.t("info"); },
          run: (context) => copyDiagnostics(context),
        },
      ],
      workspaceLabels: [
        {
          id: "workspace.kind-label",
          order: 100,
          items: (context) => [{ type: "text", text: context.workspace.provider?.pluginId ?? messages.t("folder"), title: context.workspace.path }],
        },
      ],
      applicationPanels: [
        {
          id: "workspace.info",
          get title() { return messages.t("info"); },
          icon: svg`
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9"></circle>
              <path d="M12 11v5"></path>
              <path d="M12 8h.01"></path>
            </svg>
          `,
          order: 1000,
          render: (context) => renderInfoPanel(html, context),
        },
      ],
    } };
  },
} satisfies PiWebPluginV6;

export default plugin;
