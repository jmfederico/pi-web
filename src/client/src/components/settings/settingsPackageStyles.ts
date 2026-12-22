import { css } from "lit";

export const packageStyles = css`
  :host { display: block; overflow-wrap: anywhere; container-type: inline-size; }
  .package-toolbar, .source { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .package-toolbar { padding: 12px 16px; }
  .package-toolbar input { flex: 1 1 130px; min-inline-size: 0; }
  .package-toolbar select { max-inline-size: 36%; }
  .update-check-status:not(:empty), .update-check-error { padding: 0 16px 12px; font-size: 13px; }
  .update-check-status, small, .columns, h3 { color: var(--pi-muted); }
  .error, .danger { color: var(--pi-danger); }
  .warning { color: var(--pi-text); background: var(--pi-warning-surface); }
  section { --columns: minmax(0, 1fr) minmax(104px, 22%) 90px 80px 40px; --height: 48px; }
  article, .columns, summary { display: grid; grid-template-columns: var(--columns); align-items: center; }
  article, .columns, h3 { padding-inline: 16px 4px; border-block-end: 1px solid var(--pi-border-muted); }
  .columns, h3 { font-size: 12px; font-weight: 500; padding-block: 8px; margin: 0; }
  .columns span:last-child { grid-column: -3; text-align: center; }
  details.package-management { grid-area: 1 / 1 / 2 / -1; min-inline-size: 0; }
  summary { min-block-size: var(--height); cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary:hover strong, summary:focus-visible strong, details[open] summary strong { color: var(--pi-accent); }
  summary strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-inline-end: 8px; font-size: 14px; font-weight: 500; }
  summary > span { grid-column: -2; text-align: center; font-size: 18px; }
  .action, .web { grid-row: 1; z-index: 1; align-self: start; min-block-size: var(--height); display: grid; place-items: center; }
  .action { grid-column: 3; }
  .action:empty { display: none; }
  .web { grid-column: 4; }
  .action button, .web button { max-inline-size: 100%; white-space: normal; padding-inline: 6px; }
  .package-details, form { display: grid; min-inline-size: 0; gap: 8px; }
  .package-details { padding: 4px 12px 16px 0; }
  .package-details > .ui-settings-actions { justify-content: flex-start; }
  code { color: var(--pi-text); font: 12px var(--pi-mono, monospace); overflow-wrap: anywhere; }
  dialog, [popover] { box-sizing: border-box; background: var(--pi-surface); color: var(--pi-text); border: 1px solid var(--pi-border-muted); border-radius: 8px; width: min(460px, 92vw); padding: 16px; max-height: 85dvh; }
  dialog::backdrop { background: rgb(0 0 0 / .45); }
  [popover] { width: min(320px, 92vw); }
  .plugin-option, .dialog-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  form input { min-width: 0; width: 100%; box-sizing: border-box; }
  form button[type=submit] { justify-self: end; }
  #package-source-error:empty { display: none; }
  @container (max-width: 540px) {
    section { --columns: minmax(0, 1fr) 76px 64px 36px; --height: 56px; }
    .columns { padding-block: 4px; padding-inline-start: 10px; }
    .columns span:nth-child(2) { display: none; }
    summary { grid-template-rows: 1fr 1fr; }
    summary strong { align-self: end; }
    summary small { grid-column: 1; grid-row: 2; align-self: start; }
    summary small:empty { display: none; }
    summary:has(small:empty) strong, summary > span { grid-row: 1 / 3; align-self: center; }
    .action { grid-column: 2; }
    .web { grid-column: 3; }
    .package-toolbar { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 36%); padding: 8px; }
    .package-toolbar select { max-inline-size: 100%; }
    .package-toolbar .ui-button { justify-content: center; }
    article { padding-inline-start: 10px; }
  }
`;
