import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { expect, it, vi } from "vitest";
import { createTestModelRuntime, testModel } from "../../src/server/sessions/piSessionService.testSupport.js";
import relayBeta from "./extensions/index.js";

it.each([true, false])("continues only from a saved baton (saved=%s)", async (saved) => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-beta-"));
  const packet = join(cwd, ".pi-web", "relays", "demo");
  let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
  try {
    await mkdir(packet, { recursive: true });
    await Promise.all(["charter.md", "status.md", "log.md"].map((file) => writeFile(join(packet, file), "Draft")));
    const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
    const loader = new DefaultResourceLoader({
      cwd, agentDir: cwd, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
      agentsFilesOverride: () => ({ agentsFiles: [] }), extensionFactories: [relayBeta],
    });
    await loader.reload();
    const modelRuntime = await createTestModelRuntime();
    await modelRuntime.setRuntimeApiKey("anthropic", "isolated-test-key");
    const manager = SessionManager.create(cwd, cwd);
    ({ session } = await createAgentSession({
      cwd, agentDir: cwd, settingsManager, resourceLoader: loader, sessionManager: manager,
      modelRuntime, model: testModel(), noTools: "builtin",
      customTools: [{
        name: "work", label: "Work", description: "Simulated work", parameters: Type.Object({}),
        execute: () => Promise.resolve({ content: [{ type: "text", text: "Work result" }], details: {} }),
      }],
    }));
    const errors: unknown[] = [];
    await session.bindExtensions({ onError: (error) => errors.push(error) });
    const requests: string[] = [];
    session.agent.streamFunction = async (_model, context) => {
      const turn = requests.push(JSON.stringify(context.messages));
      const call = turn >= 2 && turn <= 5;
      if (call && turn > 2 && saved) {
        await writeFile(join(packet, "status.md"), "Progress " + String(turn));
        await appendFile(join(packet, "log.md"), "\nEntry " + String(turn));
      }
      const input = turn === 1 ? 10 : Math.floor(testModel().contextWindow * 0.9);
      const message: AssistantMessage = {
        role: "assistant", api: "anthropic-messages", provider: "anthropic", model: testModel().id,
        content: call ? [{ type: "toolCall", id: "call-" + String(turn), name: turn === 2 ? "work" : "relay_checkpoint",
          arguments: turn === 2 ? {} : turn === 5 ? { action: "complete", report: "Verified result" } : { action: "handoff" } }]
          : [{ type: "text", text: "Original discussion" }],
        usage: { input, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: input, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: call ? "toolUse" : "stop", timestamp: Date.now(),
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "done", reason: call ? "toolUse" : "stop", message });
      stream.end(message);
      return stream;
    };
    await session.prompt("Plan this");
    expect(requests).toHaveLength(1);
    await session.prompt("/relay-start demo");
    await vi.waitFor(() => {
      const last = manager.getBranch().at(-1);
      expect(last?.type === "custom_message" ? last.content : undefined).toMatch(/Verified result|checkpoint failed/);
    });
    await session.agent.waitForIdle();
    expect(errors).toEqual([]);
    const reopened = SessionManager.open(manager.getSessionFile() ?? "", cwd);
    const history = reopened.getBranch();
    expect(history.find((entry) => entry.type === "custom_message")).toMatchObject({
      customType: "relay-beta.v1", details: { kind: "relay-beta.v1", name: "demo", phase: "active", leg: 1 },
    });
    expect(history.filter((entry) => entry.type === "compaction")).toHaveLength(saved ? 2 : 0);
    expect(JSON.stringify(history)).toContain("Original discussion");
    expect(requests).toHaveLength(saved ? 5 : 3);
    expect(requests[2]).toContain("Relay context nearly full");
    const active = JSON.stringify(reopened.buildSessionProjection().messages);
    if (saved) {
      expect(requests[3]).not.toContain("Original discussion");
      expect(requests[4]).toContain("Leg 3");
      expect(active).toContain("Verified result");
    } else {
      expect(active).toContain("Original discussion");
      expect(active).toContain("checkpoint failed");
    }
  } finally {
    session?.dispose();
    await rm(cwd, { recursive: true, force: true });
  }
});
