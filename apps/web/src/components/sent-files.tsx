import { useAuiState } from "@assistant-ui/react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { attachmentPresenceQuery } from "../api/attachments";
import { messageFilesOf, type MessageFile } from "../lib/chat-messages";
import { fileMeta } from "../lib/file-size";
import { focusInView, MISSING_FILE_SELECTOR } from "../lib/focus-in-view";
import { useFocusLost } from "../lib/use-focus-lost";
import { AttachmentDialog } from "./attachment-dialog";
import { IMAGE_TILE_CLASS } from "./control-classes";
import { FileChip } from "./file-chip";

const TILE_CLASS = `${IMAGE_TILE_CLASS} block shrink-0`;

type OpenFile = (opener: HTMLElement) => void;

/**
 * When the element leaves with the focus, the element of its item that
 * matches `selector` takes it, once the commit that removes it ends.
 */
function useFocusToItem(ref: RefObject<HTMLElement | null>, selector: string): void {
  useFocusLost(ref, (element) => {
    const item = element.closest("li")!;
    queueMicrotask(() => {
      focusInView(item.querySelector<HTMLElement>(selector));
    });
  });
}

function MissingFile({ file }: { file: MessageFile }): ReactNode {
  const ref = useRef<HTMLElement>(null);

  useFocusToItem(ref, "button");

  return <FileChip ref={ref} name={file.name} missing={file.kind} />;
}

function ImageButton({ name, size, onOpen }: { name: string; size: number; onOpen: OpenFile }): ReactNode {
  const ref = useRef<HTMLButtonElement>(null);
  const metaId = useId();

  useFocusToItem(ref, MISSING_FILE_SELECTOR);

  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-label={`Open ${name}`}
        aria-describedby={metaId}
        onClick={() => {
          onOpen(ref.current!);
        }}
        className="absolute inset-0 rounded-[inherit] hover:bg-text/10"
      />
      <span id={metaId} hidden>{fileMeta("image", size)}</span>
    </>
  );
}

type StoredImageProps = { file: MessageFile; path: string; tileClass: string; onOpen: OpenFile };

/** The image shows once it loads, and the tile keeps its `<img>` when it becomes a button. */
function StoredImage({ file, path, tileClass, onOpen }: StoredImageProps): ReactNode {
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");

  if (state === "failed") {
    return <MissingFile file={file} />;
  }
  return (
    <span className={`${TILE_CLASS} ${tileClass}`}>
      <img
        src={path}
        alt=""
        onLoad={() => {
          setState("loaded");
        }}
        onError={() => {
          setState("failed");
        }}
        className={`size-full rounded-[inherit] object-cover ${state === "loaded" ? "" : "opacity-0"}`}
      />
      {state === "loaded" && <ImageButton name={file.name} size={file.size} onOpen={onOpen} />}
    </span>
  );
}

function TextButton({ file, onOpen }: { file: MessageFile; onOpen: OpenFile }): ReactNode {
  const ref = useRef<HTMLElement>(null);

  useFocusToItem(ref, MISSING_FILE_SELECTOR);

  return (
    <FileChip
      ref={ref}
      name={file.name}
      size={file.size}
      onOpen={() => {
        onOpen(ref.current!);
      }}
    />
  );
}

/** A button only after the check of its stored file answers that it is there. */
function StoredText({ file, path, onOpen }: { file: MessageFile; path: string; onOpen: OpenFile }): ReactNode {
  const { queryClient } = useRouter().options.context;
  const { data: present } = useQuery(attachmentPresenceQuery(path), queryClient);

  switch (present) {
    case true:
      return <TextButton file={file} onOpen={onOpen} />;
    case false:
      return <MissingFile file={file} />;
    default:
      return <FileChip name={file.name} size={file.size} />;
  }
}

function LocalImage({ file, name, tileClass }: { file: File; name: string; tileClass: string }): ReactNode {
  const ref = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);

  // The object URL must outlive the commit that shows it, so the effect owns it and sets it on the element.
  useEffect(() => {
    const url = URL.createObjectURL(file);
    ref.current!.src = url;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  return (
    <span className={`${TILE_CLASS} ${tileClass}`}>
      <img
        ref={ref}
        alt={name}
        onLoad={() => {
          setLoaded(true);
        }}
        className={`size-full rounded-[inherit] object-cover ${loaded ? "" : "opacity-0"}`}
      />
    </span>
  );
}

type Opened = { opener: HTMLElement; item: HTMLElement; path: string };

/** The item holds the open state of the dialog, so the dialog stays when its button becomes a missing chip. */
function SentFile({ file, tileClass }: { file: MessageFile; tileClass: string }): ReactNode {
  const [opened, setOpened] = useState<Opened | null>(null);
  const { source } = file;

  let content: ReactNode;
  if ("file" in source) {
    content = file.kind === "image"
      ? <LocalImage file={source.file} name={file.name} tileClass={tileClass} />
      : <FileChip name={file.name} size={file.size} />;
  } else if (source.path === undefined) {
    content = <MissingFile file={file} />;
  } else {
    const { path } = source;
    const open: OpenFile = (opener) => {
      setOpened({ opener, item: opener.closest("li")!, path });
    };
    content = file.kind === "image"
      ? <StoredImage file={file} path={path} tileClass={tileClass} onOpen={open} />
      : <StoredText file={file} path={path} onOpen={open} />;
  }

  return (
    <li className="flex max-w-full min-w-0">
      {content}
      {opened !== null && (
        <AttachmentDialog
          file={{ ...file, source: { path: opened.path } }}
          opener={opened.opener}
          item={opened.item}
          onClose={() => {
            setOpened(null);
          }}
        />
      )}
    </li>
  );
}

/**
 * The files of a user message, above its bubble: an image is a tile of 96px
 * when it is the only file, else of 56px, and a text file is a chip. A press
 * opens a stored file in a dialog.
 */
export function SentFiles(): ReactNode {
  const custom = useAuiState((s) => s.message.metadata.custom);
  const files = messageFilesOf(custom);
  const tileClass = files.length === 1 && files[0]!.kind === "image" ? "size-24" : "size-14";

  return files.length > 0 && (
    // WebKit drops the list role of a list with `list-style: none`.
    <ul role="list" className="col-span-full col-start-1 row-start-1 flex flex-wrap justify-end gap-2">
      {files.map((file, index) => (
        // The files of a message never change their order.
        // eslint-disable-next-line @eslint-react/no-array-index-key
        <SentFile key={index} file={file} tileClass={tileClass} />
      ))}
    </ul>
  );
}
