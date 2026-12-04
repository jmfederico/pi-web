# PI WEB architecture overview

This page gives an overview of PI WEB for architecture reviews. It covers the system context, runtime components, key flows, extension points, state, and trust boundaries. The diagrams use [Mermaid](https://mermaid.js.org/), which GitHub renders, and PI WEB's Mermaid plugin can preview them in Files.

For detailed contracts, see [configuration architecture](config-architecture.md), [plugins](plugins.md), and [theme architecture](theme-architecture.md).

## What PI WEB is

PI WEB is a remote-first runtime for [Pi Coding Agent](https://github.com/earendil-works/pi/tree/main/packages/coding-agent) sessions, with a web interface to manage them. Agents run in real workspaces on a user's computer or server. Users give instructions, inspect files, use terminals, and review progress from any browser. Agents keep running when the browser disconnects.

Core model:

| Term | Meaning |
| --- | --- |
| Machine | A local or remote PI WEB runtime |
| Project | A folder on that machine |
| Workspace | A working folder in a project, such as a Git worktree |
| Session | A Pi Coding Agent conversation that runs in a workspace |

## 1. System context

```mermaid
flowchart LR
  user(["Developer<br/>desktop, tablet, or phone"])
  subgraph trusted["Trusted network: localhost, VPN, Tailscale, SSH tunnel, or authenticated reverse proxy"]
    piweb["PI WEB<br/>(one machine)"]
    remote["Other PI WEB machines<br/>(optional fleet)"]
  end
  llm["LLM providers<br/>(Anthropic, OpenAI, Azure, local models, ...)"]
  repos[("Git repositories and<br/>workspace files")]
  npm["npm and Git sources<br/>(Pi packages, updates)"]

  user -- "HTTPS / WebSocket<br/>browser or PWA" --> piweb
  piweb -- "HTTP / WebSocket proxy" --> remote
  piweb -- "model API calls<br/>(credentials stay on the machine)" --> llm
  piweb -- "read, write, run tools" --> repos
  piweb -- "install and update" --> npm
```

PI WEB is single-tenant. It assumes trusted users, repositories, paths, and plugins. It is not a sandbox. Do not expose it directly to the public internet.

## 2. Runtime components on one machine

Each machine runs two long-lived Node.js processes. They can run as user services (systemd or launchd), in Docker, or as development processes.

```mermaid
flowchart TB
  subgraph browser["Browser or installed PWA"]
    spa["PI WEB client<br/>Lit web components, Vite build"]
    bplug["Browser plugin entries<br/>panels, actions, renderers, themes"]
    spa --- bplug
  end

  subgraph web["Web/API process: pi-web-server (Fastify, default 127.0.0.1:8504)"]
    static["Static client and plugin assets"]
    guard["Browser request guard<br/>(host access)"]
    api["Local API<br/>projects, workspaces, files, config,<br/>themes, Pi packages, status"]
    proxy["Session daemon proxy<br/>HTTP and WebSocket bridge"]
    fleet["Machine registry and<br/>remote machine proxy"]
  end

  subgraph daemon["Session daemon process: pi-web-sessiond"]
    dapi["Daemon API<br/>HTTP and WebSocket routes"]
    sessions["Pi session service<br/>embeds the Pi SDK<br/>(pi-coding-agent, pi-agent-core, pi-ai)"]
    hub["Session event hub<br/>(realtime events)"]
    splug["Server plugin runtime<br/>(in-process plugin server entries)"]
    term["Terminal plugin<br/>node-pty shells and command runs"]
    wsprov["Workspace providers<br/>(Git worktree discovery)"]
    tools["Agent tools: read, edit, bash, ...<br/>plus PI WEB tools: spawn session,<br/>ask user, send message"]
    sessions --- hub
    sessions --- tools
    splug --- term
    splug --- wsprov
    dapi --> sessions
    dapi --> hub
    dapi --> splug
  end

  fs[("Workspaces on disk")]
  state[("State files<br/>~/.pi-web, ~/.pi/agent,<br/>~/.config/pi-web")]
  llm["LLM providers"]

  spa -- "HTTP /api/..." --> guard --> api
  spa -- "WebSocket /api/.../events" --> proxy
  spa --> static
  api --> proxy
  proxy -- "HTTP + WebSocket over Unix socket<br/>~/.pi-web/sessiond.sock<br/>(or TCP when configured)" --> dapi
  sessions --> llm
  tools --> fs
  term --> fs
  wsprov --> fs
  sessions --> state
  splug --> state
  api --> state
  fleet --> state
```

Responsibilities:

| Process | Owns | Restart effect |
| --- | --- | --- |
| Web/API (`pi-web-server`) | Serves the client, guards browser requests, local API, proxy to the daemon, machine registry and fleet proxy | Browsers reconnect. Agent sessions and terminals keep running. |
| Session daemon (`pi-web-sessiond`) | Pi agent sessions, the embedded Pi SDK, realtime events, terminals, server plugins, workspace providers | Interrupts active sessions and terminals |

The split is the central design decision. Web/API and UI changes can ship and restart without interrupting agent work. The daemon owns all long-running state.

## 3. Key flow: a chat turn that continues after disconnect

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant B as Browser client
  participant W as Web/API server
  participant D as Session daemon
  participant P as Pi agent session (SDK)
  participant L as LLM provider
  participant F as Workspace files

  B->>W: WebSocket /api/sessions/{id}/events
  W->>D: Bridge WebSocket over sessiond.sock
  U->>B: Type a prompt
  B->>W: POST /api/sessions/{id}/prompt
  W->>D: Proxy the request
  D->>P: Queue the prompt
  D-->>B: accepted (through web/API)
  loop Agent turn
    P->>L: Stream the model request
    L-->>P: Tokens and tool calls
    P->>F: Run tools (read, edit, bash)
    P-->>D: Session events
    D-->>B: Events through the bridged WebSocket
  end
  Note over B,W: Browser closes or web/API restarts
  P->>L: The turn continues in the daemon
  P->>F: Session file saved (JSONL)
  B->>W: Reconnect later
  W->>D: Get transcript and new events
  D-->>B: Current state, the user continues
```

## 4. Fleet: one gateway for several machines

The PI WEB instance the user opens is the gateway. Its local machine is always available. Registered remote machines are reached through the gateway with one browser connection.

```mermaid
flowchart LR
  B["Browser"] --> GW
  subgraph G["Gateway PI WEB (the URL the user opened)"]
    GW["Web/API<br/>machine registry (machines.json)"]
    GD["Local session daemon"]
    GW --> GD
  end
  subgraph A["Remote machine A"]
    AW["Web/API"] --> AD["Session daemon<br/>projects, sessions, terminals,<br/>credentials, plugins"]
  end
  subgraph C["Remote machine B"]
    CW["Web/API"] --> CD["Session daemon"]
  end
  GW -- "/api/machines/{id}/...<br/>HTTP + WebSocket, optional bearer token" --> AW
  GW -- "/api/machines/{id}/..." --> CW
```

Each machine keeps its own credentials, sessions, worktrees, terminals, Pi packages, and plugins. The gateway forwards requests and does not copy this state. The remote URL must be reachable from the gateway server over a trusted network path.

## 5. Extension model

PI WEB keeps feature-specific behavior out of the core. Bundled features use the same public contracts as external plugins.

```mermaid
flowchart TB
  pkg["Pi package<br/>(npm or Git, installed per machine)"]
  pkg --> ext["Pi extensions<br/>tools, commands, hooks,<br/>model providers"]
  pkg --> skills["Skills and<br/>prompt templates"]
  pkg --> plugin["PI WEB plugin"]

  plugin --> be["Browser entry<br/>panels, actions, labels, themes,<br/>content and transcript renderers"]
  plugin --> se["Server entry<br/>runs in the session daemon"]
  be <-- "requests, streaming channels,<br/>binary resources" --> se

  se -- "declared capabilities" --> host["Host capabilities<br/>Pi sessions, session events, workspaces,<br/>project trust, catalog, terminal"]
  ext --> agent["Pi agent session"]

  subgraph bundled["Bundled plugins (pi-web-plugins/)"]
    direction LR
    t1["terminal"] ~~~ t2["files"] ~~~ t3["git"] ~~~ t4["mermaid"]
    t5["code-highlight"] ~~~ t6["info"] ~~~ t7["updates"] ~~~ t8["workspace-tasks"]
    t9["themes"] ~~~ t10["audio"] ~~~ t11["language packs"]
  end
```

| Layer | Customizes | Runs in |
| --- | --- | --- |
| Pi extension | Agent behavior: tools, commands, hooks, providers | Agent session (session daemon) |
| PI WEB plugin, browser entry | Web UI | Browser |
| PI WEB plugin, server entry | Backends, workspace providers, terminals | Session daemon |
| Pi package | Distribution bundle for all of the above | Installed per machine |

## 6. State and configuration

```mermaid
flowchart LR
  subgraph user_cfg["User-editable configuration"]
    gcfg["Global config<br/>~/.config/pi-web/config.json<br/>(or $PI_WEB_CONFIG)"]
    pcfg["Project config<br/>project/.pi-web/config.json<br/>(can be committed)"]
  end
  subgraph managed["PI WEB-managed state: ~/.pi-web ($PI_WEB_DATA_DIR)"]
    m1["projects.json, machines.json"]
    m2["session-pins.json, session-unread.json,<br/>archived-sessions.json, navigation-preferences.json"]
    m3["sessiond.sock, maintenance/,<br/>plugins/"]
  end
  subgraph agent["Pi agent state: ~/.pi/agent ($PI_CODING_AGENT_DIR)"]
    a1["Session transcripts (JSONL)"]
    a2["Auth and model settings, Pi packages,<br/>extensions, skills"]
  end
  ws[("Workspace files<br/>Git repositories and worktrees")]

  env["Environment variables<br/>PI_WEB_*"] --> eff["Effective configuration per machine<br/>environment > project > global file > defaults"]
  gcfg --> eff
  pcfg --> eff
```

Sessions are stored in Pi's own format and location, so the Pi CLI and PI WEB share the same history. The precedence in the diagram is simplified. Browser preferences, deployment defaults, and project-capable settings are described with the exact rules in [configuration architecture](config-architecture.md).

## 7. Trust boundaries

```mermaid
flowchart LR
  subgraph untrusted["Not trusted"]
    internet["Public internet"]
  end
  subgraph net["Trusted network path"]
    proxy["VPN, Tailscale, SSH tunnel,<br/>or authenticated reverse proxy"]
  end
  subgraph host["Machine, user account trust level"]
    web["Web/API"] --> sd["Session daemon"]
    sd --> agents["Agents and plugins<br/>run as the OS user,<br/>full workspace access"]
  end
  internet -. "do not expose directly" .-x web
  proxy --> web
```

Main points for review:

- **Single tenant.** Everyone who can reach PI WEB acts as the OS user that runs it.
- **No sandbox.** Agent tools, terminals, and server plugins run with that user's permissions.
- **Network.** Bind to localhost by default, and use a trusted network path for remote access.
- **Credentials.** Model and provider credentials stay on the machine that runs the session. The fleet gateway does not copy them.
- **Plugins.** Plugins are trusted code. Project trust and emergency safe start limit and recover from bad plugins. See [plugins: trust and recovery](plugins.md#trust-and-recovery).

## Technology summary

| Area | Technology |
| --- | --- |
| Runtime | Node.js 22.19+ (best-effort Bun) |
| Server | Fastify 5, `@fastify/websocket`, `ws` |
| Client | Lit web components, Vite, installable PWA |
| Agent | Pi SDK: `@earendil-works/pi-coding-agent`, `pi-agent-core`, `pi-ai` |
| Terminals | `node-pty` with xterm.js |
| Packaging | npm package `@jmfederico/pi-web`, locked install script, Docker image, systemd and launchd services |
