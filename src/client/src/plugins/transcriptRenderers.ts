import { html } from "lit";
import { isTemplateResult } from "lit/directive-helpers.js";
import type { TranscriptRendererContribution, TranscriptRendererInput, TranscriptRendererScope, TranscriptToolEntry, TranscriptToolRenderer, TranscriptToolRendererResolver, TranscriptRendererContributionV6 } from "../../../plugin-api";
import type { PluginCapability, WorkspacePluginBinding } from "./types";
import { createPluginBackend } from "./pluginPeer";
import type { CallbackHelpersFactory } from "./callbackHelpers";

type ScopedTranscriptRenderer = Exclude<TranscriptRendererContribution, { target: "tool" }> | (Omit<Extract<TranscriptRendererContribution, { target: "tool" }>, "resolve"> & {
  resolve(...args: [...Parameters<TranscriptToolRendererResolver>, scope?: TranscriptRendererScope]): ReturnType<TranscriptToolRendererResolver>;
});

export type RegisteredTranscriptRenderer = ScopedTranscriptRenderer & {
  readonly pluginId: string;
  readonly localId: string;
  readonly machineId?: string;
  readonly sourcePluginId?: string;
};

/** A feature-detection capability; rendering itself is contribution-based. */
export const transcriptRenderingCapability = Object.freeze({});
export const transcriptRenderingCapabilityToken: PluginCapability = Object.freeze({
  pluginId: "pi-web", id: "transcript-rendering", version: 1,
  parse: (value: unknown) => {
    if (typeof value !== "object" || value === null) throw new Error("Transcript rendering capability v1 is unavailable");
    return value;
  },
});

/** All tool resolvers participate; only the first custom-message match participates. */
export function selectTranscriptRenderers(renderers: readonly RegisteredTranscriptRenderer[]): readonly RegisteredTranscriptRenderer[] {
  const customTypes = new Set<string>();
  return Object.freeze(renderers.filter((renderer) => {
    if (renderer.target === "tool") return true;
    if (customTypes.has(renderer.customType)) return false;
    customTypes.add(renderer.customType);
    return true;
  }));
}

/** Resolve discovery-ordered tool contributions; the caller supplies the base, otherwise the tail resolves undefined. */
export function resolveTranscriptToolRenderer(
  toolName: string,
  registeredRenderers: readonly RegisteredTranscriptRenderer[],
  base: () => TranscriptToolRenderer | undefined = () => undefined,
  scope?: TranscriptRendererScope,
): TranscriptToolRenderer | undefined {
  const tools = registeredRenderers.filter((renderer) => renderer.target === "tool");
  const resolve = (index: number): TranscriptToolRenderer | undefined => {
    const contribution = tools[index];
    if (contribution === undefined) return base();
    const next = () => resolve(index + 1);
    return scope === undefined ? contribution.resolve(toolName, next) : contribution.resolve(toolName, next, scope);
  };
  return resolve(0);
}

/** Shared by grouping and rendering so a resolver is not called twice for one entry snapshot. */
export interface TranscriptToolRendererSelection {
  readonly renderer: TranscriptToolRenderer | undefined;
  readonly error?: unknown;
}

export const defaultTranscriptToolRenderer: TranscriptToolRenderer = Object.freeze({ render: () => html`<slot></slot>` });

export function selectTranscriptToolRenderer(toolName: string, renderers: readonly RegisteredTranscriptRenderer[], scope?: TranscriptRendererScope): TranscriptToolRendererSelection {
  try {
    return { renderer: resolveTranscriptToolRenderer(toolName, renderers, () => defaultTranscriptToolRenderer, scope) };
  } catch (error) {
    // Grouping must survive resolver failures; the mounted host reports the error and shows its fallback.
    return { renderer: undefined, error };
  }
}

function rejectAsyncResult(value: unknown, message: string): void {
  if (((typeof value === "object" && value !== null) || typeof value === "function") && "then" in value && typeof value.then === "function") {
    // Consume rejected async results before the synchronous host reports the contract violation.
    void Promise.resolve(value).catch(() => undefined);
    throw new Error(message);
  }
}

function validateToolRenderer(value: unknown): TranscriptToolRenderer | undefined {
  if (value === undefined) return undefined;
  rejectAsyncResult(value, "Transcript tool resolver must return synchronously");
  if (isToolRenderer(value)) {
    const placement: unknown = value.placement;
    if (placement !== undefined && placement !== "activity" && placement !== "standalone") {
      throw new Error("Transcript tool renderer placement must be activity or standalone");
    }
    return value;
  }
  throw new Error("Transcript tool resolver must return an object with a render callback or undefined");
}

