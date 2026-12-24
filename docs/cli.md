# tasma CLI

Command form: `tasma [global options] <group> <command> [arguments] [options]`.

tasma keeps its data in one directory, `$HOME/.tasma`: the projects, their tasks and, by default, the workflows. One daemon serves this directory.

Global options go before `<group>`. `tasma <group> --help` lists the commands of a group. `tasma <group> <command> --help` lists the options of a command.

## Global options

| Option | Meaning |
|---|---|
| `-h`, `--help` | Print the help. |
| `-v`, `--version` | Print the version. |
| `--daemon <url>` | The daemon address. It must be `http:` on `127.0.0.1`, `[::1]` or `localhost`. |

## Environment

| Variable | Meaning |
|---|---|
| `TASMA_DAEMON_URL` | The daemon address when `--daemon` is not given. |
| `TASMA_DAEMON_TOKEN` | The daemon token. The default is the `token` in `$HOME/.tasma/daemon.json`, sent only to the address that file names. The daemon makes a new token each time it starts, so set the variable again after a restart. A value with a space, a control character or a character outside ASCII is a usage error. |
| `HOME` | The data directory is `$HOME/.tasma`. |

When no address is given, tasma reads `$HOME/.tasma/daemon.json` and calls the address that it names. If that file is missing or not valid, tasma calls `http://127.0.0.1:8278` when a daemon of your OS user answers there, and starts a daemon otherwise. If no daemon answers at the address of the file, or a daemon of another OS user answers there, the command starts one. The daemon listens on port 8278. When another process holds that port, for example the daemon of another OS user on the same Mac, the daemon listens on a free port, and `daemon.json` names it. `daemon status` and `daemon stop` never start a daemon. tasma never starts a daemon at an address given by `--daemon` or `TASMA_DAEMON_URL`.

The daemon refuses each request without its token, except its health check and the task link page. tasma then fails with exit code 1 and a text that tells why it has no valid token and how to get one: run the command again, call the address that `daemon.json` names, set `TASMA_DAEMON_TOKEN`, or restart the daemon.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success. |
| 1 | The daemon refused the request, `project current` found no project, or `chat start` made a chat that failed at its start. |
| 2 | Usage error: bad arguments, flags or daemon address, or no project holds the working directory. |
| 3 | No usable answer from the daemon, or the daemon could not be started or stopped. |

## Shared rules

**Project.** `task list`, `task create`, `schedule list` and `schedule create` act on the project that `-p, --project <tag>` names. An empty tag is an error. Without this flag, tasma asks the daemon which project holds the working directory and writes `tasma: project <tag>, from <dir>` to stderr. If no project holds the directory, the command fails with exit code 2.

**Values.** A value that starts with `-` must be written as `--<flag>=<value>`, for example `--order=-1`. The value `-` alone is not affected. In a command that writes, a flag with an empty value is an error.

**Body.** A command with a body reads it from `--body <text>` or `--body-file <path>`, never from both. `--body-file -` reads standard input. The file content is used as it is: an empty file is an empty body. The prompt of a schedule follows the same rules, with `--prompt <text>` and `--prompt-file <path>`.

**Edit.** An edit command changes only the fields its flags give. It needs at least one change.
- To remove a field, use `--clear <field>`, one time for each field. You cannot use `--clear` and a flag for the same field together.
- `--append` adds the new body after the stored body, with one empty line between them. It needs `--body` or `--body-file`. The read and the write are two requests: a change made between them is lost.

**Output.** stdout carries the result: a table, a text, the id, tag or workflow name that a write command changed, the line of `workflow install`, the number of a chat or of a schedule, or the line of a `daemon` command. The help and the version also go to stdout. Tables have no header row, columns are separated by 2 or more spaces, and `-` marks an empty value. Notes and errors go to stderr, and each note and error line starts with `tasma:`.

## project

A tag is 2 to 8 characters: an uppercase letter, then uppercase letters or digits.

### `tasma project list`

List all projects. Columns: tag, name, path.

### `tasma project view <tag>`

