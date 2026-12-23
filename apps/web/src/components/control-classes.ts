export const GROUP_CLASS = "inline-flex max-w-full min-w-0 items-center gap-2";

export const LABEL_CLASS = "text-xs-plus text-dim";

export const TRIGGER_CLASS
  = "inline-flex min-h-8 min-w-0 max-w-full items-center gap-1.5 rounded-control border border-line bg-surface py-1 pr-2 pl-2.5 text-left text-sm text-text hover:border-graphic";

/** `TRIGGER_CLASS` as a form row's value: full width, the value at the left and the caret at the right. */
export const FIELD_TRIGGER_CLASS
  = "flex min-h-8 w-full min-w-0 items-center justify-between gap-1.5 rounded-control border border-line bg-surface py-1 pr-2 pl-2.5 text-left text-sm text-text hover:border-graphic data-[popup-open]:border-graphic";

/** `FIELD_TRIGGER_CLASS` inside a sentence: as wide as its value. `data-invalid` marks an error. */
export const SENTENCE_TRIGGER_CLASS
  = "inline-flex min-h-8 min-w-0 max-w-full items-center justify-between gap-1.5 rounded-control border bg-surface py-1 pr-2 pl-2.5 text-left text-sm text-text not-data-invalid:border-line not-data-invalid:hover:border-graphic not-data-invalid:data-[popup-open]:border-graphic data-invalid:border-signal";

/** One line of the sentence of the schedule dialog. */
export const SENTENCE_LINE_CLASS = "flex flex-wrap items-center gap-2";

/** The caret of a trigger in the picker line, which has `group/picker`. */
export const PICKER_CARET_CLASS = "shrink-0 text-dim group-aria-expanded/picker:rotate-180 group-aria-expanded/picker:text-text";

// The motion of every menu and picker. The tooltip and the notices have their own `animate-enter`.
export const POPUP_CLASS
  = "rounded-card border border-line bg-surface p-1.5 shadow-float transition-[opacity,translate] duration-(--duration-fast) ease-standard data-[starting-style]:-translate-y-1 data-[starting-style]:opacity-0 data-[ending-style]:-translate-y-1 data-[ending-style]:opacity-0 data-[side=top]:data-[starting-style]:translate-y-1 data-[side=top]:data-[ending-style]:translate-y-1";

// For a menu root with `highlightItemOnHover={false}`: hover does not highlight
// an item, so the ring is never a hover mark. A mouse press focuses and
// highlights the item, so the ring is hidden while the button is held.
export const MENU_ITEM_CLASS
  = "flex min-h-8 cursor-default items-center gap-2 rounded-control px-2 py-1 text-sm text-text hover:bg-surface-2 data-[highlighted]:bg-surface-2 data-[highlighted]:outline-2 data-[highlighted]:-outline-offset-2 data-[highlighted]:outline-focus data-[highlighted]:active:outline-hidden";

export const MENU_RADIO_ITEM_CLASS = `${MENU_ITEM_CLASS} data-[checked]:text-dim`;

export const AGENT_MARK_CLASS = "ml-auto inline-flex min-h-5 items-center rounded-control border border-line px-1.5 text-xs text-subtle";

export const POSITIONER_CLASS = "z-(--layer-popup)";

/** The width of the kit thread, which the header and the status line of a chat keep. */
export const CHAT_COLUMN_CLASS = "mx-auto w-full max-w-[44rem]";

/*
 * Tailwind settles a conflict by the order of the rules in the generated sheet,
 * not by the order of the names in the class string, so the base carries no
 * colour and each class names its own border, fill and text colour.
 */
const CONTROL_BASE = "inline-flex min-h-8 items-center gap-1.5 rounded-control border text-sm";

export const BUTTON_CLASS = `${CONTROL_BASE} border-line bg-surface-2 px-3 text-text hover:border-graphic`;

export const BUTTON_QUIET_CLASS
  = `${CONTROL_BASE} border-transparent bg-transparent px-3 text-subtle hover:border-line hover:text-text`;

// No hover mark, as drawn. Its keyboard state is the application's focus ring.
export const BUTTON_FILLED_CLASS = `${CONTROL_BASE} border-text bg-text px-3 text-bg`;

// A control using it carries a text accessible name and an aria-hidden icon.
export const ICON_BUTTON_CLASS
  = `${CONTROL_BASE} w-8 justify-center border-line bg-surface-2 text-dim hover:border-graphic hover:text-text`;

// The round control that scrolls a page or a list to its top. A control using it carries a text accessible name and
// an aria-hidden icon. The caller places it.
export const SCROLL_TO_TOP_CLASS
  = "flex size-9 items-center justify-center rounded-full border border-line bg-surface text-subtle shadow-float hover:border-graphic hover:text-text";

/*
 * A value of a definition list that opens a menu. Written out rather than laid
 * on `CONTROL_BASE`, whose `min-h-8` would make the row 32px tall, and it takes
 * no text colour: the value keeps the one the row gives it.
 *
 * 24x24 in both directions: the row's line box is 20px at `text-sm`, so the
 * height needs its own pair, and the negative margins are absorbed by the
 * grid's `gap-y-2.5`. `min-w-6` holds the width for a one-character value.
 */
export const PROPERTY_BUTTON_CLASS
  = "inline-flex max-w-full -my-0.5 -mx-2 min-h-6 min-w-6 items-center rounded-control border border-transparent px-2 text-left text-sm hover:border-line data-[popup-open]:border-graphic";

