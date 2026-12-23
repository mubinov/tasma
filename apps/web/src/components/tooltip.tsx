import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { useRef, useState, type ReactElement, type ReactNode } from "react";
import { useNoticeStore } from "../store/notices";
import { POSITIONER_CLASS } from "./control-classes";

type TooltipProps = {
  children: ReactElement;
  content: ReactNode;
  /** The side of the trigger. A trigger with the height of the window has no room below it. */
  side?: "bottom" | "right";
  /** Asked at each open. False keeps the tooltip closed. */
  canOpen?: () => boolean;
  /**
   * A press of the trigger holds the content open, and says `spoken` through
   * the announcer. The next press, Escape, a press outside and a focus move
   * close it.
   */
  pressable?: { spoken: string };
};

/**
 * Shows `content` beside its trigger on pointer hover and on keyboard focus. The
 * content is visual only and no screen reader reads it, so each trigger must
 * have its own accessible name.
 */
export function Tooltip({ children, content, side = "bottom", canOpen, pressable }: TooltipProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [held, setHeld] = useState(false);
  const actionsRef = useRef<BaseTooltip.Root.Actions>(null);

  function press(spoken: string): void {
    if (held) {
      // Only a close through Base UI stops a later pointer move from opening the tooltip again.
      actionsRef.current?.close();
      return;
    }
    setOpen(true);
    setHeld(true);
    useNoticeStore.getState().announce(spoken);
  }

  return (
    <BaseTooltip.Root
      actionsRef={actionsRef}
      open={pressable === undefined ? undefined : open}
      onOpenChange={(next, details) => {
        if (next && canOpen?.() === false) {
          details.cancel();
          return;
        }
        if (pressable === undefined) {
          return;
        }
        if (!next && held && details.reason === "trigger-hover") {
          details.cancel();
          return;
        }
        setOpen(next);
        if (!next) {
          setHeld(false);
        }
      }}
    >
      <BaseTooltip.Trigger
        render={children}
        {...(pressable === undefined
          ? {}
          : {
              closeOnClick: false,
              onClick: () => {
                press(pressable.spoken);
              },
            })}
      />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} align={side === "right" ? "center" : "start"} sideOffset={8} className={POSITIONER_CLASS}>
          <BaseTooltip.Popup
            // A press on the content keeps the focus on the trigger, so a held tooltip stays.
            onMouseDown={pressable === undefined
              ? undefined
              : (event) => {
                  event.preventDefault();
                }}
            className="max-w-md animate-enter rounded-card border border-line bg-surface px-2.5 py-1.5 text-xs-plus text-text shadow-float wrap-anywhere"
          >
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
