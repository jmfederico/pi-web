// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";
import type { Machine, MachineHealth, MachineStatus } from "../api";
import type { MachineStatusSnapshot } from "../../../shared/machineStatus";
import { machineStatusSnapshot } from "../machineStatus.testSupport";
import { installPopoverFake } from "./anchoredPopup.testSupport";
installPopoverFake();
import { canRemoveMachine, MachineList } from "./MachineList";

afterEach(() => {
  document.body.replaceChildren();
});

describe("canRemoveMachine", () => {
  it("only allows remote machines to be removed from the machine list", () => {
    expect(canRemoveMachine(machine("local", "local"))).toBe(false);
    expect(canRemoveMachine(machine("remote-a", "remote"))).toBe(true);
  });
});

it("offers name editing only for remote machines", async () => {
  const remote = machine("remote-a", "remote");
  const list = await mountMachineList([machine("local", "local"), remote]);
  const edited: Machine[] = [];
  list.onEdit = (machine) => { edited.push(machine); };
  await list.updateComplete;
  rowFor(list, "local").querySelector<HTMLButtonElement>(".action-menu-toggle")?.click();
  await list.updateComplete;
  expect([...list.shadowRoot?.querySelectorAll(".ui-menu-item") ?? []].some((button) => button.textContent === "Edit display name")).toBe(false);
  rowFor(list, "remote-a").querySelector<HTMLButtonElement>(".action-menu-toggle")?.click();
  await list.updateComplete;
  const edit = [...(list.shadowRoot?.querySelectorAll<HTMLButtonElement>(".ui-menu-item") ?? [])].find((button) => button.textContent === "Edit display name");
  expect(edit).toBeDefined();
  edit?.click();
  await list.updateComplete;
  expect(edited).toEqual([remote]);
  expect(list.shadowRoot?.querySelector(".action-menu-panel")).toBeNull();
});

it("shows native remote-machine actions and reconciles dismissal before reopening", async () => {
  const list = await mountMachineList([machine("local", "local"), machine("remote-a", "remote")]);
  list.onRemove = () => undefined; await list.updateComplete;
  const trigger = rowFor(list, "remote-a").querySelector<HTMLButtonElement>(".action-menu-toggle");
  if (!trigger) throw new Error("Missing remote actions trigger");
  trigger.click(); await list.updateComplete;
  const panel = list.shadowRoot?.querySelector<HTMLElement>("[popover]");
  expect(panel?.getRootNode()).toBe(list.shadowRoot);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  panel?.hidePopover(); await list.updateComplete;
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(list.shadowRoot?.querySelector("[popover]")).toBeNull();
  trigger.click(); await list.updateComplete;
  expect(list.shadowRoot?.querySelector("[popover]")).not.toBeNull();
});

