// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_DAEMON_URL } from "@tasma/protocol";
import { build, createLogger, type LogOptions, type Plugin, type ResolvedConfig } from "vite";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { DAEMON_PATH_PREFIX } from "../src/api/paths";
import config, {
  CONTENT_SECURITY_POLICY,
  daemonToken,
  isExpectedCompilerSkip,
  isLoopbackAddress,
  proxiesHost,
  REACT_EXCLUDE,
  resolveDaemonUrl,
  stripLegacyFontSources,
} from "../vite.config";
import { COLOR_PREFIX, OPACITY, RADIUS_SIDE, stringWords, utilityOf } from "./kit/class-words";
import { KIT, sourceFiles } from "./source-files";

const root = join(import.meta.dirname, "..");

let outDir = "";
let indexHtml = "";
let assets: string[] = [];
let css = "";
let js = "";
const loggerWarnings: string[] = [];
const consoleWarnings: string[] = [];

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), "tasma-web-build-"));
  const logger = createLogger("silent");
  logger.warn = (message) => {
    loggerWarnings.push(message);
  };
  // Tailwind writes the warnings of its CSS optimization to the console, not to the Vite logger.
  const consoleWarn = vi.spyOn(console, "warn").mockImplementation((message: unknown) => {
    consoleWarnings.push(String(message));
  });
  try {
    await build({ root, logLevel: "silent", customLogger: logger, build: { outDir, emptyOutDir: true } });
  } finally {
    consoleWarn.mockRestore();
  }
  indexHtml = readFileSync(join(outDir, "index.html"), "utf8");
  assets = readdirSync(join(outDir, "assets"));
  css = assets
    .filter((name) => name.endsWith(".css"))
    .map((name) => readFileSync(join(outDir, "assets", name), "utf8"))
    .join("");
  js = assets
    .filter((name) => name.endsWith(".js"))
    .map((name) => readFileSync(join(outDir, "assets", name), "utf8"))
    .join("");
}, 120_000);

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true });
});

