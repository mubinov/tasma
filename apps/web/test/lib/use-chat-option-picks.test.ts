import { QueryClientProvider } from "@tanstack/react-query";
import type { ChatAgent, ChatEvent, TransportReply } from "@tasma/protocol";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_VIEW_START, foldChatEntries, type ChatView } from "../../src/lib/chat-fold";
import type { PickerCategory } from "../../src/lib/chat-messages";
import {
  KEPT_LOG_START,
  nextChatLogAnnouncement,
  useChatOptionPicks,
  withPickSuccess,
  type ChatLogRender,
  type ChatOptionPicks,
} from "../../src/lib/use-chat-option-picks";
import { useChatWrites } from "../../src/lib/use-chat-writes";
import { useNoticeStore } from "../../src/store/notices";
import {
  chatEntries,
  codexEffortOption,
  effortOption,
  modelOption,
  modeOption,
  modeUpdate,
  optionsUpdate,
  turnEnd,
  userMessage,
} from "../chat-fixtures";
import { chatRecord } from "../chat-daemon";
import { heldBack, refusalReply, routerWrapper, stubTransport, successReply, testContext } from "../helpers";

/** The view after the events, which follow the entries of `view` in the log. */
function after(view: ChatView, ...events: readonly ChatEvent[]): ChatView {
  return foldChatEntries(view, chatEntries(events, view.seq + 1));
}

const MANUAL = after(CHAT_VIEW_START, optionsUpdate(modeOption("default")));
const BASE: ChatLogRender = { view: MANUAL, agent: "claude", ready: true, picking: false };

/** Mode and model, as Claude sends them. */
const AUTO_DEFAULT = after(CHAT_VIEW_START, optionsUpdate(modeOption("auto"), modelOption("default")));

/**
 * A render of these inputs over the base inputs, or the success of a pick with
 * the `seq` of its answer, of the mode when it names no config id.
 */
type Step = Partial<ChatLogRender> | { success: number; configId?: string };

/** The words of each render. */
function spoken(...steps: readonly Step[]): string[][] {
  let kept = KEPT_LOG_START;
  const words: string[][] = [];

  for (const step of steps) {
    if ("success" in step) {
      kept = withPickSuccess(kept, step.configId ?? "mode", step.success);
      continue;
    }
    const next = nextChatLogAnnouncement(kept, { ...BASE, ...step });
    kept = next.kept;
    words.push(next.words);
  }
  return words;
}

