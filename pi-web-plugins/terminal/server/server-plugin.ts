import type {
  JsonObject,
  JsonValue,
  PluginCapability,
  PluginCapabilityProvision,
  ServerPluginPeerV5 as ServerPluginPeer,
  ServerPluginPeerChannel,
  ServerPluginPeerChannelOpenContextV5 as ServerPluginPeerChannelOpenContext,
  ServerPluginPeerRequestContextV5 as ServerPluginPeerRequestContext,
  PiWebServerPlugin,
  ServerPluginStartContext,
  ServerPluginActivationV5 as ServerPluginActivation,
  ServerPluginActivationContextV5 as ServerPluginActivationContext,
} from "@jmfederico/pi-web/server-plugin-api";
import {
  TerminalService,
  snapshotMaintenanceExecutionContext,
  type MaintenanceExecutionContext,
  type CreateTerminalOptions,
  type RunTerminalCommandOptions,
  type TerminalActivitySink,
  type TerminalCommandRun,
  type TerminalCommandRunFilter,
  type TerminalCommandRunStatus,
  type TerminalInfo,
  type TerminalScope,
} from "./terminalService.js";

import { createDefaultPtyProvider } from "./ptyComposition.js";

const TERMINAL_CHANNEL_OUTPUT_FRAME_TARGET_BYTES = 60 * 1024;

interface RequiredTerminalServiceContribution {
  closeForCwd(cwd: string): void;
  runCommand(options: RunTerminalCommandOptions): TerminalCommandRun;
  bindActivitySink(sink: TerminalActivitySink): void;
}

export const TERMINAL_SERVICE_CAPABILITY = Object.freeze({
  pluginId: "pi-web.terminal",
  id: "service",
  version: 1,
  parse: snapshotTerminalServiceCapability,
}) satisfies PluginCapability<RequiredTerminalServiceContribution, 1>;

interface TerminalActivation extends ServerPluginActivation {
  provides: readonly [PluginCapabilityProvision<RequiredTerminalServiceContribution, 1>];
}

/** Private host composition capability; never derived from plugin dataDirectory. */
export const MAINTENANCE_TERMINAL_CAPABILITY = Object.freeze({
  pluginId: "pi-web.host",
  id: "terminal-maintenance",
  version: 1,
  parse: snapshotMaintenanceExecutionContext,
}) satisfies PluginCapability<MaintenanceExecutionContext, 1>;

const plugin: PiWebServerPlugin = {
  apiVersion: 5,
  requires: [MAINTENANCE_TERMINAL_CAPABILITY],
  name: "Terminal",
  activate(context) {
    return activateTerminalPlugin(context);
  },
};

export default plugin;

export function activateTerminalPlugin(context: ServerPluginActivationContext): TerminalActivation {
  if (context.pluginId !== "pi-web.terminal") {
    throw new Error(`Terminal server entry must activate as plugin id pi-web.terminal, received ${context.pluginId}`);
  }
  const notices = context.notices;
  if (notices?.version !== 1) {
    throw new Error("Terminal server entry requires server notice reporter version 1");
  }
  const service = new TerminalService(createDefaultPtyProvider(), (input) => { notices.record(input); });
  const requiredTerminalService: RequiredTerminalServiceContribution = Object.freeze({
    closeForCwd: (cwd: string) => { service.closeForCwd(cwd); },
    runCommand: (options: RunTerminalCommandOptions) => service.runCommand(options),
    bindActivitySink: (sink: TerminalActivitySink) => { service.bindActivitySink(sink); },
  });
  const serviceProvision = Object.freeze({
    capability: TERMINAL_SERVICE_CAPABILITY,
    value: requiredTerminalService,
  }) satisfies PluginCapabilityProvision<RequiredTerminalServiceContribution, 1>;
  let stopped = false;
  return Object.freeze({
    peer: createTerminalPeer(service, context),
    start: ({ capabilities }: ServerPluginStartContext) => {
      service.bindMaintenanceExecutionContext(capabilities.resolve(MAINTENANCE_TERMINAL_CAPABILITY));
    },
    provides: Object.freeze([serviceProvision] as const),
    health: () => stopped
      ? Object.freeze({ status: "unhealthy" as const, message: "Terminal service is stopped" })
      : Object.freeze({ status: "healthy" as const }),
    dispose: () => {
      if (stopped) return;
      stopped = true;
      service.dispose();
    },
  });
}

