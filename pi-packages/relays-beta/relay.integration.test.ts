import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ASK_USER_ANSWERS_CUSTOM_TYPE } from "../../src/shared/apiTypes.js";
import { createAskUserOutcome, renderAskUserAnswersText, resolveAskUserRequest } from "../../src/server/sessions/askUserDomain.js";
import { createAskUserToolDefinition } from "../../src/server/sessions/askUserTool.js";
import { createTestModelRuntime, testModel } from "../../src/server/sessions/piSessionService.testSupport.js";
import { requestsHumanIntervention } from "../../src/server/sessions/sessionIntervention.js";
import relayBeta from "./extensions/index.js";
import { handoffTokensEnv, relayConfigPath } from "./handoffLimit.js";
import { checkPacket } from "./packet.js";

let cwd: string;
let packet: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "relay-beta-"));
  packet = join(cwd, ".pi-web", "relays", "demo");
  // Keep the developer's own profile and limit out of these sessions.
  vi.stubEnv("PI_CODING_AGENT_DIR", cwd);
  vi.stubEnv(handoffTokensEnv, undefined);
  await mkdir(packet, { recursive: true });
  await Promise.all(["charter.md", "status.md", "log.md"].map((file) => writeFile(join(packet, file), "Draft")));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(cwd, { recursive: true, force: true });
});

async function createRelaySession() {
  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
  const loader = new DefaultResourceLoader({
    cwd, agentDir: cwd, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
    agentsFilesOverride: () => ({ agentsFiles: [] }), extensionFactories: [relayBeta],
  });
  await loader.reload();
  const modelRuntime = await createTestModelRuntime();
  await modelRuntime.setRuntimeApiKey("anthropic", "isolated-test-key");
  const manager = SessionManager.create(cwd, cwd);
  const { session } = await createAgentSession({
    cwd, agentDir: cwd, settingsManager, resourceLoader: loader, sessionManager: manager,
    modelRuntime, model: testModel(), noTools: "builtin",
    customTools: [createAskUserToolDefinition({ createAskId: () => "relay-review" }), {
      name: "work", label: "Work", description: "Simulated work", parameters: Type.Object({}),
      execute: () => Promise.resolve({ content: [{ type: "text", text: "Work result" }], details: {} }),
    }],
  });
  const errors: unknown[] = [];
  await session.bindExtensions({ onError: (error) => errors.push(error) });
  return { session, manager, errors };
}

const reviewDraft = { name: "review_relay", arguments: { name: "demo" } };
const startDraft = { name: "relay_start", arguments: { name: "demo" } };
const formSchema = Type.Object({ context: Type.String(), questions: Type.Array(Type.Object({
  id: Type.String(), question: Type.String(), options: Type.Array(Type.Object({ value: Type.String(), label: Type.String() })),
})) });

type RelayTestSession = Awaited<ReturnType<typeof createRelaySession>>["session"];

function preparedForm(session: RelayTestSession) {
  const result = session.messages.find((message) => message.role === "toolResult" && message.toolName === reviewDraft.name);
  const text = result?.role === "toolResult" && !result.isError ? result.content.find((part) => part.type === "text")?.text : undefined;
  if (text === undefined) throw new Error("Review tool did not return a form");
  const form: unknown = JSON.parse(text);
  if (!Value.Check(formSchema, form)) throw new Error("Invalid Relay form");
  return form;
}

async function submitApproval(session: RelayTestSession, manager: SessionManager) {
  const ask = resolveAskUserRequest(manager.getBranch(), "relay-review");
  const id = ask.questions[0]?.id;
  if (id === undefined) throw new Error("Missing Relay approval question");
  const details = createAskUserOutcome(ask, { answers: [{ id, values: ["start"] }] }, new Date().toISOString());
  await session.sendCustomMessage({ customType: ASK_USER_ANSWERS_CUSTOM_TYPE, content: renderAskUserAnswersText(details), display: true, details },
    { triggerTurn: true, deliverAs: "followUp" });
}

