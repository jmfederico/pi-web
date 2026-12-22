import { lstat, mkdir, realpath, rmdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { charterReviewFile, digest, moveDraftPacket, readDraft, saveCharterReview, verifyCharterReview } from "./packet.js";
import { relayFileLink } from "./packetLinks.js";

const channel = "pi-web:session-dispatch:v1";
const answersType = "pi-web.ask.answers";
const questionIdPrefix = "relay-worktree-approval:";
const approvalQuestion = {
  question: "Start this Relay in the new worktree?",
  options: [
    { value: "start", label: "Approve and start" },
    { value: "revise", label: "Revise" },
    { value: "cancel", label: "Cancel" },
  ],
};

type TranscriptBranch = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;
type Git = (cwd: string, args: string[], signal?: AbortSignal) => Promise<string>;

interface WorktreeRequest {
  name: string;
  branch?: string;
  path?: string;
  base?: string;
}

interface DispatchPlan {
  name: string;
  sourceCwd: string;
  sourcePacket: string;
  cwd: string;
  branch: string;
  commit: string;
  charter: string;
  charterHash: string;
  form: { context: string; questions: [{ id: string } & typeof approvalQuestion] };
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

async function defaultWorktreePath(git: Git, cwd: string, name: string, signal?: AbortSignal): Promise<string> {
  const worktrees = await git(cwd, ["worktree", "list", "--porcelain", "-z"], signal);
  const first = worktrees.split("\0", 1)[0];
  if (first === undefined || !first.startsWith("worktree ")) throw new Error("Git did not identify this repository's main checkout.");
  const main = await realpath(first.slice("worktree ".length));
  return join(dirname(main), `${basename(main)}-worktrees`, name);
}

async function checkBranch(git: Git, cwd: string, branch: string, signal?: AbortSignal): Promise<void> {
  const checked = await git(cwd, ["check-ref-format", "--branch", branch], signal);
  // Git accepts previous-checkout shorthand here; the form must show the literal new branch.
  if (checked.replace(/\r?\n$/u, "") !== branch) throw new Error("Specify a literal Git branch name.");
}

async function planRelayWorktree(git: Git, cwd: string, request: WorktreeRequest, signal?: AbortSignal): Promise<DispatchPlan> {
  signal?.throwIfAborted();
  const { name, path, base } = request;
  const sourceCwd = await realpath(cwd);
  const { directory: sourcePacket, charter } = await readDraft(sourceCwd, name);
  const branch = request.branch ?? `relay/${name}`;
  const [destination, head] = await Promise.all([
    path === undefined ? defaultWorktreePath(git, sourceCwd, name, signal) : resolve(sourceCwd, path),
    git(sourceCwd, ["rev-parse", "--verify", "--end-of-options", `${base ?? "HEAD"}^{commit}`], signal),
    checkBranch(git, sourceCwd, branch, signal),
  ]);
  const commit = head.trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit)) throw new Error("Git did not identify the starting commit.");
  // oxlint-disable-next-line eslint/no-control-regex -- control bytes cannot be shown reliably in the review
  if (/[\u0000-\u001f\u007f]/u.test(sourcePacket + destination)) throw new Error("The Relay paths contain characters that cannot be shown in the approval form.");
  const charterHash = digest(charter);
  const context = [
    relayFileLink(name, charterReviewFile(charterHash), "Open charter for review"),
    `**Draft packet:** ${codeSpan(sourcePacket)}`,
    `**New worktree:** ${codeSpan(destination)}`,
    `**New branch:** ${codeSpan(branch)}`,
    `**Starting commit:** ${codeSpan(commit)}`,
    "The packet will move to the new worktree. This conversation will stay here.",
  ].join("\n\n");
  if (Array.from(context).length > 64 * 1024) throw new Error("The Relay target details are too long for the approval form.");
  const question = { ...approvalQuestion, id: questionIdPrefix + charterHash };
  return { name, sourceCwd, sourcePacket, cwd: destination, branch, commit, charter, charterHash, form: { context, questions: [question] } };
}

