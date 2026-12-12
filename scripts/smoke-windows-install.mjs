// Run in the disposable Windows CI job, with the installed npm prefix on PATH.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { WebSocket } from "ws";

const prefix = process.argv[2];
assert.equal(process.platform, "win32");
const workspace = join(prefix, "workspace");
await mkdir(workspace);
Object.assign(process.env, {
  PI_WEB_DATA_DIR: join(prefix, "state"), PI_WEB_CONFIG: join(prefix, "config.json"),
  PI_CODING_AGENT_DIR: join(prefix, "agent"), PI_OFFLINE: "1", PI_WEB_OFFLINE: "1",
  PI_WEB_HOST: "127.0.0.1", PI_WEB_PORT: "18504",
});
const base = `http://127.0.0.1:${process.env.PI_WEB_PORT}`;
const installed = join(prefix, "node_modules", "@jmfederico", "pi-web", "dist");
const { SessionDaemonClient } = await import(pathToFileURL(join(installed, "sessiond", "sessionDaemonClient.js")).href);
const client = new SessionDaemonClient();
const children = [];
try {
  start("cmd.exe", ["/d", "/c", "pi-web-sessiond"]);
  await ready(async () => (await client.request("GET", "/runtime")).statusCode === 200);
  start("pwsh.exe", ["-NoProfile", "-Command", "pi-web-server"]);
  await ready(async () => (await fetch(`${base}/api/projects`)).ok);
  const session = await create("/sessions", { cwd: workspace });
  assert.ok(session.sessionId ?? session.id);
  const project = await create("/projects", { name: "Windows smoke", path: workspace });
  const projectId = encodeURIComponent(project.id);
  const catalog = await json(`/api/projects/${projectId}/workspaces`);
  const workspaceId = encodeURIComponent(catalog.workspaces[0].id);
  const manifest = await json("/pi-web-plugins/manifest.json");
  const revision = manifest.plugins.find(plugin => plugin.id === "pi-web.terminal").backendRevision;
  const path = `/api/paired-plugin-backends/pi-web.terminal/projects/${projectId}/workspaces/${workspaceId}`;
  const { id: terminalId } = await json(`${path}/terminal.create`, { revision, input: {} });
  const socket = new WebSocket(`${base.replace("http:", "ws:")}${path}/channels/terminal.attach`);
  try {
    await new Promise((resolve, reject) => {
      let output = "";
      let exiting = false;
      const timeout = setTimeout(() => reject(new Error(`cmd.exe timed out: ${output}`)), 20_000);
      const input = data => socket.send(JSON.stringify({ version: 1, kind: "data", data: { type: "input", data } }));
      socket.on("error", reject);
      socket.on("close", () => { clearTimeout(timeout); reject(new Error(`Terminal closed: ${output}`)); });
      socket.on("open", () => socket.send(JSON.stringify({ version: 1, kind: "open", revision, input: { terminalId } })));
      socket.on("message", bytes => {
        const frame = JSON.parse(bytes.toString());
        if (frame.kind === "error") reject(new Error(JSON.stringify(frame)));
        if (frame.kind === "ready") {
          // An echoed command alone cannot satisfy the expanded result.
          input("echo pi-web-%OS%\r");
        }
        if (frame.kind !== "data") return;
        if (frame.data.type === "output") output += frame.data.data;
        if (!exiting && output.includes("pi-web-Windows_NT")) {
          exiting = true;
          input("exit 0\r");
        }
        if (frame.data.type === "exit") {
          clearTimeout(timeout);
          if (exiting && frame.data.exitCode === 0) resolve();
          else reject(new Error(`Unexpected cmd.exe exit: ${frame.data.exitCode}: ${output}`));
        }
      });
    });
  } finally { socket.terminate(); }
  await json(`${path}/terminal.close`, { revision, input: { terminalId } });
  console.log("Windows npm launchers, daemon pipe, offline Pi session and interactive terminal passed.");
} finally {
  for (const child of children.reverse()) {
    if (child.exitCode === null) execFileSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"]);
  }
}

function start(command, args) {
  children.push(spawn(command, args, { cwd: workspace, stdio: "inherit" }));
}
async function ready(check) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (children.some(child => child.exitCode !== null)) throw new Error("Server exited during startup");
    if (await check().catch(() => false)) return;
    await delay(500);
  }
  throw new Error("Timed out waiting for Windows server");
}
async function create(path, input) {
  const { statusCode, body } = await client.request("POST", path, input);
  assert.ok(statusCode >= 200 && statusCode < 300, body);
  return JSON.parse(body);
}
async function json(path, body) {
  const response = await fetch(base + path, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
}
