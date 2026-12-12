import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { piWebDataDir } from "../config.js";

export function sessiondSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env["PI_WEB_SESSIOND_SOCKET"];
  if (explicit !== undefined) return explicit;
  const directory = piWebDataDir(env);
  if (process.platform !== "win32") return join(directory, "sessiond.sock");
  // Windows pipe names are machine-wide, flat and length-limited. Keep
  // separate data directories independent, including side-by-side installs.
  const instance = createHash("sha256").update(resolve(directory).toLowerCase()).digest("hex");
  return `\\\\.\\pipe\\pi-web-sessiond-${instance}`;
}

/**
 * Human description of the daemon endpoint: the TCP address when a port is
 * configured, otherwise the socket path. Mirrors the listener selection in
 * the session daemon startup.
 */
export function sessiondEndpointDescription(env: NodeJS.ProcessEnv = process.env): string {
  const port = env["PI_WEB_SESSIOND_PORT"];
  if (port !== undefined && port !== "") return `${env["PI_WEB_SESSIOND_HOST"] ?? "127.0.0.1"}:${port}`;
  return sessiondSocketPath(env);
}

export function sessiondHttpUrl(): string | undefined {
  return process.env["PI_WEB_SESSIOND_URL"];
}