function snapshotTerminalServiceCapability(value: unknown): RequiredTerminalServiceContribution {
  if (!isRequiredTerminalServiceContribution(value)) {
    throw new Error("Terminal service capability must expose closeForCwd, runCommand, and bindActivitySink");
  }
  return Object.freeze({
    closeForCwd: (cwd: string) => { value.closeForCwd(cwd); },
    runCommand: (options: RunTerminalCommandOptions) => value.runCommand(options),
    bindActivitySink: (sink: TerminalActivitySink) => { value.bindActivitySink(sink); },
  });
}

function isRequiredTerminalServiceContribution(value: unknown): value is RequiredTerminalServiceContribution {
  if (typeof value !== "object" || value === null) return false;
  return typeof Reflect.get(value, "closeForCwd") === "function"
    && typeof Reflect.get(value, "runCommand") === "function"
    && typeof Reflect.get(value, "bindActivitySink") === "function";
}

export function createTerminalPeer(
  service: TerminalService,
  activationContext?: Pick<ServerPluginActivationContext, "logger">,
): ServerPluginPeer {
  return Object.freeze({
    request: (context: ServerPluginPeerRequestContext) => terminalRequest(service, context),
    openChannel: (context: ServerPluginPeerChannelOpenContext) => openTerminalChannel(service, context, activationContext),
  });
}

function terminalRequest(service: TerminalService, context: ServerPluginPeerRequestContext): JsonValue {
  throwIfAborted(context.signal);
  const scope = terminalScope(service, context);
  switch (context.operation) {
    case "terminal.list":
      requireNullishInput(context.input, context.operation);
      return service.list(scope).map(terminalInfoJson);
    case "terminal.create": {
      if (scope.scope === "maintenance") throw new Error("New terminals require a workspace. Maintenance terminals start from actions such as Update.");
      const input = requireObject(context.input, context.operation);
      return terminalInfoJson(service.create({
        ...scope,
        ...optionalTerminalName(input),
        ...optionalTerminalSize(input),
      }));
    }
    case "terminal.close": {
      service.close(scope, requireIdInput(context.input, context.operation, "terminalId"));
      return { closed: true };
    }
    case "terminal.continue":
      return terminalInfoJson(service.continue(scope, requireIdInput(context.input, context.operation, "terminalId")));
    case "terminal.run": {
      const input = requireObject(context.input, context.operation);
      const options = parseRunCommand(scope, input);
      if (input["dismissible"] === true) {
        const { run, dismissalToken } = service.runDismissibleWorkspaceCommand(options);
        return { ...commandRunJson(run), dismissalToken };
      }
      return commandRunJson(service.runCommand(options));
    }
    case "terminal.dismiss-run": {
      const input = requireObject(context.input, context.operation);
      service.dismissWorkspaceCommandRun(scope,
        requireString(input, "runId", context.operation),
        requireString(input, "dismissalToken", context.operation));
      return { dismissed: true };
    }
    case "terminal.list-runs": {
      const input = requireObjectOrEmpty(context.input, context.operation);
      return service.listCommandRunsForScope(scope, parseCommandRunFilter(input)).map(commandRunJson);
    }
    case "terminal.get-run": {
      const run = service.getCommandRunForScope(scope, requireIdInput(context.input, context.operation, "runId"));
      return run === undefined ? null : commandRunJson(run);
    }
    case "terminal.cancel-run":
      return commandRunJson(service.cancelCommandRunForScope(scope, requireIdInput(context.input, context.operation, "runId")));
    default:
      throw new Error(`Unsupported Terminal operation: ${context.operation}`);
  }
}

