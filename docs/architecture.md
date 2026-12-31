# PI WEB architecture

PI WEB gives browsers access to Pi Coding Agent sessions running on a machine you control. A **project** registers a folder on that machine. A **workspace** is a working directory for the project, such as the project folder itself or a Git worktree. A **session** is a Pi conversation attached to a workspace.

## One machine, two processes

![A browser connects over HTTP and WebSocket to the web/API process, which forwards session traffic to the session daemon. The daemon keeps Pi sessions and terminals running.](diagrams/runtime.svg)

- **Web/API (`pi-web-server`)** serves the client and browser plugin assets, handles APIs such as file browsing and machine registration, and forwards session requests and realtime connections. Restarting only this process breaks browser connections, not running sessions or terminals.
- **Session daemon (`pi-web-sessiond`)** hosts live Pi sessions, realtime events, and in-process server plugins, including the Terminal backend. Restarting it interrupts active sessions and terminals. The web/API normally reaches it over a Unix socket or a Windows named pipe. Both endpoints are configurable, and TCP is supported.

A process supervisor that cannot send termination signals can launch either entrypoint with `--shutdown-on-stdin` and a dedicated stdin pipe. Write a newline to request graceful shutdown. The first input triggers shutdown; closing the pipe without writing does not. Without the flag, normal terminal input does not stop either process.

PI WEB is single-tenant. Agent tools, terminals, and server plugins have the permissions of the account running them; PI WEB is not a sandbox. The web/API binds to loopback by default. For remote access, use a trusted network path or an authenticated reverse proxy. The web/API's Host and Origin checks are not authentication. See [remote access](https://pi-web.dev/remote-first) and [host access configuration](config.md#browser-request-security).

## When a browser disconnects during a turn

![The browser opens an event stream and submits a prompt through the web/API. If its connection drops, the daemon keeps running the turn. On reconnect, the browser reopens the stream and reconciles it with an HTTP transcript snapshot.](diagrams/session-reconnect.svg)

1. The browser subscribes to session events over WebSocket and submits the prompt over HTTP, both through the web/API. The daemon starts the turn for an idle session; a prompt sent during active work can be queued instead.
2. If the browser disconnects or the web/API restarts, the live turn continues in the daemon. Pi writes the JSONL transcript under its [agent state directory](config.md#agent-state-directory) by default. A configured session directory can place it elsewhere, including inside the workspace. Persistence is independent of the browser connection.
3. On reconnect, the browser reopens the event stream and fetches an HTTP transcript snapshot instead of asking the socket to replay missed events. The snapshot includes the current transcript page, status, any partial message, and a sequence watermark. The client uses that watermark to avoid applying transcript updates already reflected in the snapshot. It still applies buffered events such as command output and session errors even when their sequence is at or below the watermark.

## Related references

- [Machines guide: how the gateway connects machines](https://pi-web.dev/machines#what-it-is) shows the browser-to-gateway and gateway-to-machine paths.
- [Plugins](plugins.md#how-plugins-work) explains browser entries, daemon entries, and how the host connects them.
- [Configuration reference](config.md#precedence-and-reloads) covers configuration sources and precedence. [Configuration architecture](config-architecture.md) defines the implementation contract.
