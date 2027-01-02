import { html, nothing, svg } from "lit";
import type { PluginNavigationRowAttention } from "@jmfederico/pi-web/plugin-api";
import { rolledUpSidebarAttention, sidebarCue, sidebarNeedsInput, type SidebarAttention } from "../sidebarAttention.js";
import type { ProjectTreeMessages } from "./projectTree.messages.js";

const paths = {
  tree: svg`<rect x="3" y="3" width="5" height="5" rx="1"/><rect x="12" y="10" width="8" height="4" rx="1"/><rect x="12" y="17" width="8" height="4" rx="1"/><path d="M5.5 8v9a2 2 0 0 0 2 2H12m-6.5-7H12"/>`,
  project: svg`<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M8 6V4h8v2M4 10h16"/>`,
  workspace: svg`<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>`,
  mainWorkspace: svg`<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>`,
  session: svg`<path d="M20 14a2 2 0 0 1-2 2h-7l-4 3v-3H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z"/>`,
  plus: svg`<path d="M12 5v14M5 12h14"/>`,
  archive: svg`<rect x="3" y="4.5" width="18" height="4" rx="1"/><path d="M5 8.5v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-10m-9 4h4"/>`,
  select: svg`<rect x="4.5" y="4.5" width="15" height="15" rx="2"/><path d="m8 12 2.5 2.5L16 9"/>`,
  refresh: svg`<path d="M19.5 11a7.5 7.5 0 1 0-2.2 6.3M19.5 6v5h-5"/>`,
  pin: svg`<path d="M15 4H9l1 5-3 3v2h10v-2l-3-3zm-3 10v6"/>`,
};

export function treeIcon(name: keyof typeof paths) {
  return html`<svg aria-hidden="true" data-icon=${name} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
}

type BranchIcon = "project" | "workspace" | "mainWorkspace";

export function branchIcon(kind: BranchIcon, attention: PluginNavigationRowAttention | undefined, text: ProjectTreeMessages) {
  const rollup = rolledUpSidebarAttention(attention);
  const labels = [];
  if (rollup.needsInput === true) labels.push(text.t("needsInput"));
  if (rollup.unread) labels.push(text.t("unread"));
  if (rollup.activity === "working") labels.push(text.t("running"));
  if (rollup.activity === "terminal") labels.push(text.t("terminalActive"));
  return { label: labels.join(" · "), icon: statusGlyph(kind, rollup) };
}

export function statusGlyph(kind: BranchIcon | "session" | "pin", attention: SidebarAttention, label = "") {
  const session = kind === "session" || kind === "pin";
  const mark = sidebarCue(attention);
  return html`<span class=${`status-glyph${session ? " session-icon" : ""}`} ?data-mark=${mark !== nothing}
    ?data-unread-only=${attention.unread && !sidebarNeedsInput(attention)}
    role=${label ? "img" : nothing} aria-label=${label || nothing} title=${label || nothing}>
    ${treeIcon(kind)}${mark === nothing ? nothing : html`<span class="corner-cue" aria-hidden="true">${mark}</span>`}
  </span>`;
}
