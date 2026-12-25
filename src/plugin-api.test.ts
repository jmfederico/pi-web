import { describe, expectTypeOf, it } from "vitest";
import type {
  FilePreviewRequest,
  FilePreviewerInput,
  FilePreviewRenderRequest,
  FilePreviewerContribution,
  FilePreviewingCapability,
  PluginContributionsV5,
  DeleteWorkspaceDirectoryOptions,
  DeleteWorkspaceFileResponse,
  FileContentResponse,
  FileTreeResponse,
  MoveWorkspaceDirectoryResponse,
  MoveWorkspaceFileOptions,
  MoveWorkspaceFileResponse,
  PiWebPlugin,
  PluginActivationContext,
  PluginActivationResult,
  PluginCapability,
  PluginCapabilityProvision,
  PluginCapabilityResolver,
  PluginContributions,
  PluginStartContext,
  PluginSelectedSession,
  PluginSelectionSnapshot,
  PluginRuntimeState,
  PluginNavigate,
  PluginNavigationDestination,
  PluginNavigationPatchDestination,
  PluginNavigationOptions,
  QualifiedContributionId,
  PluginRuntimeContext,
  ApplicationPanelContext,
  ApplicationPanelContribution,
  MessageActionContext,
  DisplayedMessageActionContext,
  SessionLabelContext,
  SessionLabelContribution,
  SessionLabelItem,
  SidebarPanelContext,
  SidebarPanelContribution,
  ContributionQueryValue,
  Workspace,
  PluginPeerChannel,
  PluginPeerChannelOptions,
  PluginPeerRequestOptions,
  PluginPeer,
  WorkspaceContext,
  WorkspaceFiles,
  WorkspaceFilesCapabilityV1,
  WorkspaceFilesContextValue,
  WorkspaceInvalidation,
  WorkspacePanelContext,
  WorkspacePanelContribution,
  WorkspacePanelFiles,
  WorkspacePanelNavigationV1,
  WorkspaceProviderCapabilities,
  WorkspaceProviderMetadata,
  WorkspaceRemovalPresentation,
  WriteWorkspaceFileOptions,
  WriteWorkspaceFileResponse,
} from "@jmfederico/pi-web/plugin-api";
import type {
  ApplicationPanelContext as InternalApplicationPanelContext,
  PluginRuntimeContext as InternalPluginRuntimeContext,
  PluginContributions as InternalPluginContributions,
  SessionLabelContext as InternalSessionLabelContext,
  WorkspacePanelContext as InternalWorkspacePanelContext,
} from "./client/src/plugins/types";

type IfEqual<Left, Right, Then, Else = never> =
  (<Value>(value: Value) => Value extends Left ? 1 : 2) extends
  (<Value>(value: Value) => Value extends Right ? 1 : 2) ? Then : Else;

type ReadonlyKeys<Value> = {
  [Key in keyof Value]-?: IfEqual<
    { [Property in Key]: Value[Property] },
    { -readonly [Property in Key]: Value[Property] },
    never,
    Key
  >;
}[keyof Value];

type WritableKeys<Value> = Exclude<keyof Value, ReadonlyKeys<Value>>;
type IsOptional<Value, Key extends keyof Value> = Pick<Value, Key> extends Required<Pick<Value, Key>> ? false : true;

it("exports the browser v5 generic file preview contract", () => {
  expectTypeOf<PluginContributionsV5["filePreviewers"]>().toEqualTypeOf<FilePreviewerContribution[] | undefined>();
  expectTypeOf<FilePreviewRequest["file"]>().toEqualTypeOf<Readonly<FileContentResponse>>();
  expectTypeOf<FilePreviewerInput["files"]>().toEqualTypeOf<WorkspaceFilesContextValue>();
  expectTypeOf<FilePreviewerInput["signal"]>().toEqualTypeOf<AbortSignal>();
  expectTypeOf<FilePreviewRenderRequest>().toExtend<FilePreviewRequest>();
  expectTypeOf<FilePreviewingCapability["renderPreview"]>().parameter(0).toEqualTypeOf<FilePreviewRenderRequest>();
  expectTypeOf<Extract<keyof PluginContributions, "filePreviewers">>().toEqualTypeOf<never>();
});

