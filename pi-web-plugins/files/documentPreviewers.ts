import type { MarkdownRenderingCapability, FilePreviewerContributionV6, PluginActivationContextV6, StylesheetIntegrationCapabilityV1 } from "@jmfederico/pi-web/plugin-api";
import type { FilesContent } from "./filesLocalization";

export function createDocumentPreviewers(options: {
  html: PluginActivationContextV6["html"];
  content: FilesContent;
  getMarkdownRendering: () => MarkdownRenderingCapability | undefined;
  getStylesheetIntegration: () => StylesheetIntegrationCapabilityV1 | undefined;
}): FilePreviewerContributionV6[] {
  return [
    { id: "image", mediaType: "image", binary: true, renderMode: "automatic" },
    { id: "svg", mediaType: "image", binary: false, renderMode: "manual" },
    { id: "pdf", mediaType: "pdf", renderMode: "automatic" },
    { id: "html", mediaType: "html", renderMode: "manual" },
    { id: "markdown", mediaType: "markdown", renderMode: "manual" },
  ].map(({ id, mediaType, binary, renderMode }): FilePreviewerContributionV6 => ({
    id,
    get title() { return options.content.messages.t("preview"); },
    renderMode: renderMode === "automatic" ? "automatic" : "manual",
    supports: ({ file }) => file.mediaType === mediaType && (binary === undefined || file.binary === binary),
    render: ({ file, previewFiles: files, fail, helpers: { target, signal } }) => options.html`<pi-web-files-document-preview .input=${{ ...target, target, file, files, fail, signal }} .content=${options.content} .markdownRendering=${options.getMarkdownRendering()} .stylesheetIntegration=${options.getStylesheetIntegration()}></pi-web-files-document-preview>`,
  }));
}
