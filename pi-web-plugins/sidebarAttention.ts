import { html, nothing } from "lit";
import type { PluginNavigationRowAttention, PluginSessionAttention } from "@jmfederico/pi-web/plugin-api";

export interface SidebarAttention {
  readonly activity: PluginSessionAttention["activity"] | "terminal";
  readonly unread: boolean;
  readonly needsInput?: boolean;
  readonly busy?: boolean;
}

export function rolledUpSidebarAttention(rollup: PluginNavigationRowAttention | undefined): SidebarAttention {
  return {
    activity: rollup?.work === "session" ? "working" : rollup?.work ?? "idle",
    unread: rollup?.unread ?? false,
    needsInput: rollup?.needsInput ?? false,
  };
}

export function sidebarNeedsInput({ activity, needsInput }: SidebarAttention): boolean {
  return needsInput === true || activity === "needs-input";
}

export function sidebarWork({ activity, busy }: SidebarAttention): "working" | "sending" | "terminal" | undefined {
  if (activity === "working" || activity === "sending" || activity === "terminal") return activity;
  return busy === true ? "working" : undefined;
}

/** A single mark encodes attention as an outline, unread as fill, and work as motion. */
export function sidebarCue(attention: SidebarAttention) {
  const needsInput = sidebarNeedsInput(attention);
  const work = sidebarWork(attention);
  const { unread } = attention;
  if (!needsInput && !unread && work === undefined) return nothing;
  return html`<span class="navigation-cue" aria-hidden="true" ?data-needs-input=${needsInput} ?data-unread=${unread} data-work=${work ?? nothing}>
    ${needsInput ? html`<span class="navigation-cue-ring"></span>` : nothing}
    ${!needsInput || unread || work === "terminal" ? html`<span class="navigation-cue-center"></span>` : nothing}
  </span>`;
}
