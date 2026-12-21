import { KNOWN_AUTO_INSTALLABLE_PI_PACKAGES, type KnownAutoInstallablePiPackage } from "./knownAutoInstallPiPackages.js";

/** Catalog metadata is shared with auto-install entries, but catalog membership grants no auto-install permission. */
export type KnownPiPackage = KnownAutoInstallablePiPackage;

/** Shipped packages offered by Settings. Optional entries must stay out of the auto-install allowlist. */
export const KNOWN_PI_PACKAGES: readonly KnownPiPackage[] = [
  ...KNOWN_AUTO_INSTALLABLE_PI_PACKAGES,
  {
    id: "@jmfederico/pi-relay-beta",
    label: "Single-session Relay (beta)",
    description: "Browse Relay charters and status, and continue across fresh contexts in one conversation. Remove the older Relays package before installing: both provide /relay and /relay-worktree.",
    shippedPathSegments: ["dist", "pi-packages", "relays-beta"],
  },
  {
    id: "@jmfederico/pi-web-scheduled-tasks",
    label: "Scheduled agent tasks (beta)",
    description: "Agent-managed schedules and a persistent execution ledger. Disabled by default.",
    shippedPathSegments: ["dist", "pi-packages", "scheduled-tasks"],
  },
];
