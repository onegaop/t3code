import {
  closestCenter,
  DndContext,
  DragOverlay,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { useGT, useMessages } from "gt-react";
import { GripVerticalIcon } from "lucide-react";
import { memo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { updateClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import type { ThreadDetailsCutUnit } from "./threadDetailsCardLayout";
import { THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS } from "./threadDetailsPanelStyles";
import {
  moveThreadDetailsBlock,
  THREAD_DETAILS_BLOCKS,
  type ThreadDetailsBlockId,
} from "./threadDetailsItems";

type Block = (typeof THREAD_DETAILS_BLOCKS)[number];

// A new items array re-renders every grip through the sortable context, and the card renders
// often, so each list of ids is reused while it stays the same.
const idsByKey = new Map<string, string[]>();
function sameIdsAsBefore(ids: string[]) {
  const key = ids.join(",");
  const known = idsByKey.get(key);
  if (known) return known;
  if (idsByKey.size > 64) idsByKey.clear();
  idsByKey.set(key, ids);
  return ids;
}

/** Renders the card's blocks in the saved order; each one drags by the grip in its left gutter. */
export function ThreadDetailsBlocks(props: {
  readonly order: ReadonlyArray<ThreadDetailsBlockId>;
  readonly blocks: Readonly<Record<ThreadDetailsBlockId, ReactNode>>;
  readonly cut?: ReadonlySet<ThreadDetailsCutUnit>;
  readonly reveal?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const listRef = useRef<HTMLDivElement>(null);
  const [hiddenWhileDragging, setHiddenWhileDragging] = useState<ReadonlySet<string>>(new Set());
  const [dragged, setDragged] = useState<Block | null>(null);
  const shown = props.order
    .filter((id) => props.blocks[id] !== null)
    .map((id) => THREAD_DETAILS_BLOCKS.find((block) => block.id === id)!);
  const runs: { readonly workspace: boolean; readonly blocks: Block[] }[] = [];
  for (const block of shown) {
    const last = runs.at(-1);
    if (block.group !== null && last?.workspace) last.blocks.push(block);
    else runs.push({ workspace: block.group !== null, blocks: [block] });
  }
  const firstWorkspace = runs.findIndex((run) => run.workspace);
  // A block that renders nothing is hidden by CSS. Left in the list, its zero-size box throws
  // its neighbors' drag offsets off the card, so a drag skips it. Content can come and go mid-drag.
  const syncHiddenBlocks = () => {
    const blocks = listRef.current?.querySelectorAll<HTMLElement>("[data-thread-details-block-id]");
    const hidden = [...(blocks ?? [])]
      .filter((block) => block.getClientRects().length === 0)
      .map((block) => block.dataset.threadDetailsBlockId!);
    setHiddenWhileDragging((current) =>
      current.size === hidden.length && hidden.every((id) => current.has(id))
        ? current
        : new Set(hidden),
    );
  };
  const handleDragEnd = (event: DragEndEvent) => {
    setHiddenWhileDragging(new Set());
    setDragged(null);
    if (event.over === null || event.active.id === event.over.id) return;
    updateClientSettings({
      threadDetailsOrder: moveThreadDetailsBlock(
        props.order,
        event.active.id as ThreadDetailsBlockId,
        event.over.id as ThreadDetailsBlockId,
      ),
    });
  };
  const sortableIds = sameIdsAsBefore(
    shown.map((block) => block.id).filter((id) => !hiddenWhileDragging.has(id)),
  );
  const blockName = (id: string | number) => {
    const block = THREAD_DETAILS_BLOCKS.find((candidate) => candidate.id === id);
    return block ? m(block.label) : String(id);
  };

  return (
    <DndContext
      sensors={sensors}
      accessibility={{
        screenReaderInstructions: {
          draggable: gt(
            "To pick up a block, press Space or Enter. Use the arrow keys to move it, Space or Enter to drop it, and Escape to cancel.",
          ),
        },
        announcements: {
          onDragStart: ({ active }) => gt("Picked up {item}.", { item: blockName(active.id) }),
          // dnd-kit calls this only when the target changes, so moving within one stays quiet.
          onDragOver: ({ active, over }) =>
            over === null
              ? undefined
              : over.id === active.id
                ? gt("{item} is back in its place.", { item: blockName(active.id) })
                : gt("{item} is over {target}.", {
                    item: blockName(active.id),
                    target: blockName(over.id),
                  }),
          onDragMove: () => undefined,
          onDragEnd: ({ active, over }) =>
            over === null || over.id === active.id
              ? gt("Put {item} back.", { item: blockName(active.id) })
              : gt("Dropped {item} at {target}.", {
                  item: blockName(active.id),
                  target: blockName(over.id),
                }),
          onDragCancel: ({ active }) => gt("Put {item} back.", { item: blockName(active.id) }),
        },
      }}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToFirstScrollableAncestor]}
      onDragStart={(event) => {
        syncHiddenBlocks();
        setDragged(THREAD_DETAILS_BLOCKS.find((block) => block.id === event.active.id) ?? null);
      }}
      onDragMove={syncHiddenBlocks}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        setHiddenWhileDragging(new Set());
        setDragged(null);
      }}
    >
      <SortableContext
        items={sortableIds}
        // Blocks stay put while dragging: sections, padding and dividers regroup on drop, which
        // shifting blocks across sections cannot show. A line marks where the block lands.
        strategy={() => null}
      >
        <div ref={listRef} className="flex flex-col gap-1">
          {runs.map((run, index) => {
            const renderBlock = (block: Block) => {
              const unit =
                block.id === "scripts" || block.id === "repositories"
                  ? block.id
                  : block.group === null && firstWorkspace !== -1
                    ? "cards"
                    : undefined;
              return (
                <div
                  key={block.id}
                  data-thread-details-block-id={block.id}
                  data-thread-details-unit={unit}
                  hidden={unit !== undefined && props.cut?.has(unit)}
                  className="group/block relative has-[>div:last-child:empty]:hidden has-[>div[data-dragging]]:opacity-40"
                >
                  <BlockGrip
                    block={block}
                    inset={block.group === null ? "section" : "row"}
                    disabled={hiddenWhileDragging.has(block.id)}
                  />
                  <div data-thread-details-block>{props.blocks[block.id]}</div>
                </div>
              );
            };
            if (!run.workspace) return run.blocks.map(renderBlock);
            const groups: { kind: NonNullable<Block["group"]>; key: string; blocks: Block[] }[] =
              [];
            for (const block of run.blocks) {
              if (block.group === null) continue;
              const last = groups.at(-1);
              if (last?.kind === block.group) last.blocks.push(block);
              else {
                const previous = groups.filter((group) => group.kind === block.group).length;
                groups.push({
                  kind: block.group,
                  key: `${block.group}-${previous}`,
                  blocks: [block],
                });
              }
            }
            return (
              <section
                key={index === firstWorkspace ? "workspace" : run.blocks[0]!.id}
                aria-label={gt("Workspace")}
                data-thread-details-card
                className="surface-tray rounded-pane p-1"
              >
                {groups.map((group) =>
                  group.kind === "usage" ? (
                    <div
                      key={group.key}
                      className="flex flex-col gap-1.5 px-0.5 pt-1.5 pb-0.5 [&>[data-thread-details-block-id]~[data-thread-details-block-id]]:border-t [&>[data-thread-details-block-id]~[data-thread-details-block-id]]:border-divider [&>[data-thread-details-block-id]~[data-thread-details-block-id]]:pt-1.5"
                      data-thread-details-unit="usage"
                      hidden={props.cut?.has("usage")}
                    >
                      {group.blocks.map(renderBlock)}
                    </div>
                  ) : (
                    <div key={group.key} className="surface-composer rounded-card p-0.5">
                      {group.blocks.map(renderBlock)}
                    </div>
                  ),
                )}
                {index === firstWorkspace ? props.reveal : null}
              </section>
            );
          })}
        </div>
      </SortableContext>
      {/* The popover positions with a transform, which would offset a fixed overlay inside it. */}
      {createPortal(
        <DragOverlay dropAnimation={null} zIndex={100} modifiers={[restrictToVerticalAxis]}>
          {dragged ? (
            <div
              className={cn(
                THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
                "surface-floating flex w-fit items-center",
              )}
            >
              <GripVerticalIcon className="size-3 text-muted-foreground" aria-hidden />
              {m(dragged.label)}
            </div>
          ) : null}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}

// Memoized: grips are built in a loop, where the compiler cannot cache their elements.
const BlockGrip = memo(function BlockGrip(props: {
  readonly block: Block;
  readonly inset: "section" | "row";
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    isDragging,
    isOver,
    index,
    activeIndex,
  } = useSortable({
    id: props.block.id,
    disabled: { draggable: props.disabled, droppable: props.disabled },
  });
  return (
    <>
      {isOver && !isDragging ? (
        <div
          data-thread-details-drop-line
          aria-hidden
          // A block moved down lands after its target, and one moved up lands before it.
          className={cn(
            "pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary",
            activeIndex < index ? "-bottom-px" : "-top-px",
          )}
        />
      ) : null}
      <div
        data-dragging={isDragging || undefined}
        style={{ position: "absolute" }}
        className={cn(
          "z-10 opacity-0 group-hover/block:opacity-100 focus-within:opacity-100 pointer-coarse:hidden",
          props.inset === "section" ? "start-0 top-1" : "-start-2 top-0.5",
          isDragging && "opacity-100",
        )}
      >
        <Button
          size="icon-micro"
          variant="ghost-muted"
          ref={(node) => {
            setActivatorNodeRef(node);
            setNodeRef(node?.closest<HTMLElement>("[data-thread-details-block-id]") ?? null);
          }}
          {...attributes}
          {...listeners}
          aria-label={gt("Move {name}", { name: m(props.block.label) })}
          className="cursor-grab touch-none active:cursor-grabbing"
        >
          <GripVerticalIcon aria-hidden />
        </Button>
      </div>
    </>
  );
});
