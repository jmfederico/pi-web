# Dependency holds

This file lists npm dependencies that are deliberately left on an older version. The automated dependency update skips a held dependency until a version newer than the one tried here is published, unless the entry says to keep it.

When a hold is resolved, remove its entry in the same change that upgrades the dependency.

| Dependency | Current | Tried | Status | Reason |
| --- | --- | --- | --- | --- |
| `typescript` | `npm:@typescript/typescript6@^6.0.2` | — | Keep until TypeScript 7 provides a stable programmatic API | Build scripts and tests use the TypeScript 6 API, which TypeScript 7.0 does not provide. TypeScript 7 is installed separately as `@typescript/native` and runs type checking and builds through `scripts/tsc.mjs`. |
| `typebox` (devDependency) | `1.3.27` | — | Keep in step with Pi | Matches the exact `typebox` version that `@earendil-works/pi-coding-agent` depends on, which is the TypeBox Pi provides to extensions. Change it only together with Pi. The server-only `pi-web-typebox` alias is not covered by this entry. |
| `@jmfederico/pi-web` (workspace-provider example) | `^1.202609.1` | — | Keep at the example's documented compatibility floor | `1.202609.1` is the first release with the plugin API used by this example. The range already accepts newer 1.x releases, and the installed-package smoke check enforces this floor. |
| `ws` | `8.23.0` (lockfile) | `8.23.1` | Retry on a newer release | Fastify's injected WebSocket handshakes returned HTTP 400 in the session route, session proxy, and plugin backend channel proxy tests. All three suites passed with `ws` restored to `8.23.0` and the other updates left in place. |
| `dompurify` | `3.5.0` | `3.5.1` | Retry on a newer release | DOMPurify 3.5.1 types `sanitize()` with `RETURN_DOM_FRAGMENT` as `DocumentFragment` or null. The Mermaid renderer reads `firstElementChild` on that result, so plugin typechecking fails. |
| `standardwebhooks` | `1.3.0` | `1.4.1` | Retry on a newer release | `1.4.1` depends on `@stablelib/ed25519` versions affected by GHSA-x3ff-w252-2g7j. |
