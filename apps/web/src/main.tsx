import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { appAvailable } from "./api/app";
import { dockAvailable } from "./api/dock";
import { windowThemeAvailable } from "./api/window-theme";
import { ContextSelectGuard } from "./components/context-select-guard";
import { DockSync } from "./components/dock-sync";
import { DropGuard } from "./components/drop-guard";
import { ErrorBoundary } from "./components/error-boundary";
import { FeedSubscriber } from "./components/feed-subscriber";
import { FindShortcut } from "./components/find-shortcut";
import { InputModeSync } from "./components/input-mode-sync";
import { KeyWatch } from "./components/key-watch";
import { LinkMenuKeys } from "./components/link-menu";
import { LinkSettingsSync } from "./components/link-settings-sync";
import { ThemeSync } from "./components/theme-sync";
import { UpdateEvents } from "./components/update-events";
import { WindowThemeSync } from "./components/window-theme-sync";
import { applyTheme, resolveTheme } from "./lib/theme";
import { router } from "./router";
import { hydrateChatDrafts } from "./store/chat-drafts";
import { hydrateSidePanel } from "./store/side-panel";
import { hydrateUiStore } from "./store/ui";
import "./styles/global.css";

const container = document.getElementById("root");

if (container === null) {
  throw new Error("index.html must carry a #root element");
}

// The theme is applied before the first render: written from an effect instead,
// a preference that disagrees with the system paints wrong and then flips.
const { themePreference } = hydrateUiStore();
applyTheme(resolveTheme(themePreference));

hydrateChatDrafts();
hydrateSidePanel();

// The provider sits inside the boundary: ErrorScreen touches no query client, so
// the panel renders whether or not the provider is still standing. The cache is
// the router's own, so a loader and a screen can never fill different ones.
createRoot(container).render(
  <StrictMode>
    <ThemeSync />
    <UpdateEvents queryClient={router.options.context.queryClient} />
    <FeedSubscriber queryClient={router.options.context.queryClient} client={router.options.context.client} />
    {dockAvailable()
      ? (
          <DockSync queryClient={router.options.context.queryClient} client={router.options.context.client} />
        )
      : null}
    {windowThemeAvailable() ? <WindowThemeSync /> : null}
    {appAvailable() ? <LinkSettingsSync /> : null}
    <FindShortcut router={router} />
    <KeyWatch />
    <InputModeSync />
    <ContextSelectGuard />
    <DropGuard />
    <LinkMenuKeys />
    <ErrorBoundary>
      <QueryClientProvider client={router.options.context.queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);
