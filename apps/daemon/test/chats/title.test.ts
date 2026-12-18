import { expect, it } from "vitest";
import { agentTitle, isFallbackTitle, normalTitleText } from "../../src/chats/title.js";

it("extracts only string titles from session info", () => {
  for (const update of [
    { sessionUpdate: "other", title: "Title" },
    { sessionUpdate: "session_info_update", title: null },
    { sessionUpdate: "session_info_update" },
    { sessionUpdate: "session_info_update", _meta: {} },
  ]) expect(agentTitle(update)).toBeUndefined();
  expect(agentTitle({ sessionUpdate: "session_info_update", title: " Title " })).toBe(" Title ");
});

it("normalizes whitespace and keeps up to 300 complete code points", () => {
  expect(normalTitleText("  one\n two\t three  ")).toBe("one two three");
  expect(normalTitleText("😀".repeat(301))).toBe("😀".repeat(300));
  expect(normalTitleText("x" + "😀".repeat(1000))).toBe("x" + "😀".repeat(299));
  expect(normalTitleText("word\n".repeat(1_000_000))).toBe("word ".repeat(60));
});

it("normalizes a long prompt whose start is mostly whitespace", () => {
  expect(normalTitleText("\n".repeat(10_000) + "Fix   the\n\nlogin form")).toBe("Fix the login form");
  expect(normalTitleText("a" + " ".repeat(5000) + "b".repeat(400))).toBe("a " + "b".repeat(298));
});

it("recognizes complete and truncated prompt echoes, including later prompts and notes", () => {
  const sent = ["Add a dark mode toggle to settings", "Check tests", "Service stopped. Try again"];
  for (const raw of ["Add a dark mode …", " Check\n tests ", "Service stopped.\nTry again"]) {
    expect(isFallbackTitle(raw, sent)).toBe(true);
  }
  for (const raw of ["Add a dark mode toggle", "New summary", "…", "Different…"]) {
    expect(isFallbackTitle(raw, sent)).toBe(false);
  }
  expect(isFallbackTitle("Check tests", [])).toBe(false);
  expect(isFallbackTitle("[notes](file:///tmp/notes)", [])).toBe(true);
});
