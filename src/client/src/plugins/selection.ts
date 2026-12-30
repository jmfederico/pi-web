import type { PluginOperationOptionsV6, PluginSelectionSnapshot, PluginStateSnapshotV6, PluginWorkspaceTarget, WorkspaceInvalidation } from "../../../plugin-api";

/** Synchronous delivery, isolated listeners and lifetime-bound cleanup for public browser events. */
class PluginEvents<Value> {
  constructor(private readonly name: string) {}
  private readonly subscribers = new Set<(value: Value) => void>();

  get observed(): boolean { return this.subscribers.size !== 0; }

  publish(value: Value): void {
    for (const notify of [...this.subscribers]) {
      if (this.subscribers.has(notify)) notify(value);
    }
  }

  subscribe(pluginId: string, signal: AbortSignal, listener: (value: Value) => void | Promise<void>, options?: PluginOperationOptionsV6): () => void {
    const lifetime = options?.signal === undefined ? signal : AbortSignal.any([signal, options.signal]);
    if (lifetime.aborted) return () => undefined;
    const reportFailure = (error: unknown) => { console.warn(`PI WEB plugin ${pluginId} ${this.name} subscriber failed`, error); };
    const notify = (value: Value) => {
      try {
        const result = listener(structuredClone(value));
        if (result !== undefined) void Promise.resolve(result).catch(reportFailure);
      } catch (error) { reportFailure(error); }
    };
    const unsubscribe = () => {
      this.subscribers.delete(notify);
      lifetime.removeEventListener("abort", unsubscribe);
    };
    this.subscribers.add(notify);
    lifetime.addEventListener("abort", unsubscribe, { once: true });
    return unsubscribe;
  }
}

/** The shell owns current state. Only changes to the public projection trigger notifications. */
export class PluginSelectionHost<Snapshot = PluginSelectionSnapshot> {
  private readonly events: PluginEvents<Snapshot>;
  private lastSelection: string;
  private lastInputs: readonly unknown[] | undefined;

  constructor(private readonly readSelection: () => Snapshot, name = "selection", private readonly readInputs?: () => readonly unknown[]) {
    this.events = new PluginEvents(name);
    this.lastSelection = JSON.stringify(readSelection());
  }

  notifyChanged(): void {
    if (!this.events.observed) return;
    const inputs = this.readInputs?.();
    // Projections with immutable inputs can skip constructing and comparing the public snapshot.
    const previousInputs = this.lastInputs;
    if (inputs !== undefined && previousInputs !== undefined && inputs.length === previousInputs.length
      && inputs.every((value, i) => Object.is(value, previousInputs[i]))) return;
    this.lastInputs = inputs;
    const snapshot = this.readSelection();
    const selection = JSON.stringify(snapshot);
    if (selection === this.lastSelection) return;
    this.lastSelection = selection;
    this.events.publish(snapshot);
  }

  forPlugin(pluginId: string, signal: AbortSignal) {
    return Object.freeze({
      getSnapshot: () => structuredClone(this.readSelection()),
      subscribe: (listener: (snapshot: Snapshot) => void | Promise<void>, options?: PluginOperationOptionsV6) => {
        if (!this.events.observed) {
          this.lastInputs = this.readInputs?.();
          this.lastSelection = JSON.stringify(this.readSelection());
        }
        return this.events.subscribe(pluginId, signal, listener, options);
      },
    });
  }
}

export class PluginObservations {
  readonly state: PluginSelectionHost<PluginStateSnapshotV6>;
  readonly invalidations = new PluginEvents<{ target: PluginWorkspaceTarget; invalidation: WorkspaceInvalidation }>("workspace");

  constructor(readState: () => PluginStateSnapshotV6) {
    this.state = new PluginSelectionHost(readState, "state");
  }
}
