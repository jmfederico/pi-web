import { describe, expect, it } from "vitest";
import { sessiondEndpointDescription, sessiondSocketPath, windowsSessiondPipePath } from "./config.js";

describe("session daemon endpoint", () => {
  it("scopes a stable, bounded Windows pipe name to the user and resolved data directory", () => {
    const user = { username: "Alex", homedir: "C:\\Users\\Alex" };
    const dataDir = `D:\\PI WEB\\${"nested folder\\".repeat(30)}state`;
    const pipe = windowsSessiondPipePath(dataDir, user);
    expect(pipe).toMatch(/^\\\\\.\\pipe\\[a-z0-9-]+$/u);
    expect(pipe.length).toBeLessThanOrEqual(256);
    expect(windowsSessiondPipePath(dataDir.toLowerCase(), user)).toBe(pipe);
    expect(windowsSessiondPipePath(`${dataDir}-2`, user)).not.toBe(pipe);
    expect(windowsSessiondPipePath(dataDir, { username: "Kim", homedir: "C:\\Users\\Kim" })).not.toBe(pipe);
  });

  it("keeps explicit socket names verbatim and gives a configured TCP listener precedence", () => {
    const pipe = "\\\\.\\pipe\\custom-pipe";
    const env = { PI_WEB_SESSIOND_SOCKET: pipe };
    expect(sessiondSocketPath(env)).toBe(pipe);
    expect(sessiondEndpointDescription(env)).toBe(pipe);
    expect(sessiondEndpointDescription({ ...env, PI_WEB_SESSIOND_PORT: "8510" })).toBe("127.0.0.1:8510");
  });
});
