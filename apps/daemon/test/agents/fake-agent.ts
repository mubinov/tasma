// A fake ACP agent on the agent side of the SDK, over in-memory byte streams
// through `ndJsonStream`, so the client runs the transport code a real chat
// runs.

import { agent, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type {
  AgentContext,
  CancelNotification,
  CloseSessionRequest,
  CloseSessionResponse,
  ContentBlock,
  CreateElicitationRequest,
  InitializeRequest,
  JsonRpcId,
  NewSessionRequest,
  NewSessionResponse,
  PromptRequest,
  PromptResponse,
  RequestPermissionRequest,
  ResumeSessionRequest,
  ResumeSessionResponse,
  SessionConfigOption,
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
  SessionUpdate,
} from "@agentclientprotocol/sdk";
import type { AgentEnd, AgentProcess } from "../../src/agents/acp.js";
import type { AgentLaunch } from "../../src/agents/adapter.js";

export const SESSION = "session-1";

/** The params of a `_session/steering` request. */
export type SteerRequest = { sessionId: string; prompt: ContentBlock[]; _meta?: Record<string, unknown> };

/** The answer of the adapter of Claude to a steering request. */
export type SteerResponse = { outcome: string; reason?: string };

/** One direction of a pipe: what the writer side writes, the reader side reads. */
function pipe() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const readable = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started;
    },
    cancel() {
      closed = true;
    },
  });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      if (closed) throw new Error("the pipe is closed");
      controller.enqueue(chunk);
    },
  });
  return {
    readable,
    writable,
    push(text: string): void {
      if (!closed) controller.enqueue(encoder.encode(text));
    },
    close(): void {
      if (closed) return;
      closed = true;
      controller.close();
    },
  };
}

export type FakeProcess = AgentProcess & {
  launch: AgentLaunch;
  folder: string;
  initialize?: InitializeRequest;
  newSession?: NewSessionRequest;
  /** The params of each `session/resume`. */
  resumes: ResumeSessionRequest[];
  prompts: PromptRequest[];
  /** The JSON-RPC id of each prompt, in the order of `prompts`. */
  promptIds: JsonRpcId[];
  /** The params of each `session/cancel` notification. */
  cancels: CancelNotification[];
  /** The params of each `_session/steering` request. */
  steers: SteerRequest[];
  /** The params of each `session/set_config_option`. */
  configSets: SetSessionConfigOptionRequest[];
  /** The params of each `session/close`. */
  closes: CloseSessionRequest[];
  /** The config options of the session, which `configOptions` of the script starts and each accepted set changes. */
  configOptions: SessionConfigOption[];
  /** The calls of `end()`, which ends the process one time and exits with code 0. */
  endCalls: number;
  /** The end of the other processes of the group, which `ended` waits for after the exit. */
  group: Promise<void>;
  /** The agent side of the connection, once the client has connected. */
  client: AgentContext;
  /**
   * Sends one update of `sessionId`, the main session by default, to the
   * client. Rejects when the connection is closed.
   */
  update(update: SessionUpdate, sessionId?: string): Promise<void>;
  permission(params?: Partial<RequestPermissionRequest>, signal?: AbortSignal): Promise<unknown>;
  question(params?: Partial<CreateElicitationRequest>, signal?: AbortSignal): Promise<unknown>;
  /** Writes text to the client as it is, as a broken agent would. */
  raw(text: string): void;
  /** Ends the process: both pipes close, `exited` gives `end`, and `ended` gives it after `group`. */
  exit(end: AgentEnd): void;
};

