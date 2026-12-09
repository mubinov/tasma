import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { listFiles, type WalkLimits } from "../../src/files/list.js";
import { OTHER_UID, plant, projectsRoot } from "../helpers.js";

const NO_HOME = "/home-of-no-one";

const AS_ROOT = process.getuid?.() === 0;

/** A new temporary folder that holds each file of `files`, by its path relative to the folder. */
async function tree(files: Record<string, string>): Promise<string> {
  const folder = await projectsRoot();
  for (const [path, text] of Object.entries(files)) await plant(join(folder, path), text);
  return folder;
}

function limits(overrides: Partial<WalkLimits> = {}): WalkLimits {
  return { cap: 1000, bytes: 1024 * 1024, home: NO_HOME, uid: process.getuid!(), ...overrides };
}

async function list(folder: string, cap = 1000, home = NO_HOME): Promise<string[]> {
  return (await listFiles(folder, limits({ cap, home }))).files;
}

describe("listFiles in a folder with no repository", () => {
  it("lists all files breadth first, by code unit in each folder, with hidden files", async () => {
    const folder = await tree({
      "a/x/deep.txt": "",
      "b/top.txt": "",
      "src/main.ts": "",
      "a.txt": "",
      "B.txt": "",
      ".env.example": "",
    });

    await expect(listFiles(folder, limits())).resolves.toEqual({
      files: [".env.example", "B.txt", "a.txt", "b/top.txt", "src/main.ts", "a/x/deep.txt"],
      truncated: false,
    });
  });

  it("does not enter node_modules at any depth and does not list .DS_Store", async () => {
    const folder = await tree({
      "node_modules/pkg/index.js": "",
      "src/node_modules/dep/index.js": "",
      "src/.DS_Store": "",
      ".DS_Store": "",
      "src/main.ts": "",
    });

    expect(await list(folder)).toEqual(["src/main.ts"]);
  });

  it("lists a file named node_modules", async () => {
    const folder = await tree({ "src/node_modules": "" });

    expect(await list(folder)).toEqual(["src/node_modules"]);
  });

  it("never lists a .git folder or a .git file", async () => {
    const folder = await tree({ "one/.git/HEAD": "", "one/a.ts": "", "two/.git": "gitdir: /elsewhere", "two/b.ts": "" });

    expect(await list(folder)).toEqual(["one/a.ts", "two/b.ts"]);
  });

  it("gives an empty list for an empty folder", async () => {
    const folder = await tree({});

    await expect(listFiles(folder, limits())).resolves.toEqual({ files: [], truncated: false });
  });

  it("gives an empty list for a folder that does not exist", async () => {
    const folder = join(await tree({}), "gone");

    await expect(listFiles(folder, limits())).resolves.toEqual({ files: [], truncated: false });
  });
});

