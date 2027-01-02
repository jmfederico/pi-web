import type { PluginCapability, SessionUiMetadata, WorkspaceProviderMetadata, WorkspaceRemovalPresentation } from "./pluginApiTypes.js";
export interface PluginCatalogProject {
    readonly id: string;
    readonly name: string;
    readonly path: string;
}
export interface PluginCatalogWorkspace {
    readonly id: string;
    readonly projectId: string;
    readonly path: string;
    readonly label: string;
    readonly isMain: boolean;
    readonly provider?: WorkspaceProviderMetadata;
    readonly removal?: WorkspaceRemovalPresentation;
}
export interface PluginSessionSnapshot {
    readonly id: string;
    readonly cwd: string;
    readonly name?: string;
    readonly metadata?: SessionUiMetadata;
    /** Parent in this workspace list. Never a transcript path. */
    readonly parentSessionId?: string;
    /** Includes parents missing from the list. Older providers may omit relationship fields. */
    readonly hasParent?: boolean;
    /** True only for verified parent-managed children, never inferred from ancestry alone. */
    readonly agentSubsession?: boolean;
    readonly archived: boolean;
    /** ISO timestamp for creation, or null when unknown. */
    readonly created: string | null;
    /** ISO timestamp for last session-file modification, matching native idle-age rules; null when unknown. */
    readonly modified: string | null;
    /** ISO archive-entry timestamp, or null when not archived or unknown. Not the archive file's modification time. */
    readonly archivedAt: string | null;
    /** True when any durable pin protects this ID from native cleanup, including retained scopes. */
    readonly pinned: boolean;
    readonly runtime: "not-hosted" | "idle" | "busy";
}
export interface PluginWorkspaceSelection {
    readonly projectId: string;
    readonly workspaceId: string;
}
export interface PluginSessionSelection extends PluginWorkspaceSelection {
    readonly sessionId: string;
}
export interface PluginCatalogReadOptions {
    readonly signal?: AbortSignal;
}
export interface PluginCatalogSessionListOptions extends PluginCatalogReadOptions {
    /** Omit for the complete list; false selects current sessions, true selects archived sessions. */
    readonly archived?: boolean;
}
export interface PluginCatalogV1 {
    readonly version: 1;
    readonly projects: {
        readonly list: (options?: PluginCatalogReadOptions) => Promise<readonly PluginCatalogProject[]>;
        readonly get: (projectId: string, options?: PluginCatalogReadOptions) => Promise<PluginCatalogProject>;
    };
    readonly workspaces: {
        readonly list: (projectId: string, options?: PluginCatalogReadOptions) => Promise<readonly PluginCatalogWorkspace[]>;
        readonly get: (selection: PluginWorkspaceSelection, options?: PluginCatalogReadOptions) => Promise<PluginCatalogWorkspace>;
    };
    readonly sessions: {
        readonly list: (selection: PluginWorkspaceSelection, options?: PluginCatalogSessionListOptions) => Promise<readonly PluginSessionSnapshot[]>;
        readonly get: (selection: PluginSessionSelection, options?: PluginCatalogReadOptions) => Promise<PluginSessionSnapshot>;
    };
}
export declare const PI_WEB_HOST_CATALOG_CAPABILITY: PluginCapability<PluginCatalogV1, 1>;
