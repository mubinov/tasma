import { QueryClientProvider } from "@tanstack/react-query";
import { createClient, TransportError, type Transport, type TransportReply } from "@tasma/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createAppQueryClient } from "../../src/api/client";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { RenameChatDialog } from "../../src/components/rename-chat-dialog";
import { useNoticeStore } from "../../src/store/notices";
import { projectChatPath, projectChatRecord } from "../chat-daemon";
import { descriptionOf, heldBack, refusalReply, stubTransport, successReply } from "../helpers";
import { frame } from "../setup/notice-store";
import { spoken } from "../update-fixtures";

const RENAME = `POST ${projectChatPath()}/title`;

const TITLE = "Plan the release";

const BLANK = "A chat needs a name.";

const CANNOT_CANCEL = "The chat is being renamed and cannot be cancelled now.";

const REFUSAL = refusalReply(404, { kind: "store", code: "chat-not-found", message: "no chat 2" });

const REFUSED_LINE = "The daemon refused it, so the name did not change. Its own words are below.";

type User = ReturnType<typeof userEvent.setup>;

/** Mounts a button that opens the dialog of chat 2 of SAGA, and opens it. `lost` makes each rename lose its answer. */
async function setup(reply: TransportReply | Promise<TransportReply> = REFUSAL) {
  const user = userEvent.setup();
  const stub = stubTransport({ [RENAME]: reply });
  const connection = { lost: false };
  const transport: Transport = async (request) => {
    const answer = await stub.transport(request);
    if (connection.lost) {
      throw new TransportError("POST reached no daemon");
    }
    return answer;
  };
  const client = createClient(transport);
  const queryClient = createAppQueryClient();

  function Opener(): ReactNode {
    const [open, setOpen] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>(null);

    return (
      <QueryClientProvider client={queryClient}>
        <button
          ref={buttonRef}
          type="button"
          onClick={() => {
            setOpen(true);
          }}
        >
          Open
        </button>
        {open && (
          <RenameChatDialog
            queryClient={queryClient}
            client={client}
            tag="SAGA"
            chat={2}
            title={TITLE}
            finalFocus={() => buttonRef.current}
            onClose={() => {
              setOpen(false);
            }}
          />
        )}
      </QueryClientProvider>
    );
  }

  render(<Opener />);
  await user.click(screen.getByRole("button", { name: "Open" }));
  await waitFor(() => {
    expect(document.activeElement).toBe(field());
  });

  return { ...stub, user, connection, bodies: () => stub.requests.filter(({ path }) => path.endsWith("/title")).map(({ body }) => body) };
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "Rename chat" });
}

function field(): HTMLInputElement {
  return screen.getByRole("textbox", { name: "Name" });
}

function button(name: string): HTMLElement {
  return within(dialog()).getByRole("button", { name });
}

/** Records what a screen reader can read of the field at each moment that the field takes the focus. */
function readAtFocus(): { description: string; invalid: string | null; readOnly: boolean }[] {
  const reads: ReturnType<typeof readAtFocus> = [];
  const input = field();

  input.addEventListener("focus", () => {
    reads.push({
      description: input.hasAttribute("aria-describedby") ? descriptionOf(input) : "",
      invalid: input.getAttribute("aria-invalid"),
      readOnly: input.readOnly,
    });
  });
  return reads;
}

async function enter(user: User, text: string): Promise<void> {
  await user.clear(field());
  await user.type(field(), `${text}{Enter}`);
}

async function expectClosed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
  });
}

function expectNoNotice(): void {
  expect(useNoticeStore.getState().notices).toEqual([]);
}

afterEach(cleanup);

describe("the field", () => {
  it("holds the title with all its text selected, and has the focus", async () => {
    await setup();

    expect(field().value).toBe(TITLE);
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, TITLE.length]);
    expect(field().getAttribute("aria-required")).toBe("true");
    expect(field().maxLength).toBe(200);
    expect(within(dialog()).getByText("Name").tagName).toBe("LABEL");
  });

  it("keeps a focus ring beside the border of an error", async () => {
    const { user } = await setup();

    await enter(user, " ");

    expect(field().hasAttribute("data-invalid")).toBe(true);
    expect([...field().classList]).toEqual(expect.arrayContaining(["data-invalid:focus:ring-2", "data-invalid:focus:ring-focus"]));
  });
});

describe("a submit", () => {
  it.each<[string, (user: User) => Promise<void>]>([
    ["Enter", (user) => user.keyboard("{Enter}")],
    ["Rename", (user) => user.click(button("Rename"))],
  ])("sends the trimmed title with the client id on %s, closes and announces the new name", async (_name, submit) => {
    const { user, bodies } = await setup(successReply(projectChatRecord({ title: "Plan the cache" })));
    await user.clear(field());
    await user.type(field(), "  Plan the cache ");

    await submit(user);

    await expectClosed();
    await frame();
    expect(bodies()).toEqual([{ title: "Plan the cache", client: CHAT_CLIENT }]);
    expect(spoken()).toEqual(["Renaming…", "Chat 2 of SAGA is renamed to Plan the cache."]);
    expectNoNotice();
  });

  it("closes and sends nothing for the title at the open, with spaces around it too", async () => {
    const { user, bodies } = await setup();

    await enter(user, ` ${TITLE} `);

    await expectClosed();
    await frame();
    expect(bodies()).toEqual([]);
    expect(spoken()).toEqual([]);
  });

  it("sends the title at the open after a failed write", async () => {
    const { user, bodies, replies } = await setup();
    await enter(user, "Plan the cache");
    await screen.findByText(REFUSED_LINE);
    replies[RENAME] = successReply(projectChatRecord({ title: TITLE }));

    await enter(user, TITLE);

    await expectClosed();
    expect(bodies()).toEqual([
      { title: "Plan the cache", client: CHAT_CLIENT },
      { title: TITLE, client: CHAT_CLIENT },
    ]);
  });
});

