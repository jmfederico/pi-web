import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import {
  createAgentSessionFromServices, createAgentSessionServices, createEventBus, SessionManager, SettingsManager,
  type AgentSession,
} from "../../src/piSdk.js";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { expect, it, onTestFinished, vi } from "vitest";
import { createAskUserToolDefinition } from "../../src/server/sessions/askUserTool.js";
import { resolveAskUserRequest } from "../../src/server/sessions/askUserDomain.js";
import { createExtensionSessionDispatch } from "../../src/server/sessions/extensionSessionDispatch.js";
import { PiSessionEventConnections } from "../../src/server/sessions/piSessionEventConnections.js";
import { PiSessionService } from "../../src/server/sessions/piSessionService.js";
import { CapturingSessionEventHub, createTestModelRuntime, emptyArchiveStore, sessionGateway, testModel } from "../../src/server/sessions/piSessionService.testSupport.js";
import { ProjectScopedSpawnTargetResolver } from "../../src/server/sessions/spawnTargetResolver.js";
import { createExtensionSessionMetadata, readSessionUiMetadata, SESSION_UI_METADATA_DRAFT_CHANNEL } from "../../src/server/sessions/sessionMetadata.js";
import type { WorkspaceListing } from "../../src/server/types.js";
import beta from "./extensions/index.js";
import { checkPacket } from "./packet.js";
import { relayNameFromSession } from "./browser/sessionLink.js";

const exec = promisify(execFile);
const name = "reviewed-relay";
const charter = "# Reviewed goal\n\nKeep this exact scope.\n";
const marker = "relay-beta.v1";
const askId = "test-approval-1";
const formSchema = Type.Object({ context: Type.String(), questions: Type.Array(Type.Object({
  id: Type.String(), question: Type.String(), options: Type.Array(Type.Object({ value: Type.String(), label: Type.String() })),
})) });
type ToolArguments = Extract<AssistantMessage["content"][number], { type: "toolCall" }>["arguments"];

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await exec("git", args, { cwd, timeout: 10_000 })).stdout;
}

function stream(part: AssistantMessage["content"][number]) {
  const stopReason = part.type === "toolCall" ? "toolUse" : "stop";
  const message: AssistantMessage = {
    role: "assistant", api: "anthropic-messages", provider: "anthropic", model: testModel().id, content: [part],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason, timestamp: Date.now(),
  };
  const result = createAssistantMessageEventStream();
  result.push({ type: "done", reason: stopReason, message });
  result.end(message);
  return Promise.resolve(result);
}

