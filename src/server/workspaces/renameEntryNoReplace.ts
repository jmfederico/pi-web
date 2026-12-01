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

let pendingMove = Promise.resolve();

// A filesystem call can block indefinitely. Keep it off the API thread and
// cap native worker concurrency, without holding any filesystem handles in the queue.
export function renameEntryNoReplace(request: RenameEntryRequest): Promise<void> {
  const move = pendingMove.then(() => runRename(request));
  pendingMove = move.catch(() => undefined);
  return move;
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