describe("an empty name", () => {
  it("shows the error, sends nothing and says the error on Enter in the field", async () => {
    const { user, bodies } = await setup();

    await enter(user, "  ");
    await frame();

    expect(descriptionOf(field())).toBe(BLANK);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field());
    expect(spoken()).toEqual([BLANK]);
    expect(bodies()).toEqual([]);
  });

  it("moves the focus to the field and says nothing on the Rename button", async () => {
    const { user, bodies } = await setup();
    await user.clear(field());
    const reads = readAtFocus();

    await user.click(button("Rename"));
    await frame();

    expect(reads).toEqual([{ description: BLANK, invalid: "true", readOnly: false }]);
    expect(document.activeElement).toBe(field());
    expect(descriptionOf(field())).toBe(BLANK);
    expect(spoken()).toEqual([]);
    expect(bodies()).toEqual([]);
  });

  it("loses its error on a change of the text", async () => {
    const { user } = await setup();
    await enter(user, " ");
    expect(screen.getByText(BLANK)).toBeTruthy();

    await user.type(field(), "P");

    expect(screen.queryByText(BLANK)).toBeNull();
    expect(field().hasAttribute("aria-invalid")).toBe(false);
  });
});

describe("closing", () => {
  it.each<[string, (user: User) => Promise<void>]>([
    ["Esc", (user) => user.keyboard("{Escape}")],
    ["Cancel", (user) => user.click(button("Cancel"))],
  ])("closes a changed name on %s with no question, and sends nothing", async (_name, close) => {
    const { user, bodies } = await setup();
    await user.type(field(), "Plan the cache");

    await close(user);

    await expectClosed();
    expect(bodies()).toEqual([]);
  });

  it("stays open on a press outside", async () => {
    const { user } = await setup();

    await user.click(dialog().parentElement!);
    await frame();

    expect(dialog()).toBeTruthy();
  });
});

describe("while the write runs", () => {
  it("keeps the focus and the dialog, sends nothing more, and says why Esc and Cancel do not close", async () => {
    const { reply, answer } = heldBack();
    const { user, bodies } = await setup(reply);
    await enter(user, "Plan the cache");
    await frame();

    expect(button("Renaming…").hasAttribute("disabled")).toBe(false);
    expect(field().readOnly).toBe(true);
    expect(document.activeElement).toBe(field());
    expect(spoken()).toEqual(["Renaming…"]);

    await user.keyboard("{Enter}");
    await user.click(button("Renaming…"));
    await frame();
    expect(bodies()).toHaveLength(1);
    expect(spoken()).toEqual(["Renaming…"]);

    await user.keyboard("{Escape}");
    fireEvent.keyDown(field(), { key: "Escape", repeat: true });
    await frame();
    expect(spoken()).toEqual(["Renaming…", CANNOT_CANCEL]);

    await user.click(button("Cancel"));
    await frame();
    expect(spoken()).toEqual(["Renaming…", CANNOT_CANCEL, CANNOT_CANCEL]);
    expect(dialog()).toBeTruthy();

    await act(async () => {
      answer(successReply(projectChatRecord({ title: "Plan the cache" })));
    });
    await expectClosed();
  });
});

describe("a failed write", () => {
  it("shows a refusal under the field, keeps the text, says it once and opens no notice", async () => {
    const { user } = await setup();

    await enter(user, "Plan the cache");

    await screen.findByText(REFUSED_LINE);
    await frame();
    expect(field().value).toBe("Plan the cache");
    expect(field().readOnly).toBe(false);
    expect(document.activeElement).toBe(field());
    expect(descriptionOf(field())).toContain("no chat 2");
    expect(spoken()).toEqual(["Renaming…", `${REFUSED_LINE} store/chat-not-found · no chat 2.`]);
    expect(button("Rename")).toBeTruthy();
    expectNoNotice();
  });

  it("moves the focus to the field and does not announce the error after a press on Rename", async () => {
    const { user } = await setup();
    await user.type(field(), "Plan the cache");
    const reads = readAtFocus();

    await user.click(button("Rename"));

    await screen.findByText(REFUSED_LINE);
    await frame();
    expect(reads).toEqual([{ description: expect.stringContaining(REFUSED_LINE) as unknown, invalid: "true", readOnly: false }]);
    expect(document.activeElement).toBe(field());
    expect(spoken()).toEqual(["Renaming…"]);
  });

  it("shows a lost connection, takes the error away when a second write starts, and closes when it succeeds", async () => {
    const { user, connection, replies } = await setup(successReply(projectChatRecord({ title: "Plan the cache" })));
    connection.lost = true;
    await enter(user, "Plan the cache");
    const line = "No daemon answered. If the daemon renamed the chat, the list shows the new name.";
    await screen.findByText(line);
    expect(field().value).toBe("Plan the cache");
    expectNoNotice();
    connection.lost = false;
    const { reply, answer } = heldBack();
    replies[RENAME] = reply;

    await user.keyboard("{Enter}");
    expect(screen.queryByText(line)).toBeNull();
    await act(async () => {
      answer(successReply(projectChatRecord({ title: "Plan the cache" })));
    });

    await expectClosed();
  });
});
