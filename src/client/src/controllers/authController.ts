import { api as defaultApi, type AuthProviderOption, type AuthType, type OAuthFlowState, type SessionRef, type SessionStatus } from "../api";
import { authMessages as messages } from "../authMessages";
import type { AuthDialogState } from "../appState";
import { BrowserErrorReporter, machineBrowserErrorScope } from "../browserErrors";
import { selectedMachineId, type GetState, type SetState } from "./types";

type OAuthDialogState = Extract<AuthDialogState, { step: "oauth" }>;

export interface McpAuthContext {
  session: SessionRef;
  machineId: string;
}

/** The one-shot server request a response is being submitted for. */
interface OAuthResponseTarget {
  flowId: string;
  requestId: string;
}

export interface AuthControllerDependencies {
  api?: typeof defaultApi;
  pollIntervalMs?: number;
}

export class AuthController {
  private readonly api: typeof defaultApi;
  private readonly pollIntervalMs: number;
  private authOperationGeneration = 0;
  private pollGeneration = 0;
  private pollTimer: number | undefined;
  /**
   * Response already in flight, if any. A login prompt or selection is a
   * one-shot server request, so a second Enter or option click while the POST
   * is in flight must be dropped instead of racing the first response.
   * Cancellation deliberately ignores this guard and stays available.
   */
  private inFlightResponse: OAuthResponseTarget | undefined;
  private readonly browserErrors: BrowserErrorReporter;

  constructor(
    private readonly getState: GetState,
    private readonly setState: SetState,
    private readonly applyStatus: (status: SessionStatus) => void,
    deps: AuthControllerDependencies = {},
  ) {
    this.api = deps.api ?? defaultApi;
    this.pollIntervalMs = deps.pollIntervalMs ?? 1000;
    this.browserErrors = new BrowserErrorReporter(getState, setState);
  }

  dispose(): void {
    this.advanceAuthOperation();
  }

  handleSlashCommand(text: string): boolean {
    const parsed = parseAuthSlashCommand(text);
    if (parsed === undefined) return false;
    if (parsed.command === "login") void this.openLogin(parsed.providerId);
    else void this.openLogout(parsed.providerId);
    return true;
  }

  async openLogin(providerId?: string): Promise<void> {
    const operationGeneration = this.advanceAuthOperation();
    const machineId = selectedMachineId(this.getState());
    if (providerId !== undefined && providerId !== "") {
      await this.openLoginProvider(providerId, machineId, operationGeneration);
      return;
    }
    this.setState({ authDialog: { step: "method", machineId } });
  }

  async openMcpAuth(mode: "login" | "logout", serverName?: string, context?: McpAuthContext): Promise<void> {
    const state = this.getState();
    const session = context?.session ?? (state.selectedSession?.archived === true ? undefined : state.selectedSession);
    const machineId = context?.machineId ?? selectedMachineId(state);
    if (session === undefined) {
      this.browserErrors.reportLocalized(machineBrowserErrorScope(machineId), () => messages.t("selectSession"));
      return;
    }
    const operationGeneration = this.advanceAuthOperation();
    this.setState({ authDialog: { step: "starting", machineId, mode } });
    await this.startFlow(() => serverName === undefined
      ? this.api.startMcpAuth(session, mode, machineId)
      : this.api.startMcpAuth(session, mode, machineId, serverName), machineId, operationGeneration);
  }

  async chooseLoginMethod(authType: AuthType): Promise<void> {
    const dialog = this.getState().authDialog;
    if (dialog?.step !== "method") return;
    const operationGeneration = this.authOperationGeneration;
    const { machineId } = dialog;
    try {
      const { providers } = await this.api.authProviders({ mode: "login", authType, machineId });
      if (!this.isCurrentAuthOperation(operationGeneration) || this.getState().authDialog !== dialog) return;
      this.setState({ authDialog: { step: "providers", mode: "login", machineId, authType, providers } });
    } catch (error) {
      if (this.isCurrentAuthOperation(operationGeneration) && this.getState().authDialog === dialog) this.browserErrors.report(machineBrowserErrorScope(machineId), String(error));
    }
  }

  async selectLoginProvider(providerId: string, authType?: AuthType): Promise<void> {
    const dialog = this.getState().authDialog;
    if (dialog?.step !== "providers") return;
    const provider = dialog.providers.find((candidate) => candidate.id === providerId && (authType === undefined || candidate.authType === authType));
    if (provider === undefined) return;
    if (provider.authType === "oauth" || provider.loginFlow === "interactive") {
      const operationGeneration = this.advanceAuthOperation();
      await this.startLoginFlow(provider, dialog.machineId, operationGeneration);
    }
  }