describe("machine status indicator", () => {
  it("combines attention, unread and work until the machine goes offline", async () => {
    const list = await mountMachineList([machine("remote-a", "remote")], {
      "remote-a": machineStatusSnapshot({ machine: { "core:working": true, "core:intervention-required": true, "core:unread": true } }),
    });
    const row = rowFor(list, "remote-a");
    expect(row.querySelector('.navigation-cue[data-needs-input][data-unread][data-work="working"]')).not.toBeNull();

    list.statuses = { "remote-a": machineHealth("remote-a", "offline") };
    await list.updateComplete;
    expect(row.querySelector(".navigation-cue:is([data-needs-input], [data-work])")).toBeNull();
    expect(unreadDot(row)).not.toBeNull();
  });

  it("shows an unread dot only on machines whose snapshot reports unread, including offline ones", async () => {
    const list = await mountMachineList(
      [machine("local", "local"), machine("remote-a", "remote"), machine("remote-b", "remote")],
      {
        "remote-a": machineStatusSnapshot({ machine: { "core:unread": true } }),
        "remote-b": machineStatusSnapshot({ machine: { "core:unread": true } }),
      },
      { "remote-b": machineHealth("remote-b", "offline") },
    );

    expect(unreadDot(rowFor(list, "local"))).toBeNull();
    const remoteDot = unreadDot(rowFor(list, "remote-a"));
    expect(remoteDot).not.toBeNull();
    expect(remoteDot?.getAttribute("title")).toBe("Unread sessions on this machine");
    // Stale-but-present counts: an offline machine keeps its last-known unread state.
    expect(unreadDot(rowFor(list, "remote-b"))).not.toBeNull();
  });

  it("clears the dot once a newer snapshot reports nothing unread", async () => {
    const list = await mountMachineList([machine("local", "local")], { local: machineStatusSnapshot({ machine: { "core:unread": true } }) });
    expect(list.shadowRoot?.querySelector(".navigation-cue[data-unread]")).not.toBeNull();

    list.statusSnapshots = { local: machineStatusSnapshot({ revision: 2 }) };
    await list.updateComplete;

    expect(list.shadowRoot?.querySelector(".navigation-cue")).toBeNull();
  });

  it("shows one mark for work and unread on the same machine", async () => {
    const list = await mountMachineList(
      [machine("local", "local"), machine("remote-a", "remote")],
      {
        local: machineStatusSnapshot({ machine: { "core:working": true, "core:unread": true } }),
        "remote-a": machineStatusSnapshot({ machine: { "core:terminal": true, "core:unread": true } }),
      },
    );

    const local = rowFor(list, "local").querySelectorAll(".navigation-cue");
    expect(local).toHaveLength(1);
    expect(local[0]?.matches('[data-unread][data-work="working"]')).toBe(true);
    expect(local[0]?.getAttribute("title")).toBe("Unread sessions on this machine · Machine active");

    const remote = rowFor(list, "remote-a").querySelector('.navigation-cue[data-unread][data-work="terminal"]');
    expect(remote?.getAttribute("title")).toBe("Unread sessions on this machine · Machine terminal active");
  });

  it("shows no indicator at all for a machine that publishes no snapshot", async () => {
    const list = await mountMachineList(
      [machine("local", "local"), machine("remote-a", "remote")],
      { "remote-a": machineStatusSnapshot({ machine: { "core:working": true } }) },
    );

    expect(rowFor(list, "local").querySelector(".navigation-cue")).toBeNull();
    expect(rowFor(list, "remote-a").querySelector('.navigation-cue[data-work="working"]')).not.toBeNull();
  });

  it("still lights a row from a flag id this build does not know", async () => {
    const list = await mountMachineList([machine("local", "local")], { local: machineStatusSnapshot({ machine: { "core:future": true } }) });

    expect(rowFor(list, "local").querySelector('.navigation-cue[data-work="working"]')).not.toBeNull();
  });

  it("hides the work dot while a machine is unreachable", async () => {
    const list = await mountMachineList(
      [machine("remote-a", "remote")],
      { "remote-a": machineStatusSnapshot({ machine: { "core:working": true } }) },
      { "remote-a": machineHealth("remote-a", "offline") },
    );

    expect(rowFor(list, "remote-a").querySelector(".navigation-cue")).toBeNull();
  });
});

async function mountMachineList(
  machines: Machine[],
  statusSnapshots: Record<string, MachineStatusSnapshot> = {},
  statuses: Record<string, MachineHealth> = {},
): Promise<MachineList> {
  const list = new MachineList();
  list.machines = machines;
  list.statusSnapshots = statusSnapshots;
  list.statuses = statuses;
  document.body.append(list);
  await list.updateComplete;
  return list;
}

function rowFor(list: MachineList, machineName: string): Element {
  const rows = [...(list.shadowRoot?.querySelectorAll(".machine-row") ?? [])];
  const row = rows.find((candidate) => candidate.textContent.includes(machineName));
  if (row === undefined) throw new Error(`Expected a machine row for ${machineName}`);
  return row;
}

function unreadDot(row: Element): Element | null {
  return row.querySelector(".navigation-cue[data-unread]");
}

function machine(id: string, kind: Machine["kind"]): Machine {
  return {
    id,
    name: id,
    kind,
    createdAt: "2026-06-04T00:00:00.000Z",
    updatedAt: "2026-06-04T00:00:00.000Z",
  };
}

function machineHealth(machineId: string, status: MachineStatus): MachineHealth {
  return { machineId, ok: status === "online", checkedAt: "2026-06-04T00:00:00.000Z", status };
}
