import { describe, expect, it } from "vitest";
// Relative: this package declares no exports, so its own name does not resolve.
import { workflow } from "../../src/commands/workflow.js";
import { CWD, HEALTH, HINT, ok, runCommand } from "../helpers.js";
import type { Ran } from "../helpers.js";

/** Runs a verb of the noun against a server answering the table, and reports what it wrote. */
function runWorkflow(
  args: string[],
  table: Record<string, unknown> = {},
  options: { cwd?: string } = {},
): Promise<Ran> {
  return runCommand(workflow, args, table, options);
}

const CREATED = "POST /workflows";
const UPDATED = "PATCH /workflows/flow-a";
const DELETED = "DELETE /workflows/flow-a";
const INSTALLED = "POST /workflows/flow-a/install";

const WRITTEN = ok({ name: "flow-a", file: "/flows/flow-a/workflow.yml", steps: [], instructions: [] });

/** The object the write sent, which is the last call behind the probe that proved the address. */
async function sent(args: string[], table: Record<string, unknown>, options: { cwd?: string } = {}): Promise<unknown> {
  const { code, bodies } = await runWorkflow(args, table, options);

  expect(code, args.join(" ")).toBe(0);

  return bodies.at(-1);
}

/** Asserts that an invocation was refused from argv alone, with the line it names and no call made. */
async function refuses(args: string[], line: string, options: { cwd?: string } = {}): Promise<void> {
  const { code, out, err, seen } = await runWorkflow(args, {}, options);

  expect(code, args.join(" ")).toBe(2);
  expect(out, args.join(" ")).toBe("");
  expect(err, args.join(" ")).toBe(`tasma: ${line}\n${HINT}`);
  expect(seen, args.join(" ")).toEqual([]);
}

describe("workflow create", () => {
  it("sends the steps in order and prints the name", async () => {
    const args = ["create", "flow-a", "--step", "a:one,agent,/docs/one.md", "--step", "a:two,human,/docs/two.md"];
    const { code, out, err, seen, bodies } = await runWorkflow(args, { [CREATED]: WRITTEN });

    expect(code).toBe(0);
    expect(out).toBe("flow-a\n");
    expect(err).toBe("");
    expect(seen).toEqual([HEALTH, CREATED]);
    expect(bodies.at(-1)).toEqual({
      name: "flow-a",
      steps: [
        { name: "a:one", owner: "agent", file: "/docs/one.md" },
        { name: "a:two", owner: "human", file: "/docs/two.md" },
      ],
    });
  });

  it("sends the title, and the instructions and the step files made absolute", async () => {
    const args = ["create", "flow-a", "--title", "Flow A", "--step", "one,agent,one.md", "--instruction", "rules.md"];

    expect(await sent(args, { [CREATED]: WRITTEN })).toEqual({
      name: "flow-a",
      title: "Flow A",
      steps: [{ name: "one", owner: "agent", file: `${CWD}/one.md` }],
      instructions: [`${CWD}/rules.md`],
    });
  });

  it("keeps a ~/ path and a comma inside the file", async () => {
    const args = ["create", "flow-a", "--step", "one,agent,~/docs/a,b.md"];

    expect(await sent(args, { [CREATED]: WRITTEN })).toMatchObject({
      steps: [{ name: "one", owner: "agent", file: "~/docs/a,b.md" }],
    });
  });

  it("sends a step name and an owner the daemon judges as they were typed", async () => {
    expect(await sent(["create", "flow-a", "--step", "Bad Name,robot,/x.md"], { [CREATED]: WRITTEN })).toMatchObject({
      steps: [{ name: "Bad Name", owner: "robot", file: "/x.md" }],
    });
  });

  it("reports a refusal the daemon answered with, at exit 1", async () => {
    const { code, out, err } = await runWorkflow(["create", "flow-a", "--step", "one,agent,/x.md"], {
      [CREATED]: { ok: false, error: { kind: "store", code: "workflow-exists", message: 'the workflow "flow-a" exists' } },
    });

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe('tasma: store/workflow-exists: the workflow "flow-a" exists\n');
  });

  it("refuses every fault visible from argv alone, before it reaches a daemon", async () => {
    await refuses(["create"], "workflow create needs a workflow name");
    await refuses(["create", ""], "workflow create needs a workflow name");
    await refuses(["create", "a/b", "--step", "one,agent,/x.md"], "not a workflow name: a/b");
    await refuses(["create", "flow-a"], "workflow create needs --step <name>,<owner>,<file>");
    await refuses(["create", "flow-a", "--step", ""], "--step needs a value");
    await refuses(["create", "flow-a", "--step", "one"], "--step needs <name>,<owner>,<file>: one");
    await refuses(["create", "flow-a", "--step", "one,agent"], "--step needs <name>,<owner>,<file>: one,agent");
    await refuses(["create", "flow-a", "--step", ",agent,/x.md"], "--step needs <name>,<owner>,<file>: ,agent,/x.md");
    await refuses(["create", "flow-a", "--step", "one,,/x.md"], "--step needs <name>,<owner>,<file>: one,,/x.md");
    await refuses(["create", "flow-a", "--step", "one,agent,"], "--step needs <name>,<owner>,<file>: one,agent,");
    await refuses(["create", "flow-a", "--step", "one,agent,/x.md", "--title", ""], "--title needs a value");
    await refuses(["create", "flow-a", "--step", "one,agent,/x.md", "--instruction", ""], "--instruction needs a value");
  });

  it("refuses a relative path where the working directory could not be read", async () => {
    await refuses(
      ["create", "flow-a", "--step", "one,agent,one.md"],
      "the working directory could not be read; state --step as an absolute path",
      { cwd: "" },
    );
    await refuses(
      ["create", "flow-a", "--step", "one,agent,/one.md", "--instruction", "rules.md"],
      "the working directory could not be read; state --instruction as an absolute path",
      { cwd: "" },
    );
  });
});