describe("listFiles with .gitignore", () => {
  it("applies the patterns of each .gitignore to its own folder and the folders below it", async () => {
    const folder = await tree({
      ".gitignore": "*.log\nbuild/\n!important.log\n",
      "app.log": "",
      "important.log": "",
      "a.tmp": "",
      "build/out.js": "",
      "src/build": "",
      "src/.gitignore": "*.tmp\n",
      "src/a.tmp": "",
      "src/x.ts": "",
    });

    expect(await list(folder)).toEqual([".gitignore", "a.tmp", "important.log", "src/.gitignore", "src/build", "src/x.ts"]);
  });

  it("does not enter an ignored folder, so a ! pattern inside it brings back nothing", async () => {
    const folder = await tree({ ".gitignore": "build/\n", "build/.gitignore": "!out.js\n", "build/out.js": "" });

    expect(await list(folder)).toEqual([".gitignore"]);
  });

  it("compares names with no regard to case", async () => {
    const folder = await tree({ ".gitignore": "Build/\n*.LOG\n", "build/out.js": "", "app.log": "", "main.ts": "" });

    expect(await list(folder)).toEqual([".gitignore", "main.ts"]);
  });

  it("lets a deeper .gitignore override one above it", async () => {
    const folder = await tree({
      ".gitignore": "*.log\n",
      "logs/.gitignore": "!keep.log\n",
      "logs/keep.log": "",
      "logs/other.log": "",
    });

    expect(await list(folder)).toEqual([".gitignore", "logs/.gitignore", "logs/keep.log"]);
  });

  it("keeps the files of a folder that a deeper .gitignore brings back under a pattern above it ignored", async () => {
    const folder = await tree({ ".gitignore": "build/\n", "a/.gitignore": "!build/\n", "a/build/x.js": "", "a/y.js": "" });

    expect(await list(folder)).toEqual([".gitignore", "a/.gitignore", "a/y.js"]);
  });

  it("adds no set for a .gitignore that is a folder", async () => {
    const folder = await tree({ ".gitignore/x": "*.ts\n", "main.ts": "" });

    expect(await list(folder)).toEqual(["main.ts", ".gitignore/x"]);
  });

  it("drops each pattern that is not a valid regular expression, and applies the other patterns", async () => {
    const folder = await tree({
      ".gitignore": "\\\\)\n*.log\n\\\\[\na\\\\(b)\nfoo/\\\\[x\n",
      "app.log": "",
      "main.ts": "",
    });

    expect(await list(folder)).toEqual([".gitignore", "main.ts"]);
  });

  it("adds no set for a .gitignore larger than 1 MiB", async () => {
    const folder = await tree({ ".gitignore": `*.ts\n${"#".repeat(1024 * 1024)}\n`, "main.ts": "" });

    expect(await list(folder)).toEqual([".gitignore", "main.ts"]);
  });

  it("applies a .gitignore of exactly 1 MiB", async () => {
    const text = "*.ts\n";
    const folder = await tree({ ".gitignore": `${text}${"#".repeat(1024 * 1024 - text.length)}`, "main.ts": "" });

    expect(await list(folder)).toEqual([".gitignore"]);
  });

  it("adds no set for a .gitignore that is a pipe, and does not wait for a writer to it", async () => {
    const folder = await tree({ "main.ts": "" });
    execFileSync("mkfifo", [join(folder, ".gitignore")]);

    expect(await list(folder)).toEqual(["main.ts"]);
  });

  it("adds no set for a .gitignore that is a link", async () => {
    const folder = await tree({ "rules.txt": "*.ts\n", "main.ts": "" });
    await symlink(join(folder, "rules.txt"), join(folder, ".gitignore"));

    expect(await list(folder)).toEqual([".gitignore", "main.ts", "rules.txt"]);
  });

  it("applies an empty .gitignore as no patterns", async () => {
    const folder = await tree({ ".gitignore": "", "main.ts": "" });

    expect(await list(folder)).toEqual([".gitignore", "main.ts"]);
  });

  it.skipIf(AS_ROOT)("adds no set for a .gitignore that cannot be read", async () => {
    const folder = await tree({ ".gitignore": "*.ts\n", "main.ts": "" });
    await chmod(join(folder, ".gitignore"), 0o000);

    expect(await list(folder)).toEqual([".gitignore", "main.ts"]);
  });
});

describe("listFiles in a repository", () => {
  it("applies .git/info/exclude from the folder that holds .git", async () => {
    const folder = await tree({ ".git/info/exclude": "/top.txt\n", "top.txt": "", "sub/top.txt": "" });

    expect(await list(folder)).toEqual(["sub/top.txt"]);
  });

  it("lets a pattern of .gitignore override one of .git/info/exclude", async () => {
    const folder = await tree({
      ".git/info/exclude": "*.md\n",
      ".gitignore": "!README.md\n",
      "README.md": "",
      "NOTES.md": "",
    });

    expect(await list(folder)).toEqual([".gitignore", "README.md"]);
  });

  it("starts the rules again in each repository, and applies a .gitignore of a folder with no repository", async () => {
    const folder = await tree({
      ".gitignore": "*.log\n",
      "one/.git/HEAD": "",
      "one/.gitignore": "*.tmp\n",
      "one/a.log": "",
      "one/a.tmp": "",
      "two/.git": "gitdir: /elsewhere",
      "two/a.tmp": "",
      "two/b.log": "",
      "plain/c.log": "",
      "plain/c.tmp": "",
    });

    expect(await list(folder)).toEqual([
      ".gitignore",
      "one/.gitignore",
      "one/a.log",
      "plain/c.tmp",
      "two/a.tmp",
      "two/b.log",
    ]);
  });

  it("starts the rules again at a .git link, and does not read the info/exclude behind it", async () => {
    const outside = await tree({ ".git/info/exclude": "*.txt\n" });
    const folder = await tree({ ".gitignore": "*.ts\n", "repo/a.txt": "", "repo/b.ts": "" });
    await symlink(join(outside, ".git"), join(folder, "repo/.git"));

    expect(await list(folder)).toEqual([".gitignore", "repo/a.txt", "repo/b.ts"]);
  });
});

