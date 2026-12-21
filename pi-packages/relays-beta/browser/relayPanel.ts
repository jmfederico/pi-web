import type {
  FileContentResponse, MarkdownRenderingCapability, MessageDefinition, PluginActivationContextV5,
  PluginCapability, WorkspacePanelContextV5, WorkspacePanelContributionV5,
} from "@jmfederico/pi-web/plugin-api";
import { relayNamePattern, relayPanelId, relayQueryKey } from "./sessionLink.js";
import { listRelayFiles, packetNames, relaysRoot, type RelayFiles } from "./relayFiles.js";

export const markdownCapability: PluginCapability<MarkdownRenderingCapability> = {
  pluginId: "pi-web", id: "markdown-rendering", version: 1,
  parse(value) {
    if (!isMarkdownRenderer(value)) throw new Error("Markdown rendering unavailable");
    return value;
  },
};

function isMarkdownRenderer(value: unknown): value is MarkdownRenderingCapability {
  return typeof value === "object" && value !== null && "render" in value && typeof value.render === "function";
}

const messages = {
  title: { message: "Relays (beta)", description: "Read-only workspace panel for Relay packets" },
  relay: { message: "Relay", description: "Accessible name of the Relay picker" },
  file: { message: "Relay file", description: "Accessible name of the file picker" },
  status: { message: "Status", description: "Latest position saved by the Relay" },
  charter: { message: "Charter", description: "The agreed goal, finish line, and scope" },
  log: { message: "Log", description: "History of the Relay" },
  loadingFiles: { message: "Loading files…", description: "Loading files in a Relay packet" },
  noFiles: { message: "No files in this Relay.", description: "Empty Relay packet" },
  filesFailed: { message: "Could not list Relay files. Try Refresh.", description: "The Relay file listing failed" },
  filesPartial: { message: "Only part of this Relay’s file list could be loaded.", description: "An incomplete Relay packet listing" },
  binary: { message: "This file cannot be previewed as text.", description: "Preview for a binary file" },
  refresh: { message: "Refresh", description: "Reload the list and selected Relay document" },
  loading: { message: "Loading Relays…", description: "Loading the list of Relay packets" },
  reading: { message: "Loading document…", description: "Loading the selected document" },
  empty: { message: "No Relays in this workspace. Use /relay in chat to draft one.", description: "Empty Relay workspace; keep the command /relay unchanged" },
  listFailed: { message: "Could not list Relays. Try Refresh.", description: "Packet directory listing failed" },
  missingPacket: { message: "This Relay is not in this workspace.", description: "The Relay selected by a link could not be found" },
  readFailed: { message: "Could not read this document. Try Refresh.", description: "Opening the selected document failed" },
  partial: { message: "Only part of the Relay list could be loaded.", description: "The workspace file service truncated its directory listing" },
  truncated: { message: "Only part of this document could be loaded.", description: "The workspace file service truncated the document" },
} satisfies Record<string, MessageDefinition>;

interface PanelState {
  machineId: string;
  workspaceId: string;
  packets: readonly string[] | "error" | undefined;
  partial: boolean;
  requested: string | undefined;
  selected: string | undefined;
  files: RelayFiles | "missing" | "error" | undefined;
  document: string | undefined;
  contents: FileContentResponse | "error" | undefined;
  listRequest: number;
  filesRequest: number;
  readRequest: number;
}

function selectRequestedPacket(packets: readonly string[], partial: boolean, requested: string | undefined, previous?: string): string | undefined {
  if (requested !== undefined) return partial || packets.includes(requested) ? requested : undefined;
  return previous !== undefined && packets.includes(previous) ? previous : packets[0];
}

function isMissingDirectory(error: unknown): boolean {
  // Match the workspace-file API's missing path diagnostic, not transport failures.
  return error instanceof Error && error.message === "Path does not exist";
}