/** What the fake agent does. A handler that never settles keeps its request open. */
export type Script = {
  newSession?(params: NewSessionRequest, fake: FakeProcess): Promise<NewSessionResponse>;
  /** Without it, every resume succeeds. An agent with no such session refuses with `RequestError.resourceNotFound`. */
  resume?(params: ResumeSessionRequest, fake: FakeProcess): Promise<ResumeSessionResponse>;
  prompt?(params: PromptRequest, fake: FakeProcess): Promise<PromptResponse>;
  /** Runs at each `session/cancel`, for example to end the running prompt with `cancelled`. */
  cancel?(params: CancelNotification, fake: FakeProcess): void;
  /** Without it, every steering request answers `injected`. */
  steer?(params: SteerRequest, fake: FakeProcess): Promise<SteerResponse>;
  /** The options that a new and a resumed session answer with, when the script has no hook for them. */
  configOptions?: SessionConfigOption[];
  /** Without it, the set acts as `actAsAdapter` does. */
  setConfigOption?(params: SetSessionConfigOptionRequest, fake: FakeProcess): Promise<SetSessionConfigOptionResponse>;
  /** Without it, every `session/close` answers at once. */
  close?(params: CloseSessionRequest, fake: FakeProcess): Promise<CloseSessionResponse>;
};

/** The modes of Claude in a select option of category `mode`. */
export function modeOption(current = "default"): SessionConfigOption {
  return {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: current,
    options: ["default", "acceptEdits", "plan", "auto", "bypassPermissions"].map((value) => ({ value, name: value })),
  };
}

/** The modes of Codex in a select option of category `mode`. */
export function codexModeOption(current = "agent"): SessionConfigOption {
  return {
    id: "mode",
    name: "Approval Preset",
    category: "mode",
    type: "select",
    currentValue: current,
    options: ["read-only", "workspace-write", "agent", "agent-full-access"].map((value) => ({ value, name: value })),
  };
}

/** The collaboration modes of Codex. */
export function collaborationModeOption(current = "default"): SessionConfigOption {
  return {
    id: "collaboration_mode",
    name: "Collaboration Mode",
    category: "collaboration_mode",
    type: "select",
    currentValue: current,
    options: ["default", "plan"].map((value) => ({ value, name: value })),
  };
}

/** A select option of category `model` whose values are in groups. */
export function modelOption(current = "small"): SessionConfigOption {
  return {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: current,
    options: [
      { group: "fast", name: "Fast", options: [{ value: "small", name: "Small" }] },
      { group: "deep", name: "Deep", options: [{ value: "large", name: "Large" }] },
    ],
  };
}

function valuesOf(option: SessionConfigOption | undefined): string[] {
  if (option?.type !== "select") return [];
  return option.options.flatMap((entry) => ("group" in entry ? entry.options : [entry]).map((one) => one.value));
}

/**
 * Sets the value as the adapter of Claude does: a refusal is a plain error,
 * and a mode change sends `current_mode_update` before the answer.
 */
export async function actAsAdapter(
  params: SetSessionConfigOptionRequest,
  fake: FakeProcess,
): Promise<SetSessionConfigOptionResponse> {
  const { configId } = params;
  const value = String(params.value);
  const option = fake.configOptions.find((one) => one.id === configId);
  if (!valuesOf(option).includes(value)) throw new Error(`Invalid value for config option ${configId}: ${value}`);
  fake.configOptions = fake.configOptions.map((one) =>
    one.id === configId && one.type === "select" ? { ...one, currentValue: value } : one);
  if (option?.category === "mode") await fake.update({ sessionUpdate: "current_mode_update", currentModeId: value });
  return { configOptions: fake.configOptions };
}

export const PERMISSION: RequestPermissionRequest = {
  sessionId: SESSION,
  toolCall: { toolCallId: "call-1", title: "Run the build" },
  options: [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject_once" },
  ],
};

export const QUESTION: CreateElicitationRequest = {
  sessionId: SESSION,
  mode: "form",
  message: "Which parser?",
  requestedSchema: { type: "object", properties: { parser: { type: "string" } } },
};

export function text(chunk: string): SessionUpdate {
  return { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } };
}

