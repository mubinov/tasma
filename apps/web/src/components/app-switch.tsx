import { Switch } from "@base-ui/react/switch";
import { useId, type ReactNode, type Ref } from "react";
import { CircleNotchIcon } from "../lib/icons";
import { FIELD_HINT_CLASS } from "./control-classes";

type AppSwitchProps = {
  label: string;
  /** Leaves the label, "Saving." and the hint to a screen reader only, where the text beside the switch names it. */
  labelHidden?: boolean;
  hint?: string;
  /** The stored value or, while a write runs, the value it writes. */
  checked: boolean;
  saving?: boolean;
  onChange: (next: boolean) => void;
  ref?: Ref<HTMLElement>;
};

/**
 * The switch of one on/off setting. A change shows only when the caller passes
 * the new `checked`.
 *
 * While `saving` is set, the switch refuses a change but stays enabled: Base
 * UI's `disabled` takes it out of the Tab order, and focus has to stay on it.
 */
export function AppSwitch(props: AppSwitchProps): ReactNode {
  const { label, labelHidden = false, hint, checked, saving = false, onChange, ref } = props;
  const inputId = useId();
  const labelId = useId();
  const savingId = useId();
  const hintId = useId();
  const describedBy = [saving ? savingId : undefined, hint === undefined ? undefined : hintId]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={`flex min-h-6 gap-2.5 ${labelHidden ? "items-center" : "items-start"}`}>
      <Switch.Root
        ref={ref}
        id={inputId}
        checked={checked}
        onCheckedChange={(next) => {
          if (!saving) {
            onChange(next);
          }
        }}
        aria-labelledby={labelId}
        aria-describedby={describedBy === "" ? undefined : describedBy}
        aria-busy={saving ? true : undefined}
        aria-disabled={saving ? true : undefined}
        className="inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-graphic p-px data-[checked]:border-text data-[checked]:bg-text"
      >
        <Switch.Thumb className="flex size-4 items-center justify-center rounded-full bg-graphic text-surface transition-transform duration-(--duration-fast) ease-standard data-[checked]:translate-x-4 data-[checked]:bg-surface data-[checked]:text-text">
          {saving && <CircleNotchIcon size={12} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
        </Switch.Thumb>
      </Switch.Root>
      <div className={labelHidden ? "sr-only" : "min-w-0 text-sm"}>
        <label id={labelId} htmlFor={inputId} className="text-text">
          {label}
        </label>
        {saving && (
          <span id={savingId} className="sr-only">
            Saving.
          </span>
        )}
        {hint !== undefined && (
          <p id={hintId} className={`mt-1.5 ${FIELD_HINT_CLASS}`}>
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}
