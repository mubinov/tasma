import { createClient, type TransportReply } from "@tasma/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAppQueryClient } from "../../src/api/client";
import { FileActionError, openFile } from "../../src/api/files";
import { openFileInPanel } from "../../src/lib/open-file-in-panel";
import { FILE_OPEN_FAILURE_KEY } from "../../src/lib/write-failure";
import { useNoticeStore } from "../../src/store/notices";
import { useSidePanelStore } from "../../src/store/side-panel";
import { filePath, fileRefusal, fileReply } from "../file-daemon";
import { readsOf, stubTransport } from "../helpers";
import { MAIN } from "../side-panel-fixtures";

vi.mock(import("../../src/api/files"), async (importOriginal) => ({ ...await importOriginal(), openFile: vi.fn() }));

const PATH = "/repos/saga/src/cart.ts";
const TARGET = { kind: "file", tag: "SAGA", path: PATH, line: 42 } as const;

const tabs = () => useSidePanelStore.getState().panels.get("SAGA/SAGA-3/2")?.tabs;

function setUp(reply: TransportReply | Promise<TransportReply>) {
  const stub = stubTransport({ [filePath(PATH)]: reply });
  return { stub, context: { client: createClient(stub.transport), queryClient: createAppQueryClient() } };
}

beforeEach(() => {
  vi.mocked(openFile).mockReset().mockResolvedValue();
  useSidePanelStore.setState({ panels: new Map(), views: new Map() });
});

afterEach(() => {
  vi.restoreAllMocks();
});

it.each([TARGET, { kind: "file", tag: "SAGA", path: PATH } as const])("opens the tab of a file inside the project: %j", async (target) => {
  const { context } = setUp(fileReply("a", "1"));

  await openFileInPanel(context, MAIN, target);

  expect(tabs()).toEqual([target]);
  expect(openFile).not.toHaveBeenCalled();
});

it.each(["file-outside-project", "project-has-no-folder"] as const)("opens the editor at the line after %s, with no tab", async (code) => {
  const { context } = setUp(fileRefusal(code));

  await openFileInPanel(context, MAIN, TARGET);

  expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, 42);
  expect(tabs()).toBeUndefined();
});

it.each(["file-not-found", "file-too-large", "file-not-text", "file-unreadable"] as const)("opens the tab after %s", async (code) => {
  const { context } = setUp(fileRefusal(code));

  await openFileInPanel(context, MAIN, TARGET);

  expect(tabs()).toEqual([TARGET]);
  expect(openFile).not.toHaveBeenCalled();
});

it("opens the tab when no answer comes", async () => {
  const { context } = setUp(Promise.reject(new Error("connection refused")));

  await openFileInPanel(context, MAIN, TARGET);

  expect(tabs()).toEqual([TARGET]);
});

it.each([
  ["/repos/saga/linked/../src/cart.ts", PATH],
  ["/repos/saga/a/b/../../src/cart.ts", PATH],
  ["/../repos/saga/src/cart.ts", PATH],
  ["/repos/saga/src/..cart.ts", "/repos/saga/src/..cart.ts"],
])("reads %s and opens its tab as %s", async (path, resolved) => {
  const { stub, context } = setUp(fileReply("a", "1"));
  stub.replies[filePath(resolved)] = fileReply("a", "1");

  await openFileInPanel(context, MAIN, { ...TARGET, path });

  expect(stub.paths).toEqual([filePath(resolved)]);
  expect(tabs()).toEqual([{ ...TARGET, path: resolved }]);
});

it("gives the editor the path of the link when the read of a path with .. is refused", async () => {
  const { context } = setUp(fileRefusal("file-outside-project"));
  const path = "/repos/saga/linked/../src/cart.ts";

  await openFileInPanel(context, MAIN, { ...TARGET, path });

  expect(openFile).toHaveBeenCalledExactlyOnceWith(path, 42);
  expect(tabs()).toBeUndefined();
});

it("reads the file also when the cache has it", async () => {
  const { stub, context } = setUp(fileReply("a", "1"));
  await openFileInPanel(context, MAIN, TARGET);
  stub.replies[filePath(PATH, "1")] = fileRefusal("file-outside-project");

  await openFileInPanel(context, MAIN, { ...TARGET, line: 7 });

  expect(readsOf(stub, filePath(PATH, "1"))).toBe(1);
  expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, 7);
  expect(tabs()).toEqual([TARGET]);
});

it("shows the notice of the editor when it fails", async () => {
  vi.mocked(openFile).mockRejectedValue(new FileActionError("refused", 404));
  const { context } = setUp(fileRefusal("file-outside-project"));

  await openFileInPanel(context, MAIN, TARGET);

  expect(useNoticeStore.getState().notices).toMatchObject([
    { key: FILE_OPEN_FAILURE_KEY, line: "The file does not exist.", words: [PATH] },
  ]);
});
