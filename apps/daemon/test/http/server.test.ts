import { once } from "node:events";
import { ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskStoreError } from "@tasma/engine";
import { DEFAULT_DAEMON_URL, routes } from "@tasma/protocol";
import type { Route, Success } from "@tasma/protocol";
import manifest from "../../../../package.json" with { type: "json" };
import { BODY_LIMIT } from "../../src/http/json.js";
import type { ByteHandler, ByteRouteEntry, Handler, RouteEntry } from "../../src/http/router.js";
import { bearer, get, head, startTestServer, until } from "../helpers.js";

function entry(route: Route, handler: Handler): RouteEntry {
  return { route, handler };
}

const ok: Handler = () => Promise.resolve({ data: "served", diagnostics: [] });

/** A socket connected to the daemon under test. */
async function open(url: string): Promise<Socket> {
  const socket = connect({ host: "127.0.0.1", port: Number(new URL(url).port) });
  await once(socket, "connect");
  return socket;
}

/**
 * A raw request, so a test can send a head no fetch would let it send. The head
 * carries its own host line, which is one of the things a test sends by hand.
 */
async function raw(url: string, head: string[], body = ""): Promise<string> {
  const socket = await open(url);
  socket.write([...head, "connection: close", "", body].join("\r\n"));

  const stream: AsyncIterable<Buffer> = socket;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const MEBIBYTE = 1024 * 1024;

/** A count of mebibytes over the cap. */
const OVER_CAP = BODY_LIMIT / MEBIBYTE + 1;

/** A body of `count` mebibytes, sent as chunks and declaring no length. */
async function* megabytes(count: number): AsyncGenerator<Uint8Array> {
  for (let index = 0; index < count; index++) yield new Uint8Array(1024 * 1024).fill(0x20);
}

/** The head of a chunked write to a route that exists, with every header the daemon checks before the body. */
function chunkedPost(token: string): string {
  return [
    "POST /projects/SAGA/tasks HTTP/1.1",
    "host: 127.0.0.1",
    `authorization: Bearer ${token}`,
    "content-type: application/json",
    "transfer-encoding: chunked",
    "",
    "",
  ].join("\r\n");
}

/** Everything the socket has received so far, as text. */
function received(socket: Socket): () => string {
  let text = "";
  socket.on("data", (chunk: Buffer) => {
    text += chunk.toString("utf8");
  });
  return () => text;
}

/** Resolves when the socket can take more data, or when it has closed. */
function drained(socket: Socket): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      socket.off("drain", done);
      socket.off("close", done);
      resolve();
    };
    socket.on("drain", done);
    socket.on("close", done);
  });
}

