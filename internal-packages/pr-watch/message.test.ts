import { describe, expect, it } from "vitest";
import { composeNotification } from "./message.js";

describe("composeNotification", () => {
  const pr = { label: "owner/repo#7", url: "https://github.com/owner/repo/pull/7" };

  it("counts a large burst without including reviewer text or item links", () => {
    const items = Array.from({ length: 100 }, (_, index) => ({
      key: `review-comment:${String(index)}`, label: "Inline comment on src/fixture.ts",
      excerpt: "Reviewer-supplied text", url: `${pr.url}#discussion_r${String(index)}`,
    }));
    const content = composeNotification({ ...pr, items });
    expect(content).toContain("100 comment updates");
    expect(content).not.toMatch(/\n|src\/fixture\.ts|Reviewer-supplied text|#discussion_r/u);
  });

  it.each([
    ["rate-limit:1", "review rate limit"],
    ["check:1", "review check finished"],
  ])("gives a reason for a %s wake even without a review or comment", (key, reason) => {
    const item = { key, label: "", excerpt: "", url: pr.url };
    expect(composeNotification({ ...pr, items: [item] })).toContain(reason);
  });
});
