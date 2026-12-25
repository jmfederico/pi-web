const browserPluginApiVersions = [4, 5, 6] as const;

export type BrowserPluginApiVersion = typeof browserPluginApiVersions[number];

export function supportsBrowserPluginApi(value: unknown): value is BrowserPluginApiVersion {
  return browserPluginApiVersions.some((version) => version === value);
}

export function unsupportedBrowserPluginApi(owner: string, version: unknown): string {
  return `Unsupported browser plugin API version for ${owner}: ${String(version)} (expected ${browserPluginApiVersions.join(", ")})`;
}
