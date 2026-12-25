# Dependency holds

This file lists npm dependencies that are deliberately left on an older version. The automated dependency update skips a held dependency until a version newer than the one tried here is published, unless the entry says to keep it.

When a hold is resolved, remove its entry in the same change that upgrades the dependency.

| Dependency | Current | Tried | Status | Reason |
| --- | --- | --- | --- | --- |
| `typescript` | `npm:@typescript/typescript6@^6.0.2` | — | Keep until TypeScript 7 provides a stable programmatic API | Build scripts and tests use the TypeScript 6 API, which TypeScript 7.0 does not provide. TypeScript 7 is installed separately as `@typescript/native` and runs type checking and builds through `scripts/tsc.mjs`. |
| `typebox` (devDependency) | `1.3.27` | — | Keep in step with Pi | Matches the exact `typebox` version that `@earendil-works/pi-coding-agent` depends on, which is the TypeBox Pi provides to extensions. Change it only together with Pi. The server-only `pi-web-typebox` alias is not covered by this entry. |
| `@jmfederico/pi-web` (workspace-provider example) | `^1.202609.1` | — | Keep at the example's documented compatibility floor | `1.202609.1` is the first release with the plugin API used by this example. The range already accepts newer 1.x releases, and the installed-package smoke check enforces this floor. |
| `dompurify` | `3.5.0` | `3.5.1` | Retry on a newer release | DOMPurify 3.5.1 types `sanitize()` with `RETURN_DOM_FRAGMENT` as `DocumentFragment` or null. The Mermaid renderer reads `firstElementChild` on that result, so plugin typechecking fails. |
| `oxlint` | `^1.97.0` | `1.98.0` | Retry on a newer release | Oxlint 1.98.0 reports unused private methods `workspacePanelContextIsCurrent` in `PiWebApp` and `replaceSessionInList` in `sessionController`, so `npm run lint` fails. Oxlint 1.97.0 does not report them. |
| `mermaid` | `^12.4.1` | `13.0.0` | Retry on a newer release | Mermaid 13.0.0 removes `htmlLabels` from `InitializeConfig`, so plugin typechecking fails in `pi-web-plugins/mermaid/mermaid-engine.ts`. |
| `oxlint-tsgolint` | `^7.0.2009` | `7.1.2000` | Retry on a newer release | Oxlint-tsgolint 7.1.2000 reports `typescript/prefer-optional-chain` for `first === undefined \|\| !first.startsWith("worktree ")` in `pi-packages/relays-beta/worktreeDispatch.ts`, so `npm run lint` fails. Oxlint-tsgolint 7.0.2009 does not report it. |
