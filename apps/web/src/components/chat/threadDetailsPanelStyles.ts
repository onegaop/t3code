import { MENU_ITEM_ROW_CLASS, MENU_SUB_TRIGGER_ROW_CLASS } from "../ui/menu";
import { MENU_ROW_TEXT_CLASS } from "../ui/menu-row-text";

/** Compact workspace rows shared by the details cards. */
const PANEL_ROW_INTERACTION_CLASS =
  "relative w-full min-w-0 text-left hover:surface-selected-soft data-pressed:surface-selected-soft data-popup-open:surface-selected-soft hover:text-strong-foreground data-popup-open:text-strong-foreground hover:[&>svg:not([class*='text-'])]:text-foreground data-popup-open:[&>svg:not([class*='text-'])]:text-foreground disabled:pointer-events-none disabled:opacity-45 aria-disabled:cursor-not-allowed aria-disabled:opacity-45 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export const THREAD_DETAILS_PANEL_ROW_CLASS = `${MENU_ITEM_ROW_CLASS} ${PANEL_ROW_INTERACTION_CLASS} h-7 min-h-7 sm:min-h-7 gap-2.5 ps-2.5 pe-1 py-0 text-meta`;
export const THREAD_DETAILS_PANEL_CHOICE_ROW_CLASS = `${MENU_SUB_TRIGGER_ROW_CLASS} ${PANEL_ROW_INTERACTION_CLASS} min-h-7 sm:min-h-7 gap-2.5 ps-2.5 pe-1 py-0 text-meta`;
const THREAD_DETAILS_PANEL_RESTING_BUTTON_SURFACE_CLASS = "bg-transparent";
const THREAD_DETAILS_PANEL_HOVER_SURFACE_CLASS = "hover:surface-selected-soft";
const THREAD_DETAILS_PANEL_HALF_HOVER_SURFACE_CLASS =
  "hover:bg-black/[0.035] dark:hover:bg-white/[0.08]";

const THREAD_DETAILS_PANEL_ROW_SURFACE_CLASS = `${THREAD_DETAILS_PANEL_RESTING_BUTTON_SURFACE_CLASS} ${THREAD_DETAILS_PANEL_HOVER_SURFACE_CLASS}`;
const THREAD_DETAILS_PANEL_SPLIT_BUTTON_SURFACE_CLASS = `${THREAD_DETAILS_PANEL_ROW_SURFACE_CLASS} data-popup-open:!bg-black/[0.035] dark:data-popup-open:!bg-white/[0.08]`;

export const THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS = "gap-2.5 px-2.5 text-left";

const THREAD_DETAILS_PANEL_CONTROL_CLASS = `h-7 min-h-7 min-w-0 rounded-control border-transparent ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS} text-meta text-foreground`;

export const THREAD_DETAILS_PANEL_INLINE_CLASS = `${THREAD_DETAILS_PANEL_CONTROL_CLASS} border-0 px-2 ${THREAD_DETAILS_PANEL_RESTING_BUTTON_SURFACE_CLASS}`;

export const THREAD_DETAILS_PANEL_SELECT_ROW_CLASS = `${THREAD_DETAILS_PANEL_ROW_CLASS} gap-0 px-0 [&_[data-slot=select-icon]]:-me-px [&_[data-slot=select-icon]]:relative [&_[data-slot=select-icon]]:flex [&_[data-slot=select-icon]]:h-full [&_[data-slot=select-icon]]:w-8 [&_[data-slot=select-icon]]:shrink-0 [&_[data-slot=select-icon]]:items-center [&_[data-slot=select-icon]]:justify-center [&_[data-slot=select-icon]]:before:absolute [&_[data-slot=select-icon]]:before:-left-px [&_[data-slot=select-icon]]:before:top-1/2 [&_[data-slot=select-icon]]:before:h-4 [&_[data-slot=select-icon]]:before:w-px [&_[data-slot=select-icon]]:before:-translate-y-1/2 [&_[data-slot=select-icon]]:before:bg-transparent hover:[&_[data-slot=select-icon]]:before:bg-border/65 data-popup-open:[&_[data-slot=select-icon]]:before:bg-border/65 [&_[data-slot=select-icon]>svg]:me-0 [&_[data-slot=select-icon]>svg]:size-4 [&_[data-slot=select-icon]>svg]:text-muted-foreground [&_[data-slot=select-icon]>svg]:opacity-100`;

