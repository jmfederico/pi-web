import type {
  ContentRendererContributionV6, FilePreviewerContribution, FilePreviewerContributionV6,
  MarkdownExtensionContribution, PluginCallbackTarget, SyntaxHighlighterContribution, FilePreviewRequest,
  SyntaxHighlighterContributionV6,
} from "../../../plugin-api";
import type { CallbackHelpersFactory } from "./callbackHelpers";
import type { HostContentRenderer } from "./contentRenderers";
import { snapshotDisplayMetadata } from "./displayMetadata";
import { filePreviewScope } from "./filePreviewers";
import type { HostMarkdownExtension } from "../formatting/markdownEngine";

function machineHelpers<Target extends PluginCallbackTarget & { readonly machineId: string }>(target: Target, helpers: ReturnType<CallbackHelpersFactory>) {
  if (helpers.machine === undefined) throw new Error("Renderer has no machine context");
  return Object.freeze({ ...helpers, target: Object.freeze(target), machine: helpers.machine });
}

// The registry validates callbacks as functions before dispatch. The version adapter
// is the boundary between those opaque callbacks and their version-specific inputs.
export function v6ContentRenderer(snapshot: HostContentRenderer, factory: CallbackHelpersFactory): HostContentRenderer {
  const supports = snapshot.supports?.bind(snapshot);
  return snapshotDisplayMetadata(snapshot, {
    ...snapshot,
    ...(supports === undefined ? {} : { supports(request, scope) {
      const target = { ...scope?.target, machineId: request.machineId };
      const helpers = machineHelpers(target, factory(target, scope?.signal, scope?.workspace));
      const expanded: Parameters<NonNullable<ContentRendererContributionV6["supports"]>>[0] = Object.freeze({ ...request, helpers });
      return supports(expanded);
    } }),
    render(input, scope) {
      const machineId = input.machineId;
      if (machineId === undefined) throw new Error("Content renderer has no machine context");
      const target = { ...scope?.target, machineId };
      const signal = scope?.signal === undefined ? input.signal : AbortSignal.any([input.signal, scope.signal]);
      const helpers = machineHelpers(target, factory(target, signal, scope?.workspace));
      const expanded: Parameters<ContentRendererContributionV6["render"]>[0] = Object.freeze({ ...input, machineId, signal: helpers.signal, helpers });
      return snapshot.render(expanded);
    },
  });
}

export function v6FilePreviewer(snapshot: FilePreviewerContribution, factory: CallbackHelpersFactory): FilePreviewerContribution {
  const supports = snapshot.supports?.bind(snapshot);
  // The host validates this v6 callback as an opaque function at registration.
  // v6 separates the preview source from host-bound helpers, so inputs are not interchangeable.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const render = snapshot.render.bind(snapshot) as unknown as FilePreviewerContributionV6["render"];
  const targetFor = ({ machineId, projectId, workspaceId }: FilePreviewRequest) => ({ machineId, projectId, workspaceId });
  return snapshotDisplayMetadata(snapshot, {
    ...snapshot,
    ...(supports === undefined ? {} : { supports(request) {
      const target = targetFor(request);
      const expanded: Parameters<NonNullable<FilePreviewerContributionV6["supports"]>>[0] = Object.freeze({
        ...request, helpers: machineHelpers(target, factory(target, undefined, undefined, true)),
      });
      return supports(expanded);
    } }),
    render({ files, backend: _backend, ...input }) {
      const target = targetFor(input);
      const scope = filePreviewScope(input, files);
      const signal = scope?.signal === undefined ? input.signal : AbortSignal.any([input.signal, scope.signal]);
      const helpers = machineHelpers(target, factory(target, signal, scope?.workspace, scope === undefined));
      return render(Object.freeze({ ...input, previewFiles: files, signal: helpers.signal, helpers }));
    },
  });
}

export function v6SyntaxHighlighter(snapshot: SyntaxHighlighterContribution, factory: CallbackHelpersFactory, machineId: string): SyntaxHighlighterContribution {
  return { ...snapshot, highlight(input) {
    const target = { machineId };
    const helpers = machineHelpers(target, factory(target, input.signal));
    const expanded: Parameters<SyntaxHighlighterContributionV6["highlight"]>[0] = Object.freeze({ ...input, signal: helpers.signal, helpers });
    return snapshot.highlight(expanded);
  } };
}

export function v6MarkdownExtension(snapshot: HostMarkdownExtension, factory: CallbackHelpersFactory, machineId: string): MarkdownExtensionContribution {
  const target = { machineId };
  const helpers = machineHelpers(target, factory(target));
  const context = Object.freeze({ helpers });
  return {
    ...snapshot,
    start: (source) => helpers.signal.aborted ? undefined : snapshot.start(source, context),
    tokenize: (source) => helpers.signal.aborted ? undefined : snapshot.tokenize(source, context),
    render: (token) => snapshot.render(token, context),
  };
}
