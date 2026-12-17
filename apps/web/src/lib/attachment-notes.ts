import { ATTACHMENT_LIMITS } from "@tasma/protocol";
import type { AttachmentRefusal, RefusalReason } from "../store/chat-files";
import { fileSize } from "./file-size";

type NoteGroup = "kind" | "total" | "count" | "unreadable";

/** One line under the card: the refusals of one group of one add. `key` stays while the line gets more files. */
export type AttachmentNote = { key: string; ids: readonly string[]; text: string };

const GROUP_ORDER: readonly NoteGroup[] = ["kind", "total", "count", "unreadable"];

function groupOf(reason: RefusalReason): NoteGroup {
  return reason === "text-size" ? "kind" : reason;
}

function oneFile({ name, reason, size }: AttachmentRefusal): string {
  switch (reason) {
    case "kind":
      return `${name} was not added. Tasma accepts images and text files.`;
    case "text-size":
      return `${name} was not added. It is ${fileSize(size)}, and a text file can be ${fileSize(ATTACHMENT_LIMITS.text)} at most.`;
    case "total":
      return `${name} was not added. The files of one message can be ${fileSize(ATTACHMENT_LIMITS.message)} at most.`;
    case "count":
      return `${name} was not added. One message can have ${String(ATTACHMENT_LIMITS.count)} files at most.`;
    case "unreadable":
      return `${name} was not added. Tasma could not read it.`;
  }
}

function moreFiles(group: NoteGroup, count: number): string {
  const files = `${String(count)} files were not added.`;

  switch (group) {
    case "kind":
      return `${files} Tasma accepts images, and text files of ${fileSize(ATTACHMENT_LIMITS.text)} at most.`;
    case "total":
      return `${files} The files of one message can be ${fileSize(ATTACHMENT_LIMITS.message)} at most.`;
    case "count":
      return `${files} One message can have ${String(ATTACHMENT_LIMITS.count)} files at most.`;
    case "unreadable":
      return `${files} Tasma could not read them.`;
  }
}

/** The lines of the refusals of a place: for each add in order, one line for each group of reasons, in group order. */
export function attachmentNotes(refusals: readonly AttachmentRefusal[]): AttachmentNote[] {
  const batches = new Map<number, Map<NoteGroup, AttachmentRefusal[]>>();

  for (const refusal of refusals) {
    const groups = batches.get(refusal.batch) ?? new Map<NoteGroup, AttachmentRefusal[]>();
    const group = groupOf(refusal.reason);
    groups.set(group, [...(groups.get(group) ?? []), refusal]);
    batches.set(refusal.batch, groups);
  }
  return [...batches].sort(([a], [b]) => a - b).flatMap(([batch, groups]) => GROUP_ORDER.flatMap((group) => {
    const members = groups.get(group);

    return members === undefined
      ? []
      : [{
          key: `${String(batch)}:${group}`,
          ids: members.map(({ id }) => id),
          text: members.length === 1 ? oneFile(members[0]!) : moreFiles(group, members.length),
        }];
  }));
}