function assistantMessage(content: AssistantMessage["content"], input: number): AssistantMessage {
  return {
    role: "assistant", api: "anthropic-messages", provider: "anthropic", model: testModel().id, content,
    usage: { input, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: input, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: content.some((part) => part.type === "toolCall") ? "toolUse" : "stop", timestamp: Date.now(),
  };
}

function respond(message: AssistantMessage) {
  const stream = createAssistantMessageEventStream();
  stream.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
  stream.end(message);
  return stream;
}

it.each([
  { form: true, saved: true },
  { form: false, saved: true },
  { form: false, saved: false },
  { form: false, saved: true, blocked: true },
])("continues only from a saved baton (form=$form, saved=$saved, blocked=$blocked)", async ({ form, saved, blocked = false }) => {
  const { session, manager, errors } = await createRelaySession();
  try {
    const requests: string[] = [];
    const steps = [
      ...(form ? [reviewDraft, { name: "ask_user", arguments: {} }, startDraft, startDraft] : [undefined]),
      { name: "work", arguments: {} },
      ...(form ? [{ name: "relay_checkpoint", arguments: { action: "blocked", report: "Premature intervention" } }] : []),
      { name: "relay_checkpoint", arguments: { action: "handoff" } },
      { name: "relay_checkpoint", arguments: { action: "handoff" } },
      { name: "relay_checkpoint", arguments: { action: blocked ? "blocked" : "complete", report: "Verified result" } },
    ];
    session.agent.streamFunction = async (_model, context) => {
      const turn = requests.push(JSON.stringify(context.messages));
      const step = steps.shift();
      if (step?.name === "relay_checkpoint" && saved) {
        await writeFile(join(packet, "status.md"), "Progress " + String(turn));
        await appendFile(join(packet, "log.md"), "\nEntry " + String(turn));
      }
      if (form && turn === 4) await expect(readFile(join(packet, ".session"))).rejects.toMatchObject({ code: "ENOENT" });
      const input = turn <= (form ? 4 : 1) ? 10 : Math.floor(testModel().contextWindow * 0.9);
      const mixed = (form && turn === 3) || (step?.name === "relay_checkpoint" && "report" in step.arguments && step.arguments.report === "Premature intervention");
      const call = step?.name === "ask_user" ? { ...step, arguments: preparedForm(session) } : step;
      const message = assistantMessage(call ? [{ type: "toolCall", id: "call-" + String(turn), ...call }] : [{ type: "text", text: "Original discussion" }], input);
      if (mixed) message.content.push({ type: "toolCall", id: "extra-" + String(turn), name: "work", arguments: {} });
      return respond(message);
    };
    await session.prompt("Original discussion");
    expect(requests).toHaveLength(form ? 2 : 1);
    if (form) {
      expect(manager.getBranch().at(-1)).toMatchObject({ type: "message", message: { toolName: "ask_user", isError: false } });
      expect(manager.getBranch().some((entry) => entry.type === "custom" && entry.customType === "relay-beta.v1")).toBe(false);
      await submitApproval(session, manager);
    } else {
      await session.prompt("/relay-start demo");
    }
    await vi.waitFor(() => {
      const last = manager.getBranch().at(-1);
      expect(last?.type === "custom_message" ? last.content : undefined).toMatch(/Verified result|checkpoint failed/);
    });
    await session.agent.waitForIdle();
    expect(errors).toEqual([]);
    const reopened = SessionManager.open(manager.getSessionFile() ?? "", cwd);
    const history = reopened.getBranch();
    expect(history.find((entry) => entry.type === "custom_message" && entry.customType === "relay-beta.v1" && entry.details !== undefined)).toMatchObject({
      customType: "relay-beta.v1", details: { kind: "relay-beta.v1", name: "demo", phase: "active", leg: 1 },
    });
    expect(history.filter((entry) => entry.type === "compaction")).toHaveLength(saved ? 2 : 0);
    const markers = history.flatMap((entry) => entry.type === "custom_message" && entry.customType === "relay-beta.v1" && entry.details !== undefined ? [entry.details] : []);
    expect(markers).toMatchObject([
      { phase: "active", leg: 1 },
      ...(saved ? [{ phase: "active", leg: 2 }, { phase: "active", leg: 3 }] : []),
      { phase: blocked || !saved ? "blocked" : "complete" },
    ]);
    const checkpoints = history.flatMap((entry) => entry.type === "message" && entry.message.role === "toolResult"
      && entry.message.toolName === "relay_checkpoint" ? [entry.message] : []);
    expect(checkpoints.filter(requestsHumanIntervention)).toHaveLength(blocked || !saved ? 1 : 0);
    expect(JSON.stringify(history)).toContain("Original discussion");
    if (form) {
      expect(checkpoints[0]).toMatchObject({ isError: true });
      expect(requests[3]).toContain("Relay did not start");
      requests.splice(0, 3); // Charter review, approval form and rejected mixed start
      expect(requests[3]).toContain("Relay did not reset");
      requests.splice(3, 1); // Retry after the rejected mixed batch
    }
    expect(requests).toHaveLength(saved ? 5 : 3);
    expect(requests[1]).toContain("Leg 1");
    expect(requests[2]).toContain("Relay context nearly full");
    const active = JSON.stringify(reopened.buildSessionProjection().messages);
    if (saved) {
      expect(requests[3]).not.toContain("Original discussion");
      expect(requests[4]).toContain("Leg 3");
      expect(active).toContain("Verified result");
      if (form) {
        const earlier = history.find((entry) => entry.type === "compaction");
        if (!earlier) throw new Error("Missing earlier leg");
        manager.branch(earlier.id);
        steps.push({ name: "relay_checkpoint", arguments: { action: "handoff" } });
        await session.prompt("Try to advance the earlier leg");
        const retry = manager.getBranch().reverse().find((entry) => entry.type === "message" && entry.message.role === "toolResult");
        expect(retry).toMatchObject({ message: { toolName: "relay_checkpoint", isError: true } });
      }
    } else {
      expect(active).toContain("Original discussion");
      expect(active).toContain("checkpoint failed");
    }
  } finally {
    session.dispose();
  }
});

it.each(["changed charter", "chat reply", "interrupted start", "other session's claim"])("checks in-place approval and ownership (%s)", async (scenario) => {
  const { session, manager, errors } = await createRelaySession();
  try {
    if (scenario === "interrupted start") await checkPacket(cwd, "demo", manager.getSessionId());
    let turn = 0;
    session.agent.streamFunction = () => {
      const step = ++turn;
      const call = step === 1 ? reviewDraft : step === 2 ? { name: "ask_user", arguments: preparedForm(session) } : step === 3 ? startDraft : undefined;
      const content: AssistantMessage["content"] = call === undefined ? [{ type: "text", text: "Done" }]
        : [{ type: "toolCall", id: `step-${String(step)}`, ...call }];
      return Promise.resolve(respond(assistantMessage(content, 10)));
    };
    await session.prompt("Plan this");
    const claimFile = join(packet, ".session");
    let priorClaim: string | undefined;
    if (scenario === "other session's claim") {
      await checkPacket(cwd, "demo", "another session");
      priorClaim = await readFile(claimFile, "utf8");
    }
    if (scenario === "changed charter") {
      const link = /file:\/\/\.\/(\.pi-web\/relays\/demo\/[^/)]+\.md)/u.exec(preparedForm(session).context)?.[1];
      if (link === undefined) throw new Error("Missing charter review link");
      await writeFile(join(packet, "charter.md"), "Unreviewed charter");
      expect(await readFile(join(cwd, link), "utf8")).toBe("Draft");
    }
    if (scenario === "chat reply") await session.prompt("Approve and start");
    else await submitApproval(session, manager);
    await session.agent.waitForIdle();
    expect(errors).toEqual([]);
    const message = manager.getBranch().find((entry) => entry.type === "custom_message" && entry.customType === "relay-beta.v1");
    if (scenario === "interrupted start") {
      expect(message).toMatchObject({ details: { phase: "active", leg: 1 } });
    } else {
      expect(message?.type === "custom_message" ? message.content : undefined).toContain("Relay did not start");
      if (priorClaim !== undefined) expect(await readFile(claimFile, "utf8")).toBe(priorClaim);
      else await expect(readFile(claimFile)).rejects.toMatchObject({ code: "ENOENT" });
    }
  } finally {
    session.dispose();
  }
});

