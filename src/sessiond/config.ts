import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import { join } from "node:path";
import { piWebDataDir } from "../config.js";

export function sessiondSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["PI_WEB_SESSIOND_SOCKET"];
  if (override !== undefined) return override;
  const dataDir = piWebDataDir(env);
  return process.platform === "win32" ? windowsSessiondPipePath(dataDir, userInfo()) : join(dataDir, "sessiond.sock");
}

/** Windows pipes share a machine-wide namespace and cannot contain directory separators. */
export function windowsSessiondPipePath(dataDir: string, user: { username: string; homedir: string }): string {
  const identity = `${user.username}\0${user.homedir}\0${dataDir}`.toLowerCase();
  const digest = createHash("sha256").update(identity).digest("hex");
  return `\\\\.\\pipe\\pi-web-sessiond-${digest}`;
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