function isToolRenderer(value: unknown): value is TranscriptToolRenderer {
  return typeof value === "object" && value !== null && "render" in value && typeof value.render === "function";
}

export function snapshotTranscriptRenderer(
  contribution: TranscriptRendererContribution,
  lifetime: AbortSignal,
  binding?: WorkspacePluginBinding,
  factory?: CallbackHelpersFactory,
): ScopedTranscriptRenderer {
  const wrap = <Entry,>(render: (input: TranscriptRendererInput & { readonly entry: Entry }) => import("lit").TemplateResult | undefined, capturedScope?: TranscriptRendererScope) => (input: TranscriptRendererInput & { readonly entry: Entry }) => {
    const signal = AbortSignal.any([input.signal, lifetime]);
    if (signal.aborted) return undefined;
    // A wrapper may forward its input to another plugin. Build this renderer's own helpers.
    if (factory !== undefined) {
      const target = Object.freeze({ ...(capturedScope ?? input.scope) });
      const helpers = factory(target, signal);
      if (helpers.machine === undefined) throw new Error("Transcript renderer has no machine context");
      const expanded = { scope: target, entry: input.entry, signal: helpers.signal,
        fail: (error: unknown) => { if (!helpers.signal.aborted) input.fail(error); },
        helpers: Object.freeze({ ...helpers, target, machine: helpers.machine }) };
      return render(Object.freeze(expanded));
    }
    const backend = binding === undefined ? undefined : createPluginBackend(binding, input.scope.machineId, signal);
    return render({ scope: input.scope, entry: input.entry, ...(backend === undefined ? {} : { backend }), signal,
      fail: (error: unknown) => { if (!signal.aborted) input.fail(error); } });
  };
  if (contribution.target === "tool") {
    if (typeof contribution.resolve !== "function") throw new Error("Transcript tool renderer must have a synchronous resolve callback");
    const resolve = contribution.resolve.bind(contribution);
    const id = contribution.id;
    const snapshotResolve: Extract<ScopedTranscriptRenderer, { target: "tool" }>["resolve"] = (toolName, next, scope) => {
      if (lifetime.aborted) return undefined;
      const delegated = new Set<TranscriptToolRenderer>();
      const delegate = () => {
        if (lifetime.aborted) return undefined;
        const downstream = next();
        if (downstream !== undefined) delegated.add(downstream);
        return downstream;
      };
      const invoke = () => {
        if (factory === undefined) return resolve(toolName, delegate);
        if (scope === undefined) throw new Error("Transcript tool resolver has no conversation scope");
        const target = Object.freeze({ ...scope });
        const helpers = factory(target);
        if (helpers.machine === undefined) throw new Error("Transcript tool resolver has no machine context");
        const args: Parameters<Extract<TranscriptRendererContributionV6, { target: "tool" }>["resolve"]> = [toolName, delegate,
          Object.freeze({ scope: target, helpers: Object.freeze({ ...helpers, target, machine: helpers.machine }) })];
        const result: unknown = Reflect.apply(resolve, undefined, args);
        return result;
      };
      const renderer = validateToolRenderer(invoke());
      if (renderer === undefined || delegated.has(renderer)) return renderer;
      const render = renderer.render.bind(renderer);
      return Object.freeze({ ...(renderer.placement === undefined ? {} : { placement: renderer.placement }), render: wrap<TranscriptToolEntry>((input) => {
        const result = render(input);
        rejectAsyncResult(result, `Transcript tool renderer ${id} must return a Lit template or undefined synchronously`);
        if (result !== undefined && !isTemplateResult(result)) throw new Error(`Transcript tool renderer ${id} must return a Lit template or undefined synchronously`);
        return result;
      }, scope) });
    };
    return Object.freeze({ id: contribution.id, target: "tool", resolve: snapshotResolve });
  }
  const target: unknown = contribution.target;
  if (target !== "custom-message") throw new Error("Transcript renderer target must be tool or custom-message");
  if (typeof contribution.customType !== "string" || contribution.customType.trim() === "") throw new Error("Transcript renderer target name must be a non-empty string");
  if (typeof contribution.render !== "function") throw new Error("Transcript renderer must have a synchronous render callback");
  return Object.freeze({ id: contribution.id, target: "custom-message", customType: contribution.customType, render: wrap(contribution.render.bind(contribution)) });
}
