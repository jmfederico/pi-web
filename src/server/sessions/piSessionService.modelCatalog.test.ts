import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime, ProjectTrustStore, SessionManager } from "../../piSdk.js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PiSessionService } from "./piSessionService.js";
import { CapturingSessionEventHub, sessionGateway, sessionRecord } from "./piSessionService.testSupport.js";

const PROVIDER = "anthropic";
const FIRST_MODEL = "claude-opus-4-6";
const DEFAULT_MODEL = "claude-sonnet-4-6";

let modelRuntime: ModelRuntime;
const tempDirs: string[] = [];

beforeAll(async () => {
  const credentials = new InMemoryCredentialStore();
  await credentials.modify(PROVIDER, () => Promise.resolve({ type: "api_key", key: "sk-test" }));
  modelRuntime = await ModelRuntime.create({ credentials, modelsPath: null, allowModelNetwork: false });
});

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

interface StartedSession {
  service: PiSessionService;
  ref: { id: string; cwd: string };
  agentDir: string;
}

async function startSessionWithSettings(settings: Record<string, unknown> | undefined): Promise<StartedSession> {
  const root = await mkdtemp(join(tmpdir(), "pi-web-model-catalog-"));
  tempDirs.push(root);
  const agentDir = join(root, "agent");
  const workspace = join(root, "workspace");
  await mkdir(agentDir, { recursive: true });
  await mkdir(workspace, { recursive: true });
  if (settings !== undefined) {
    await writeFile(join(agentDir, "settings.json"), JSON.stringify(settings));
  }
  const service = createService(agentDir);
  try {
    const created = await service.start(workspace);
    return { service, ref: { id: created.id, cwd: workspace }, agentDir };
  } catch (error) {
    await service.dispose();
    throw error;
  }
}

