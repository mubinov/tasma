// The routes over the agents that a chat can run, apart from any chat.

import type { AgentCommandsStore, AgentDefaultsStore, AgentOptionsEntry, AgentOptionsStore } from "@tasma/engine";
import { isChatAgent, routes } from "@tasma/protocol";
import type { AcpObject, AgentCommands, AgentOptions, ChatAgent, Success } from "@tasma/protocol";
import { DaemonError } from "../http/failure.js";
import type { RouteEntry } from "../http/router.js";
import { assertNoQuery } from "../tasks/filter.js";
import { isEffort, modelOf, startDefaults, startOptions } from "./options.js";

function agentOf(name: string): ChatAgent {
  if (!isChatAgent(name)) throw new DaemonError("agent-unknown", `Tasma knows no agent "${name}"`);
  return name;
}

/**
 * `options`, which hold the start model, with the effort option of that model:
 * the one of the stored list when it is the model of that list, else the
 * learned one, in the place of the stored one. A model id is data of the
 * agent, so a name of an `Object.prototype` member is a plain key.
 */
function withStartEffort(options: AcpObject[], entry: AgentOptionsEntry): AcpObject[] {
  const start = modelOf(options);
  if (start === undefined || start === modelOf(entry.options)) return options;
  const { efforts = {} } = entry;
  const learned = Object.hasOwn(efforts, start) ? efforts[start] ?? null : null;
  const place = options.findIndex(isEffort);
  if (place === -1) return learned === null ? options : [...options, learned];
  return learned === null ? options.toSpliced(place, 1) : options.with(place, learned);
}

/**
 * The agent routes. The faults of the files come back as diagnostics, not on
 * stderr. A refresh that a read starts writes one line on stderr when it fails.
 */
export function agentRoutes(parts: {
  options: AgentOptionsStore;
  commands: AgentCommandsStore;
  defaults: AgentDefaultsStore;
  /** Gets the stored list of each read of the options, and does not hold the answer. */
  refresh: (agent: ChatAgent, entry: AgentOptionsEntry | undefined) => void;
}): RouteEntry[] {
  return [
    {
      route: routes.readAgentOptions,
      handler: async (request): Promise<Success<AgentOptions>> => {
        assertNoQuery(request.query);
        const agent = agentOf(request.params.agent!);
        const [optionsRead, defaultsRead] = await Promise.all([parts.options.read(), parts.defaults.read()]);
        const diagnostics = [...optionsRead.diagnostics, ...defaultsRead.diagnostics];
        const entry = optionsRead.lists[agent];
        parts.refresh(agent, entry);
        if (entry === undefined) return { data: { agent, options: [] }, diagnostics };
        const { defaults } = startDefaults(agent, entry.options, defaultsRead);
        const started = withStartEffort(startOptions(agent, entry.options, defaults), entry);
        const options = startOptions(agent, started, defaults);
        const data: AgentOptions = { agent, options, updated: entry.updated };
        if (entry.efforts !== undefined) {
          data.efforts = Object.entries(entry.efforts).map(([model, option]) =>
            ({ model, option: option === null ? null : startOptions(agent, [option], defaults)[0]! }));
        }
        return { data, diagnostics };
      },
    },
    {
      route: routes.readAgentCommands,
      handler: async (request): Promise<Success<AgentCommands>> => {
        assertNoQuery(request.query);
        const agent = agentOf(request.params.agent!);
        const { lists, diagnostics } = await parts.commands.read(request.params.project!);
        return { data: { agent, commands: lists[agent] ?? [] }, diagnostics };
      },
    },
  ];
}
