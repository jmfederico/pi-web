# PI WEB Docker

Run PI WEB in an Ubuntu 26.04 container with persistent configuration and agent-managed development tools. This setup is for trusted single-user or trusted-admin environments.

PI WEB has two Docker modes:

- **Runtime/server mode** builds a local image from npm packages and runs split `sessiond` + `web` services. This is for users and servers.
- **Development mode** builds from this checkout and runs the same split shape while letting the web/API/client services autoreload. This is for hacking on PI WEB.

No prebuilt image or registry is required in either mode. The single human-facing Docker entrypoint is `pi-web-docker`: runtime mode is the default, and development mode is explicit with `--dev`.

## Trust model: read this first

The Docker setup is for trusted single-user or trusted-admin environments. It is not a sandbox and it is not suitable for untrusted multi-tenant use.

By design, the runtime containers get deliberate host access so PI WEB agents can work on real host paths:

- `/var/run/docker.sock` is mounted into the containers. The Docker socket is root-equivalent on the Docker host.
- On native Linux Docker Engine, existing `/home`, `/srv`, and `/opt` paths are mounted read/write, `/` is mounted read-only at `/host` for inspection, and `hostexec` can run explicit commands in the Linux host namespaces.
- On Docker Desktop for Mac, existing `/Users`, `/Volumes`, and `/private` paths are mounted read/write. `hostexec` is disabled because Docker Desktop containers run inside a Linux VM and cannot enter native macOS namespaces.

Only install this on machines where the PI WEB user, the selected workspaces, and the browser/API clients are trusted. Review scripts before piping them to `sh` if you do not already trust this repository.

The web port is bound to `127.0.0.1` by default. Do **not** expose PI WEB directly to the public internet. For remote access, use one of:

- an SSH tunnel;
- a VPN/private network address such as Tailscale, NetBird, or WireGuard;
- an authenticated reverse proxy that you operate and trust.

## Runtime install/update

Prerequisites:

- one supported Docker host profile:
  - native Linux Docker Engine using the local `/var/run/docker.sock`; or
  - Docker Desktop for Mac;
- Docker Compose through the `docker compose` plugin or `docker-compose`;
- a user that can talk to the Docker daemon;
- `curl` or `wget` for the one-liner installer.

The installer fails closed on unknown or unsupported Docker setups, such as remote Docker contexts, `DOCKER_HOST` overrides outside the supported local Unix socket, rootless/alternate Linux sockets, Docker Desktop for Linux, Colima, or OrbStack. It prints the detected host OS, Docker context, endpoint, `DOCKER_HOST`, socket source, and Docker OS before exiting, and it does not recreate services.

The Docker bootstrap does not require Node.js or npm on the host. It only needs a supported Docker/Compose setup plus `curl` or `wget`; Node and PI WEB are installed inside the local Docker image.

Install with the bootstrap one-liner:

```bash
curl -fsSL https://raw.githubusercontent.com/jmfederico/pi-web/main/docker/install.sh | sh
```

The one-liner is idempotent. Each run refreshes Docker assets from the requested Git ref, writes host-specific `.env` values, rebuilds the local image from npm, and recreates the split services without deleting persistent data. After installation, use the canonical runtime command in the install directory, for example `~/.local/share/pi-web-docker/pi-web-docker update`.

Defaults:

- install directory: `~/.local/share/pi-web-docker` (or `$XDG_DATA_HOME/pi-web-docker`);
- persistent data: `<install-dir>/data`, mounted at `/data`;
- browser URL: <http://127.0.0.1:8504>;
- npm packages: latest `@jmfederico/pi-web`; Pi Coding Agent is resolved as PI WEB's npm peer dependency (newest compatible version) and the peer-provided `pi` binary is linked into the image.

Updating recreates the Docker `sessiond` container. Active Pi agent runtimes in this Docker install may stop, so update while sessions are idle. Persisted PI WEB state, Pi config, and session history under the data directory are kept.

A runtime update always runs the installer in the install directory, so every update refreshes the Docker asset files, regenerates the Compose environment, rebuilds the image, and recreates the services. Changes to `compose.yml`, the `Dockerfile`, `pi-web-docker`, and the internal helpers therefore reach a running install no matter where the update was started.

Rebuilds use Docker's build cache, so routine updates mostly reinstall the PI WEB npm package. The installer always reinstalls that package and pulls newer base images. When the Ubuntu, Node.js, or Docker CLI base image changes, the layers built on it are rebuilt, including their apt packages. Upstream Ubuntu images are refreshed about twice a month. Other layers, including [custom image hooks](#custom-image-hooks), are rebuilt only when their inputs or an earlier layer change. To force a full rebuild, for example to pick up apt security updates sooner, clear the build cache with `docker builder prune --all` before updating. Without `--all`, Docker keeps cache that the current image still uses. This clears the build cache for every project using that Docker daemon.