export function createRelayPanel({ html, svg, localization, lifetimeSignal }: PluginActivationContextV5, markdown: () => MarkdownRenderingCapability | undefined): WorkspacePanelContributionV5 {
  const localized = localization?.registerMessages("panel", messages);
  const text = (key: keyof typeof messages) => localized?.t(key, {}) ?? messages[key].message;
  let view: PanelState | undefined;

  function matches(state: PanelState, context: WorkspacePanelContextV5): boolean {
    return state.machineId === context.machine.id && state.workspaceId === context.workspace.id;
  }

  function isCurrent(state: PanelState): boolean {
    return !lifetimeSignal.aborted && view === state;
  }

  async function read(state: PanelState, context: WorkspacePanelContextV5): Promise<void> {
    const { selected, document } = state;
    if (selected === undefined || document === undefined) return;
    const request = ++state.readRequest;
    let contents: PanelState["contents"];
    try {
      contents = await context.files.readFile(`${relaysRoot}/${selected}/${document}`);
    } catch {
      contents = "error";
    }
    if (!isCurrent(state) || state.readRequest !== request) return;
    state.contents = contents;
    context.host.requestRender();
  }

  async function loadFiles(state: PanelState, context: WorkspacePanelContextV5): Promise<void> {
    const packet = state.selected;
    if (packet === undefined) return;
    const request = ++state.filesRequest;
    let files: PanelState["files"];
    try {
      files = await listRelayFiles((path) => context.files.listFiles(path, { metadata: "none" }), packet);
    } catch (error) {
      files = isMissingDirectory(error) ? "missing" : "error";
    }
    if (!isCurrent(state) || state.filesRequest !== request) return;
    state.files = files;
    if (typeof files === "string" || state.document === undefined || !files.paths.includes(state.document)) {
      state.document = typeof files === "string" ? undefined : files.paths[0];
      state.contents = undefined;
      state.readRequest++;
    }
    context.host.requestRender();
    await read(state, context);
  }

  function resetPacket(state: PanelState, packet: string | undefined): void {
    if (state.selected === packet) return;
    state.selected = packet;
    state.files = undefined;
    state.document = undefined;
    state.contents = undefined;
    state.filesRequest++;
    state.readRequest++;
  }

  async function refresh(state: PanelState, context: WorkspacePanelContextV5): Promise<void> {
    const request = ++state.listRequest;
    let packets: PanelState["packets"];
    let partial = false;
    try {
      const listing = await context.files.listFiles(relaysRoot, { metadata: "full" });
      packets = packetNames(listing);
      partial = listing.truncated;
    } catch (error) {
      packets = isMissingDirectory(error) ? [] : "error";
    }
    if (!isCurrent(state) || state.listRequest !== request) return;
    state.packets = packets;
    state.partial = partial;
    if (packets !== "error") {
      resetPacket(state, selectRequestedPacket(packets, partial, state.requested, state.selected));
    }
    context.host.requestRender();
    if (packets !== "error") await loadFiles(state, context);
  }

  function fileLabel(path: string): string {
    if (path === "status.md") return text("status");
    if (path === "charter.md") return text("charter");
    if (path === "log.md") return text("log");
    return path;
  }

  return {
    id: relayPanelId,
    get title() { return text("title"); },
    icon: svg`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
      <path d="M9 17H7a5 5 0 0 1 0-10h2m6 0h2a5 5 0 0 1 0 10h-2m-7-5h8" />
    </svg>`,
    order: 50,
    invalidationResources: ["workspace.files"],
    onInvalidate(context) {
      return view !== undefined && matches(view, context) ? refresh(view, context) : undefined;
    },
    render(context) {
      const query = context.navigation?.query[relayQueryKey];
      const requested = typeof query === "string" && relayNamePattern.test(query) ? query : undefined;
      if (view === undefined || !matches(view, context)) {
        view = { machineId: context.machine.id, workspaceId: context.workspace.id, packets: undefined,
          partial: false, requested, selected: undefined, files: undefined, document: undefined, contents: undefined, listRequest: 0, filesRequest: 0, readRequest: 0 };
        void refresh(view, context);
      } else if (view.requested !== requested) {
        view.requested = requested;
        const packets = view.packets;
        if (packets !== undefined && packets !== "error") {
          const preferred = selectRequestedPacket(packets, view.partial, requested);
          if (preferred !== view.selected) {
            resetPacket(view, preferred);
            void loadFiles(view, context);
          }
        }
      }
      const state = view;
      const { packets, contents, document, files, selected } = state;
      const options = packets !== undefined && packets !== "error" && selected !== undefined && !packets.includes(selected)
        ? [...packets, selected] : packets;
      const notice = packets === undefined ? "loading" : packets === "error" ? "listFailed"
        : requested !== undefined && (selected === undefined || files === "missing") ? "missingPacket"
        : packets.length === 0 && selected === undefined ? (state.partial ? "partial" : "empty") : undefined;
      const paths = typeof files === "object" ? files.paths : [];
      const fileNotice = files === undefined ? "loadingFiles" : typeof files === "string" ? "filesFailed"
        : paths.length === 0 && !files.partial ? "noFiles" : undefined;
      return html`
        <div class="ui-toolbar" style="padding-inline: 8px; flex-wrap: wrap">
          ${options !== undefined && options !== "error" && options.length > 0 ? html`
            <select class="ui-select" dir="auto" aria-label=${text("relay")} style="flex: 1 1 4.5rem; min-inline-size: min(100%, 4.5rem)"
              @change=${(event: Event) => {
                if (!(event.currentTarget instanceof HTMLSelectElement) || !isCurrent(state)) return;
                const packet = event.currentTarget.value;
                if (!options.includes(packet)) return;
                resetPacket(state, packet);
                context.navigation?.set(relayQueryKey, packet);
                context.host.requestRender();
                void loadFiles(state, context);
              }}>
              ${state.selected === undefined ? html`<option value="" disabled selected>${text("relay")}</option>` : null}
              ${options.map((name) => html`<option value=${name} .selected=${name === state.selected}>${name}</option>`)}
            </select>
            <select class="ui-select" dir="auto" aria-label=${text("file")} ?disabled=${paths.length === 0}
              style="flex: 1 1 4.5rem; min-inline-size: min(100%, 4.5rem)"
              @change=${(event: Event) => {
                if (!(event.currentTarget instanceof HTMLSelectElement) || !isCurrent(state)) return;
                const path = event.currentTarget.value;
                if (!paths.includes(path) || path === state.document) return;
                state.document = path;
                state.contents = undefined;
                context.host.requestRender();
                void read(state, context);
              }}>
              ${paths.length === 0 ? html`<option>${text("file")}</option>` : paths.map((path) =>
                html`<option value=${path} .selected=${path === document}>${fileLabel(path)}</option>`)}
            </select>
          ` : null}
          <button type="button" class="ui-button" @click=${() => { void refresh(state, context); }}>${text("refresh")}</button>
        </div>
        ${notice !== undefined ? html`<p role="status" style="margin: 12px; color: var(--pi-muted)">${text(notice)}</p>` : html`
          ${state.partial ? html`<p role="status" style="margin: 12px; color: var(--pi-muted)">${text("partial")}</p>` : null}
          ${typeof files === "object" && files.partial ? html`<p role="status" style="margin: 12px; color: var(--pi-muted)">${text("filesPartial")}</p>` : null}
          ${fileNotice === undefined ? null : html`<p role="status" style="margin: 12px; color: var(--pi-muted)">${text(fileNotice)}</p>`}
          ${document === undefined ? null : html`<article aria-label=${fileLabel(document)} style="box-sizing: border-box; inline-size: min(100%, 74ch); margin-inline: auto; padding: 8px 16px 16px; overflow-wrap: anywhere">
            ${contents === undefined || contents === "error" || contents.binary ? html`<p role="status">${text(contents === undefined ? "reading" : contents === "error" ? "readFailed" : "binary")}</p>` : html`
              ${contents.truncated ? html`<p role="status">${text("truncated")}</p>` : null}
              ${(/\.(md|markdown)$/iu.test(document) ? markdown()?.render({ machineId: context.machine.id, text: contents.content, truncated: contents.truncated }) : undefined) ??
                html`<pre style="white-space: pre-wrap">${contents.content}</pre>`}
            `}
          </article>`}
        `}
      `;
    },
  };
}
