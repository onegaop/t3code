import { type ComponentProps, type ReactNode, type Ref, useId } from "react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { ThreadDetailsControl } from "./ThreadDetailsControl";

/** Cards remember their collapsed state as the details list reorders them. */
export function ThreadDetailsSection({
  title,
  children,
  contentRef,
  summary,
  action,
  variant = "card",
  ...props
}: Omit<ComponentProps<"section">, "className" | "style" | "title" | "aria-labelledby"> & {
  title: string;
  contentRef?: Ref<HTMLDivElement>;
  summary?: ReactNode;
  action?: ReactNode;
  variant?: "card" | "workspace" | "usage";
}) {
  const contentId = useId();
  const [isCollapsed, setCollapsed] = useLocalStorage(
    "thread-details:collapsed:" + title,
    false,
    Schema.Boolean,
  );
  const card = variant === "card";
  return (
    <section
      {...props}
      aria-label={title}
      data-thread-details-card={card || undefined}
      className={cn(card && "surface-tray rounded-pane p-1", variant === "usage" && "contents")}
    >
      {card ? (
        <div className={cn("flex h-7 items-center gap-1 ps-3", action ? "pe-0" : "pe-1")}>
          <ThreadDetailsControl
            part="heading"
            aria-expanded={!isCollapsed}
            aria-controls={contentId}
            onClick={() => setCollapsed(!isCollapsed)}
          >
            <span className="shrink-0">{title}</span>
            {summary ? (
              <span className="ms-auto truncate text-caption text-muted-foreground">{summary}</span>
            ) : null}
          </ThreadDetailsControl>
          {action}
        </div>
      ) : null}
      {/* A card with only a heading (Lineage keeping its menu) draws no empty tray. */}
      {children == null ? null : (
        <div
          id={contentId}
          ref={contentRef}
          hidden={card && isCollapsed}
          className={cn(
            variant === "usage" ? "contents" : "flex flex-col",
            card && "surface-composer rounded-lg p-0.5",
            card && isCollapsed && "hidden",
          )}
        >
          {children}
        </div>
      )}
    </section>
  );
}
