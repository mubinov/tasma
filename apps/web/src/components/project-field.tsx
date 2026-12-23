import { Menu } from "@base-ui/react/menu";
import type { ProjectSummary } from "@tasma/protocol";
import { useRef, type AriaAttributes, type ReactNode } from "react";
import { CaretDownIcon } from "../lib/icons";
import { useFocusLost } from "../lib/use-focus-lost";
import { POPUP_CLASS, POSITIONER_CLASS } from "./control-classes";
import { ProjectMenuItems, ProjectName } from "./project-select";

type Name = Pick<AriaAttributes, "aria-label" | "aria-labelledby">;

type ProjectFieldProps = {
  triggerId?: string;
  triggerName: Name;
  menuName: Name;
  className: string;
  align: "start" | "end";
  projects: readonly ProjectSummary[];
  selected: ProjectSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (tag: string) => void;
  /** The menu has closed, and focus is back on its trigger. */
  onClosed: () => void;
  onFocusLost?: () => void;
};

/** The project of a dialog, as a button that opens a menu of the projects. */
export function ProjectField({
  triggerId,
  triggerName,
  menuName,
  className,
  align,
  projects,
  selected,
  open,
  onOpenChange,
  onPick,
  onClosed,
  onFocusLost,
}: ProjectFieldProps): ReactNode {
  const triggerRef = useRef<HTMLButtonElement>(null);

  useFocusLost(triggerRef, () => {
    onFocusLost?.();
  }, open);

  return (
    <Menu.Root
      highlightItemOnHover={false}
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(opened) => {
        if (!opened) {
          onClosed();
        }
      }}
    >
      <Menu.Trigger ref={triggerRef} id={triggerId} {...triggerName} className={className}>
        <ProjectName name={selected.name} tag={selected.tag} />
        <CaretDownIcon size={14} aria-hidden="true" className="shrink-0 text-dim" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align={align} sideOffset={4} className={POSITIONER_CLASS}>
          {/* The modal dialog locks the scroll of the page, and the list of all projects can be longer than the
              window. */}
          <Menu.Popup
            {...menuName}
            className={`max-h-(--available-height) min-w-52 overflow-y-auto ${POPUP_CLASS}`}
          >
            <Menu.RadioGroup
              value={selected.tag}
              onValueChange={(next: string) => {
                if (next !== selected.tag) {
                  onPick(next);
                }
              }}
            >
              <ProjectMenuItems projects={projects} />
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