describe("nextChatLogAnnouncement", () => {
  it("announces nothing at the first ready render, and then a change of the mode", () => {
    expect(spoken({}, { view: after(MANUAL, modeUpdate("acceptEdits")) })).toEqual([[], ["Mode: Accept edits"]]);
  });

  it("announces nothing while the log is not ready, and counts from the next ready render", () => {
    const accept = after(MANUAL, modeUpdate("acceptEdits"));
    const auto = after(accept, modeUpdate("auto"));

    expect(spoken({}, { view: accept, ready: false }, { view: auto }, { view: after(auto, modeUpdate("default")) }))
      .toEqual([[], [], [], ["Mode: Manual"]]);
  });

  it("announces the mode one time at the end of a period, and not its change inside the period", () => {
    const accept = after(MANUAL, modeUpdate("acceptEdits"));
    const listed = after(accept, optionsUpdate(modeOption("acceptEdits")));

    expect(spoken(
      {},
      { picking: true },
      { view: accept, picking: true },
      { success: listed.seq },
      { view: listed },
    )).toEqual([[], [], [], ["Mode: Accept edits"]]);
  });

  it("announces the mode at the end of a period with a successful pick that did not change it", () => {
    expect(spoken(
      {},
      { picking: true },
      { success: 2 },
      { view: after(MANUAL, optionsUpdate(modeOption("default"))) },
    )).toEqual([[], [], ["Mode: Manual"]]);
  });

  it("announces nothing at the end of a period whose picks all failed, when the mode did not change", () => {
    expect(spoken({}, { picking: true }, {})).toEqual([[], [], []]);
  });

  it("announces a mode that the log changed during a period whose picks all failed", () => {
    const accept = after(MANUAL, modeUpdate("acceptEdits"));

    expect(spoken({}, { picking: true }, { view: accept, picking: true }, { view: accept }))
      .toEqual([[], [], [], ["Mode: Accept edits"]]);
  });

  it("announces at the end of a period that the mode is not offered anymore when the log removed it", () => {
    expect(spoken({}, { picking: true }, { success: 2 }, { view: after(MANUAL, optionsUpdate()) }))
      .toEqual([[], [], ["Mode is not offered anymore."]]);
  });

  it("announces the picked model, the changed mode, then the effort that the model pick removed", () => {
    const start = after(CHAT_VIEW_START, optionsUpdate(modeOption("auto"), modelOption("default"), effortOption("low")));
    const listed = after(start, optionsUpdate(modeOption("acceptEdits"), modelOption("model-b")));

    expect(spoken(
      { view: start },
      { view: start, picking: true },
      { success: listed.seq, configId: "model" },
      { view: listed },
    )).toEqual([[], [], ["Model: Model B", "Mode: Accept edits", "Effort is not offered anymore."]]);
  });

  it("announces a changed effort with the name of the picker after a model pick in a Codex chat", () => {
    const start = after(CHAT_VIEW_START, optionsUpdate(modelOption("default"), codexEffortOption("medium")));
    const listed = after(start, optionsUpdate(modelOption("model-b"), codexEffortOption("high")));

    expect(spoken(
      { view: start, agent: "codex" },
      { view: start, agent: "codex", picking: true },
      { success: listed.seq, configId: "model" },
      { view: listed, agent: "codex" },
    )).toEqual([[], [], ["Model: Model B", "Effort: High"]]);
  });

  it("does not announce an option that leaves outside a period", () => {
    const start = after(CHAT_VIEW_START, optionsUpdate(modelOption("default"), effortOption("low")));

    expect(spoken({ view: start }, { view: after(start, optionsUpdate(modelOption("default"))) })).toEqual([[], []]);
  });

  it("makes one period of overlapping picks", () => {
    const auto = after(MANUAL, optionsUpdate(modeOption("auto")));
    const accept = after(auto, optionsUpdate(modeOption("acceptEdits")));

    expect(spoken(
      {},
      { picking: true },
      { success: auto.seq },
      { view: auto, picking: true },
      { success: accept.seq },
      { view: accept },
    )).toEqual([[], [], [], ["Mode: Accept edits"]]);
  });

  it("starts a period at the first ready render while a pick is in progress, from the mode of that view", () => {
    const accept = after(MANUAL, modeUpdate("acceptEdits"));

    expect(spoken({ picking: true }, { view: accept, picking: true }, { view: accept }))
      .toEqual([[], [], ["Mode: Accept edits"]]);
    expect(spoken({ picking: true }, {})).toEqual([[], []]);
  });

  it("gives a success that comes before its period to that period", () => {
    expect(spoken({}, { success: 2 }, { picking: true }, { view: after(MANUAL, optionsUpdate(modeOption("default"))) }))
      .toEqual([[], [], ["Mode: Manual"]]);
  });

  it("drops a success whose answer the log reached outside a period", () => {
    expect(spoken({}, { success: MANUAL.seq }, {}, { picking: true }, {})).toEqual([[], [], [], []]);
  });

  it("announces the other changes of the log during a period, without the mode", () => {
    const working = after(MANUAL, userMessage("Build."));
    const ended = after(working, turnEnd(), modeUpdate("acceptEdits"));

    expect(spoken({ view: working }, { view: working, picking: true }, { view: ended, picking: true }, { view: ended }))
      .toEqual([[], [], ["Claude finished the turn"], ["Mode: Accept edits"]]);
  });

  it("announces the model one time at the end of a period with a successful model pick", () => {
    const listed = after(AUTO_DEFAULT, optionsUpdate(modeOption("auto"), modelOption("model-b")));

    expect(spoken(
      { view: AUTO_DEFAULT },
      { view: AUTO_DEFAULT, picking: true },
      { success: listed.seq, configId: "model" },
      { view: listed, picking: true },
      { view: listed },
    )).toEqual([[], [], [], ["Model: Model B"]]);
  });

  it("announces the picked model before the mode that the pick changed", () => {
    const listed = after(
      AUTO_DEFAULT,
      modeUpdate("acceptEdits"),
      optionsUpdate(modeOption("acceptEdits"), modelOption("model-b")),
    );

    expect(spoken(
      { view: AUTO_DEFAULT },
      { view: AUTO_DEFAULT, picking: true },
      { success: listed.seq, configId: "model" },
      { view: listed },
    )).toEqual([[], [], ["Model: Model B", "Mode: Accept edits"]]);
  });

  it("announces each option one time after a mode pick and a model pick in one period", () => {
    const mode = after(AUTO_DEFAULT, optionsUpdate(modeOption("acceptEdits"), modelOption("default")));
    const model = after(mode, optionsUpdate(modeOption("acceptEdits"), modelOption("model-b")));

    expect(spoken(
      { view: AUTO_DEFAULT },
      { view: AUTO_DEFAULT, picking: true },
      { success: model.seq, configId: "model" },
      { success: mode.seq },
      { view: mode, picking: true },
      { view: model },
    )).toEqual([[], [], [], ["Mode: Accept edits", "Model: Model B"]]);
  });

  it("announces only an option that the log changed during a period whose picks all failed", () => {
    const model = after(AUTO_DEFAULT, optionsUpdate(modeOption("auto"), modelOption("model-b")));

    expect(spoken({ view: AUTO_DEFAULT }, { view: AUTO_DEFAULT, picking: true }, { view: model }))
      .toEqual([[], [], ["Model: Model B"]]);
  });

  it("announces an option that came during a period", () => {
    const listed = after(MANUAL, optionsUpdate(modeOption("default"), modelOption("default")));

    expect(spoken({}, { picking: true }, { view: listed })).toEqual([[], [], ["Model: Default"]]);
  });
});