interface ExistingV2WorkspaceFiles {
  readFile(path: string): Promise<FileContentResponse>;
  listFiles(path: string): Promise<FileTreeResponse>;
  writeFile(path: string, content: string | Uint8Array, options?: WriteWorkspaceFileOptions): Promise<WriteWorkspaceFileResponse>;
  deleteFile(path: string): Promise<DeleteWorkspaceFileResponse>;
  moveFile(fromPath: string, toPath: string, options?: MoveWorkspaceFileOptions): Promise<MoveWorkspaceFileResponse>;
}

// These declarations intentionally exercise the source patterns used by v2
// adapters and test fakes. A union alias here produces TS2312/TS2422.
interface ExtendedWorkspaceFiles extends WorkspaceFiles { readonly adapterName?: string; }
interface ExtendedWorkspacePanelFiles extends WorkspacePanelFiles { readonly panelName?: string; }
declare class ImplementedWorkspaceFiles implements WorkspaceFiles {
  readFile: WorkspaceFiles["readFile"];
  listFiles: WorkspaceFiles["listFiles"];
  writeFile: WorkspaceFiles["writeFile"];
  deleteFile: WorkspaceFiles["deleteFile"];
  moveFile: WorkspaceFiles["moveFile"];
}
declare class ImplementedWorkspacePanelFiles implements WorkspacePanelFiles {
  readFile: WorkspacePanelFiles["readFile"];
  listFiles: WorkspacePanelFiles["listFiles"];
  writeFile: WorkspacePanelFiles["writeFile"];
  deleteFile: WorkspacePanelFiles["deleteFile"];
  moveFile: WorkspacePanelFiles["moveFile"];
}

