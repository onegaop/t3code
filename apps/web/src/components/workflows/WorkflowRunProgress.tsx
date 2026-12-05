import {
  workflowRunState,
  type WorkflowRunNode,
  type WorkflowRunTone,
} from "@t3tools/client-runtime/workflows";
import { useGT, useMessages } from "gt-react";

import { cn } from "../../lib/utils";
import { StatusDot } from "../ui/status-dot";

const SLOTS = 8;
// Past this long without a change, a run that says it is working is worth a second look.
const QUIET_MS = 15 * 60_000;

const DOT_TONE: Record<WorkflowRunTone, string> = {
  input: "bg-warning border-warning",
  failed: "bg-destructive border-destructive",
  working: "bg-info border-info",
  quiet: "bg-muted-foreground border-muted-foreground",
  done: "bg-success border-success",
};
export const WORKFLOW_TONE_TEXT: Record<WorkflowRunTone, string> = {
  input: "text-warning-foreground",
  failed: "text-destructive-foreground",
  working: "text-foreground",
  quiet: "text-muted-foreground",
  done: "text-muted-foreground",
};

/** A run's steps as a fixed-width track: done ones filled, the one it is on ringed. */
export function WorkflowRunTrack({
  node,
  className,
}: {
  readonly node: WorkflowRunNode;
  readonly className?: string;
}) {
  const m = useMessages();
  const { tone } = workflowRunState(node, m);
  const ended = node.run.endedAt !== null;
  const filled = Math.min(node.run.progress?.done ?? 0, ended ? SLOTS : SLOTS - 1);
  return (
    <span
      aria-hidden
      className={cn("relative flex w-14 shrink-0 items-center justify-between", className)}
    >
      <span className="absolute inset-x-0.5 top-1/2 -translate-y-1/2 border-t border-divider" />
      {Array.from({ length: SLOTS }, (_, index) =>
        !ended && index === filled ? (
          <span
            key={index}
            className={cn("relative size-2 rounded-full surface-well ring-2", DOT_TONE[tone])}
          />
        ) : index < filled ? (
          ended ? (
            <span key={index} className={cn("relative size-1.5 rounded-full", DOT_TONE[tone])} />
          ) : (
            <StatusDot key={index} tone="foreground" />
          )
        ) : (
          <span key={index} className="relative size-1.5 rounded-full surface-well" />
        ),
      )}
    </span>
  );
}

/**
 * What a run is doing, in a few words, and since when: the step it is on while it works, else its
 * state. The time is when that began, so a row says each age once.
 */
export function useWorkflowRunPhase(
  node: WorkflowRunNode,
  nowMs: number,
): {
  readonly text: string;
  readonly tone: WorkflowRunTone;
  readonly since: string;
} {
  const gt = useGT();
  const m = useMessages();
  const { run } = node;
  const state = workflowRunState(node, m);
  const ended = run.endedAt !== null;
  const step = run.progress?.step ?? null;
  // Only while it works: a queued or sleeping run says so, not the step it last ran.
  const onStep = !ended && step !== null && state.tone === "working";
  // Quiet since the run last changed or its current step began, whichever is later.
  const changedMs = Math.max(
    Date.parse(run.updatedAt),
    step === null ? 0 : Date.parse(step.startedAt),
  );
  const stalled = !ended && state.tone === "working" && nowMs - changedMs > QUIET_MS;
  const text = onStep ? step.name.replaceAll(/[-_]/g, " ") : state.word;
  return {
    text: stalled ? `${text} (${gt`may be stalled`})` : text,
    tone: stalled ? "input" : state.tone,
    since: ended ? (run.endedAt ?? run.updatedAt) : onStep ? step.startedAt : run.updatedAt,
  };
}