// The row keeps its soft fill while each half stacks a second one, like the split controls nearby.
export const THREAD_DETAILS_PANEL_SELECT_LABEL_CLASS = `flex h-full min-w-0 flex-1 items-center rounded-s-control ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS} ${THREAD_DETAILS_PANEL_HALF_HOVER_SURFACE_CLASS}`;

export const THREAD_DETAILS_PANEL_SELECT_ICON_CLASS = `rounded-e-control ${THREAD_DETAILS_PANEL_HALF_HOVER_SURFACE_CLASS}`;

export const THREAD_DETAILS_PANEL_LABEL_CLASS = "min-w-0 truncate";
export const THREAD_DETAILS_PANEL_META_CLASS =
  "ms-auto flex shrink-0 items-center gap-1.5 text-caption tabular-nums text-muted-foreground";
export const THREAD_DETAILS_PANEL_ICON_CLASS = "size-4 shrink-0 text-muted-foreground";
export const THREAD_DETAILS_PANEL_CHEVRON_CLASS =
  "-me-1 ms-auto size-3 shrink-0 text-dim-foreground";
export const THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS = `relative flex h-7 min-h-7 w-full min-w-0 shrink-0 cursor-default select-none items-center gap-2.5 rounded-[var(--popup-item-radius,8px)] ps-2.5 pe-1 py-0 text-left ${MENU_ROW_TEXT_CLASS} text-meta text-foreground`;
export const THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS =
  "flex min-w-0 items-center rounded-[var(--popup-item-radius,8px)] pe-1 hover:surface-selected-soft [&>[data-part=row]]:bg-transparent [&>[data-part=row]]:bg-none";
export const THREAD_DETAILS_PANEL_ACTION_GROUP_CLASS = "flex w-full min-w-0 items-center";
export const THREAD_DETAILS_PANEL_ICON_ACTION_CLASS = `${THREAD_DETAILS_PANEL_ROW_CLASS} size-6 min-h-6 w-6 justify-center p-0 sm:min-h-6`;
export const THREAD_DETAILS_PANEL_META_ACTION_CLASS = `${THREAD_DETAILS_PANEL_ROW_CLASS} h-6 min-h-6 w-auto gap-1 px-1.5 text-meta text-muted-foreground sm:min-h-6`;
export const THREAD_DETAILS_PANEL_SPLIT_PRIMARY_CLASS = `${THREAD_DETAILS_PANEL_CONTROL_CLASS} flex-1 justify-start rounded-e-none ${THREAD_DETAILS_PANEL_SPLIT_BUTTON_SURFACE_CLASS}`;

export const THREAD_DETAILS_PANEL_SPLIT_SECONDARY_CLASS = `${THREAD_DETAILS_PANEL_CONTROL_CLASS} h-auto min-h-7 w-7 self-stretch justify-center rounded-s-none px-0 ${THREAD_DETAILS_PANEL_SPLIT_BUTTON_SURFACE_CLASS}`;

// The split hairline shows only while the pair is in use, so resting rows read as plain rows.
export const THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS =
  "h-4 w-px shrink-0 bg-transparent group-hover/details-split:bg-border/65 group-has-[[data-popup-open]]/details-split:bg-border/65";

export const BACKGROUND_WORK_TOOLTIP = {
  side: "top",
  align: "center",
  sideOffset: 4,
  collisionAvoidance: { align: "shift", fallbackAxisSide: "none" },
} as const;