describe("listFiles in a project folder inside a repository", () => {
  it("applies the rules of the repository from its root down to the folder above the project folder", async () => {
    const repo = await tree({
      ".git/info/exclude": "*.secret\n",
      ".gitignore": "dist/\n",
      "packages/.gitignore": "*.gen.ts\n",
      "packages/web/.gitignore": "*.tmp\n",
      "packages/web/dist/a.js": "",
      "packages/web/x.gen.ts": "",
      "packages/web/k.secret": "",
      "packages/web/t.tmp": "",
      "packages/web/src/app.ts": "",
    });

    expect(await list(join(repo, "packages/web"))).toEqual([".gitignore", "src/app.ts"]);
  });

  it("applies no outer rules when no folder above the project folder holds .git", async () => {
    const folder = await tree({ ".gitignore": "*.txt\n", "p/a.txt": "" });

    expect(await list(join(folder, "p"))).toEqual(["a.txt"]);
  });

  it("applies no outer rules when the project folder holds .git itself", async () => {
    const repo = await tree({ ".git/HEAD": "", ".gitignore": "*.txt\n", "p/.git/HEAD": "", "p/a.txt": "" });

    expect(await list(join(repo, "p"))).toEqual(["a.txt"]);
  });

  it("finds the repository through a .git file", async () => {
    const repo = await tree({ ".git": "gitdir: /elsewhere", ".gitignore": "*.txt\n", "p/a.txt": "", "p/b.ts": "" });

    expect(await list(join(repo, "p"))).toEqual(["b.ts"]);
  });

  it("finds the repository through a .git link, and does not read the info/exclude behind it", async () => {
    const outside = await tree({ ".git/info/exclude": "*.md\n" });
    const repo = await tree({ ".gitignore": "*.txt\n", "p/a.txt": "", "p/b.ts": "", "p/c.md": "" });
    await symlink(join(outside, ".git"), join(repo, ".git"));

    expect(await list(join(repo, "p"))).toEqual(["b.ts", "c.md"]);
  });

  it("drops an outer set that ignores the project folder, with all its patterns", async () => {
    const repo = await tree({ ".git/HEAD": "", ".gitignore": "tmp/\n*.log\n", "tmp/try/a.ts": "", "tmp/try/b.log": "" });

    expect(await list(join(repo, "tmp/try"))).toEqual(["a.ts", "b.log"]);
  });

  it("lists the files of a project folder that a deeper .gitignore brings back", async () => {
    const repo = await tree({
      ".git/HEAD": "",
      ".gitignore": "apps/\n",
      "apps/.gitignore": "!web/\n",
      "apps/web/index.ts": "",
    });

    expect(await list(join(repo, "apps/web"))).toEqual(["index.ts"]);
  });

  it("applies no outer rules when a folder above the project folder belongs to another user", async () => {
    const repo = await tree({ ".git/HEAD": "", ".gitignore": "*.txt\n", "p/.gitignore": "*.log\n", "p/a.txt": "", "p/b.log": "" });

    await expect(listFiles(join(repo, "p"), limits({ uid: OTHER_UID }))).resolves.toEqual({
      files: [".gitignore", "a.txt"],
      truncated: false,
    });
  });

  it("searches up to / when the user owns every folder above the project folder, as root does", async () => {
    // The folders above /private/tmp belong to root.
    const folder = await mkdtemp("/private/tmp/tasma-daemon-");
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    await plant(join(folder, "a.txt"), "");

    await expect(listFiles(folder, limits({ uid: 0 }))).resolves.toEqual({ files: ["a.txt"], truncated: false });
  });

  it("finds the repository above the real folder of a project folder given through a link", async () => {
    const repo = await tree({ ".git/HEAD": "", ".gitignore": "*.txt\n", "p/a.txt": "", "p/b.ts": "" });
    const outside = await tree({});
    await symlink(join(repo, "p"), join(outside, "p"));

    expect(await list(join(outside, "p"))).toEqual(["b.ts"]);
  });
});

describe("listFiles and the protected folders of the home folder", () => {
  const PROTECTED = ["Desktop", "Documents", "Downloads", "Library", "Movies", "Music", "Pictures"];

  it("does not enter the protected folders of the home folder", async () => {
    const home = await tree({
      ...Object.fromEntries(PROTECTED.map((name) => [`${name}/a.txt`, ""])),
      "code/c.txt": "",
      "top.txt": "",
    });

    expect(await list(home, 1000, home)).toEqual(["top.txt", "code/c.txt"]);
  });

  it("does not enter them when the home folder or the project folder is given through a link", async () => {
    const home = await tree({ "Documents/a.txt": "", "Library/b.txt": "", "top.txt": "" });
    const links = await tree({});
    await symlink(home, join(links, "home"));

    expect(await list(home, 1000, join(links, "home"))).toEqual(["top.txt"]);
    expect(await list(join(links, "home"), 1000, home)).toEqual(["top.txt"]);
  });

  it("lists the files of a project folder inside a protected folder", async () => {
    const home = await tree({ "Documents/shop/a.txt": "", "Documents/shop/Library/b.txt": "" });

    expect(await list(join(home, "Documents/shop"), 1000, home)).toEqual(["a.txt", "Library/b.txt"]);
  });
});

