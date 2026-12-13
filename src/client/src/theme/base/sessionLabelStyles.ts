import { css } from "lit";

export const sessionLabelStyles = css`
  @layer pi-web-base {
    a.session-label-item { color: var(--pi-accent); text-decoration: none; }
    a.session-label-item:hover, a.session-label-item:focus-visible { text-decoration: underline; }
  }
`;
