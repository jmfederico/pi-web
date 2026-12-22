export function relayFileLink(name: string, file: string, label: string): string {
  return `[${label}](file://./.pi-web/relays/${encodeURIComponent(name)}/${encodeURIComponent(file)})`;
}
