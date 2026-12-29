# Development and delivery checks

Use focused checks for local feedback; use CI and delivery gates for broad confidence. Pick checks by the boundary changed, not by a habit of running every command before every handoff.

For incremental chat UX changes, see [composing chat behavior](chat-behaviors.md) for capability ownership and internal configuration.
For website releases and website-only hotfixes, see [website deployments](website-deployments.md).

## Fast local feedback

While editing, run the test that proves the changed behavior. For example:

```sh
npm test -- src/shared/themePreference.test.ts
```

For a large test file, add `-t <test-name-pattern>`. For an interactive edit/test loop, keep the runner alive:

```sh
npm exec -- vitest watch --config vitest.config.ts src/shared/themePreference.test.ts
```

When the affected tests are not obvious, use import-based selection:

```sh
npm exec -- vitest related --run --config vitest.config.ts src/shared/themePreference.ts
```

Related-test selection follows imports. Explicitly include tests for files read at runtime, such as Docker assets, package metadata, generated output, or documentation. If no tests are selected, identify a relevant test or report the coverage gap instead of treating an empty selection as a pass.

Known runtime-read asset owners include the Docker tests under `src/docker/`, `src/server/dockerControlAssets.test.ts`, and `src/server/dockerDev*.test.ts`; plugin source/API-boundary checks in `pi-web-plugins/pluginPublicApi.test.ts` (run for production changes under either `pi-web-plugins/` or `pi-packages/`), plus each package's own metadata and behavior tests; and website checks in `scripts/docs-site.test.mjs`. Docker documentation is covered by `src/docker/piWebDockerDocs.test.ts`. Choose the relevant owner rather than running all of them for every asset edit.

Run the completion checks once against the final changes before committing or handing off a completed code batch. If relevant files change afterward, rerun the affected checks; committing alone does not invalidate an earlier result. For TypeScript code changes, run the relevant tests, lint only the changed TypeScript files, and use the cached whole-project typecheck:

```sh
npm exec -- oxlint src/shared/themePreference.ts src/shared/themePreference.test.ts
npm run typecheck:cached
git diff --check
```

The first cached typecheck still pays for a full check; subsequent runs reuse the per-area build info under `node_modules/.cache/pi-web/typecheck/`. Scoped Oxlint is type-aware and still loads the TypeScript project for each area the files belong to, so it belongs at a meaningful checkpoint rather than after every keystroke. Focused tests/watch mode are the innermost loop.

### Type-checking areas

Type-aware checks hold a whole TypeScript program in memory. To keep them runnable on small machines and CI runners, the root `tsconfig.json` is a solution that references smaller area projects under `tsconfig/`: production code and tests for the client, server, and plugins, plus build and browser-fixture tooling. Shared compiler options live in `tsconfig.base.json`.

`npm run typecheck` and `npm run lint` run one process per area, so peak memory follows the largest area rather than the whole repository. Type checking uses TypeScript 7 with two checkers per area. Linting uses Oxlint with type-aware rules, configured in `.oxlintrc.json`. Rules from Oxlint's nursery tier, such as `typescript/no-unnecessary-condition`, are experimental and can report false positives; disable such a report with an `oxlint-disable-next-line` comment that explains why.

TypeScript 7 has no programmatic API. It is installed as `@typescript/native`, and the `typescript` dependency is an alias for `@typescript/typescript6`, which provides the TypeScript 6 API to build scripts and tests. Both packages install a `tsc` executable and npm may link either, so package scripts run TypeScript 7 through `node scripts/tsc.mjs`.

Every checked file must belong to an area. When adding a source directory outside the existing ones, add it to the matching area, or add a new area and reference it from `tsconfig.json`. If one area grows much larger than the others, split it the same way.

