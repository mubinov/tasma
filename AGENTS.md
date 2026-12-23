# Layout

- `apps/macos` — the macOS application: a Tauri shell that serves the
  `apps/web` bundle and forwards to the daemon. The only Rust in the repository.
- `apps/web` — the board, a React application. The browser is for development
  only; what ships is the macOS app, which serves this same bundle.
- `apps/daemon` — the HTTP daemon over the engine. Every read and write of a
  tree goes through it.
- `apps/cli` — the `tasma` command. It reaches the daemon, never a tree.
- `packages/engine` — the disk layer: the task and workflow file format, the
  store, the index cache and the watcher.
- `packages/protocol` — the wire contract and its client, shared by the daemon,
  the CLI and the board.
- `docs/` — documentation for people outside the repository. `README.md` is the
  GitHub front page, not a documentation page.

`packages/engine` and `packages/protocol` depend on nothing of ours, and
`apps/cli` never depends on `packages/engine`. Keep it that way.

# Rules

- `~/.tasma` holds real data: live projects, tasks and workflows, with no backup.
  Never write to it, never delete it, and never delete anything under it. A test
  suite that looks polluted is never caused by this tree.
- Every command that resolves a daemon from `HOME` runs under
  `scripts/dev-home.sh`, which puts `HOME` in a per-user directory under
  `$TMPDIR`: `pnpm dev`, `pnpm dev:cli` and `pnpm app:start` do. A temporary
  `HOME` of your own is equally fine; the real home directory is forbidden.
- Under a development `HOME`, start a daemon there before running the app, with
  `TASMA_DAEMON_PORT` for a port other than the default. A tree with no record
  falls back to the default port, where the daemon of the real home refuses the
  requests of the app with 401. Run `pnpm dev` against that daemon with
  `TASMA_DAEMON_URL=http://127.0.0.1:<port>`; the proxy targets the default
  port otherwise.
- Tests, fixtures, examples, docs and comments hold invented data only. Never
  use the tag, a task id, the name or the path of a real project, or the name
  of a real person. This project is no exception: no `TASM` or `TASM-<n>`, and
  no `tasma` as a sample name, title or path. `tasma` appears only where it
  names the product itself, for example the CLI name, the `tasma:` prefix,
  `~/.tasma`, `@tasma/*`, `TASMA_*`.
- Run `pnpm check` as the final check of a change. It runs typecheck, lint and
  test at the same time.
- During the work, run `pnpm check:changed`. It can miss an error, so it never
  replaces `pnpm check`.
- Select the tests of a package with `--project @tasma/<name>`. A path filter
  matches any part of a path, so `test` selects every test file.

# apps/macos

Rules in this chapter are for the `apps/macos` shell alone.

- The crate is deliberately not a pnpm workspace package. When
  `test/workspace.test.ts` fails naming `apps/macos`, delete the `package.json`
  someone added — never add the scripts the failure asks for.
- **bun is a build requirement of the crate, as Rust is.** bun compiles the
  daemon and the CLI, and `tauri_build` refuses a declared external binary that
  is absent, so with no compiled binaries the crate does not compile at all —
  `cargo test` included. `app:dev`, `app:start`, `app:test` and `app:build`
  each run `scripts/app-binaries.sh` first; a bare `cargo` command does not.
- Never run `scripts/app-binaries.sh` through `scripts/dev-home.sh`. Its header
  holds why.
- The script's scratch file differs from the output by directory alone. Never
  give it a name of its own; `test/macos.test.ts` pins this and the script's
  header holds why.
- `pnpm app:dev` runs under the real home and starts a daemon on the real tree.
  Use `pnpm app:start`, which is wrapped.
- Every run that serves the built bundle passes `--features custom-protocol`,
  and `app:test` never does: the feature embeds `apps/web/dist`, which no clone
  carries.
- `app:start` uses `cargo run`, never the Tauri CLI. `tauri dev` always runs
  `beforeDevCommand` and then probes `devUrl`, which collides with the dev
  server's `strictPort`.
- Never add `--features` to `app:build`. `tauri build` enables
  `custom-protocol` itself.
- Under a development `HOME`, start the bundle's inner executable
  (`Tasma.app/Contents/MacOS/Tasma`), never the bundle through `open` or a link.
  LaunchServices starts a bundle with the real home.
- Unregister a bundle before you delete it, or `tasma://` stays registered to
  it:
  `/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u <bundle>`.
- The window is built in Rust. `app.windows` in `tauri.conf.json` is empty, and
  a window property written there is read by nothing.