  /** Resolves false when nothing opened: another auth operation took over, or the failure was reported. */
  async openLogout(providerId?: string, options?: { rethrow?: boolean; signal?: AbortSignal }): Promise<boolean> {
    const operationGeneration = this.advanceAuthOperation();
    const machineId = selectedMachineId(this.getState());
    try {
      const { providers } = await this.api.authProviders({ mode: "logout", machineId });
      options?.signal?.throwIfAborted();
      if (!this.isCurrentAuthOperation(operationGeneration)) return false;
      if (providerId !== undefined && providerId !== "") {
        const provider = providers.find((candidate) => candidate.id === providerId);
        if (provider !== undefined) await this.logoutProviderOnMachine(provider.id, machineId, operationGeneration);
        else this.browserErrors.reportLocalized(machineBrowserErrorScope(machineId), () => messages.t("noStoredProvider", { provider: providerId }));
        return true;
      }
      this.setState({ authDialog: { step: "logout", machineId, providers } });
      return true;
    } catch (error) {
      if (options?.signal?.aborted !== true && this.isCurrentAuthOperation(operationGeneration)) this.browserErrors.report(machineBrowserErrorScope(machineId), String(error));
      if (options?.rethrow === true) throw error;
      return false;
    }
  }

  async logoutProvider(providerId: string): Promise<void> {
    const dialog = this.getState().authDialog;
    if (dialog?.step !== "logout") return;
    const operationGeneration = this.advanceAuthOperation();
    await this.logoutProviderOnMachine(providerId, dialog.machineId, operationGeneration);
  }

  updateOAuthInput(value: string): void {
    const dialog = this.getState().authDialog;
    if (dialog?.step !== "oauth") return;
    const clean = { ...dialog };
    delete clean.error;
    this.setState({ authDialog: { ...clean, inputValue: value } });
  }

  async respondOAuth(value?: string): Promise<void> {
    const dialog = this.getState().authDialog;
    if (dialog?.step !== "oauth") return;
    const request = dialog.flow.prompt ?? dialog.flow.select;
    if (request === undefined) return;
    const operationGeneration = this.authOperationGeneration;
    const flowId = dialog.flow.flowId;
    const requestId = request.requestId;
    const target: OAuthResponseTarget = { flowId, requestId };
    if (isSameOAuthResponseTarget(this.inFlightResponse, target)) return;
    const responseValue = normalizeMcpRedirectInput(value ?? dialog.inputValue ?? "", dialog.flow);
    const clean = { ...dialog };
    delete clean.error;
    this.inFlightResponse = target;
    this.setState({ authDialog: { ...clean, responding: true } });
    try {
      const respond = dialog.flow.target === "mcp" ? this.api.respondMcpAuthFlow : this.api.respondOAuthFlow;
      const flow = await respond(flowId, requestId, responseValue, dialog.machineId);
      const current = this.currentOAuthDialog(operationGeneration, flowId);
      if (flow.flowId !== flowId || current === undefined || oauthRequestId(current.flow) !== requestId) return;
      this.updateOAuthFlow(flow, current.machineId);
    } catch (error) {
      const current = this.currentOAuthDialog(operationGeneration, flowId);
      if (current === undefined || oauthRequestId(current.flow) !== requestId) return;
      this.setState({ authDialog: { ...current, responding: false, error: String(error) } });
    } finally {
      // Only release the guard this call took: a later request may already own it.
      if (isSameOAuthResponseTarget(this.inFlightResponse, target)) this.inFlightResponse = undefined;
    }
  }

  async cancelOAuth(): Promise<void> {
    const dialog = this.getState().authDialog;
    if (dialog?.step !== "oauth") {
      this.closeDialog();
      return;
    }
    const flowId = dialog.flow.flowId;
    const machineId = dialog.machineId;
    if (dialog.flow.target === "mcp") {
      if (dialog.flow.status !== "running") {
        this.closeDialog();
        return;
      }
      if (dialog.flow.cancelRequested === true) return;
      const operationGeneration = this.advanceAuthOperation();
      // Cancellation can race token exchange. Keep showing Pi's operation
      // until it actually ends rather than claiming that no credentials were saved.
      this.setState({ authDialog: { ...dialog, flow: { ...dialog.flow, cancelRequested: true } } });
      try {
        const flow = await this.api.cancelMcpAuthFlow(flowId, machineId);
        if (this.currentOAuthDialog(operationGeneration, flowId) !== undefined) {
          this.updateOAuthFlow(flow, machineId);
          if (flow.status === "running") this.startPolling(flowId, machineId);
        }
      } catch (error) {
        const current = this.currentOAuthDialog(operationGeneration, flowId);
        if (current !== undefined) {
          this.setState({ authDialog: { ...current, flow: { ...current.flow, cancelRequested: false }, error: String(error) } });
          this.startPolling(flowId, machineId);
        }
      }
      return;
    }
    this.closeDialog();
    try {
      await this.api.cancelOAuthFlow(flowId, machineId);
    } catch {
      // Best-effort cancel. The dialog is already closed either way.
    }
  }