it.each([
  "approved", "project conventions", "revise", "cancel", "skipped", "unanswered", "prose", "edited charter", "edited base",
  "changed branch", "changed path", "changed review", "changed snapshot", "linked ancestor", "existing packet", "missing command",
  "throwing command", "provider failure",
])(
  "dispatches through the hosted command from a real form only (%s)", async (scenario) => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "relay-beta-dispatch-")));
    const cwd = join(directory, "repo");
    const projectTarget = scenario === "project conventions";
    const projectPath = join("..", "project worktrees", "team", name);
    const redirected = join(directory, "redirected");
    const linked = join(directory, "linked");
    const linkedPath = join(linked, "team", name);
    const target = projectTarget ? join(cwd, projectPath) : scenario === "linked ancestor" ? linkedPath : join(directory, "repo-worktrees", name);
    const branch = projectTarget ? `feat/${name}` : `relay/${name}`;
    const request = projectTarget ? { name, branch, path: projectPath, base: "HEAD^" }
      : scenario === "linked ancestor" ? { name, path: linkedPath } : { name };
    const packet = join(cwd, ".pi-web", "relays", name);
    const destinationPacket = join(target, ".pi-web", "relays", name);
    const cleanup: { service?: PiSessionService } = {};
    onTestFinished(async () => {
      try { await cleanup.service?.dispose(); } finally { await rm(directory, { recursive: true, force: true }); }
    });
    await mkdir(packet, { recursive: true });
    if (scenario === "linked ancestor") {
      await mkdir(redirected);
      await symlink(redirected, linked, "junction");
    }
    await git(cwd, "init", "-q");
    await git(cwd, "config", "core.hooksPath", join(directory, "no-hooks"));
    await git(cwd, "config", "user.name", "Relay Test");
    await git(cwd, "config", "user.email", "relay@example.invalid");
    await git(cwd, "config", "commit.gpgsign", "false");
    await git(cwd, "commit", "-q", "--allow-empty", "-m", "Base");
    if (scenario === "existing packet") {
      await writeFile(join(packet, "existing.md"), "Tracked in the base");
      await git(cwd, "add", "--force", join(packet, "existing.md"));
      await git(cwd, "commit", "-q", "-m", "Keep an existing packet in the base");
      await writeFile(join(packet, "existing.md"), "Source copy");
    }
    const base = (await git(cwd, "rev-parse", "HEAD")).trim();
    if (projectTarget) await git(cwd, "commit", "-q", "--allow-empty", "-m", "Source HEAD beyond the requested base");
    await writeFile(join(packet, "charter.md"), charter);
    await writeFile(join(packet, "status.md"), "Draft");
    await writeFile(join(packet, "log.md"), "Draft saved");
    await writeFile(join(packet, "notes.md"), "Extra notes travel with the packet.");

    const agentDir = join(directory, "agent");
    const sessionsDir = join(directory, "sessions");
    const modelRuntime = await createTestModelRuntime();
    await modelRuntime.setRuntimeApiKey("anthropic", "isolated-test-key");
    const sessionEvents = new PiSessionEventConnections();
    const hub = new CapturingSessionEventHub();
    const sessions = new Map<string, AgentSession>();
    const steps: AssistantMessage["content"] = [];
    const targetSteps: AssistantMessage["content"] = [];
    const targetRun = vi.fn(() => scenario === "provider failure"
      ? Promise.reject(new Error("Deliberate provider failure after startup"))
      : stream(targetSteps.shift() ?? { type: "text", text: "Relay running" }));
    const service: PiSessionService = new PiSessionService(hub, {
      agentDir, modelRuntime, sessionEvents, archiveStore: emptyArchiveStore(), heartbeatIntervalMs: 60_000,
      sessionManager: { ...sessionGateway([]), create: (path) => SessionManager.create(path, sessionsDir) },
      spawnTargets: new ProjectScopedSpawnTargetResolver({
        projects: { list: () => Promise.resolve([{ id: "registered", name: "Test", path: cwd, createdAt: "2026-01-01" }]) },
        workspaces: { async list() {
          return (await git(cwd, "worktree", "list", "--porcelain", "-z")).split("\0")
            .filter((line) => line.startsWith("worktree "))
            .map((line): WorkspaceListing => ({ id: line, label: line, projectId: "registered", path: line.slice(9), isMain: line.slice(9) === cwd }));
        } },
      }),
      createRuntime: async ({ cwd: path, sessionManager, sessionStartEvent }) => {
        const bus = createEventBus();
        const services = await createAgentSessionServices({
          cwd: path, agentDir, modelRuntime,
          settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, cacheWarming: "off" }),
          resourceLoaderOptions: {
            eventBus: bus, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
            additionalPromptTemplatePaths: [fileURLToPath(new URL("./prompts/relay-worktree.md", import.meta.url))],
            agentsFilesOverride: () => ({ agentsFiles: [] }),
            extensionFactories: path === cwd ? [
              beta, createExtensionSessionDispatch(cwd, { spawn: (input) => service.spawnSession(input), isEnabled: () => true }),
            ] : scenario === "missing command" ? [] : scenario === "throwing command" ? [(pi) => {
              pi.registerCommand("relay-start", { handler() { throw new Error("Deliberate startup failure"); } });
            }] : [beta, createExtensionSessionMetadata, (pi) => {
              pi.registerCommand("test-deferred-metadata", { handler() {
                const prepare = (namespace: string, value: { active: boolean } | null) => {
                  let draft: { customType: string; data: unknown } | undefined;
                  pi.events.emit(SESSION_UI_METADATA_DRAFT_CHANNEL, { namespace, value, accept: (entry: typeof draft) => { draft = entry; } });
                  if (draft === undefined) throw new Error("Expected a metadata draft");
                  return draft;
                };
                const commit = ({ customType, data }: ReturnType<typeof prepare>) => { pi.appendEntry(customType, data); };
                commit(prepare("first", { active: true }));
                const clear = prepare("first", null);
                prepare("discarded", { active: true });
                const second = prepare("second", { active: true });
                const third = prepare("third", { active: false });
                commit(clear);
                commit(second);
                commit(third);
                return Promise.resolve();
              } });
            }],
          },
        });
        const result = await createAgentSessionFromServices({
          services, sessionManager, ...(sessionStartEvent === undefined ? {} : { sessionStartEvent }),
          noTools: "builtin", customTools: [createAskUserToolDefinition({ createAskId: () => askId })], model: testModel(),
        });
        sessionEvents.register(result.session, bus);
        sessions.set(result.session.sessionId, result.session);
        result.session.agent.streamFunction = path === cwd
          ? () => stream(steps.shift() ?? { type: "text", text: "Result reported" }) : targetRun;
        return { ...result, services, diagnostics: services.diagnostics };
      },
    });
    cleanup.service = service;
    const source = await service.start(cwd, { initialModel: testModel() });
    const origin = sessions.get(source.id);
    if (origin === undefined) throw new Error("Origin session was not created");
    function call(tool: string, args: ToolArguments) {
      steps.push({ type: "toolCall", name: tool, arguments: args, id: tool });
    }
    call("review_relay_worktree", request);
    await origin.prompt("/relay-worktree Prepare the worktree Relay");
    const prompt = origin.messages.find((message) => message.role === "user");
    expect(JSON.stringify(prompt)).toContain("<relay_task>\\nPrepare the worktree Relay\\n</relay_task>");
    const preview = origin.messages.find((message) => message.role === "toolResult" && message.toolName === "review_relay_worktree");
    const formText = preview?.role === "toolResult" ? preview.content.find((part) => part.type === "text")?.text : undefined;
    if (preview?.role !== "toolResult" || preview.isError || formText === undefined) throw new Error("The extension did not return a review form: " + (formText ?? ""));
    // Feed the actual generated form back through the genuine ask_user tool.
    const form: unknown = JSON.parse(formText);
    if (!Value.Check(formSchema, form)) throw new Error("Invalid review form");
    const question = form.questions[0];
    if (question === undefined) throw new Error("Missing worktree approval question");
    const reviewLink = /file:\/\/\.\/(\.pi-web\/relays\/[^/)]+\/[^/)]+\.md)/u.exec(form.context)?.[1];
    if (reviewLink === undefined) throw new Error("Missing charter review link");
    const reviewFile = join(cwd, reviewLink);
    expect(reviewFile).not.toBe(join(packet, "charter.md"));
    expect(await readFile(reviewFile, "utf8")).toBe(charter);
    expect(form.context).not.toContain(charter.trim());
    expect(form.context).toContain(target);
    expect(form.context).toContain(branch);
    expect(form.context).toContain(base);
    const before = await git(cwd, "worktree", "list", "--porcelain");
    call("ask_user", scenario === "changed review" ? { ...form, context: form.context.replace(reviewLink, `.pi-web/relays/${name}/status.md`) } : form);
    await origin.prompt("Show the form");
    const ask = resolveAskUserRequest(origin.sessionManager.getBranch(), askId);
    expect(ask.questions[0]?.id).toBe(question.id);
    expect(await git(cwd, "worktree", "list", "--porcelain")).toBe(before);
    expect(sessions.size).toBe(1);
    if (scenario === "edited charter") {
      await writeFile(join(packet, "charter.md"), "Changed after review");
      expect(await readFile(reviewFile, "utf8")).toBe(charter);
    }
    if (scenario === "changed snapshot") await writeFile(reviewFile, "Changed review copy");
    if (scenario === "edited base") await git(cwd, "commit", "-q", "--allow-empty", "-m", "New base");
    const beforeDispatch = await git(cwd, "worktree", "list", "--porcelain");
    const started = scenario === "approved" || projectTarget || scenario === "provider failure";
    const alternateTarget = join(directory, "unreviewed-worktree");
    call("dispatch_relay_worktree", scenario === "changed branch" ? { ...request, branch: "feat/unreviewed" }
      : scenario === "changed path" ? { ...request, path: alternateTarget } : request);
    if (scenario === "prose") {
      await origin.prompt("Approve and start");
    } else if (scenario === "skipped") {
      await service.cancelAsk({ id: source.id, cwd }, ask.askId);
    } else {
      const choice = scenario === "revise" || scenario === "cancel" ? scenario : "start";
      await service.submitAsk({ id: source.id, cwd }, ask.askId, { answers: scenario === "unanswered" ? [] : [{ id: question.id, values: [choice] }] });
    }
    await vi.waitFor(() => {
      expect(origin.messages.find((message) => message.role === "toolResult" && message.toolName === "dispatch_relay_worktree")).toMatchObject({ isError: !started });
    });
    await origin.waitForIdle();
    const result = origin.messages.find((message) => message.role === "toolResult" && message.toolName === "dispatch_relay_worktree");
    const text = result?.role === "toolResult" ? result.content.find((part) => part.type === "text")?.text : undefined;
    const created = [...sessions.values()].filter((session) => session !== origin);
    const moved = started || scenario === "missing command" || scenario === "throwing command";
    expect(origin.sessionManager.getCwd()).toBe(cwd);
    expect(origin.sessionManager.getBranch().some((entry) => entry.type === "custom" && entry.customType === marker)).toBe(false);
    if (moved) {
      expect(created).toHaveLength(1);
      const targetSession = created[0];
      if (targetSession === undefined) throw new Error("Expected a destination session");
      expect(await realpath(targetSession.sessionManager.getCwd())).toBe(await realpath(target));
      expect((await git(target, "rev-parse", "HEAD")).trim()).toBe(base);
      expect((await git(target, "symbolic-ref", "--short", "HEAD")).trim()).toBe(branch);
      expect(await readFile(join(destinationPacket, "notes.md"), "utf8")).toBe("Extra notes travel with the packet.");
      await expect(realpath(packet)).rejects.toMatchObject({ code: "ENOENT" });
      if (started) {
        expect(result).toMatchObject({ details: { sessionId: targetSession.sessionId, cwd: target } });
        await vi.waitFor(() => { expect(targetRun).toHaveBeenCalledTimes(1); });
        await targetSession.waitForIdle();
        const sessionFile = targetSession.sessionManager.getSessionFile();
        if (sessionFile === undefined) throw new Error("Destination conversation has no session file");
        const history = SessionManager.open(sessionFile).getBranch();
        const firstLeg = history.find((entry) => entry.type === "custom_message" && entry.customType === marker);
        expect(firstLeg).toMatchObject({ details: { phase: "active", leg: 1 } });
        expect(firstLeg?.type === "custom_message" ? firstLeg.content : undefined).toContain(`file://./.pi-web/relays/${name}/charter.md`);
        const metadata = readSessionUiMetadata(history);
        if (metadata === undefined) throw new Error("Active Relay metadata was not saved");
        expect(relayNameFromSession({ id: targetSession.sessionId, metadata })).toBe(name);
        expect(relayNameFromSession({ id: source.id, metadata })).toBeUndefined();
        expect(hub.globalEvents).toContainEqual({ type: "session.metadata", sessionId: targetSession.sessionId, metadata });
        if (scenario === "provider failure") expect(history.some((entry) => entry.type === "message" && entry.message.role === "assistant" && entry.message.stopReason === "error")).toBe(true);
        const statusPath = join(destinationPacket, "status.md");
        const logPath = join(destinationPacket, "log.md");
        expect(await readFile(statusPath, "utf8")).toContain("Active");
        const log = await readFile(logPath, "utf8");
        expect(log.startsWith("Draft saved")).toBe(true);
        expect(log).toContain("Worktree dispatch approved");
        expect(log).toContain(targetSession.sessionId);
        await expect(checkPacket(target, name, source.id)).rejects.toThrow("belongs to another session");

        if (scenario === "approved") {
          await writeFile(statusPath, "Ready for the next leg.");
          await appendFile(logPath, "\nLeg 1 checkpoint\n");
          targetSteps.push({ type: "toolCall", name: "relay_checkpoint", id: "handoff", arguments: { action: "handoff" } });
          await targetSession.prompt("Continue in this session");
          await vi.waitFor(() => {
            const reopened = SessionManager.open(sessionFile).getBranch();
            expect(reopened.find((entry) => entry.type === "custom_message" && entry.customType === marker
              && typeof entry.content === "string" && entry.content.includes("Leg 2"))).toMatchObject({ details: { phase: "active", leg: 2 } });
          });
          await targetSession.waitForIdle();
          expect(sessions.size).toBe(2);
          expect(await readFile(logPath, "utf8")).toBe(log + "\nLeg 1 checkpoint\n");
          await targetSession.prompt("/relay-stop");
          expect(readSessionUiMetadata(SessionManager.open(sessionFile).getBranch())).toEqual({});
          expect(hub.globalEvents).toContainEqual({ type: "session.metadata", sessionId: targetSession.sessionId, metadata: {} });
          await targetSession.prompt(`/relay-start ${name}`);
          await targetSession.waitForIdle();
          const resumed = SessionManager.open(sessionFile).getBranch();
          expect(readSessionUiMetadata(resumed)).toEqual(metadata);
          await writeFile(statusPath, "Complete.");
          await appendFile(logPath, "\nFinished after resume.\n");
          targetSteps.push({ type: "toolCall", name: "relay_checkpoint", id: "finish", arguments: { action: "complete", report: "Finished." } });
          await targetSession.prompt("Finish this Relay");
          await targetSession.waitForIdle();
          expect(readSessionUiMetadata(SessionManager.open(sessionFile).getBranch())).toEqual({});

          await targetSession.prompt("/test-deferred-metadata");
          const composed = { second: { active: true }, third: { active: false } };
          expect(readSessionUiMetadata(SessionManager.open(sessionFile).getEntries())).toEqual(composed);
          expect(hub.globalEvents.filter((event) => event.type === "session.metadata").at(-1)).toEqual({
            type: "session.metadata", sessionId: targetSession.sessionId, metadata: composed,
          });
        }
      } else {
        expect(text).toContain(targetSession.sessionId);
        expect(text).toContain(scenario === "missing command" ? "not registered" : "Deliberate startup failure");
        expect(targetRun).not.toHaveBeenCalled();
        expect(await readFile(join(destinationPacket, "status.md"), "utf8")).toBe("Draft");
        expect(await readFile(join(destinationPacket, "log.md"), "utf8")).toBe("Draft saved");
        await expect(realpath(join(destinationPacket, ".session"))).rejects.toMatchObject({ code: "ENOENT" });
      }
    } else {
      expect(created).toHaveLength(0);
      expect(await readFile(join(packet, "status.md"), "utf8")).toBe("Draft");
      expect(await readFile(join(packet, "log.md"), "utf8")).toBe("Draft saved");
      expect(await readFile(join(packet, "notes.md"), "utf8")).toContain("Extra notes");
      if (scenario === "existing packet") {
        expect(await readFile(join(destinationPacket, "existing.md"), "utf8")).toBe("Tracked in the base");
        expect(await readFile(join(packet, "existing.md"), "utf8")).toBe("Source copy");
      } else {
        expect(await git(cwd, "worktree", "list", "--porcelain")).toBe(beforeDispatch);
        await expect(realpath(target)).rejects.toMatchObject({ code: "ENOENT" });
        if (scenario === "changed path") await expect(realpath(alternateTarget)).rejects.toMatchObject({ code: "ENOENT" });
        if (scenario === "linked ancestor") await expect(realpath(join(redirected, "team"))).rejects.toMatchObject({ code: "ENOENT" });
      }
    }
  }, 30_000,
);