function openTerminalChannel(
  service: TerminalService,
  context: ServerPluginPeerChannelOpenContext,
  activationContext?: Pick<ServerPluginActivationContext, "logger">,
): ServerPluginPeerChannel {
  if (context.operation !== "terminal.attach") {
    throw new Error(`Unsupported Terminal channel operation: ${context.operation}`);
  }
  throwIfAborted(context.signal);
  const scope = terminalScope(service, context);
  const input = requireObject(context.input, context.operation);
  const terminalId = requireString(input, "terminalId", context.operation);
  const size = optionalTerminalSize(input);
  if (size.cols !== undefined && size.rows !== undefined) {
    service.resize(scope, terminalId, size.cols, size.rows);
  }

  let resolveCompleted: () => void = () => undefined;
  const completed = new Promise<void>((resolve) => { resolveCompleted = resolve; });
  let opening = true;
  let detach = (): void => undefined;
  const send = (frame: JsonValue): void => {
    try {
      context.send(frame);
    } catch (error) {
      if (opening) throw error;
      detach();
      activationContext?.logger.error("Terminal channel output failed", {
        terminalId,
        message: boundedErrorMessage(error),
      });
    }
  };
  detach = service.attach(scope, terminalId, {
    output(data, replay) {
      for (const frame of terminalOutputFrames(data, replay)) send(frame);
    },
    exit(exitCode) {
      send({ type: "exit", ...(exitCode === undefined ? {} : { exitCode }) });
    },
    closed() {
      resolveCompleted();
    },
  });
  opening = false;
  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    context.signal.removeEventListener("abort", cleanup);
    detach();
  };
  context.signal.addEventListener("abort", cleanup, { once: true });

  return Object.freeze({
    closed: completed,
    receive(data: JsonValue, signal: AbortSignal): void {
      throwIfAborted(signal);
      throwIfAborted(context.signal);
      const frame = requireObject(data, "terminal.attach frame");
      const type = requireString(frame, "type", "terminal.attach frame");
      if (type === "input") {
        service.write(scope, terminalId, requireTerminalInputData(frame));
        return;
      }
      if (type === "resize") {
        const parsed = requireTerminalSize(frame, "terminal.attach resize frame");
        service.resize(scope, terminalId, parsed.cols, parsed.rows);
        return;
      }
      throw new Error(`Unsupported Terminal channel frame: ${type}`);
    },
    close(): void {
      cleanup();
    },
  });
}

function terminalScope(service: TerminalService, context: Pick<ServerPluginPeerRequestContext, "scope">): TerminalScope {
  const scope = context.scope;
  if (scope.kind === "machine") return service.maintenanceScope();
  if (scope.kind !== "workspace") throw new Error("Terminal requires machine or workspace scope");
  if (scope.workspace.projectId !== scope.project.id) {
    throw new Error("Terminal workspace project scope does not match the host project");
  }
  return Object.freeze({
    scope: "workspace",
    projectId: scope.project.id,
    workspaceId: scope.workspace.id,
    cwd: scope.workspace.path,
  });
}

function parseRunCommand(scope: TerminalScope, input: JsonObject): RunTerminalCommandOptions {
  const metadata = input["metadata"];
  return {
    ...scope,
    origin: requireString(input, "origin", "terminal.run"),
    title: requireString(input, "title", "terminal.run"),
    command: requireString(input, "command", "terminal.run"),
    ...(metadata === undefined ? {} : { metadata }),
    ...optionalTerminalSize(input),
  };
}