describe("the YAML form of --step", () => {
  const REQUIRED = "{name: one, owner: agent, file: /docs/one.md, agent: codex, agent_required: true}";

  it("sends the step and a required agent", async () => {
    expect(await sent(["create", "flow-a", "--step", REQUIRED], { [CREATED]: WRITTEN })).toEqual({
      name: "flow-a",
      steps: [{ name: "one", owner: "agent", file: "/docs/one.md" }],
      step_agents: { one: { agent: "codex", agent_required: true } },
    });
  });

  it("sends a preferred agent alone, also where agent_required is false", async () => {
    for (const value of [
      "{name: one, owner: agent, file: /docs/one.md, agent: claude}",
      "{name: one, owner: agent, file: /docs/one.md, agent: claude, agent_required: false}",
    ]) {
      expect(await sent(["create", "flow-a", "--step", value], { [CREATED]: WRITTEN }), value).toEqual({
        name: "flow-a",
        steps: [{ name: "one", owner: "agent", file: "/docs/one.md" }],
        step_agents: { one: { agent: "claude" } },
      });
    }
  });

  it("reads the JSON form", async () => {
    const value = '{"name": "one", "owner": "human", "file": "/docs/one.md", "agent": "codex"}';

    expect(await sent(["create", "flow-a", "--step", value], { [CREATED]: WRITTEN })).toEqual({
      name: "flow-a",
      steps: [{ name: "one", owner: "human", file: "/docs/one.md" }],
      step_agents: { one: { agent: "codex" } },
    });
  });

  it("mixes the two forms in the order of the flags", async () => {
    const args = [
      "create", "flow-a",
      "--step", "a:one,human,/docs/one.md",
      "--step", "{name: 'a:two', owner: agent, file: /docs/two.md, agent: codex}",
      "--step", "a:three,agent,/docs/three.md",
    ];

    expect(await sent(args, { [CREATED]: WRITTEN })).toEqual({
      name: "flow-a",
      steps: [
        { name: "a:one", owner: "human", file: "/docs/one.md" },
        { name: "a:two", owner: "agent", file: "/docs/two.md" },
        { name: "a:three", owner: "agent", file: "/docs/three.md" },
      ],
      step_agents: { "a:two": { agent: "codex" } },
    });
  });

  it("makes a relative file absolute, and keeps a ~/ file and a quoted file that holds a comma", async () => {
    const args = [
      "create", "flow-a",
      "--step", "{name: one, owner: agent, file: steps/one.md}",
      "--step", "{name: two, owner: agent, file: ~/steps/two.md}",
      "--step", "{name: three, owner: agent, file: \"/steps/a, b.md\"}",
    ];

    expect(await sent(args, { [CREATED]: WRITTEN })).toEqual({
      name: "flow-a",
      steps: [
        { name: "one", owner: "agent", file: `${CWD}/steps/one.md` },
        { name: "two", owner: "agent", file: "~/steps/two.md" },
        { name: "three", owner: "agent", file: "/steps/a, b.md" },
      ],
    });
  });

  it("sends a step named __proto__ as an entry of its own", async () => {
    const { bodies } = await runWorkflow(
      ["create", "flow-a", "--step", "{name: __proto__, owner: agent, file: /x.md, agent: codex}"],
      { [CREATED]: WRITTEN },
    );

    expect(JSON.stringify(bodies.at(-1))).toContain('"step_agents":{"__proto__":{"agent":"codex"}}');
  });

  it("sends null for agent: null and agent: ~ on edit", async () => {
    for (const agent of ["null", "~"]) {
      const value = `{name: one, owner: agent, file: /x.md, agent: ${agent}}`;

      expect(await sent(["edit", "flow-a", "--step", value], { [UPDATED]: WRITTEN }), value).toEqual({
        steps: [{ name: "one", owner: "agent", file: "/x.md" }],
        step_agents: { one: null },
      });
    }
  });

  it("sends a new agent on edit", async () => {
    const args = ["edit", "flow-a", "--step", "one,human,/one.md", "--step", "{name: two, owner: agent, file: /two.md, agent: claude}"];

    expect(await sent(args, { [UPDATED]: WRITTEN })).toEqual({
      steps: [
        { name: "one", owner: "human", file: "/one.md" },
        { name: "two", owner: "agent", file: "/two.md" },
      ],
      step_agents: { two: { agent: "claude" } },
    });
  });

  it("sends no step_agents key for a step that states no agent, in either form", async () => {
    const args = ["edit", "flow-a", "--step", "one,agent,/one.md", "--step", "{name: two, owner: agent, file: /two.md}"];

    expect(await sent(args, { [UPDATED]: WRITTEN })).toEqual({
      steps: [
        { name: "one", owner: "agent", file: "/one.md" },
        { name: "two", owner: "agent", file: "/two.md" },
      ],
    });
  });

  it("reports an agent the daemon refuses, at exit 1", async () => {
    const message = 'the agent of the step "one" must be an agent that Tasma runs: claude, codex';
    const { code, out, err } = await runWorkflow(
      ["edit", "flow-a", "--step", "{name: one, owner: agent, file: /x.md, agent: robot}"],
      { [UPDATED]: { ok: false, error: { kind: "store", code: "workflow-change-invalid", message } } },
    );

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe(`tasma: store/workflow-change-invalid: ${message}\n`);
  });

  it("refuses a value the parser faults, before it reaches a daemon", async () => {
    const tag = "{name: one, owner: agent, file: !draft.md}";
    const open = "{name: one, owner: agent";

    for (const verb of ["create", "edit"]) {
      await refuses(
        [verb, "flow-a", "--step", tag],
        `--step cannot be read as YAML: Unresolved tag: !draft.md at line 1, column 33: ${tag}`,
      );
      await refuses(
        [verb, "flow-a", "--step", open],
        `--step cannot be read as YAML: Flow map must end with a } at line 1, column 25: ${open}`,
      );
    }
  });

  it("refuses a value that is more than one flow mapping", async () => {
    const value = "{name: one}: two";

    await refuses(["create", "flow-a", "--step", value], `--step needs one YAML flow mapping: ${value}`);
  });

  it("refuses a key other than the five keys, and names the first one", async () => {
    const cases: [string, string][] = [
      ["{name: one, owner: agent, file: /x.md, model: opus}", "model"],
      ["{name: one, owner: agent, file: /a, b.md}", "b.md"],
      ["{name: one, owner: agent, file: /x.md, [agent]: codex}", "[agent]"],
      ["{name:one,owner:agent,file:/x.md}", "name:one"],
      ["{name: one, owner: agent, file:/x.md}", "file:/x.md"],
      ["{\"name\": \"one\", \"owner\": \"agent\", \"file\": \"/x.md\", \"agnt\": \"codex\"}", "agnt"],
      ["{name: one, owner: agent, file: /x.md, 7: codex}", "7"],
      ["{: codex, name: one, owner: agent, file: /x.md}", ""],
    ];

    for (const [value, key] of cases) {
      await refuses(
        ["create", "flow-a", "--step", value],
        `--step takes only the keys name, owner, file, agent and agent_required, not "${key}": ${value}`,
      );
    }
  });

  it("refuses a name, an owner or a file that is absent, not a string or empty", async () => {
    const cases: [string, string][] = [
      ["{owner: agent, file: /x.md}", "name"],
      ["{name: 1, owner: agent, file: /x.md}", "name"],
      ["{name: \"\", owner: agent, file: /x.md}", "name"],
      ["{name: one, file: /x.md}", "owner"],
      ["{name: one, owner: true, file: /x.md}", "owner"],
      ["{name: one, owner: agent}", "file"],
      ["{name: one, owner: agent, file: ''}", "file"],
      ["{name: one, owner: agent, file: [a]}", "file"],
    ];

    for (const [value, key] of cases) {
      await refuses(["create", "flow-a", "--step", value], `--step needs ${key} as a string that is not empty: ${value}`);
    }
  });

  it("refuses an agent that is not a string that is not empty, and not an explicit null", async () => {
    for (const agent of [", agent: 7", ", agent: \"\"", ", agent:", ", agent: ", ", agent", ", agent: NULL", ", agent: Null", ", agent: [codex]"]) {
      const value = `{name: one, owner: agent, file: /x.md${agent}}`;

      for (const verb of ["create", "edit"]) {
        await refuses(
          [verb, "flow-a", "--step", value],
          `--step needs agent as a string that is not empty, or as null: ${value}`,
        );
      }
    }
  });

  it("refuses an agent_required that is not a boolean, or that has no agent", async () => {
    const notBoolean = "{name: one, owner: agent, file: /x.md, agent: codex, agent_required: yes}";

    await refuses(["create", "flow-a", "--step", notBoolean], `--step needs agent_required as true or false: ${notBoolean}`);

    for (const value of [
      "{name: one, owner: agent, file: /x.md, agent_required: true}",
      "{name: one, owner: agent, file: /x.md, agent_required: false}",
      "{name: one, owner: agent, file: /x.md, agent: null, agent_required: true}",
    ]) {
      await refuses(["edit", "flow-a", "--step", value], `--step states agent_required without an agent: ${value}`);
    }
  });

  it("refuses a relative file where the working directory could not be read", async () => {
    await refuses(
      ["create", "flow-a", "--step", "{name: one, owner: agent, file: one.md}"],
      "the working directory could not be read; state --step as an absolute path",
      { cwd: "" },
    );
  });
});

