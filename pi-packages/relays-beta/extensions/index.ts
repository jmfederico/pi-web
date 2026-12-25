import { defineTool, getAgentDir, type ExtensionAPI, type ExtensionContext, type TurnEndEventResult } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { handoffReason, loadHandoffTokens } from "../handoffLimit.js";
import { checkPacket, startDispatchedPacket, validName } from "../packet.js";
import { relayFileLink } from "../packetLinks.js";
import { approvedDraftHash, reviewRelayDraft } from "../relayApproval.js";
import { relayMetadataDraft } from "../browser/sessionLink.js";
import { dispatchRelayWorktree, relayDispatchHost, relayGit, reviewRelayWorktree } from "../worktreeDispatch.js";

const marker = "relay-beta.v1";
const start = "relay_start";
const checkpoint = "relay_checkpoint";
const State = Type.Object({
  kind: Type.Literal(marker),
  name: Type.String({ pattern: validName.source }),
  leg: Type.Integer({ minimum: 1 }),
  phase: Type.Enum(["active", "saving", "blocked", "complete", "paused"]),
  handoff: Type.Optional(Type.String({ pattern: "^[.]handoff-[a-f0-9]{64}[.]md$" })),
  status: Type.String(), logLength: Type.Integer({ minimum: 1 }), logHash: Type.String(),
});
type Relay = Static<typeof State>;

// The checkout does not rewind with the transcript. Only the branch containing
// the latest session-wide transition can advance it; commands can still pause it.
function current(ctx: ExtensionContext, scope: "branch" | "session" = "branch"): Relay | undefined {
  const entries = ctx.sessionManager.getEntries();
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry) continue;
    const data = entry.type === "custom" && entry.customType === marker ? entry.data
      : entry.type === "compaction" ? entry.details : undefined;
    if (!Value.Check(State, data)) continue;
    if (scope === "session" || ctx.sessionManager.getBranch().some((item) => item.id === entry.id)) return data;
    return undefined;
  }
  return undefined;
}

function running(relay: Relay | undefined): relay is Relay & { phase: "active" | "saving" } {
  return relay?.phase === "active" || relay?.phase === "saving";
}

function bootstrap(relay: Relay): string {
  const charter = relayFileLink(relay.name, "charter.md", "Charter");
  const status = relay.handoff === undefined
    ? relayFileLink(relay.name, "status.md", "Status")
    : relayFileLink(relay.name, relay.handoff, "Saved handoff");
  return `Relay ${relay.name} · Leg ${String(relay.leg)}\n\n${charter} · ${status}\n\nCheckpoint instructions: relay skill.`;
}

async function prepareStart(ctx: ExtensionContext, name: string, approval?: { source: "review" | "dispatch"; charterHash: string }): Promise<Relay> {
  const prior = current(ctx, "session");
  if (running(prior)) throw new Error("A Relay is already active. Use /relay-stop to pause it first.");
  const signal = ctx.signal;
  const sessionId = ctx.sessionManager.getSessionId();
  if (approval?.source === "dispatch") {
    if (prior !== undefined) throw new Error("A dispatched Relay must start in a fresh session.");
    const snapshot = await startDispatchedPacket(ctx.cwd, name, sessionId, approval.charterHash, signal);
    return { kind: marker, name, leg: 1, phase: "active", ...snapshot };
  }
  const snapshot = await checkPacket(ctx.cwd, name, sessionId, { signal, approvedCharterHash: approval?.charterHash });
  signal?.throwIfAborted();
  const leg = prior?.name === name ? prior.leg + 1 : 1;
  return { kind: marker, name, leg, phase: "active", ...snapshot };
}

// PI WEB acts on interventionRequired before turn_end can reject a mixed batch.
function requireSoloTool(ctx: ExtensionContext, callId: string, failure: string): void {
  const branch = ctx.sessionManager.getBranch();
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
    const calls = entry.message.content.filter((part) => part.type === "toolCall");
    if (calls.length === 1 && calls[0]?.id === callId) return;
    break;
  }
  throw new Error(failure);
}

function relayMessage(relay: Relay, content = bootstrap(relay)) {
  return {
    customType: marker, content, display: true,
    details: { kind: marker, phase: relay.phase, name: relay.name, leg: relay.leg },
  };
}

const NameParam = Type.String({ pattern: validName.source, description: "Packet directory name under .pi-web/relays/" });
const StartParams = Type.Object({ name: NameParam }, { additionalProperties: false });
const WorktreeParams = Type.Object({
  name: NameParam,
  branch: Type.Optional(Type.String({ minLength: 1, description: "New Git branch. Defaults to relay/<name>." })),
  path: Type.Optional(Type.String({ minLength: 1, description: "New worktree path, absolute or relative to this checkout. Defaults to <main-checkout>-worktrees/<name>." })),
  base: Type.Optional(Type.String({ minLength: 1, description: "Git revision for the starting commit. Defaults to this checkout's HEAD." })),
}, { additionalProperties: false });
const Params = Type.Object({
  action: Type.Enum(["handoff", "blocked", "complete"]),
  report: Type.Optional(Type.String({ description: "Final report or specific help needed, shown to the human." })),
});

