# Agents

A chat in Tasma runs an AI agent in the folder of a project. The agent is Claude Code or Codex. Select the default agent in Settings → Agents. A workflow step can name the agent of its chat: see [The agent of a step chat](#the-agent-of-a-step-chat).

## Requirements

Tasma runs your own install of the agent. Tasma does not include an agent, and it stores no credentials.

For Claude Code:

1. Install Claude Code. See [Set up Claude Code](https://code.claude.com/docs/en/setup).
2. In a terminal, run `claude` one time and log in.

For Codex:

1. Install the Codex CLI. See [Codex CLI](https://learn.chatgpt.com/docs/codex/cli).
2. In a terminal, run `codex login`.

## The agent of a step chat

A new step chat runs in the first agent of this list:

1. The agent that you pick for the start or the restart: in the app, or with `tasma chat start <id> --agent <agent>`.
2. The agent of the step: `agent` in `workflow.yml`. See [`steps`](workflow-file-format.md#steps) in the workflow file format.
3. The default agent: Settings → Agents, or `default_agent` in the [main configuration](cli.md#config).

A chat that exists keeps its agent. A start that gives back the open chat of the step chooses no agent. A restart with no agent that you pick takes the agent of the step, else the default agent, not the agent of the old chat. The rule applies to the chat of each step, also of a step whose owner is `human`.

### Preferred and required

A step prefers its agent. With `agent_required: true`, the step requires its agent.

- The step prefers an agent that is not available: the chat runs in the default agent. The chat shows the line `This chat runs in <chat agent>, not in <step agent>, the agent of its step: <reason>`, and `tasma chat start` prints the note `tasma: chat <n> of <id> runs in <agent>, not in <step agent> that its step names: <reason>`. When the default agent is that same agent, the chat fails with the reason, and there is no line and no note.
- The step prefers an agent that Tasma cannot run: the chat runs in the default agent, with the reason `Tasma cannot run <agent> yet`.
- The step requires an agent that is not available: the chat fails with the reason. The table in [Errors](#errors) tells what to do.
- The step requires an agent that Tasma cannot run, for example a name other than `claude` and `codex` from a hand edit of `workflow.yml`: when you pick no agent, Tasma refuses the start and makes no chat. `tasma chat start` exits 1 with the error `daemon/agent-not-supported: the step "<step>" requires the agent "<agent>", which Tasma cannot run`. With an agent that you pick, the chat starts in that agent.

An agent that you pick has no fallback: when it cannot run, the chat fails with the reason. Tasma does not check the usage limit of an agent that you pick.

### When a step agent is not available

A step agent is not available when Tasma cannot run it, or when one of these reasons applies:

- `Claude Code is not installed`
- `Codex is not installed`
- `Claude is not logged in. Run "claude /login" in a terminal.`
- `Codex is not logged in. Run "codex login" in a terminal.`
- `Tasma could not read the environment of your login shell (<shell>): <cause>`
- `<Agent> is at its usage limit until <time>`
- `<Agent> is at its usage limit`, when the agent gave no reset time

`<Agent>` is `Claude` or `Codex`. `<time>` is the local day and time of the reset, for example `10 Nov 05:00`.

Tasma counts an agent at its usage limit from the last limit that a chat of the agent met, until the reset time, or for 5 hours when the agent gave no reset time. An answer of the agent in a chat ends it earlier. Tasma checks the limit before the install and the login.

A login check that gives no result, for example a check that runs out of time, counts as available.

### Choose the agent in the app

The app shows an agent choice only when 2 or more agents are ready: installed and logged in.

- **Task view.** The button `Start <step>` has a menu. Its group `Start <step> in` has one item for each ready agent. The mark `step agent` or `default` shows the agent that the button uses. The button sends no agent, so Tasma chooses the agent by the list above.
- **Board.** The card menu and the context menu of a card have the submenu `Start <step> in` under `Start <step>`. The submenu does not show while the step has a chat that continues.
- **Restart dialog**, from the task view, the card menus and the Chats screen. The field `Agent` selects the agent of the new chat. It starts at the agent with the mark. With no marked agent, it shows `Step agent or default`. A restart with the marked agent or with no selection takes the agent of the step, else the default agent.
- **Workflow screen.** Under the file of a step with an agent, the screen shows `Agent: <name>`, or `Agent: <name>, required`. The screen cannot change the agent of a step.

While the agent of the step is at its usage limit, the mark is on the default agent, or on no agent when the start fails. The app learns of a limit when it reads the agents again, for example after a start from the app.

The app shows the name of an agent as `Claude` or `Codex`. A name that Tasma does not know shows as it is written. The line of a chat that runs in the default agent can cut a long reason.

### Set the agent of a step

Give the step in the YAML form of `--step` to [`tasma workflow create`](cli.md#tasma-workflow-create-name---step-step---step----title-title---instruction-file-) or [`tasma workflow edit`](cli.md#tasma-workflow-edit-name-options). `workflow edit` replaces the list of steps, so give all the steps. A step that keeps its name and is given in the comma form keeps its agent.

```sh
tasma workflow edit docs-flow \
  --step draft,agent,steps/draft.md \
  --step '{name: check, owner: agent, file: steps/check.md, agent: codex, agent_required: true}' \
  --step publish,human,steps/publish.md
```

To start one chat in another agent, run `tasma chat start <id> --agent <agent>`. When the step has a chat that continues in another agent, add `--restart`.

## How Tasma finds the agent

The Tasma daemon starts the agent of each chat. The daemon looks for an executable file named `claude` or `codex` in the folders of `PATH`:

1. The `PATH` of the daemon. A daemon that the `tasma` command starts from a terminal has the environment of that terminal.
2. If the file is not there, the daemon reads the environment of your login shell one time, and looks on the `PATH` of that environment. This is the usual case when Tasma starts from Finder or the Dock: the daemon then has only the `PATH` of macOS, `/usr/bin:/bin:/usr/sbin:/sbin`.

To read the environment, the daemon runs your login shell (`$SHELL`) in your home folder, with these flags:

| Shell | Flags |
|---|---|
| `fish` | `-l -c` |
| `csh`, `tcsh` | `-i -c` |
| `pwsh` | `-Login -Command` |
| All other shells, for example `zsh` and `bash` | `-l -i -c` |

With these flags, most shells read the same init files as in a terminal. These shells are different:

- `csh` and `tcsh` do not start as login shells, so they do not read `/etc/csh.login` and `~/.login`. On macOS, `/etc/csh.login` adds the folders of `/etc/paths`, for example `/usr/local/bin`. Set `PATH` in `~/.tcshrc` or `~/.cshrc`.
- `fish` does not start as an interactive shell, so the parts of `config.fish` inside `if status is-interactive` do not run. Set `PATH` outside these parts.

The read stops after 10 seconds.

The agent gets the full environment in which Tasma found the agent. Thus the tools of the agent find the same programs as in a terminal.

The `claude` on your `PATH` can be a script that starts Claude Code with its own `--settings`. Tasma also gives `--settings`, and Claude Code uses only the last one, without an error. Thus the `--settings` of the script, for example its deny rules, sandbox settings and hooks, do not apply in Tasma chats. Put such settings in the managed settings or in the user settings of Claude Code.

The daemon keeps that environment until it stops. After you change `PATH` in a shell init file, run `tasma daemon stop`. The next daemon reads the environment again.

## `TASMA_RESOLVING_ENVIRONMENT`

While Tasma reads the environment of your login shell, the variable `TASMA_RESOLVING_ENVIRONMENT` is `1`. An init file can use it to skip slow parts, for example:

```sh
if [ "$TASMA_RESOLVING_ENVIRONMENT" != 1 ]; then
  # Slow parts here.
fi
```

## When the agent runs

- A new Claude Code chat starts in the Auto permission mode, also when your Claude Code settings set `permissions.defaultMode` to `default`, `manual` or `dontAsk`. Two things change this: a mode that you pick in a chat is the start mode of your next chats, except Bypass permissions, and a `permissions.defaultMode` of `acceptEdits`, `plan` or `bypassPermissions` applies while you have not picked a mode. On a model that does not support Auto, Claude Code uses Accept edits.
- A new Codex chat starts in the permission profile that `default_permissions` of your Codex config selects, when you defined that profile. Else it starts in Auto review: Tasma does not use a built-in profile, for example `:read-only`, or the `sandbox_mode` of your Codex config. Tasma uses the `approval_policy` of your Codex config only in a profile that you defined. A mode that you pick in a chat is the start mode of your next chats, except Full access.
- A model or an effort that you pick in a chat is the start model or effort of your next chats with that agent. When you pick a model, the Effort picker loads until the agent sends the efforts of the new model. A model with no effort option has no Effort picker.
- A chat that continues after a stop, for example after a usage limit, an idle stop or a restart of Tasma, continues with the model, the effort and the mode that it had at the stop. Your Claude Code settings and the start values of your next chats do not change it. Tasma does not set plan mode again, and when the agent no longer offers a value, the agent uses its own value. When Claude Code cannot continue in the mode of a chat, for example because your company turned it off, the chat continues in the `permissions.defaultMode` of your Claude Code settings if that mode is available and is not Auto, and in Manual otherwise. The mode of a scheduled chat has other rules, at its start and when it continues: see [Schedules](#schedules).
- For each model, Tasma keeps the efforts that the agent sent the last time a chat used that model. In New chat, the Effort picker shows the efforts of the model that New chat shows, and changes at once when you pick a model. A model that no chat has used yet has no Effort picker in New chat. For a model other than the start model, the effort that New chat shows is your start effort when that model offers it, else the effort of the last chat with that model; the agent can start with another effort. An effort that you pick in New chat applies to the new chat when its model offers it.
- For each agent, Tasma keeps the list of modes and models that the agent sent at its last new chat. When the app reads this list and it is missing or older than 7 days, Tasma starts the agent in a new empty folder under `~/Library/Caches`, gets the list, stops the agent and removes the folder. For Claude Code, your `SessionStart` hooks run at that start, and Tasma does not save that session, so `claude --resume` does not show it. After a failure, Tasma tries again after 10 minutes at the earliest.
- For each project, Tasma keeps the list of commands and skills that each agent sent in the last chat of the project. In New chat, `/` at the start of the message shows this list for the selected project and agent. A project shows no commands until a chat of that agent runs in it.
- Tasma stops the agent of a chat 10 minutes after its last answer, or 1 hour after it in a step whose owner is `human` or in a chat with no task. Commands that the agent started in the background stop with it. A program that runs as a daemon, for example a Docker container, keeps running.
- Tasma tells the agent to mark each command that it runs in the background: `[job]` for a command that ends by itself, for example tests or a build, and `[service]` for a command that runs until something stops it, for example a dev server. Claude puts the mark at the start of the description of the command. Codex puts it at the end of the command line as a shell comment, for example `npm test # [job]`.
- While a `[job]` runs, Tasma does not stop the agent. When the job ends, Claude reports its result by itself. Codex does not continue by itself: the chat shows that it needs you, and you send a message to continue. After the job ends, the agent gets one more period of 10 minutes, or 1 hour. A `[service]` and a command with no mark stop with the agent.
- A `[job]` keeps the agent for at most 2 hours after the last activity in the chat, and the time that the Mac sleeps does not count. Then the chat fails.
- While subagents of the agent work, the composer shows a button with their number, for example `2 agents`. A press on the button opens the list: the name of each subagent, its role in a Claude chat, and the time since it started. The chat does not show the steps of a subagent. It shows the permission requests and the questions of a subagent.
- While a subagent works, the chat shows that the agent works, also after the answer of the agent, and Tasma does not stop the agent. Subagents keep the agent for at most 2 hours after the last activity in the chat. Then the chat fails.
- Stop also ends the subagents. In a Claude chat, it also ends the commands that the subagents started in the background, and Claude does not continue after it. There is one exception: when a subagent or a background command ended before the stop, or a background command ends after it, Claude can report the result by itself. A second stop ends that report.
- When you send a message while Claude works, Claude does not stop. It reads the message after the command that runs or the reply that it writes. To end the work at once, stop the agent. A message that Claude has not read when you stop it, when it crashes or when Tasma updates does not reach Claude. Send it again.
- The next message starts the agent again, and the agent keeps the conversation.
- A stop of the daemon, for example at an update of the app, interrupts a running answer. Send a message to continue.

## Attachments

A message in the app can carry images and text files. Add them with the `+` button of the composer (Attach files), with a paste of an image, or with a drop on the composer. A message can have files and no text, also while the agent works.

- An image is a PNG, JPEG, GIF or WebP file. Tasma converts another image that macOS can open, for example HEIC or TIFF. It scales an image down to 1568 pixels on its long edge, and encodes a large image again until it is small enough for the agent. Tasma cannot read an image file over 50 MB.
- A text file is a file in UTF-8 with no NUL byte, of 5 MB at most.
- The files of one message are 20 MB at most, and 100 files at most.
- Tasma refuses other files, for example a PDF, and tells why under the composer.
- The agent gets an image as an image. It gets a text file as a link to the copy that Tasma stores, and reads the parts that it needs. The folder of the copies is an extra folder of the agent session, so the agent reads them with no permission request, and it can also write there.
- Tasma stores each file with its chat, under `~/.tasma`, and removes it with the task or the project of the chat. A sent message shows its files. A press on a file opens the image, or the text that the agent got.
- After a restart of the app, the draft of a chat keeps its text, not its files. The CLI cannot attach files.

## Usage limits

When a usage limit of Claude or Codex stops a chat, for example the 5-hour limit, Tasma can continue the chat when the limit resets. This is off by default. To turn it on, turn on Auto-continue chats after a usage limit resets in Settings → Agents, or run `tasma config edit --continue-after-limit on`.

- At the reset time, Tasma sends `The usage limit has reset. Continue the work.` to each active chat that the limit stopped.
- Tasma continues a chat only when the agent gives the reset time. A limit with no reset time, for example "You're out of usage credits", does not end at a set time. Send a message when you can continue.
- If the Mac sleeps or Tasma does not run at the reset time, Tasma continues the chat when it runs again, but only within 24 hours after the reset.
- Tasma does not continue a chat that you marked as not active, an old chat of a step that you restarted, or a chat of a closed task.
- While an agent is at its usage limit, a new step chat with no agent that you pick, whose step names that agent, runs in the default agent. It fails when the step requires the agent, or when the default agent is that same agent. See [When a step agent is not available](#when-a-step-agent-is-not-available).

## Schedules

A schedule starts a new project chat with a prompt at the times that you set. The chat has no task. With no agent in the schedule, the chat uses the default agent. The options of a schedule apply only to its chats: they do not change the start values of your next chats.

A scheduled chat always starts in Auto mode: Auto for Claude Code, and Auto review for Codex. The start mode of New chat and the settings of the agent do not change this. The start values of New chat give only the other options that the schedule does not set, for example the model.

- When Auto is not available, for example because your company turned it off, the chat runs in Manual for Claude Code and in Read-only for Codex. The agent then asks for permissions.
- A scheduled chat that continues after a stop gets Auto mode, or the mode that you picked in that chat. When the agent does not accept that mode, the chat continues in Manual for Claude Code and in Read-only for Codex. It does not keep the mode that it had at the stop.
- On a model that does not support Auto, Claude Code uses Accept edits and shows a notice.
- In Auto, the agent can still ask for a permission. The chat then waits for your answer, and Tasma skips the later runs of the schedule until you answer.
- A mode that you pick in a scheduled chat applies to that chat, and it becomes the start mode of New chat as in any other chat. The next runs of the schedule still start in Auto mode.

- A run starts up to 1 minute after its time. The times are in the time zone of the Mac.
- A run occurs only while the Tasma daemon runs and the Mac is awake. The daemon continues after the app quits. After a restart of the Mac, it does not run until you open Tasma or run `tasma`.
- Missed runs: when the daemon runs again or the Mac wakes, Tasma starts only the last missed run of each schedule, and only within 24 hours after its time.
- Tasma skips a run while the last chat of the schedule still works. The chat also works while it waits for a permission or for the answer to a question, and while a `[job]` or a subagent runs. A skipped run does not run later. A chat that only waits for your next message does not stop a run.
- A start that Tasma refuses makes no chat, for example when the project has no folder. An agent that cannot run makes a chat with the error of the table in [Errors](#errors). A usage limit acts as in a new chat.
- When the agent finishes the work, the chat goes to Other chats and does not show "Needs you". A question that the agent writes only as text does not keep the chat in Active.
- The chat stays in Active while it waits for a permission or for the answer to a question, and after a failure, a usage limit or an interruption.
- After you send a message in the chat, it acts as any other chat with no task: it stays in Active when the agent finishes.
- The agent of a scheduled chat stops 1 hour after its last answer, as in each chat with no task.

### The schedules file

The schedules of a project are in `~/.tasma/projects/<TAG>/schedules.yml`. You can edit this file by hand:

```yaml
next_schedule_id: 3
schedules:
  - id: 1
    name: Morning inbox
    prompt: Sort the new letters in the folder inbox.
    days: [mon, tue, wed, thu, fri]
    times: ["08:30", "14:00"]
    enabled: true
  - id: 2
    name: Weekly report
    prompt: |
      Read the notes of this week.
      Write a report of one page.
    days: [fri]
    times: ["16:00"]
    enabled: true
    agent: claude
    options:
      model: opus
```

| Field | Rule |
|---|---|
| `id` | Required. A whole number of 1 or more, different for each schedule of the file. |
| `name` | Required. One line of text that is not blank. |
| `prompt` | Required. Text that is not blank. It is the first message of the chat. |
| `days` | Required. A list of one or more different values of `mon`, `tue`, `wed`, `thu`, `fri`, `sat` and `sun`. |
| `times` | Required. A list of one or more different times from `"00:00"` to `"23:59"`, each with 2 digits for the hour and 2 for the minute. |
| `enabled` | Required. `true` or `false`. A schedule with `false` does not run. |
| `agent` | Optional. `claude` or `codex`. |
| `options` | Optional, and only with `agent`. At most 16 entries from the name of an option of the agent to a value, for example `model: opus`. No name and no value is empty. |

- A `mode` in the options has no effect, because a scheduled chat always starts in Auto mode. `tasma schedule create` and `tasma schedule edit` refuse it. When the file holds a `mode`, remove it before you change the model or the effort in the app: delete it from the file, or run `tasma schedule edit <tag> <n> --clear options`, which removes all options.
- **Check the values of `options`.** When the agent does not offer or does not accept a value, for example `model: opsu`, Tasma does not apply it, and the chat runs with the start value of New chat. The run still counts as started.
- A schedule with the value `plan` of `collaboration_mode` for `codex` makes no chat: Tasma refuses the start.
- Tasma sets `next_schedule_id`, the id of the next new schedule. Do not make it lower.
- An entry that breaks a rule does not run, and the other entries do. When the file cannot be read, no schedule of the project runs.
- Tasma sees an edit within 1 minute. A new schedule, a new time and a schedule that you turn on do not run for a time that is already past.
- The file `schedule-runs.json` in the same folder belongs to Tasma. Do not edit it.

## Errors

A chat that cannot run its agent, whose agent refuses a command, or whose agent Tasma stops after a long job, fails with one of these texts. After you correct the cause, send a message in the chat. Tasma starts the agent again. In a chat with no task, `Start a new chat for this step.` reads `Start a new chat.`, and you start a new chat of the project.

| Text | What to do |
|---|---|
| `Claude Code is not installed` | Install Claude Code. `claude` must be an executable file on the `PATH` that Tasma reads. To see it, run `<shell> <flags> '/usr/bin/which claude'` with the flags of your shell from the table in [How Tasma finds the agent](#how-tasma-finds-the-agent), for example `zsh -l -i -c '/usr/bin/which claude'`. Tasma does not find a shell alias or a shell function, for example the alias of an old local install in `~/.claude/local`. |
| `Codex is not installed` | Install the Codex CLI. `codex` must be an executable file on the `PATH` that Tasma reads. To see it, run `<shell> <flags> '/usr/bin/which codex'` with the flags of your shell from the table in [How Tasma finds the agent](#how-tasma-finds-the-agent). |
| `Claude is not logged in. Run "claude /login" in a terminal.` | Run `claude /login` in a terminal, then send a message in the chat. |
| `Codex is not logged in. Run "codex login" in a terminal.` | Run `codex login` in a terminal, then send a message in the chat. |
| `<Agent> is at its usage limit until <time>` | Wait until that time, then send a message in the chat. With no time in the text, send a message when you can use the agent again. As an alternative, restart the step and pick another agent. |
| `Tasma could not read the environment of your login shell (<shell>): <cause>` | Make sure that `<shell> <flags> true` ends in less than 10 seconds and asks no questions. Use the flags of your shell from the table in [How Tasma finds the agent](#how-tasma-finds-the-agent), for example `zsh -l -i -c true` or `tcsh -i -c true`. Use `TASMA_RESOLVING_ENVIRONMENT` to skip slow parts of your init files. As an alternative, run `tasma daemon stop` and then `tasma daemon start` in a terminal: that daemon has the environment of the terminal. |
| `Claude no longer has the conversation of this chat. Start a new chat for this step.` | Claude Code deletes old conversations: see the setting `cleanupPeriodDays`, 30 days by default. Start a new chat for the step. |
| `Codex no longer has the conversation of this chat. Start a new chat for this step.` | Start a new chat for the step. |
| `Internal error: Claude Code skipped the invalid settings file <file> (<cause>), …` | Correct the file, then send a message in the chat. Claude Code would ignore the permission rules of this file. |
| `Invalid request: /clear would start a new conversation that this session can't follow. …` | Start a new chat. The commands `/reset` and `/new` give the same error. To continue in the same chat, send another message. Claude does not get the refused command, but it gets the messages that you sent after it. |
| `Invalid request: /plugin can't run while Claude is working. …` | Wait until Claude ends its work, then send the command again. |
| `The folder of this chat no longer exists: <folder>. Start a new chat for this step.` | The folder of the project moved or was deleted. Start a new chat for the step. The new chat starts in the current folder of the project. |
| `The subagent "<name>" ran for 2 hours with no update, so Tasma stopped the agent. Send a message to continue.` | The subagent did not end its work. With more than one subagent, the text gives each name. Send a message in the chat. |
| `The background command "<name>" ran for 2 hours with no update from the agent, so Tasma stopped the agent. Send a message to continue.` | Find why the command did not end, for example a test that waits for input or a child process that it left running. Then send a message in the chat. |
