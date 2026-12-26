import type {
  ContentRendererContributionV6, FilePreviewerContribution, FilePreviewerContributionV6, FilePreviewRequest, MarkdownExtensionContribution,
  PluginMachineTarget, SyntaxHighlighterContribution, SyntaxHighlighterContributionV6,
} from "../../../plugin-api";
import type { CallbackHelpersFactory } from "./callbackHelpers";
import type { ContentRenderScope, HostContentRenderer } from "./contentRenderers";
import { snapshotDisplayMetadata } from "./displayMetadata";
import { filePreviewScope } from "./filePreviewers";
import type { HostMarkdownExtension } from "../formatting/markdownEngine";
import { v6Callback } from "./v6Callback";

export function machineHelpers<Target extends PluginMachineTarget>(target: Target, helpers: ReturnType<CallbackHelpersFactory>) {
  if (helpers.machine === undefined) throw new Error("Plugin callback has no machine context");
  return Object.freeze({ ...helpers, target: Object.freeze({ ...target }), machine: helpers.machine });
}

export function v6ContentRenderer(snapshot: HostContentRenderer, factory: CallbackHelpersFactory): HostContentRenderer {
  const supports = snapshot.supports === undefined ? undefined
    : v6Callback<NonNullable<ContentRendererContributionV6["supports"]>>(snapshot.supports.bind(snapshot));
  const render = v6Callback<ContentRendererContributionV6["render"]>(snapshot.render.bind(snapshot));
  const helpersFor = (machineId: string, scope: ContentRenderScope | undefined, signal: AbortSignal | undefined) => {
    const target = { ...scope?.target, machineId };
    return machineHelpers(target, factory(target, signal, scope?.workspace, scope?.metadataOnly));
  };
  return snapshotDisplayMetadata(snapshot, {
    ...snapshot,
    ...(supports === undefined ? {} : { supports: ({ machineId, ...request }, scope) =>
      supports(Object.freeze({ ...request, helpers: helpersFor(machineId, scope, scope?.signal) })) }),
    render({ machineId, signal: mountSignal, ...input }, scope) {
      if (machineId === undefined) throw new Error("Content renderer has no machine context");
      const signal = scope?.signal === undefined ? mountSignal : AbortSignal.any([mountSignal, scope.signal]);
      return render(Object.freeze({ ...input, helpers: helpersFor(machineId, scope, signal) }));
    },
  });
}

export function v6FilePreviewer(snapshot: FilePreviewerContribution, factory: CallbackHelpersFactory): FilePreviewerContribution {
  const supports = snapshot.supports === undefined ? undefined
    : v6Callback<NonNullable<FilePreviewerContributionV6["supports"]>>(snapshot.supports.bind(snapshot));
  const render = v6Callback<FilePreviewerContributionV6["render"]>(snapshot.render.bind(snapshot));
  const targetFor = ({ machineId, projectId, workspaceId, target }: FilePreviewRequest) => target ?? { machineId, projectId, workspaceId };
  return snapshotDisplayMetadata(snapshot, {
    ...snapshot,
    ...(supports === undefined ? {} : { supports(request) {
      const target = targetFor(request);
      return supports(Object.freeze({ file: request.file, helpers: machineHelpers(target, factory(target, undefined, undefined, true)) }));
    } }),
    render(input) {
      const target = targetFor(input);
      const scope = filePreviewScope(input, input.files);
      const signal = scope?.signal === undefined ? input.signal : AbortSignal.any([input.signal, scope.signal]);
      return render(Object.freeze({ file: input.file, previewFiles: input.files, fail: input.fail,
        helpers: machineHelpers(target, factory(target, signal, scope?.workspace, scope === undefined)) }));
    },
  });
}

export function v6SyntaxHighlighter(snapshot: SyntaxHighlighterContribution, factory: CallbackHelpersFactory, target: PluginMachineTarget): SyntaxHighlighterContribution {
  const highlight = v6Callback<SyntaxHighlighterContributionV6["highlight"]>(snapshot.highlight.bind(snapshot));
  return { ...snapshot, highlight: ({ text, signal }) => highlight(Object.freeze({ text, helpers: machineHelpers(target, factory(target, signal, undefined, true)) })) };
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