  closeDialog(): void {
    this.advanceAuthOperation();
    this.setState({ authDialog: undefined });
  }

  private async openLoginProvider(providerId: string, machineId: string, operationGeneration: number): Promise<void> {
    try {
      const { providers } = await this.api.authProviders({ mode: "login", machineId });
      if (!this.isCurrentAuthOperation(operationGeneration)) return;
      const exact = providers.filter((provider) => provider.id === providerId);
      if (exact.length === 0) {
        this.browserErrors.reportLocalized(machineBrowserErrorScope(machineId), () => messages.t("providerNotFound", { provider: providerId }));
        return;
      }
      if (exact.length > 1) {
        this.setState({ authDialog: { step: "providers", mode: "login", machineId, providers: exact } });
        return;
      }
      const provider = exact[0];
      if (provider === undefined) return;
      if (provider.authType === "oauth" || provider.loginFlow === "interactive") await this.startLoginFlow(provider, machineId, operationGeneration);
    } catch (error) {
      if (this.isCurrentAuthOperation(operationGeneration)) this.browserErrors.report(machineBrowserErrorScope(machineId), String(error));
    }
  }

  private async logoutProviderOnMachine(providerId: string, machineId: string, operationGeneration: number): Promise<void> {
    if (!this.isCurrentAuthOperation(operationGeneration)) return;
    try {
      await this.api.logoutProvider(providerId, machineId);
      if (!this.isCurrentAuthOperation(operationGeneration)) return;
      this.closeDialog();
      void this.refreshStatus(machineId);
    } catch (error) {
      if (this.isCurrentAuthOperation(operationGeneration)) this.browserErrors.report(machineBrowserErrorScope(machineId), String(error));
    }
  }

  private async startLoginFlow(provider: AuthProviderOption, machineId: string, operationGeneration: number): Promise<void> {
    await this.startFlow(
      () => provider.authType === "oauth"
        ? this.api.startOAuthLogin(provider.id, machineId)
        : this.api.startInteractiveApiKeyLogin(provider.id, machineId),
      machineId,
      operationGeneration,
    );
  }

  private async startFlow(start: () => Promise<OAuthFlowState>, machineId: string, operationGeneration: number): Promise<void> {
    if (!this.isCurrentAuthOperation(operationGeneration)) return;
    try {
      const flow = await start();
      if (!this.isCurrentAuthOperation(operationGeneration)) {
        // Sessiond has already allocated this flow. Do not orphan its timer,
        // provider polling, or callback listener when the UI operation is stale.
        if (flow.status === "running") {
          try {
            await this.cancelFlow(flow, machineId);
          } catch {
            // Best-effort cleanup; the obsolete flow must not restore UI state.
          }
        }
        return;
      }
      this.updateOAuthFlow(flow, machineId);
      if (flow.status === "running") this.startPolling(flow.flowId, machineId);
    } catch (error) {
      if (!this.isCurrentAuthOperation(operationGeneration)) return;
      const dialog = this.getState().authDialog;
      if (dialog?.step === "starting") this.setState({ authDialog: { ...dialog, error: String(error) } });
      else this.browserErrors.report(machineBrowserErrorScope(machineId), String(error));
    }
  }

  private updateOAuthFlow(flow: OAuthFlowState, machineId: string): void {
    if (flow.status === "complete" && flow.target !== "mcp") {
      this.stopPolling();
      this.closeDialog();
      void this.refreshStatus(machineId);
      return;
    }
    if (flow.status !== "running") {
      this.advanceAuthOperation();
      if (flow.target === "mcp") void this.refreshStatus(machineId);
    }
    const existing = this.getState().authDialog;
    const previousInput = existing?.step === "oauth" && existing.flow.flowId === flow.flowId ? existing.inputValue ?? "" : "";
    const previousRequestId = existing?.step === "oauth" ? oauthRequestId(existing.flow) : undefined;
    const newRequestId = oauthRequestId(flow);
    const sameRequest = previousRequestId !== undefined && previousRequestId === newRequestId;
    const inputValue = sameRequest ? previousInput : "";
    const responding = sameRequest && existing?.step === "oauth" ? existing.responding === true : false;
    this.setState({ authDialog: { step: "oauth", flow, machineId, inputValue, responding } });
  }

  private cancelFlow(flow: OAuthFlowState, machineId: string): Promise<OAuthFlowState> {
    return flow.target === "mcp" ? this.api.cancelMcpAuthFlow(flow.flowId, machineId) : this.api.cancelOAuthFlow(flow.flowId, machineId);
  }

