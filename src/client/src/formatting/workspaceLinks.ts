import type { TokenizerExtension, Tokens } from "marked";
import type { SessionRef, Workspace } from "../../../shared/apiTypes";

export interface MarkdownWorkspaceContext {
  machineId: string;
  projectId: string;
  workspaceId: string;
  root: string;
}

/** Do not borrow a newly selected workspace while the old session is still rendered. */
export function markdownWorkspaceContext(machineId: string, workspace: Workspace | undefined, session: SessionRef): MarkdownWorkspaceContext | undefined {
  if (workspace === undefined || trimTrailingSlashes(workspace.path) !== trimTrailingSlashes(session.cwd)) return undefined;
  return { machineId, projectId: workspace.projectId, workspaceId: workspace.id, root: workspace.path };
}

export interface WorkspaceFileOpenRequest extends MarkdownWorkspaceContext {
  path: string;
}

const FILE_URI_PREFIX = /^file:\/\//i;

/** Classification only: filesystem containment and symlink checks belong to the server. */
export function workspaceMarkdownFilePath(href: string, context: MarkdownWorkspaceContext): string | undefined {
  let reference = href.trim();
  const fileUri = FILE_URI_PREFIX.test(reference);
  if (fileUri) {
    reference = reference.replace(FILE_URI_PREFIX, "");
    // Hostless absolute URL or PI WEB's workspace-relative shorthand.
    if (!reference.startsWith("/") && !reference.startsWith("./")) return undefined;
  }
  if (reference === "" || /^[#?]/.test(reference) || reference.startsWith("//") || /^[a-z][a-z\d+.-]*:/i.test(reference)) return undefined;
  // Markdown destinations are URL references. Decode the path once, after removing URL suffixes.
  let path: string;
  try {
    path = decodeURIComponent(reference.split(/[?#]/, 1)[0] ?? "");
  } catch {
    return undefined;
  }
  // Reject URL paths containing control characters or platform-specific separators.
  // oxlint-disable-next-line no-control-regex -- Explicitly reject control characters in file references.
  if (path === "" || /[\\\u0000-\u001f\u007f]/.test(path)) return undefined;
  if (path.startsWith("/")) {
    let root = context.root;
    if (fileUri && /^[a-z]:[\\/]/i.test(root)) {
      root = normalizeFileUrlDrive(`/${root.replaceAll("\\", "/")}`);
      path = normalizeFileUrlDrive(path);
    }
    const prefix = `${trimTrailingSlashes(root)}/`;
    if (!path.startsWith(prefix)) return undefined;
    path = path.slice(prefix.length);
    if (path === "") return undefined;
  }
  // Never collapse traversal segments. The server also enforces containment,
  // including symlinks, for every request.
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  if (fileUri && parts.includes("..")) return undefined;
  const normalized = parts.join("/");
  // The endpoint also accepts configured external roots; chat links must send
  // workspace-relative paths, never a home-relative or drive-absolute request.
  return normalized === "" || /^(?:~(?:\/|$)|[a-z]:)/i.test(normalized) ? undefined : normalized;
}

/** Bare file URLs in chat prose use the same path policy as Markdown destinations. */
export function workspaceFileAutolinks(workspace: MarkdownWorkspaceContext): TokenizerExtension {
  return {
    name: "pi-web-workspace-file-autolink",
    level: "inline",
    start(source) { return source.search(/file:\/\//i); },
    tokenizer(source, tokens) {
      if (this.lexer.state.inLink || this.lexer.state.inRawBlock) return undefined;
      const previous = tokens.at(-1)?.raw;
      if (previous !== undefined && !/[\s([{<>"']$/.test(previous)) return undefined;
      // Spaces and punctuation used as delimiters can be percent-encoded in filenames.
      const raw = /^file:\/\/[^\s<>()[\]{}"'`]+/i.exec(source)?.[0].replace(/[.,;:!?]+$/, "");
      if (raw === undefined || workspaceMarkdownFilePath(raw, workspace) === undefined) return undefined;
      const link: Tokens.Link = {
        type: "link", raw, href: raw, text: raw, autolink: true,
        tokens: [{ type: "text", raw, text: raw }],
      };
      return link;
    },
  };
}

function normalizeFileUrlDrive(path: string): string {
  return path.replace(/^\/[a-z]:/i, (drive) => drive.toUpperCase());
}

function trimTrailingSlashes(path: string): string {
  return path.replace(/\/+$/, "");
}