Print the configuration of one project as key and value rows: `tag`, `name`, `path`, `statuses`, `default_status`, `final_statuses`, `priorities`, `workflows`, `instructions`, `workflows_path`. A list value continues on the next rows, with an empty key.

### `tasma project current`

Print the tag of the project that holds the working directory.

### `tasma project create --path <path> [--name <name>] [--tag <tag>]`

Create a project for a folder. A relative `--path` starts at the working directory, and `~/` starts at the home directory. `--name` is the folder name when not given. `--tag` is made from the folder name when not given. Prints the tag.

### `tasma project edit <tag> [options]`

Change the configuration of a project. Each flag writes one key of the project `config.yml`:

- `--path` and `--name`.
- `--status`, `--final-status`, `--priority`, `--workflow` and `--instruction` write lists. Repeat a flag for each entry. The list replaces the stored list.
- `--default-status` writes one value.
- `--clear <field>` removes a key: `name`, `statuses`, `default_status`, `final_statuses`, `priorities`, `workflows` or `instructions`. A removed `statuses`, `default_status`, `final_statuses` or `priorities` takes its value from `$HOME/.tasma/config.yml` or from the built-in default.

A relative `--path` or `--instruction` starts at the working directory; the project stores the absolute path. The daemon accepts only absolute and `~/` paths. The daemon checks the result before it writes: `default_status` and each final status must be in the statuses, each workflow must exist, and each instruction must be a file. A change that fails the check writes nothing. Tasks are not checked, so a task can keep a status the list no longer holds. Prints the tag.

### `tasma project rename <old> <new>`

Change the tag of a project and of all its tasks. Prints the new tag.

### `tasma project delete <tag>`

Remove a project and all its tasks. The folder at the path of the project does not change. The command does not ask for confirmation. Prints the removed tag.

## config

The main configuration file is `$HOME/.tasma/config.yml`. A project that does not set `statuses`, `default_status`, `final_statuses` or `priorities` in its own `config.yml` takes the value from this file.

