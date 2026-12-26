import { html, type TemplateResult } from "lit";
import { rollUpStatusFlags, type MachineStatusSnapshot } from "../../../shared/machineStatus";
import type { Machine, MachineHealth, MachineStatus } from "../api";
import { machineMessages as messages } from "../machineMessages";
import { hasStatusUnread, renderActivityIndicator, statusActivityKind, statusWorkKind } from "./activityBadge";

interface MachineActivitySource {
  machines: Machine[];
  statuses: Record<string, MachineHealth>;
  statusSnapshots: Record<string, MachineStatusSnapshot>;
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

export function renderMachineActivity(machine: Machine, source: MachineActivitySource): TemplateResult | undefined {
  const flags = source.statusSnapshots[machine.id]?.machine;
  const kind = hasLiveStatus(machine, source) ? statusActivityKind(flags) : undefined;
  const unreadLabel = hasStatusUnread(flags) ? messages.t("unread") : undefined;
  const workKind = kind === undefined ? undefined : statusWorkKind(flags);
  return renderActivityIndicator(kind, workKind === "terminal" ? messages.t("terminal") : messages.t("active"), unreadLabel, workKind);
}

export function renderOtherMachinesActivity(selected: Machine, source: MachineActivitySource): TemplateResult | undefined {
  const others = source.machines.filter((machine) => machine.id !== selected.id);
  const activeFlags = rollUpStatusFlags(others
    .filter((machine) => hasLiveStatus(machine, source))
    .map((machine) => source.statusSnapshots[machine.id]?.machine ?? {}));
  const unread = others.some((machine) => hasStatusUnread(source.statusSnapshots[machine.id]?.machine));
  const kind = statusActivityKind(activeFlags);
  const workKind = statusWorkKind(activeFlags);
  const indicator = renderActivityIndicator(kind,
    workKind === "terminal" ? messages.t("otherTerminal") : messages.t("otherActive"),
    unread ? messages.t("otherUnread") : undefined, workKind);
  return indicator === undefined ? undefined : html`<span class="other-machines-activity">${indicator}</span>`;
}