/** Writes `count` chunks of one mebibyte each in chunked encoding, and stops early when the socket closes. */
async function writeChunks(socket: Socket, count: number): Promise<void> {
  const chunk = Buffer.concat([Buffer.from("100000\r\n"), Buffer.alloc(1024 * 1024, 0x20), Buffer.from("\r\n")]);
  for (let index = 0; index < count && !socket.destroyed; index++) {
    if (!socket.write(chunk)) await drained(socket);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the daemon server", () => {
  it("answers the liveness route with the name, the version and the OS user id of this daemon", async () => {
    const server = await startTestServer([]);

    const response = await get(server, "/health");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    await expect(response.json()).resolves.toEqual({
      ok: true,
      data: { name: "tasma-daemon", version: manifest.version, uid: process.getuid!() },
      diagnostics: [],
    });
  });

  it("serves its own liveness route rather than one it was handed", async () => {
    const server = await startTestServer([entry(routes.health, ok)]);

    await expect((await get(server, "/health")).json()).resolves.toMatchObject({
      data: { name: "tasma-daemon" },
    });
  });

  it("hands a handler the params, the query and the body of its request", async () => {
    const seen: unknown[] = [];
    const record: Handler = (request) => {
      seen.push({ params: request.params, query: [...request.query], body: request.body });
      return Promise.resolve({ data: null, diagnostics: [{ code: "temp-file-left" as const, message: "left" }] });
    };
    const server = await startTestServer([entry(routes.updateTask, record)]);

    const response = await fetch(`${server.url}/projects/SAGA/tasks/SAGA-3?dry=yes`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...bearer(server.token) },
      body: JSON.stringify({ status: "Done" }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      data: null,
      diagnostics: [{ code: "temp-file-left", message: "left" }],
    });
    expect(seen).toEqual([
      { params: { project: "SAGA", id: "SAGA-3" }, query: [["dry", "yes"]], body: { status: "Done" } },
    ]);
  });

  it("reports a refusal from the engine in the shape and the status the contract gives it", async () => {
    const refuse: Handler = () => Promise.reject(new TaskStoreError("task-not-found", "no such task", "/tmp/a.md"));
    const server = await startTestServer([entry(routes.readTask, refuse)]);

    const response = await get(server, "/projects/SAGA/tasks/SAGA-3");

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: { kind: "store", code: "task-not-found", message: "/tmp/a.md: no such task", path: "/tmp/a.md" },
    });
  });

  it("contains a throw as a 500 and keeps serving", async () => {
    const broken: Handler = () => {
      throw new Error("the disk went away");
    };
    const server = await startTestServer([entry(routes.readTask, broken)]);

    const response = await get(server, "/projects/SAGA/tasks/SAGA-3");

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: { kind: "daemon", code: "internal", message: "the disk went away" },
    });
    expect((await get(server, "/health")).status).toBe(200);
  });

  it("answers 500 where the data of a success is not something JSON carries", async () => {
    const unserializable: Handler = () => Promise.resolve({ data: 1n, diagnostics: [] });
    const server = await startTestServer([entry(routes.readTask, unserializable)]);

    const response = await get(server, "/projects/SAGA/tasks/SAGA-3");

    // The reply is serialized before the head goes out, so this is still reportable.
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ ok: false, error: { code: "internal" } });
  });

  it("refuses a write that declares another content type", async () => {
    const server = await startTestServer([entry(routes.createTask, ok)]);

    const response = await fetch(`${server.url}/projects/SAGA/tasks`, { method: "POST", headers: bearer(server.token), body: "{}" });

    expect(response.status).toBe(415);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "unsupported-media-type" } });
  });

  it("reads a body of 25 MB, which the files of one message in base64 can take", async () => {
    let read: unknown;
    const server = await startTestServer([entry(routes.createTask, (request) => {
      read = request.body;
      return ok(request);
    })]);
    const text = "a".repeat(25_000_000);

    const response = await fetch(`${server.url}/projects/SAGA/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer(server.token) },
      body: JSON.stringify({ text }),
    });

    expect(response.status).toBe(200);
    expect(read).toEqual({ text });
  });

  it("refuses a declared body over the cap", async () => {
    const server = await startTestServer([entry(routes.createTask, ok)]);

    const answer = await raw(server.url, [
      "POST /projects/SAGA/tasks HTTP/1.1",
      "host: 127.0.0.1",
      `authorization: Bearer ${server.token}`,
      "content-type: application/json",
      `content-length: ${BODY_LIMIT + MEBIBYTE}`,
    ]);

    expect(answer).toContain("HTTP/1.1 413");
    expect(answer).toContain('"code":"request-too-large"');
  });

  it("answers a chunked body over the cap with the refusal rather than a dead socket", async () => {
    const server = await startTestServer([entry(routes.createTask, ok)]);

    const response = await fetch(`${server.url}/projects/SAGA/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer(server.token) },
      body: megabytes(OVER_CAP),
      duplex: "half",
    });

    expect(response.status).toBe(413);
    // The rest of the body is read and dropped, so the connection stays usable.
    expect(response.headers.get("connection")).toBe("keep-alive");
    await expect(response.json()).resolves.toMatchObject({ error: { code: "request-too-large" } });
  });

  it("carries the next request on the connection that sent a chunked body over the cap", async () => {
    const server = await startTestServer([entry(routes.createTask, ok)]);
    const socket = await open(server.url);
    const read = received(socket);

    socket.write(chunkedPost(server.token));
    await writeChunks(socket, OVER_CAP);
    socket.write("0\r\n\r\n");
    await until(() => read().includes('"code":"request-too-large"'), "the refusal arrived");
    const refusal = read();
    socket.write("GET /health HTTP/1.1\r\nhost: 127.0.0.1\r\n\r\n");
    await until(() => read().includes("HTTP/1.1 200"), "the connection carried the next request");

    expect(refusal).toContain("HTTP/1.1 413");
    expect(refusal).toContain("Connection: keep-alive");
    socket.destroy();
  });

  it("cuts a chunked body over the cap that does not end within the discard limit", async () => {
    const server = await startTestServer([entry(routes.createTask, ok)], { discardLimitMs: 200 });
    const socket = await open(server.url);
    // A write after the daemon cuts the connection fails with EPIPE or ECONNRESET.
    socket.on("error", () => undefined);
    const closed = new Promise((resolve) => socket.once("close", resolve));
    const read = received(socket);

    socket.write(chunkedPost(server.token));
    void writeChunks(socket, Infinity);
    await until(() => read().includes('"code":"request-too-large"'), "the refusal arrived");
    const refusedAt = Date.now();
    await closed;

    expect(Date.now() - refusedAt).toBeLessThan(1000);
  });

  it("refuses a path no route serves", async () => {
    const server = await startTestServer([]);

    const response = await get(server, "/projects/SAGA/notes");

    expect(response.status).toBe(404);
    // The request carried no body, so nothing was left half read: the caller
    // keeps the connection it opened rather than paying for a new one.
    expect(response.headers.get("connection")).toBe("keep-alive");
    await expect(response.json()).resolves.toMatchObject({ error: { kind: "daemon", code: "route-not-found" } });
  });

  it("names the methods a path does serve when the one asked for is not among them", async () => {
    const server = await startTestServer([entry(routes.listTasks, ok), entry(routes.createTask, ok)]);

    const response = await fetch(`${server.url}/projects/SAGA/tasks`, { method: "DELETE", headers: bearer(server.token) });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, POST");
    await expect(response.json()).resolves.toMatchObject({ error: { code: "method-not-allowed" } });
  });

  it("names a method once where the caller registered a route the daemon serves itself", async () => {
    const server = await startTestServer([entry(routes.health, ok)]);

    const response = await fetch(`${server.url}/health`, { method: "DELETE", headers: bearer(server.token) });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });

  it("closes the socket rather than the process where a reply cannot be written at all", async () => {
    const server = await startTestServer([]);
    const broken = vi.spyOn(ServerResponse.prototype, "writeHead").mockImplementation(() => {
      throw new Error("the head was refused");
    });

    await expect(get(server, "/health")).rejects.toThrow();

    broken.mockRestore();
    expect((await get(server, "/health")).status).toBe(200);
  });

  it("survives a client that disconnects while its body is being read", async () => {
    const server = await startTestServer([entry(routes.createTask, ok)]);

    const socket = await open(server.url);
    const head = [
      "POST /projects/SAGA/tasks HTTP/1.1",
      "host: 127.0.0.1",
      `authorization: Bearer ${server.token}`,
      "content-type: application/json",
      // Ninety-nine bytes short of what it declares, so the daemon is still
      // reading the body when the socket goes.
      "content-length: 100",
      "",
      "{",
    ].join("\r\n");
    await new Promise<void>((resolve) => void socket.write(head, () => resolve()));
    socket.destroy();
    await once(socket, "close");

    expect((await get(server, "/health")).status).toBe(200);
  });

  it("stops listening when it is closed", async () => {
    const server = await startTestServer([]);
    const { url } = server;

    await server.close();

    await expect(fetch(`${url}/health`)).rejects.toThrow();
  });
});

