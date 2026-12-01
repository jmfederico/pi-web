import { Worker } from "node:worker_threads";

export interface RenameEntryRequest {
  root: string;
  source: RenameEntryPath;
  destination: RenameEntryPath;
}

export interface RenameEntryPath {
  parent: string[];
  name: string;
}

export type RenameEntryReply = { ok: true } | { ok: false; message: string; code?: string };

export const renameEntryNoReplace = createRenameEntryScheduler(runRename, 4);

/** A blocked native call might still commit later. Give each workspace one slot,
 *  cap the total number of workers, and reject excess work rather than queue it. */
export function createRenameEntryScheduler(run: (request: RenameEntryRequest) => Promise<void>, maxConcurrent: number) {
  const activeRoots = new Set<string>();
  return async (request: RenameEntryRequest): Promise<void> => {
    if (activeRoots.has(request.root)) throw new Error("A directory move is already running in this workspace");
    if (activeRoots.size >= maxConcurrent) throw new Error("Too many directory moves are running; try again later");
    activeRoots.add(request.root);
    try {
      await run(request);
    } finally {
      activeRoots.delete(request.root);
    }
  };
}

function runRename(request: RenameEntryRequest): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = import.meta.url.endsWith(".ts")
      ? new URL("./renameEntryNoReplaceWorker.ts", import.meta.url)
      : new URL("./renameEntryNoReplaceWorker.js", import.meta.url);
    const worker = new Worker(url, { workerData: request });
    worker.once("message", (reply: RenameEntryReply) => {
      if (reply.ok) resolve();
      else reject(Object.assign(new Error(reply.message), { code: reply.code }));
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      reject(new Error(`Directory move worker exited without a result (${String(code)})`));
    });
  });
}
