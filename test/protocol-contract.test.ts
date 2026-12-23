import { describe, expectTypeOf, it } from "vitest";
import type {
  ChatAgent as EngineChatAgent,
  ChatRecord,
  CommentFields as EngineCommentFields,
  CreateProjectInput,
  ExcludedFile as EngineExcludedFile,
  ExclusionCode as EngineExclusionCode,
  Frontmatter as EngineFrontmatter,
  IndexChange,
  ListedEntry,
  LocatedProject,
  ProjectChange as EngineProjectChange,
  ProjectChatRecord,
  ProjectDeclaration,
  QueryResult,
  RenameProjectInput,
  ResolvedConfig,
  Schedule as EngineSchedule,
  ScheduleDay as EngineScheduleDay,
  ScheduleInput as EngineScheduleInput,
  ScheduleRunResult as EngineScheduleRunResult,
  ScheduleRunState,
  SNAPSHOT,
  StepAgent as EngineStepAgent,
  StepInput as EngineStepInput,
  StepOwner as EngineStepOwner,
  StoreDiagnostic,
  StoreDiagnosticCode,
  Task as EngineTask,
  TaskParseErrorCode,
  TaskSerializeErrorCode,
  TaskStoreErrorCode,
  TextResult,
  TextSelection,
  UserConfigChange as EngineUserConfigChange,
  UserConfigInfo,
  Workflow as EngineWorkflow,
  WorkflowChange as EngineWorkflowChange,
  WorkflowInput as EngineWorkflowInput,
  WorkflowStep as EngineWorkflowStep,
  WriteResult as EngineWriteResult,
} from "@tasma/engine";
import type {
  Chat,
  ChatAgent,
  Comment,
  CommentFields,
  Config,
  Diagnostic,
  DiagnosticCode,
  ExcludedFile,
  ExclusionCode,
  FeedEvent,
  Frontmatter,
  ParseErrorCode,
  ProjectChange,
  ProjectChat,
  ProjectInput,
  ProjectRename,
  ProjectSummary,
  Schedule,
  ScheduleDay,
  ScheduleInput,
  ScheduleRun,
  ScheduleRunResult,
  SerializeErrorCode,
  StepAgent,
  StepInput,
  StepOwner,
  StoreErrorCode,
  Task,
  TaskEntry,
  TaskList,
  TaskText,
  TaskTextOptions,
  UserConfig,
  UserConfigChange,
  Workflow,
  WorkflowChange,
  WorkflowInput,
  WorkflowStep,
  WriteResult,
} from "@tasma/protocol";

/** One comment of a task, as the engine declares it. */
type EngineComment = EngineTask["comments"][number];

/** The fields a type presents, written out, so an intersection compares against the same fields. */
type Flat<T> = Pick<T, keyof T>;

/**
 * The guard against the wire contract drifting away from the engine.
 *
 * `@tasma/protocol` depends on nothing, so it repeats the engine's unions and
 * shapes rather than importing them. These assertions are what keeps the copy
 * honest: `expectTypeOf` fails at compile time, so `pnpm typecheck` breaks as
 * soon as the engine adds a code the contract does not carry.
 *
 * The assertions erase, so this test does nothing at run time. It is a test only
 * because vitest refuses a `*.test.ts` file that declares no suite.
 */
