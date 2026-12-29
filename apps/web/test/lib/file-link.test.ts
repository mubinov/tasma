import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browseFileLink, fileUrl, isHtmlPage, openFileLink, openPageOfClick, revealFileLink } from "../../src/lib/file-link";
import { FILE_OPEN_FAILURE_KEY, FILE_REVEAL_FAILURE_KEY } from "../../src/lib/write-failure";
import { reopenNotice, useNoticeStore } from "../../src/store/notices";

const FILE = "/work/saga/notes.md";
const PAGE = "/work/mockups/page.html";

function inTheApp() {
  vi.stubGlobal("location", { protocol: "tasma-app:" });
}

function answering(response: Response | Error) {
  const fetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response.clone()));
  vi.stubGlobal("fetch", fetch);

  return fetch;
}

function notices() {
  return useNoticeStore.getState().notices.map(
    ({ key, form, title, line, words }) => ({ key, form, title, line, words }),
  );
}

const GENERAL_FAILURE = {
  key: FILE_OPEN_FAILURE_KEY,
  form: "failure",
  title: "Tasma cannot open the file.",
  line: "Try again. If the file does not open, restart Tasma.",
  words: [FILE],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fileUrl", () => {
  it.each([
    { path: "/work/saga/a b.md", url: "file:///work/saga/a%20b.md" },
    { path: "/work/saga/c#1.md", url: "file:///work/saga/c%231.md" },
    { path: "/work/saga/why?.md", url: "file:///work/saga/why%3F.md" },
    { path: "/work/sága/ö.md", url: "file:///work/s%C3%A1ga/%C3%B6.md" },
  ])("keeps each character of $path in the path", ({ path, url }) => {
    expect(fileUrl(path)).toBe(url);
  });
});

describe("openFileLink", () => {
  beforeEach(inTheApp);

  it("asks the app to open the file, and shows no notice when it opens", async () => {
    const fetch = answering(new Response(null, { status: 204 }));

    await openFileLink(FILE, undefined, reopenNotice);

    expect(fetch).toHaveBeenCalledExactlyOnceWith("/app/files/open", { method: "POST", body: JSON.stringify({ path: FILE }) });
    expect(notices()).toEqual([]);
  });

  it("sends the line", async () => {
    const fetch = answering(new Response(null, { status: 204 }));

    await openFileLink(FILE, 42, reopenNotice);

    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/app/files/open",
      { method: "POST", body: JSON.stringify({ path: FILE, line: 42 }) },
    );
  });

  it("says that a file that does not resolve does not exist", async () => {
    answering(new Response(null, { status: 404 }));

    await openFileLink(FILE, undefined, reopenNotice);

    expect(notices()).toEqual([{ ...GENERAL_FAILURE, line: "The file does not exist." }]);
  });

  it.each([
    ["status 400", new Response(null, { status: 400 })],
    ["status 500", new Response(null, { status: 500 })],
    ["a network failure", new TypeError("Failed to fetch")],
  ])("shows the general notice on %s", async (_, response) => {
    answering(response);

    await openFileLink(FILE, undefined, reopenNotice);

    expect(notices()).toEqual([GENERAL_FAILURE]);
  });

  it("shows the notice again after a dismiss", async () => {
    answering(new Response(null, { status: 500 }));
    await openFileLink(FILE, undefined, reopenNotice);
    useNoticeStore.getState().dismissNotice(FILE_OPEN_FAILURE_KEY);

    await openFileLink(FILE, undefined, reopenNotice);

    expect(notices()).toEqual([GENERAL_FAILURE]);
  });

  it("replaces an older failure with a newer one", async () => {
    answering(new Response(null, { status: 404 }));
    await openFileLink("/work/saga/old.md", undefined, reopenNotice);
    answering(new Response(null, { status: 500 }));

    await openFileLink(FILE, undefined, reopenNotice);

    expect(notices()).toEqual([GENERAL_FAILURE]);
  });
});

