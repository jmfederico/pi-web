import type { createEventBus } from "../../piSdk.js";
import type { PiWebHostPiSessionConnection } from "../../server-plugin-api.js";

type EventBus = ReturnType<typeof createEventBus>;

/** Buses belong to concrete native sessions, never to a cwd or a reusable id. */
export class PiSessionEventConnections {
  private readonly sessions = new WeakMap<object, { bus: EventBus; connections: Set<PiWebHostPiSessionConnection>; detachBackend?: () => void }>();

  constructor(private readonly bindBackend?: (bus: EventBus) => () => void) {}

  register(session: object, bus: EventBus): void {
    this.close(session);
    const detachBackend = this.bindBackend?.(bus);
    this.sessions.set(session, { bus, connections: new Set(), ...(detachBackend === undefined ? {} : { detachBackend }) });
  }

  connect(session: object, lifetime: AbortSignal): PiWebHostPiSessionConnection {
    lifetime.throwIfAborted();
    const hosted = this.sessions.get(session);
    if (hosted === undefined) throw new Error("Hosted session does not have a package event bus");
    const controller = new AbortController();
    const subscriptions = new Set<() => void>();
    const close = (): void => {
      if (controller.signal.aborted) return;
      for (const unsubscribe of subscriptions) unsubscribe();
      subscriptions.clear();
      hosted.connections.delete(connection);
      lifetime.removeEventListener("abort", close);
      controller.abort(new Error("PI session events connection closed"));
    };
    const assertChannel = (channel: string): void => {
      controller.signal.throwIfAborted();
      if (typeof channel !== "string" || channel.trim() === "") throw new Error("PI event channel must be non-empty");
    };
    const connection: PiWebHostPiSessionConnection = Object.freeze({
      signal: controller.signal,
      on: (channel: string, handler: (data: unknown) => void | Promise<void>): (() => void) => {
        assertChannel(channel);
        if (typeof handler !== "function") throw new Error("PI event handler must be a function");
        // Native Pi awaits/catches handler results despite its void callback type.
        // Return async work to that error boundary instead of dropping rejections.
        // oxlint-disable-next-line typescript/no-misused-promises
        const detach = hosted.bus.on(channel, (data) => {
          if (!controller.signal.aborted) return handler(data);
        });
        const unsubscribe = (): void => { detach(); subscriptions.delete(unsubscribe); };
        subscriptions.add(unsubscribe);
        return unsubscribe;
      },
      emit: (channel: string, data: unknown): void => { assertChannel(channel); hosted.bus.emit(channel, data); },
      close,
    });
    hosted.connections.add(connection);
    lifetime.addEventListener("abort", close, { once: true });
    return connection;
  }

  vetoesIdleEviction(session: object, idleMs: number): boolean {
    let vetoed = false;
    // Pi invokes listeners synchronously up to their first await. Only objections
    // raised during this dispatch count; the host never waits for extension I/O.
    this.sessions.get(session)?.bus.emit("pi-web:session-before-idle-eviction", Object.freeze({
      idleMs, veto: () => { vetoed = true; },
    }));
    return vetoed;
  }

  close(session: object): void {
    const hosted = this.sessions.get(session);
    if (hosted === undefined) return;
    hosted.detachBackend?.();
    for (const connection of hosted.connections) connection.close();
    this.sessions.delete(session);
  }
}
