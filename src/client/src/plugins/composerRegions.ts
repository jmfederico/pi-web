import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { ComposerRegionContext, ComposerRegionContribution } from "../../../plugin-api";

/** Keep a contribution's DOM local to one conversation and isolate renderer failures. */
export function renderComposerRegions(regions: readonly ComposerRegionContribution[], target: ComposerRegionContext) {
  const context = Object.freeze({ machineId: target.machineId, sessionId: target.sessionId });
  return repeat(regions, ({ id }) => JSON.stringify([context.machineId, context.sessionId, id]), (region) => {
    try {
      const content = region.render(context, repeat);
      return content === undefined ? nothing : html`<div slot=${`${region.placement}-composer`}>${content}</div>`;
    } catch (error) {
      console.warn(`PI WEB composer region ${region.id} failed`, error);
      return nothing;
    }
  });
}