/** One JSON-RPC message as a line of the wire. */
export function line(message: object): string {
  return `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;
}

/** A line over the 32 MiB that the SDK reads as one message: the client closes the connection at it. */
export function tooLongLine(): string {
  return `${"x".repeat(32 * 1024 * 1024 + 1)}\n`;
}

/** A session update as a line of the wire. */
export function updateLine(update: SessionUpdate): string {
  return line({ method: "session/update", params: { sessionId: SESSION, update } });
}

/** Keeps the params as the client sent them: the schema of the SDK drops each field it does not know. */
function asSent<Params>(params: unknown): Params {
  return params as Params;
}

/** A promise that never settles: a request of the agent that stays open. */
export function forever<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

/**
 * A spawn whose processes are fake agents that run `script`. Every process it
 * starts is in `processes`, in start order.
 */
export function fakeAgent(script: Script = {}): {
  spawn: (launch: AgentLaunch, folder: string) => FakeProcess;
  processes: FakeProcess[];
} {
  const processes: FakeProcess[] = [];

  function spawn(launch: AgentLaunch, folder: string): FakeProcess {
    const toAgent = pipe();
    const toClient = pipe();
    let settle!: (end: AgentEnd) => void;
    const exited = new Promise<AgentEnd>((resolve) => (settle = resolve));
    const ended = exited.then(async (end) => {
      await fake.group;
      return end;
    });
    let ending: Promise<void> | undefined;

    const fake: FakeProcess = {
      launch,
      folder,
      resumes: [],
      prompts: [],
      promptIds: [],
      cancels: [],
      steers: [],
      configSets: [],
      closes: [],
      configOptions: script.configOptions ?? [],
      endCalls: 0,
      group: Promise.resolve(),
      stream: ndJsonStream(toAgent.writable, toClient.readable),
      exited,
      ended,
      get client() {
        return connection.client;
      },
      end() {
        fake.endCalls += 1;
        // As the adapter does when its stdin closes.
        return ending ??= (async () => {
          fake.exit({ code: 0, signal: null });
          await ended;
        })();
      },
      update(update, sessionId = SESSION) {
        return fake.client.notify("session/update", { sessionId, update });
      },
      permission(params, signal) {
        return fake.client.request("session/request_permission", { ...PERMISSION, ...params }, {
          cancellationSignal: signal,
        });
      },
      question(params, signal) {
        return fake.client.request("elicitation/create", { ...QUESTION, ...params }, {
          cancellationSignal: signal,
        });
      },
      raw(text) {
        toClient.push(text);
      },
      exit(end) {
        toClient.close();
        toAgent.close();
        connection.close();
        settle(end);
      },
    };

    const connection = agent({ name: "fake" })
      .onRequest("initialize", ({ params }) => {
        fake.initialize = params;
        return { protocolVersion: PROTOCOL_VERSION };
      })
      .onRequest("session/new", asSent<NewSessionRequest>, ({ params }) => {
        fake.newSession = params;
        return script.newSession?.(params, fake) ?? { sessionId: SESSION, configOptions: fake.configOptions };
      })
      .onRequest("session/resume", asSent<ResumeSessionRequest>, ({ params }) => {
        fake.resumes.push(params);
        return script.resume?.(params, fake) ?? { configOptions: fake.configOptions };
      })
      .onRequest("session/set_config_option", ({ params }) => {
        fake.configSets.push(params);
        return (script.setConfigOption ?? actAsAdapter)(params, fake);
      })
      .onRequest("session/prompt", ({ params, requestId }) => {
        fake.prompts.push(params);
        fake.promptIds.push(requestId);
        return script.prompt?.(params, fake) ?? { stopReason: "end_turn" };
      })
      .onRequest("session/close", ({ params }) => {
        fake.closes.push(params);
        return script.close?.(params, fake) ?? {};
      })
      .onNotification("session/cancel", ({ params }) => {
        fake.cancels.push(params);
        script.cancel?.(params, fake);
      })
      .onRequest("_session/steering", (params) => params as SteerRequest, ({ params }) => {
        fake.steers.push(params);
        return script.steer?.(params, fake) ?? { outcome: "injected" };
      })
      .connect(ndJsonStream(toClient.writable, toAgent.readable));

    processes.push(fake);
    return fake;
  }

  return { spawn, processes };
}
