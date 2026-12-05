// A workflow and its steps.

/** Who performs a step. The step's default turn, never the state of a running session. */
export type StepOwner = "agent" | "human";

/** One step a workflow declares. `file` is a resolved absolute path. */
export type WorkflowStep = {
  name: string;
  file: string;
  owner: StepOwner;
  /** The agent that runs the chat of the step, as the file states it. A hand edit can name any agent. */
  agent?: string;
  /** Present only when the file states it. `true`: the step requires `agent`; else it prefers it. */
  agent_required?: boolean;
  /** Every key the entry states beyond the keys of the format, exactly as read. Absent when none. */
  custom?: Record<string, unknown>;
};

/** The agent of one step. `agent_required` is written to the file only when it is true. */
export type StepAgent = { agent: string; agent_required?: boolean };

export type Workflow = {
  /** The name of the directory the workflow stands in. */
  name: string;
  /** The file that declares the workflow, as a resolved absolute path. */
  file: string;
  title?: string;
  /** The steps in the order the file declares them. */
  steps: WorkflowStep[];
  /** The documents that apply to every step, as resolved absolute paths. */
  instructions: string[];
};

/**
 * One step a write states. `file` must be absolute or start with `~/`, and name a
 * regular file; it is stored as stated.
 */
export type StepInput = { name: string; owner: StepOwner; file: string };

/**
 * What a create states. `instructions` entries follow the rule of
 * `StepInput.file`. The daemon refuses a name that exists as `workflow-exists`.
 * `step_agents` follows the rules of `WorkflowChange.step_agents`.
 */
export type WorkflowInput = {
  name: string;
  title?: string;
  instructions?: string[];
  steps: StepInput[];
  step_agents?: Record<string, StepAgent | null>;
};

/**
 * One change of a `workflow.yml`. A key present with `null` removes the key and
 * an absent key leaves it alone. A list replaces the stored list, and a step
 * entry keeps the other keys of the stored entry of the same name. `steps` and
 * `step_agents` cannot be removed: `null` for either is refused.
 *
 * `step_agents` sets the agent of each named step, and `null` on an entry
 * removes the agent of that step. A name that the steps of the result do not
 * hold is refused, and so is an agent that the daemon does not offer.
 *
 * Each task on a step the new list no longer holds is reported as a
 * `step-stale` diagnostic, except a task in a final status.
 */
export type WorkflowChange = {
  title?: string | null;
  instructions?: string[] | null;
  steps?: StepInput[];
  step_agents?: Record<string, StepAgent | null>;
};

/**
 * The answer to a delete: the name removed. A workflow a project lists is
 * refused as `workflow-in-use`.
 */
export type WorkflowReceipt = { name: string };

/** What an install did. `exists` means a workflow of this name is there and nothing changed. */
export type WorkflowInstall
  = | { result: "installed"; folder: string }
    | { result: "exists" };