function parseCommandRunFilter(input: JsonObject): TerminalCommandRunFilter {
  const terminalId = optionalString(input, "terminalId", "terminal.list-runs");
  const metadataValue = input["metadata"];
  const statusesValue = input["statuses"];
  const metadata = metadataValue === undefined ? undefined : stringRecord(metadataValue, "terminal.list-runs metadata");
  const statuses = statusesValue === undefined ? undefined : requireArray(statusesValue, "terminal.list-runs statuses").map((status) => parseCommandRunStatus(status));
  return {
    ...(terminalId === undefined ? {} : { terminalId }),
    ...(statuses === undefined ? {} : { statuses }),
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function terminalInfoJson(info: TerminalInfo): JsonObject {
  return {
    id: info.id,
    ...scopeJson(info),
    cwd: info.cwd,
    name: info.name,
    ...(info.titlePresentation === undefined ? {} : { titlePresentation: { ...info.titlePresentation } }),
    ...(info.defaultShellNumber === undefined ? {} : { defaultShellNumber: info.defaultShellNumber }),
    createdAt: info.createdAt,
    exited: info.exited,
    ...(info.exitCode === undefined ? {} : { exitCode: info.exitCode }),
    ...(info.commandRunId === undefined ? {} : { commandRunId: info.commandRunId }),
  };
}

function commandRunJson(run: TerminalCommandRun): JsonObject {
  return {
    id: run.id,
    origin: run.origin,
    ...scopeJson(run),
    terminalId: run.terminalId,
    title: run.title,
    ...(run.titlePresentation === undefined ? {} : { titlePresentation: { ...run.titlePresentation } }),
    command: run.command,
    status: run.status,
    ...(run.exitCode === undefined ? {} : { exitCode: run.exitCode }),
    createdAt: run.createdAt,
    ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
    ...(run.completedAt === undefined ? {} : { completedAt: run.completedAt }),
    metadata: { ...run.metadata },
  };
}

function scopeJson(value: TerminalInfo | TerminalCommandRun): JsonObject {
  return value.scope === "maintenance"
    ? { scope: "maintenance" }
    : { ...(value.scope === undefined ? {} : { scope: "workspace" }), projectId: value.projectId, workspaceId: value.workspaceId };
}

function optionalTerminalName(input: JsonObject): Pick<CreateTerminalOptions, "name"> {
  const name = optionalString(input, "name", "terminal.create");
  return name === undefined ? {} : { name };
}

function optionalTerminalSize(input: JsonObject): Pick<CreateTerminalOptions, "cols" | "rows"> {
  const cols = input["cols"];
  const rows = input["rows"];
  if (cols === undefined && rows === undefined) return {};
  return requireTerminalSize(input, "Terminal size");
}

function requireTerminalSize(input: JsonObject, label: string): { cols: number; rows: number } {
  const cols = input["cols"];
  const rows = input["rows"];
  if (typeof cols !== "number" || !Number.isFinite(cols) || cols <= 0) throw new Error(`${label} cols must be a positive number`);
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) throw new Error(`${label} rows must be a positive number`);
  return { cols: Math.floor(cols), rows: Math.floor(rows) };
}

function requireIdInput(input: JsonValue, operation: string, key: string): string {
  return requireString(requireObject(input, operation), key, operation);
}

function requireObject(value: JsonValue, label: string): JsonObject {
  if (!isJsonObject(value)) throw new Error(`${label} input must be an object`);
  return value;
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireObjectOrEmpty(value: JsonValue, label: string): JsonObject {
  return value === null ? {} : requireObject(value, label);
}

function requireNullishInput(value: JsonValue, label: string): void {
  if (value !== null && (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 0)) {
    throw new Error(`${label} input must be null or an empty object`);
  }
}

function requireString(record: JsonObject, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} ${key} must be a non-empty string`);
  return value;
}

function requireTerminalInputData(record: JsonObject): string {
  const value = record["data"];
  if (typeof value !== "string" || value === "") throw new Error("terminal.attach input frame data must be a non-empty string");
  return value;
}

function optionalString(record: JsonObject, key: string, label: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${label} ${key} must be a string`);
  return value;
}

function stringRecord(value: JsonValue, label: string): Record<string, string> {
  const record = requireObject(value, label);
  return Object.fromEntries(Object.entries(record).map(([key, child]) => {
    if (typeof child !== "string") throw new Error(`${label} ${key} must be a string`);
    return [key, child];
  }));
}

function requireArray(value: JsonValue, label: string): readonly JsonValue[] {
  if (!isJsonArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function parseCommandRunStatus(value: JsonValue): TerminalCommandRunStatus {
  if (value === "queued" || value === "running" || value === "succeeded" || value === "failed") return value;
  throw new Error(`Invalid Terminal command run status: ${JSON.stringify(value)}`);
}

interface TerminalOutputFrame extends JsonObject {
  readonly type: "output";
  readonly data: string;
  readonly replay: boolean;
  readonly replayComplete?: boolean;
}

export function terminalOutputFrames(value: string, replay: boolean): TerminalOutputFrame[] {
  const emptyFrame = terminalOutputFrame("", replay, false);
  const emptyFrameBytes = Buffer.byteLength(JSON.stringify(emptyFrame), "utf8");
  const chunks: string[] = [];
  let chunk = "";
  let encodedBytes = emptyFrameBytes;
  for (const character of value) {
    // JSON escaping can expand control characters well beyond their raw UTF-8
    // size, so budget the serialized representation rather than the PTY text.
    const characterBytes = Buffer.byteLength(JSON.stringify(character), "utf8") - 2;
    if (encodedBytes + characterBytes > TERMINAL_CHANNEL_OUTPUT_FRAME_TARGET_BYTES && chunk !== "") {
      chunks.push(chunk);
      chunk = "";
      encodedBytes = emptyFrameBytes;
    }
    chunk += character;
    encodedBytes += characterBytes;
  }
  if (chunk !== "" || value === "") chunks.push(chunk);
  return chunks.map((data, index) => terminalOutputFrame(data, replay, index === chunks.length - 1));
}

function terminalOutputFrame(data: string, replay: boolean, replayComplete: boolean): TerminalOutputFrame {
  return replay
    ? { type: "output", data, replay: true, replayComplete }
    : { type: "output", data, replay: false };
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const reason: unknown = signal.reason;
  throw reason instanceof Error ? reason : new Error("Terminal operation was cancelled", { cause: reason });
}

function boundedErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length <= 1_024 ? message : `${message.slice(0, 1_021)}...`;
}
