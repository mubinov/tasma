import type { ReactNode } from "react";
import { changeCountWords, type ChangeTotals } from "../lib/chat-changes";

const COUNT_CLASS = "rounded-control px-1.25 text-text";

/** The counts of the added and the removed lines, as "+6 −2". */
export function ChangeCounts({ additions, deletions }: ChangeTotals): ReactNode {
  return (
    <span className="relative inline-flex shrink-0 gap-1.25 font-mono text-xs-plus">
      <span aria-hidden="true" className={`bg-added ${COUNT_CLASS}`}>{`+${String(additions)}`}</span>
      <span aria-hidden="true" className={`bg-removed ${COUNT_CLASS}`}>{`−${String(deletions)}`}</span>
      <span className="sr-only">{changeCountWords({ additions, deletions })}</span>
    </span>
  );
}
