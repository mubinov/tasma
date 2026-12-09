// The walks of the file lists, each in a child process of the daemon. A test of
// `ignore` on a crafted pattern can run for minutes, and neither the thread of
// the daemon nor a worker thread under Bun can stop it; a process can be killed.

import { type ChildProcess, spawn } from "node:child_process";
import type { ProjectFiles } from "@tasma/protocol";
import { type AgentHost, thisHost } from "../agents/process.js";
import { FILES_MODE, type FileListRequest } from "./child.js";
import type { WalkLimits } from "./list.js";

/** Below the 30 seconds that the macOS app waits for an answer of the daemon. */
const TIME_LIMIT_MS = 10_000;

export type Walk = Pick<ProjectFiles, "files" | "truncated">;

export type FileLister = {
  /** The files of `folder`. A call for a folder whose walk still runs shares that walk. */
  list(folder: string, limits: WalkLimits): Promise<Walk>;
  /** Kills each walk that runs. Each walk and each later call answer an empty cut list. */
  stop(): void;
};

/** The command that runs this daemon again: the compiled binary, or the runtime with the script of the daemon. */
export function selfCommand(runtime: AgentHost["runtime"]): string[] {
  if (runtime === "compiled") return [process.execPath];
  // bun reads `bunfig.toml` and `.env` of its working directory.
  const flags = runtime === "bun" ? ["--no-env-file", "--config=/dev/null"] : [];
  return [process.execPath, ...flags, process.argv[1]!];
}

function cut(): Walk {
  return { files: [], truncated: true };
}

/**
 * The walk that the child writes for `request`. A child that writes more than
 * `limit` bytes gets `kill`.
 */
function outputOf(child: ChildProcess, request: FileListRequest, limit: number, kill: () => void): Promise<Walk> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    // A spawn that fails emits `error` alone. At EMFILE and ENFILE, the child has no stdio either.
    child.on("error", reject);
    // On stdin, not in argv: `ps` shows the arguments of a process to every user of the Mac.
    child.stdin?.on("error", reject);
    child.stdin?.end(JSON.stringify(request));
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) kill();
      else chunks.push(chunk);
    });
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`the walk of the file list ended with code ${code}`));
    });
  }).then((output) => JSON.parse(output.toString("utf8")) as Walk);
}

export function createFileLister({
  command = selfCommand(thisHost().runtime),
  timeLimitMs = TIME_LIMIT_MS,
}: {
  command?: string[];
  timeLimitMs?: number;
} = {}): FileLister {
  const running = new Map<string, { result: Promise<Walk>; kill(): void }>();
  let stopped = false;

  function start(folder: string, limits: WalkLimits): { result: Promise<Walk>; kill(): void } {
    const [file, ...args] = command;
    const child: ChildProcess = spawn(file!, [...args, FILES_MODE], { stdio: ["pipe", "pipe", "inherit"] });
    let kill!: () => void;
    const killed = new Promise<Walk>((resolve) => {
      kill = () => {
        child.kill("SIGKILL");
        resolve(cut());
      };
    });
    const timer = setTimeout(kill, timeLimitMs);
    const result = Promise.race([outputOf(child, { folder, limits }, limits.bytes, kill), killed]).finally(() => {
      clearTimeout(timer);
      running.delete(folder);
    });
    return { result, kill };
  }

  return {
    async list(folder, limits) {
      if (stopped) return cut();
      let walk = running.get(folder);
      if (walk === undefined) {
        walk = start(folder, limits);
        running.set(folder, walk);
      }
      return walk.result;
    },
    stop() {
      stopped = true;
      for (const walk of running.values()) walk.kill();
    },
  };
}
