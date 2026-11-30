import { terminalTitlePresentationField } from "./terminalTitlePresentation.js";
import type {
  TerminalTitlePresentation,
  JsonObject,
  JsonValue,
  AnyTerminalCommandRun,
  TerminalCommandRunStatus,
  PluginPeerChannel,
  PluginPeerChannelClose,
  PluginPeer,
  WorkspaceTerminalCommandInput,
} from "@jmfederico/pi-web/plugin-api";

export interface TerminalInfo {
  /** Older workspace-only peers omit scope. */
  scope?: "workspace" | "maintenance";
  projectId?: string;
  workspaceId?: string;
  id: string;
  cwd: string;
  name: string;
  titlePresentation?: TerminalTitlePresentation;
  /** Present only for an automatically named shell; name remains the wire fallback. */
  defaultShellNumber?: number;
  createdAt: string;
  exited: boolean;
  exitCode?: number;
  commandRunId?: string;
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalCommandRunFilter {
  terminalId?: string;
  statuses?: TerminalCommandRunStatus[];
  metadata?: Record<string, string>;
}

export interface TerminalInputFrame extends JsonObject {
  type: "input";
  data: string;
}

export interface TerminalResizeFrame extends JsonObject {
  type: "resize";
  cols: number;
  rows: number;
}

export type TerminalClientFrame = TerminalInputFrame | TerminalResizeFrame;

export type TerminalServerFrame =
  | { type: "output"; data: string; replay: false }
  | { type: "output"; data: string; replay: true; replayComplete: boolean }
  | { type: "exit"; exitCode?: number }
  | { type: "error"; message: string };

/** The peer channel contract allows at most 64 KiB of plugin JSON per frame. */
export const TERMINAL_CHANNEL_DATA_JSON_MAX_BYTES = 64 * 1024;
const EMPTY_TERMINAL_INPUT_FRAME_BYTES = utf8Bytes(JSON.stringify({ type: "input", data: "" }));

/** Split Xterm input without breaking Unicode code points or JSON byte bounds. */
export function terminalInputFrames(data: string): TerminalInputFrame[] {
  if (data === "") return [];
  const frames: TerminalInputFrame[] = [];
  let characters: string[] = [];
  let frameBytes = EMPTY_TERMINAL_INPUT_FRAME_BYTES;
  for (const character of data) {
    const serializedCharacter = JSON.stringify(character);
    const characterBytes = utf8Bytes(serializedCharacter) - 2; // surrounding JSON quotes are already in the empty-frame overhead
    if (characters.length !== 0 && frameBytes + characterBytes > TERMINAL_CHANNEL_DATA_JSON_MAX_BYTES) {
      frames.push({ type: "input", data: characters.join("") });
      characters = [];
      frameBytes = EMPTY_TERMINAL_INPUT_FRAME_BYTES;
    }
    if (frameBytes + characterBytes > TERMINAL_CHANNEL_DATA_JSON_MAX_BYTES) {
      throw new Error("Terminal input character exceeds the peer channel frame limit");
    }
    characters.push(character);
    frameBytes += characterBytes;
  }
  if (characters.length !== 0) frames.push({ type: "input", data: characters.join("") });
  return frames;
}

export interface TerminalAttachOptions {
  terminalId: string;
  size?: TerminalSize;
  signal?: AbortSignal;
  onFrame(frame: TerminalServerFrame): void;
}

/** Typed client for the Terminal package's private peer protocol. */
export class TerminalPeerClient {
  private readonly request: NonNullable<PluginPeer["request"]>;

  private readonly peer: PluginPeer;

  constructor(private readonly binding: { scope: "workspace" | "maintenance"; peer: PluginPeer }) {
    this.peer = binding.peer;
    this.request = requirePeerRequest(binding.peer);
  }

  private scoped<T extends { scope?: "workspace" | "maintenance" }>(value: T): T {
    if ((value.scope ?? "workspace") !== this.binding.scope) {
      throw new Error(`Terminal response scope does not match ${this.binding.scope} binding`);
    }
    return value;
  }

  async list(signal?: AbortSignal): Promise<TerminalInfo[]> {
    return parseTerminalInfoArray(await this.request("terminal.list", null, signal === undefined ? undefined : { signal })).map((info) => this.scoped(info));
  }

  async create(size?: TerminalSize, signal?: AbortSignal): Promise<TerminalInfo> {
    const input: JsonValue = size === undefined ? {} : { cols: size.cols, rows: size.rows };
    return this.scoped(parseTerminalInfo(await this.request("terminal.create", input, signal === undefined ? undefined : { signal })));
  }

  async close(terminalId: string, signal?: AbortSignal): Promise<void> {
    parseClosed(await this.request("terminal.close", { terminalId }, signal === undefined ? undefined : { signal }));
  }

  async continue(terminalId: string, signal?: AbortSignal): Promise<TerminalInfo> {
    return this.scoped(parseTerminalInfo(await this.request("terminal.continue", { terminalId }, signal === undefined ? undefined : { signal })));
  }

