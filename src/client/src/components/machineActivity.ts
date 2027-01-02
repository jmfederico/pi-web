import { html, nothing, type TemplateResult } from "lit";
import { CORE_STATUS_FLAGS, rollUpStatusFlags, type MachineStatusSnapshot, type StatusFlags } from "../../../shared/machineStatus";
import type { Machine, MachineHealth, MachineStatus } from "../api";
import { machineMessages as messages } from "../machineMessages";
import { hasStatusUnread, interventionRequiredLabel, statusWorkKind } from "./activityBadge";

interface MachineActivitySource {
  machines: Machine[];
  statuses: Record<string, MachineHealth>;
  statusSnapshots: Record<string, MachineStatusSnapshot>;
}

export interface MachineActivityCue {
  readonly needsInput: boolean;
  readonly unread: boolean;
  readonly work: "working" | "terminal" | undefined;
  readonly label: string;
}

export function machineStatus(machine: Machine, statuses: Record<string, MachineHealth>): MachineStatus {
  return statuses[machine.id]?.status ?? machine.status ?? "unknown";
}

// Offline machines retain unread attention, but their stale work flags must
// not imply that work is still running.
function hasLiveStatus(machine: Machine, source: MachineActivitySource): boolean {
  const status = machineStatus(machine, source.statuses);
  return status !== "offline" && status !== "error";
}

export function machineActivity(machine: Machine, source: MachineActivitySource): MachineActivityCue | undefined {
  const flags = source.statusSnapshots[machine.id]?.machine;
  return describeActivity(hasLiveStatus(machine, source) ? flags : undefined, hasStatusUnread(flags), false);
}

export function otherMachinesActivity(selected: Machine, source: MachineActivitySource): MachineActivityCue | undefined {
  const others = source.machines.filter((machine) => machine.id !== selected.id);
  const activeFlags = rollUpStatusFlags(others
    .filter((machine) => hasLiveStatus(machine, source))
    .map((machine) => source.statusSnapshots[machine.id]?.machine ?? {}));
  const unread = others.some((machine) => hasStatusUnread(source.statusSnapshots[machine.id]?.machine));
  return describeActivity(activeFlags, unread, true);
}

function describeActivity(flags: StatusFlags | undefined, unread: boolean, others: boolean): MachineActivityCue | undefined {
  const needsInput = flags?.[CORE_STATUS_FLAGS.interventionRequired] === true;
  const workKind = statusWorkKind(flags);
  if (!needsInput && !unread && workKind === undefined) return undefined;
  const labels = [];
  if (needsInput) labels.push(others ? messages.t("otherNeedsInput") : interventionRequiredLabel());
  if (unread) labels.push(messages.t(others ? "otherUnread" : "unread"));
  if (workKind === "session") labels.push(messages.t(others ? "otherActive" : "active"));
  if (workKind === "terminal") labels.push(messages.t(others ? "otherTerminal" : "terminal"));
  return { needsInput, unread, work: workKind === "session" ? "working" : workKind, label: labels.join(" · ") };
}

export function machineActivityDescription(...cues: (MachineActivityCue | undefined)[]): string | undefined {
  return cues.flatMap((cue) => cue === undefined ? [] : [cue.label]).join(" · ") || undefined;
}

export function renderMachineActivity(cue: MachineActivityCue | undefined, otherMachines = false): TemplateResult | undefined {
  if (cue === undefined) return undefined;
  const { needsInput, unread, work, label } = cue;
  return html`<span class=${otherMachines ? "navigation-cue other-machines-activity" : "navigation-cue"}
    role="img" title=${label} aria-label=${label} ?data-needs-input=${needsInput} ?data-unread=${unread} data-work=${work ?? nothing}>
    ${needsInput ? html`<span class="navigation-cue-ring" aria-hidden="true"></span>` : nothing}
    ${!needsInput || unread || work === "terminal" ? html`<span class="navigation-cue-center" aria-hidden="true"></span>` : nothing}
  </span>`;
}
