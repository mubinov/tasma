import { mkdir, writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { openAgentCommands, openAgentDefaults, openAgentOptions } from "@tasma/engine";
import type { AgentOptionsEntry } from "@tasma/engine";
import type { AgentCommands, AgentOptions, ChatAgent } from "@tasma/protocol";
import { agentRoutes } from "../../src/chats/agent-routes.js";
import { failure, get, plant, projectsRoot, startTestServer, success } from "../helpers.js";
import { modelOption, modeOption } from "../agents/fake-agent.js";
import { commandsFile, defaultsFile, optionsFile, plantDefaults } from "./runner-world.js";

const WHEN = "2026-03-01T08:00:00.000Z";

const OPENED = [modeOption(), modelOption()];

async function plantOptions(root: string, value: unknown): Promise<void> {
  await writeFile(optionsFile(root), JSON.stringify(value));
}

/** A daemon serving the agent routes over a tree with a project of each tag, the tree, and the refresh it calls. */
async function serving(...tags: string[]) {
  const root = await projectsRoot(...tags);
  const refresh = vi.fn<(agent: ChatAgent, entry: AgentOptionsEntry | undefined) => void>();
  const server = await startTestServer(agentRoutes({
    options: openAgentOptions(root),
    commands: openAgentCommands(root),
    defaults: openAgentDefaults(root),
    refresh,
  }));
  return { root, server, refresh };
}

describe("GET /agents/{agent}/options", () => {
  it("answers no options and no time for an agent with no stored list, and gives the refresh no list", async () => {
    const { server, refresh } = await serving();

    const response = await get(server, "/agents/claude/options");

    expect(response.status).toBe(200);
    await expect(success<AgentOptions>(response)).resolves.toEqual({ data: { agent: "claude", options: [] }, diagnostics: [] });
    expect(refresh.mock.calls).toEqual([["claude", undefined]]);
  });

  it("gives the refresh the stored list of the agent, as the file holds it", async () => {
    const { root, server, refresh } = await serving();
    await plantOptions(root, { claude: { options: OPENED, updated: WHEN } });
    await plantDefaults(root, { claude: { model: "large" } });

    await get(server, "/agents/claude/options");

    expect(refresh.mock.calls).toEqual([["claude", { options: OPENED, updated: WHEN }]]);
  });

  it("answers the stored list with the values that a new chat starts with: a saved model, and the start mode auto", async () => {
    const { root, server } = await serving();
    await plantOptions(root, { claude: { options: OPENED, updated: WHEN } });
    await plantDefaults(root, { claude: { model: "large" } });

    const response = await get(server, "/agents/claude/options");

    await expect(success<AgentOptions>(response)).resolves.toEqual({
      data: { agent: "claude", options: [modeOption("auto"), modelOption("large")], updated: WHEN },
      diagnostics: [],
    });
  });

  it("answers the opened values with no start mode, and no diagnostic, for a saved value that is never a default", async () => {
    const { root, server } = await serving();
    await plantOptions(root, { claude: { options: OPENED, updated: WHEN } });
    await plantDefaults(root, { claude: { mode: "plan" } });

    const response = await get(server, "/agents/claude/options");

    await expect(success<AgentOptions>(response)).resolves.toEqual({
      data: { agent: "claude", options: OPENED, updated: WHEN },
      diagnostics: [],
    });
  });

  it("answers no options, with the diagnostic of the file, for a file of options that cannot be used", async () => {
    const { root, server } = await serving();
    await writeFile(optionsFile(root), "{ claude");

    const response = await get(server, "/agents/claude/options");

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<AgentOptions>(response);
    expect(data).toEqual({ agent: "claude", options: [] });
    expect(diagnostics).toMatchObject([{ code: "config-unreadable", path: optionsFile(root) }]);
  });

  it("answers the opened values with no start mode, with the diagnostic of the file, for a file of defaults that cannot be used", async () => {
    const { root, server } = await serving();
    await plantOptions(root, { claude: { options: OPENED, updated: WHEN } });
    await mkdir(defaultsFile(root));

    const response = await get(server, "/agents/claude/options");

    await expect(success<AgentOptions>(response)).resolves.toEqual({
      data: { agent: "claude", options: OPENED, updated: WHEN },
      diagnostics: [{ code: "config-unreadable", message: "this name holds no regular file", path: defaultsFile(root) }],
    });
  });

  it("answers a stored option of a bad shape as it is stored", async () => {
    const { root, server } = await serving();
    const broken = [
      { id: "mode", type: "select", currentValue: "default", options: [null, { group: "all", name: "All", options: 7 }] },
      { id: "model", type: "select", currentValue: "small", options: "large" },
    ];
    await plantOptions(root, { claude: { options: broken, updated: WHEN } });
    await plantDefaults(root, { claude: { model: "large" } });

    const response = await get(server, "/agents/claude/options");

    expect(response.status).toBe(200);
    await expect(success<AgentOptions>(response)).resolves.toEqual({
      data: { agent: "claude", options: broken, updated: WHEN },
      diagnostics: [],
    });
  });

  it("answers the list of codex apart from the list of claude", async () => {
    const { root, server, refresh } = await serving();
    await plantOptions(root, { claude: { options: OPENED, updated: WHEN } });

    await expect(success<AgentOptions>(await get(server, "/agents/codex/options"))).resolves.toEqual({
      data: { agent: "codex", options: [] },
      diagnostics: [],
    });

    await plantOptions(root, { codex: { options: [modelOption()], updated: WHEN } });
    await plantDefaults(root, { codex: { model: "large" } });

    await expect(success<AgentOptions>(await get(server, "/agents/codex/options"))).resolves.toEqual({
      data: { agent: "codex", options: [modelOption("large")], updated: WHEN },
      diagnostics: [],
    });
    expect(refresh.mock.calls).toEqual([["codex", undefined], ["codex", { options: [modelOption()], updated: WHEN }]]);
  });

  it.each(["other", "__proto__", "constructor", "toString"])("refuses the agent %s with agent-unknown", async (agent) => {
    const { root, server, refresh } = await serving();
    await plantOptions(root, { [agent]: { options: OPENED, updated: WHEN } });

    const response = await get(server, `/agents/${agent}/options`);

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toEqual({
      kind: "daemon",
      code: "agent-unknown",
      message: `Tasma knows no agent "${agent}"`,
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refuses a query, and calls no refresh", async () => {
    const { server, refresh } = await serving();

    const response = await get(server, "/agents/claude/options?fresh=1");

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("writes nothing on stderr for the faults of the files", async () => {
    const { root, server } = await serving();
    await plantOptions(root, { claude: { options: OPENED, updated: WHEN }, codex: "x" });
    await plantDefaults(root, { claude: { mode: "plan" } });
    const write = vi.spyOn(process.stderr, "write");

    const response = await get(server, "/agents/claude/options");
    await writeFile(defaultsFile(root), "{ mode");
    const broken = await get(server, "/agents/claude/options");

    expect(response.status).toBe(200);
    expect(broken.status).toBe(200);
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
  });
});

describe("GET /projects/{project}/agents/{agent}/commands", () => {
  const REVIEW = { name: "review", description: "Review the changes", input: { hint: "branch" } };
  const STATUS = { name: "status", description: "Show the session status", input: null };

  async function plantCommands(root: string, value: unknown): Promise<void> {
    await plant(commandsFile(root), typeof value === "string" ? value : JSON.stringify(value));
  }

  it("answers the stored list of the agent in the project, as the file holds it", async () => {
    const { root, server } = await serving("ALPHA");
    await plantCommands(root, { claude: [REVIEW], codex: [STATUS, { name: 7 }] });

    const response = await get(server, "/projects/ALPHA/agents/codex/commands");

    expect(response.status).toBe(200);
    await expect(success<AgentCommands>(response)).resolves.toEqual({
      data: { agent: "codex", commands: [STATUS, { name: 7 }] },
      diagnostics: [],
    });
  });

  it("answers no commands for an agent with no stored list, and for a project with no file", async () => {
    const { root, server } = await serving("ALPHA", "BETA");
    await plantCommands(root, { claude: [REVIEW] });

    await expect(success<AgentCommands>(await get(server, "/projects/ALPHA/agents/codex/commands"))).resolves.toEqual({
      data: { agent: "codex", commands: [] },
      diagnostics: [],
    });
    await expect(success<AgentCommands>(await get(server, "/projects/BETA/agents/claude/commands"))).resolves.toEqual({
      data: { agent: "claude", commands: [] },
      diagnostics: [],
    });
  });

  it("answers no commands, with the diagnostic of the file, for a file that cannot be used", async () => {
    const { root, server } = await serving("ALPHA");
    await plantCommands(root, "{ claude");

    const response = await get(server, "/projects/ALPHA/agents/claude/commands");

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<AgentCommands>(response);
    expect(data).toEqual({ agent: "claude", commands: [] });
    expect(diagnostics).toMatchObject([{ code: "config-unreadable", path: commandsFile(root) }]);
  });

  it("answers the list of the agent, with the diagnostic of an entry of another agent that cannot be used", async () => {
    const { root, server } = await serving("ALPHA");
    await plantCommands(root, { claude: [REVIEW], codex: "x" });

    await expect(success<AgentCommands>(await get(server, "/projects/ALPHA/agents/claude/commands"))).resolves.toEqual({
      data: { agent: "claude", commands: [REVIEW] },
      diagnostics: [{ code: "config-unreadable", message: "the commands of codex are not usable", path: commandsFile(root) }],
    });
  });

  it.each(["other", "__proto__"])("refuses the agent %s with agent-unknown", async (agent) => {
    const { root, server } = await serving("ALPHA");
    await plantCommands(root, { [agent]: [REVIEW] });

    const response = await get(server, `/projects/ALPHA/agents/${agent}/commands`);

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toEqual({
      kind: "daemon",
      code: "agent-unknown",
      message: `Tasma knows no agent "${agent}"`,
    });
  });

  it("refuses a project that does not exist with project-not-found, and a tag that is not valid with project-invalid", async () => {
    const { server } = await serving("ALPHA");

    const missing = await get(server, "/projects/GAMMA/agents/claude/commands");
    const invalid = await get(server, "/projects/alpha/agents/claude/commands");

    expect(missing.status).toBe(404);
    await expect(failure(missing)).resolves.toMatchObject({ code: "project-not-found" });
    expect(invalid.status).toBe(422);
    await expect(failure(invalid)).resolves.toMatchObject({ code: "project-invalid" });
  });

  it("refuses a query", async () => {
    const { server } = await serving("ALPHA");

    const response = await get(server, "/projects/ALPHA/agents/claude/commands?fresh=1");

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });
});