describe("the wire contract", () => {
  it("repeats the engine's code unions", () => {
    expectTypeOf<DiagnosticCode>().toEqualTypeOf<StoreDiagnosticCode>();
    expectTypeOf<StoreErrorCode>().toEqualTypeOf<TaskStoreErrorCode>();
    expectTypeOf<ParseErrorCode>().toEqualTypeOf<TaskParseErrorCode>();
    expectTypeOf<SerializeErrorCode>().toEqualTypeOf<TaskSerializeErrorCode>();
    expectTypeOf<ExclusionCode>().toEqualTypeOf<EngineExclusionCode>();
    expectTypeOf<StepOwner>().toEqualTypeOf<EngineStepOwner>();
    expectTypeOf<ChatAgent>().toEqualTypeOf<EngineChatAgent>();
    expectTypeOf<ScheduleDay>().toEqualTypeOf<EngineScheduleDay>();
  });

  it("repeats the engine's shapes", () => {
    expectTypeOf<Diagnostic>().toEqualTypeOf<StoreDiagnostic>();
    expectTypeOf<Frontmatter>().toEqualTypeOf<EngineFrontmatter>();
    expectTypeOf<CommentFields>().toEqualTypeOf<EngineCommentFields>();
    expectTypeOf<TaskEntry>().toEqualTypeOf<Flat<ListedEntry>>();
    expectTypeOf<ExcludedFile>().toEqualTypeOf<EngineExcludedFile>();
    expectTypeOf<TaskList>().toEqualTypeOf<Flat<Omit<QueryResult, "entries"> & { entries: Flat<ListedEntry>[] }>>();
    expectTypeOf<Config>().toEqualTypeOf<Omit<ResolvedConfig, "name" | "path">>();
    // The tree a daemon serves is no field of the wire, so a create states every
    // key of the engine's input but the root.
    expectTypeOf<ProjectInput>().toEqualTypeOf<Omit<CreateProjectInput, "root">>();
    expectTypeOf<ProjectChange>().toEqualTypeOf<EngineProjectChange>();
    expectTypeOf<ProjectRename>().toEqualTypeOf<RenameProjectInput>();
    // A summary is the declaration plus the tag, so a field added to either side
    // of a project breaks the typecheck until the wire carries it.
    expectTypeOf<Omit<ProjectSummary, "tag">>().toEqualTypeOf<ProjectDeclaration>();
    // The project a resolution answers with is the same shape on both sides, so
    // the wire cannot carry less of it than the engine found.
    expectTypeOf<ProjectSummary>().toEqualTypeOf<Flat<LocatedProject>>();
    expectTypeOf<WorkflowStep>().toEqualTypeOf<EngineWorkflowStep>();
    expectTypeOf<Workflow>().toEqualTypeOf<EngineWorkflow>();
    expectTypeOf<UserConfig>().toEqualTypeOf<Omit<UserConfigInfo, "diagnostics">>();
    expectTypeOf<UserConfigChange>().toEqualTypeOf<EngineUserConfigChange>();
    expectTypeOf<StepInput>().toEqualTypeOf<EngineStepInput>();
    expectTypeOf<StepAgent>().toEqualTypeOf<EngineStepAgent>();
    // The name is a separate argument of the engine create.
    expectTypeOf<Omit<WorkflowInput, "name">>().toEqualTypeOf<EngineWorkflowInput>();
    expectTypeOf<WorkflowChange>().toEqualTypeOf<EngineWorkflowChange>();
    // The daemon adds the run times, and the local time of a run stays off the wire.
    expectTypeOf<Omit<Schedule, "next" | "last">>().toEqualTypeOf<EngineSchedule>();
    expectTypeOf<ScheduleRunResult>().toEqualTypeOf<EngineScheduleRunResult>();
    expectTypeOf<ScheduleRun>().toEqualTypeOf<Omit<NonNullable<ScheduleRunState["last"]>, "local">>();
    expectTypeOf<ScheduleInput>().toEqualTypeOf<EngineScheduleInput>();
    // A chat on the wire is the engine's record plus the last seq, the seq of
    // the state and the status, which the daemon derives from the log.
    expectTypeOf<Omit<Chat, "seq" | "stateSeq" | "state">>().toEqualTypeOf<Flat<ChatRecord>>();
    // The mark of a title that the user gave stays off the wire.
    expectTypeOf<Omit<ProjectChat, "seq" | "stateSeq" | "state">>().toEqualTypeOf<Omit<ProjectChatRecord, "named">>();
  });

  it("keeps the task and the write result in step, less what JSON cannot carry", () => {
    // The task is compared with the symbol key removed and its comment list
    // compared on its own, so a field added on either side breaks the
    // typecheck while the engine's own task stays usable where the wire's is
    // expected. A write result loses only the diagnostics, which the envelope
    // carries instead.
    expectTypeOf<EngineTask>().toExtend<Task>();
    expectTypeOf<Omit<Task, "comments">>().toEqualTypeOf<Omit<EngineTask, typeof SNAPSHOT | "comments">>();
    expectTypeOf<Flat<Comment>>().toEqualTypeOf<Omit<EngineComment, typeof SNAPSHOT>>();
    expectTypeOf<WriteResult>().toEqualTypeOf<Omit<EngineWriteResult, "diagnostics">>();
    expectTypeOf<TaskText>().toEqualTypeOf<Omit<TextResult, "diagnostics">>();
  });

  it("carries every change the engine index reports in a task event", () => {
    expectTypeOf<Extract<FeedEvent, { kind: "task" }>["change"]>().toEqualTypeOf<IndexChange["change"]>();
  });

  it("refuses a text selection that states both of its keys", () => {
    expectTypeOf<{ collapsed: false; comment: 2 }>().not.toExtend<TaskTextOptions>();
    expectTypeOf<{ collapsed: false; comment: 2 }>().not.toExtend<TextSelection>();
  });
});
