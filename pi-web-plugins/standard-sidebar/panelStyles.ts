import { css } from "lit";

export const panelStyles = css`
  @layer pi-web-base {
  :host { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: hidden; color: var(--pi-text); }
  .navigation-sections { display: flex; flex-direction: column; flex: 1 1 0px; min-height: 0; }
  section { box-sizing: border-box; display: flex; flex-direction: column; flex: 1 1 0px; min-height: 44px; overflow: hidden; border-bottom: 1px solid var(--pi-border-muted); }
  /* Compact mode gives its single open section the remaining height. Only
     expanded desktop projects/workspaces size to content or a saved height. */
  .navigation-sections:not([data-mobile]) > section[data-collapsed="false"]:is([data-ui-context="projects"], [data-ui-context="workspaces"]) {
    flex: 0 1 auto;
    max-height: calc(100% / 3);
    &[data-manual-size] { height: var(--manual-height); max-height: none; }
  }
  section[data-collapsed="true"] { flex: 0 0 auto; min-height: auto; max-height: none; border-bottom: 0; }
  h2, h3 { margin: 0; font-size: 12px; color: var(--pi-muted); text-transform: uppercase; }
  h2.ui-toolbar, h3.ui-toolbar { background: var(--pi-surface); border-bottom-color: var(--pi-border); flex-wrap: nowrap; }
  h3:not(.ui-toolbar) { padding: 8px 10px 4px; }
  section > h2 { flex: 0 0 auto; }
  .ui-toolbar > .section-toggle { justify-content: flex-start; gap: 8px; text-align: start; }
  .section-title { display: grid; gap: 2px; min-width: 0; }
  .section-chevron { display: inline-block; inline-size: 1em; }
  .section-count, .section-unread { flex: 0 0 auto; align-self: center; padding-inline: 6px; font-size: inherit; text-transform: none; }
  .section-unread { color: var(--pi-accent); }
  .section-name, .section-selected { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .section-selected { color: var(--pi-text); font-size: 12px; font-weight: 600; line-height: 1.25; text-transform: none; }
  .list-body { min-height: 0; flex: 1 1 auto; overflow: auto; }
  .list-status, .list-error { margin: 0; padding: 10px; color: var(--pi-muted); }
  .list-error { color: var(--pi-danger); }
  .action-row { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; border-bottom: 1px solid var(--pi-border-muted); cursor: pointer; }
  .action-row.list-drag-preview { position: fixed; grid-template-columns: minmax(0, 1fr); }
  [data-reorderable="true"] { user-select: none; -webkit-touch-callout: none; }
  .action-row:last-child { border-bottom: 0; }
  .action-row:not(.selected):hover { background: var(--pi-surface-hover); }
  .action-row:focus-visible { outline: 2px solid var(--pi-accent); outline-offset: -2px; }
  .action-row.selected { background: var(--pi-selection-bg); box-shadow: inset 3px 0 0 var(--pi-accent); }
  [data-selected="true"] { box-shadow: inset 3px 0 0 var(--pi-accent); }
  .action-main { position: relative; display: flex; gap: 6px; align-items: center; min-width: 0; padding: 10px; padding-inline-start: calc(19px + var(--depth, 0) * 16px + var(--agent-offset, 0px)); }
  .action-row[data-expanded] { border-bottom: 0; }
  .action-row[data-expanded] .action-main { padding-bottom: 6px; }
  [data-ui-context="sessions"] [data-unread="true"]:not(.intervention-required) .ui-nav-row-label { color: var(--pi-text-bright); font-weight: 650; }
  .row-text { display: grid; min-width: 0; gap: 3px; }
  .pending-session { display: grid; gap: 3px; border-bottom: 1px dashed var(--pi-border); }
  .row-title, .ui-nav-row-meta, .row-labels { display: flex; align-items: baseline; gap: 5px; min-inline-size: 0; }
  .row-title > .ui-nav-row-label { min-inline-size: 0; }
  .removal-status, .depth-badge { flex: 0 0 auto; white-space: nowrap; }
  .removal-status { color: var(--pi-warning); }
  .removal-status[data-status="failed"] { color: var(--pi-danger); }
  .orphan-marker { color: var(--pi-dim); }
  .depth-badge { border: 1px solid var(--pi-border); border-radius: 999px; padding-inline: 5px; color: var(--pi-muted); font-size: 11px; }
  .ui-nav-row-label, .ui-nav-row-meta, .ui-nav-row-meta > bdi, .row-labels { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ui-nav-row-meta > bdi { min-inline-size: 0; }
  .ui-nav-row-meta:has(.row-labels) > bdi { flex: 0 0 auto; }
  .row-labels > * { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; }
  .ui-nav-row-meta, [data-archived="true"] .ui-nav-row-label { color: var(--pi-muted); }
  .workspace-label-link { color: var(--pi-accent); text-decoration: none; }
  .workspace-label-link:hover, .workspace-label-link:focus-visible { text-decoration: underline; }
  .row-indicator { position: absolute; inset-inline-start: calc(6px + var(--depth, 0) * 16px + var(--agent-offset, 0px)); }
  /* Preserve the compact tree disclosure without shrinking its full-width hit area. */
  .ui-button.agent-toggle {
    --ui-control-size: 24px;
    --ui-control-padding: 2px 16px;
    position: relative;
    display: flex;
    justify-content: flex-start;
    inline-size: 100%;
    padding-inline-start: calc(35px + var(--depth, 0) * 16px + var(--agent-offset, 0px));
    text-align: start;
  }
  .agent-toggle-label { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .agent-toggle::before { content: ""; position: absolute; top: 0; bottom: 50%; inset-inline-start: calc(19px + var(--depth, 0) * 16px + var(--agent-offset, 0px)); width: 10px; border-inline-start: 1px solid var(--pi-border-muted); border-bottom: 1px solid var(--pi-border-muted); pointer-events: none; }
  .agent-toggle[aria-expanded="false"]:not(:last-child) { box-shadow: inset 0 -1px var(--pi-border-muted); }
  .bulk-toolbar { position: sticky; top: 0; z-index: 1; background: var(--pi-bg); justify-content: flex-start; flex-wrap: wrap; }
  }
`;
