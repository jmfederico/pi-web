// Tool results are transcript text. Discard CSI controls, OSC metadata (including
// hyperlink wrappers), and xterm character-set reset, cursor save/restore and keypad controls.
// oxlint-disable-next-line no-control-regex -- ANSI sequences are control characters.
const terminalSequences = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b\(B|\x1b[78=>]/g;

export function stripTerminalFormatting(text: string): string {
  return text.replace(terminalSequences, "");
}
