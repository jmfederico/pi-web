import { randomUUID } from "node:crypto";
import type { PiWebHostPiSessionEventsV1, PluginSessionSelection, PluginSessionStateV1 } from "@jmfederico/pi-web/server-plugin-api";
import { DELIVERY_TIMEOUT_MS, NOTIFY_EVENT, REPLY_EVENT, STATE_NAMESPACE, type NotifyPayload } from "./protocol.js";

export type Deliver = (target: PluginSessionSelection, message: Omit<NotifyPayload, "nonce">, signal: AbortSignal) => Promise<boolean | "busy">;

/**
 * Hands one notification to the session's companion extension and waits for
 * its acknowledgement. `false` means unconfirmed (no reply), not necessarily
 * undelivered; the extension deduplicates retries by notification id. An
 * explicit rejection throws with the extension's reported cause. `busy` is a
 * normal deferral: the session is still working and did not queue the message.
 */
export function createSessionDelivery(
  state: PluginSessionStateV1,
  events: PiWebHostPiSessionEventsV1,
  lifetime: AbortSignal,
  timeoutMs = DELIVERY_TIMEOUT_MS,
): Deliver {
  return async (target, message, signal) => {
    const deadline = new AbortController();
    const attempt = AbortSignal.any([signal, lifetime, deadline.signal]);
    if (attempt.aborted) return false;

    const timer = setTimeout(() => { deadline.abort(); }, timeoutMs);
    let abort: (() => void) | undefined;
    const cancelled = new Promise<false>((resolve) => {
      abort = () => { resolve(false); };
      attempt.addEventListener("abort", abort, { once: true });
    });
    try {
      // The host may not cancel session setup, so stop waiting even if it is still pending.
      return await Promise.race([cancelled, deliverToSession(state, events, target, message, attempt)]);
    } finally {
      clearTimeout(timer);
      if (abort !== undefined) attempt.removeEventListener("abort", abort);
    }
  };
}

async function deliverToSession(
  state: PluginSessionStateV1,
  events: PiWebHostPiSessionEventsV1,
  target: PluginSessionSelection,
  message: Omit<NotifyPayload, "nonce">,
  signal: AbortSignal,
): Promise<boolean | "busy"> {
  // Reading saved session state hosts it so the event has a receiver.
  await state.read(target, STATE_NAMESPACE, { signal });
  if (signal.aborted) return false;
  const connection = await events.connect(target);
  try {
    // Also close connections that arrive after the attempt already timed out.
    const combined = AbortSignal.any([signal, connection.signal]);
    if (combined.aborted) return false;
    const nonce = randomUUID();
    return await new Promise<boolean | "busy">((resolve, reject) => {
      const end = (accepted: boolean | "busy", rejection?: string) => {
        off();
        combined.removeEventListener("abort", abort);
        if (rejection === undefined) resolve(accepted);
        else reject(new Error(`Session companion rejected the notification: ${rejection}`));
      };
      const abort = () => { end(false); };
      const off = connection.on(REPLY_EVENT, (value) => {
        if (typeof value !== "object" || value === null || Reflect.get(value, "nonce") !== nonce) return;
        if (Reflect.get(value, "accepted") === true) { end(true); return; }
        if (Reflect.get(value, "busy") === true) { end("busy"); return; }
        const error: unknown = Reflect.get(value, "error");
        end(false, typeof error === "string" ? error.slice(0, 300) : "no reason given");
      });
      combined.addEventListener("abort", abort, { once: true });
      if (combined.aborted) { end(false); return; }
      try {
        const payload: NotifyPayload = { ...message, nonce };
        connection.emit(NOTIFY_EVENT, payload);
      } catch { end(false); }
    });
  } finally { connection.close(); }
}
