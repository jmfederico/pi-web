import { lstat, mkdir, realpath, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { digest, moveDraftPacket, readDraft } from "./packet.js";

const channel = "pi-web:session-dispatch:v1";
const answersType = "pi-web.ask.answers";
const questionId = "relay-worktree-approval";
const approvalQuestion = {
  id: questionId,
  question: "Start this Relay in the new worktree?",
  options: [
    { value: "start", label: "Approve and start" },
    { value: "revise", label: "Revise" },
    { value: "cancel", label: "Cancel" },
  ],
};

type Branch = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;
type Git = (cwd: string, args: string[], signal?: AbortSignal) => Promise<string>;

interface DispatchPlan {
  name: string;
  sourceCwd: string;
  sourcePacket: string;
  cwd: string;
  branch: string;
  commit: string;
  charterHash: string;
  form: { context: string; questions: (typeof approvalQuestion)[] };
}

interface StartedSession { sessionId: string; cwd: string }
interface DispatchHost {
  start(input: { prompt: string; awaitCommand: true; cwd: string; name: string }): Promise<StartedSession>;
}

export function relayGit(exec: ExtensionAPI["exec"]): Git {
  return async (cwd, args, signal) => {
    const result = await exec("git", args, { cwd, timeout: 120_000, maxBuffer: 1024 * 1024, ...(signal === undefined ? {} : { signal }) });
    if (result.code !== 0 || result.killed) throw new Error(`git ${args[0] ?? ""} failed: ${result.stderr.trim() || `exit ${String(result.code)}`}`);
    return result.stdout;
  };
}

export function relayDispatchHost(events: ExtensionAPI["events"]): DispatchHost {
  return {
    async start(input) {
      let receipt: Promise<StartedSession> | undefined;
      events.emit(channel, { input, accept: (promise: Promise<StartedSession>) => { receipt = promise; } });
      if (receipt === undefined) throw new Error("This PI WEB session does not support session dispatch. No destination session was started.");
      return receipt;
    },
  };
}

export async function planRelayWorktree(git: Git, cwd: string, name: string, signal?: AbortSignal): Promise<DispatchPlan> {
  signal?.throwIfAborted();
  const sourceCwd = await realpath(cwd);
  const { directory: sourcePacket, charter } = await readDraft(sourceCwd, name);
  const [worktrees, head] = await Promise.all([
    git(sourceCwd, ["worktree", "list", "--porcelain", "-z"], signal),
    git(sourceCwd, ["rev-parse", "--verify", "HEAD^{commit}"], signal),
  ]);
  const first = worktrees.split("\0", 1)[0];
  if (first === undefined || !first.startsWith("worktree ")) throw new Error("Git did not identify this repository's main checkout.");
  const main = await realpath(first.slice("worktree ".length));
  const destination = join(dirname(main), `${basename(main)}-worktrees`, name);
  const branch = `relay/${name}`;
  const commit = head.trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit)) throw new Error("Git did not identify the starting commit.");
  // oxlint-disable-next-line eslint/no-control-regex -- control bytes cannot be shown reliably in the review
  if (/[\u0000-\u001f\u007f]/u.test(sourcePacket + destination)) throw new Error("The Relay paths contain characters that cannot be shown in the approval form.");
  const context = [
    `**Draft packet:** ${codeSpan(sourcePacket)}`,
    `**New worktree:** ${codeSpan(destination)}`,
    `**New branch:** ${codeSpan(branch)}`,
    `**Starting commit:** ${codeSpan(commit)}`,
    "The packet will move to the new worktree. This conversation will stay here.",
    "## Relay charter\n\n" + charter,
  ].join("\n\n");
  if (Array.from(context).length > 64 * 1024) throw new Error("Shorten the charter to fit in the approval form.");
  return { name, sourceCwd, sourcePacket, cwd: destination, branch, commit, charterHash: digest(charter), form: { context, questions: [approvalQuestion] } };
}

