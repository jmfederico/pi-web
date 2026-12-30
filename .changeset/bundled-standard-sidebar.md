---
"@jmfederico/pi-web": patch
---

Ship Standard as a bundled sidebar plugin, enabled by default. Saved sidebar choices continue to work, and you can switch between Standard and Project Tree without changing your current project or session.

Custom themes: replace the old `:host(project-list)`, `:host(workspace-list)`, and `:host(session-list)` scopes with `[data-ui-context="projects"]`, `[data-ui-context="workspaces"]`, and `[data-ui-context="sessions"]`. Style `.ui-nav-row-menu` separately in the app, using its `project-actions`, `workspace-actions`, or `session-actions` context. Popup lookup across shadow roots uses the trigger's `ariaControlsElements` instead of a same-root string ID. See the [theme styling contract](https://github.com/jmfederico/pi-web/blob/main/docs/theme-styling-contract.md#sidebar-navigation-rows) for examples.