function createService(agentDir: string): PiSessionService {
  const gateway = sessionGateway([]);
  gateway.create = (cwd) => SessionManager.inMemory(cwd);
  return new PiSessionService(new CapturingSessionEventHub(), {
    agentDir,
    modelRuntime,
    sessionManager: gateway,
    heartbeatIntervalMs: 60_000,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Settings writes are queued behind pi's write queue; poll the file until the edit lands. */
async function persistedEnabledModels(agentDir: string): Promise<{ found: boolean; value?: unknown }> {
  let text: string;
  try {
    text = await readFile(join(agentDir, "settings.json"), "utf8");
  } catch {
    return { found: false };
  }
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) return { found: false };
  return Object.hasOwn(parsed, "enabledModels") ? { found: true, value: parsed["enabledModels"] } : { found: false };
}

async function expectPersistedEnabledModels(agentDir: string, expected: string[] | undefined): Promise<void> {
  await vi.waitFor(async () => {
    const persisted = await persistedEnabledModels(agentDir);
    if (expected === undefined) {
      expect(persisted.found).toBe(false);
    } else {
      expect(persisted).toEqual({ found: true, value: expected });
    }
  }, { timeout: 5_000 });
}

const catalogIds = (catalog: readonly { provider: string; id: string }[]): string[] => catalog.map((entry) => `${entry.provider}/${entry.id}`);

describe("PiSessionService global startup defaults", () => {
  it("reopens a saved conversation with the configured default when its previous model is gone", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-web-resume-model-"));
    tempDirs.push(root);
    const agentDir = join(root, "agent");
    const sessionDir = join(root, "sessions");
    await mkdir(agentDir);
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({
      defaultProvider: PROVIDER,
      defaultModel: FIRST_MODEL,
    }));
    const saved = SessionManager.create(root, sessionDir);
    saved.appendModelChange(PROVIDER, "claude-sonnet-4-5-20250929");
    saved.appendMessage({ role: "user", content: "Keep this conversation", timestamp: 1 });
    const path = saved.getSessionFile();
    if (path === undefined) throw new Error("Expected a persisted session");
    const id = saved.getSessionId();
    const gateway = sessionGateway([{ ...sessionRecord(id, root), path }]);
    gateway.open = (file) => SessionManager.open(file, sessionDir);
    const service = new PiSessionService(new CapturingSessionEventHub(), { agentDir, modelRuntime, sessionManager: gateway });
    try {
      await expect(service.status({ id, cwd: root })).resolves.toMatchObject({
        model: { provider: PROVIDER, id: FIRST_MODEL },
        messageCount: 1,
      });
    } finally {
      await service.dispose();
    }
  });

  it("persists each pin globally, preserves external edits, and leaves current session state unchanged", async () => {
    const { service, ref, agentDir } = await startSessionWithSettings({ defaultProvider: PROVIDER, defaultModel: DEFAULT_MODEL, defaultThinkingLevel: "low" });
    try {
      const before = await service.status(ref);
      const messages = await service.messages(ref);
      await mkdir(join(ref.cwd, ".pi"), { recursive: true });
      await writeFile(join(ref.cwd, ".pi", "settings.json"), JSON.stringify({ defaultModel: "project-model", defaultThinkingLevel: "off" }));
      expect(await service.getSessionDefaults(ref)).toEqual({ defaultProvider: PROVIDER, defaultModel: DEFAULT_MODEL, defaultThinkingLevel: "low" });
      expect(await service.setSessionDefaults(ref, { provider: PROVIDER, modelId: FIRST_MODEL })).toEqual({ defaultProvider: PROVIDER, defaultModel: FIRST_MODEL, defaultThinkingLevel: "low" });
      const path = join(agentDir, "settings.json");
      const persisted: unknown = JSON.parse(await readFile(path, "utf8"));
      if (!isRecord(persisted)) throw new Error("Expected persisted settings object");
      await writeFile(path, JSON.stringify({ ...persisted, defaultModel: DEFAULT_MODEL, customSetting: "external edit" }));
      expect(await service.setSessionDefaults(ref, { thinkingLevel: "max" })).toEqual({ defaultProvider: PROVIDER, defaultModel: DEFAULT_MODEL, defaultThinkingLevel: "max" });
      expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ defaultThinkingLevel: "max", customSetting: "external edit" });
      expect(JSON.parse(await readFile(join(ref.cwd, ".pi", "settings.json"), "utf8"))).toEqual({ defaultModel: "project-model", defaultThinkingLevel: "off" });
      const after = await service.status(ref);
      expect(after.model).toEqual(before.model);
      expect(after.thinkingLevel).toEqual(before.thinkingLevel);
      expect(await service.messages(ref)).toEqual(messages);
    } finally {
      await service.dispose();
    }
  });

  it("rejects disabled/unavailable models and malformed settings without overwriting them", async () => {
    const { service, ref, agentDir } = await startSessionWithSettings({ enabledModels: [`${PROVIDER}/${DEFAULT_MODEL}`] });
    try {
      const path = join(agentDir, "settings.json");
      const before = await readFile(path, "utf8");
      await expect(service.setSessionDefaults(ref, { provider: PROVIDER, modelId: FIRST_MODEL })).rejects.toThrow("not enabled");
      await expect(service.setSessionDefaults(ref, { provider: PROVIDER, modelId: "missing" })).rejects.toThrow("Model not found");
      await expect(service.setSessionDefaults(ref, { provider: PROVIDER })).rejects.toThrow("both");
      expect(await readFile(path, "utf8")).toBe(before);
      await writeFile(path, "{malformed");
      await expect(service.getSessionDefaults(ref)).rejects.toThrow("settings failed");
      await expect(service.setSessionDefaults(ref, { thinkingLevel: "high" })).rejects.toThrow("settings failed");
      expect(await readFile(path, "utf8")).toBe("{malformed");
    } finally {
      await service.dispose();
    }
  });
});