export default function relayBeta(pi: ExtensionAPI): void {
  const git = relayGit((...args) => pi.exec(...args));
  const dispatchHost = relayDispatchHost(pi.events);
  let reportedLimitError: string | undefined;

  // Read on every check so edits reach an active Relay. A bad value is reported
  // once, not every turn, and leaves the context-window rule in force.
  function handoffLimit(ctx: ExtensionContext): number | undefined {
    try {
      const limit = loadHandoffTokens(getAgentDir());
      reportedLimitError = undefined;
      return limit;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== reportedLimitError) ctx.ui.notify("Relay handoff limit ignored. " + message, "error");
      reportedLimitError = message;
      return undefined;
    }
  }

  pi.registerTool(defineTool({
    name: "review_relay",
    label: "Prepare Relay review",
    exposure: "model-only",
    description: "Save a copy of the draft charter for review in this conversation. Pass the returned form unchanged to ask_user alone for approval.",
    parameters: StartParams,
    async execute(_id, { name }, signal, _update, ctx) {
      const form = await reviewRelayDraft(ctx.cwd, name, ctx.sessionManager.getSessionId(), signal);
      return { content: [{ type: "text", text: JSON.stringify(form) }], details: {} };
    },
  }));
  pi.registerTool(defineTool({
    name: "review_relay_worktree",
    label: "Prepare Relay worktree review",
    exposure: "model-only",
    description: "Save a copy of the draft charter for review and propose a new Git worktree without creating it. Pass the returned form unchanged to ask_user alone for approval.",
    parameters: WorktreeParams,
    async execute(_id, request, signal, _update, ctx) {
      const form = await reviewRelayWorktree(git, ctx.cwd, request, signal);
      return { content: [{ type: "text", text: JSON.stringify(form) }], details: {} };
    },
  }));
  pi.registerTool(defineTool({
    name: "dispatch_relay_worktree",
    label: "Start Relay in worktree",
    exposure: "model-only",
    description: "Call alone with the same arguments as review_relay_worktree after the human selects Approve and start on the unchanged form. Create the worktree, move the draft, and start one independent Relay there.",
    parameters: WorktreeParams,
    async execute(id, request, signal, _update, ctx) {
      requireSoloTool(ctx, id, "Call dispatch_relay_worktree alone for the approved worktree.");
      const started = await dispatchRelayWorktree(git, dispatchHost, ctx.cwd, request, () => ctx.sessionManager.getBranch(), signal);
      return { content: [{ type: "text", text: `Started Relay ${request.name} in session ${started.sessionId} at ${started.cwd}. This conversation stayed in its original workspace.` }], details: started };
    },
  }));
  pi.registerCommand("relay-start", {
    description: "Approve and start or resume a Relay in this session: /relay-start <name>",
    async handler(args, ctx) {
      const [name = "", charterHash, ...extra] = args.trim().split(/\s+/u);
      if (extra.length > 0 || (charterHash !== undefined && !/^[a-f0-9]{64}$/u.test(charterHash))) throw new Error("Use /relay-start <name>.");
      if (charterHash !== undefined && ctx.model === undefined) throw new Error("No model is selected in the destination session.");
      const relay = await prepareStart(ctx, name, charterHash === undefined ? undefined : { source: "dispatch", charterHash });
      pi.appendEntry(marker, relay);
      const metadata = relayMetadataDraft(pi.events, ctx.sessionManager.getSessionId(), relay.name);
      if (metadata !== undefined) pi.appendEntry(metadata.customType, metadata.data);
      pi.sendMessage(relayMessage(relay), { triggerTurn: true });
    },
  });
  pi.registerCommand("relay-stop", {
    description: "Pause Relay handoffs and return to normal Pi compaction",
    handler(_args, ctx) {
      const relay = current(ctx, "session");
      if (!running(relay)) throw new Error("No active Relay in this session.");
      pi.appendEntry(marker, { ...relay, phase: "paused" });
      const metadata = relayMetadataDraft(pi.events, ctx.sessionManager.getSessionId(), null);
      if (metadata !== undefined) pi.appendEntry(metadata.customType, metadata.data);
      ctx.ui.notify("Relay paused. Use /relay-start " + relay.name + " to resume.", "info");
      return Promise.resolve();
    },
  });

  pi.registerTool(defineTool({
    name: start,
    label: "Start Relay",
    exposure: "model-only",
    description: "Call alone only after the human selects Approve and start in ask_user for this exact Relay charter. A draft or an unanswered question is not approval.",
    parameters: StartParams,
    execute(_id, { name }, signal) {
      signal?.throwIfAborted();
      return Promise.resolve({ content: [{ type: "text" as const, text: "Relay start requested." }], details: { name } });
    },
  }));

  pi.registerTool(defineTool({
    name: checkpoint,
    label: "Relay checkpoint",
    exposure: "model-only",
    description: "Active Relay beta only. After saving status.md and appending log.md, call alone to hand off, complete or request help. Ends this leg.",
    parameters: Params,
    async execute(callId, args, signal, _update, ctx) {
      requireSoloTool(ctx, callId, "Call relay_checkpoint alone after saving the Relay packet.");
      const relay = current(ctx);
      if (!running(relay)) throw new Error("No active Relay. Obtain approval before starting a Relay.");
      try {
        const snapshot = await checkPacket(ctx.cwd, relay.name, ctx.sessionManager.getSessionId(), { previous: relay, handoff: args.action === "handoff", signal });
        signal?.throwIfAborted();
        const handoff = args.action === "handoff";
        const report = args.report?.trim() ?? "";
        if (!handoff && !report) throw new Error("Include a report for the human.");
        const next: Relay = { ...relay, ...snapshot, leg: relay.leg + Number(handoff), phase: args.action === "handoff" ? "active" : args.action };
        return { terminate: true, content: [{ type: "text", text: handoff ? "Baton saved." : report }], details: next.phase === "blocked" ? { ...next, interventionRequired: true } : next };
      } catch (error) {
        signal?.throwIfAborted();
        return { terminate: true, content: [{ type: "text", text: "Relay checkpoint failed. Context retained. " + String(error) }], details: { ...relay, phase: "blocked", interventionRequired: true } };
      }
    },
  }));

  pi.on("session_before_compact", (_event, ctx) => {
    if (!running(current(ctx))) return;
    ctx.ui.notify("Relay retained the current context. Save a checkpoint or use /relay-stop before ordinary compaction.", "warning");
    return { cancel: true };
  });

  pi.on("turn_end", async (event, ctx): Promise<TurnEndEventResult | undefined> => {
    if (event.outcome !== "completed") return;
    const activation = event.toolResults.find((tool) => tool.toolName === start && !tool.isError);
    if (activation) {
      const request = activation.details;
      if (event.toolResults.length !== 1 || !Value.Check(StartParams, request)) {
        return { entries: [...event.entries, { type: "custom_message", customType: marker, display: true,
          content: "Relay did not start. Call relay_start alone for the approved charter." }] };
      }
      try {
        const charterHash = await approvedDraftHash(ctx.cwd, request.name, ctx.sessionManager.getSessionId(), () => ctx.sessionManager.getBranch());
        const data = await prepareStart(ctx, request.name, { source: "review", charterHash });
        const metadata = relayMetadataDraft(pi.events, ctx.sessionManager.getSessionId(), data.name);
        return { entries: [...event.entries, { type: "custom", customType: marker, data }, ...(metadata === undefined ? [] : [metadata]),
          { type: "custom_message", ...relayMessage(data) }] };
      } catch (error) {
        if (ctx.signal?.aborted === true) return;
        return { entries: [...event.entries, { type: "custom_message", customType: marker, display: true,
          content: "Relay did not start. " + String(error) }] };
      }
    }
    const relay = current(ctx);
    if (!running(relay)) return;
    const result = event.toolResults.find((tool) => tool.toolName === checkpoint);
    if (result) {
      const next = result.details;
      if (event.toolResults.length !== 1 || result.isError || !Value.Check(State, next)) {
        return { entries: [...event.entries, { type: "custom_message", customType: marker, display: true,
          content: "Relay did not reset. Check the saved record and call relay_checkpoint alone." }] };
      }
      if (next.phase === "active") {
        return { entries: [...event.entries,
          { type: "compaction", firstKeptEntryId: null, summary: "Relay baton saved.", details: next },
          { type: "custom_message", ...relayMessage(next) }], continue: true };
      }
      const report = result.content.find((part) => part.type === "text")?.text;
      const metadata = relayMetadataDraft(pi.events, ctx.sessionManager.getSessionId(), null);
      return { entries: [...event.entries, { type: "custom", customType: marker, data: next }, ...(metadata === undefined ? [] : [metadata]),
        { type: "custom_message", ...relayMessage(next, report ?? next.phase) }] };
    }
    if (relay.phase === "saving") return;
    const usage = ctx.getContextUsage();
    if (usage?.tokens == null || usage.contextWindow <= 0) return;
    const reason = handoffReason({ tokens: usage.tokens, contextWindow: usage.contextWindow }, handoffLimit(ctx));
    if (reason === undefined) return;
    // Do not force a turn here: a terminating tool may be waiting for a human.
    return { entries: [...event.entries, { type: "custom", customType: marker, data: { ...relay, phase: "saving" } },
      { type: "custom_message", customType: marker, display: true,
        content: (reason === "window" ? "Relay context nearly full." : "Relay reached its configured handoff limit.") + " Save the baton in status.md, append this leg to log.md and call relay_checkpoint alone with action handoff. If blocked or done, report that instead." }] };
  });
}