it("applies limit edits to an active Relay and reports a bad value once", async () => {
  const config = relayConfigPath(cwd);
  await mkdir(dirname(config));
  await writeFile(config, '{"handoffTokens":"lots"}');
  const { session, manager, errors } = await createRelaySession();
  try {
    const notify = vi.spyOn(session.extensionRunner.getUIContext(), "notify");
    const requests: string[] = [];
    session.agent.streamFunction = async (_model, context) => {
      const turn = requests.push(JSON.stringify(context.messages));
      if (turn === 3) await writeFile(config, '{"handoffTokens":1000}');
      if (turn === 4) {
        await writeFile(join(packet, "status.md"), "Done");
        await appendFile(join(packet, "log.md"), "\nDone");
      }
      const call = turn < 4 ? { name: "work", arguments: {} }
        : { name: "relay_checkpoint", arguments: { action: "complete", report: "Verified result" } };
      return respond(assistantMessage([{ type: "toolCall", id: "call-" + String(turn), ...call }], 1_000));
    };
    await session.prompt("/relay-start demo");
    await vi.waitFor(() => {
      const last = manager.getBranch().at(-1);
      expect(last?.type === "custom_message" ? last.content : undefined).toBe("Verified result");
    });
    await session.agent.waitForIdle();
    expect(errors).toEqual([]);
    expect(requests).toHaveLength(4);
    expect(requests[2]).not.toContain("Save the baton");
    expect(requests[3]).toContain("configured handoff limit");
    expect(requests[3]).not.toContain("nearly full");
    expect(notify.mock.calls.filter(([message]) => message.includes(config))).toHaveLength(1);
  } finally {
    session.dispose();
  }
});
