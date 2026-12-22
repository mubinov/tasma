import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { PROTOCOL_VERSION, RequestError } from "@agentclientprotocol/sdk";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import type { AcpObject } from "@tasma/protocol";
import { AgentClosed, connectAgent, errorReason, SessionNotFound, spawnAgent } from "../../src/agents/acp.js";
import type { AgentHandlers } from "../../src/agents/acp.js";
import type { AgentAdapter, AgentLaunch } from "../../src/agents/adapter.js";
import { target, until } from "../helpers.js";
import {
  fakeAgent,
  forever,
  line,
  modelOption,
  modeOption,
  PERMISSION,
  QUESTION,
  SESSION,
  text,
  tooLongLine,
  updateLine,
} from "./fake-agent.js";
import type { Script } from "./fake-agent.js";

const LAUNCH: AgentLaunch = { command: "fake-agent", args: [], env: {} };

const FOLDER = "/srv/alpha";

/** One text block, the prompt of a message with no files. */
function say(words: string): ContentBlock[] {
  return [{ type: "text", text: words }];
}

/** A text, an image and a link to a stored text file, in the order of a prompt. */
const BLOCKS: ContentBlock[] = [
  { type: "text", text: "Read the notes" },
  { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
  { type: "resource_link", uri: "file:///srv/alpha/notes.txt", name: "notes.txt", mimeType: "text/plain", size: 25 },
];

type Seen
  = | { update: AcpObject }
    | { permission: AcpObject }
    | { question: AcpObject }
    | { cancelled: AcpObject };

/** Handlers that record each call in `seen`, and answer a request when `reply` gives an answer for it. */
function recorder(reply: (params: AcpObject) => AcpObject | undefined = () => undefined) {
  const seen: Seen[] = [];
  function ask(kind: "permission" | "question") {
    return (params: AcpObject, answer: (result: AcpObject) => void) => {
      seen.push(kind === "permission" ? { permission: params } : { question: params });
      const result = reply(params);
      if (result !== undefined) answer(result);
      return () => seen.push({ cancelled: params });
    };
  }
  const handlers: AgentHandlers = {
    update: (update) => seen.push({ update }),
    permission: ask("permission"),
    question: ask("question"),
  };
  return { seen, handlers };
}

async function started(script: Script = {}, handlers = recorder().handlers) {
  const fake = fakeAgent(script).spawn(LAUNCH, FOLDER);
  const connection = connectAgent(fake.stream, handlers);
  await connection.initialize();
  const session = await connection.create(FOLDER, []);
  return { fake, connection, session };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise did not reject");
}

describe("connectAgent", () => {
  it("declares the form questions, the subagents and the terminal output, and opens a session in the folder", async () => {
    const { fake, session } = await started();

    expect(session.sessionId).toBe(SESSION);
    expect(fake.initialize).toEqual({
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        elicitation: { form: {} },
        subagents: {},
        _meta: { terminal_output: true },
        // A default the schema check of the agent's SDK adds.
        auth: { terminal: false },
      },
    });
    expect(fake.newSession).toEqual({ cwd: FOLDER, mcpServers: [] });
  });

  it("opens a stored session again with session/resume in the folder, and prompts in it", async () => {
    const fake = fakeAgent().spawn(LAUNCH, FOLDER);
    const connection = connectAgent(fake.stream, recorder().handlers);
    await connection.initialize();

    const session = await connection.resume(FOLDER, [], "session-7");
    await session.prompt(say("Go on"));

    expect(session.sessionId).toBe("session-7");
    expect(fake.resumes).toEqual([{ sessionId: "session-7", cwd: FOLDER, mcpServers: [] }]);
    expect(fake.newSession).toBeUndefined();
    expect(fake.prompts).toEqual([{ sessionId: "session-7", prompt: [{ type: "text", text: "Go on" }] }]);
  });

  it("sends the meta of a new and of a resumed session as _meta", async () => {
    const fake = fakeAgent().spawn(LAUNCH, FOLDER);
    const connection = connectAgent(fake.stream, recorder().handlers);
    await connection.initialize();
    const meta = { systemPrompt: { append: "Mark each command." } };

    await connection.create(FOLDER, [], meta);
    await connection.resume(FOLDER, [], "session-7", meta);

    expect(fake.newSession).toEqual({ cwd: FOLDER, mcpServers: [], _meta: meta });
    expect(fake.resumes).toEqual([{ sessionId: "session-7", cwd: FOLDER, mcpServers: [], _meta: meta }]);
  });

  it("appends a text to the system prompt of a new and of a resumed session in the systemPrompt field, with or without _meta", async () => {
    const fake = fakeAgent().spawn(LAUNCH, FOLDER);
    const connection = connectAgent(fake.stream, recorder().handlers);
    await connection.initialize();
    const meta = { other: { kept: true } };
    const systemPrompt = { mode: "append", content: [{ type: "text", text: "The project is ALPHA." }] };

    await connection.create(FOLDER, [], meta, "The project is ALPHA.");
    await connection.resume(FOLDER, [], "session-7", undefined, "The project is ALPHA.");

    expect(fake.newSession).toEqual({ cwd: FOLDER, mcpServers: [], _meta: meta, systemPrompt });
    expect(fake.resumes).toEqual([{ sessionId: "session-7", cwd: FOLDER, mcpServers: [], systemPrompt }]);
  });

  it("sends the folders as additionalDirectories of a new and of a resumed session, and no key with no folders", async () => {
    const fake = fakeAgent().spawn(LAUNCH, FOLDER);
    const connection = connectAgent(fake.stream, recorder().handlers);
    await connection.initialize();
    const folders = ["/srv/alpha/.chats/1/attachments"];

    await connection.create(FOLDER, folders);
    await connection.resume(FOLDER, folders, "session-7");
    await connection.resume(FOLDER, [], "session-8");

    expect(fake.newSession).toEqual({ cwd: FOLDER, mcpServers: [], additionalDirectories: folders });
    expect(fake.resumes).toEqual([
      { sessionId: "session-7", cwd: FOLDER, mcpServers: [], additionalDirectories: folders },
      { sessionId: "session-8", cwd: FOLDER, mcpServers: [] },
    ]);
  });

  it("rejects a resume with SessionNotFound when the agent has no such session, and then creates one", async () => {
    const fake = fakeAgent({
      async resume() {
        throw RequestError.resourceNotFound("session-7");
      },
    }).spawn(LAUNCH, FOLDER);
    const connection = connectAgent(fake.stream, recorder().handlers);
    await connection.initialize();

    const error = await rejection(connection.resume(FOLDER, [], "session-7"));
    const session = await connection.create(FOLDER, []);

    expect(error).toBeInstanceOf(SessionNotFound);
    expect(error).toMatchObject({ message: "the agent has no session session-7" });
    expect(session.sessionId).toBe(SESSION);
    expect(fake.newSession).toEqual({ cwd: FOLDER, mcpServers: [] });
  });

  it("rejects a resume with the error of the agent for another refusal", async () => {
    const fake = fakeAgent({
      async resume() {
        throw RequestError.authRequired();
      },
    }).spawn(LAUNCH, FOLDER);
    const connection = connectAgent(fake.stream, recorder().handlers);
    await connection.initialize();

    const error = await rejection(connection.resume(FOLDER, [], "session-7"));

    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ code: -32000 });
  });

  it("gives the config options of a new and of a resumed session", async () => {
    const fake = fakeAgent({ configOptions: [modeOption(), modelOption()] }).spawn(LAUNCH, FOLDER);
    const connection = connectAgent(fake.stream, recorder().handlers);
    await connection.initialize();

    const created = await connection.create(FOLDER, []);
    const resumed = await connection.resume(FOLDER, [], "session-7");

    expect(created.configOptions).toEqual([modeOption(), modelOption()]);
    expect(resumed.configOptions).toEqual([modeOption(), modelOption()]);
  });

  it.each([
    ["absent", {}],
    ["null", { configOptions: null }],
  ])("gives no config options when the field is %s", async (_name, field) => {
    const fake = fakeAgent({
      newSession: async () => ({ sessionId: SESSION, ...field }),
      resume: async () => field,
    }).spawn(LAUNCH, FOLDER);
    const connection = connectAgent(fake.stream, recorder().handlers);
    await connection.initialize();

    expect((await connection.create(FOLDER, [])).configOptions).toEqual([]);
    expect((await connection.resume(FOLDER, [], "session-7")).configOptions).toEqual([]);
  });

  it("sets a config option with the session id, and gives the list of the answer after the updates before it", async () => {
    const { seen, handlers } = recorder();
    const { fake, session } = await started({ configOptions: [modeOption(), modelOption()] }, handlers);

    const options = await session.setConfigOption("mode", "acceptEdits");

    expect(fake.configSets).toEqual([{ sessionId: SESSION, configId: "mode", value: "acceptEdits" }]);
    expect(options).toEqual([modeOption("acceptEdits"), modelOption()]);
    expect(seen).toEqual([{ update: { sessionUpdate: "current_mode_update", currentModeId: "acceptEdits" } }]);
  });

  it("rejects a set that the agent refuses with the error of the agent", async () => {
    const { session } = await started({ configOptions: [modeOption()] });

    const error = await rejection(session.setConfigOption("mode", "fast"));

    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ code: -32603, data: { details: "Invalid value for config option mode: fast" } });
  });

  it("rejects a set with AgentClosed when the connection closes", async () => {
    const { fake, session } = await started({ setConfigOption: () => forever() });

    const set = rejection(session.setConfigOption("mode", "auto"));
    await until(() => fake.configSets.length === 1, "the agent got the set");
    fake.exit({ code: 0, signal: null });

    expect(await set).toBeInstanceOf(AgentClosed);
  });

  it("sends a prompt as one text block, and gives the stop reason after the updates of the turn", async () => {
    const { seen, handlers } = recorder();
    const { fake, session } = await started({
      async prompt(_params, agent) {
        void agent.update(text("one"));
        void agent.update(text("two"));
        return { stopReason: "max_tokens" };
      },
    }, handlers);

    const result = await session.prompt(say("Build the parser"));

    expect(fake.prompts).toEqual([{ sessionId: SESSION, prompt: [{ type: "text", text: "Build the parser" }] }]);
    expect(result).toEqual({ stopReason: "max_tokens" });
    expect(seen).toEqual([{ update: text("one") }, { update: text("two") }]);
  });

  it("sends the blocks of a prompt and of a steer unchanged", async () => {
    const { fake, session } = await started();

    await session.prompt(BLOCKS);
    await session.steer(BLOCKS);

    expect(fake.prompts).toEqual([{ sessionId: SESSION, prompt: BLOCKS }]);
    expect(fake.steers.map(({ prompt }) => prompt)).toEqual([BLOCKS]);
  });

  it("steers the turn with _session/steering, one text block and a prompt asked for when no turn runs", async () => {
    const { fake, session } = await started();

    await session.steer(say("Use the other parser"));

    expect(fake.steers).toEqual([{
      sessionId: SESSION,
      prompt: [{ type: "text", text: "Use the other parser" }],
      _meta: { steering: { idleBehavior: "promptRequired" } },
    }]);
  });

  it.each([
    ["injected", { outcome: "injected" }, "injected"],
    ["promptRequired", { outcome: "promptRequired", reason: "noRunningTurn" }, "prompt-required"],
  ] as const)("gives the steering answer %s as %s", async (_outcome, answer, result) => {
    const { session } = await started({ steer: async () => answer });

    await expect(session.steer(say("Use the other parser"))).resolves.toBe(result);
  });

  it("rejects a steering answer with another outcome, and names it", async () => {
    const { session } = await started({ steer: async () => ({ outcome: "startedNewTurn" }) });

    await expect(session.steer(say("Use the other parser"))).rejects.toThrow("startedNewTurn");
  });

  it("rejects a steer that the agent refuses with the error of the agent", async () => {
    const { session } = await started({ steer: () => Promise.reject(RequestError.internalError(undefined, "the session ended")) });

    const error = await rejection(session.steer(say("Use the other parser")));

    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ code: -32603 });
  });

  it("rejects a steer with AgentClosed when the connection closes", async () => {
    const { fake, session } = await started({ steer: () => forever() });

    const steered = rejection(session.steer(say("Use the other parser")));
    await until(() => fake.steers.length === 1, "the agent got the steer");
    fake.exit({ code: 0, signal: null });

    expect(await steered).toBeInstanceOf(AgentClosed);
  });

  it("closes the session with session/close and the session id, and resolves at the answer", async () => {
    const { fake, session } = await started();

    await session.close();

    expect(fake.closes).toEqual([{ sessionId: SESSION }]);
  });

  it("rejects a close that the agent refuses with the error of the agent", async () => {
    const { session } = await started({ close: () => Promise.reject(new Error("a background terminal did not stop")) });

    const error = await rejection(session.close());

    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ code: -32603, data: { details: "a background terminal did not stop" } });
  });

  it("rejects a close with AgentClosed when the connection closes, and when it is closed", async () => {
    const { fake, session } = await started({ close: () => forever() });

    const closed = rejection(session.close());
    await until(() => fake.closes.length === 1, "the agent got the close");
    fake.exit({ code: 0, signal: null });

    expect(await closed).toBeInstanceOf(AgentClosed);
    expect(await rejection(session.close())).toBeInstanceOf(AgentClosed);
  });

  it("hands each permission request and question to its handler, and the answer to the agent", async () => {
    const granted = { outcome: { outcome: "selected", optionId: "allow" } };
    const replied = { action: "accept", content: { parser: "peg" } };
    const { seen, handlers } = recorder((params) => ("toolCall" in params ? granted : replied));
    const answers: unknown[] = [];
    const { session } = await started({
      async prompt(_params, agent) {
        answers.push(await agent.permission());
        answers.push(await agent.question());
        return { stopReason: "end_turn" };
      },
    }, handlers);

    await session.prompt(say("Build the parser"));

    expect(seen).toEqual([{ permission: PERMISSION }, { question: QUESTION }]);
    expect(answers).toEqual([granted, replied]);
  });

  it("calls the cancellation of a request the agent cancels, and answers the agent with a cancel", async () => {
    const { seen, handlers } = recorder();
    const cancel = new AbortController();
    let outcome: unknown;
    const { session } = await started({
      async prompt(_params, agent) {
        const asked = agent.permission({}, cancel.signal);
        await until(() => seen.length === 1, "the permission request reached the client");
        cancel.abort();
        outcome = await rejection(asked);
        return { stopReason: "cancelled" };
      },
    }, handlers);

    await session.prompt(say("Build the parser"));

    expect(seen).toEqual([{ permission: PERMISSION }, { cancelled: PERMISSION }]);
    expect(outcome).toMatchObject({ code: -32800 });
  });

  it("does not call the cancellation of an open request when the connection closes", async () => {
    const { seen, handlers } = recorder();
    const { fake, session } = await started({
      async prompt(_params, agent) {
        void agent.question();
        return forever();
      },
    }, handlers);
    const turn = rejection(session.prompt(say("Build the parser")));
    await until(() => seen.length === 1, "the question reached the client");

    fake.exit({ code: 0, signal: null });
    await turn;

    expect(seen).toEqual([{ question: QUESTION }]);
  });

  it("sends session/cancel with the session id", async () => {
    const { fake, session } = await started();

    session.cancel();

    await until(() => fake.cancels.length === 1, "the agent got the cancel");
    expect(fake.cancels).toEqual([{ sessionId: SESSION }]);
  });

  it("sends session/cancel with the id of a subagent", async () => {
    const { fake, session } = await started();

    session.cancelSubagent("child-1");

    await until(() => fake.cancels.length === 1, "the agent got the cancel");
    expect(fake.cancels).toEqual([{ sessionId: "child-1" }]);
  });

  it("gives each update with the id of its session", async () => {
    const ids: string[] = [];
    const { fake } = await started({}, { ...recorder().handlers, update: (_update, sessionId) => ids.push(sessionId) });

    await fake.update(text("one"));
    await fake.update(text("two"), "child-1");

    await until(() => ids.length === 2, "the updates reached the client");
    expect(ids).toEqual([SESSION, "child-1"]);
  });

  it("cancels after the connection closed with no throw and no unhandled rejection", async () => {
    const { fake, connection, session } = await started();
    fake.exit({ code: 0, signal: null });
    await connection.closed;
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    onTestFinished(() => {
      process.off("unhandledRejection", unhandled);
    });

    expect(() => session.cancel()).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));

    expect(unhandled).not.toHaveBeenCalled();
    expect(fake.cancels).toEqual([]);
  });

  it("closes after the handlers of every message sent before the end", async () => {
    const { seen, handlers } = recorder();
    const { fake, connection } = await started({}, handlers);

    fake.raw(updateLine(text("a")) + updateLine(text("b")));
    fake.exit({ code: 1, signal: null });
    await connection.closed;

    expect(seen).toEqual([{ update: text("a") }, { update: text("b") }]);
  });

  describe("keeps the wire order", () => {
    it("of a question and an update that arrive together", async () => {
      const { seen, handlers } = recorder();
      const { fake } = await started({}, handlers);

      fake.raw(line({ id: "q-1", method: "elicitation/create", params: QUESTION })
        + updateLine(text("after")));
      await until(() => seen.length === 2, "both messages reached the client");

      expect(seen).toEqual([{ question: QUESTION }, { update: text("after") }]);
    });

    it("of a permission request and an update that arrive together", async () => {
      const { seen, handlers } = recorder();
      const { fake } = await started({}, handlers);

      fake.raw(line({ id: "p-1", method: "session/request_permission", params: PERMISSION })
        + updateLine(text("after")));
      await until(() => seen.length === 2, "both messages reached the client");

      expect(seen).toEqual([{ permission: PERMISSION }, { update: text("after") }]);
    });

    it("of an update and a cancellation that arrive together", async () => {
      const { seen, handlers } = recorder();
      const { fake } = await started({}, handlers);
      fake.raw(line({ id: "p-1", method: "session/request_permission", params: PERMISSION }));
      await until(() => seen.length === 1, "the permission request reached the client");

      fake.raw(updateLine(text("before"))
        + line({ method: "$/cancel_request", params: { requestId: "p-1" } }));
      await until(() => seen.length === 3, "both messages reached the client");

      expect(seen).toEqual([{ permission: PERMISSION }, { update: text("before") }, { cancelled: PERMISSION }]);
    });

    it("of an update and the prompt result right after it", async () => {
      const { seen, handlers } = recorder();
      const { session } = await started({
        async prompt(_params, agent) {
          agent.raw(updateLine(text("last")));
          return { stopReason: "end_turn" };
        },
      }, handlers);

      await session.prompt(say("Build the parser"));

      expect(seen).toEqual([{ update: text("last") }]);
    });
  });

  describe("rejects", () => {
    it("with AgentClosed when the process ends during a prompt", async () => {
      const { session } = await started({
        async prompt(_params, agent) {
          agent.exit({ code: 1, signal: null });
          return forever();
        },
      });

      expect(await rejection(session.prompt(say("Build the parser")))).toBeInstanceOf(AgentClosed);
    });

    it("with AgentClosed when the process is gone before the session starts", async () => {
      const fake = fakeAgent().spawn(LAUNCH, FOLDER);
      fake.exit({ error: new Error("spawn fake-agent ENOENT") });

      expect(await rejection(connectAgent(fake.stream, recorder().handlers).initialize())).toBeInstanceOf(AgentClosed);
    });

    it("with AgentClosed when the client closes the connection on a message it refuses", async () => {
      const { session } = await started({
        async prompt(_params, agent) {
          agent.raw(tooLongLine());
          return forever();
        },
      });

      expect(await rejection(session.prompt(say("Build the parser")))).toBeInstanceOf(AgentClosed);
    });

    it("with the error of the agent while the connection is open", async () => {
      const fake = fakeAgent({
        async newSession() {
          throw RequestError.authRequired();
        },
      }).spawn(LAUNCH, FOLDER);

      const connection = connectAgent(fake.stream, recorder().handlers);
      await connection.initialize();
      const error = await rejection(connection.create(FOLDER, []));

      expect(error).toBeInstanceOf(RequestError);
      expect(error).toMatchObject({ code: -32000 });
    });

    it("a prompt with the error of the agent while the connection is open", async () => {
      const { session } = await started({
        async prompt() {
          throw RequestError.internalError({ details: "the model is gone" });
        },
      });

      const error = await rejection(session.prompt(say("Build the parser")));

      expect(error).toBeInstanceOf(RequestError);
      expect(error).toMatchObject({ code: -32603, data: { details: "the model is gone" } });
    });
  });
});