describe("the host a request names", () => {
  it("serves a request that names the loopback address", async () => {
    const server = await startTestServer([]);

    const answer = await raw(server.url, ["GET /health HTTP/1.1", "host: localhost"]);

    expect(answer).toContain("HTTP/1.1 200");
  });

  it.each([
    ["a name that is not the daemon's own", "host: saga.example"],
    ["a host no URL can be read from", "host: ["],
  ])("refuses a request naming %s", async (_description, host) => {
    const server = await startTestServer([]);

    const answer = await raw(server.url, ["GET /health HTTP/1.1", host]);

    expect(answer).toContain("HTTP/1.1 400");
    expect(answer).toContain('"code":"malformed-request"');
  });

  it("refuses a request that names no host at all", async () => {
    const server = await startTestServer([]);

    const answer = await raw(server.url, ["GET /health HTTP/1.0"]);

    expect(answer).toContain("HTTP/1.1 400");
    expect(answer).toContain('"code":"malformed-request"');
  });
});

describe("a success", () => {
  it("answers 200 whichever method asked for it", async () => {
    const server = await startTestServer([entry(routes.createTask, ok), entry(routes.deleteTask, ok)]);

    const created = await fetch(`${server.url}/projects/SAGA/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer(server.token) },
      body: JSON.stringify({ title: "Write it" }),
    });
    const deleted = await fetch(`${server.url}/projects/SAGA/tasks/SAGA-3`, { method: "DELETE", headers: bearer(server.token) });

    expect([created.status, deleted.status]).toEqual([200, 200]);
    const envelope: { ok: true } & Success<string> = { ok: true, data: "served", diagnostics: [] };
    await expect(created.json()).resolves.toEqual(envelope);
  });
});

describe("a byte route", () => {
  const PATH = "/projects/SAGA/chats/1/attachments/0b8f3a52-6d1e-4c7a-9f20-5e4b3c2a1d0e/notes.txt";

  const BYTES = Buffer.from("Plan the spring release.\n");

  const byteHeaders = {
    "content-type": "text/plain; charset=utf-8",
    "content-length": String(BYTES.byteLength),
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  };

  const served: ByteHandler = () => Promise.resolve({ bytes: BYTES, mediaType: "text/plain; charset=utf-8", immutable: true });

  const missing: ByteHandler = () => Promise.reject(new TaskStoreError("attachment-not-found", "there is no attachment here"));

  function byteEntry(bytes: ByteHandler): ByteRouteEntry {
    return { route: routes.readProjectChatAttachment, bytes };
  }

  function headersOf(response: Response): Record<string, string | null> {
    return Object.fromEntries(Object.keys(byteHeaders).map((name) => [name, response.headers.get(name)]));
  }

  /** The count of body bytes that the server gives to its responses, at the calls of `write` and `end`. */
  function bodyBytes(): () => number {
    const write = vi.spyOn(ServerResponse.prototype, "write");
    const end = vi.spyOn(ServerResponse.prototype, "end");
    return () => [...write.mock.calls, ...end.mock.calls]
      .map(([chunk]) => (typeof chunk === "string" || chunk instanceof Uint8Array ? Buffer.byteLength(chunk) : 0))
      .reduce((sum, count) => sum + count, 0);
  }

  it("answers GET with the bytes, their media type and the headers of a stored file", async () => {
    const server = await startTestServer([byteEntry(served)]);

    const response = await get(server, PATH);

    expect(response.status).toBe(200);
    expect(headersOf(response)).toEqual(byteHeaders);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(BYTES);
  });

  it("lets no cache keep a reply that is not immutable, with the other headers of a stored file", async () => {
    const changing: ByteHandler = async (request) => ({ ...await served(request), immutable: false });
    const server = await startTestServer([byteEntry(changing)]);

    const response = await get(server, PATH);

    expect(headersOf(response)).toEqual({ ...byteHeaders, "cache-control": "no-store" });
  });

  it("answers HEAD with the headers of GET and gives no body bytes to the response", async () => {
    const server = await startTestServer([byteEntry(served)]);
    const written = bodyBytes();

    const response = await head(server, PATH);

    expect(response.status).toBe(200);
    expect(headersOf(response)).toEqual(byteHeaders);
    expect(written()).toBe(0);
  });

  it("answers a refusal of its handler with an envelope and the status of the refusal", async () => {
    const server = await startTestServer([byteEntry(missing)]);

    const response = await get(server, PATH);

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ ok: false, error: { kind: "store", code: "attachment-not-found" } });
  });

  it("answers HEAD with the head of the refusal of GET and gives no body bytes to the response", async () => {
    const server = await startTestServer([byteEntry(missing)]);
    const length = (await get(server, PATH)).headers.get("content-length");
    const written = bodyBytes();

    const response = await head(server, PATH);

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("content-length")).toBe(length);
    expect(written()).toBe(0);
  });

  it("gives no body bytes to a refusal of HEAD before the match", async () => {
    const server = await startTestServer([byteEntry(served)]);
    const written = bodyBytes();

    const response = await fetch(`${server.url}${PATH}`, { method: "HEAD" });

    expect(response.status).toBe(401);
    expect(written()).toBe(0);
  });
});

describe("the site a request comes from", () => {
  it.each([
    ["a page on another site", "cross-site"],
    ["a page on another origin of this one", "same-site"],
  ])("refuses a request sent by %s", async (_description, site) => {
    const server = await startTestServer([]);

    const answer = await raw(server.url, ["GET /health HTTP/1.1", "host: localhost", `sec-fetch-site: ${site}`]);

    expect(answer).toContain("HTTP/1.1 400");
    expect(answer).toContain('"code":"malformed-request"');
  });

  it.each([
    ["a page the daemon served itself", "same-origin"],
    ["a caller the person drove there", "none"],
  ])("serves a request sent by %s", async (_description, site) => {
    const server = await startTestServer([]);

    const answer = await raw(server.url, ["GET /health HTTP/1.1", "host: localhost", `sec-fetch-site: ${site}`]);

    expect(answer).toContain("HTTP/1.1 200");
  });
});

describe("the token a request carries", () => {
  it.each([
    ["no header", undefined],
    ["another scheme", "Basic dXNlcjpwYXNz"],
    ["a scheme with no value", "Bearer"],
    ["a token of another run", `Bearer ${"0".repeat(64)}`],
  ])("refuses a request carrying %s", async (_description, authorization) => {
    const server = await startTestServer([entry(routes.readTask, ok)]);

    const response = await fetch(`${server.url}/projects/SAGA/tasks/SAGA-3`, {
      headers: authorization === undefined ? {} : { authorization },
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: { kind: "daemon", code: "unauthorized", message: "a request must carry the daemon token" },
    });
  });

  it("serves a request carrying the token, whatever the case of the scheme and the spaces around the value", async () => {
    const server = await startTestServer([entry(routes.readTask, ok)]);

    const response = await fetch(`${server.url}/projects/SAGA/tasks/SAGA-3`, {
      headers: { authorization: `bEARER   ${server.token}  ` },
    });

    expect(response.status).toBe(200);
  });

  it.each(["/health", "/health?probe=1"])("serves GET %s without the token", async (path) => {
    const server = await startTestServer([]);

    expect((await fetch(`${server.url}${path}`)).status).toBe(200);
  });

  it("refuses a path no route serves before it says so", async () => {
    const server = await startTestServer([]);

    const response = await fetch(`${server.url}/projects/SAGA/notes`);

    expect(response.status).toBe(401);
  });

  it("refuses another method on the liveness path without the token", async () => {
    const server = await startTestServer([]);

    const response = await fetch(`${server.url}/health`, { method: "DELETE" });

    expect(response.status).toBe(401);
  });

  it("discards the body of a refused write and carries the next request on the connection", async () => {
    const server = await startTestServer([entry(routes.createTask, ok)]);
    const socket = await open(server.url);
    const read = received(socket);
    const body = JSON.stringify({ title: "Write it" });

    socket.write([
      "POST /projects/SAGA/tasks HTTP/1.1",
      "host: 127.0.0.1",
      "content-type: application/json",
      `content-length: ${Buffer.byteLength(body)}`,
      "",
      body,
    ].join("\r\n"));
    await until(() => read().includes('"code":"unauthorized"'), "the refusal arrived");
    socket.write("GET /health HTTP/1.1\r\nhost: 127.0.0.1\r\n\r\n");
    await until(() => read().includes("HTTP/1.1 200"), "the connection carried the next request");

    expect(read()).toContain("HTTP/1.1 401");
    socket.destroy();
  });
});

describe("the task link page", () => {
  const pageHeaders = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
  };

  function headersOf(response: Response): Record<string, string | null> {
    return Object.fromEntries(Object.keys(pageHeaders).map((name) => [name, response.headers.get(name)]));
  }

  function count(text: string, part: string): number {
    return text.split(part).length - 1;
  }

  function bodyOf(page: string): string {
    return /<body>([\s\S]*)<\/body>/.exec(page)?.[1]?.trim() ?? "";
  }

  it("serves a page without the token that sends the browser to the task once", async () => {
    const server = await startTestServer([]);

    const response = await fetch(`${server.url}/task/AB-12`);
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(headersOf(response)).toEqual(pageHeaders);
    expect(count(body, 'http-equiv="refresh"')).toBe(1);
    expect(body).toContain('<meta http-equiv="refresh" content="0; url=tasma://task/AB-12">');
    expect(count(body, '<a href="tasma://task/AB-12">')).toBe(1);
    expect(body).not.toContain("<script");
    expect(bodyOf(body)).toMatch(/^<main>\n<h1>Open AB-12 in Tasma<\/h1>\n[\s\S]*<\/main>$/);
  });

  it.each(["/task/ab-12", "/task/AB-12?x=1", "/task/AB-12/"])("serves GET %s as the page of AB-12", async (path) => {
    const server = await startTestServer([]);

    const response = await fetch(`${server.url}${path}`);

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("url=tasma://task/AB-12");
  });

  it.each(["foo", "1A-2", "AB-", "AB-x", "A-1", "ABCDEFGHI-1", "AB%2D1", "AB-1%2F2", "A%C3%9F-1"])(
    "answers GET /task/%s with a page that is no task link",
    async (segment) => {
      const server = await startTestServer([]);

      const response = await fetch(`${server.url}/task/${segment}`);
      const body = await response.text();

      expect(response.status).toBe(404);
      expect(headersOf(response)).toEqual(pageHeaders);
      expect(body).toContain("Not a Tasma task link");
      expect(body).toContain(`${DEFAULT_DAEMON_URL}/task/XY-7`);
      expect(body).not.toContain(segment);
      expect(body).not.toContain("http-equiv");
      expect(bodyOf(body)).toMatch(/^<main>\n<h1>Not a Tasma task link<\/h1>\n[\s\S]*<\/main>$/);
    },
  );

  it.each([
    ["POST", "/task/AB-12"],
    ["HEAD", "/task/AB-12"],
    ["GET", "/task"],
    ["GET", "/task/AB-12//"],
    ["GET", "/task/AB-12/x"],
  ])("refuses %s %s without the token", async (method, path) => {
    const server = await startTestServer([]);

    const response = await fetch(`${server.url}${path}`, { method });

    expect(response.status).toBe(401);
  });

  it.each([
    ["a name that is not the daemon's own", ["host: saga.example"]],
    ["a page on another site", ["host: 127.0.0.1", "sec-fetch-site: cross-site"]],
  ])("refuses a request for the page from %s", async (_description, lines) => {
    const server = await startTestServer([]);

    const answer = await raw(server.url, ["GET /task/AB-12 HTTP/1.1", ...lines]);

    expect(answer).toContain("HTTP/1.1 400");
    expect(answer).toContain('"code":"malformed-request"');
  });
});
