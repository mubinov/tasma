// The ACP server of Claude, over the stdin and the stdout of this process, as
// the entry file of the adapter package runs it. The `exports` of the package
// give only the server itself, so the start and the end of the process are here.

import { causeOf } from "../http/failure.js";

/**
 * Puts the variables of the managed settings of Claude Code, for example an
 * `ANTHROPIC_BASE_URL` of a company, into the environment of this process.
 */
async function applyManagedEnv(): Promise<void> {
  const { resolveSettings } = await import("@anthropic-ai/claude-agent-sdk");
  try {
    const { effective, machinePolicy } = await resolveSettings({ settingSources: [] });
    if (machinePolicy?.didNotLoad) {
      console.error(`The managed settings of Claude Code did not load from: ${machinePolicy.didNotLoad.join(", ")}`);
    }
    Object.assign(process.env, effective.env);
  } catch (error) {
    console.error(`The managed settings of Claude Code did not load: ${causeOf(error)}`);
  }
}

/**
 * Each package is a literal dynamic import, so that the daemon does not load it
 * at its own start, and `bun build --compile` puts it into the binary.
 */
export async function serveClaude(): Promise<void> {
  await applyManagedEnv();
  const { serveAcp } = await import("@agentclientprotocol/claude-agent-acp");

  // stdout carries ACP.
  console.log = console.info = console.warn = console.debug = console.error;
  process.on("unhandledRejection", (reason) => console.error("Unhandled rejection:", reason));

  const acp = serveAcp(undefined, { protocols: "v1" });
  const shutdown = async (): Promise<void> => {
    await acp.dispose().catch((error: unknown) => console.error("The Claude agent did not close cleanly:", error));
    process.exit(0);
  };
  void acp.closed.then(shutdown);
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  process.stdin.resume();
}