  private startPolling(flowId: string, machineId: string): void {
    this.stopPolling();
    const operationGeneration = this.authOperationGeneration;
    const pollGeneration = this.pollGeneration;
    this.pollTimer = window.setInterval(() => { void this.poll(flowId, machineId, operationGeneration, pollGeneration); }, this.pollIntervalMs);
  }

  private stopPolling(): void {
    this.pollGeneration += 1;
    if (this.pollTimer === undefined) return;
    window.clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }

  private async poll(flowId: string, machineId: string, operationGeneration: number, pollGeneration: number): Promise<void> {
    if (pollGeneration !== this.pollGeneration) return;
    const dialog = this.currentOAuthDialog(operationGeneration, flowId);
    if (dialog?.machineId !== machineId) {
      this.stopPolling();
      return;
    }
    const requestId = oauthRequestId(dialog.flow);
    try {
      const read = dialog.flow.target === "mcp" ? this.api.mcpAuthFlow : this.api.oauthFlow;
      const flow = await read(flowId, machineId);
      const current = this.currentOAuthDialog(operationGeneration, flowId);
      if (flow.flowId !== flowId || pollGeneration !== this.pollGeneration || current?.machineId !== machineId || oauthRequestId(current.flow) !== requestId) return;
      this.updateOAuthFlow(flow, machineId);
    } catch (error) {
      const current = this.currentOAuthDialog(operationGeneration, flowId);
      if (pollGeneration !== this.pollGeneration || current?.machineId !== machineId || oauthRequestId(current.flow) !== requestId) return;
      this.stopPolling();
      this.setState({ authDialog: { ...current, error: String(error) } });
    }
  }

  private advanceAuthOperation(): number {
    this.authOperationGeneration += 1;
    this.stopPolling();
    return this.authOperationGeneration;
  }

  private isCurrentAuthOperation(operationGeneration: number): boolean {
    return operationGeneration === this.authOperationGeneration;
  }

  private currentOAuthDialog(operationGeneration: number, flowId: string): OAuthDialogState | undefined {
    if (!this.isCurrentAuthOperation(operationGeneration)) return undefined;
    const dialog = this.getState().authDialog;
    return dialog?.step === "oauth" && dialog.flow.flowId === flowId ? dialog : undefined;
  }

  private async refreshStatus(machineId = selectedMachineId(this.getState())): Promise<void> {
    const session = this.selectedSessionForMachine(machineId);
    if (session === undefined) return;
    try {
      const status = await this.api.status(session, machineId);
      const current = this.selectedSessionForMachine(machineId);
      if (current?.id !== session.id || current.cwd !== session.cwd) return;
      this.applyStatus(status);
    } catch {
      // Status refresh is opportunistic after login completes.
    }
  }

  private selectedSessionForMachine(machineId: string) {
    const state = this.getState();
    if (selectedMachineId(state) !== machineId) return undefined;
    const session = state.selectedSession;
    if (session === undefined || session.archived === true) return undefined;
    return session;
  }
}

function normalizeMcpRedirectInput(value: string, flow: OAuthFlowState): string {
  if (flow.target !== "mcp" || flow.prompt === undefined || flow.auth === undefined) return value;
  const trimmed = value.trim();
  // Safari can copy a loopback address without its scheme. Restore only the
  // current callback's scheme; Pi still owns all OAuth response validation.
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//iu.test(trimmed)) return value;
  try {
    const redirectUri = new URL(flow.auth.url).searchParams.get("redirect_uri");
    if (redirectUri === null) return value;
    const expected = new URL(redirectUri);
    if (expected.protocol !== "http:" && expected.protocol !== "https:") return value;
    const restored = `${expected.protocol}//${trimmed}`;
    const parsed = new URL(restored);
    if (parsed.origin !== expected.origin || parsed.pathname !== expected.pathname) return value;
    return restored;
  } catch {
    // Leave unrecognized input untouched for the authoritative Pi validator.
    return value;
  }
}

function isSameOAuthResponseTarget(a: OAuthResponseTarget | undefined, b: OAuthResponseTarget): boolean {
  return a?.flowId === b.flowId && a.requestId === b.requestId;
}

function oauthRequestId(flow: OAuthFlowState): string | undefined {
  return flow.prompt?.requestId ?? flow.select?.requestId;
}

export function parseAuthSlashCommand(text: string): { command: "login" | "logout"; providerId?: string } | undefined {
  const trimmed = text.trim();
  const match = /^\/(login|logout)(?:\s+(\S+))?\s*$/u.exec(trimmed);
  if (match === null) return undefined;
  const command = match[1];
  if (command !== "login" && command !== "logout") return undefined;
  const providerId = match[2];
  return providerId === undefined || providerId === "" ? { command } : { command, providerId };
}