export async function reviewRelayWorktree(git: Git, cwd: string, request: WorktreeRequest, signal?: AbortSignal): Promise<DispatchPlan["form"]> {
  const { sourcePacket, charter, form } = await planRelayWorktree(git, cwd, request, signal);
  // A later edit to charter.md must not change what an already posted form opens.
  await saveCharterReview(sourcePacket, charter, signal);
  return form;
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

function isWorktreeApproval(question: unknown): boolean {
  const id = record(question)?.["id"];
  return typeof id === "string" && id.startsWith(questionIdPrefix);
}

export function requireWorktreeApproval(branch: TranscriptBranch, plan: DispatchPlan): void {
  const [expected] = plan.form.questions;
  let outcome: Record<string, unknown> | undefined;
  // Use only the latest worktree approval form on the current branch. A new
  // review (even unanswered), skip, or subsequent user message invalidates an older approval.
  for (const entry of [...branch].reverse()) {
    if (entry.type === "custom_message" && entry.customType === answersType) {
      const details = record(entry.details);
      if (outcome === undefined && Array.isArray(details?.["questions"]) && details["questions"].some((response: unknown) => isWorktreeApproval(record(response)?.["question"]))) {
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
    if (!Array.isArray(questions) || !questions.some(isWorktreeApproval)) continue;
    const question = record(questions[0]);
    const options = question?.["options"];
    const exactQuestion = questions.length === 1 && question?.["id"] === expected.id && question["question"] === expected.question
      && question["multiple"] !== true && question["detail"] === undefined
      && Array.isArray(options) && options.length === expected.options.length
      && expected.options.every((choice, index) => {
        const option = record(options[index]);
        return option?.["value"] === choice.value && option["label"] === choice.label && option["detail"] === undefined;
      });
    if (exactQuestion && ask?.["context"] === plan.form.context && typeof ask["askId"] === "string"
      && outcome?.["askId"] === ask["askId"] && outcome["reason"] === "submitted" && Array.isArray(outcome["questions"]) && outcome["questions"].length === 1) {
      const response = record(outcome["questions"][0]);
      const values = response?.["values"];
      if (record(response?.["question"])?.["id"] === expected.id && response?.["answered"] === true && response["otherText"] === undefined
        && response["comment"] === undefined && Array.isArray(values) && values.length === 1 && values[0] === "start") return;
    }
    break;
  }
  throw new Error("Dispatch requires a current Approve and start selection in ask_user for this exact charter, worktree, branch, and starting commit.");
}

async function ensureDirectory(path: string): Promise<void> {
  const existing = await lstat(path).catch((error: unknown) => {
    if (!hasFsError(error, "ENOENT")) throw error;
    return undefined;
  });
  if (existing === undefined) {
    // Verify the parent before creating a child; recursive mkdir can write through a symlink.
    await ensureDirectory(dirname(path));
    try { await mkdir(path); } catch (error) {
      if (!hasFsError(error, "EEXIST")) throw error;
    }
  }
  if (!(existing ?? await lstat(path)).isDirectory() || await realpath(path) !== path) throw new Error(`Expected a real directory at ${path}`);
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
  git: Git, host: DispatchHost, cwd: string, request: WorktreeRequest, getBranch: () => TranscriptBranch, signal?: AbortSignal,
): Promise<StartedSession> {
  const plan = await planRelayWorktree(git, cwd, request, signal);
  signal?.throwIfAborted();
  requireWorktreeApproval(getBranch(), plan);
  await verifyCharterReview(plan.sourcePacket, plan.charterHash);
  signal?.throwIfAborted();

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
    const draft = await readDraft(plan.sourceCwd, plan.name);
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
    return await host.start({ cwd: plan.cwd, name: `Relay ${plan.name}`.slice(0, 60), awaitCommand: true, prompt: `/relay-start ${plan.name} ${plan.charterHash}` });
  } catch (error) {
    throw new Error(`Relay dispatch failed. Packet: ${packetLocation}. Check ${plan.cwd} for any worktree or session created before the failure. ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
