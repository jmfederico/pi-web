import type { FilePreviewRequest } from "../../../plugin-api";
import type { RegisteredContentRenderer } from "./contentRenderers";
import { filePreviewScope, type RegisteredFilePreviewer } from "./filePreviewers";
import type { createContentRenderingService } from "../formatting/contentRendering";
import type { WorkspacePluginBinding } from "./types";

function textRequest(request: FilePreviewRequest) {
  return { machineId: request.machineId, text: request.file.content, filePath: request.file.path,
    truncated: request.file.truncated,
    ...(request.file.language === undefined ? {} : { language: request.file.language }) };
}

/** Request IDs identify the file. Only a host-issued file source also carries authority. */
function requestScope({ machineId, projectId, workspaceId, target }: FilePreviewRequest) {
  return { target: target ?? { machineId, projectId, workspaceId }, metadataOnly: true };
}

/** Reuse the text-rendering host, including its guards and chat-compatible API. */
export function textFilePreviewer(renderer: RegisteredContentRenderer, contentRendering: ReturnType<typeof createContentRenderingService>,
  binding: WorkspacePluginBinding, lifetime: AbortSignal): RegisteredFilePreviewer {
  return Object.freeze({
    id: renderer.id, pluginId: renderer.pluginId,
    get title() { return renderer.title ?? renderer.label; },
    renderMode: renderer.renderMode ?? "manual", binding, lifetime,
    ...(renderer.machineId === undefined ? {} : { machineId: renderer.machineId }),
    ...(renderer.sourcePluginId === undefined ? {} : { sourcePluginId: renderer.sourcePluginId }),
    supports: (request: Readonly<FilePreviewRequest>) => !lifetime.aborted && !request.file.binary
      && request.file.mediaType === undefined
      && contentRendering.supportsRenderer(renderer.id, textRequest(request), requestScope(request)),
    render: (input) => {
      const scope = filePreviewScope(input, input.files);
      const preview = contentRendering.renderText({ ...textRequest(input), controls: "external",
        rendererId: renderer.id, allowManualPreview: true }, scope === undefined ? requestScope(input) : { ...scope, target: requestScope(input).target });
      if (preview === undefined) throw new Error(`Text renderer ${renderer.id} is unavailable`);
      return preview;
    },
  } satisfies RegisteredFilePreviewer);
}
