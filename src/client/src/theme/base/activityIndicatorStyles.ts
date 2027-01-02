import { css } from "lit";

/** Shared mark appearance; consumers own placement within their rows or controls. */
export const activityIndicatorStyles = css`
  @layer pi-web-base {
    .activity-indicator { flex: 0 0 auto; display: inline-block; width: 7px; height: 7px; background: var(--pi-success); animation: activity-pulse 1s ease-in-out infinite; }
    .activity-indicator.session { border-radius: 50%; background: var(--pi-success); }
    .activity-indicator.intervention-required { box-sizing: border-box; border: 1.5px solid var(--pi-warning); border-radius: 50%; background: transparent; animation: none; }
    .activity-indicator.terminal { border-radius: 2px; background: var(--pi-accent); }
    /* Client-side sending is distinct from daemon-owned work and intervention. */
    .activity-indicator.sending { border-radius: 50%; background: var(--pi-warning); }
    .activity-indicator.unread { border-radius: 50%; background: var(--pi-accent); animation: none; box-shadow: 0 0 0 2px color-mix(in srgb, var(--pi-accent) 20%, transparent); }
    /* Unread stays independent: wrap the activity/intervention mark, not its state. */
    .unread-ring { flex: 0 0 auto; box-sizing: border-box; display: inline-grid; place-items: center; width: 9px; height: 9px; border: 1.5px solid var(--pi-accent); border-radius: 50%; }
    .unread-ring .activity-indicator { width: 5px; height: 5px; }
    /* Keep attention rings static while concurrent work pulses inside them. */
    .activity-indicator.intervention-required.with-work { display: inline-grid; place-items: center; width: 9px; height: 9px; }
    .intervention-required.with-work > .activity-indicator { width: 5px; height: 5px; }
    .unread-ring.with-intervention-work { width: 13px; height: 13px; }
    @keyframes activity-pulse { 0%, 100% { transform: scale(.75); opacity: .55; } 50% { transform: scale(1.2); opacity: 1; } }

    /* Shared compound mark: ring for attention, fill for unread, motion for work. */
    .navigation-cue { position: relative; display: inline-grid; place-items: center; flex: none; inline-size: 9px; block-size: 9px; }
    .navigation-cue-ring { position: absolute; inset: 0; border: 1.25px solid var(--pi-warning); border-radius: 50%; }
    .navigation-cue-center { box-sizing: border-box; inline-size: 7px; block-size: 7px; border: 1px solid var(--navigation-cue-work-color, var(--pi-accent)); border-radius: 50%; }
    .navigation-cue[data-needs-input] .navigation-cue-center { inline-size: 3.5px; block-size: 3.5px; }
    .navigation-cue[data-unread] .navigation-cue-center { border: 0; background-color: var(--pi-accent); }
    .navigation-cue[data-work="working"] { --navigation-cue-work-color: var(--pi-success); }
    .navigation-cue[data-work="sending"] { --navigation-cue-work-color: var(--pi-warning); }
    .navigation-cue[data-work="terminal"] .navigation-cue-center { border-radius: 1px; }
    @media (prefers-reduced-motion: no-preference) {
      .navigation-cue[data-work] { animation: navigation-cue-pulse 1.15s ease-in-out infinite; }
    }
    @keyframes navigation-cue-pulse {
      0%, 100% { transform: scale(.88); opacity: .8; }
      50% { transform: scale(1.12); opacity: 1; }
    }
  }
`;
