import type { PluginCatalogChange } from "../../../plugin-api";

export type SessionCatalogHint = Omit<Extract<PluginCatalogChange, { kind: "sessions" }>, "kind">;
type SessionCatalogWriteListener = (machineId: string, hint: SessionCatalogHint) => void;

const listeners = new Set<SessionCatalogWriteListener>();

/** Observe writes from this browser that can change a machine's session catalog. */
export function observeSessionCatalogWrites(listener: SessionCatalogWriteListener): () => void {
  const subscription: SessionCatalogWriteListener = (...args) => { listener(...args); };
  listeners.add(subscription);
  return () => { listeners.delete(subscription); };
}

/**
 * Send a write that can change the session catalog, and announce when it settles. A failed or cancelled request can still
 * have changed saved sessions, so the outcome doesn't matter: earlier reads are suspect either way.
 */
export async function sessionCatalogWrite<Result>(machineId: string, hint: SessionCatalogHint, send: () => Promise<Result>): Promise<Result> {
  try {
    return await send();
  } finally {
    for (const listener of [...listeners]) {
      try {
        listener(machineId, hint);
      } catch (error) {
        console.warn("Session catalog write listener failed", error);
      }
    }
  }
}
