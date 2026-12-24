import { Dialog } from "@base-ui/react/dialog";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { attachmentTextQuery } from "../api/attachments";
import type { MessageFile } from "../lib/chat-messages";
import { fileMeta } from "../lib/file-size";
import { chatHeadingOf, focusChatHeading, focusInView, MISSING_FILE_SELECTOR } from "../lib/focus-in-view";
import { CircleNotchIcon, XIcon } from "../lib/icons";
import { useFocusEmptiedWhileOpening } from "../lib/use-focus-emptied-while-opening";
import { useNoticeStore } from "../store/notices";
import { useModalDialog } from "../store/ui";
import { DIALOG_SCRIM_CLASS, DIALOG_VIEWPORT_CLASS, ICON_BUTTON_CLASS } from "./control-classes";

/** One `<pre>` of many lines paints slowly in WebKit, and a block out of view skips its layout. */
const BLOCK_LINES = 500;

const TAB_COLUMNS = 8;

/** A file of a sent message whose stored file has a route. */
export type OpenedFile = MessageFile & { source: { path: string } };

export type AttachmentDialogProps = {
  file: OpenedFile;
  /** The control pressed, where focus returns on close. */
  opener: HTMLElement;
  /** The item of the file in its message, whose missing chip takes the focus when the opener has left. */
  item: HTMLElement;
  onClose: () => void;
};

/** The lines of a text: a final line end makes no line, and an empty text is one empty line. */
function textLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}

function columns(line: string): number {
  if (!line.includes("\t")) {
    return line.length;
  }
  let column = 0;
  for (const character of line) {
    column = character === "\t" ? column + TAB_COLUMNS - (column % TAB_COLUMNS) : column + character.length;
  }
  return column;
}

function Unavailable({ name }: { name: string }): ReactNode {
  const words = `${name} is not available.`;

  useEffect(() => {
    useNoticeStore.getState().announce(words);
  }, [words]);

  return <p className="p-5 text-sm text-subtle wrap-anywhere">{words}</p>;
}

function TextBlocks({ text }: { text: string }): ReactNode {
  const lines = textLines(text);
  const digits = String(lines.length).length;
  // A block that WebKit skips has no width, so each block keeps the width of the longest line.
  const longest = lines.reduce((most, line) => Math.max(most, columns(line)), 0);
  const blocks = [];
  for (let start = 0; start < lines.length; start += BLOCK_LINES) {
    const part = lines.slice(start, start + BLOCK_LINES);
    blocks.push({
      start,
      count: part.length,
      numbers: part.map((_line, index) => String(start + index + 1)).join("\n"),
      text: part.join("\n"),
    });
  }

  return (
    <div className="w-max min-w-full py-3">
      {blocks.map(({ start, count, numbers, text: blockText }) => (
        <div
          key={start}
          className="flex gap-4 px-5 [content-visibility:auto]"
          style={{ containIntrinsicBlockSize: `auto calc(${String(count)} * 1.25rem)` }}
        >
          <pre
            aria-hidden="true"
            className="shrink-0 text-right font-mono text-xs-plus leading-5 text-dim select-none"
            style={{ width: `${String(digits)}ch` }}
          >
            {numbers}
          </pre>
          <pre className="font-mono text-xs-plus leading-5 text-text" style={{ minWidth: `${String(longest)}ch` }}>
            {blockText}
          </pre>
        </div>
      ))}
    </div>
  );
}

function TextContent({ name, path }: { name: string; path: string }): ReactNode {
  const { queryClient } = useRouter().options.context;
  const read = useQuery(attachmentTextQuery(path), queryClient);

  return (
    <div
      role="region"
      aria-label={`Content of ${name}`}
      aria-busy={read.isPending || undefined}
      tabIndex={0}
      className="max-h-160 min-h-40 shrink overflow-auto focus-visible:-outline-offset-2"
    >
      {read.isPending && (
        <div className="flex h-40 items-center justify-center">
          <CircleNotchIcon size={20} aria-hidden="true" className="animate-spin text-dim motion-reduce:animate-none" />
          <span className="sr-only">Loading</span>
        </div>
      )}
      {read.isError && <Unavailable name={name} />}
      {read.isSuccess && <TextBlocks text={read.data} />}
    </div>
  );
}

function ImageContent({ name, path }: { name: string; path: string }): ReactNode {
  const [failed, setFailed] = useState(false);

  return failed
    ? <Unavailable name={name} />
    : (
        <img
          src={path}
          alt={name}
          onError={() => {
            setFailed(true);
          }}
          className="block max-h-160 min-h-0 max-w-full shrink self-center object-contain p-4"
        />
      );
}

/**
 * An image or the text of a text file of a sent message. Mounted only while
 * open. The popup scrolls when its head and the least height of its body are
 * higher than the window gives.
 */
export function AttachmentDialog({ file, opener, item, onClose }: AttachmentDialogProps): ReactNode {
  const { name, kind, size, source: { path } } = file;
  const closeRef = useRef<HTMLButtonElement>(null);
  // Found at the open, because the opener can be out of the page at the close.
  const [heading] = useState(() => chatHeadingOf(opener));

  useFocusEmptiedWhileOpening(true);
  useModalDialog(true);

  return (
    <Dialog.Root
      open
      onOpenChange={(_open, details) => {
        details.cancel();
        // A held Esc acts on its first press alone.
        if (details.reason !== "escape-key" || !details.event.repeat) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        {/* The viewport draws above the scrim by DOM order alone, so it must stay after it. */}
        <Dialog.Backdrop className={DIALOG_SCRIM_CLASS} />
        <Dialog.Viewport className={DIALOG_VIEWPORT_CLASS}>
          <Dialog.Popup
            initialFocus={closeRef}
            // Base UI calls this before React detaches an opener that leaves in the same commit as the dialog.
            finalFocus={() => {
              queueMicrotask(() => {
                const missing = item.querySelector<HTMLElement>(MISSING_FILE_SELECTOR);
                if (opener.isConnected) {
                  focusInView(opener);
                } else if (missing?.isConnected === true) {
                  focusInView(missing);
                } else if (heading?.isConnected === true) {
                  focusInView(heading);
                } else {
                  focusChatHeading();
                }
              });
              return false;
            }}
            className="my-auto flex max-h-full w-full max-w-5xl flex-col overflow-y-auto rounded-panel border border-line bg-surface shadow-float"
          >
            <div className="flex shrink-0 items-start gap-3 border-b border-line py-3 ps-5 pe-3">
              <div className="min-w-0 flex-1">
                <Dialog.Title className="font-mono text-sm font-medium text-text wrap-anywhere">{name}</Dialog.Title>
                <Dialog.Description className="mt-0.5 text-xs-plus text-dim">
                  {fileMeta(kind, size)}
                </Dialog.Description>
              </div>
              <button ref={closeRef} type="button" aria-label="Close" onClick={onClose} className={ICON_BUTTON_CLASS}>
                <XIcon size={16} aria-hidden="true" />
              </button>
            </div>
            {kind === "image" ? <ImageContent name={name} path={path} /> : <TextContent name={name} path={path} />}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