`default_agent` is the agent of a new chat that gets no agent from its start or from its step: a project chat with no agent, a step chat whose step names no agent, and a step chat whose preferred step agent is not available. See [The agent of a step chat](chat-agents.md#the-agent-of-a-step-chat). With no value, a new chat takes the only ready agent (installed and logged in), else Claude. A chat that exists keeps its agent.

`continue_after_limit` is `true` when Tasma continues a chat after its usage limit resets. See [Usage limits](chat-agents.md#usage-limits). The built-in default is `false`.

### `tasma config view`

Print the main configuration file as key and value rows: `file` (the path of the file), then `statuses`, `default_status`, `final_statuses`, `priorities`, `workflows_path`, `default_agent` and `continue_after_limit`. A list value continues on the next rows, with an empty key. A key that the file does not set shows its built-in default, marked `(built-in default)`. `default_agent` has no built-in default: it shows `-` when the file does not set it. `continue_after_limit` shows `on` or `off`.

### `tasma config edit [options]`

Change the main configuration file. Each flag writes one key:

- `--status`, `--final-status` and `--priority` write lists. Repeat a flag for each entry. The list replaces the stored list.
- `--default-status`, `--workflows-path` and `--default-agent` write one value.
- `--continue-after-limit on|off` writes `continue_after_limit`.
- `--clear <field>` removes a key: `statuses`, `default_status`, `final_statuses`, `priorities`, `workflows_path`, `default_agent` or `continue_after_limit`. A removed key takes its built-in default. With `default_agent` removed, a new chat takes its agent by the rule above.

A relative `--workflows-path` starts at the working directory, and `~/` starts at the home directory. The daemon checks the result before it writes:

- `default_status` and each final status must be in the statuses of the file.
- Each key of the file must be valid, also a key that the change does not write.
- The change must not break a project that resolves today. The error names the project.
- Each workflow that a project lists must load from a new `workflows_path`. The error names the project and the workflow.
- `default_agent` must be an agent that Tasma runs: `claude` or `codex`.

A change that fails the check writes nothing. Tasks are not checked. Prints the path of the file.

## task

A task id is `<tag>-<number>`, for example `SAGA-12`. The part before the `-` is the project tag.

### `tasma task list [options]`

List the tasks of a project. Columns: id, status, priority, step, title. A filter with an empty value is not applied. For each file that the daemon cannot read as a task, a `tasma: excluded:` line goes to stderr.

- `-p, --project <tag>`: the project. See **Project** in Shared rules.
- `--status <s>`, `--priority <p>`, `--parent <id>`, `--step <s>`: only the tasks with this value.
- `--label <l>`: only the tasks that have all the given labels. Repeat the flag for each label.
- `--blocked` or `--unblocked`: only the tasks with an open blocker, or only the tasks with no open blocker. A blocker is open while its status is not in the `final_statuses` of the project, or when its id names no task of the project.
- `--search <text>`: only the tasks that contain every word of the text, in any order. The daemon splits the text at whitespace and finds each word, case-insensitively, in the id, the title, the body, or the title or body of a comment, collapsed comments included. No character has a special meaning. A text with no words, for example a text of spaces only, is not applied.

### `tasma task view <id> [--full]`

Print the text of one task. The bodies of collapsed comments are not included, and stderr lists their comment ids. `--full` prints the complete file.

### `tasma task create --title <title> [options]`

Create a task. Prints the new task id.

Without `--workflow`, a line on stderr names the workflow of the new task: `tasma: <id> has the workflow "<w>"`, or `tasma: <id> has no workflow` when the project lists no workflows.

- `-p, --project <tag>`: the project. See **Project** in Shared rules.
- `--status <s>`: the status. The default is the `default_status` of the project.
- `--workflow <w>`: the workflow. The default is the first entry of the `workflows` list of the project.
- `--priority <p>`, `--step <s>`: the value of the field.
- `--parent <id>`: the task this task is under.
- `--label <l>`, `--blocked-by <id>`: one label or one blocker. Repeat the flag for each value.
- `--order <n>`: an integer, the position in the status.
- `--body <text>`, `--body-file <path>`: the body.

### `tasma task edit <id> [options]`

Change the fields or the body of a task. Prints the id.

- The field and body flags of `task create`, without `-p`. `--label` and `--blocked-by` replace the stored list.
- `--append`: add the body after the stored body.
- `--clear <field>`: remove `priority`, `labels`, `parent`, `blocked_by`, `step`, `workflow`, `order` or `body`.

### `tasma task delete <id>`

Remove a task. Prints the id.

## comment

A comment is named by its task id and its comment id `<n>`, a whole number.

### `tasma comment list <task-id>`

List the comments of a task. Columns: id, line range in the task file, body size in bytes, `collapsed` or `-`, created, author, title.

### `tasma comment view <task-id> <n>`

Print the text of one comment, with its marker.

### `tasma comment add <task-id> --title <title> [options]`

Add a comment to a task. Prints the new comment id.

- `--author <name>`: who wrote the comment.
- `--collapsed`: store the comment collapsed. `task view` then shows its title and hides its body.
- `--body <text>`, `--body-file <path>`: the body.

### `tasma comment edit <task-id> <n> [options]`

Change the fields or the body of a comment. Prints the comment id.

- `--title <title>`, `--author <name>`, `--collapsed`, `--body <text>`, `--body-file <path>`: as in `comment add`.
- `--append`: add the body after the stored body.
- `--clear <field>`: remove `author`, `collapsed` or `body`. `--clear collapsed` is the only way to expand a comment.

### `tasma comment delete <task-id> <n>`

Remove a comment. Prints the comment id.

## chat

A chat runs a coding agent on one step of a task. The Tasma app shows it.

### `tasma chat start <task-id> [--restart] [--agent <agent>]`

Start the chat of the task's current step. For a task with no step, the chat is for the first step of its workflow. If the latest chat of the task is for the same step and has not failed, the command gives back that chat and starts no new one. A new chat runs in the agent that `--agent` names, else in the agent of the step, else in the default agent (`default_agent` in `config`). See [The agent of a step chat](chat-agents.md#the-agent-of-a-step-chat). The first message of a new chat asks its agent to run the current step of the task.

`--agent <agent>` names the agent of the new chat: `claude` or `codex`. Tasma does not check this agent before the start and does not use another agent in its place: when the agent cannot run, the chat fails with the reason. Without `--restart`, when the step has a chat that continues in another agent, the start is refused, and no chat ends or starts:

```
tasma: daemon/chat-agent-differs: chat 3 of AB-12 continues in claude, so no codex chat started. Restart the step to start a chat in codex
tasma: to start a codex chat for the step, run tasma chat start AB-12 --restart --agent codex
```

When that chat continues in the same agent, the command gives back that chat.

`--restart` starts a new chat for the step, also when the step already has a chat. If the latest chat of the task is for the same step, its agent stops first. The old chat stays in the chats of the task, and a message in it starts its agent again. With no `--agent`, the new chat takes the agent of the step, else the default agent, not the agent of the old chat. Tasma chooses the agent before the old agent stops. So when Tasma refuses the agent of the new chat, because the step requires an agent that Tasma cannot run, the old chat stays as it is.

When the step prefers an agent that is not available, the new chat runs in the default agent, and this note goes to stderr before the other lines:

```
tasma: chat <n> of <id> runs in <agent>, not in <step agent> that its step names: <reason>
```

Prints the chat number. A note on stderr says whether the chat is new or was already open. Exits 1 when the task has no workflow, when its step is not in its workflow, when the project has no folder, when the chat fails at its start, when `--agent` is not given and the step requires an agent that Tasma cannot run, when `--agent` names another agent than the chat of the step that continues, when `--agent` names an agent other than `claude` and `codex`, or, with `--restart`, when the task moves to another step while the old agent stops.

## schedule

A schedule starts a chat in a project with a saved prompt, on days of the week at one or more times. The Tasma app shows the schedules under "Scheduled tasks". A schedule is named by the tag of its project and its number `<n>` in that project, a whole number.

### `tasma schedule list [options]`

List the schedules of one project.

- `-p, --project <tag>`: which project to list.
- `--all`: list the schedules of every project. You cannot use it together with `--project`.

Columns: project tag, number, `on` or `off`, days, times, next run, time of the last run, result of the last run, name.

```
SHOP  1  on   mon,wed,fri  09:00,18:00  2026-12-23T09:00:00+02:00  2026-12-21T18:00:00+02:00  started chat 31  Sort new issues
SHOP  2  off  sat          10:00        -                          -                          -                Clean old branches
```

The run times are in the time zone of the shell, with its offset. A schedule that is off has no next run. The result of the last run is one of:

- `starting`: the start of the chat is not complete.
- `started chat <n>`: the run started this chat of the project.
- `skipped`: the run started no chat. `schedule view` shows the reason.
- `failed`: the start of the chat failed. `schedule view` shows the reason.

### `tasma schedule view <tag> <n>`

Print one schedule as key and value rows: `project`, `id`, `name`, `enabled`, `days`, `times`, `agent`, `options`, `next` and `last`. Then print an empty line and the prompt. Each option after the first is on its own row, with an empty key. `last` shows the time and the result of the last run, with the reason of a run that was skipped or failed.

### `tasma schedule create --name <name> (--prompt <text> | --prompt-file <path>) --days <days> --times <times> [options]`

Create a schedule in a project. Prints the number of the schedule.

- `-p, --project <tag>`: which project the schedule joins.
- `--name <name>`: the name, one line.
- `--prompt <text>`, `--prompt-file <path>`: the message that each run sends to the agent. Give one of the two.
- `--days <days>`: the days of the week, with commas between them: `mon`, `tue`, `wed`, `thu`, `fri`, `sat`, `sun`.
- `--times <times>`: the times of each day as `HH:MM`, with commas between them.
- `--enabled <on|off>`: whether the schedule runs. The default is `on`.
- `--agent <agent>`: the agent of each run, `claude` or `codex`.
- `--option <id>=<value>`: an option of the agent, for example `model=opus`. Repeat it for each option. An option needs an agent. A run does not use an option value that the agent does not offer when the run starts. Tasma refuses the option `mode`, because a scheduled chat always starts in Auto mode.

You can also repeat `--days` and `--times`: the values of all the flags make one list. Do not put a space after a comma.

```bash
tasma schedule create --name "Weekly report" --days fri --times 20:00 \
  --prompt "Write a report of the tasks closed this week." --agent claude --option model=opus
```

### `tasma schedule edit <tag> <n> [options]`

Change the fields of a schedule. Prints the number of the schedule.

- `--name`, `--prompt`, `--prompt-file`, `--days`, `--times`, `--enabled`, `--agent`, `--option`: as in `schedule create`.
- `--days` and `--times` replace the stored list. The `--option` flags together replace all stored options.
- A new agent with no `--option` removes the stored options.
- `--clear <field>`: remove `agent` or `options`. `--clear agent` also removes the options.

### `tasma schedule delete <tag> <n>`

Remove a schedule. The command does not ask for confirmation. Prints the number of the schedule.

## workflow

Workflows are shared by all projects. A project selects which workflows its tasks can use. `workflows_path` in `$HOME/.tasma/config.yml` can put the workflows in a different folder.

### `tasma workflow list`

List the workflow names, one on each line.

### `tasma workflow show <name>`

Print one workflow as three blocks with an empty line between them: the name and title; one `config <path>` row naming the file that declares the workflow, followed by one `instructions <path>` row for each instruction document; and one `<step> <owner> <file>` row for each step. The owner is `agent` or `human`. The row of a step with an agent adds the agent after the file, and `required` after the agent when the step requires it. A step with no agent has three columns. A workflow that names no instruction document still prints the `config` row.

The step rows of the workflow that the example of `workflow create` makes, run in the folder `/srv/flows/docs-flow`:

```
draft    agent  /srv/flows/docs-flow/steps/draft.md  claude
check    agent  /srv/flows/docs-flow/steps/check.md  codex  required
publish  human  /srv/flows/docs-flow/steps/publish.md
```

### `tasma workflow create <name> --step <step> [--step ...] [--title <title>] [--instruction <file> ...]`

Create a workflow: a folder named `<name>` that holds `workflow.yml`. Give one `--step` for each step, in the order of the steps. Repeat `--instruction` for each document that applies to every step. Prints the name.

A `--step` value has one of two forms, and one command can mix them:

- The comma form `<name>,<owner>,<file>`. The value is split at its first two commas: the step name, the owner (`agent` or `human`) and the path of the step document. A step name never contains `,`, and the path can.
- The YAML form, a value that starts with `{`: one YAML flow mapping, for example `'{name: check, owner: agent, file: steps/check.md, agent: codex}'`. Its keys:
  - `name`, `owner` and `file`: required, strings that are not empty.
  - `agent`: optional, a string that is not empty, or `null` or `~`. `null` and `~` remove the agent in `workflow edit`.
  - `agent_required`: optional, `true` or `false`, only with an `agent` that is a string.

  Each other key is refused. YAML reads a value that has no quotes by its own rules. A name or a file can have no quotes when all of these are true: it holds only letters, digits and the characters `-` `_` `.` `/` `:`; it starts with a letter, a digit, `_`, `.` or `/`; it does not end with `:`; and YAML does not read it as a number, a boolean or null, for example `1`, `1e3`, `true` or `null`. Put each other name or file in double quotes, and in the quotes write each `\` as `\\` and each `"` as `\"`. The owner and the agent need no quotes.

The meaning of `agent` and `agent_required` is in [`steps`](workflow-file-format.md#steps) of the workflow file format. A step has an agent only when its `--step` states one. A `--step` value that the CLI cannot read is a usage error. The daemon refuses an agent other than `claude` and `codex`, with exit code 1 and the error `the agent of the step "<step>" must be an agent that Tasma runs: claude, codex`.

```sh
tasma workflow create docs-flow --title "Docs flow" \
  --step '{name: draft, owner: agent, file: steps/draft.md, agent: claude}' \
  --step '{name: check, owner: agent, file: steps/check.md, agent: codex, agent_required: true}' \
  --step publish,human,steps/publish.md
```

A name that exists is refused. The rules for the paths and for the check are those of `workflow edit`.

### `tasma workflow install <name>`

Install a workflow that ships with Tasma, for example `dev`. The command makes the workflow folder `<workflows_path>/<name>/`, copies the documents of the workflow into it, and writes the `workflow.yml` that ships with the workflow. The paths in that file are relative to the workflow folder. It does not add the workflow to a project. Prints `installed  <folder>`, where `<folder>` is the workflow folder, or `exists` when a workflow of this name is already there, and then nothing changes. Both exit 0. A name that Tasma does not ship is refused. When something already stands at the workflow folder path and it holds no `workflow.yml`, the install is refused, and the error names the folder. `tasma workflow delete` removes the documents with the folder.

### `tasma workflow edit <name> [options]`

Change a workflow. Each flag writes one key of its `workflow.yml`:

- `--title` writes one value.
- `--step` and `--instruction` write lists. Repeat a flag for each entry. The list replaces the stored list. To change one step, give all the steps again. `--step` takes the two forms of `workflow create`.
- `--clear <field>` removes a key: `title` or `instructions`. The steps cannot be removed.

A relative path starts at the working directory; the workflow stores the absolute path. A `~/` path is stored as given. Each step document and each instruction must be a file. The daemon checks the result with the rules of the workflow file format (see [workflow-file-format.md](workflow-file-format.md)): a step name that breaks the name rule, a duplicate step name, an owner outside `agent` and `human`, and a `--step` that states an agent other than `claude` and `codex` are refused. A change that fails the check writes nothing.

The comments of the file, its other keys and the other keys of a step whose name stays the same do not change. A comment inside the list of steps is lost. A `workflow.yml` that is a symbolic link is refused.

Only `--step` changes the agent of a step:

- A step whose name stays keeps its `agent` and `agent_required` when its `--step` states no `agent`: the comma form, or a mapping with no `agent` key.
- `agent: <agent>` sets the agent. Without `agent_required: true`, the step prefers the agent, also when it required it before.
- `agent: null` or `agent: ~` removes `agent` and `agent_required`.
- A step with a new name has an agent only when its `--step` states one.

For example, this edit keeps the agent of `draft` and removes the agent of `check`:

```sh
tasma workflow edit docs-flow \
  --step draft,agent,steps/draft.md \
  --step '{name: check, owner: agent, file: steps/check.md, agent: null}' \
  --step publish,human,steps/publish.md
```

A task can stay on a step that the edit removes or renames. For each such task, in all projects, the command writes one `tasma: note: step-stale` line to stderr. A task in a final status is not named. Prints the name.

### `tasma workflow delete <name>`

Remove a workflow folder and everything in it. A folder that holds no `workflow.yml` is refused and does not change. A workflow that a project lists is refused, and the error names the projects. Remove the workflow from those projects first with `project edit`. The delete is also refused when the `config.yml` of a project is missing or cannot be read, because that project can list the workflow. Tasks are not checked. The command does not ask for confirmation. Prints the removed name.

## daemon

`daemon start` and `daemon stop` act only on the daemon of `$HOME/.tasma`. They refuse `--daemon` and `TASMA_DAEMON_URL`.

The daemon serves `GET /task/<TAG>-<number>` without a token, for task links in places that open only `http` links, for example `http://127.0.0.1:8278/task/AB-12`. The page opens `tasma://task/AB-12`, so the browser asks to open Tasma. The link uses the default address `http://127.0.0.1:8278` and works only while a daemon answers there. A click on the link opens whatever page answers at that address: when your daemon does not hold the port, another OS user or another local process can hold it and serve a page of its own.

### `tasma daemon start`

Start the daemon if no daemon of your OS user answers. Prints `tasma-daemon <version> at <url>`.

### `tasma daemon status`

Print `tasma-daemon <version> at <url>`. If no daemon answers, or only the daemon of another OS user answers, the command fails with exit code 3.

### `tasma daemon stop`

Stop the daemon and wait up to 10 seconds. Prints `tasma-daemon at <url> stopped`. If no daemon of your OS user runs, prints `no daemon is running` and exits with code 0.