describe("workflow edit", () => {
  it("sends only the fields that were typed, and prints the name", async () => {
    const { code, out, seen, bodies } = await runWorkflow(["edit", "flow-a", "--title", "Flow B"], { [UPDATED]: WRITTEN });

    expect(code).toBe(0);
    expect(out).toBe("flow-a\n");
    expect(seen).toEqual([HEALTH, UPDATED]);
    expect(bodies.at(-1)).toEqual({ title: "Flow B" });
  });

  it("sends the steps and the instructions made absolute", async () => {
    const args = ["edit", "flow-a", "--step", "one,agent,one.md", "--instruction", "/rules.md"];

    expect(await sent(args, { [UPDATED]: WRITTEN })).toEqual({
      steps: [{ name: "one", owner: "agent", file: `${CWD}/one.md` }],
      instructions: ["/rules.md"],
    });
  });

  it("sends each clear as null", async () => {
    expect(await sent(["edit", "flow-a", "--clear", "title", "--clear", "instructions"], { [UPDATED]: WRITTEN }))
      .toEqual({ title: null, instructions: null });
  });

  it("writes a removed-step note after the name", async () => {
    const note = { code: "step-stale", message: 'ALPHA-1 is on the step "a:two"', path: "/tree/ALPHA-1.md" };
    const { out, err } = await runWorkflow(["edit", "flow-a", "--step", "a:one,agent,/x.md"], {
      [UPDATED]: ok({ name: "flow-a" }, [note]),
    });

    expect(out).toBe("flow-a\n");
    expect(err).toBe('tasma: note: step-stale: ALPHA-1 is on the step "a:two" (/tree/ALPHA-1.md)\n');
  });

  it("refuses every fault visible from argv alone, before it reaches a daemon", async () => {
    await refuses(["edit"], "workflow edit needs a workflow name");
    await refuses(["edit", "flow-a"], "workflow edit needs a change");
    await refuses(["edit", "flow-a", "--clear", "steps"], "not a clearable field: steps");
    await refuses(["edit", "flow-a", "--clear", ""], "--clear needs a field");
    await refuses(["edit", "flow-a", "--clear", "title", "--title", "x"], "--clear title and --title exclude each other");
    await refuses(
      ["edit", "flow-a", "--clear", "instructions", "--instruction", "/x.md"],
      "--clear instructions and --instruction exclude each other",
    );
    await refuses(["edit", "flow-a", "--title", ""], "--title needs a value; --clear title removes the field");
    await refuses(["edit", "flow-a", "--step", "one"], "--step needs <name>,<owner>,<file>: one");
    await refuses(
      ["edit", "flow-a", "--instruction", "rules.md"],
      "the working directory could not be read; state --instruction as an absolute path",
      { cwd: "" },
    );
  });
});

