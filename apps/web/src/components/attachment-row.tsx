import { Button } from "@base-ui/react/button";
import { ComposerPrimitive, useAui, useAuiState, type Attachment } from "@assistant-ui/react";
import { useAttachmentSrc } from "@kit/hooks/use-attachment-src";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ATTACHMENT_REMOVE_MARK, ATTACHMENT_REMOVE_SELECTOR, focusInView, KIT_INPUT } from "../lib/focus-in-view";
import { CircleNotchIcon, XIcon } from "../lib/icons";
import { useFocusLost } from "../lib/use-focus-lost";
import { useChatFilesStore } from "../store/chat-files";
import { useNoticeStore } from "../store/notices";
import { FileChip } from "./file-chip";

type RemoveButtonProps = { name: string; preparing: boolean; overImage: boolean };

/**
 * When the button leaves with the focus, the focus goes to the next remove
 * button that stays, else the previous one, else the message field. Several
 * files can leave in one commit, so the move waits until the commit ends.
 */
function RemoveButton({ name, preparing, overImage }: RemoveButtonProps): ReactNode {
  const aui = useAui();
  const ref = useRef<HTMLButtonElement>(null);
  const preparingId = useId();

  useFocusLost(ref, (button) => {
    const buttons = [...button.closest("ul")!.querySelectorAll<HTMLElement>(ATTACHMENT_REMOVE_SELECTOR)];
    const index = buttons.indexOf(button);
    const candidates = [...buttons.slice(index + 1), ...buttons.slice(0, index).reverse()];
    const field = button.closest("form")!.querySelector<HTMLElement>(KIT_INPUT);

    queueMicrotask(() => {
      focusInView(candidates.find((one) => one.isConnected) ?? field);
    });
  });

  return (
    <Button
      ref={ref}
      type="button"
      {...ATTACHMENT_REMOVE_MARK}
      aria-label={`Remove ${name}`}
      aria-describedby={preparing ? preparingId : undefined}
      onKeyDown={(event) => {
        // A held key would remove the file that takes the focus next.
        if (event.repeat) {
          event.preventDefault();
        }
      }}
      onClick={() => {
        void aui.attachment.remove();
        useNoticeStore.getState().announce(`Removed ${name}`);
      }}
      className="group/remove flex size-6 items-center justify-center focus-visible:outline-none"
    >
      <span
        className={`flex size-5 items-center justify-center rounded-full group-focus-visible/remove:outline-2 group-focus-visible/remove:outline-offset-1 group-focus-visible/remove:outline-focus group-focus-visible/remove:ring-1 group-focus-visible/remove:ring-surface ${
          overImage ? "bg-text text-surface" : "text-dim group-hover/remove:bg-surface-2 group-hover/remove:text-text"
        }`}
      >
        <XIcon size={12} aria-hidden="true" />
      </span>
      {preparing && <span id={preparingId} hidden>preparing</span>}
    </Button>
  );
}

/**
 * Shows once it loads. Until then, or when the browser cannot show it, the
 * tile shows its fill and the image keeps its text alternative.
 */
function TileImage({ src, name }: { src: string | undefined; name: string }): ReactNode {
  const [loaded, setLoaded] = useState(false);

  return (
    <img
      src={src}
      alt={name}
      onLoad={() => {
        setLoaded(true);
      }}
      className={`size-full object-cover ${loaded ? "" : "opacity-0"}`}
    />
  );
}

type ImageTileProps = { name: string; preparing: boolean; children: ReactNode };

function ImageTile({ name, preparing, children }: ImageTileProps): ReactNode {
  const src = useAttachmentSrc();

  return (
    <div className="relative size-14 overflow-hidden rounded-card bg-surface-2 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-text/12 after:ring-inset">
      {/* The ready file of an image is a new file, with a new URL. */}
      <TileImage key={src} src={src} name={name} />
      {preparing && (
        <>
          <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center bg-bg/65">
            <CircleNotchIcon size={16} className="animate-spin text-text motion-reduce:animate-none" />
          </span>
          <span className="sr-only">, preparing</span>
        </>
      )}
      <span className="absolute end-0.5 top-0.5 flex">{children}</span>
    </div>
  );
}

function AttachmentItem(): ReactNode {
  const name = useAuiState((s) => s.attachment.name);
  const image = useAuiState((s) => s.attachment.type === "image");
  const preparing = useAuiState((s) => s.attachment.status.type === "running");
  const size = useAuiState((s) => s.attachment.file!.size);

  return (
    <li className="relative">
      {image
        ? (
            <ImageTile name={name} preparing={preparing}>
              <RemoveButton name={name} preparing={preparing} overImage />
            </ImageTile>
          )
        : (
            <FileChip name={name} size={size} preparing={preparing}>
              <RemoveButton name={name} preparing={preparing} overImage={false} />
            </FileChip>
          )}
    </li>
  );
}

/** Attachment ids are unique across the composers, so the restored ids of any place tell. */
function wentBack(id: string): boolean {
  return [...useChatFilesStore.getState().restored.values()].some((ids) => ids.includes(id));
}

/**
 * Says `Attached` when no file of the composer prepares any more, for the
 * files that became ready since the last `Attached` and are still in the
 * composer. A file that went back into the composer does not count.
 */
function useAttachedWords(attachments: readonly Attachment[]): void {
  // The ready ids that the hook knows, from its first run.
  const knownRef = useRef<Set<string> | null>(null);
  const freshRef = useRef(new Set<string>());

  useEffect(() => {
    const ready = attachments.filter(({ status }) => status.type === "complete");
    const known = knownRef.current;

    if (known === null) {
      knownRef.current = new Set(ready.map(({ id }) => id));
      return;
    }
    const fresh = freshRef.current;
    for (const { id } of ready) {
      if (!known.has(id)) {
        known.add(id);
        if (!wentBack(id)) {
          fresh.add(id);
        }
      }
    }
    const names = attachments.filter(({ id }) => fresh.has(id)).map(({ name }) => name);
    if (names.length > 0 && ready.length === attachments.length) {
      useNoticeStore.getState().announce(names.length === 1 ? `Attached ${names[0]!}` : `Attached ${String(names.length)} files`);
      fresh.clear();
    }
  }, [attachments]);
}

/**
 * The row of attachments, the first part of the card: an image is a tile, a
 * text file is a chip, and only their remove buttons take the focus. It shows
 * three lines and a half at most, and more lines scroll inside it.
 */
export function AttachmentRow(): ReactNode {
  const attachments = useAuiState((s) => s.composer.attachments);

  useAttachedWords(attachments);

  return attachments.length > 0 && (
    // WebKit drops the list role of a list with `list-style: none`.
    <ul role="list" aria-label="Attachments" className="flex max-h-[13.875rem] flex-wrap gap-2 overflow-y-auto px-0.5 pt-0.5">
      <ComposerPrimitive.Attachments>{() => <AttachmentItem />}</ComposerPrimitive.Attachments>
    </ul>
  );
}
