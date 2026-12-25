import type { PluginHelperError, PluginHelperErrorCode } from "../../../plugin-api";

/** Public API is type-only, so plugins match `code` rather than this class. */
class HelperError extends Error implements PluginHelperError {
  override readonly name = "PluginHelperError";
  constructor(readonly code: PluginHelperErrorCode, message: string) { super(message); }
}

export function helperError(code: PluginHelperErrorCode, message: string): PluginHelperError {
  return new HelperError(code, message);
}
