import type { ExtensionContext, ExtensionFactory } from "../../piSdk.js";
import type { JsonObject, JsonValue, SessionUiMetadata } from "../../shared/pluginApiTypes.js";
import { cloneBoundedPluginBackendJson } from "../../shared/pluginBackendProtocol.js";

/** Only this explicitly public entry type is projected to the browser. */
export const SESSION_UI_METADATA_CUSTOM_TYPE = "pi-web.session-ui-metadata";
export const SESSION_UI_METADATA_MAX_BYTES = 16 * 1024;
export const SESSION_UI_METADATA_DRAFT_CHANNEL = "pi-web:session-ui-metadata-draft:v1";
const NAMESPACE_PATTERN = /^[a-zA-Z0-9@][a-zA-Z0-9._:/@-]{0,127}$/u;

/** Validate and detach public metadata before any session creation or durable write. */
export function requireSessionUiMetadata(value: unknown): SessionUiMetadata {
  // Reuse the host's JSON snapshot boundary: rejects cycles, non-finite numbers,
  // non-JSON values and excessive depth, and safely copies arbitrary object keys.
  const cloned = cloneBoundedPluginBackendJson(value, "Session UI metadata", SESSION_UI_METADATA_MAX_BYTES);
  if (!isJsonObject(cloned)) throw new Error("Session UI metadata must be a namespaced object");
  const metadata: Record<string, JsonObject> = {};
  for (const [namespace, data] of Object.entries(cloned)) {
    if (!NAMESPACE_PATTERN.test(namespace)) throw new Error(`Invalid session UI metadata namespace: ${namespace}`);
    if (!isJsonObject(data)) throw new Error(`Session UI metadata namespace ${namespace} must contain an object`);
    Object.defineProperty(metadata, namespace, { value: data, enumerable: true });
  }
  return Object.freeze(metadata);
}

/** Malformed/unknown-version persisted entries never expose arbitrary custom data. */
export function sessionUiMetadataFromEntry(entry: unknown, current?: SessionUiMetadata): SessionUiMetadata | undefined {
  if (!isObject(entry) || entry["type"] !== "custom" || entry["customType"] !== SESSION_UI_METADATA_CUSTOM_TYPE) return undefined;
  const data = entry["data"];
  if (!isObject(data)) return undefined;
  try {
    if (data["version"] === 1) return requireSessionUiMetadata(data["metadata"]);
    if (data["version"] === 2 && typeof data["namespace"] === "string" && NAMESPACE_PATTERN.test(data["namespace"])) {
      return applyNamespaceUpdate(current, data["namespace"], data["value"]);
    }
    return undefined;
  } catch {
    // Corrupt session-file entries are skipped, like the other listing readers.
    return undefined;
  }
}

function applyNamespaceUpdate(current: SessionUiMetadata | undefined, namespace: string, value: unknown): SessionUiMetadata {
  const next = new Map<string, unknown>(Object.entries(current ?? {}));
  if (value === null) next.delete(namespace);
  else next.set(namespace, value);
  return requireSessionUiMetadata(Object.fromEntries(next));
}

/** Session-level state, not branch-relative: fold valid entries in commit order. */
export function readSessionUiMetadata(entries: readonly unknown[]): SessionUiMetadata | undefined {
  let metadata: SessionUiMetadata | undefined;
  for (const entry of entries) metadata = sessionUiMetadataFromEntry(entry, metadata) ?? metadata;
  return metadata;
}

/** Prepare, but do not append, an update suitable for committing alongside an extension's state. */
export const createExtensionSessionMetadata: ExtensionFactory = (pi) => {
  let context: ExtensionContext | undefined;
  pi.on("session_start", (_event, ctx) => { context = ctx; });
  pi.on("session_shutdown", () => { context = undefined; });
  pi.events.on(SESSION_UI_METADATA_DRAFT_CHANNEL, (request) => {
    if (context === undefined || !isObject(request)) return;
    const { namespace, value, accept } = request;
    if (typeof accept !== "function" || typeof namespace !== "string" || !NAMESPACE_PATTERN.test(namespace)) return;
    const current = readSessionUiMetadata(context.sessionManager.getEntries());
    const validated = applyNamespaceUpdate(current, namespace, value);
    Reflect.apply(accept, undefined, [{ type: "custom", customType: SESSION_UI_METADATA_CUSTOM_TYPE,
      data: { version: 2, namespace, value: value === null ? null : validated[namespace] } }]);
  });
};

function isJsonObject(value: JsonValue): value is JsonObject {
  return isObject(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
