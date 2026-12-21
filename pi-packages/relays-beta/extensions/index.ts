import { defineTool, type ExtensionAPI, type ExtensionContext, type TurnEndEventResult } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { checkPacket, validName } from "../packet.js";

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

// A handoff stores the next leg on the compaction itself so they cannot diverge.
function current(ctx: ExtensionContext): Relay | undefined {
  const branch = ctx.sessionManager.getBranch();
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    const data = entry?.type === "custom" && entry.customType === marker ? entry.data
      : entry?.type === "compaction" ? entry.details : undefined;
    if (Value.Check(State, data)) return data;
  }
  return undefined;
}

function running(relay: Relay | undefined): relay is Relay & { phase: "active" | "saving" } {
  return relay?.phase === "active" || relay?.phase === "saving";
}

function bootstrap(relay: Relay): string {
  const documents = relay.handoff ?? "charter.md and status.md";
  return `Relay ${relay.name} · Leg ${String(relay.leg)}. Load the relay skill. Read ${documents} in .pi-web/relays/${relay.name}/. The charter is approved. Re-anchor to the finish line and continue in this session. Choose your own approach; stop for completion or a blocker.`;
}

async function prepareStart(ctx: ExtensionContext, name: string): Promise<Relay> {
  const prior = current(ctx);
  if (running(prior)) throw new Error("A Relay is already active. Use /relay-stop to pause it first.");
  const snapshot = await checkPacket(ctx.cwd, name, ctx.sessionManager.getSessionId());
  const leg = prior?.name === name ? prior.leg + 1 : 1;
  return { kind: marker, name, leg, phase: "active", ...snapshot };
}

function relayMessage(relay: Relay, content = bootstrap(relay)) {
  return {
    customType: marker, content, display: true,
    details: { kind: marker, phase: relay.phase, name: relay.name, leg: relay.leg },
  };
}

const Params = Type.Object({
  action: Type.Enum(["handoff", "blocked", "complete"]),
  report: Type.Optional(Type.String({ description: "Final report or specific help needed, shown to the human." })),
});

export default function relayBeta(pi: ExtensionAPI): void {
  pi.registerCommand("relay-start", {
    description: "Approve and start or resume a Relay in this session: /relay-start <name>",
    async handler(args, ctx) {
      const relay = await prepareStart(ctx, args.trim());
      pi.appendEntry(marker, relay);
      pi.sendMessage(relayMessage(relay), { triggerTurn: true });
    },
  });
  pi.registerCommand("relay-stop", {
    description: "Pause Relay handoffs and return to normal Pi compaction",
    handler(_args, ctx) {
      const relay = current(ctx);
      if (!running(relay)) throw new Error("No active Relay in this session.");
      pi.appendEntry(marker, { ...relay, phase: "paused" });
      ctx.ui.notify("Relay paused. Use /relay-start " + relay.name + " to resume.", "info");
      return Promise.resolve();
    },
  });

  pi.registerTool(defineTool({
    name: start,
    label: "Start Relay",
    exposure: "model-only",
    description: "Call alone only after the human selects Approve and start in ask_user for this exact Relay charter. A draft or an unanswered question is not approval.",
    parameters: Type.Object({ name: Type.String({ pattern: validName.source, description: "Packet directory name under .pi-web/relays/" }) }, { additionalProperties: false }),
    async execute(_id, { name }, signal, _update, ctx) {
      const relay = await prepareStart(ctx, name);
      signal?.throwIfAborted();
      return { content: [{ type: "text", text: "Relay packet verified." }], details: relay };
    },
  }));

  pi.registerTool(defineTool({
    name: checkpoint,
    label: "Relay checkpoint",
    exposure: "model-only",
    description: "Active Relay beta only. After saving status.md and appending log.md, call alone to hand off, complete or request help. Ends this leg.",
    parameters: Params,
    async execute(_id, args, signal, _update, ctx) {
      const relay = current(ctx);
      if (!running(relay)) throw new Error("No active Relay. Obtain approval before starting a Relay.");
      try {
        const snapshot = await checkPacket(ctx.cwd, relay.name, ctx.sessionManager.getSessionId(), relay, args.action === "handoff");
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

  pi.on("turn_end", (event, ctx): TurnEndEventResult | undefined => {
    if (event.outcome !== "completed") return;
    const activation = event.toolResults.find((tool) => tool.toolName === start && !tool.isError);
    if (activation) {
      const data = activation.details;
      if (event.toolResults.length !== 1 || !Value.Check(State, data) || data.phase !== "active") {
        return { entries: [...event.entries, { type: "custom_message", customType: marker, display: true,
          content: "Relay did not start. Call relay_start alone for the approved charter." }] };
      }
      return { entries: [...event.entries, { type: "custom", customType: marker, data },
        { type: "custom_message", ...relayMessage(data) }] };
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
      return { entries: [...event.entries, { type: "custom", customType: marker, data: next },
        { type: "custom_message", ...relayMessage(next, report ?? next.phase) }] };
    }
    if (relay.phase === "saving") return;
    const usage = ctx.getContextUsage();
    if (usage?.tokens == null || usage.contextWindow <= 0) return;
    // Leave room for packet edits and tool results, including on smaller models.
    const reserve = Math.min(usage.contextWindow / 2, Math.max(32_768, usage.contextWindow * 0.15));
    if (usage.tokens < usage.contextWindow - reserve) return;
    // Do not force a turn here: a terminating tool may be waiting for a human.
    return { entries: [...event.entries, { type: "custom", customType: marker, data: { ...relay, phase: "saving" } },
      { type: "custom_message", customType: marker, display: true,
        content: "Relay context nearly full. Save the baton in status.md, append this leg to log.md and call relay_checkpoint alone with action handoff. If blocked or done, report that instead." }] };
  });
}
