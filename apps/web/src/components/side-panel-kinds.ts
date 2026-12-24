import type { ComponentType } from "react";
import type { ChatPlace } from "../api/queries";
import type { PanelTarget } from "../lib/side-panel-targets";
import { ChangesTab } from "./changes-tab";
import { ChatTab } from "./chat-tab";
import { FileTab } from "./file-tab";
import { TaskTab } from "./task-tab";

export type PanelContentProps<Target extends PanelTarget = PanelTarget> = { main: ChatPlace; target: Target };

type PanelKinds = {
  [Kind in PanelTarget["kind"]]?: ComponentType<PanelContentProps<Extract<PanelTarget, { kind: Kind }>>>;
};

/**
 * The component that shows the target of each kind. The content modules open
 * tabs, so no module under `src/lib/` or `src/store/` imports this one.
 */
export const PANEL_KINDS: PanelKinds = { changes: ChangesTab, chat: ChatTab, file: FileTab, task: TaskTab };
