---
"@jmfederico/pi-web": patch
---

Ship Standard as a bundled sidebar plugin, enabled by default. Saved sidebar choices continue to work, and you can switch between Standard and Project Tree without changing your current project or session.

If the required Terminal browser plugin fails to load or start, sidebar navigation for projects, workspaces, and sessions is unavailable on the affected machine. Settings and the machine switcher remain available. Fix Terminal and reload the browser to restore sidebar navigation.

Custom themes: replace the old `:host(project-list)`, `:host(workspace-list)`, and `:host(session-list)` scopes with `[data-ui-context="projects"]`, `[data-ui-context="workspaces"]`, and `[data-ui-context="sessions"]`. Style `.ui-nav-row-menu` separately in the app, using its `project-actions`, `workspace-actions`, or `session-actions` context. Popup lookup across shadow roots uses the trigger's `ariaControlsElements` instead of a same-root string ID. See the [theme styling contract](https://github.com/jmfederico/pi-web/blob/main/docs/theme-styling-contract.md#sidebar-navigation-rows) for examples.
