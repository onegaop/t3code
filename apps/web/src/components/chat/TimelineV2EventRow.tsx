import { type TimelineRow, TimelineRowCtx } from "./timelineRowContext";
import { WorkLogBlock } from "./WorkLog";
import { Button } from "../ui/button";
import { memo, use } from "react";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { FeedbackRequestCard } from "./FeedbackRequestCard";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { HandoffRequestCard } from "./HandoffRequestCard";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";

export function V2EventTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { item, visibility } = row.projectedItem;
  const retryRunId =
    visibility === "local" &&
    item.type === "run_interrupt_result" &&
    item.runId !== null &&
    ctx.retryableWorkspacePreparationRunIds.has(item.runId)
      ? item.runId
      : null;
  if (item.type === "subagent") {
    const disclosure = row.agentDisclosure;
    const Chevron = disclosure?.expanded ? ChevronUpIcon : ChevronDownIcon;
    return (
      <WorkLogBlock continues={row.continuesWorkLog} precedesPrompt={row.precedesPrompt}>
        <V2SubagentGroup key={`${ctx.routeThreadKey}:${row.id}`} row={row} />
        {disclosure ? (
          <Button
            variant="bare"
            size="xs"
            aria-expanded={disclosure.expanded}
            data-scroll-anchor-ignore
            onClick={() => ctx.onToggleWorkGroup(disclosure.groupId, row.id)}
            className="ms-7"
          >
            <span className="text-meta">
              {disclosure.expanded ? gt`Show less` : gt`Show ${{ count: disclosure.count }} more`}
            </span>
            <Chevron aria-hidden className="size-3.5 shrink-0" />
          </Button>
        ) : null}
      </WorkLogBlock>
    );
  }
  if (item.type === "run_interrupt_result") {
    return (
      <WorkLogBlock continues={row.continuesWorkLog} precedesPrompt={row.precedesPrompt}>
        <V2LifecycleRow
          environmentId={ctx.activeThreadEnvironmentId}
          item={item}
          runs={ctx.runs}
          onOpenThread={ctx.onOpenThread}
          onRetryWorkspacePreparation={
            retryRunId === null ? undefined : () => ctx.onRetryWorkspacePreparation?.(retryRunId)
          }
        />
      </WorkLogBlock>
    );
  }
  if (item.type === "secret_request") {
    return (
      <SecretRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "feedback_request") {
    return (
      <FeedbackRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "handoff_request") {
    return (
      <HandoffRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "link_request") {
    return (
      <LinkRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  const lifecycleRow = (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
    />
  );
  return lifecycleRow;
}

/** Subagents in a turn: one row each on the tool rows' rhythm, in the order they were started. */
export const V2SubagentGroup = memo(function V2SubagentGroup({
  row,
}: {
  row: Extract<TimelineRow, { kind: "event" }>;
}) {
  const ctx = use(TimelineRowCtx);
  return (
    <>
      {(row.subagents ?? [row.projectedItem]).map(({ item }) =>
        item.type === "subagent" ? (
          <V2LifecycleRow
            environmentId={ctx.activeThreadEnvironmentId}
            key={item.id}
            item={item}
            runs={ctx.runs}
            onOpenThread={ctx.onOpenThread}
          />
        ) : null,
      )}
    </>
  );
});
