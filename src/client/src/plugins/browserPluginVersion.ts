const browserPluginApiVersions = [4, 5, 6] as const;

export type BrowserPluginApiVersion = typeof browserPluginApiVersions[number];

/** Raise with every addition to the v6 contract and mark the addition `@since 6.<minor>`. */
export const BROWSER_PLUGIN_API_V6_MINOR = 0;

export function supportsBrowserPluginApi(value: unknown): value is BrowserPluginApiVersion {
  return browserPluginApiVersions.some((version) => version === value);
}

/** Explain why this host cannot run an entry's declared API version, or return undefined when it can. */
export function browserPluginApiProblem(owner: string, plugin: Readonly<Record<string, unknown>>, hostMinor = BROWSER_PLUGIN_API_V6_MINOR): string | undefined {
  const version = plugin["apiVersion"];
  if (!supportsBrowserPluginApi(version)) {
    return `Unsupported browser plugin API version for ${owner}: ${String(version)} (expected ${browserPluginApiVersions.join(", ")})`;
  }
  const minor = plugin["minApiMinor"];
  if (version !== 6 || minor === undefined) return undefined;
  if (typeof minor !== "number" || !Number.isSafeInteger(minor) || minor < 0) return `Browser plugin ${owner} minApiMinor must be a non-negative integer`;
  return minor <= hostMinor ? undefined
    : `Browser plugin ${owner} needs browser API 6.${String(minor)}, but this PI WEB provides 6.${String(hostMinor)}. Update PI WEB.`;
}
