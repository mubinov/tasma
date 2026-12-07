import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { UserConfig } from "@tasma/protocol";
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { continueAfterLimitOptions, usePendingContinueAfterLimit } from "../api/mutations";
import { userConfigQuery } from "../api/queries";
import { focusDropped, useFocusLost } from "../lib/use-focus-lost";
import { continueAfterLimitFailure } from "../lib/write-failure";
import { AppSwitch } from "./app-switch";

const UNREADABLE_WORDS = "Tasma cannot read these settings from your configuration file.";

type FocusLostProps = { onFocusLost: () => void };

type LimitSwitchProps = FocusLostProps & {
  switchRef: RefObject<HTMLElement | null>;
  checked: boolean;
  saving: boolean;
  onChange: (on: boolean) => void;
};

/** A wrapper of its own, so the hook mounts and unmounts with the switch. */
function LimitSwitch({ switchRef, checked, saving, onChange, onFocusLost }: LimitSwitchProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null);

  useFocusLost(ref, onFocusLost);

  return (
    <div ref={ref}>
      <AppSwitch
        ref={switchRef}
        label="Auto-continue chats after a usage limit resets"
        hint="Tasma sends a message to each chat that a usage limit stopped, at the reset time."
        checked={checked}
        saving={saving}
        onChange={onChange}
      />
    </div>
  );
}

type UnreadableLineProps = FocusLostProps & { ref: RefObject<HTMLParagraphElement | null> };

function UnreadableLine({ ref, onFocusLost }: UnreadableLineProps): ReactNode {
  useFocusLost(ref, onFocusLost);

  return <p ref={ref} tabIndex={-1} className="text-sm text-signal">{UNREADABLE_WORDS}</p>;
}

type ConfigSettingsProps = {
  /** Called when a write of a setting succeeded and the reads that it started ended. */
  onSaved: () => void;
};

/** The settings of the main configuration file, which `GET /config` holds. */
export function ConfigSettings({ onSaved }: ConfigSettingsProps): ReactNode {
  const { queryClient, client } = useRouter().options.context;
  const read = useQuery(userConfigQuery(client));
  const write = useMutation(continueAfterLimitOptions(queryClient, client));
  const pending = usePendingContinueAfterLimit();
  const lineRef = useRef<HTMLParagraphElement>(null);
  const switchRef = useRef<HTMLElement>(null);
  const focusLostRef = useRef(false);
  // A daemon older than the setting answers without it.
  const stored = (read.data?.data as Partial<UserConfig> | undefined)?.continue_after_limit?.value;
  const failing = read.errorUpdatedAt > read.dataUpdatedAt;

  // After the commit that swapped the line and the switch: the hook calls back while the old one is on the page.
  useLayoutEffect(() => {
    if (!focusLostRef.current) {
      return;
    }
    focusLostRef.current = false;
    if (focusDropped()) {
      (lineRef.current ?? switchRef.current)!.focus();
    }
  });

  function focusLost(): void {
    focusLostRef.current = true;
  }

  function change(on: boolean): void {
    write.mutate({ on, failure: continueAfterLimitFailure(on) }, { onSuccess: onSaved });
  }

  if (pending === undefined && (failing || stored === undefined)) {
    return <UnreadableLine ref={lineRef} onFocusLost={focusLost} />;
  }

  return (
    <LimitSwitch
      switchRef={switchRef}
      checked={pending ?? stored!}
      saving={pending !== undefined}
      onChange={change}
      onFocusLost={focusLost}
    />
  );
}