describe("workflow delete", () => {
  it("prints the removed name", async () => {
    const { code, out, seen } = await runWorkflow(["delete", "flow-a"], { [DELETED]: ok({ name: "flow-a" }) });

    expect(code).toBe(0);
    expect(out).toBe("flow-a\n");
    expect(seen).toEqual([HEALTH, DELETED]);
  });

  it("reports a workflow a project lists, at exit 1", async () => {
    const message = 'the workflow "flow-a" is listed by the project ALPHA';
    const { code, err } = await runWorkflow(["delete", "flow-a"], {
      [DELETED]: { ok: false, error: { kind: "store", code: "workflow-in-use", message } },
    });

    expect(code).toBe(1);
    expect(err).toBe(`tasma: store/workflow-in-use: ${message}\n`);
  });

  it("refuses a missing name and an extra argument", async () => {
    await refuses(["delete"], "workflow delete needs a workflow name");
    await refuses(["delete", "flow-a", "more"], "workflow delete takes one argument: more");
  });
});

describe("workflow install", () => {
  it("sends an empty object and prints the folder it installed to", async () => {
    const { code, out, err, seen, bodies } = await runWorkflow(["install", "flow-a"], {
      [INSTALLED]: ok({ result: "installed", folder: "/flows/flow-a" }),
    });

    expect(code).toBe(0);
    expect(out).toBe("installed  /flows/flow-a\n");
    expect(err).toBe("");
    expect(seen).toEqual([HEALTH, INSTALLED]);
    expect(bodies.at(-1)).toEqual({});
  });

  it("prints exists at exit 0", async () => {
    const { code, out, err } = await runWorkflow(["install", "flow-a"], { [INSTALLED]: ok({ result: "exists" }) });

    expect(code).toBe(0);
    expect(out).toBe("exists\n");
    expect(err).toBe("");
  });

  it("reports a refusal the daemon answered with, at exit 1", async () => {
    const message = "/flows/flow-a: the documents of this workflow go in this path, and it is not free";
    const { code, out, err } = await runWorkflow(["install", "flow-a"], {
      [INSTALLED]: { ok: false, error: { kind: "store", code: "path-taken", message, path: "/flows/flow-a" } },
    });

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe(`tasma: store/path-taken: ${message}\n`);
  });

  it("refuses a missing name, a name that is not one path component and an extra argument", async () => {
    await refuses(["install"], "workflow install needs a workflow name");
    await refuses(["install", ""], "workflow install needs a workflow name");
    await refuses(["install", "a/b"], "not a workflow name: a/b");
    await refuses(["install", "flow-a", "more"], "workflow install takes one argument: more");
  });

  it("refuses an answer of another shape, at exit 3", async () => {
    for (const data of [{ result: "installed" }, { result: "installed", folder: 7 }, { result: "other" }, {}, "exists", null]) {
      const { code, out, err } = await runWorkflow(["install", "flow-a"], { [INSTALLED]: ok(data) });

      expect(code, JSON.stringify(data)).toBe(3);
      expect(out).toBe("");
      expect(err).toContain("answered, but not with an install result\n");
    }
  });

  it("prints its usage", async () => {
    const { code, out, seen } = await runWorkflow(["install", "--help"]);

    expect(code).toBe(0);
    expect(out).toContain("Usage: tasma workflow install <name>");
    expect(seen).toEqual([]);
  });
});

