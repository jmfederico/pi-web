import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { FastifyInstance } from "fastify";

export async function listenSessiondSocket(app: FastifyInstance, path: string): Promise<void> {
  // Windows owns the lifetime of named pipes; they are not filesystem entries.
  if (process.platform === "win32") {
    await app.listen({ path });
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  await rm(path, { force: true });
  await app.listen({ path });
  const cleanup = () => void rm(path, { force: true });
  process.on("exit", cleanup);
  app.server.once("close", () => { process.off("exit", cleanup); });
}