describe("revealFileLink", () => {
  const REVEAL_FAILURE = {
    key: FILE_REVEAL_FAILURE_KEY,
    form: "failure",
    title: "Tasma cannot show the file in Finder.",
    line: "Try again. If the file does not show, restart Tasma.",
    words: [FILE],
  };

  beforeEach(inTheApp);

  it("asks the app to show the file in Finder, and shows no notice when it shows", async () => {
    const fetch = answering(new Response(null, { status: 204 }));

    await revealFileLink(FILE, reopenNotice);

    expect(fetch).toHaveBeenCalledExactlyOnceWith("/app/files/reveal", { method: "POST", body: JSON.stringify({ path: FILE }) });
    expect(notices()).toEqual([]);
  });

  it("says that a file that does not resolve does not exist", async () => {
    answering(new Response(null, { status: 404 }));

    await revealFileLink(FILE, reopenNotice);

    expect(notices()).toEqual([{ ...REVEAL_FAILURE, line: "The file does not exist." }]);
  });

  it("shows the general notice when no answer comes, also after a dismiss", async () => {
    answering(new TypeError("Failed to fetch"));
    await revealFileLink(FILE, reopenNotice);
    useNoticeStore.getState().dismissNotice(FILE_REVEAL_FAILURE_KEY);

    await revealFileLink(FILE, reopenNotice);

    expect(notices()).toEqual([REVEAL_FAILURE]);
  });
});

describe("isHtmlPage", () => {
  it.each(["/work/page.html", "/work/page.htm", "/work/PAGE.HTML", "/work/a.b/page.Htm"])("is true for %s", (path) => {
    expect(isHtmlPage(path)).toBe(true);
  });

  it.each(["/work/page.xhtml", "/work/page.html.txt", "/work/html", "/work/page.html/a.ts", "/work/page.html5"])(
    "is false for %s",
    (path) => {
      expect(isHtmlPage(path)).toBe(false);
    },
  );
});

describe("openPageOfClick", () => {
  const PAGE_FAILURE = { ...GENERAL_FAILURE, words: [PAGE] };

  it("asks the app to open a page outside a repository, and the click is complete when it opens", async () => {
    inTheApp();
    const fetch = answering(new Response(null, { status: 204 }));

    await expect(openPageOfClick(PAGE, undefined)).resolves.toBe(true);

    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/app/files/browse",
      { method: "POST", body: JSON.stringify({ path: PAGE, outsideRepository: true }) },
    );
    expect(notices()).toEqual([]);
  });

  it.each([404, 409])("leaves the click on status %i, with no notice", async (status) => {
    inTheApp();
    answering(new Response(null, { status }));

    await expect(openPageOfClick(PAGE, undefined)).resolves.toBe(false);

    expect(notices()).toEqual([]);
  });

  it.each([
    ["status 400", new Response(null, { status: 400 })],
    ["status 500", new Response(null, { status: 500 })],
    ["a network failure", new TypeError("Failed to fetch")],
  ])("shows the notice on %s, and the click is complete", async (_, response) => {
    inTheApp();
    answering(response);

    await expect(openPageOfClick(PAGE, undefined)).resolves.toBe(true);

    expect(notices()).toEqual([PAGE_FAILURE]);
  });

  it("shows the notice again after a dismiss", async () => {
    inTheApp();
    answering(new Response(null, { status: 500 }));
    await openPageOfClick(PAGE, undefined);
    useNoticeStore.getState().dismissNotice(FILE_OPEN_FAILURE_KEY);

    await openPageOfClick(PAGE, undefined);

    expect(notices()).toEqual([PAGE_FAILURE]);
  });

  it.each([
    ["a file that is no page", inTheApp, FILE, undefined],
    ["a link with a line", inTheApp, PAGE, 12],
    ["a click outside the app", () => undefined, PAGE, undefined],
  ])("leaves %s, with no request", async (_, place, path, line) => {
    place();
    const fetch = answering(new Response(null, { status: 204 }));

    await expect(openPageOfClick(path, line)).resolves.toBe(false);

    expect(fetch).not.toHaveBeenCalled();
    expect(notices()).toEqual([]);
  });
});

describe("browseFileLink", () => {
  beforeEach(inTheApp);

  it("asks the app to open the page, and shows no notice when it opens", async () => {
    const fetch = answering(new Response(null, { status: 204 }));

    await browseFileLink(PAGE, reopenNotice);

    expect(fetch).toHaveBeenCalledExactlyOnceWith("/app/files/browse", { method: "POST", body: JSON.stringify({ path: PAGE }) });
    expect(notices()).toEqual([]);
  });

  it.each([
    ["status 404", new Response(null, { status: 404 }), "The file does not exist."],
    ["status 500", new Response(null, { status: 500 }), GENERAL_FAILURE.line],
    ["a network failure", new TypeError("Failed to fetch"), GENERAL_FAILURE.line],
  ])("shows the notice on %s", async (_, response, line) => {
    answering(response);

    await browseFileLink(PAGE, reopenNotice);

    expect(notices()).toEqual([{ ...GENERAL_FAILURE, line, words: [PAGE] }]);
  });
});
