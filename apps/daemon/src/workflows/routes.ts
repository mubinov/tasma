// The routes over the workflows of one tree: the names it holds, one workflow,
// and the create, the edit, the delete and the install of one workflow.

import {
  createWorkflow,
  openTreeWorkflows,
  openWritableWorkflows,
  removedStepNotesOfTree,
  removeWorkflow,
  TaskStoreError,
  updateWorkflow,
} from "@tasma/engine";
import type { WorkflowChange as EngineWorkflowChange, WorkflowInput as EngineWorkflowInput } from "@tasma/engine";
import { routes } from "@tasma/protocol";
import type { ChatAgent, Diagnostic, Success, Workflow, WorkflowInstall, WorkflowReceipt } from "@tasma/protocol";
import type { Publish } from "../events/feed.js";
import type { RouteEntry } from "../http/router.js";
import { assertNoQuery } from "../tasks/filter.js";
import { toChange } from "../tasks/input.js";
import { CONFIG_KEY, type WriteQueue, workflowKey } from "../tasks/serialize.js";
import { installBaseWorkflow } from "./install.js";

/**
 * The notes of the tasks on a removed step. They are advisory and the edit is
 * already written, so a fault of the read answers no notes rather than a failure.
 */
async function removedStepNotes(root: string | undefined, workflow: string, removed: string[]): Promise<Diagnostic[]> {
  try {
    return await removedStepNotesOfTree(workflow, removed, { root });
  } catch {
    return [];
  }
}

/** A JSON object: not null, and not a list. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Refuses a `step_agents` entry whose agent is no agent of `agents`. The engine
 * does not know the agents, and refuses every other bad shape itself.
 */
function checkStepAgents(fields: Record<string, unknown>, agents: readonly ChatAgent[]): void {
  const stated = fields.step_agents;
  if (!isObject(stated)) return;
  for (const [step, value] of Object.entries(stated)) {
    const agent = isObject(value) ? value.agent : undefined;
    if (typeof agent !== "string" || (agents as readonly string[]).includes(agent)) continue;
    throw new TaskStoreError(
      "workflow-change-invalid",
      `the agent of the step "${step}" must be an agent that Tasma runs: ${agents.join(", ")}`,
    );
  }
}

/**
 * The workflow routes, against the entries the contract declares.
 *
 * The routes take the tree rather than the project host: they hold no index, so
 * `host.close()` does not reach them and the reads still answer once a shutdown
 * has closed every project, as `/health` does.
 *
 * The handle is opened per request and holds nothing between calls, so a hand
 * edit to a workflow file is seen by the next request. The diagnostics of
 * resolving the configuration come before those of the call itself, which is the
 * order they happened in.
 *
 * Each write takes the turn of its workflow in the queue the project routes
 * share, where a project edit that states `workflows` takes the turn of every
 * workflow it names, so no project can come to list a workflow a delete is
 * removing. It also takes the turn of the user's configuration, which places the
 * workflows directory.
 */
export function workflowRoutes(options: {
  root?: string;
  writes: WriteQueue;
  publish?: Publish;
  /** The agents that the daemon offers, the only agents a write of `step_agents` takes. */
  agents: readonly ChatAgent[];
}): RouteEntry[] {
  const { root, writes, publish, agents } = options;
  const inTurn = <T>(name: string, write: () => Promise<T>) => writes.runAll([CONFIG_KEY, workflowKey(name)], write);

  return [
    {
      route: routes.listWorkflows,
      handler: async (request): Promise<Success<string[]>> => {
        assertNoQuery(request.query);
        const { workflows, diagnostics } = await openTreeWorkflows(root);
        const { names, diagnostics: listed } = await workflows.list();
        return { data: names, diagnostics: [...diagnostics, ...listed] };
      },
    },
    {
      route: routes.readWorkflow,
      handler: async (request): Promise<Success<Workflow>> => {
        assertNoQuery(request.query);
        const { workflows, diagnostics } = await openTreeWorkflows(root);
        const { workflow, diagnostics: read } = await workflows.read(request.params.workflow!);
        return { data: workflow, diagnostics: [...diagnostics, ...read] };
      },
    },
    {
      route: routes.createWorkflow,
      handler: async (request): Promise<Success<Workflow>> => {
        assertNoQuery(request.query);
        // The engine checks every key and every value at run time; the name is
        // checked by the handle before it becomes a path.
        const { name: statedName, ...input } = toChange(request.body);
        checkStepAgents(input, agents);
        const name = typeof statedName === "string" ? statedName : "";
        const created = await inTurn(name, async () => {
          const workflows = await openWritableWorkflows(root);
          const { workflow, diagnostics } = await createWorkflow(workflows, name, input as EngineWorkflowInput);
          return { data: workflow, diagnostics };
        });
        publish?.({ kind: "workflow", name: created.data.name, change: "created" });
        return created;
      },
    },
    {
      route: routes.updateWorkflow,
      handler: async (request): Promise<Success<Workflow>> => {
        assertNoQuery(request.query);
        const name = request.params.workflow!;
        const fields = toChange(request.body);
        checkStepAgents(fields, agents);
        const change = fields as EngineWorkflowChange;
        // The notes are read inside the turn, so they describe the file this
        // edit wrote.
        const updated = await inTurn(name, async () => {
          const workflows = await openWritableWorkflows(root);
          const { workflow, diagnostics, removedSteps } = await updateWorkflow(workflows, name, change);
          const notes = await removedStepNotes(root, name, removedSteps);
          return { data: workflow, diagnostics: [...diagnostics, ...notes] };
        });
        publish?.({ kind: "workflow", name, change: "changed" });
        return updated;
      },
    },
    {
      route: routes.deleteWorkflow,
      handler: async (request): Promise<Success<WorkflowReceipt>> => {
        assertNoQuery(request.query);
        const name = request.params.workflow!;
        await inTurn(name, () => removeWorkflow(name, { root }));
        publish?.({ kind: "workflow", name, change: "deleted" });
        return { data: { name }, diagnostics: [] };
      },
    },
    {
      route: routes.installWorkflow,
      handler: async (request): Promise<Success<WorkflowInstall>> => {
        assertNoQuery(request.query);
        const name = request.params.workflow!;
        const outcome = await inTurn(name, () => installBaseWorkflow(name, { root }));
        if (outcome.data.result === "installed") publish?.({ kind: "workflow", name, change: "created" });
        return outcome;
      },
    },
  ];
}