describe("spawnAgent", () => {
  /** A script that stays alive after its stdin closes. */
  const STUBBORN = "process.stdin.resume(); setInterval(() => {}, 1000);";

  function node(script: string, env: Record<string, string> = {}): AgentLaunch {
    return { command: process.execPath, args: ["-e", script], env };
  }

  function isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  it("runs the launch in the folder with its environment, over stdin and stdout", async () => {
    const dir = await target();
    const echo = `
      const lines = require("node:readline").createInterface({ input: process.stdin });
      lines.on("line", (text) => {
        const { method } = JSON.parse(text);
        const params = { method, cwd: process.cwd(), value: process.env.TASMA_TEST_VALUE };
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "echo", params }) + "\\n");
      });
    `;
    const agent = spawnAgent(node(echo, { TASMA_TEST_VALUE: "kept" }), dir);
    const writer = agent.stream.writable.getWriter();
    const reader = agent.stream.readable.getReader();

    await writer.write({ jsonrpc: "2.0", method: "ping" });
    const { value } = await reader.read();

    expect(value).toEqual({
      jsonrpc: "2.0",
      method: "echo",
      params: { method: "ping", cwd: await realpath(dir), value: "kept" },
    });
    writer.releaseLock();
    reader.releaseLock();
    await agent.end();
    expect(await agent.ended).toEqual({ code: 0, signal: null });
  });

  it("gives the exit code of a process that ends by itself", async () => {
    const agent = spawnAgent(node("process.exit(3)"), await target());

    expect(await agent.ended).toEqual({ code: 3, signal: null });
    await agent.end();
  });

  it("refuses the writes to a process that ends under them through the stream alone", async () => {
    const agent = spawnAgent(node("setTimeout(() => process.exit(0), 50)"), await target());
    const writer = agent.stream.writable.getWriter();
    const message = { jsonrpc: "2.0" as const, method: "fill", params: { pad: "x".repeat(65_536) } };

    let refused: unknown;
    while (refused === undefined) await writer.write(message).catch((error: unknown) => (refused = error));

    expect(refused).toMatchObject({ code: expect.stringMatching(/^(EPIPE|ABORT_ERR)$/) as string });
    await agent.ended;
  });

  it("kills a process that does not exit after its stdin closes", async () => {
    const agent = spawnAgent(node(STUBBORN), await target());

    await agent.end();

    expect(await agent.ended).toEqual({ code: null, signal: "SIGKILL" });
  }, 10_000);

  it("kills the children of the process with it", async () => {
    const parent = `
      const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "child", params: { pid: child.pid } }) + "\\n");
      ${STUBBORN}
    `;
    const agent = spawnAgent(node(parent), await target());
    const reader = agent.stream.readable.getReader();
    const { params } = (await reader.read()).value as { params: { pid: number } };
    onTestFinished(() => {
      if (isAlive(params.pid)) process.kill(params.pid, "SIGKILL");
    });
    reader.releaseLock();

    await agent.end();

    expect(await agent.ended).toEqual({ code: null, signal: "SIGKILL" });
    await until(() => !isAlive(params.pid), "the child of the process ended");
  }, 10_000);

  it("kills the process alone when its group cannot be signalled", async () => {
    const kill = process.kill.bind(process);
    const groupKill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid < 0) throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
      return kill(pid, signal);
    });
    onTestFinished(() => groupKill.mockRestore());
    const agent = spawnAgent(node(STUBBORN), await target());

    await agent.end();

    expect(groupKill.mock.calls.filter(([pid, signal]) => pid < 0 && signal === "SIGKILL"))
      .toEqual([[expect.any(Number), "SIGKILL"]]);
    expect(await agent.ended).toEqual({ code: null, signal: "SIGKILL" });
  }, 10_000);

  describe("waits for the group of the process after its exit", () => {
    /**
     * A process that starts a child in its own group, which ends after
     * `childMs` or never, writes the pid of the child, and exits with code 3
     * by itself or with code 0 when its stdin closes.
     */
    function withChild(childMs: number | "never", exit: "itself" | "at-end"): AgentLaunch {
      const life = childMs === "never" ? "setInterval(() => {}, 1000)" : `setTimeout(() => {}, ${childMs})`;
      const script = `
        const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(life)}], { stdio: "ignore" });
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "child", params: { pid: child.pid } }) + "\\n");
        ${exit === "itself" ? "setTimeout(() => process.exit(3), 50);" : "process.stdin.on(\"end\", () => process.exit(0)); process.stdin.resume();"}
      `;
      return node(script);
    }

    async function childOf(agent: ReturnType<typeof spawnAgent>): Promise<number> {
      const reader = agent.stream.readable.getReader();
      const { params } = (await reader.read()).value as { params: { pid: number } };
      reader.releaseLock();
      onTestFinished(() => {
        if (isAlive(params.pid)) process.kill(params.pid, "SIGKILL");
      });
      return params.pid;
    }

    function kills() {
      const kill = vi.spyOn(process, "kill");
      onTestFinished(() => kill.mockRestore());
      return () => kill.mock.calls.filter(([, signal]) => signal === "SIGKILL");
    }

    it("resolves the end after a child that ends by itself, and kills nothing", async () => {
      const killed = kills();
      const agent = spawnAgent(withChild(600, "at-end"), await target());
      const child = await childOf(agent);
      const started = Date.now();

      await agent.end();

      expect(isAlive(child)).toBe(false);
      expect(Date.now() - started).toBeGreaterThanOrEqual(300);
      expect(await agent.ended).toEqual({ code: 0, signal: null });
      expect(killed()).toEqual([]);
    }, 10_000);

    it("kills a child that does not end when the grace time ends", async () => {
      const killed = kills();
      const agent = spawnAgent(withChild("never", "at-end"), await target());
      const child = await childOf(agent);

      await agent.end();

      expect(await agent.ended).toEqual({ code: 0, signal: null });
      expect(killed()).toEqual([[expect.any(Number), "SIGKILL"]]);
      await until(() => !isAlive(child), "the child of the process ended");
    }, 10_000);

    it("waits the same way after an exit that end() did not cause, and gives the exit before", async () => {
      const agent = spawnAgent(withChild(600, "itself"), await target());
      const child = await childOf(agent);

      expect(await agent.exited).toEqual({ code: 3, signal: null });
      expect(isAlive(child)).toBe(true);
      expect(await agent.ended).toEqual({ code: 3, signal: null });
      expect(isAlive(child)).toBe(false);
      await agent.end();
    }, 10_000);
  });

  it("gives the error of a process that cannot start", async () => {
    const dir = await target();
    const agent = spawnAgent({ command: join(dir, "missing-agent"), args: [], env: {} }, dir);

    const end = await agent.ended;

    expect(end).toMatchObject({ error: { code: "ENOENT" } });
    await agent.end();
  });

  it("gives the error of a process that the spawn refuses at once, and a closed connection", async () => {
    const dir = await target();
    const agent = spawnAgent(node("", { TASMA_TEST_PAD: "x".repeat(4 * 1024 * 1024) }), dir);
    const connection = connectAgent(agent.stream, recorder().handlers);

    expect(await agent.ended).toMatchObject({ error: { code: "E2BIG" } });
    expect(await rejection(connection.initialize())).toBeInstanceOf(AgentClosed);
    await connection.closed;
    await agent.end();
  });

  it("closes the connection after the messages a process wrote before its exit", async () => {
    const { seen, handlers } = recorder();
    const write = Array.from({ length: 50 }, (_, n) => `process.stdout.write(${JSON.stringify(updateLine(text(`n${n}`)))});`);
    const agent = spawnAgent(node(`${write.join("")} process.exit(3);`), await target());

    await connectAgent(agent.stream, handlers).closed;

    expect(seen).toHaveLength(50);
    expect(seen.at(-1)).toEqual({ update: text("n49") });
    expect(await agent.ended).toEqual({ code: 3, signal: null });
  });

  it("closes the connection of a process that cannot start", async () => {
    const dir = await target();
    const agent = spawnAgent({ command: join(dir, "missing-agent"), args: [], env: {} }, dir);

    await connectAgent(agent.stream, recorder().handlers).closed;

    expect(await agent.ended).toMatchObject({ error: { code: "ENOENT" } });
  });

  it("starts the process in a group of its own, out of reach of the signals of a terminal", async () => {
    const report = `
      let own = true;
      try { process.kill(-process.pid, 0); } catch { own = false; }
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "group", params: { own } }) + "\\n");
      process.stdin.resume();
    `;
    const agent = spawnAgent(node(report), await target());
    const reader = agent.stream.readable.getReader();

    expect((await reader.read()).value).toEqual({ jsonrpc: "2.0", method: "group", params: { own: true } });
    reader.releaseLock();
    await agent.end();
  });

  it("ends a process one time for any number of calls", async () => {
    const agent = spawnAgent(node("process.stdin.resume();"), await target());

    const first = agent.end();

    expect(agent.end()).toBe(first);
    await first;
  });
});