describe("PiSessionService model catalog", () => {
  it("marks every available model enabled in catalog order when no scope is configured", async () => {
    const { service, ref, agentDir } = await startSessionWithSettings(undefined);
    try {
      const { models: catalog, scope } = await service.modelCatalog(ref);
      expect(scope).toBe("all");
      const snapshotIds = catalogIds(modelRuntime.getAvailableSnapshot().map((model) => ({ provider: model.provider, id: model.id })));

      expect(catalog.length).toBeGreaterThan(1);
      expect(catalogIds(catalog)).toEqual(snapshotIds);
      expect(catalog.map((entry) => entry.catalogIndex)).toEqual(snapshotIds.map((_, index) => index));
      expect(catalog.every((entry) => entry.enabled)).toBe(true);
      const first = catalog[0];
      expect(first?.provider).toBe(PROVIDER);
      expect(typeof first?.name).toBe("string");
      expect(typeof first?.contextWindow).toBe("number");
      if (first === undefined) throw new Error("expected a catalog entry");
      // Legacy API callers can still set row membership in all mode. Enabling
      // an already-enabled row must not accidentally create a manual selection.
      expect(await service.setModelEnabled(ref, first.provider, first.id, true)).toEqual({ models: catalog, scope: "all" });
      await expectPersistedEnabledModels(agentDir, undefined);
    } finally {
      await service.dispose();
    }
  });

  it("distinguishes identical all/manual rows across sessions and service reloads, persisting both transitions", async () => {
    const started = await startSessionWithSettings(undefined);
    const { agentDir } = started;
    let { service, ref } = started;
    try {
      const initial = await service.modelCatalog(ref);
      expect(initial.scope).toBe("all");

      for (const mode of ["manual", "all"] as const) {
        const status = await service.status(ref);
        const second = await service.start(ref.cwd);
        const secondRef = { id: second.id, cwd: ref.cwd };
        expect((await service.modelCatalog(secondRef)).scope).toBe(mode === "manual" ? "all" : "manual");
        const updated = await service.setModelScope(ref, mode);
        expect(updated).toEqual({ models: initial.models, scope: mode });
        expect((await service.status(ref)).model).toEqual(status.model);
        await expectPersistedEnabledModels(agentDir, mode === "manual" ? catalogIds(initial.models) : undefined);

        expect(await service.modelCatalog(secondRef)).toEqual(updated);

        // A fresh service must recover intent from settings, not the old
        // canonical snapshot or the SDK's normalized cycling scope.
        await service.dispose();
        service = createService(agentDir);
        const reopened = await service.start(ref.cwd);
        ref = { id: reopened.id, cwd: ref.cwd };
        expect(await service.modelCatalog(ref)).toEqual(updated);
      }
    } finally {
      await service.dispose();
    }
  });

  it("pins only currently available models in manual mode and admits new models only in all mode", async () => {
    const { service, ref, agentDir } = await startSessionWithSettings(undefined);
    const available = modelRuntime.getAvailableSnapshot();
    const current = (await service.status(ref)).model;
    const added = available.find((model) => model.id !== current?.id);
    if (added === undefined) throw new Error("expected a non-current model");
    const initial = available.filter((model) => model !== added);
    const snapshot = vi.spyOn(modelRuntime, "getAvailableSnapshot").mockReturnValue(initial);
    try {
      const manual = await service.setModelScope(ref, "manual");
      expect(manual.scope).toBe("manual");
      expect(catalogIds(manual.models)).toEqual(catalogIds(initial));
      await expectPersistedEnabledModels(agentDir, catalogIds(initial));

      snapshot.mockReturnValue(available);
      const changed = await service.modelCatalog(ref);
      expect(changed.scope).toBe("manual");
      expect(changed.models.find((model) => model.id === added.id)?.enabled).toBe(false);
      expect(catalogIds((await service.availableModels(ref)).map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })))).toEqual(catalogIds(initial));

      // Removing the disabled model makes every row enabled again, but does
      // not change manual intent or the persisted selection.
      snapshot.mockReturnValue(initial);
      expect(await service.modelCatalog(ref)).toEqual(manual);
      await service.setModelScope(ref, "all");
      snapshot.mockReturnValue(available);
      const all = await service.modelCatalog(ref);
      expect(all.scope).toBe("all");
      expect(all.models.every((model) => model.enabled)).toBe(true);
      await expectPersistedEnabledModels(agentDir, undefined);
    } finally {
      snapshot.mockRestore();
      await service.dispose();
    }
  });

  it("keeps an empty manual snapshot after service reload and later catalog discovery", async () => {
    const started = await startSessionWithSettings(undefined);
    const { agentDir } = started;
    let { service, ref } = started;
    const available = modelRuntime.getAvailableSnapshot();
    const snapshot = vi.spyOn(modelRuntime, "getAvailableSnapshot").mockReturnValue([]);
    try {
      expect(await service.setModelScope(ref, "manual")).toEqual({ models: [], scope: "manual" });
      await expectPersistedEnabledModels(agentDir, []);
      await service.dispose();
      service = createService(agentDir);
      const reopened = await service.start(ref.cwd);
      ref = { id: reopened.id, cwd: ref.cwd };
      expect(await service.modelCatalog(ref)).toEqual({ models: [], scope: "manual" });

      snapshot.mockReturnValue(available);
      const catalog = await service.modelCatalog(ref);
      expect(catalog.scope).toBe("manual");
      expect(catalog.models.length).toBeGreaterThan(0);
      expect(catalog.models.every((model) => !model.enabled)).toBe(true);
      expect(await service.availableModels(ref)).toEqual([]);
      await expect(service.cycleModel(ref, "forward")).rejects.toThrow("No enabled models available");

      // Reopening with newly discovered models must not widen the empty selection.
      await service.dispose();
      service = createService(agentDir);
      const discovered = await service.start(ref.cwd);
      ref = { id: discovered.id, cwd: ref.cwd };
      expect(await service.modelCatalog(ref)).toEqual(catalog);
      expect(await service.availableModels(ref)).toEqual([]);
      await expect(service.cycleModel(ref, "backward")).rejects.toThrow("No enabled models available");
    } finally {
      snapshot.mockRestore();
      await service.dispose();
    }
  });

  it("lists enabled models first in scoped order with the rest of the catalog below", async () => {
    const { service, ref } = await startSessionWithSettings({
      enabledModels: [`${PROVIDER}/${FIRST_MODEL}`, `${PROVIDER}/${DEFAULT_MODEL}`],
    });
    try {
      const { models: catalog, scope } = await service.modelCatalog(ref);
      expect(scope).toBe("manual");

      expect(catalogIds(catalog.slice(0, 2))).toEqual([`${PROVIDER}/${FIRST_MODEL}`, `${PROVIDER}/${DEFAULT_MODEL}`]);
      expect(catalog.slice(0, 2).map((entry) => entry.enabled)).toEqual([true, true]);
      const naturalIds = catalogIds(modelRuntime.getAvailableSnapshot());
      expect(catalog.every((entry) => naturalIds[entry.catalogIndex ?? -1] === `${entry.provider}/${entry.id}`)).toBe(true);
      const rest = catalog.slice(2);
      expect(rest.length).toBeGreaterThan(0);
      expect(rest.every((entry) => !entry.enabled)).toBe(true);
      expect([...catalogIds(catalog)].sort()).toEqual([...catalogIds(modelRuntime.getAvailableSnapshot())].sort());
    } finally {
      await service.dispose();
    }
  });

  it("persists a disable edit as an explicit list and narrows the live session scope", async () => {
    const { service, ref, agentDir } = await startSessionWithSettings(undefined);
    try {
      const { models: catalog } = await service.modelCatalog(ref);
      const target = catalog[0];
      if (target === undefined) throw new Error("expected a catalog entry");
      const remainingIds = catalogIds(catalog).filter((id) => id !== `${target.provider}/${target.id}`);

      const { models: updated, scope } = await service.setModelEnabled(ref, target.provider, target.id, false);
      expect(scope).toBe("manual");

      expect(updated.find((entry) => entry.provider === target.provider && entry.id === target.id)?.enabled).toBe(false);
      expect(catalogIds(updated)).toEqual([...remainingIds, `${target.provider}/${target.id}`]);
      await expectPersistedEnabledModels(agentDir, remainingIds);
      // The live scope follows immediately: the pickable models exclude the disabled one.
      expect(catalogIds((await service.availableModels(ref)).map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })))).toEqual(remainingIds);
    } finally {
      await service.dispose();
    }
  });

  it("lazily projects a scope change into another active session", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-web-model-scope-sync-"));
    tempDirs.push(root);
    const agentDir = join(root, "agent");
    const workspace = join(root, "workspace");
    await mkdir(agentDir, { recursive: true });
    await mkdir(workspace, { recursive: true });
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ enabledModels: [`${PROVIDER}/${FIRST_MODEL}`] }));

    const hub = new CapturingSessionEventHub();
    const gateway = sessionGateway([]);
    gateway.create = (cwd) => SessionManager.inMemory(cwd);
    const service = new PiSessionService(hub, {
      agentDir,
      modelRuntime,
      sessionManager: gateway,
      heartbeatIntervalMs: 60_000,
    });
    try {
      const first = await service.start(workspace);
      const second = await service.start(workspace);
      const secondRef = { id: second.id, cwd: workspace };
      const before = await service.availableModels(secondRef);
      expect(catalogIds(before.map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })))).toEqual([`${PROVIDER}/${FIRST_MODEL}`]);

      const target = modelRuntime.getAvailableSnapshot().find((model) => model.id !== FIRST_MODEL);
      if (target === undefined) throw new Error("expected a second available model");
      await service.setModelEnabled({ id: first.id, cwd: workspace }, target.provider, target.id, true);

      expect(catalogIds((await service.availableModels(secondRef)).map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })))).toEqual([
        `${PROVIDER}/${FIRST_MODEL}`,
        `${target.provider}/${target.id}`,
      ]);
      expect((await service.modelCatalog(secondRef)).models.find((entry) => entry.provider === target.provider && entry.id === target.id)?.enabled).toBe(true);
      expect(hub.globalEvents).toContainEqual({ type: "models.changed", revision: 1 });
    } finally {
      await service.dispose();
    }
  });

  it("keeps a workspace enabled-model override isolated from global edits", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-web-model-scope-domains-"));
    tempDirs.push(root);
    const agentDir = join(root, "agent");
    const workspaceA = join(root, "workspace-a");
    const workspaceB = join(root, "workspace-b");
    await mkdir(agentDir, { recursive: true });
    await mkdir(join(workspaceA, ".pi"), { recursive: true });
    await mkdir(workspaceB, { recursive: true });
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ enabledModels: [`${PROVIDER}/${FIRST_MODEL}`] }));
    await writeFile(join(workspaceA, ".pi", "settings.json"), JSON.stringify({ enabledModels: [`${PROVIDER}/${FIRST_MODEL}`, `${PROVIDER}/${DEFAULT_MODEL}`] }));
    new ProjectTrustStore(agentDir).set(workspaceA, true);

    const hub = new CapturingSessionEventHub();
    const gateway = sessionGateway([]);
    gateway.create = (cwd) => SessionManager.inMemory(cwd);
    const service = new PiSessionService(hub, {
      agentDir,
      modelRuntime,
      sessionManager: gateway,
      heartbeatIntervalMs: 60_000,
    });
    try {
      const globalSession = await service.start(workspaceB);
      const projectSession = await service.start(workspaceA);
      const projectRef = { id: projectSession.id, cwd: workspaceA };
      const globalRef = { id: globalSession.id, cwd: workspaceB };
      expect(catalogIds((await service.availableModels(globalRef)).map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })))).toEqual([`${PROVIDER}/${FIRST_MODEL}`]);
      const projectIds = catalogIds((await service.availableModels(projectRef)).map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })));
      expect(projectIds).toEqual([`${PROVIDER}/${FIRST_MODEL}`, `${PROVIDER}/${DEFAULT_MODEL}`]);

      const target = modelRuntime.getAvailableSnapshot().find((model) => !projectIds.includes(`${model.provider}/${model.id}`));
      if (target === undefined) throw new Error("expected a model outside the project override");
      await service.setModelEnabled(globalRef, target.provider, target.id, true);

      expect(catalogIds((await service.availableModels(globalRef)).map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })))).toEqual([
        `${PROVIDER}/${FIRST_MODEL}`,
        `${target.provider}/${target.id}`,
      ]);
      expect(catalogIds((await service.availableModels(projectRef)).map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })))).toEqual(projectIds);
      expect((await service.modelCatalog(projectRef)).models.every((entry) => entry.editable === false)).toBe(true);
      expect((await service.modelCatalog(globalRef)).models.every((entry) => entry.editable !== false)).toBe(true);
      await expect(service.setModelScope(projectRef, "all")).rejects.toThrow("workspace's .pi/settings.json");
      await expect(service.setModelScope(projectRef, "manual")).rejects.toThrow("workspace's .pi/settings.json");
      expect((await service.modelCatalog(projectRef)).scope).toBe("manual");
      expect(hub.globalEvents).toContainEqual({ type: "models.changed", revision: 1 });
    } finally {
      await service.dispose();
    }
  });

  it("serializes concurrent per-model edits so neither update is lost", async () => {
    const { service, ref } = await startSessionWithSettings(undefined);
    try {
      const current = (await service.status(ref)).model;
      const currentId = current?.provider === undefined || current.id === undefined ? undefined : `${current.provider}/${current.id}`;
      const targets = (await service.modelCatalog(ref)).models.filter((entry) => `${entry.provider}/${entry.id}` !== currentId).slice(0, 2);
      expect(targets).toHaveLength(2);

      await Promise.all(targets.map((target) => service.setModelEnabled(ref, target.provider, target.id, false)));

      const { models: updated } = await service.modelCatalog(ref);
      for (const target of targets) {
        expect(updated.find((entry) => entry.provider === target.provider && entry.id === target.id)?.enabled).toBe(false);
      }
    } finally {
      await service.dispose();
    }
  });

  it("atomically narrows to the current model and clears the setting when selecting all", async () => {
    const { service, ref, agentDir } = await startSessionWithSettings(undefined);
    try {
      const status = await service.status(ref);
      const current = status.model;
      if (current?.provider === undefined || current.id === undefined) throw new Error("expected a current model");
      const currentId = `${current.provider}/${current.id}`;

      const { models: narrowed, scope } = await service.setModelScope(ref, "current");
      expect(scope).toBe("manual");

      expect(catalogIds(narrowed.filter((entry) => entry.enabled))).toEqual([currentId]);
      await expectPersistedEnabledModels(agentDir, [currentId]);
      expect(catalogIds((await service.availableModels(ref)).map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })))).toEqual([currentId]);
      await expect(service.setModelEnabled(ref, current.provider, current.id, false)).rejects.toThrow("Current model cannot be disabled");

      const all = await service.setModelScope(ref, "all");

      expect(all.scope).toBe("all");
      expect(all.models.every((entry) => entry.enabled)).toBe(true);
      await expectPersistedEnabledModels(agentDir, undefined);

      const manual = await service.setModelScope(ref, "manual");
      expect(manual).toEqual({ models: all.models, scope: "manual" });
      // Switching back snapshots the full catalog, never the discarded narrow selection.
      await expectPersistedEnabledModels(agentDir, catalogIds(all.models));
    } finally {
      await service.dispose();
    }
  });

  it("keeps re-enabling everything as an explicit pinned list instead of collapsing to no scope", async () => {
    const { service, ref, agentDir } = await startSessionWithSettings(undefined);
    try {
      const { models: catalog } = await service.modelCatalog(ref);
      const target = catalog[0];
      if (target === undefined) throw new Error("expected a catalog entry");

      await service.setModelEnabled(ref, target.provider, target.id, false);
      const { models: restored, scope } = await service.setModelEnabled(ref, target.provider, target.id, true);
      expect(scope).toBe("manual");

      expect(restored.every((entry) => entry.enabled)).toBe(true);
      // Toggle order appends the re-enabled model last, so compare as sets.
      const expectedIds = [...catalogIds(catalog)].sort();
      expect([...catalogIds(restored)].sort()).toEqual(expectedIds);
      // The explicit list survives on disk: collapsing it here would enable
      // every model a later catalog refresh discovers.
      await vi.waitFor(async () => {
        const persisted = await persistedEnabledModels(agentDir);
        expect(persisted.found).toBe(true);
        // Membership check avoids order coupling: toggling appends the re-enabled model last.
        expect(persisted.value).toHaveLength(expectedIds.length);
        for (const id of expectedIds) expect(persisted.value).toContain(id);
      }, { timeout: 5_000 });
      expect(catalogIds((await service.availableModels(ref)).map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })))).toEqual(catalogIds(catalog));
    } finally {
      await service.dispose();
    }
  });

  it("resolves configured glob patterns to explicit ids when an edit is persisted, like pi's selector", async () => {
    const { service, ref, agentDir } = await startSessionWithSettings({ enabledModels: [`${PROVIDER}/*sonnet*`] });
    try {
      const { models: catalog } = await service.modelCatalog(ref);
      const matchedIds = catalogIds(catalog.filter((entry) => entry.enabled));
      expect(matchedIds.length).toBeGreaterThan(0);
      expect(matchedIds.every((id) => id.includes("sonnet"))).toBe(true);
      const target = catalog.find((entry) => !entry.enabled);
      if (target === undefined) throw new Error("expected a disabled catalog entry");

      const { models: updated } = await service.setModelEnabled(ref, target.provider, target.id, true);

      expect(updated.find((entry) => entry.provider === target.provider && entry.id === target.id)?.enabled).toBe(true);
      await expectPersistedEnabledModels(agentDir, [...matchedIds, `${target.provider}/${target.id}`]);
    } finally {
      await service.dispose();
    }
  });

  it("keeps stale no-match patterns through an edit, mirroring pi", async () => {
    const { service, ref, agentDir } = await startSessionWithSettings({ enabledModels: ["anthropic/not-a-real-model"] });
    try {
      const { models: catalog, scope } = await service.modelCatalog(ref);
      expect(scope).toBe("manual");
      expect(catalog.every((entry) => !entry.enabled)).toBe(true);
      expect(await service.availableModels(ref)).toEqual([]);
      await expect(service.cycleModel(ref, "forward")).rejects.toThrow("No enabled models available");
      const target = catalog[0];
      if (target === undefined) throw new Error("expected a catalog entry");

      await service.setModelEnabled(ref, target.provider, target.id, true);

      await expectPersistedEnabledModels(agentDir, ["anthropic/not-a-real-model", `${target.provider}/${target.id}`]);
      expect(catalogIds((await service.availableModels(ref)).map((model) => ({ provider: model.provider ?? "", id: model.id ?? "" })))).toEqual([`${target.provider}/${target.id}`]);
    } finally {
      await service.dispose();
    }
  });

  it("rejects an unknown model without touching the persisted scope", async () => {
    const { service, ref, agentDir } = await startSessionWithSettings({ enabledModels: [`${PROVIDER}/${FIRST_MODEL}`] });
    try {
      await expect(service.setModelEnabled(ref, PROVIDER, "not-a-real-model", true)).rejects.toThrow(`Model not found: ${PROVIDER}/not-a-real-model`);
      expect(JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8"))).toEqual({ enabledModels: [`${PROVIDER}/${FIRST_MODEL}`] });
    } finally {
      await service.dispose();
    }
  });
});
