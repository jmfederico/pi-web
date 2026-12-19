import { expect, it } from "vitest";
import { stripTerminalFormatting } from "./terminalText";

it("removes terminal colours, styles and cursor controls without losing output", () => {
  const output = "\x1b[1;31mfailed\x1b[0m\n\x1b[38;5;120mindexed\x1b[39m\t\x1b[38;2;1;2;3mRGB\x1b[0m\x1b[2K\x1b[?25h";
  expect(stripTerminalFormatting(output)).toBe("failed\nindexed\tRGB");
  expect(stripTerminalFormatting("\x9b32mgreen\x9b0m")).toBe("green");
});

it("removes the character-set reset in xterm sgr0 output", () => {
  expect(stripTerminalFormatting("\x1b[31mred\x1b(B\x1b[m")).toBe("red");
});

it("strips xterm cursor save and keypad pairs", () => {
  const output = "\x1b[?1h\x1b=\x1b7Building\x1b8\x1b[?1l\x1b>";
  expect(stripTerminalFormatting(output)).toBe("Building");
});

it("preserves unknown and incomplete escapes", () => {
  const text = "\x1b9\x1b[7\n\x1b";
  expect(stripTerminalFormatting(text)).toBe(text);
});

it("removes OSC metadata and hyperlink wrappers but keeps the label", () => {
  expect(stripTerminalFormatting("\x1b]0;window title\x07\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\")).toBe("link");
  expect(stripTerminalFormatting("\x9d8;;https://example.com\x9clink\x9d8;;\x9c")).toBe("link");
});

it("preserves ordinary text, whitespace, markup and literal escape-code examples", () => {
  const text = '  [31m → café\n\t<img src="x">\\x1b[31m 78=> \\x1b7\\x1b8\\x1b=\\x1b>\r\n';
  expect(stripTerminalFormatting(text)).toBe(text);
});
