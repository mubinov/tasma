import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatFilesStore } from "../../src/store/chat-files";
import { useNoticeStore } from "../../src/store/notices";
import { pasteFiles, rowItems, textFile, waitingRead } from "../composer-files";
import { onFirstShow, renderComposer } from "../composer-host";
import { stubThreadDom } from "../helpers";
import { frame } from "../setup/notice-store";

beforeEach(() => {
  stubThreadDom();
  useChatFilesStore.setState({ held: new Map(), returned: new Map(), restored: new Map(), refusals: new Map() });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function spoken(): string[] {
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

describe("a send in the same task as the first file that shows, before the composer renders it", () => {
  it.each([
    ["a press of Send", () => {
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    }],
    ["Enter", (field: HTMLElement) => {
      fireEvent.keyDown(field, { key: "Enter" });
    }],
    ["the steer key", (field: HTMLElement) => {
      fireEvent.keyDown(field, { key: "Enter", shiftKey: true, metaKey: true });
    }],
  ])("%s sends nothing and says Waiting for attachments", async (_way, send) => {
    const host = await renderComposer();
    const slow = waitingRead(textFile("notes.txt"), "whole");
    await host.user.type(host.field, "Read this.");

    const shown = onFirstShow(host.runtime, () => {
      send(host.field);
    });
    pasteFiles(host.field, [slow.file]);
    await shown;
    await frame();
    await frame();

    expect(spoken()).toEqual(["Waiting for attachments"]);
    expect(host.field.value).toBe("Read this.");
    expect(rowItems()).toEqual(["notes.txt Text · 6 bytes, preparing"]);

    slow.release();
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
    await frame();
    expect(host.sent).toEqual([]);
  });
});
