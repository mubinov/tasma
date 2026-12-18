import type { AttachmentKind } from "@tasma/protocol";
import { useId, type ReactNode, type Ref, type RefObject } from "react";
import { fileMeta } from "../lib/file-size";
import { MISSING_FILE_MARK } from "../lib/focus-in-view";
import { CircleNotchIcon, FileTextIcon } from "../lib/icons";
import { Tooltip } from "./tooltip";

const CHIP_CLASS = "relative flex min-w-0 items-center gap-2 rounded-card border border-line bg-surface ps-2.5";

type FileChipProps = {
  name: string;
  /** The root: the chip, its button, or the chip of a missing file. */
  ref?: RefObject<HTMLElement | null>;
} & (
  | {
    /** The size in bytes. */
    size: number;
    /** The file is not ready: a spinner stands in place of the icon, and the words end with a hidden `, preparing`. */
    preparing?: boolean;
    /** A control at the end of the chip, centred on its height. Its keyboard focus shows the tooltip too. */
    children?: ReactNode;
    missing?: never;
    onOpen?: never;
  }
  | {
    size: number;
    /** The chip is a button that opens the file. */
    onOpen: () => void;
    preparing?: never;
    children?: never;
    missing?: never;
  }
  | {
    /** The kind of a file whose stored copy is not there. */
    missing: AttachmentKind["kind"];
    size?: never;
    preparing?: never;
    children?: never;
    onOpen?: never;
  }
);

/**
 * The chip of a file, in one of three modes that its props choose:
 *
 * - a text file: its icon, its name on one line, cut with "…", and its kind
 *   and size, with the full name in a tooltip;
 * - with `onOpen`: the same chip as a button named `Open <name>` and
 *   described by its kind and size;
 * - with `missing`: a file whose stored copy is not there, with its whole
 *   name and `<kind> · not available`, no tooltip, and the focus only by
 *   script.
 */
export function FileChip({ name, size, preparing = false, missing, onOpen, ref, children }: FileChipProps): ReactNode {
  const metaId = useId();

  if (missing !== undefined) {
    return (
      <div
        ref={ref as Ref<HTMLDivElement>}
        tabIndex={-1}
        {...MISSING_FILE_MARK}
        className={`${CHIP_CLASS} min-h-14 w-full max-w-60 py-2 pe-3`}
      >
        <FileTextIcon size={20} aria-hidden="true" className="shrink-0 text-dim" />
        <span className="flex min-w-0 flex-col">
          <span className="font-mono text-xs-plus text-dim wrap-anywhere">{name}</span>
          <span className="text-xs text-dim">{fileMeta(missing, "missing")}</span>
        </span>
      </div>
    );
  }

  const content = (
    <>
      {preparing
        ? <CircleNotchIcon size={20} aria-hidden="true" className="shrink-0 animate-spin text-dim motion-reduce:animate-none" />
        : <FileTextIcon size={20} aria-hidden="true" className="shrink-0 text-dim" />}
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-mono text-xs-plus text-text">{name}</span>
        <span id={metaId} className="text-xs text-dim">{fileMeta("text", size)}</span>
        {preparing && <span className="sr-only">, preparing</span>}
      </span>
    </>
  );

  if (onOpen !== undefined) {
    return (
      <Tooltip content={name}>
        <button
          ref={ref as Ref<HTMLButtonElement>}
          type="button"
          aria-label={`Open ${name}`}
          aria-describedby={metaId}
          onClick={onOpen}
          className={`${CHIP_CLASS} h-14 max-w-60 pe-3 text-start hover:border-graphic`}
        >
          {content}
        </button>
      </Tooltip>
    );
  }

  return (
    <Tooltip content={name}>
      <div ref={ref as Ref<HTMLDivElement>} className={`${CHIP_CLASS} h-14 max-w-60 ${children === undefined ? "pe-3" : "pe-8"}`}>
        {content}
        {children !== undefined && <span className="absolute inset-y-0 end-1 flex items-center">{children}</span>}
      </div>
    </Tooltip>
  );
}
