// A public name of the store layer comes from the barrel the package publishes;
// a name it does not export comes from the file that holds it.
import type { StoreDiagnostic } from "../store/types.js";

/** Who performs a step. The step's default turn, never the state of a running session. */
export type StepOwner = "agent" | "human";

/**
 * One step a workflow declares: identity, location, owner and the agent that
 * runs its chat.
 *
 * `file` is a resolved absolute path.
 */
export type WorkflowStep = {
  name: string;
  file: string;
  owner: StepOwner;
  /** The agent that runs the chat of the step, as the file states it. The reader does not check the name. */
  agent?: string;
  /** Present only when the entry states it. `true`: the step requires `agent`; else it prefers it. */
  agent_required?: boolean;
  /**
   * Every key the entry states beyond the keys this format defines, exactly as
   * read, and absent when it states none. They stand under a name of their own
   * so that a key this format does define stays type-checked.
   */
  custom?: Record<string, unknown>;
};

export type Workflow = {
  /** The name of the directory the workflow stands in, which is its name. */
  name: string;
  /** The file that declares this workflow, as a resolved absolute path. */
  file: string;
  title?: string;
  /** The steps in the order the file declares them. */
  steps: WorkflowStep[];
  /** The documents that apply to every step, as resolved absolute paths. */
  instructions: string[];
};

/** One instruction document: the whole file, with the path it was read from. */
export type InstructionDocument = { path: string; text: string };

export type WorkflowList = { names: string[]; diagnostics: StoreDiagnostic[] };

export type WorkflowResult = { workflow: Workflow; diagnostics: StoreDiagnostic[] };

/** Every document that applies to one step, in the order the format states. */
export type InstructionsResult = { documents: InstructionDocument[]; diagnostics: StoreDiagnostic[] };

/**
 * One step a write states. `file` is stored as stated, so it must be absolute or
 * start with `~/`.
 */
export type StepInput = { name: string; owner: StepOwner; file: string };

/** The agent of one step. `agent_required` is written to the file only when it is true. */
export type StepAgent = { agent: string; agent_required?: boolean };

/**
 * The agents a write sets, by step name: `null` removes the agent of the step.
 * Each name must be a step of the steps the write leaves.
 */
export type StepAgents = Record<string, StepAgent | null>;

/** What a create states. `instructions` entries follow the rule of `StepInput.file`. */
export type WorkflowInput = { title?: string; instructions?: string[]; steps: StepInput[]; step_agents?: StepAgents };

/**
 * One change of a `workflow.yml`. A key present with `null` removes the key from
 * the file, and an absent key leaves it alone. A list replaces the stored list.
 * `steps` and `step_agents` cannot be removed. `step_agents` changes the named
 * entries in place, after a stated `steps` list replaced the stored one.
 */
export type WorkflowChange = {
  title?: string | null;
  instructions?: string[] | null;
  steps?: StepInput[];
  step_agents?: StepAgents;
};

/** The workflow an edit left, and the step names of the old file that the new list no longer holds. */
export type WorkflowUpdateResult = WorkflowResult & { removedSteps: string[] };

/** Where one workflow stands: its directory, and the file that declares it. */
export type WorkflowPaths = { directory: string; file: string };

/**
 * A handle on the workflows of one tree. Every call returns a non-optional
 * value, so a question this cannot answer raises rather than answering with an
 * empty one.
 *
 * The handle carries no project, so no call of it checks the list of workflows a
 * project declares. `Project.stepInstructions` is where a project is in scope
 * and that check is made.
 */
export type Workflows = {
  /** The directory the workflows of this tree stand in. */
  readonly directory: string;
  /**
   * Where the workflow of one name stands, for a caller that must name it in a
   * fault. This is the one place a name becomes a path, so a name that is no
   * workflow name is refused here with `workflow-unknown`, which is what keeps
   * every path this handle builds inside its own directory.
   */
  pathsOf(name: string): WorkflowPaths;
  /**
   * The name of every workflow the tree holds, ascending. A directory that holds
   * no workflow is a diagnostic rather than a fault: a listing never fails
   * because one workflow of many is broken.
   *
   * A tree that cannot be used at all answers the empty list too. The one silent
   * case is the built-in default that does not exist; a directory configuration
   * named, and a default that holds something other than a directory, are
   * reported as `workflows-path-unusable`.
   */
  list(): Promise<WorkflowList>;
  read(name: string): Promise<WorkflowResult>;
};
