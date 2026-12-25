import type { SessionUiMetadata } from "@jmfederico/pi-web/plugin-api";

export const relayPanelId = "workspace.relays";
export const relayQueryKey = "relay";
export const relayNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const namespace = "@jmfederico/pi-relays-beta";
const prepareMetadata = "pi-web:session-ui-metadata-draft:v1";

interface MetadataDraft { type: "custom"; customType: string; data: unknown }

export function relayMetadataDraft(events: { emit(channel: string, data: unknown): void }, sessionId: string, name: string | null): MetadataDraft | undefined {
  let draft: MetadataDraft | undefined;
  events.emit(prepareMetadata, {
    namespace, value: name === null ? null : { version: 1, sessionId, name },
    accept: (snapshot: MetadataDraft) => { draft = snapshot; },
  });
  return draft;
}

export function relayNameFromSession(session: { id: string; metadata?: SessionUiMetadata }): string | undefined {
  const relay = session.metadata?.[namespace];
  const name = relay?.["name"];
  // Forks can inherit historical entries, but the packet remains with its owning session.
  return relay?.["version"] === 1 && relay["sessionId"] === session.id && typeof name === "string" && relayNamePattern.test(name) ? name : undefined;
}
