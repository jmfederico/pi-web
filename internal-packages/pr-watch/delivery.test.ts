import type { PiWebHostPiSessionEventsV1, PluginSessionStateV1 } from "@jmfederico/pi-web/server-plugin-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionDelivery } from "./delivery.js";

const target = { projectId: "project", workspaceId: "workspace", sessionId: "session" };
const message = {
  sessionId: target.sessionId, notificationId: "note", content: "PR updated",
  details: { notificationId: "note", subscriptionId: "sub", pullRequest: "https://github.com/owner/repo/pull/7" },
};

function later<T>(value: T, ms: number): Promise<T> {
  return new Promise((resolve) => setTimeout(() => { resolve(value); }, ms));
}

function fixture(readMs: number, connectMs: number) {
  vi.useFakeTimers();
  const state: PluginSessionStateV1 = {
    version: 1,
    read: () => later({ revision: "" }, readMs),
    write: () => Promise.reject(new Error("unused")),
  };
  const off = vi.fn();
  const connection = { signal: new AbortController().signal, on: vi.fn(() => off), emit: vi.fn(), close: vi.fn() };
  const connect = vi.fn<PiWebHostPiSessionEventsV1["connect"]>(() => later(connection, connectMs));
  const deliver = createSessionDelivery(state, { version: 1, connect }, new AbortController().signal, 100);
  return { connection, connect, off, delivery: deliver(target, message, new AbortController().signal) };
}

afterEach(() => { vi.useRealTimers(); });

describe("PR watch delivery deadline", () => {
  it("returns unconfirmed when the state read stalls and does not connect after a late read", async () => {
    const { connect, delivery } = fixture(120, 0);
    await vi.advanceTimersByTimeAsync(100);
    await expect(delivery).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(connect).not.toHaveBeenCalled();
  });

  it("counts read time against the connection deadline and closes a late connection without emitting", async () => {
    const { connection, delivery } = fixture(60, 60);
    await vi.advanceTimersByTimeAsync(100);
    await expect(delivery).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(connection.emit).not.toHaveBeenCalled();
    expect(connection.close).toHaveBeenCalledOnce();
  });

  it("counts all setup time against the reply deadline and cleans up on expiry", async () => {
    const { connection, delivery, off } = fixture(30, 30);
    await vi.advanceTimersByTimeAsync(100);
    await expect(delivery).resolves.toBe(false);
    expect(connection.emit).toHaveBeenCalledOnce();
    expect(off).toHaveBeenCalledOnce();
    expect(connection.close).toHaveBeenCalledOnce();
  });
});