/** The trigger of a property control: `row` as the value of a definition list, `field` as the value of a form row. */
export const PROPERTY_TRIGGER_CLASS = { row: PROPERTY_BUTTON_CLASS, field: FIELD_TRIGGER_CLASS } as const;

export type PropertyLook = keyof typeof PROPERTY_TRIGGER_CLASS;

/*
 * The icon control that edits the value of its row. Written out for the reason
 * `PROPERTY_BUTTON_CLASS` is, and 24x24 on a 20px line box the same way. A
 * control using it carries a text accessible name and an aria-hidden icon.
 */
export const PENCIL_BUTTON_CLASS
  = "inline-flex size-6 -my-0.5 shrink-0 items-center justify-center rounded-control border border-transparent text-dim hover:border-line hover:text-text data-[popup-open]:border-graphic data-[popup-open]:text-text";

/*
 * The whole border rule of an editable field, less the radius, which differs
 * per caller. The border is the only thing that says the box is editable — the
 * text in it is the reader's own data, not a label — so it takes `graphic`,
 * which holds 3:1 in both themes, whether or not the field holds a value.
 * `line` would hold 1.27:1 against the field's own fill. A field marked as not
 * valid takes `signal` instead, and the two rules are mutually exclusive, so
 * the precedence is in the selector rather than in the generated sheet's order.
 *
 * A text field matches `:focus-visible` on every focus, a click included, so it
 * draws no ring and its border takes `focus` instead; `signal` keeps precedence,
 * so a field with an error stays amber while it has focus. The caret is then the
 * only focus cue that does not depend on colour, so no field using this may hide
 * or recolour it.
 */
export const FIELD_BORDER_CLASS
  = "border focus-visible:outline-hidden not-data-invalid:border-graphic not-data-invalid:focus:border-focus data-invalid:border-signal";

// The margin is the caller's: an appended `mt-0` could not cancel one here.
// `flex-wrap` is here because the hint's row reflows at 320 CSS px.
export const FIELD_HINT_CLASS = "flex flex-wrap items-center gap-1.5 text-xs-plus text-dim";

export const FIELD_KBD_CLASS = "rounded-control border border-line bg-surface-2 px-1 font-mono text-xs";

export const FIELD_ERROR_CLASS = "mt-1.5 text-sm text-signal";

// The value is user-authored text of no bounded length, so the chip breaks
// mid-token and grows down instead of holding a fixed height.
export const VALUE_CHIP_CLASS = "inline-flex min-h-5.5 items-center rounded-control border border-line bg-surface-2 px-2 text-sm wrap-anywhere";

// One prop holds both a wait and a refusal, so the line takes no state colour.
export const DIALOG_STATUS_CLASS = "mt-4 text-sm font-medium text-subtle wrap-anywhere";

export const DIALOG_BODY_CLASS = "mt-2 text-base text-subtle wrap-anywhere";

export const DIALOG_SCRIM_CLASS = "fixed inset-0 z-(--layer-dialog) bg-scrim";

/*
 * `items-start` here with `my-auto` on the panel: while there is room the auto
 * margin wins over `align-items` and centres the panel, and once there is not
 * it resolves to zero. `items-center` instead puts the top of a tall panel past
 * the scroll origin, out of reach.
 */
export const DIALOG_VIEWPORT_CLASS
  = "fixed inset-x-0 top-(--title-band) bottom-0 z-(--layer-dialog) flex items-start justify-center overflow-y-auto p-4";

/*
 * A block container: `DIALOG_ACTIONS_CLASS` and `DIALOG_STATUS_CLASS` rely on
 * margin collapsing, which `flex flex-col` here would switch off.
 */
export const DIALOG_PANEL_CLASS
  = "my-auto w-full max-w-[420px] rounded-panel border border-line bg-surface px-6 pt-5 pb-6 shadow-float";

// Its own constant: an appended `max-w-*` would not override the first one.
export const DIALOG_PANEL_WIDE_CLASS
  = "my-auto w-full max-w-[560px] rounded-panel border border-line bg-surface px-6 pt-5 pb-6 shadow-float";

export const DIALOG_PANEL_MEDIUM_CLASS
  = "my-auto w-full max-w-[520px] rounded-panel border border-line bg-surface px-6 pt-5 pb-6 shadow-float";

export const DIALOG_ACTIONS_CLASS = "mt-5 flex justify-end gap-2";

// No width: an appended `max-w-*` would not override one here.
export const NOTE_CLASS = "flex gap-3 rounded-card border border-line bg-surface px-4 py-3";

export const NOTE_SIGNAL_TITLE_CLASS = "font-chrome text-base font-medium text-signal";

/** The words a daemon or the transport gave for a failure, as a notice shows them. */
export const NOTICE_WORDS_CLASS = "mt-2 space-y-1 rounded-control bg-surface-2 px-2.5 py-2 font-mono text-xs-plus text-dim wrap-anywhere";

/** The frame of the tile of an image file, in the composer and in a sent message. */
export const IMAGE_TILE_CLASS
  = "relative rounded-card bg-surface-2 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-text/12 after:ring-inset";

/** The open chat in a list of chats, on a `relative` row. Its bar is the mark that keeps 3:1. */
export const SELECTED_ROW_CLASS = "bg-surface-2 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-text";