describe("errorReason", () => {
  const adapter = { notLoggedIn: "Log in to the agent first" } as AgentAdapter;

  it.each<[string, unknown, string]>([
    ["the login text for a refusal that asks for a login", RequestError.authRequired(), "Log in to the agent first"],
    ["the details of an error of a handler", RequestError.internalError({ details: "the model is gone" }), "the model is gone"],
    [
      "the message of the data of an error with no details",
      RequestError.internalError({ message: "You have reached the usage limit of your plan.", codexErrorInfo: "usageLimitExceeded" }),
      "You have reached the usage limit of your plan.",
    ],
    ["the details before the message", RequestError.internalError({ details: "the turn failed", message: "a turn error" }), "the turn failed"],
    [
      "the data of a refusal whose data is a string",
      RequestError.invalidRequest("The current model does not support image input"),
      "The current model does not support image input",
    ],
    [
      "the details of an error of a handler whose details name a lost thread",
      RequestError.internalError({ details: "no rollout found for thread id 0f6e9d42" }),
      "no rollout found for thread id 0f6e9d42",
    ],
    ["the message of a refusal whose data is an empty string", new RequestError(-32600, "Invalid request", ""), "Invalid request"],
    ["the message of an error with neither", new RequestError(-32603, "Internal error", { reason: "unknown" }), "Internal error"],
    ["the message of an error with no data", new Error("the pipe broke"), "the pipe broke"],
  ])("gives %s", (_case, error, reason) => {
    expect(errorReason(adapter, error)).toBe(reason);
  });
});
