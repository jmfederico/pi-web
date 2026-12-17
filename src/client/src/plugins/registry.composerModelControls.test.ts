// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import type { ComposerModelControlContribution } from "../../../plugin-api";
import { PluginRegistry } from "./registry";

it("exposes a paired control only on its machine and revokes its backend when unmounted", async () => {
  const registry = new PluginRegistry();
  const create = vi.fn<ComposerModelControlContribution["create"]>(() => document.createElement("select"));
  try {
    await registry.register({
      id: "remote-controls", machineId: "remote", machineSpecific: true, sourcePluginId: "controls",
      backendRevision: "revision", pairedChannelVersion: 1,
      plugin: { apiVersion: 5, name: "Controls", activate: () => ({ contributions: { composerModelControls: [{ id: "format", create }] } }) },
    });
    expect(registry.getComposerModelControls("local")).toEqual([]);
    const [control] = registry.getComposerModelControls("remote");
    if (control === undefined) throw new Error("Expected a remote control");
    const mount = new AbortController();
    const target = {
      machineId: "remote", projectId: "project", workspaceId: "workspace", sessionId: "session",
      model: { provider: "provider", id: "model" }, signal: mount.signal,
    };
    expect(control.create({ ...target, machineId: "local" })).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    control.create(target);
    const context = create.mock.calls[0]?.[0];
    if (context?.backend === undefined) throw new Error("Expected a paired backend");
    const { backend } = context;
    expect(backend.machineId).toBe("remote");
    expect(backend.forScope({ kind: "machine" }).openChannel).toBeTypeOf("function");
    mount.abort();
    expect(context.signal.aborted).toBe(true);
    expect(() => backend.forScope({ kind: "machine" })).toThrow();

    control.create({ ...target, signal: new AbortController().signal });
    const next = create.mock.lastCall?.[0];
    if (next === undefined) throw new Error("Expected a second mount");
    await registry.dispose();
    expect(next.signal.aborted).toBe(true);
    expect(registry.getComposerModelControls("remote")).toEqual([]);
  } finally {
    await registry.dispose();
  }
});
