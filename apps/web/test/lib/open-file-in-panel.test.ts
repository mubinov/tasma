import { createClient, type TransportReply } from "@tasma/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAppQueryClient } from "../../src/api/client";
import { FileActionError, openFile } from "../../src/api/files";
import { openCheckedFile, openFileInPanel } from "../../src/lib/open-file-in-panel";
import type { FileTarget } from "../../src/lib/side-panel-targets";
import { FILE_OPEN_FAILURE_KEY } from "../../src/lib/write-failure";
import { useNoticeStore } from "../../src/store/notices";
import { useSidePanelStore } from "../../src/store/side-panel";
import { filePath, fileRefusal, fileReply, pictureReply } from "../file-daemon";
import { readsOf, stubTransport } from "../helpers";
import { MAIN } from "../side-panel-fixtures";

vi.mock(import("../../src/api/files"), async (importOriginal) => ({ ...await importOriginal(), openFile: vi.fn() }));

const PATH = "/repos/saga/src/cart.ts";
const TARGET = { kind: "file", tag: "SAGA", path: PATH, line: 42 } as const;

const open = vi.fn<(target: FileTarget) => void>();

function setUp(reply: TransportReply | Promise<TransportReply>) {
  const stub = stubTransport({ [filePath(PATH)]: reply });
  return { stub, context: { client: createClient(stub.transport), queryClient: createAppQueryClient() } };
}

beforeEach(() => {
  vi.mocked(openFile).mockReset().mockResolvedValue();
  open.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

it.each<FileTarget>([TARGET, { kind: "file", tag: "SAGA", path: PATH }])("opens the tab of a text file: %j", async (target) => {
  const { context } = setUp(fileReply("a", "1"));

  await openCheckedFile(context, target, open);

  expect(open).toHaveBeenCalledExactlyOnceWith(target);
  expect(openFile).not.toHaveBeenCalled();
});

it("opens the tab of a picture", async () => {
  const { context } = setUp(pictureReply("1"));

  await openCheckedFile(context, TARGET, open);

  expect(open).toHaveBeenCalledExactlyOnceWith(TARGET);
  expect(openFile).not.toHaveBeenCalled();
});

it.each(["file-not-text", "file-too-large"] as const)("opens only the editor, at the line, after %s", async (code) => {
  const { context } = setUp(fileRefusal(code));

  await openCheckedFile(context, TARGET, open);

  expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, 42);
  expect(open).not.toHaveBeenCalled();
});

it.each(["file-not-found", "file-unreadable", "internal"] as const)("opens the tab after %s", async (code) => {
  const { context } = setUp(fileRefusal(code));

  await openCheckedFile(context, TARGET, open);

  expect(open).toHaveBeenCalledExactlyOnceWith(TARGET);
  expect(openFile).not.toHaveBeenCalled();
});

it("opens the tab when no answer comes", async () => {
  const { context } = setUp(Promise.reject(new Error("connection refused")));

  await openCheckedFile(context, TARGET, open);

  expect(open).toHaveBeenCalledExactlyOnceWith(TARGET);
});

it.each([
  ["/repos/saga/linked/../src/cart.ts", PATH],
  ["/repos/saga/a/b/../../src/cart.ts", PATH],
  ["/../repos/saga/src/cart.ts", PATH],
  ["/repos/saga/src/..cart.ts", "/repos/saga/src/..cart.ts"],
])("reads %s and opens it as %s", async (path, resolved) => {
  const { stub, context } = setUp(fileReply("a", "1"));
  stub.replies[filePath(resolved)] = fileReply("a", "1");

  await openCheckedFile(context, { ...TARGET, path }, open);

  expect(stub.paths).toEqual([filePath(resolved)]);
  expect(open).toHaveBeenCalledExactlyOnceWith({ ...TARGET, path: resolved });
});

it("gives the editor the path that the daemon checked, for a path with ..", async () => {
  const { context } = setUp(fileRefusal("file-not-text"));

  await openCheckedFile(context, { ...TARGET, path: "/repos/saga/linked/../src/cart.ts" }, open);

  expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, 42);
  expect(open).not.toHaveBeenCalled();
});

it("opens the editor at a second click on a file that is now too large", async () => {
  const { stub, context } = setUp(fileReply("a", "1"));
  await openCheckedFile(context, TARGET, open);
  stub.replies[filePath(PATH, "1")] = fileRefusal("file-too-large");

  await openCheckedFile(context, { ...TARGET, line: 7 }, open);

  expect(readsOf(stub, filePath(PATH, "1"))).toBe(1);
  expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, 7);
  expect(open).toHaveBeenCalledExactlyOnceWith(TARGET);
});

it("opens the tab of the file in the side panel of the main chat", async () => {
  useSidePanelStore.setState({ panels: new Map(), views: new Map() });
  const { context } = setUp(fileReply("a", "1"));

  await openFileInPanel(context, MAIN, TARGET);

  expect(useSidePanelStore.getState().panels.get("SAGA/SAGA-3/2")!.tabs).toEqual([TARGET]);
});

it("shows the notice of the editor when it fails", async () => {
  vi.mocked(openFile).mockRejectedValue(new FileActionError("refused", 404));
  const { context } = setUp(fileRefusal("file-not-text"));

  await openCheckedFile(context, TARGET, open);

  expect(useNoticeStore.getState().notices).toMatchObject([
    { key: FILE_OPEN_FAILURE_KEY, line: "The file does not exist.", words: [PATH] },
  ]);
});