describe("every workflow write", () => {
  it("refuses a flag it does not know, before it reaches a daemon", async () => {
    for (const args of [["create", "flow-a", "--bogus"], ["edit", "flow-a", "--bogus"], ["delete", "flow-a", "--bogus"], ["install", "flow-a", "--bogus"]]) {
      const { code, seen } = await runWorkflow(args);

      expect(code, args.join(" ")).toBe(2);
      expect(seen, args.join(" ")).toEqual([]);
    }
  });

  it("refuses an answer that is not a write receipt, at exit 3", async () => {
    const invocations: [string[], string][] = [
      [["create", "flow-a", "--step", "one,agent,/x.md"], CREATED],
      [["edit", "flow-a", "--title", "x"], UPDATED],
      [["delete", "flow-a"], DELETED],
    ];

    for (const [args, route] of invocations) {
      for (const data of [{ name: 7 }, {}, "flow-a", null]) {
        const { code, out, err } = await runWorkflow(args, { [route]: ok(data) });

        expect(code, `${args.join(" ")} ${JSON.stringify(data)}`).toBe(3);
        expect(out).toBe("");
        expect(err).toContain("answered, but not with a write receipt\n");
      }
    }
  });

  it("says that a step list replaces the stored one in the help of edit alone", async () => {
    const created = await runWorkflow(["create", "--help"]);
    const edited = await runWorkflow(["edit", "--help"]);

    expect(created.out).toContain("--step <step>");
    expect(created.out).not.toContain("replaces the stored one");
    expect(edited.out).toContain("A step; repeat it for every step, in order; the list replaces the stored one.");
  });

  it("names the two forms of --step, the five keys and the quote rule in the help of create and edit", async () => {
    for (const verb of ["create", "edit"]) {
      const { out } = await runWorkflow([verb, "--help"]);

      expect(out, verb).toContain("<name>,<owner>,<file>");
      expect(out, verb).toContain("{name: <name>, owner: <owner>, file: <file>, agent: <agent>, agent_required: true}");
      expect(out, verb).toContain("agent and agent_required are optional");
      expect(out, verb).toContain("Quote a value that holds");
    }
  });

  it("says how a step keeps and removes its agent in the help of edit alone", async () => {
    const created = await runWorkflow(["create", "--help"]);
    const edited = await runWorkflow(["edit", "--help"]);
    const rule = "A step that states no agent keeps its stored agent; agent: null removes it.";

    expect(created.out).not.toContain(rule);
    expect(edited.out).toContain(rule);
  });
});