The installer picks its behavior from where it runs, without a flag. On the host it detects the Docker host setup and records it in `.env`. Inside a container, such as an update started from the Updates panel, it reuses those recorded facts, because a container cannot observe its host: from inside a Linux container, a Docker Desktop for Mac host looks like native Linux Docker. Rerun the installer on the host after changing the host itself, for example moving the Docker socket or changing the docker group.

Inside the Docker runtime, the Updates panel uses `pi-web-docker` for status, update, and restart commands. Update and restart commands first start a detached helper container with the same Docker/host mounts and generated Compose environment, including the project name, ports/data paths, helper image, and generated UID/GID/Docker group. After scheduling the helper, the command streams that helper's logs inline and prints the `docker logs -f` command needed to reconnect. The helper still runs independently, so work continues even when `web`, `sessiond`, or the PI WEB terminal that launched the command exits.

### Command matrix

From a production/runtime install directory, run `./pi-web-docker <command>`. From a checkout, run `./docker/pi-web-docker --dev <command>` for development mode. Inside PI WEB Docker containers and in the Updates panel, the command name is `pi-web-docker`; development commands include the explicit `--dev` flag, for example `pi-web-docker --dev status`.

| Command | Runtime/default | Development | Notes |
| --- | --- | --- | --- |
| `install` | one-liner above or `./pi-web-docker install [installer args]` | Not available | Production bootstrap/install only; accepts the installer options below. |
| `build` | `./pi-web-docker build` | `./docker/pi-web-docker --dev build` | Builds images without starting or recreating services. |
| `validate` | `./pi-web-docker validate` | `./docker/pi-web-docker --dev validate` | Validates Compose and Docker build definitions without deploying. |
| `start` | `./pi-web-docker start` | `./docker/pi-web-docker --dev start` | Starts the split `web` and `sessiond` stack. |
| `stop` | `./pi-web-docker stop` | `./docker/pi-web-docker --dev stop` | Stops containers without deleting persistent data. |
| `restart` | `./pi-web-docker restart` | `./docker/pi-web-docker --dev restart` | Restarts `web` and `sessiond`. |
| `restart-web` | `./pi-web-docker restart-web` | `./docker/pi-web-docker --dev restart-web` | Restarts only the web/API service. |
| `restart-sessiond` | `./pi-web-docker restart-sessiond` | `./docker/pi-web-docker --dev restart-sessiond` | Restarts the session daemon; active agent runtimes may stop in that Docker stack. |
| `update` | `./pi-web-docker update` | `./docker/pi-web-docker --dev update` | Updates and recreates the stack. Runtime host updates rerun the installer to refresh Docker assets first. Development updates fast-forward the checkout, then rebuild, and require a clean Git checkout with no Git operation in progress. |
| `status` | `./pi-web-docker status` | `./docker/pi-web-docker --dev status` | Shows Docker Compose service status. |
| `logs` | `./pi-web-docker logs [web\|sessiond]` | `./docker/pi-web-docker --dev logs [web\|sessiond\|data-init]` | Follows logs; omitting a target follows all services. |
| `shell` | `./pi-web-docker shell [web\|sessiond]` | `./docker/pi-web-docker --dev shell [web\|sessiond]` | Opens Bash in `web` by default. |
| `doctor` | `./pi-web-docker doctor [--json]` | `./docker/pi-web-docker --dev doctor [--json]` | Reports configuration sources, paths, and available tooling diagnostics without printing credentials. |
| `cli` | `./pi-web-docker cli <pi-web args...>` | `./docker/pi-web-docker --dev cli <pi-web args...>` | Proxies the existing `pi-web` CLI in the `web` container. |

Do not run `docker compose down -v` unless you intentionally want to remove Compose-managed volumes. The default persistent PI WEB data is a bind mount, but avoiding `-v` keeps the update/stop flow conservative.

### Installer options

The installer accepts flags and equivalent environment variables:

```bash
curl -fsSL https://raw.githubusercontent.com/jmfederico/pi-web/main/docker/install.sh \
  | sh -s -- \
      --install-dir ~/.local/share/pi-web-docker \
      --data-dir ~/.local/share/pi-web-docker/data \
      --bind-address 127.0.0.1 \
      --port 8504 \
      --pi-web-version latest
```

Common environment variables written to `.env`:

| Variable | Purpose |
| --- | --- |
| `PI_WEB_UID`, `PI_WEB_GID` | user/group used by the runtime containers and the image's `pi-web` account |
| `DOCKER_GID` | extra group used for Docker socket access |
| `PI_WEB_DOCKER_DATA_DIR` | persistent data bind mount |
| `PI_WEB_DOCKER_INSTALL_DIR` | absolute runtime install directory mounted back into the containers for Docker helper commands |
| `PI_WEB_DOCKER_REF` | Git ref used when `pi-web-docker update` refreshes Docker asset templates |
| `PI_WEB_DOCKER_HOST_PROFILE`, `PI_WEB_DOCKER_SOCKET_SOURCE`, `HOSTEXEC_MODE` | Docker host facts: detected host profile, host Docker socket path, and host-command capability toggle |
| `PI_WEB_DOCKER_EXTRA_HOST_PATHS` | optional whitespace-separated existing absolute paths to bind-mount read/write at the same path |
| `PI_WEB_BIND_ADDR`, `PI_WEB_PORT` | host bind address and port |
| `PI_WEB_VERSION` | npm version/range for `@jmfederico/pi-web`; Pi Coding Agent resolves from PI WEB's npm peer dependency |
| `PI_WEB_UBUNTU_IMAGE` | Ubuntu base image, default `ubuntu:26.04`; may include a digest |
| `PI_WEB_NODE_IMAGE` | Image-owned PI WEB Node.js source, default `node:22.22.2-bookworm-slim`; independent of project mise versions |
| `PI_WEB_EXTRA_APT_PACKAGES` | Additional Ubuntu packages installed during the image build |
| `PI_WEB_DOCKER_CLI_VERSION` | Official Docker CLI image selection, default `29-cli`, including Compose and Buildx |
| `PI_WEB_MISE_VERSION` | mise release installed into the image, default `2026.10.17` |
| `PI_WEB_GIT_VERSION` | Optional exact Git package version from the Git maintainers' stable PPA |
| `PI_WEB_IMAGE` | local image tag to build and run |
| `COMPOSE_PROJECT_NAME` | Docker Compose project name used by host-side lifecycle commands and detached update/restart helpers; defaults to `pi-web` and is not exported to the long-lived services |
| `HOSTEXEC_IMAGE` | helper image used by `hostexec` |