  async runCommand(origin: string, input: WorkspaceTerminalCommandInput, signal?: AbortSignal): Promise<{ run: AnyTerminalCommandRun; dismissalToken?: string }> {
    const dismissible = this.binding.scope === "workspace";
    const result = await this.request("terminal.run", {
      origin,
      title: input.title,
      command: input.command,
      metadata: input.metadata ?? {},
      ...(dismissible ? { dismissible: true } : {}),
    }, signal === undefined ? undefined : { signal });
    const run = this.scoped(parseTerminalCommandRun(result));
    const token = dismissible ? requireRecord(result, "Terminal command run")["dismissalToken"] : undefined;
    if (token === undefined) return { run };
    if (typeof token !== "string" || token === "") throw new Error("Invalid Terminal dismissal credential");
    return { run, dismissalToken: token };
  }

  async dismissCommandRun(runId: string, dismissalToken: string, signal: AbortSignal): Promise<void> {
    const result = requireRecord(await this.request("terminal.dismiss-run", { runId, dismissalToken }, { signal }), "Terminal dismiss response");
    if (result["dismissed"] !== true) throw new Error("Invalid Terminal dismiss response");
  }

  async listCommandRuns(filter: TerminalCommandRunFilter = {}, signal?: AbortSignal): Promise<AnyTerminalCommandRun[]> {
    return parseTerminalCommandRunArray(await this.request("terminal.list-runs", terminalCommandRunFilterInput(filter), signal === undefined ? undefined : { signal })).map((run) => this.scoped(run));
  }

  async getCommandRun(runId: string, signal?: AbortSignal): Promise<AnyTerminalCommandRun | undefined> {
    const value = await this.request("terminal.get-run", { runId }, signal === undefined ? undefined : { signal });
    return value === null ? undefined : this.scoped(parseTerminalCommandRun(value));
  }

  async cancelCommandRun(runId: string, signal?: AbortSignal): Promise<AnyTerminalCommandRun> {
    return this.scoped(parseTerminalCommandRun(await this.request("terminal.cancel-run", { runId }, signal === undefined ? undefined : { signal })));
  }

  async attach(options: TerminalAttachOptions): Promise<PluginPeerChannel> {
    const openChannel = requirePeerChannel(this.peer);
    return openChannel("terminal.attach", {
      terminalId: options.terminalId,
      ...(options.size ?? {}),
    }, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      onData: (data) => { options.onFrame(parseTerminalServerFrame(data)); },
    });
  }
}

function requirePeerRequest(peer: PluginPeer): NonNullable<PluginPeer["request"]> {
  if (peer.request === undefined) {
    throw new Error("Required Terminal peer request capability is unavailable");
  }
  return peer.request.bind(peer);
}

function requirePeerChannel(peer: PluginPeer): NonNullable<PluginPeer["openChannel"]> {
  if (peer.openChannel === undefined) {
    throw new Error("Required Terminal peer channel capability is unavailable");
  }
  return peer.openChannel.bind(peer);
}

function terminalCommandRunFilterInput(filter: TerminalCommandRunFilter): JsonValue {
  return {
    ...(filter.terminalId === undefined ? {} : { terminalId: filter.terminalId }),
    ...(filter.statuses === undefined ? {} : { statuses: filter.statuses }),
    ...(filter.metadata === undefined ? {} : { metadata: filter.metadata }),
  };
}

export function parseTerminalInfo(value: unknown): TerminalInfo {
  const record = requireRecord(value, "Terminal info");
  return {
    ...parseTerminalInfoScope(record),
    id: requireString(record, "id", "Terminal info"),
    cwd: requireString(record, "cwd", "Terminal info"),
    name: requireString(record, "name", "Terminal info"),
    ...terminalTitlePresentationField(record["titlePresentation"]),
    ...optionalNumberField(record, "defaultShellNumber", "Terminal info"),
    createdAt: requireString(record, "createdAt", "Terminal info"),
    exited: requireBoolean(record, "exited", "Terminal info"),
    ...optionalNumberField(record, "exitCode", "Terminal info"),
    ...optionalStringField(record, "commandRunId", "Terminal info"),
  };
}

function parseTerminalInfoScope(record: Record<string, unknown>): Pick<TerminalInfo, "scope" | "projectId" | "workspaceId"> {
  const scope = record["scope"];
  if (scope === "maintenance") {
    if (record["projectId"] !== undefined || record["workspaceId"] !== undefined) throw new Error("Maintenance terminal must not contain workspace identity");
    return { scope };
  }
  if (scope !== undefined && scope !== "workspace") throw new Error("Invalid Terminal info scope");
  return {
    ...(scope === undefined ? {} : { scope }),
    ...optionalStringField(record, "projectId", "Terminal info"),
    ...optionalStringField(record, "workspaceId", "Terminal info"),
  };
}