describe("the built bundle", () => {
  it("references every asset by a relative path", () => {
    expect(indexHtml).toContain('src="./assets/');
    expect(indexHtml).toContain('href="./assets/');
    expect(indexHtml).not.toContain('="/assets/');
  });

  it("names the app with a capital T in the window title before the first screen sets it", () => {
    expect(indexHtml).toContain("<title>Tasma</title>");
  });

  it("links the favicon by a relative path and copies the file unchanged to the root of the build", () => {
    expect(indexHtml).toContain('<link rel="icon" type="image/svg+xml" href="./favicon.svg"');
    expect(indexHtml).not.toContain('href="data:,"');
    expect(readFileSync(join(outDir, "favicon.svg"))).toEqual(readFileSync(join(root, "public", "favicon.svg")));
  });

  // No HTTP layer will ever exist to send the header: a shell serves this
  // document from a custom protocol or from file://. The policy also has to
  // precede the scripts it governs.
  it("declares the content security policy ahead of any script", () => {
    expect(indexHtml.replaceAll("&#39;", "'")).toContain(`content="${CONTENT_SECURITY_POLICY}"`);
    expect(indexHtml.indexOf("Content-Security-Policy")).toBeLessThan(indexHtml.indexOf("<script"));
  });

  it("ships the WOFF2 the build target picks and none of the legacy WOFF", () => {
    expect(assets.filter((name) => name.endsWith(".woff"))).toEqual([]);
    expect(assets.filter((name) => name.endsWith(".woff2")).length).toBeGreaterThan(0);
    expect(css).toContain('format("woff2")');
    expect(css).not.toContain('format("woff")');
  });

  // A subset under the inline limit would arrive as a data: URL, which the
  // policy rejects under font-src 'self' — and nothing but loading the built
  // document reports it.
  it("leaves every font a file the policy admits", () => {
    expect(css).not.toContain("data:font");
  });

  // Tailwind emits only the utilities it finds in the source it scans, so a
  // misspelt class name produces no rule and no error: the failure panel would
  // render and overflow a narrow window again. The class itself is pinned in
  // test/components/error-boundary.test.tsx; this is the half that proves it
  // resolves to a utility.
  it("emits the overflow rule the failure panel depends on", () => {
    expect(css).toContain("overflow-wrap:anywhere");
  });

  // The compiler is this app's whole memoization strategy, and AGENTS.md forbids
  // writing useMemo or useCallback by hand on the strength of it. Dropped from
  // the plugin options, an unmemoized app ships with every test still green.
  // A compiled component reads its cache slots against this sentinel; React's
  // own definition assigns it instead, so the comparison is the marker and the
  // name alone is not.
  it("runs the app through the React Compiler", () => {
    expect(js).toMatch(/]\s*===\s*Symbol\.for\((["'`])react\.memo_cache_sentinel\1\)/);
  });

  it("prints no warning for the component the compiler skips on purpose", () => {
    expect(loggerWarnings.filter((message) => message.includes("IncompatibleLibrary"))).toEqual([]);
  });

  it("keeps the find highlight rules and writes no warning to the console", () => {
    expect(consoleWarnings).toEqual([]);
    expect(css).toContain("::highlight(task-find){");
    expect(css).toContain("::highlight(task-find-current){");
  });

  it("lets no chunk import the entry chunk of the highlighter worker, which WebKit would run again", () => {
    const entry = assets.find((name) => /^shiki-tokenize\.worker-[\w-]+\.js$/.test(name));
    expect(entry).toBeDefined();
    const specifier = new RegExp(`(?:\\bfrom|\\bimport)\\s*\\(?\\s*["'\`]\\./${entry!.replaceAll(".", "\\.")}["'\`]`);
    const importers = assets.filter(
      (name) => name.endsWith(".js") && specifier.test(readFileSync(join(outDir, "assets", name), "utf8")),
    );
    expect(importers).toEqual([]);
  });
});

/** The text of each .ts and .tsx file in src/kit. */
function kitSources(): string[] {
  return sourceFiles(KIT).map((file) => readFileSync(file, "utf8"));
}

const SHADCN_COLOR = "(?:background|foreground|card|popover|primary|secondary|muted|accent|destructive|border|input|ring|chart-\\d|sidebar(?:-[a-z]+)?)(?:-foreground)?";
const HUE = "(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe)-\\d{2,3}";

/** Utilities whose rule comes from a theme token, which a missing token leaves without a rule. */
const THEMED_UTILITY = new RegExp([
  `^${COLOR_PREFIX}-(?:${SHADCN_COLOR}|${HUE}|black|white)${OPACITY}$`,
  `^rounded${RADIUS_SIDE}-(?:xs|sm|md|lg|xl|[2-4]xl)$`,
  "^ease-(?:in|out|in-out)$",
  "^animate-[a-z0-9-]+$",
  "^text-(?:xs|sm|base|lg|xl|[2-9]xl)$",
  "^font-(?:sans|serif|mono)$",
].join("|"));

const BARE_COLOR_VALUE = new RegExp(
  `\\b${COLOR_PREFIX}-(?:(?:oklch|oklab|rgba?|hsla?|lab|lch|hwb|color)\\(|#[0-9a-f]{3,8}\\b)`,
  "gi",
);

/** A colour value written where a name belongs, with no brackets: the form the CLI writes with cssVariables false. */
function bareColorValues(text: string): string[] {
  return [...text.matchAll(BARE_COLOR_VALUE)].map((match) => match[0]);
}

// Names the kit's inline styles, Base UI and Radix set on elements at run time.
const RUNTIME_PROPERTY = /^--(?:composer-[\w-]+|animation-duration|thread-max-width|tw-[\w-]+|radix-[\w-]+|collapsible-panel-height|transform-origin)$/;

/** The custom properties `source` reads with no fallback value, as var(--name) or the shorthand -(--name). */
function readProperties(source: string): string[] {
  return [...source.matchAll(/var\(\s*(--[\w-]+)\s*\)|-\((--[\w-]+)\)/g)].map((match) => (match[1] ?? match[2])!);
}

/*
 * The kit is styled by token names that theme.css clears, and kit-theme.css
 * puts back. Tailwind emits no rule and no error for a name it does not know,
 * so a kit release that uses a new shade or radius renders unstyled. Tailwind
 * scans src/kit also while no module imports it.
 */
describe("the kit in the built bundle", () => {
  const escaped = (token: string) => `.${token.replace(/[^\w-]/g, (char) => `\\${char}`)}`;

  it("has a rule for each class that depends on a theme token", () => {
    const tokens = new Set(kitSources().flatMap(stringWords).filter((token) => THEMED_UTILITY.test(utilityOf(token))));

    expect(tokens.size).toBeGreaterThan(0);
    expect([...tokens].filter((token) => !css.includes(escaped(token)))).toEqual([]);
  });

  it("holds no colour value in place of a colour name", () => {
    expect(kitSources().flatMap(bareColorValues)).toEqual([]);
  });

  it("finds a colour value in place of a name, and passes one in brackets", () => {
    const classes = "bg-oklch(0.97 0 0)/50 text-rgb(0,0,0) ring-#3366ff border-x-oklch(1 0 0) ring-offset-#fff "
      + "bg-[#000] text-[oklch(1_0_0)]";

    expect(bareColorValues(classes))
      .toEqual(["bg-oklch(", "text-rgb(", "ring-#3366ff", "border-x-oklch(", "ring-offset-#fff"]);
  });

  it("declares each custom property that a kit file reads with no fallback", () => {
    const read = new Set(kitSources().flatMap(readProperties).filter((name) => !RUNTIME_PROPERTY.test(name)));

    expect(read.size).toBeGreaterThan(0);
    expect([...read].filter((name) => !css.includes(`${name}:`))).toEqual([]);
  });

  it("reads var(--name) and -(--name), and skips a var() with a fallback", () => {
    expect(readProperties("var(--a) w-(--b) var(--c, 1px) var( --d )")).toEqual(["--a", "--b", "--d"]);
  });

  it("finds the classes behind the variants of a token", () => {
    expect(utilityOf("dark:data-[state=open]:hover:bg-muted/50")).toBe("bg-muted/50");
    expect(utilityOf("rounded-lg")).toBe("rounded-lg");
  });
});

describe("REACT_EXCLUDE", () => {
  const excluded = (file: string) => REACT_EXCLUDE.some((pattern) => pattern.test(file));

  it("keeps the React plugin off the kit and node_modules, and on Tasma code", () => {
    expect(excluded(join(root, "src", "kit", "components", "ui", "button.tsx"))).toBe(true);
    expect(excluded(join(root, "node_modules", "@base-ui", "react", "index.js"))).toBe(true);
    expect(excluded(join(root, "src", "components", "board.tsx"))).toBe(false);
  });
});

// Asserting the built document contains the constant only proves the constant
// shipped. These name the properties that make it a policy, so weakening it
// fails here rather than in review.
describe("the content security policy", () => {
  const directives = new Map(
    CONTENT_SECURITY_POLICY.split("; ").map((directive) => {
      const [name, ...values] = directive.split(" ");
      return [name!, values];
    }),
  );

  it.each(["default-src", "object-src", "base-uri", "form-action"])("locks %s down to 'none'", (name) => {
    expect(directives.get(name)).toEqual(["'none'"]);
  });

  it("lets no script or style element come from anywhere but the bundle", () => {
    expect(directives.get("script-src")).toEqual(["'self'"]);
    expect(directives.get("style-src")).toEqual(["'self'"]);
  });

  // The inline need is a style attribute, which style-src-attr governs on its
  // own; on style-src the same keyword would admit an injected <style> element.
  it("admits inline styles as attributes only", () => {
    expect(directives.get("style-src-attr")).toEqual(["'unsafe-inline'"]);
  });

  // Every daemon call goes through the proxy and is therefore same-origin. A
  // change that reintroduces a cross-origin call has to widen this directive,
  // and fails here rather than silently in a browser.
  it("lets the app connect to its own origin and nowhere else", () => {
    expect(directives.get("connect-src")).toEqual(["'self'"]);
  });

  // The thumbnail of a file in the composer is an object URL of the file.
  it("admits images from the bundle, data URLs and object URLs", () => {
    expect(directives.get("img-src")).toEqual(["'self'", "data:", "blob:"]);
  });

  it("keeps every directive free of a wildcard", () => {
    expect([...directives.values()].flat().filter((value) => value === "*" || value.includes("*"))).toEqual([]);
  });
});

describe("isExpectedCompilerSkip", () => {
  const component = join(root, "src", "components", "virtual-list.tsx");
  const skip = (diagnostic: string, file: string) =>
    `[plugin vite:react-compiler] Use of incompatible library\n\n  ! react-compiler(${diagnostic}): Use of incompatible library\n    ,-[${file}:45:23]`;

  it("drops the skip the compiler reports for VirtualList", () => {
    expect(isExpectedCompilerSkip(skip("IncompatibleLibrary", component))).toBe(true);
  });

  it("keeps the same skip reported for another file", () => {
    expect(isExpectedCompilerSkip(skip("IncompatibleLibrary", join(root, "src", "components", "board.tsx")))).toBe(false);
  });

  it("keeps another compiler diagnostic for VirtualList", () => {
    expect(isExpectedCompilerSkip(skip("Todo", component))).toBe(false);
  });

  it("is applied to the logger Vite resolved, which still takes every other warning", () => {
    const plugin = (config.plugins ?? []).flat().find((entry): entry is Plugin =>
      typeof entry === "object" && entry !== null && "name" in entry && entry.name === "tasma:expected-compiler-skips");
    const logger = createLogger("silent");
    const logged: [string, LogOptions | undefined][] = [];
    logger.warn = (message, options) => {
      logged.push([message, options]);
    };
    const configResolved = plugin?.configResolved as ((resolved: ResolvedConfig) => void) | undefined;

    configResolved?.({ logger } as ResolvedConfig);
    logger.warn(skip("IncompatibleLibrary", component));
    logger.warn("chunk too large", { timestamp: true });

    expect(logged).toEqual([["chunk too large", { timestamp: true }]]);
  });
});

describe("stripLegacyFontSources", () => {
  it("drops the legacy source and keeps the modern one", () => {
    expect(stripLegacyFontSources('src:url(./a.woff2)format("woff2"),url(./a.woff)format("woff")')).toBe(
      'src:url(./a.woff2)format("woff2")',
    );
  });

  it("takes the quoting @fontsource ships as well as the minifier's", () => {
    expect(stripLegacyFontSources("src: url(./a.woff2) format('woff2'), url(./a.woff) format('woff');")).toBe(
      "src: url(./a.woff2) format('woff2');",
    );
  });

  it("leaves a src list that declares no legacy source", () => {
    const modern = 'src:url(./a.woff2)format("woff2")';
    expect(stripLegacyFontSources(modern)).toBe(modern);
  });
});

/*
 * The proxy is the whole daemon transport in dev and preview: the daemon sends
 * no CORS headers, so without it the browser has no answer to read. None of it
 * is reachable from a rendered test, and the build above proves nothing about
 * it.
 */
describe("the daemon proxy", () => {
  // Looked up by the shared constant, not by the literal "/daemon": the
  // assertion is that the config and the renderer mount the same prefix.
  const entry = config.server?.proxy?.[DAEMON_PATH_PREFIX];
  const proxy = typeof entry === "object" ? entry : undefined;
  const rewrite = proxy?.rewrite;

  it("is mounted on the prefix the renderer builds every path against", () => {
    expect(proxy).toBeDefined();
    expect(proxy?.target).toBe(resolveDaemonUrl(process.env));
  });

  it("declares a rewrite for the path it forwards", () => {
    expect(typeof rewrite).toBe("function");
  });

  it.each([
    { asked: `${DAEMON_PATH_PREFIX}/health`, reaches: "/health" },
    { asked: `${DAEMON_PATH_PREFIX}/projects/saga/tasks?status=To%20Do`, reaches: "/projects/saga/tasks?status=To%20Do" },
    { asked: DAEMON_PATH_PREFIX, reaches: "/" },
  ])("strips the prefix, so $asked reaches the daemon as $reaches", ({ asked, reaches }) => {
    expect(rewrite?.(asked)).toBe(reaches);
  });

  it("addresses the daemon by the host it binds, not by the one the browser typed", () => {
    expect(proxy?.changeOrigin).toBe(true);
  });

  /*
   * Which is what blinds the daemon's own loopback guard, so under
   * `vite dev --host` this is where a peer on the network is turned away — by
   * both halves. A Host header is a claim `curl -H 'Host: localhost'` makes
   * freely, and the connection it arrives on is the half that cannot be typed.
   */
  it.each([
    { named: "192.168.1.24:8276", from: "127.0.0.1", forwarded: false },
    { named: "localhost:8276", from: "192.168.1.9", forwarded: false },
    { named: "127.0.0.1:8276", from: "192.168.1.9", forwarded: false },
    { named: "localhost:8276", from: "127.0.0.1", forwarded: true },
    { named: "localhost:8276", from: "::1", forwarded: true },
  ])("forwards a request for $named from $from: $forwarded", ({ named, from, forwarded }) => {
    const options = proxy!;
    const request = { headers: { host: named }, socket: { remoteAddress: from } } as unknown as IncomingMessage;

    expect(options.bypass?.(request, undefined, options)).toBe(forwarded ? undefined : false);
  });

  it("serves preview from the same entry it serves dev from", () => {
    expect(config.preview?.proxy).toBe(config.server?.proxy);
  });
});

/*
 * A default read off the resolved config would fail on any machine or CI job
 * exporting TASMA_DAEMON_URL — the very variable this feature tells people to
 * set — so the function is called with an explicit environment instead.
 */
// The set is the daemon's own: a name it does not serve must not be carried to
// it, and a host it would serve must not be turned away here.
describe("proxiesHost", () => {
  it.each([
    { host: "localhost:8276", carried: true },
    { host: "127.0.0.1:8276", carried: true },
    { host: "[::1]:8276", carried: true },
    { host: "192.168.1.24:8276", carried: false },
    { host: "saga.local:8276", carried: false },
    { host: undefined, carried: false },
    { host: "a host with spaces", carried: false },
  ])("carries $host: $carried", ({ host, carried }) => {
    expect(proxiesHost(host)).toBe(carried);
  });
});

// A form this rule does not recognise is refused, so a shape nobody anticipated
// closes the proxy rather than opening it.
describe("isLoopbackAddress", () => {
  it.each([
    { address: "127.0.0.1", loopback: true },
    { address: "127.0.0.53", loopback: true },
    { address: "::1", loopback: true },
    // What Node reports for an IPv4 peer on a dual-stack socket.
    { address: "::ffff:127.0.0.1", loopback: true },
    { address: "::FFFF:127.0.0.1", loopback: true },
    { address: "192.168.1.9", loopback: false },
    { address: "::ffff:192.168.1.9", loopback: false },
    { address: "10.0.0.1", loopback: false },
    { address: "1.127.0.0.1", loopback: false },
    { address: "", loopback: false },
    { address: undefined, loopback: false },
  ])("reads $address as loopback: $loopback", ({ address, loopback }) => {
    expect(isLoopbackAddress(address)).toBe(loopback);
  });
});

describe("resolveDaemonUrl", () => {
  // Against the constant, not a copy of its value: a literal here is a second
  // address the day the constant moves.
  it("defaults to the address the protocol package declares", () => {
    expect(resolveDaemonUrl({})).toBe(DEFAULT_DAEMON_URL);
  });

  it("takes TASMA_DAEMON_URL over the default", () => {
    expect(resolveDaemonUrl({ TASMA_DAEMON_URL: "http://127.0.0.1:9000" })).toBe("http://127.0.0.1:9000");
  });
});

describe.each([
  { name: "dev", server: config.server, port: 8276 },
  { name: "preview", server: config.preview, port: 8277 },
])("the $name server", ({ server, port }) => {
  it(`serves ${port} or refuses to start`, () => {
    expect(server?.port).toBe(port);
    expect(server?.strictPort).toBe(true);
  });

  // Vite's default runs a permissive CORS middleware ahead of the proxy, so a
  // header left to it is a header on every daemon reply.
  it("sends no CORS header, so no other origin can read the daemon through it", () => {
    expect(server?.cors).toBe(false);
  });
});

describe("the daemon token the proxy sends", () => {
  const target = "http://127.0.0.1:9000";

  /** A home of the test's own, holding the given record text when there is one. */
  function homeWith(record?: string): string {
    const home = mkdtempSync(join(tmpdir(), "tasma-web-home-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, ".tasma"));
    if (record !== undefined) writeFileSync(join(home, ".tasma", "daemon.json"), record);
    return home;
  }

  it("is the token of the record that names the target, a path on the target aside", () => {
    const HOME = homeWith('{"port":9000,"pid":1,"token":"ab12"}');

    expect(daemonToken({ HOME }, target)).toBe("ab12");
    expect(daemonToken({ HOME }, `${target}/`)).toBe("ab12");
  });

  it("is TASMA_DAEMON_TOKEN where it is set and not empty", () => {
    const HOME = homeWith('{"port":9000,"pid":1,"token":"ab12"}');

    expect(daemonToken({ HOME, TASMA_DAEMON_TOKEN: "cd34" }, target)).toBe("cd34");
    expect(daemonToken({ HOME, TASMA_DAEMON_TOKEN: "" }, target)).toBe("ab12");
  });

  it("is none where TASMA_DAEMON_TOKEN holds a character no header can carry", () => {
    const HOME = homeWith('{"port":9000,"pid":1,"token":"ab12"}');

    expect(daemonToken({ HOME, TASMA_DAEMON_TOKEN: "cd\r\nx: y" }, target)).toBeUndefined();
  });

  it("sends TASMA_DAEMON_TOKEN to an http: target on a loopback name alone", () => {
    const env = { TASMA_DAEMON_TOKEN: "cd34" };

    for (const loopback of ["http://127.0.0.1:9000", "http://[::1]:9000", "http://localhost:9000"]) {
      expect(daemonToken(env, loopback), loopback).toBe("cd34");
    }

    for (const remote of ["http://192.0.2.10:9000", "http://daemon.example:9000", "https://127.0.0.1:9000"]) {
      expect(daemonToken(env, remote), remote).toBeUndefined();
    }
  });

  it("reads no record under an empty HOME, and none for a target that is not a URL", () => {
    expect(daemonToken({ HOME: "" }, target)).toBeUndefined();
    expect(daemonToken({ HOME: homeWith('{"port":9000,"pid":1,"token":"ab12"}') }, "nonsense")).toBeUndefined();
  });

  it.each([
    ["names another port", '{"port":9001,"pid":1,"token":"ab12"}'],
    ["holds no token", '{"port":9000,"pid":1}'],
    ["holds a token no header can carry", '{"port":9000,"pid":1,"token":"ab\\nx"}'],
    ["holds a port that is not a number", '{"port":"9000","pid":1,"token":"ab12"}'],
    ["holds no process id", '{"port":9000,"token":"ab12"}'],
    ["holds a port out of range", '{"port":70000,"pid":1,"token":"ab12"}'],
    ["is not JSON", "{"],
    ["is longer than a record can be", `{"port":9000,"pid":1,"token":"ab12"}${" ".repeat(4096)}`],
  ])("is none where the record %s", (_description, record) => {
    expect(daemonToken({ HOME: homeWith(record) }, target)).toBeUndefined();
  });

  it("is none where there is no record, no file under its name, or no home", () => {
    const directory = homeWith();
    mkdirSync(join(directory, ".tasma", "daemon.json"));

    expect(daemonToken({ HOME: homeWith() }, target)).toBeUndefined();
    expect(daemonToken({ HOME: directory }, target)).toBeUndefined();
    expect(daemonToken({}, target)).toBeUndefined();
  });

  it("goes on each forwarded request, read from the record as it stands then", () => {
    const entry = config.server?.proxy?.[DAEMON_PATH_PREFIX];
    const options = typeof entry === "object" ? entry : undefined;
    const port = new URL(resolveDaemonUrl(process.env)).port;
    const home = homeWith(`{"port":${port},"pid":1,"token":"ab12"}`);
    vi.stubEnv("HOME", home);
    vi.stubEnv("TASMA_DAEMON_TOKEN", "");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    const proxy = new EventEmitter();
    options?.configure?.(proxy as unknown as Parameters<NonNullable<typeof options.configure>>[0], options);
    const headers: string[] = [];
    const proxyRequest = { setHeader: (_name: string, value: string) => headers.push(value) };

    proxy.emit("proxyReq", proxyRequest);
    writeFileSync(join(home, ".tasma", "daemon.json"), `{"port":${port},"pid":2,"token":"ef56"}`);
    proxy.emit("proxyReq", proxyRequest);
    writeFileSync(join(home, ".tasma", "daemon.json"), `{"port":${port},"pid":3}`);
    proxy.emit("proxyReq", proxyRequest);

    expect(headers).toEqual(["Bearer ab12", "Bearer ef56"]);
  });
});