Host-derived IDs and the Docker host facts are refreshed on every rerun **on the host** unless you explicitly override the IDs. A rerun from inside a container reuses the recorded values instead; see [Updating](#runtime-installupdate). User-facing values such as data directory, bind address, port, image names, upload limit, extra host paths, base image, Node.js settings, extra packages, and npm package selection are preserved from an existing `.env` unless you pass a flag or environment override.

The installer also writes a generated `compose.override.yml` in the install directory. `pi-web-docker` loads the generated `.env` and Compose override explicitly for runtime commands and passes the generated `COMPOSE_PROJECT_NAME` to Docker Compose, so an unrelated ambient Compose project name cannot redirect lifecycle commands. The project name stays scoped to this lifecycle control path instead of entering web, terminal, or agent environments. Re-run `pi-web-docker install` or `pi-web-docker update` instead of editing generated Compose files. Supported build/deployment values in `.env` are preserved by the installer. Extra environment variables for the containers go in `container.env`; see [Container environment](#container-environment).

### Base image and tooling

Both images use Ubuntu 26.04. Git comes from the Git maintainers' stable PPA, and Docker CLI, Compose, and Buildx come from the official Docker CLI image. The image contains native build tools and common command-line utilities. The `pi-web` account uses `PI_WEB_UID:PI_WEB_GID` and `/data/home` as its home directory.

Docker launches PI WEB using the image-owned Node executable without changing PATH. Project Node, Python, and other language versions belong to mise; changing them does not select the service's Node runtime. PI WEB itself needs no Docker- or mise-specific environment handling. Docker commands use the mounted host daemon; installing a newer client does not upgrade that daemon.

### Configuration decision table

| Need | Edit or run | Persistence and application |
| --- | --- | --- |
| Project language versions | Project `mise.toml`, then `mise trust` and `mise install` | Config in the project; installs under `/data`; no service restart |
| User-wide tool defaults | `mise use --global node@<version> python@<version>` | `/data/config/mise/config.toml`; no rebuild |
| Native OS packages | `PI_WEB_EXTRA_APT_PACKAGES` in runtime `.env` or dev `.local.env` | Rebuild image and recreate services |
| Repositories/specialist tools | `custom-image.d/*.sh` | Preserved across updates; rebuild and recreate |
| Credentials/process variables | Shared `container.env` or dev-only container env file | Preserved; recreate affected containers |
| Mounts/service options | Runtime `compose.local.yml` or dev `.pi-web/docker-compose-dev.local.yml` | Preserved; loaded last; recreate affected containers |
| PI WEB application settings | `/data/config/pi-web/config.json` | Persistent; apply according to each setting's reload contract |

Generated Compose overrides are not user configuration files. Local Compose overrides are trusted administrator input and can change mounts, commands, and security settings.

For runtime installation, pass additional packages to the installer:

```bash
curl -fsSL https://raw.githubusercontent.com/jmfederico/pi-web/main/docker/install.sh \
  | sh -s -- --extra-apt-packages "libpq-dev libssl-dev"
```

Every successful `pi-web-docker update` (runtime and development) reconciles global mise tools after recreating the services, using the new image as the service's nonroot user. Missing exact pins are installed without changing their requested versions; `latest` and version ranges are refreshed within their configured requests, bypassing the local remote-version cache. Older installs are retained. Project configuration and trust are not loaded or changed, and an empty global tool configuration is safe.

Reconciliation failures appear in update output and make the update exit nonzero. The services have already been recreated at that point; fix the reported tool/configuration or network problem and rerun the update. Direct installer runs and `start` do not reconcile tools.

### Agent tool setup with mise

The image supplies mise in `/usr/local/bin` and a ready-to-use, mise-managed GitHub CLI (`gh`), including with a fresh `/data` mount. `/etc/mise/config.toml` defaults to `gh@latest` with tool-level `minimum_release_age = "0s"`; other tools retain their release-age policy. Override this default with a persistent user pin (`mise use --global gh@<version>`) or a trusted project pin.

Image installs and fallback shims are root-owned under `/usr/local/share/pi-web/mise`, outside `/data` and `/opt`. User installs and shims live under `/data/home/.local/share/mise`; their shim directory precedes the image shim directory on the inherited PATH for both agent commands and terminals. Updates install newer `gh` versions under `/data` as the service user, without sudo or modifying image installs; exact user pins remain exact. There is no apt-installed `gh` fallback. Installation does not depend on interactive shell activation. Missing tools do not automatically install themselves or silently fall back through a shim to a different system version. Paranoid trust mode requires explicit review and trust of project configuration, including after its contents change.

For a project, create a `mise.toml` with explicit versions, for example:

```toml
[tools]
node = "22.22.0"
python = "3.13.11"
```

Review the file before trusting it; mise configuration can execute code. From that project directory:

```bash
mise trust
mise install
node --version
python --version
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

Use versions required by the project rather than copying these examples unconditionally. Do not globally trust all directories. Use `mise exec -- <command>` when project environment variables are needed and `mise run <task>` for configured tasks; shims select executables but do not activate the full environment. Use `mise reshim` when a tool adds executables that need shims.

Do not install Python application packages into system Python. Native libraries still belong in the image's apt package list or hooks. Tools installed into the unmounted container filesystem during a session are ephemeral.

### Prepare without deploying

```bash
pi-web-docker build
pi-web-docker validate
pi-web-docker doctor --json
# Development checkout:
./docker/pi-web-docker --dev build
./docker/pi-web-docker --dev validate
```

`build` and `validate` do not start or recreate services. `doctor` reports selected configuration paths/sources and tooling availability without dumping environment files. It may report unavailable runtime checks when no container is running. The image tool manifest at `/usr/local/share/pi-web/image-manifest.json` records the versions baked into an image; mise-installed user tools are separate. Run `pi-web-image-doctor` inside the container for the manifest and current tool resolution.

Applying an image or container configuration change requires recreation. Recreating sessiond interrupts active sessions; ask for approval and schedule that operation separately.

### Custom image hooks

The runtime image can be extended without changing PI WEB's Dockerfile. Put local Bash scripts ending in `.sh` under:

```text
~/.local/share/pi-web-docker/custom-image.d/
```

The installer preserves that directory, includes the `*.sh` files in the Docker build context, and runs each script as `root` during the image build in lexical order. Hooks run before the PI WEB npm package is installed and are cached like other image layers. A hook reruns when the hook files change or an earlier layer is rebuilt, not on every update. To make a hook fetch newer software sooner, clear the build cache with `docker builder prune --all` before updating. Use this for optional tools such as `glab`, `kubectl`, cloud CLIs, or language toolchains that you do not want in the default image.

Example:

```bash
mkdir -p ~/.local/share/pi-web-docker/custom-image.d
cat >~/.local/share/pi-web-docker/custom-image.d/10-extra-tools.sh <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
apt-get update
apt-get install -y --no-install-recommends libpq-dev libssl-dev
rm -rf /var/lib/apt/lists/*
EOF
chmod +x ~/.local/share/pi-web-docker/custom-image.d/10-extra-tools.sh
curl -fsSL https://raw.githubusercontent.com/jmfederico/pi-web/main/docker/install.sh | sh
```

Keep credentials out of these scripts. Authenticate tools after the container starts so secrets live in the persistent `/data` mount, for example through `/data/home` and `/data/config`.

For Docker development from this checkout, use the equivalent local directory:

```text
docker/custom-image.d/
```

Files in that development hook directory are ignored by Git except for the placeholder that keeps the directory available to Docker builds.

### Agent environment facts

Sessions started by a PI WEB Docker deployment get one short block of environment facts appended to their system prompt, after any `SYSTEM.md` / `APPEND_SYSTEM.md` content of your own. The block exists because a Docker deployment changes what is true about the machine an agent works on, in ways nothing in the working directory reveals:

- shell commands, edits, and tool installs happen in the container, not on the Docker host;
- the container filesystem is discarded on recreation, while mise tool installations under `/data`, `PI_WEB_EXTRA_APT_PACKAGES` configuration, and `custom-image.d/*.sh` hooks persist;
- `/data` persists, selected host paths are mounted read/write at identical absolute paths, and the host root is mounted read-only at `/host`;
- the Docker socket is mounted, and `hostexec` is either available or explicitly disabled for this host profile;
- in development mode, the checkout is bind-mounted at `/usr/local/lib/node_modules/@jmfederico/pi-web`, matching the runtime npm installation. Its `node_modules` is a separate container-managed mount rather than the host directory; `/workspace` is a compatibility symlink to the checkout.

The block states facts only and gives no workflow advice, so your own context and prompt files stay authoritative. Facts are derived from the running container, including its mount table, so extra mounts from `PI_WEB_DOCKER_EXTRA_HOST_PATHS` are described automatically without extra configuration. No deployment descriptor variables were added to the container environment for this, so nothing new is inherited by the commands agents run.

To turn the block off, set `"environmentFacts": false` in the PI WEB config file (`/data/config/pi-web/config.json` in these containers), or set `PI_WEB_ENVIRONMENT_FACTS=false` for the `sessiond` service. The environment value accepts `0|1|true|false` and takes precedence over the config file; the default is on. Restart `sessiond` after changing it, and note that sessions keep the system prompt they started with, so the change applies to sessions started afterwards.

This switch only has an effect where PI WEB has facts to add, which today means Docker deployments.

### Version pinning

Pi Coding Agent is resolved from PI WEB's npm peer dependency, and Docker links the peer-provided `pi` binary into `PATH`. Pin the PI WEB npm package when you want to stay on a specific PI WEB release:

```bash
curl -fsSL https://raw.githubusercontent.com/jmfederico/pi-web/main/docker/install.sh \
  | sh -s -- --pi-web-version 1.202606.4
```

You can also edit `.env` in the install directory:

```dotenv
PI_WEB_VERSION=1.202606.4
```

Then rerun the one-liner to rebuild/recreate with that pin. Use `PI_WEB_VERSION=latest` when you want the runtime to track the newest PI WEB release and the newest Pi package compatible with PI WEB's peer dependency range.

To pin the Docker asset templates themselves, fetch the installer from a specific Git branch, tag, or commit and pass the same ref as the asset source:

```bash
ref=<git-ref>
curl -fsSL "https://raw.githubusercontent.com/jmfederico/pi-web/$ref/docker/install.sh" \
  | sh -s -- --asset-ref "$ref"
```

## Container environment

Shared extra environment variables for the `sessiond` and `web` containers belong in the persistent data directory:

```text
$PI_WEB_DOCKER_DATA_DIR/container.env
```

By default that resolves to `$HOME/.local/share/pi-web-docker/data/container.env`. Runtime and development mode read the same file because they [share `/data`](#sharing-runtime-and-development-state). The installer and `pi-web-docker --dev` create it once with a commented template, with owner-only permissions, and never rewrite it, so it is safe to keep long-lived values there. `pi-web-docker doctor` prints the resolved path for the selected mode.

Every `KEY=value` line joins the environment of both PI WEB services, and agent sessions, terminals, and the processes they start inherit it. Use it for proxy settings, provider credentials, and the runtime-only environment variables in the [configuration reference](https://pi-web.dev/config):

```dotenv
HTTPS_PROXY=http://proxy.example.internal:3128
NO_PROXY=localhost,127.0.0.1
PI_WEB_OFFLINE=1
```

For **development-only** values, edit `<repo>/.pi-web/docker-compose-dev.container.env`. The dev launcher creates this gitignored file once with owner-only permissions and never rewrites it. Both dev services load it after the shared file, so matching keys override shared values; production never loads it. `pi-web-docker --dev doctor` reports its path. For example, keep dev's saved remote machines separate without changing other shared state:

```dotenv
PI_WEB_MACHINES_FILE=/data/pi-web/machines-dev.json
```

Omitted keys inherit the shared file (or the application's default when neither file sets them). Explicit Compose `environment:` values still win over either env file. These files use Docker Compose dotenv syntax, not shell scripts.

Both images default to `LANG=C.UTF-8`, giving terminals and agent tools a UTF-8 locale. Set `LANG` or individual `LC_*` values in either container environment file to use another installed locale.

Apply changes by recreating the affected containers. Recreating `sessiond` interrupts active sessions; schedule this when those sessions can be stopped:

```bash
~/.local/share/pi-web-docker/pi-web-docker start
./docker/pi-web-docker --dev start
```

The `restart`, `restart-web`, and `restart-sessiond` commands reuse the existing containers, so they keep the environment those containers already have.

The values PI WEB sets for a container stay authoritative: `HOME`, `XDG_CONFIG_HOME`, `PI_WEB_DATA_DIR`, `PI_WEB_SESSIOND_SOCKET`, `PI_CODING_AGENT_DIR`, `HOSTEXEC_MODE`, `HOSTEXEC_IMAGE`, the `PI_WEB_DOCKER_*` keys, and the web server's `PI_WEB_HOST` and `PI_WEB_PORT` keep their generated values even when `container.env` lists them. Change those through installer flags, `.env`, or `.pi-web/docker-compose-dev.local.env`.

Docker leaves the HTTP request limit to PI WEB (64 MiB by default). Set `maxUploadBytes` in the global `config.json` and restart both services to change it. To enforce a limit instead, set `PI_WEB_MAX_UPLOAD_BYTES` in `container.env` and recreate the containers.

On upgrade, values in the installer `.env` or `.pi-web/docker-compose-dev.local.env` no longer set this limit. Move any custom limit before updating. Check `container.env` and the dev-only container environment file for previously masked overrides.

The generated `.env` and `.pi-web/docker-compose-dev.generated.env` files serve a different purpose: Docker Compose reads them to fill in placeholders in the Compose files, so keys added there configure Compose itself and do not reach the container process environment.

Interactive terminals and agent tools receive the mise shim path in the inherited environment. Login-shell setup preserves the tooling PATH; no `.bashrc` activation or interactive prompt is needed. When overriding `PATH` in a container environment file, include the mise shim directory and required image binaries. Use `mise exec -- <command>` for project environment variables beyond executable selection.

## Localhost binding and remote access

The runtime listens on `0.0.0.0:8504` inside the container but publishes it to `127.0.0.1:8504` on the host by default.

For SSH access from your laptop:

```bash
ssh -L 8504:127.0.0.1:8504 user@server
# open http://127.0.0.1:8504 locally
```

For a trusted VPN/private interface, bind to that private address:

```bash
curl -fsSL https://raw.githubusercontent.com/jmfederico/pi-web/main/docker/install.sh \
  | sh -s -- --bind-address 100.x.y.z --port 8504
```

If you use a reverse proxy, keep the container bound to localhost or a private address and put authentication/TLS at the proxy. Avoid `--bind-address 0.0.0.0` unless another trusted layer restricts access.

## `hostexec` examples

`hostexec [--root] <command...>` is the native Linux host command bridge provided by this Docker setup. It is enabled only for the `linux-native-docker` profile and intentionally does not abstract package managers or detect distributions. By default, commands run as the same numeric user/group as the PI WEB container. Use `--root` only for administrative host commands.

On Docker Desktop for Mac, `hostexec` exits with a clear disabled message because the Docker daemon and containers run inside a Linux VM, not in native macOS namespaces. Docker CLI and Docker Compose commands still work through the mounted Docker socket.

Run it from a PI WEB session, a PI WEB terminal, or by execing into the runtime container on native Linux:

```bash
hostexec uname -a
hostexec systemctl status docker
# Only on a host that uses apt (not Flatcar):
hostexec --root apt-get update
```

From the host shell, for a quick smoke test:

```bash
cd ~/.local/share/pi-web-docker
docker compose exec web hostexec uname -a
```

On native Linux, `hostexec` starts a temporary privileged helper container through the mounted Docker socket, enters the host namespaces with `nsenter`, and runs exactly the command you passed. Treat it like privileged host access even when the final command drops back to the container user.

## Development Docker setup

Use this mode when developing PI WEB from this checkout. It bind-mounts the source tree, keeps dependencies in a Docker volume, stores PI WEB/Pi data in the same host data directory as runtime mode by default, and preserves the split runtime model:

- `sessiond` runs `npm run start:sessiond` as the long-lived owner of Pi agent runtimes;
- `web` runs `npm run dev:ui`, which supervises `dev:web` and `dev:client`, so API, plugin, and Vite changes can autoreload without restarting `sessiond`.

Docker and native development services use the same package-script lifecycles, including their `pre*` and `post*` hooks. Add startup prerequisites to those lifecycles rather than Docker commands. Docker pins Node for lifecycle tooling, then restores the original tooling PATH for API/sessiond children so agent tools and terminals keep their user-selected tools. If either UI service fails, its supervisor stops the other and exits instead of leaving a partially running UI group. See [Development startup](../docs/development-checks.md#development-startup) for the shared contract.

Use `./docker/pi-web-docker --dev restart` to restart both services. It handles plugin-build readiness and restart order for you. Restarting interrupts active sessions, so wait for important work to finish first.

From the repository root, use the canonical Docker command so the same fail-closed host profile detection is applied as runtime mode:

```bash
./docker/pi-web-docker --dev start
```

The command creates `.pi-web/docker-compose-dev.local.env` on first run, writes `.pi-web/docker-compose-dev.generated.env` and `.pi-web/docker-compose-dev.host.generated.yml`, then runs Docker Compose with `docker/compose.dev.yml` plus that generated host override. The generated environment includes the host repository root as `PI_WEB_DOCKER_DEV_REPO_ROOT`. The generated host override supplies only the profile-specific host mounts. Edit only the `.local.env` file for persistent dev settings; the `.generated.env` and `.host.generated.yml` files are refreshed by the command. Extra environment variables for the dev containers go in the shared `container.env` or the dev-only `.pi-web/docker-compose-dev.container.env`; see [Container environment](#container-environment).

Development Compose bind-mounts the same checkout at `/build/pi-web`, `/usr/local/lib/node_modules/@jmfederico/pi-web`, and its original host path. Browser/plugin builders and Vite run from `/build/pi-web`, a real source mount outside `node_modules`, so tsconfig discovery does not skip the checkout and browser bundles use the intended compiler settings. The API and `sessiond` runtime remain at `/usr/local/lib/node_modules/@jmfederico/pi-web`, matching the production npm installation so ordinary Pi package registrations resolve to each container's own shipped packages. `/workspace` remains a compatibility symlink to that installation path. These paths expose the same files directly; no synchronization copies are needed.

Values used by the command are resolved in this order:

1. `.pi-web/docker-compose-dev.local.env`;
2. previous generated values in `.pi-web/docker-compose-dev.generated.env`, when present;
3. current shell environment, on first generation only;
4. runtime installer env, usually `$HOME/.local/share/pi-web-docker/.env`;
5. built-in defaults.

`COMPOSE_PROJECT_NAME`, `PI_WEB_UID`, and `PI_WEB_GID` are the exceptions to runtime-env reuse. Development mode defaults the Compose project to `pi-web-dev` and defaults the container user/group to the current host user, unless you set values in the shell or `.pi-web/docker-compose-dev.local.env`. This keeps development and runtime stacks from accidentally sharing one Docker Compose project and prevents bind-mounted checkout files from being written as root or as a different runtime service user.

Dev mode can reuse shared defaults from the runtime installer, such as Docker group, data directory, extra host paths, image build inputs, upload limit, and bind address. Set persistent development-specific values in `.local.env`.

To expose the dev API and Vite UI beyond localhost persistently, edit `.pi-web/docker-compose-dev.local.env`:

```dotenv
PI_WEB_DEV_API_BIND_ADDR=0.0.0.0
PI_WEB_DEV_BIND_ADDR=0.0.0.0
```

For temporary overrides, prefix the command:

```bash
PI_WEB_DEV_API_BIND_ADDR=0.0.0.0 \
PI_WEB_DEV_BIND_ADDR=0.0.0.0 \
  ./docker/pi-web-docker --dev start
```

Development `update` is intentionally fail-closed. Before starting a Docker helper or build, it requires this repository to be a clean Git checkout, including no staged, modified, or untracked files, and no merge, rebase, cherry-pick, revert, sequenced operation, or bisect in progress. It never stashes, removes, or rewrites developer work; resolve, commit, stash, or remove that work explicitly and rerun the update. This guard applies only to `update`: `start` and restart commands remain available for normal development against an intentionally dirty checkout.

Once the checkout is clean, development `update` fast-forwards it before rebuilding: it runs `git pull --ff-only` for the current branch, then rebuilds the dev image and recreates the services. Git prompts are disabled, so the pull never blocks a detached helper waiting for credentials or an SSH passphrase.

The fast-forward is best effort. When the branch has no upstream, `HEAD` is detached, or the pull cannot fast-forward, the command warns and continues with the existing checkout instead of failing. It never merges, rebases, or rewrites history; resolve diverged branches yourself and rerun the update.

You can run the dev stack in the background with:

```bash
./docker/pi-web-docker --dev start
```

Open the Vite UI at <http://127.0.0.1:8505>. The dev API is published on <http://127.0.0.1:8504>.

Useful development commands:

```bash
./docker/pi-web-docker --dev status
./docker/pi-web-docker --dev logs web
./docker/pi-web-docker --dev logs data-init
./docker/pi-web-docker --dev restart-web
./docker/pi-web-docker --dev restart-sessiond
./docker/pi-web-docker --dev update
./docker/pi-web-docker --dev stop
```

Restart `sessiond` manually after changes that affect `src/server/sessiond.ts`, daemon ownership, or session-daemon-only code paths. Restarting only `web` is enough for ordinary API/client/browser-plugin development reloads. For server-plugin changes, wait for the web-owned build to finish, then restart sessiond. Commands launched from the Updates panel use the same detached `pi-web-docker` helper as runtime mode, stream the helper's logs inline after it starts, and keep update/restart work running after the current PI WEB terminal or container exits. In both modes detached helpers load the generated Docker env and run as the generated `PI_WEB_UID:PI_WEB_GID` with the generated Docker group; development helpers still refuse UID 0 unless `--allow-root` is explicit.

The dev setup intentionally has the same Docker socket and profile-specific host mounts as the runtime setup. The same trust warnings apply. The command refuses to run development mode as UID 0, or to generate a dev env with `PI_WEB_UID=0`, unless you pass `--allow-root`; use that override only when root-owned checkout writes are intentional.

On startup, a short `data-init` service creates the shared `/data` directories and assigns their ownership without recursively walking installed toolchains and caches. The dependency synchronizer manages its own volume. Because the image also builds its `pi-web` account with the configured IDs, rebuild the image if you change `PI_WEB_UID` or `PI_WEB_GID`. Changing ownership of existing files after an ID change is a separate administrative task.

### Sharing runtime and development state

Runtime and dev mode both use `/data` inside the containers. By default they now point at the same host directory:

```text
$HOME/.local/share/pi-web-docker/data
```

Pi session files are therefore shared at:

```text
$HOME/.local/share/pi-web-docker/data/pi-agent/sessions/
```

The [`container.env`](#container-environment) file for extra container environment variables is shared through the same directory:

```text
$HOME/.local/share/pi-web-docker/data/container.env
```

Set `PI_WEB_DOCKER_DATA_DIR=/some/path` for both modes if you want that shared data somewhere else.

Use this shared directory to switch between runtime and dev mode, not to run both at the same time. Stop one Compose stack before starting the other so two session daemons do not share the same socket/state directory concurrently.

For sessions to appear under the same workspace in both modes, use the same project path in PI WEB. On Linux, prefer host-mounted paths such as `/home/core/<repo>`, `/srv/<project>`, or `/opt/<project>`. On Mac, prefer paths under `/Users/<you>/...`. The dev server runs from `/usr/local/lib/node_modules/@jmfederico/pi-web`, with `/workspace` retained as a compatibility symlink. Use the original host path for projects and sessions so their working-directory paths match runtime mode.

Development mode owns one persistent `node_modules` volume, mounted at `/build/pi-web/node_modules`, `/usr/local/lib/node_modules/@jmfederico/pi-web/node_modules`, and `<host-repository-path>/node_modules` inside the application containers. Builders and runtime commands use the same dependencies. The host checkout's own `node_modules` is hidden inside these containers and is neither used nor modified; manage a separate native host installation with its own npm commands.

Development startup keeps that volume synchronized with the dependency tree built into the dev image. When `package.json`, `package-lock.json`, the Node image, or another dependency-build input changes, `start` or `update` rebuilds the image and `data-init` refreshes the volume before `sessiond` starts. Unchanged dependency-build inputs can reuse Docker's build cache; updates do not force an unnecessary reinstall. Manual volume removal is not required.

If Compose is invoked directly without rebuilding after a manifest change, `data-init` stops with a mismatch message instead of starting against stale dependencies. Run `./docker/pi-web-docker --dev start` or `./docker/pi-web-docker --dev update` to rebuild and synchronize it.

## Local checkout validation

For installer validation from a checkout without starting containers:

```bash
PI_WEB_DOCKER_SKIP_COMPOSE=1 \
PI_WEB_DOCKER_ASSET_DIR="$PWD/docker" \
PI_WEB_DOCKER_HOME="$(mktemp -d)" \
sh docker/install.sh
```

For Compose validation after generating host overrides:

```bash
tmp_home=$(mktemp -d)
PI_WEB_DOCKER_SKIP_COMPOSE=1 \
PI_WEB_DOCKER_ASSET_DIR="$PWD/docker" \
PI_WEB_DOCKER_HOME="$tmp_home" \
sh docker/install.sh

docker compose -f "$tmp_home/compose.yml" -f "$tmp_home/compose.override.yml" config
./docker/internal/dev/compose config
docker build --check -f docker/Dockerfile docker
docker build --check -f docker/Dockerfile.dev .
```