export function parseTerminalCommandRun(value: unknown): AnyTerminalCommandRun {
  const record = requireRecord(value, "Terminal command run");
  return {
    id: requireString(record, "id", "Terminal command run"),
    origin: requireString(record, "origin", "Terminal command run"),
    ...parseCommandRunScope(record),
    terminalId: requireString(record, "terminalId", "Terminal command run"),
    title: requireString(record, "title", "Terminal command run"),
    ...terminalTitlePresentationField(record["titlePresentation"]),
    command: requireString(record, "command", "Terminal command run"),
    status: parseTerminalCommandRunStatus(record["status"]),
    ...optionalNumberField(record, "exitCode", "Terminal command run"),
    createdAt: requireString(record, "createdAt", "Terminal command run"),
    ...optionalStringField(record, "startedAt", "Terminal command run"),
    ...optionalStringField(record, "completedAt", "Terminal command run"),
    metadata: parseStringRecord(record["metadata"], "Terminal command run metadata"),
  };
}

function parseCommandRunScope(record: Record<string, unknown>): { scope: "maintenance" } | { projectId: string; workspaceId: string } {
  if (record["scope"] === "maintenance") {
    if (record["projectId"] !== undefined || record["workspaceId"] !== undefined) throw new Error("Maintenance command run must not contain workspace identity");
    return { scope: "maintenance" };
  }
  if (record["scope"] !== undefined && record["scope"] !== "workspace") throw new Error("Invalid Terminal command run scope");
  return {
    projectId: requireString(record, "projectId", "Terminal command run"),
    workspaceId: requireString(record, "workspaceId", "Terminal command run"),
  };
}

export function parseTerminalServerFrame(value: unknown): TerminalServerFrame {
  const record = requireRecord(value, "Terminal channel frame");
  const type = record["type"];
  if (type === "output") {
    const data = requireStringValue(record, "data", "Terminal output frame");
    const replay = record["replay"];
    if (replay === false) {
      if (record["replayComplete"] !== undefined) throw new Error("Terminal live output frame must not declare replay completion");
      return { type, data, replay };
    }
    if (replay === true) {
      const replayComplete = record["replayComplete"];
      if (typeof replayComplete !== "boolean") throw new Error("Terminal replay output frame replayComplete must be a boolean");
      return { type, data, replay, replayComplete };
    }
    throw new Error("Terminal output frame replay must be a boolean");
  }
  if (type === "exit") return { type, ...optionalNumberField(record, "exitCode", "Terminal exit frame") };
  if (type === "error") return { type, message: requireStringValue(record, "message", "Terminal error frame") };
  throw new Error("Invalid Terminal channel frame");
}

export function terminalChannelFailureMessage(close: PluginPeerChannelClose): string | undefined {
  if (close.error !== undefined) return `${close.error.code}: ${close.error.message}`;
  if (close.code === 1000 && close.wasClean) return undefined;
  return close.reason === "" ? `Terminal channel closed with code ${String(close.code)}` : close.reason;
}

function parseTerminalInfoArray(value: unknown): TerminalInfo[] {
  if (!Array.isArray(value)) throw new Error("Terminal list response must be an array");
  return value.map(parseTerminalInfo);
}

function parseTerminalCommandRunArray(value: unknown): AnyTerminalCommandRun[] {
  if (!Array.isArray(value)) throw new Error("Terminal command run list response must be an array");
  return value.map(parseTerminalCommandRun);
}

function parseClosed(value: unknown): void {
  const record = requireRecord(value, "Terminal close response");
  if (record["closed"] !== true) throw new Error("Terminal close response is invalid");
}

function parseTerminalCommandRunStatus(value: unknown): TerminalCommandRunStatus {
  if (value === "queued" || value === "running" || value === "succeeded" || value === "failed") return value;
  throw new Error("Invalid Terminal command run status");
}

function parseStringRecord(value: unknown, label: string): Record<string, string> {
  const record = requireRecord(value, label);
  return Object.fromEntries(Object.entries(record).map(([key, child]) => {
    if (typeof child !== "string") throw new Error(`${label} ${key} must be a string`);
    return [key, child];
  }));
}

function optionalStringField(record: Record<string, unknown>, key: string, label: string): Record<string, string> {
  const value = record[key];
  if (value === undefined) return {};
  if (typeof value !== "string") throw new Error(`${label} ${key} must be a string`);
  return { [key]: value };
}

function optionalNumberField(record: Record<string, unknown>, key: string, label: string): Record<string, number> {
  const value = record[key];
  if (value === undefined) return {};
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} ${key} must be a finite number`);
  return { [key]: value };
}

function requireString(record: Record<string, unknown>, key: string, label: string): string {
  const value = requireStringValue(record, key, label);
  if (value === "") throw new Error(`${label} ${key} must not be empty`);
  return value;
}

function requireStringValue(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== "string") throw new Error(`${label} ${key} must be a string`);
  return value;
}

function requireBoolean(record: Record<string, unknown>, key: string, label: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") throw new Error(`${label} ${key} must be a boolean`);
  return value;
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
