import { describe, expect, it, vi } from "vitest";
import { createRenameEntryScheduler, type RenameEntryRequest } from "./renameEntryNoReplace.js";

function request(root: string): RenameEntryRequest {
  return { root, source: { parent: [], name: "from" }, destination: { parent: [], name: "to" } };
}

describe("directory move scheduling", () => {
  it("keeps independent workspaces moving and rejects excess work without queuing it", async () => {
    let releaseSlowMove: () => void = () => { throw new Error("Slow move has not started"); };
    const slowMove = new Promise<void>((resolve) => { releaseSlowMove = resolve; });
    const run = vi.fn<(move: RenameEntryRequest) => Promise<void>>()
      .mockReturnValueOnce(slowMove)
      .mockReturnValueOnce(slowMove)
      .mockResolvedValue(undefined);
    const move = createRenameEntryScheduler(run, 2);
    const slow = move(request("slow"));
    const other = move(request("independent"));
    const extra = request("extra");

    await expect(move(request("slow"))).rejects.toThrow("already running in this workspace");
    await expect(move(extra)).rejects.toThrow("Too many directory moves");
    expect(run).toHaveBeenCalledTimes(2);
    releaseSlowMove();
    await Promise.all([slow, other]);
    expect(run).toHaveBeenCalledTimes(2);
    await expect(move(extra)).resolves.toBeUndefined();
  });

  it("releases a slot after a real operation failure", async () => {
    const run = vi.fn<(move: RenameEntryRequest) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Native rename failed"))
      .mockResolvedValueOnce(undefined);
    const move = createRenameEntryScheduler(run, 1);
    const sameWorkspace = request("same");

    await expect(move(sameWorkspace)).rejects.toThrow("Native rename failed");
    await expect(move(sameWorkspace)).resolves.toBeUndefined();
  });
});