Documentation/comment-only changes need link/path review, relevant documentation or asset tests, and `git diff --check`; they do not need a local typecheck or whole-project lint. Use [testing policy](testing.md#choose-the-smallest-useful-boundary) to choose the smallest boundary that proves the behavior.

## Development startup

`package.json` owns development startup commands and prerequisites. Run services through npm so their standard `pre<script>`, main script, and `post<script>` lifecycle steps execute in order. A failing prerequisite prevents that service from starting; post hooks are normal completion steps, not guaranteed shutdown cleanup.

- `npm run dev` clears the previous plugin-build readiness marker before starting watched sessiond, web/API, and client services. Sessiond waits for the new web-owned build.
- `npm run dev:ui` supervises web/API and client services without owning sessiond.
- Split native and Docker services use `start:sessiond` for the non-watched daemon and `dev:ui` for the UI group. If you start these manually and web is starting too, wait for the web API to be ready before starting sessiond. The marker indicates a completed build, not that no rebuild is about to start.

Existing native development service definitions continue to work but retain their shell-based grouping until reinstalled. To adopt shared supervision, run `pi-web install --dev` once from the updated checkout, including the same `--config <path>` option if the services use a custom config file. Reinstalling services interrupts active sessions and terminals. Native update/restart commands do not rewrite definitions; `pi-web doctor` identifies outdated definitions and recommends reinstalling them. Docker updates recreate them through the normal update flow.

`dev-services.mjs` supervises complete npm lifecycles, propagates failures, and stops sibling process groups. Service launchers own their runtime/build working directories. Deployment definitions select service scripts and environments; they must not repeat compiler, asset-generation, or other prerequisite commands. Add new prerequisites to the owning package lifecycle, then test their ordering and failure behavior at that boundary.

Docker's `pi-web-npm` wrapper selects the image's Node/npm for startup tooling. API/sessiond launchers restore the saved tooling PATH before spawning their runtimes with that selected Node, so user tools and terminals retain their original PATH. Browser/plugin builders keep the pinned lifecycle environment and use the `/build/pi-web` source mount. Docker's init forwards shutdown signals to the lifecycle process group so the Node supervisors can clean up their detached children.

## Browser surface contracts

For popup, modal, or conversation-boundary changes, run the isolated component browser suite:

```sh
npx playwright install chromium
npm run test:browser
```

On Linux, browser system libraries may also be needed; Playwright documents missing dependencies when a browser cannot launch. CI installs them with `npx playwright install --with-deps chromium`.

The npm command generates the Material file-icon matching rules before building fixtures, so a clean checkout does not depend on a prior app build or unit-test run. The suite builds an isolated component fixture into `node_modules/.cache/pi-web/browser-fixture` and starts its own Vite preview server on `127.0.0.1:8516`. It uses fake completion data and does not start or connect to a session daemon. It does not rebuild the published app or use the running development server. It covers desktop Chromium (`chromium`) and a touch/mobile Chromium profile (`touch`). Following the [testing policy](testing.md), the suite focuses on PI WEB's real-browser composition and desktop/touch modality rather than repeating the full matrix across Firefox and WebKit; add browser-specific coverage only for a known engine quirk that reproduces in CI. Use `npm run test:browser -- --project=chromium` for focused iteration. Failure traces are written under `test-results/` and can be opened with `npx playwright show-trace <trace.zip>`.

These tests prove browser painting, hit targeting, anchoring, and focus/dismissal composition; happy-dom tests remain responsible for component event wiring and state. They are a separate CI job, not part of `npm test` or `npm run verify`.

## Check ownership

| Stage | Required checks | Where they run |
| --- | --- | --- |
| Local iteration | Focused tests, optionally in watch mode | Developer/agent workspace |
| Local completion | Relevant tests; scoped Oxlint and cached typecheck for TypeScript changes; diff/link checks as applicable | Developer/agent workspace |
| Commit | `git diff --cached --check` only, through the pre-commit hook | Local workspace after `npm install`/`npm ci` configures `.githooks` |
| Pull request | Linux: full ordinary suite, static checks, build, artifact checks, and browser contracts. Windows: `npm run test:windows` | GitHub Actions CI |
| Merge/push to `main` | Same CI checks; installed-package and runtime smoke checks on Linux | GitHub Actions CI |
| Manual CI run | Same CI checks; installed-package and runtime smoke checks on Linux | GitHub Actions `workflow_dispatch`, selected ref |
| Package publication | Full verification, build, artifact checks, installed-package smoke, then publish | GitHub Actions publish workflow, Linux |

Pre-commit checks only the staged diff for whitespace errors and introduced conflict markers. It starts no npm/Node process and runs no typecheck, lint, Knip, tests, or build. Agents choose and run the scoped completion checks explicitly, then commit without repeating them. A successful commit proves hygiene only; CI independently checks the code.

`npm run verify` runs uncached typechecking, whole-project Oxlint, Knip unused-code analysis, and the ordinary test suite. Run it locally when a change's affected surface cannot be bounded, validation configuration changes, or a user explicitly requests full verification. A shared helper with identifiable consumers can still use related tests; a final handoff alone is not a reason to rerun every check. CI provides the mandatory broad PR/merge gate.

CI runs these independent jobs in parallel:

- `Static checks`: typecheck, lint, and Knip on Linux.
- `Tests (ubuntu-latest)`: the full ordinary suite.
- `Tests (windows-latest)`: `npm run test:windows`, the explicit native-boundary subset in `vitest.windows.config.ts`.
- `Package and runtime contracts (Linux)`: build, then artifact checks and main/manual installed-package smoke checks.
- `Browser surface contracts`: the isolated browser suite on Linux.

The Windows subset repeats real filesystem/path handling, process startup, module loading, and local transports. For real Windows service registration, control, recovery, and removal, run the CI workflow on your branch. Only a GitHub-hosted Windows runner may opt in with `PI_WEB_TEST_WINDOWS_SCM=1`. The test removes its temporary account and both services. Windows can keep the deleted account’s profile loaded, so the disposable VM owns the profile cleanup. Linux also runs the portable cases through the full suite; the second run protects host OS differences. Pure logic, mocked OS/service behavior, DOM tests, and static artifact contracts run only on Linux. Add tests to the Windows subset when their real OS interaction adds coverage, not just because they mention Windows.

This overlaps static analysis with tests and keeps smoke checks from waiting for the full suite. Build still precedes checks that consume its output. Branch rules requiring individual checks must use the names above instead of the former `Verify and package (...)` checks.

Report the exact commands and scope actually verified. A focused test run is not a full-suite pass, and local results do not replace checking the CI result.

## Locked runtime release gate

The npm publication workflow builds the locked installer metadata from the release commit's `package-lock.json`. The normal npm install still reads `package.json` and resolves dependencies as usual. The locked install uses only the runtime portion of the lock; development-only dependencies and the separately installed Pi SDK are outside this gate.

Every direct or transitive package version in that runtime tree must have been published on npm at least five days before verification. The gate checks npm publication time and matches the registry tarball and integrity to the repository lock. Run `node scripts/build-locked-runtime.mjs` after `npm run build` to check a candidate. If the check reports a young version, wait until the listed UTC time or use and retest an older eligible version.

For an urgent security fix, add an entry with `name` (the real npm name, not an alias), exact `version`, and `reason` (include the advisory and why waiting would expose users) to [`scripts/locked-runtime-security-exceptions.json`](../scripts/locked-runtime-security-exceptions.json). Review the exception with the dependency change. The release log lists exceptions actually used, and a waiver cannot bypass missing or mismatched registry metadata. Remove the entry when the version clears the cooldown.

## Scoped delivery checks

For changes to emitted declarations, public exports, package contents, plugin bundles, or deployment-relative URLs, run:

```sh
npm run build
npm run check:artifacts
```

`check:artifacts` consumes the current `dist` output; it does not build or refresh it. Build first after changing source or packaging inputs. Artifact checks cover emitted public declarations, package contents, deployment-relative client URLs, and plugin bundle contracts such as self-containment and size limits. They are separate from `npm test` and `npm run verify`.

Ordinary application-logic changes can use focused local tests without building the package. PR/main CI still builds and checks artifacts for every change, so local scoping does not remove the delivery safety net.

## Installed-package smoke: what it buys

```sh
npm run build
npm run smoke:package-install
```

Unlike ordinary tests or artifact inspection, the smoke test packs the existing build, installs the tarball with npm 12 into isolated temporary directories, and exercises the installed package. It checks installed dependency resolution and runtime behavior without source aliases. Some fixture tooling still comes from the checkout: TypeScript, Node typings, and the Pi resource loader. It is not a wholly independently provisioned consumer.

| Installed boundary | Protection |
| --- | --- |
| Shared Pi runtime | Independently installed Pi versions supply the SDK to fresh PI WEB CLI processes and server module checks. Isolated session daemons start, report the selected Pi version, and stop cleanly. PI WEB does not provision its own SDK. |
| Standalone server TypeBox | Native Node creates/validates schemas through the declared `pi-web-typebox` alias and imports the built server tools without Pi's module mapping or Vitest transforms. |
| Pi-managed install | A separate `--legacy-peer-deps` installation omits automatic SDK peers and uses the selected existing Pi installation to load the CLI and server tool modules. |
| Pi extension loading | The real Pi resource loader loads the installed `/pi-web` extension in both install layouts, registers its command, and reports no dependency warnings. |
| Public plugin API | Strict browser/server consumer and example compilations resolve installed public entries under NodeNext and Bundler; unsupported deep imports are rejected. |
| Native terminal | The installed stable `node-pty` and terminal service execute a real shell command, capture its output, and exit successfully. |

This catches missing packaged files, bad exports, undeclared or incorrectly resolved dependencies, peer-install-policy differences, resource-loader incompatibility, and native PTY/install-script failures that can pass in a development checkout. It does not replace application tests, install user services, verify full HTTP/WebSocket interactions or host admission, exercise browser rendering/live model calls, or test every supported machine/platform.

Its cost comes largely from downloading/installing npm and runtime dependencies into a fresh temporary cache, unpacking two install layouts, and strict consumer/example compilations. It requires registry access and a POSIX shell. Prefixes, caches, and fixture agent directories are temporary and cleaned up afterward; npm subprocesses get a temporary home. The harness and PTY still inherit the process environment and run with the user's permissions, so this is test isolation rather than a security sandbox. It does not install into the user's global prefix or restart the live session daemon.

### When to run it locally

Run it before merging a change to an installed-package boundary, or to reproduce a smoke failure. Examples include:

- Runtime dependencies, Pi SDK peers, TypeBox resolution, or npm/Pi install policy.
- `package.json` exports/files/bin contracts, packaging/build scripts, or public plugin API resolution.
- Shipped extension loading, built-in extension factories, native `node-pty`/terminal-service integration.
- The smoke script or its fixtures.

For a related change, the smoke command consumes the preceding build; rebuild after changing source or packaging inputs. Routine UI, route, application-logic, documentation, or unrelated test work does not require this command locally.

CI runs it after merges/pushes to `main` and on manual runs, on Linux only. Ordinary PR CI skips it; packaging-sensitive PRs should run it locally before merge or use a manual CI run for their branch. The publication workflow always runs it before publishing. This trades an installed-package check on every PR for a post-merge gate plus a final publication gate, while keeping the normal PR build/artifact checks.

The implementation lives in [`scripts/smoke-package-install.mjs`](../scripts/smoke-package-install.mjs) and [`scripts/plugin-api-package-smoke.mjs`](../scripts/plugin-api-package-smoke.mjs).

### Locked install smoke

On Linux, after the build, run `npm run smoke:package-install -- --locked`. This uses the shell installer and a temporary copy of the packed artifact with the projected runtime lock, without requiring the release cooldown to have elapsed. It installs and upgrades PI WEB with both an independently installed global npm Pi and a Pi from the official managed installer. It runs real shell commands through the installed PTY service, confirms a failed update leaves the original release active, checks that a successful update leaves the running daemon on its original release, and exercises rollback. It does not install or restart native user services.

The npm publication workflow runs the locked smoke against the exact tarball it will publish (`PI_WEB_SMOKE_TARBALL` with `--locked-release`). This mode requires the embedded release metadata rather than generating it. The release cooldown check still runs before packing.

## Bun runtime delivery check

After building, run `npm run smoke:bun-install` with Bun 1.4.3 or newer on PATH (or set `BUN_EXECUTABLE` to its absolute path). The check packs a disposable payload copy, installs PI WEB and a separate fixture Pi with Bun, then verifies CLI selection, SDK session/extension loading, both services, HTTP, a real PTY over the paired WebSocket channel, size-specific rejection of valid oversized open/data envelopes on both direct and proxied paths, and clean exit after SIGTERM with a live shell. It also restarts the disposable daemon in recovery safe start to verify that Terminal status changes from active to disabled even though the runtime prerequisites are unchanged. It does not call a model or install user services. State, package-manager caches and prefixes are temporary; application children have no Node/npm on PATH. A machine may still have Node at the launcher's fixed discovery paths, so that test explicitly selects Bun.

Use `PI_WEB_SMOKE_WEB_RUNTIME=node` or `PI_WEB_SMOKE_SESSIOND_RUNTIME=node` to check mixed-runtime deployments. The default daemon transport is a Unix socket; set `PI_WEB_SMOKE_DAEMON_TRANSPORT=tcp` to cover TCP instead. For a genuine Bun-only check, run the script with Bun inside a disposable Linux container that has Bash, git and coreutils but no Node engine, mounting this checkout and its existing dependencies read-only. Set `PI_WEB_SMOKE_PREFERENCE=auto PI_WEB_SMOKE_NODE_ABSENT=1`; this additionally asserts that forced Node selection fails. The main/manual Linux CI gate runs this container check and both mixed-runtime cells. `PI_WEB_SMOKE_TARBALL` can supply an already-built tarball instead of packing the checkout.

Node's receiver can enforce channel payload limits during assembly. Bun's native transport does not expose that control, so shared decoders apply the same application limits after message delivery. Keep the real Bun oversized-frame and teardown regressions; they protect PI WEB's protocol behavior without depending on Bun's private buffer sizes or constructor names.

### Terminal composition and diagnostics

`ptyProvider.ts` defines the behavior consumed by `TerminalService`; `ptyComposition.ts` selects the implementation at activation. Keep runtime choices there rather than in terminal operations. Preflight checks whether the selected runtime's provider prerequisites are available, without activating plugins. Once sessiond is running, `/terminal-status` reports the activated plugin's lifecycle and its own health verdict, including deliberate recovery disablement. Neither check promises that every future operation will succeed; operation failures belong to the owning adapter/service and should be fixed there when discovered.

## Shared Pi runtime

PI WEB reuses the user's existing Pi installation. The `/pi-web` extension gets that installation through Pi's public `getPackageDir()` API and passes it to the CLI as `PI_WEB_PI_PACKAGE_DIR`. Native service definitions retain that selection. Without an explicit selection, ordinary npm SDK resolution takes precedence; if no peer is locally resolvable, standalone commands can find an existing npm-installed `pi` executable on `PATH`. An invalid explicit selection is an error, not permission to silently select a different Pi or install one.

Pi's managed installer (`https://pi.dev/install.sh`) uses a different layout. Its `pi` command is a shell script at `<agent dir>/bin/pi`. It runs the release named in `<agent dir>/install/current-version`, from `install/releases/<version>/node_modules/@earendil-works/pi-coding-agent`. PI WEB depends on that installer layout, which Pi does not document as a public interface, and follows it with only the checks needed to build a safe path:

- A `pi` script on `PATH` with an `install/current-version` beside its directory selects the release named there. Without that file, it is an unsupported `pi` as before. An empty version, a version that is not a single directory name, or a missing release fails with an error naming the file and the expected SDK path.
- `PI_WEB_PI_PACKAGE_DIR` may name the managed install root (`<agent dir>/install`). Each start then reads `current-version`, like Pi's own launcher.
- `getPackageDir()` in managed Pi returns one release, and `pi update` deletes old releases. When a service definition would keep a release path whose install root has `current-version`, it keeps the install root instead. Before changing config or services, `pi-web install` runs the same selection a service start will run with the kept value, fails on any error, and prints the value and the Pi it currently selects.
- A kept release path that no longer exists is not replaced with the current release. The error names the release and the install root to use instead.

Standalone application code imports SDK values through `src/piSdk.ts` and AI helpers through `src/piAi.ts`. Their shared loader, `src/piRuntime.ts`, resolves the selected installation's public package exports using `import-meta-resolve`. It does not register a Node loader hook, rewrite other modules' imports, or assume private SDK file paths. Pi's own dependencies and extension loader retain their ordinary resolution and module identity. Keep runtime imports behind this boundary; canonical type-only imports are safe because they disappear from emitted JavaScript. The canonical SDK peers are optional with `"*"` ranges, and there is no runtime version gate. Development dependencies support the checkout's tests and typechecking rather than provisioning a published runtime.

### Pi support policy

PI WEB supports only the latest Pi minor line it was tested with. The floor of the `@earendil-works/pi-coding-agent` development dependency range in `package.json` is the single source of truth for the supported minimum. If the tests need a specific Pi patch, raise the floor to that patch, for example from `^1.6.0` to `^1.6.3`. A maintainer evaluates a new Pi major version before PI WEB adopts it.

The policy is advisory and keeps the peer and runtime decisions above: peers stay `"*"` and nothing is blocked. `package.json`, including its development dependencies, ships in the published package; `src/shared/piSupport.ts` reads the floor from it at runtime. When the Pi loaded by the session daemon, or by the web process if the daemon is unavailable, is older than the floor, the status response adds a `pi-unsupported` warning that the Updates panel shows. On Linux and macOS global npm and Pi-package installs with `pi` on `PATH`, the status also offers `commands.updatePi` (`pi update`); Docker images and local checkouts get their Pi from the image or the checkout's dependencies, so they do not. `pi-web doctor` reports the same check as a warning without failing. Newer and unrecognized Pi versions produce no warning. Keep the range a single comparator such as `^1.6.0`; a compound range has no floor and would silently disable the warning, which `src/shared/piSupport.test.ts` guards against.

Upgrading or downgrading Pi in place takes effect when services restart. If Pi moves to another path, reinstall the PI WEB service definitions from that Pi instance. The startup environment selects an installation, not a frozen copy of its version.

## Server-only TypeBox

`pi-web-typebox` is an npm alias for the ordinary `typebox` package, pinned to the server's existing version. It is not a fork or vendored copy.

PI WEB has two execution environments: its `/pi-web` extension runs inside Pi, while its CLI and session daemon run independently. Pi supplies TypeBox to extensions through its module mapping, but that mapping is not available to a standalone Node process. Depending on Pi's private TypeBox files or npm hoisting would make server resolution depend on the installation layout. Making TypeBox peer-only is also insufficient: Pi-managed installs suppress automatic peer installation.

Pi warns when an extension package lists `typebox` in `dependencies`, even if only its standalone server imports it ([#277](https://github.com/jmfederico/pi-web/issues/277)). The server-only alias retains an explicit runtime dependency without triggering that extension diagnostic. Server tool schemas and their tests import `pi-web-typebox`; code under `extensions/` must not import this alias or the server tools. Extensions that need TypeBox should use Pi's host-provided `typebox` instead.

The installed-package smoke checks native Node schema creation/validation and imports all three built server tool modules against the selected existing Pi installation. It also installs the tarball with Pi's `--legacy-peer-deps` policy. Both installations load `/pi-web` through the real Pi resource loader with no dependency warning; neither requires PI WEB to install another SDK.

Revisit the alias if Pi introduces a supported way to distinguish standalone runtime dependencies from extension dependencies. Until then, keep the explicit server dependency and preserve these installation checks rather than moving it to peers or relying on an undeclared transitive dependency.
