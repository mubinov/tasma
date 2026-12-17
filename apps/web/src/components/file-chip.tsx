import type { ReactNode } from "react";
import { fileSize } from "../lib/file-size";
import { CircleNotchIcon, FileTextIcon } from "../lib/icons";
import { Tooltip } from "./tooltip";

type FileChipProps = {
  name: string;
  /** The size in bytes. */
  size: number;
  /** The file is not ready: a spinner stands in place of the icon, and the words end with a hidden `, preparing`. */
  preparing?: boolean;
  /** A control at the end of the chip, centred on its height. Its keyboard focus shows the tooltip too. */
  children?: ReactNode;
};

/**
 * A text file: its icon, its name on one line, cut with "…", and its kind
 * and size. The tooltip shows the full name.
 */
export function FileChip({ name, size, preparing = false, children }: FileChipProps): ReactNode {
  return (
    <Tooltip content={name}>
      <div
        className={`relative flex h-14 max-w-60 min-w-0 items-center gap-2 rounded-card border border-line bg-surface ps-2.5 ${
          children === undefined ? "pe-3" : "pe-8"
        }`}
      >
        {preparing
          ? <CircleNotchIcon size={20} aria-hidden="true" className="shrink-0 animate-spin text-dim motion-reduce:animate-none" />
          : <FileTextIcon size={20} aria-hidden="true" className="shrink-0 text-dim" />}
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-mono text-xs-plus text-text">{name}</span>
          <span className="text-xs text-dim">{`Text · ${fileSize(size)}`}</span>
          {preparing && <span className="sr-only">, preparing</span>}
        </span>
        {children !== undefined && <span className="absolute inset-y-0 end-1 flex items-center">{children}</span>}
      </div>
    </Tooltip>
  );
}