describe("useChatOptionPicks", () => {
  const PLACE = { tag: "SAGA", task: "SAGA-3", chat: 2 };

  const OPTIONS = "POST /projects/SAGA/tasks/SAGA-3/chats/2/options";

  /** A model and an effort, as Claude sends them. */
  const MODEL_EFFORT = after(CHAT_VIEW_START, optionsUpdate(modelOption("default"), effortOption("low")));

  const REFUSED = refusalReply(422, { kind: "daemon", code: "option-refused", message: "the agent refused the value" });

  afterEach(() => {
    cleanup();
    useNoticeStore.setState({ notices: [] });
  });

  /** The pickers of chat 2 of SAGA-3 over `view`, with each render kept, and the option route answering `reply`. */
  function renderPicks(view: ChatView, reply: TransportReply | Promise<TransportReply>, agent: ChatAgent = "claude", firstName?: string) {
    const renders: ChatOptionPicks[] = [];
    const { requests, transport } = stubTransport({ [OPTIONS]: reply });
    const context = testContext(transport);
    const RouterWrapper = routerWrapper(context);
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: context.queryClient }, createElement(RouterWrapper, null, children));
    const hook = renderHook(
      ({ shown, name }: { shown: ChatView; name: string | undefined }) => {
        const writes = useChatWrites(PLACE);
        const picks = useChatOptionPicks({ ...PLACE, view: shown, agent, ready: true, write: writes.pick, name });
        renders.push(picks);
        return picks;
      },
      { wrapper, initialProps: { shown: view, name: firstName } },
    );

    return {
      requests,
      renders,
      current: () => hook.result.current,
      show: (shown: ChatView, name = firstName) => {
        hook.rerender({ shown, name });
      },
    };
  }

  /** The category of each picker, with `loading` for a picker whose list loads. */
  function line({ picks }: ChatOptionPicks): string[] {
    return picks.map(({ category, option }) => (option === null ? `${category} loading` : `${category} ${option.current}`));
  }

  function pickOf(picks: ChatOptionPicks, category: PickerCategory) {
    return picks.picks.find((one) => one.category === category)!.option!;
  }

  function pickModel(rendered: ReturnType<typeof renderPicks>, value: string): void {
    act(() => {
      rendered.current().pick(pickOf(rendered.current(), "model"), value);
    });
  }

  it("starts its words with the name of the chat, and a new name alone says nothing", () => {
    const announce = vi.spyOn(useNoticeStore.getState(), "announce");
    const rendered = renderPicks(MODEL_EFFORT, REFUSED);

    rendered.show(MODEL_EFFORT, "SAGA-3 chat 2");
    expect(announce).not.toHaveBeenCalled();

    rendered.show(after(MODEL_EFFORT, optionsUpdate(modelOption("model-b"), effortOption("low"))), "SAGA-3 chat 2");
    expect(announce.mock.calls).toEqual([["SAGA-3 chat 2: Model: Model B"]]);
    announce.mockRestore();
  });

  it("loads the Effort picker from the start of a model pick until the log has its answer", async () => {
    const held = heldBack();
    const rendered = renderPicks(MODEL_EFFORT, held.reply);

    expect(line(rendered.current())).toEqual(["model default", "thought_level low"]);
    pickModel(rendered, "model-b");
    await waitFor(() => {
      expect(line(rendered.current())).toEqual(["model default", "thought_level loading"]);
    });
    held.answer(successReply(chatRecord({ seq: 2 })));
    await act(async () => {
      await held.reply;
    });
    expect(line(rendered.current())).toEqual(["model default", "thought_level loading"]);

    rendered.show(after(MODEL_EFFORT, optionsUpdate(modelOption("model-b"), effortOption("high"))));

    expect(line(rendered.current())).toEqual(["model model-b", "thought_level high"]);
  });

  it("loads the Effort picker after the model also when the chat had none, and drops it when the new list has none", async () => {
    const held = heldBack();
    const view = after(CHAT_VIEW_START, optionsUpdate(modeOption("auto"), modelOption("default")));
    const rendered = renderPicks(view, held.reply);

    pickModel(rendered, "model-b");
    await waitFor(() => {
      expect(line(rendered.current())).toEqual(["mode auto", "model default", "thought_level loading"]);
    });
    held.answer(successReply(chatRecord({ seq: 2 })));
    await act(async () => {
      await held.reply;
    });
    rendered.show(after(view, optionsUpdate(modeOption("auto"), modelOption("model-b"))));

    expect(line(rendered.current())).toEqual(["mode auto", "model model-b"]);
  });

  it("shows the old effort list again when the model pick fails", async () => {
    const held = heldBack();
    const rendered = renderPicks(MODEL_EFFORT, held.reply);
    pickModel(rendered, "model-b");
    await waitFor(() => {
      expect(line(rendered.current())).toEqual(["model default", "thought_level loading"]);
    });

    held.answer(REFUSED);

    await waitFor(() => {
      expect(useNoticeStore.getState().notices).toHaveLength(1);
    });
    expect(line(rendered.current())).toEqual(["model default", "thought_level low"]);
  });

  it("does not load the Effort picker for a model change that comes from the log alone", () => {
    const rendered = renderPicks(MODEL_EFFORT, REFUSED);

    rendered.show(after(MODEL_EFFORT, optionsUpdate(modelOption("model-b"), effortOption("high"))));

    expect(line(rendered.current())).toEqual(["model model-b", "thought_level high"]);
    expect(rendered.renders.flatMap(line)).not.toContain("thought_level loading");
  });

  it("names the write of a Codex effort pick Effort, and sends the option id of the agent", async () => {
    const view = after(CHAT_VIEW_START, optionsUpdate(modelOption("default"), codexEffortOption("medium")));
    const rendered = renderPicks(view, REFUSED, "codex");

    act(() => {
      rendered.current().pick(pickOf(rendered.current(), "thought_level"), "high");
    });

    await waitFor(() => {
      expect(useNoticeStore.getState().notices).toEqual([
        expect.objectContaining({ title: "Effort of chat 2 of SAGA-3 did not change." }),
      ]);
    });
    expect(rendered.requests.find(({ method }) => method === "POST")?.body)
      .toEqual(expect.objectContaining({ configId: "reasoning_effort", value: "high" }));
  });
});