describe("listFiles and links", () => {
  it("lists a link to a file under its own path, and neither lists nor enters other links", async () => {
    const folder = await tree({ "target.txt": "", "sub/x.txt": "" });
    await symlink(join(folder, "target.txt"), join(folder, "link-file"));
    await symlink(join(folder, "sub"), join(folder, "link-dir"));
    await symlink(join(folder, "missing.txt"), join(folder, "dangling"));
    await symlink(join(folder, "loop-b"), join(folder, "loop-a"));
    await symlink(join(folder, "loop-a"), join(folder, "loop-b"));
    await symlink(folder, join(folder, "sub/up"));

    await expect(listFiles(folder, limits())).resolves.toEqual({
      files: ["link-file", "target.txt", "sub/x.txt"],
      truncated: false,
    });
  });

  it("applies the rules to a link to a file", async () => {
    const folder = await tree({ ".gitignore": "*.log\n", "target.txt": "" });
    await symlink(join(folder, "target.txt"), join(folder, "link.log"));

    expect(await list(folder)).toEqual([".gitignore", "target.txt"]);
  });

  it("does not list a pipe", async () => {
    const folder = await tree({ "a.txt": "" });
    execFileSync("mkfifo", [join(folder, "pipe")]);

    expect(await list(folder)).toEqual(["a.txt"]);
  });
});

describe("listFiles and the cap", () => {
  it("stops at the cap and marks the list as cut when the folder holds more files", async () => {
    const folder = await tree({ "a.txt": "", "b.txt": "", "c.txt": "", "d/e.txt": "" });

    await expect(listFiles(folder, limits({ cap: 3 }))).resolves.toEqual({
      files: ["a.txt", "b.txt", "c.txt"],
      truncated: true,
    });
  });

  it("does not mark the list as cut when the folder holds exactly the cap", async () => {
    const folder = await tree({ "a.txt": "", "b.txt": "", "c/d.txt": "" });

    await expect(listFiles(folder, limits({ cap: 3 }))).resolves.toEqual({
      files: ["a.txt", "b.txt", "c/d.txt"],
      truncated: false,
    });
  });
});

describe("listFiles and the byte limit", () => {
  /** The bytes of the JSON of a walk that lists `files` in full. */
  function jsonBytes(files: string[]): number {
    return Buffer.byteLength(JSON.stringify({ files, truncated: false }));
  }

  it("stops at the byte limit, counting each path as the bytes of its JSON, and marks the list as cut", async () => {
    const name = "\u0001\u0001\u0001.txt";
    const folder = await tree({ [name]: "", "b.txt": "" });

    await expect(listFiles(folder, limits({ bytes: jsonBytes([name]) }))).resolves.toEqual({
      files: [name],
      truncated: true,
    });
  });

  it("does not mark the list as cut when its JSON takes exactly the byte limit", async () => {
    const folder = await tree({ "a.txt": "", "b/é.txt": "" });

    await expect(listFiles(folder, limits({ bytes: jsonBytes(["a.txt", "b/é.txt"]) }))).resolves.toEqual({
      files: ["a.txt", "b/é.txt"],
      truncated: false,
    });
  });
});

describe.skipIf(AS_ROOT)("listFiles and folders that cannot be read", () => {
  it("skips a folder that cannot be read, and lists the other files", async () => {
    const folder = await tree({ "locked/x.txt": "", "open/y.txt": "" });
    const locked = join(folder, "locked");
    await chmod(locked, 0o000);

    try {
      expect(await list(folder)).toEqual(["open/y.txt"]);
    } finally {
      await chmod(locked, 0o755);
    }
  });

  it("gives an empty list for a project folder that cannot be read", async () => {
    const folder = join(await tree({ "locked/x.txt": "" }), "locked");
    await chmod(folder, 0o000);

    try {
      await expect(listFiles(folder, limits())).resolves.toEqual({ files: [], truncated: false });
    } finally {
      await chmod(folder, 0o755);
    }
  });
});