describe("public browser plugin API", () => {
  it("exposes a minimal selected-session snapshot", () => {
    expectTypeOf<PluginRuntimeState["selectedSession"]>().toEqualTypeOf<PluginSelectedSession | undefined>();
    expectTypeOf<keyof PluginSelectedSession>().toEqualTypeOf<"id" | "cwd" | "name" | "metadata" | "archived" | "pending">();
  });

  it("exposes row labels with a public session snapshot and tool-scoped destination queries", () => {
    expectTypeOf<PluginContributions["sessionLabels"]>().toEqualTypeOf<SessionLabelContribution[] | undefined>();
    expectTypeOf<SessionLabelContext["session"]>().toEqualTypeOf<Readonly<PluginSelectedSession>>();
    expectTypeOf<ReturnType<SessionLabelContribution["items"]>>().toEqualTypeOf<SessionLabelItem[]>();
    expectTypeOf<PluginNavigationDestination["query"]>().toEqualTypeOf<Readonly<Record<string, ContributionQueryValue>> | undefined>();
    expectTypeOf<PluginNavigationOptions>().toEqualTypeOf<{ mode?: "replace" | "patch"; history?: "push" | "replace" }>();
  });

  it("preserves non-null legacy destinations and separates nullable patches", () => {
    expectTypeOf<PluginNavigationDestination>().toEqualTypeOf<{
      machineId?: string;
      projectId?: string;
      workspaceId?: string;
      sessionId?: string;
      view?: "navigation" | "chat" | "workspace";
      tool?: QualifiedContributionId;
      query?: Readonly<Record<string, ContributionQueryValue>>;
    }>();
    expectTypeOf<PluginNavigationPatchDestination>().toEqualTypeOf<{
      machineId?: string | null;
      projectId?: string | null;
      workspaceId?: string | null;
      sessionId?: string | null;
      view?: "navigation" | "chat" | "workspace" | null;
      tool?: QualifiedContributionId | null;
      query?: Readonly<Record<string, ContributionQueryValue | null>>;
    }>();
    expectTypeOf<PluginNavigate>().toExtend<(destination: PluginNavigationDestination) => Promise<void>>();
  });

  it("shares the navigation overloads across public and internal contexts", () => {
    expectTypeOf<PluginRuntimeContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
    expectTypeOf<SessionLabelContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
    expectTypeOf<WorkspacePanelContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
    expectTypeOf<ApplicationPanelContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
    expectTypeOf<MessageActionContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
    expectTypeOf<DisplayedMessageActionContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
    expectTypeOf<InternalPluginRuntimeContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
    expectTypeOf<InternalSessionLabelContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
    expectTypeOf<InternalWorkspacePanelContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
    expectTypeOf<InternalApplicationPanelContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
  });

  it("shares the v5 sidebar contribution contract without adding a route or private state", () => {
    expectTypeOf<PluginContributionsV5["sidebarPanels"]>().toEqualTypeOf<SidebarPanelContribution[] | undefined>();
    expectTypeOf<InternalPluginContributions["sidebarPanels"]>().toEqualTypeOf<PluginContributionsV5["sidebarPanels"]>();
    expectTypeOf<Extract<keyof PluginContributions, "sidebarPanels">>().toEqualTypeOf<never>();
    expectTypeOf<SidebarPanelContext["navigate"]>().toEqualTypeOf<PluginNavigate>();
    expectTypeOf<SidebarPanelContext["selection"]>().toEqualTypeOf<PluginSelectionSnapshot>();
    expectTypeOf<Extract<keyof SidebarPanelContext, "state" | "navigation">>().toEqualTypeOf<never>();
  });

  it("keeps host-owned activation and workspace snapshots readonly", () => {
    expectTypeOf<keyof PluginActivationResult>().toEqualTypeOf<"contributions" | "provides" | "start" | "dispose">();
    expectTypeOf<ReadonlyKeys<PluginActivationContext>>().toEqualTypeOf<keyof PluginActivationContext>();
    expectTypeOf<ReadonlyKeys<Workspace>>().toEqualTypeOf<keyof Workspace>();
    expectTypeOf<ReadonlyKeys<WorkspaceProviderMetadata>>().toEqualTypeOf<keyof WorkspaceProviderMetadata>();
    expectTypeOf<ReadonlyKeys<WorkspaceProviderCapabilities>>().toEqualTypeOf<keyof WorkspaceProviderCapabilities>();
    expectTypeOf<keyof WorkspaceProviderCapabilities>().toEqualTypeOf<"remove">();
    expectTypeOf<ReadonlyKeys<WorkspaceRemovalPresentation>>().toEqualTypeOf<keyof WorkspaceRemovalPresentation>();
  });

  it("keeps the removal precondition internal and contribution results writable", () => {
    expectTypeOf<keyof WorkspaceRemovalPresentation>().toEqualTypeOf<"actionLabel" | "confirmation" | "localization">();
    expectTypeOf<WritableKeys<PluginActivationResult>>().toEqualTypeOf<keyof PluginActivationResult>();
    expectTypeOf<WritableKeys<PluginContributions>>().toEqualTypeOf<keyof PluginContributions>();
  });

  it("exposes the v4 dependency-ready browser lifecycle and shared capability contracts", () => {
    expectTypeOf<PiWebPlugin["apiVersion"]>().toEqualTypeOf<4 | 5 | 6>();
    expectTypeOf<PluginActivationContext["apiVersion"]>().toEqualTypeOf<4>();
    expectTypeOf<keyof PiWebPlugin>().toEqualTypeOf<"apiVersion" | "name" | "requires" | "activate">();
    expectTypeOf<keyof PluginCapability>().toEqualTypeOf<"pluginId" | "id" | "version" | "parse">();
    expectTypeOf<keyof PluginCapabilityProvision>().toEqualTypeOf<"capability" | "value">();
    expectTypeOf<keyof PluginCapabilityResolver>().toEqualTypeOf<"resolve">();
    expectTypeOf<keyof PluginStartContext>().toEqualTypeOf<"capabilities" | "signal">();
    expectTypeOf<ReadonlyKeys<PluginActivationContext>>().toEqualTypeOf<keyof PluginActivationContext>();
    expectTypeOf<ReadonlyKeys<PluginCapability>>().toEqualTypeOf<keyof PluginCapability>();
    expectTypeOf<ReadonlyKeys<PluginCapabilityProvision>>().toEqualTypeOf<keyof PluginCapabilityProvision>();
    expectTypeOf<ReadonlyKeys<PluginCapabilityResolver>>().toEqualTypeOf<keyof PluginCapabilityResolver>();
    expectTypeOf<ReadonlyKeys<PluginStartContext>>().toEqualTypeOf<keyof PluginStartContext>();
  });

  it("adds a discriminated workspace-files capability without breaking the existing v2 structural surface", () => {
    expectTypeOf<ExistingV2WorkspaceFiles>().toExtend<WorkspaceFiles>();
    expectTypeOf<ExtendedWorkspaceFiles>().toExtend<WorkspaceFiles>();
    expectTypeOf<ExtendedWorkspacePanelFiles>().toExtend<WorkspacePanelFiles>();
    expectTypeOf<ImplementedWorkspaceFiles>().toExtend<WorkspaceFiles>();
    expectTypeOf<ImplementedWorkspacePanelFiles>().toExtend<WorkspacePanelFiles>();
    expectTypeOf<Extract<WorkspaceFilesContextValue, { readonly capabilityVersion: 1 }>>()
      .toEqualTypeOf<WorkspaceFilesCapabilityV1>();
    expectTypeOf<WorkspaceFilesCapabilityV1["capabilityVersion"]>().toEqualTypeOf<1>();
    expectTypeOf<ReadonlyKeys<Pick<WorkspaceFilesCapabilityV1, "capabilityVersion" | "defaultUploadFolder" | "maxInlinePreviewBytes">>>().toEqualTypeOf<"capabilityVersion" | "defaultUploadFolder" | "maxInlinePreviewBytes">();
  });

  it("lets plugins detect directory deletion independently on versioned files contexts", () => {
    expectTypeOf<WorkspaceFilesCapabilityV1["deleteDirectory"]>().toEqualTypeOf<
      ((path: string, options?: DeleteWorkspaceDirectoryOptions) => Promise<DeleteWorkspaceFileResponse>) | undefined
    >();
    expectTypeOf<DeleteWorkspaceDirectoryOptions>().toEqualTypeOf<{ recursive?: boolean }>();
    expectTypeOf<IsOptional<WorkspaceFilesCapabilityV1, "deleteDirectory">>().toEqualTypeOf<true>();
  });

  it("lets plugins detect directory moves independently on versioned files contexts", () => {
    expectTypeOf<WorkspaceFilesCapabilityV1["moveDirectory"]>().toEqualTypeOf<
      ((fromPath: string, toPath: string) => Promise<MoveWorkspaceDirectoryResponse>) | undefined
    >();
    expectTypeOf<MoveWorkspaceDirectoryResponse>().toEqualTypeOf<{ fromPath: string; toPath: string }>();
    expectTypeOf<IsOptional<WorkspaceFilesCapabilityV1, "moveDirectory">>().toEqualTypeOf<true>();
  });

  it("exposes only package peers and models their capabilities as valid detectable combinations", () => {
    type PeerIsOptional = IsOptional<WorkspaceContext, "peer">;
    type PeerRequestIsOptional = IsOptional<PluginPeer, "request">;
    type PeerChannelIsOptional = IsOptional<PluginPeer, "openChannel">;
    type PeerRequest = NonNullable<PluginPeer["request"]>;
    type PeerChannel = NonNullable<PluginPeer["openChannel"]>;
    type PeerResource = NonNullable<PluginPeer["resourceUrl"]>;
    type ResourceOnlyIsValid = { resourceUrl: PeerResource } extends PluginPeer ? true : false;
    // oxlint-disable-next-line typescript/no-generated-empty-object-type -- Record<never, never> deliberately probes that an empty object does not satisfy the peer contract.
    type EmptyPeerIsValid = Record<never, never> extends PluginPeer ? true : false;
    type RequestOnlyIsValid = { request: PeerRequest } extends PluginPeer ? true : false;
    type ChannelOnlyIsValid = { openChannel: PeerChannel } extends PluginPeer ? true : false;
    type BothCapabilitiesAreValid = { request: PeerRequest; openChannel: PeerChannel } extends PluginPeer ? true : false;
    expectTypeOf<keyof WorkspaceContext>().toEqualTypeOf<"machine" | "workspace" | "state" | "files" | "projects" | "peer" | "host">();
    expectTypeOf<keyof PluginPeer>().toEqualTypeOf<"request" | "openChannel" | "resourceUrl">();
    expectTypeOf<ResourceOnlyIsValid>().toEqualTypeOf<true>();
    expectTypeOf<ReturnType<PeerResource>>().toEqualTypeOf<string>();
    expectTypeOf<PeerIsOptional>().toEqualTypeOf<true>();
    expectTypeOf<PeerRequestIsOptional>().toEqualTypeOf<true>();
    expectTypeOf<PeerChannelIsOptional>().toEqualTypeOf<true>();
    expectTypeOf<EmptyPeerIsValid>().toEqualTypeOf<false>();
    expectTypeOf<RequestOnlyIsValid>().toEqualTypeOf<true>();
    expectTypeOf<ChannelOnlyIsValid>().toEqualTypeOf<true>();
    expectTypeOf<BothCapabilitiesAreValid>().toEqualTypeOf<true>();
    expectTypeOf<PluginPeerRequestOptions["signal"]>().toEqualTypeOf<AbortSignal | undefined>();
    expectTypeOf<ReadonlyKeys<PluginPeerRequestOptions>>().toEqualTypeOf<"signal">();
    expectTypeOf<ReadonlyKeys<PluginPeerChannelOptions>>().toEqualTypeOf<keyof PluginPeerChannelOptions>();
    expectTypeOf<ReadonlyKeys<Pick<PluginPeerChannel, "closed">>>().toEqualTypeOf<"closed">();
  });

  it("adds optional versioned panel navigation without changing browser API v2 compatibility", () => {
    type NavigationIsOptional = IsOptional<WorkspacePanelContext, "navigation">;
    expectTypeOf<WorkspacePanelNavigationV1["version"]>().toEqualTypeOf<1>();
    expectTypeOf<ReadonlyKeys<Pick<WorkspacePanelNavigationV1, "version" | "contributionId" | "query">>>()
      .toEqualTypeOf<"version" | "contributionId" | "query">();
    expectTypeOf<NavigationIsOptional>().toEqualTypeOf<true>();
    expectTypeOf<Extract<keyof WorkspacePanelContribution, "routeAliases" | "navigationAliases">>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof ApplicationPanelContribution, "routeAliases" | "navigationAliases">>().toEqualTypeOf<never>();
  });

  it("keeps invalidation snapshots readonly and one-argument v2 callbacks assignable", () => {
    type ExistingV2InvalidationCallback = (context: WorkspacePanelContext) => void;
    expectTypeOf<ReadonlyKeys<WorkspaceInvalidation>>().toEqualTypeOf<keyof WorkspaceInvalidation>();
    expectTypeOf<ExistingV2InvalidationCallback>().toExtend<NonNullable<WorkspacePanelContribution["onInvalidate"]>>();
  });
});