function codeSpan(value: string): string {
  const length = Math.max(0, ...Array.from(value.matchAll(/`+/gu), (match) => match[0].length));
  const fence = "`".repeat(length + 1);
  return `${fence} ${value} ${fence}`;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return;
  // oxlint-disable-next-line typescript/consistent-type-assertions -- validated object shape; all fields remain unknown
  return value as Record<string, unknown>;
}

export function requireWorktreeApproval(branch: Branch, plan: DispatchPlan): void {
  let outcome: Record<string, unknown> | undefined;
  // Use only the latest worktree approval form on the current branch. A new
  // review (even unanswered), skip, or subsequent user message invalidates an older approval.
  for (const entry of [...branch].reverse()) {
    if (entry.type === "custom_message" && entry.customType === answersType) {
      const details = record(entry.details);
      if (outcome === undefined && Array.isArray(details?.["questions"]) && details["questions"].some((response: unknown) => record(record(response)?.["question"])?.["id"] === questionId)) {
        outcome = details;
      }
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") break;
    if (message.role !== "toolResult" || message.toolName !== "ask_user" || message.isError) continue;
    const ask = record(record(message.details)?.["ask"]);
    const questions = ask?.["questions"];
    if (!Array.isArray(questions) || !questions.some((question: unknown) => record(question)?.["id"] === questionId)) continue;
    const question = record(questions[0]);
    const options = question?.["options"];
    const exactQuestion = questions.length === 1 && question?.["id"] === questionId && question["question"] === approvalQuestion.question
      && question["multiple"] !== true && question["detail"] === undefined
      && Array.isArray(options) && options.length === approvalQuestion.options.length
      && approvalQuestion.options.every((expected, index) => {
        const option = record(options[index]);
        return option?.["value"] === expected.value && option["label"] === expected.label && option["detail"] === undefined;
      });
    if (exactQuestion && ask?.["context"] === plan.form.context && typeof ask["askId"] === "string"
      && outcome?.["askId"] === ask["askId"] && outcome["reason"] === "submitted" && Array.isArray(outcome["questions"]) && outcome["questions"].length === 1) {
      const response = record(outcome["questions"][0]);
      const values = response?.["values"];
      if (record(response?.["question"])?.["id"] === questionId && response?.["answered"] === true && response["otherText"] === undefined
        && response["comment"] === undefined && Array.isArray(values) && values.length === 1 && values[0] === "start") return;
    }
    break;
  }
  throw new Error("Dispatch requires a current Approve and start selection in ask_user for this exact charter, worktree, and starting commit.");
}

async function ensureDirectory(path: string): Promise<void> {
  try { await mkdir(path); } catch (error) {
    if (!hasFsError(error, "EEXIST")) throw error;
  }
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw new Error(`Expected a real directory at ${path}`);
}

function hasFsError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function removeEmptyReservation(path: string): Promise<void> {
  // An operation may have created useful files before failing. Never remove them.
  try { await rmdir(path); } catch (error) {
    if (!hasFsError(error, "ENOENT")) console.warn("[relays-beta] Could not release directory reservation:", path, error);
  }
}

export async function dispatchRelayWorktree(
  git: Git, host: DispatchHost, cwd: string, name: string, getBranch: () => Branch, signal?: AbortSignal,
): Promise<StartedSession> {
  const plan = await planRelayWorktree(git, cwd, name, signal);
  signal?.throwIfAborted();
  requireWorktreeApproval(getBranch(), plan);

  const destinationPacket = join(plan.cwd, ".pi-web", "relays", plan.name);
  let packetLocation = plan.sourcePacket;
  try {
    await ensureDirectory(dirname(plan.cwd));
    await mkdir(plan.cwd); // Do not let Git adopt an existing empty directory.
    try {
      await git(plan.sourceCwd, ["worktree", "add", "-b", plan.branch, "--", plan.cwd, plan.commit], signal);
    } catch (error) {
      await removeEmptyReservation(plan.cwd);
      throw error;
    }
    signal?.throwIfAborted();
    const draft = await readDraft(plan.sourceCwd, name);
    if (draft.directory !== plan.sourcePacket || digest(draft.charter) !== plan.charterHash) throw new Error("The Relay draft changed after approval.");
    await ensureDirectory(join(plan.cwd, ".pi-web"));
    await ensureDirectory(dirname(destinationPacket));
    signal?.throwIfAborted();
    await mkdir(destinationPacket); // Reserve the name exclusively, even if a tracked packet there is empty.
    try {
      // Atomic within the filesystem; only the empty directory we reserved can be replaced.
      await moveDraftPacket(plan.sourcePacket, destinationPacket, signal);
    } catch (error) {
      await removeEmptyReservation(destinationPacket);
      if (hasFsError(error, "EXDEV")) throw new Error("The source packet and worktree must be on the same filesystem to move the packet safely.", { cause: error });
      throw error;
    }
    packetLocation = destinationPacket;
    signal?.throwIfAborted();
    return await host.start({ cwd: plan.cwd, name: `Relay ${name}`.slice(0, 60), awaitCommand: true, prompt: `/relay-start ${name} ${plan.charterHash}` });
  } catch (error) {
    throw new Error(`Relay dispatch failed. Packet: ${packetLocation}. Check ${plan.cwd} for any worktree or session created before the failure. ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
