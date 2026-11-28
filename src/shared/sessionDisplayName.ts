/**
 * Session display names are user-facing labels stored in the session file by Pi,
 * never identifiers. Pi accepts any non-empty trimmed string through `/name` and
 * `--name`, so PI WEB keeps that contract and only normalizes what a single-line
 * session row cannot show: control characters and runs of whitespace become one
 * space. Every manual naming path (the `/name` command and the rename route)
 * shares this rule, so a name typed in the composer and a name saved from the
 * rename dialog land in the session exactly the same way.
 */
export function normalizeSessionDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value
    // oxlint-disable-next-line no-control-regex -- control characters would break the single-line row and tooltip.
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return name === "" ? undefined : name;
}
