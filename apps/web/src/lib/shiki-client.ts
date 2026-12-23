import type {
  CodeToken,
  Hast,
  PartReply,
  PartRequest,
  TextRequest,
  TokenizeReply,
  TokenizeRequest,
} from "./shiki-tokenize";

export type ShikiClient = {
  /** The HAST of `code` in Shiki colours, or `undefined` when the block stays plain. */
  highlight: (code: string, language: string) => Promise<Hast | undefined>;
};

export type CodeColorClient = {
  /**
   * Colours `text` in parts, from the top, and gives `onPart` the lines of each
   * part. The lines after the last part stay plain. The returned function
   * cancels the text: `onPart` gets no more parts.
   */
  color: (text: string, language: string, onPart: (lines: CodeToken[][]) => void) => () => void;
};

/** A request with no id, which the queue adds. */
type Unsent<Request> = Request extends unknown ? Omit<Request, "id"> : never;

type Job<Request, Reply> = {
  request: Unsent<Request>;
  /** Takes the reply to the last request, and gives the next request of the job, if it has one. */
  onReply: (reply: Reply) => Unsent<Request> | undefined;
  /** The job gets no reply to its last request, and it ends. */
  onFailure: () => void;
};

type WorkerQueue<Request, Reply> = {
  add: (job: Job<Request, Reply>) => void;
  /** Removes a job that waits. The job that the worker has stays. */
  remove: (job: Job<Request, Reply>) => void;
};

/**
 * Runs one job at a time in a worker, in order, and stops the worker when a
 * request passes `deadlineMs`: one regular expression match can run for minutes,
 * and nothing else stops it. The next job then gets a new worker. After a worker
 * that fails, each job fails.
 */
function createWorkerQueue<Request extends { id: number }, Reply extends { id: number }>(
  createWorker: () => Worker,
  deadlineMs: number,
): WorkerQueue<Request, Reply> {
  const queue: Job<Request, Reply>[] = [];
  let worker: Worker | undefined;
  let busy = false;
  let failed = false;
  let lastId = 0;

  function failAll(): void {
    failed = true;
    for (const job of queue.splice(0)) job.onFailure();
  }

  function next(): void {
    const job = queue.shift();
    busy = job !== undefined;
    if (job) {
      send(job, job.request);
    } else if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
    }
  }

  function send(job: Job<Request, Reply>, request: Unsent<Request>): void {
    let target: Worker;
    try {
      target = worker ??= createWorker();
    } catch {
      job.onFailure();
      failAll();
      return;
    }
    const id = ++lastId;
    const timer = setTimeout(() => {
      stop();
      job.onFailure();
      next();
    }, deadlineMs);
    function stop(): void {
      clearTimeout(timer);
      target.onmessage = null;
      target.onerror = null;
      target.terminate();
      worker = undefined;
    }
    target.onmessage = (event: MessageEvent<Reply>) => {
      // A worker whose entry module runs two times replies two times to one request.
      if (event.data.id !== id) return;
      clearTimeout(timer);
      const following = job.onReply(event.data);
      if (following) {
        send(job, following);
      } else {
        next();
      }
    };
    target.onerror = () => {
      stop();
      job.onFailure();
      failAll();
    };
    target.postMessage({ ...request, id });
  }

  return {
    add(job) {
      if (failed) {
        job.onFailure();
        return;
      }
      queue.push(job);
      if (!busy) next();
    },
    remove(job) {
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index, 1);
    },
  };
}

/**
 * Tokenizes the code blocks of the chat. A block that passes `deadlineMs` or
 * fails stays plain for the life of the client. A worker that fails leaves every
 * block plain.
 */
export function createShikiClient(createWorker: () => Worker, deadlineMs: number): ShikiClient {
  const queue = createWorkerQueue<TokenizeRequest, TokenizeReply>(createWorker, deadlineMs);
  const waiting = new Map<string, Promise<Hast | undefined>>();
  const plain = new Set<string>();

  return {
    highlight(code, language) {
      const key = `${language}\n${code}`;
      if (plain.has(key)) return Promise.resolve(undefined);
      const existing = waiting.get(key);
      if (existing) return existing;
      let resolve!: (hast: Hast | undefined) => void;
      const promise = new Promise<Hast | undefined>((settle) => {
        resolve = settle;
      });
      function settle(hast: Hast | undefined): void {
        waiting.delete(key);
        if (!hast) plain.add(key);
        resolve(hast);
      }
      waiting.set(key, promise);
      queue.add({
        request: { code, language },
        onReply({ hast }) {
          settle(hast);
          return undefined;
        },
        onFailure() {
          settle(undefined);
        },
      });
      return promise;
    },
  };
}

/** Colours the texts of files. A worker that fails leaves every later line plain. */
export function createCodeColorClient(createWorker: () => Worker, deadlineMs: number): CodeColorClient {
  const queue = createWorkerQueue<TextRequest | PartRequest, PartReply>(createWorker, deadlineMs);

  return {
    color(text, language, onPart) {
      let cancelled = false;
      const job: Job<TextRequest | PartRequest, PartReply> = {
        request: { text, language },
        onReply({ lines, done }) {
          if (cancelled) return undefined;
          onPart(lines);
          return done ? undefined : {};
        },
        // The lines that have colours keep them.
        onFailure: () => undefined,
      };
      queue.add(job);
      return () => {
        cancelled = true;
        queue.remove(job);
      };
    },
  };
}

// The first block of a large grammar, which compiles the grammar, takes about a second in WebKit.
const DEADLINE_MS = 5_000;

function startWorker(): Worker {
  return new Worker(new URL("./shiki-tokenize.worker.ts", import.meta.url), { type: "module" });
}

export const shikiClient = createShikiClient(startWorker, DEADLINE_MS);

/*
 * Files have a worker of their own. A language that a chat block loads can make
 * Shiki build a grammar again, and the state that a file has between two parts is
 * then invalid.
 */
export const codeColorClient = createCodeColorClient(startWorker, DEADLINE_MS);