- The menu is the default menu plus the three items in the Tasma menu and the
  three zoom items in the View menu. Never remove a default item and never call
  `enable_macos_default_menu(false)`. Copy, paste and select-all reach the
  webview only through the default menu.

# apps/web

Rules in this chapter are for the `apps/web` application alone.

- Desktop only. Never design or test a mobile layout.
- Use Base UI for interactive components.
- Import icons from `src/lib/icons.ts`, never from `@phosphor-icons/react`.
- No runtime CSS-in-JS.
- Style from theme tokens. Never hardcode a colour.
- No colour below `--color-dim`. Hierarchy comes from size, weight, position.
- `--color-signal` means "needs a human". `--color-running` means "an agent is working now".
- `--color-focus` marks focus and nothing else.
- Tell control states apart by a mark that keeps 3:1, never by two surfaces alone. Pointer hover may use a surface alone.
- The page's one `<h1>` opens the main content. Nothing before `<main>` is a heading.
- Call `useDocumentTitle` in every screen.
- A group of controls carries a visible label, never `aria-label` alone.
- The exception: the pickers under the composer card have no visible label. The value, the tooltip and the menu title carry the name.
- The exception: the tab list of the side panel has no visible label. The tab titles are its visible text.
- The theme class lives on `<html>`. Moving it breaks tokens inside portals.
- Text sizes in `rem`. Smallest text is `0.6875rem`.
- Text holding one unbroken token — a path, a URL, an id — takes `wrap-anywhere`, and its panel pairs `w-full` with `max-w-*`. Without both, a narrow window clips it off the left edge.
- The exceptions: a one-line row of the `/` and `@` popover of the composer, and the name in the chip of a text file, cut their text with "…" and keep the full text in their accessible name. The chip also shows the full name in a tooltip.
- Animate `transform` and `opacity` only.
- Routing uses hash history, coupled to `base: "./"`. Changing either alone 404s assets on nested routes.
- Share state through `src/store/`, never through React Context.
- Selectors return primitives, or use `useShallow`.
- Server data belongs in the query cache, never in the store.
- A chat log is the exception: it lives in the component that shows it, through `useChatLog`.
- A route's data: `query({ ...options, staleTime: "static" })` in the loader, `useSuspenseQuery` on the same `queryOptions`. Both clients arrive through router context.
- A write goes through a factory in `src/api/mutations/`, one module per write domain, reaching the outside through `index.ts`. `notices.ts` holds the machinery a second write domain reuses unchanged, and nothing that names a screen; the notice text of each screen lives in `lib/write-failure.ts`.
- The board shows a write from the pending mutation variables; never edit the query cache by hand.
- State that outlives a restart goes through the store's storage adapter and is hydrated in `main.tsx`.
- Filtering or searching a long list uses `useDeferredValue`.
- Do not hand-write `useMemo` or `useCallback`. The compiler does it.
- `VirtualList` and `PageVirtualList` are the components the compiler skips: the compiler knows `useVirtualizer`, and `PageVirtualList` opts out with `"use no memo"`. Leave their virtualizer calls in the components.
- A failure screen for a route goes through `RouteFailure`: the router's default, or a route's `errorComponent` that renders it, never a boundary of its own. Use `ErrorScreen` where no shell renders around it.
- Recovering from a route failure is `router.invalidate()`, never the `reset` an error component is handed.
- Build a browser history only in `src/router.tsx`.
- Mount a document-wide subscription above the router and outside the error boundary.
- No Node APIs in renderer code.
- The proxy in `vite.config.ts` owns the daemon address. Renderer code builds no absolute URL, so `connect-src` stays `'self'`.
- `src/kit/` holds files that `pnpm kit:update` copies from assistant-ui. Change them only with that script, or inside a block between `tasma-edit: <reason>` and `tasma-edit end` comments.
- The rules of this chapter apply to Tasma files, not to `src/kit/`.
- Never fix a problem inside `src/kit/` in place unless the task asks for a marked edit; report it. To review a change to `src/kit/`, run `pnpm kit:check`, and read the diff of `src/kit/components/ui/` and `src/kit/lib/utils.ts`: the check cannot verify them.
- Accessibility gaps inside `src/kit/` are not Tasma defects. Do not report them in a review, and do not plan a fix for them.
- The kit's colour names (`background`, `primary`, `muted`, `accent`, hue shades like `red-600`) are for `src/kit/` only. Tasma files use Tasma roles.
