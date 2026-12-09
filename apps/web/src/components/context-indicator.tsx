import { Button } from "@base-ui/react/button";
import { useId, useRef, type ReactNode } from "react";
import type { ChatUsage } from "../lib/chat-fold";
import { contextHigh, contextPercent, tokenCountText } from "../lib/context-usage";
import { useFocusLost } from "../lib/use-focus-lost";
import { Tooltip } from "./tooltip";

type ContextIndicatorProps = {
  usage: ChatUsage;
  /** Takes the focus when the indicator goes away while it has the focus. */
  onFocusLost: () => void;
};

// 24px tall on the 20px line box of the state line, as `PROPERTY_BUTTON_CLASS`.
const INDICATOR_CLASS = "inline-flex -my-0.5 min-h-6 shrink-0 items-center rounded-control text-sm whitespace-nowrap tabular-nums";

/** The share of the context window that a chat uses, for the state line of a chat header. */
export function ContextIndicator({ usage, onFocusLost }: ContextIndicatorProps): ReactNode {
  const ref = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  const percent = String(contextPercent(usage));
  const hint = `${tokenCountText(usage.used)} of ${tokenCountText(usage.size)} tokens used`;

  useFocusLost(ref, onFocusLost);

  return (
    <>
      <Tooltip content={hint} pressable={{ spoken: hint }}>
        <Button
          ref={ref}
          type="button"
          aria-label={`${percent}% context used`}
          aria-describedby={descriptionId}
          className={`${INDICATOR_CLASS} ${contextHigh(usage) ? "text-signal" : "text-subtle hover:text-text"}`}
        >
          {`${percent}% context`}
        </Button>
      </Tooltip>
      <span id={descriptionId} hidden>{hint}</span>
    </>
  );
}
