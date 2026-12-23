import { cleanup, renderHook } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, expect, it } from "vitest";
import { codeColorClient } from "../../src/lib/shiki-client";
import { useCodeColors } from "../../src/lib/use-code-colors";
import { stubColors } from "../file-view-fixtures";

const line = (text: string) => [{ text, style: { color: "red" } }];

afterEach(cleanup);

function setUp(text: string) {
  const jobs = stubColors(codeColorClient);
  const hook = renderHook((props: { text: string; language: string }) => useCodeColors(props.text, props.language), {
    initialProps: { text, language: "ts" },
  });
  return { jobs, ...hook };
}

it("gives the lines of each part after the lines of the part before it", () => {
  const { jobs, result } = setUp("a\nb\nc");
  expect(jobs).toMatchObject([{ text: "a\nb\nc", language: "ts" }]);
  expect(result.current).toEqual([]);

  jobs[0]!.send([line("a"), line("b")]);
  jobs[0]!.send([line("c")]);

  expect(result.current).toEqual([line("a"), line("b"), line("c")]);
});

it("keeps the colors of the unchanged lines from the top of a new text, and starts again from the top", () => {
  const { jobs, result, rerender } = setUp("a\nb\nc\nd");
  jobs[0]!.send(["a", "b", "c", "d"].map(line));

  rerender({ text: "a\r\nb\nX\nd", language: "ts" });
  expect(jobs[0]!.cancelled).toBe(true);
  expect(result.current).toEqual([line("a"), line("b")]);

  jobs[1]!.send([line("A")]);
  expect(result.current).toEqual([line("A"), line("b")]);
  jobs[1]!.send(["B", "X", "D"].map(line));
  expect(result.current).toEqual(["A", "B", "X", "D"].map(line));
});

it("keeps every color when a new text has the same lines and more", () => {
  const { jobs, result, rerender } = setUp("a\nb");
  jobs[0]!.send(["a", "b"].map(line));

  rerender({ text: "a\nb\nc", language: "ts" });

  expect(result.current).toEqual(["a", "b"].map(line));
});

it("drops the colors when the language changes", () => {
  const { jobs, result, rerender } = setUp("a");
  jobs[0]!.send([line("a")]);

  rerender({ text: "a", language: "py" });

  expect(result.current).toEqual([]);
  expect(jobs[1]).toMatchObject({ text: "a", language: "py" });
});

it("cancels the text when the component unmounts", () => {
  const { jobs, unmount } = setUp("a");

  unmount();

  expect(jobs[0]!.cancelled).toBe(true);
});

it("drops a part of the old text that comes after the commit of the new text and before its effects", () => {
  const jobs = stubColors(codeColorClient);
  const { result, rerender } = renderHook(
    ({ text, late }: { text: string; late: boolean }) => {
      const colors = useCodeColors(text, "ts");
      useLayoutEffect(() => {
        if (late) {
          expect(jobs[0]!.cancelled).toBe(false);
          jobs[0]!.send(["c", "d"].map(line));
        }
      }, [late]);
      return colors;
    },
    { initialProps: { text: "a\nb\nc\nd", late: false } },
  );
  jobs[0]!.send(["a", "b"].map(line));

  rerender({ text: "a\nX\nY\nZ", late: true });

  expect(result.current).toEqual([line("a")]);
});
