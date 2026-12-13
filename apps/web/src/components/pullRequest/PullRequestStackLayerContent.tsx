import type { ChangeRequestTerminology } from "@t3tools/client-runtime/source-control-clients";
import type { PullRequestStack } from "@t3tools/contracts";
import { useGT, useMessages, select } from "gt-react";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { changeRequestTermKind } from "./changeRequestTerm";
import { textDirection } from "~/textDirection";
import { resolvePullRequestState } from "./pullRequestPresentation";

/**
 * Stack navigation puts the title over its number and branch; confirmations use a compact row.
 */
export function PullRequestStackLayerContent({
  layer,
  terminology,
  compact = false,
  position,

  current = false,
}: {
  layer: PullRequestStack["layers"][number];
  terminology: ChangeRequestTerminology;
  compact?: boolean;
  /** 1-based, bottom of the stack first. */
  position?: number;
  size?: number;
  base?: string;
  current?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const state = resolvePullRequestState(
    {
      state: layer.state,
      isDraft: layer.isDraft ?? false,
    },
    messages,
  );
  if (compact) {
    return (
      <>
        <state.Icon
          aria-label={state.label}
          className={cn("size-4 shrink-0", state.toneClassName)}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{layer.title || layer.headBranch}</span>
          <span className="block text-meta text-muted-foreground">#{layer.number}</span>
        </span>
      </>
    );
  }

  const badge = current ? (
    <Badge variant="success">
      {gt`This ${select({ term: changeRequestTermKind(terminology) }, { mr: "MR", cr: "change request", other: "PR" })}`}
    </Badge>
  ) : layer.state === "merged" ? (
    <Badge variant="merged">{gt({ context: "pull request state" })`Merged`}</Badge>
  ) : layer.state === "closed" ? (
    <Badge variant="secondary">{gt({ context: "pull request state" })`Closed`}</Badge>
  ) : layer.isDraft ? (
    <Badge variant="secondary">{gt({ context: "pull request state" })`Draft`}</Badge>
  ) : null;
  return (
    <>
      <span className="relative flex w-4 shrink-0 flex-col items-center self-stretch">
        <state.Icon
          aria-label={state.label}
          className={cn("size-4 shrink-0", state.toneClassName)}
        />
        {position !== undefined ? (
          <span className="absolute top-4 -bottom-2 w-px bg-border" />
        ) : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate" dir={layer.title ? textDirection(layer.title) : undefined}>
          {layer.title || layer.headBranch}
        </span>
        <span className="flex min-w-0 items-baseline gap-1.5 text-meta text-muted-foreground">
          <span className="shrink-0">#{layer.number}</span>
          {compact ? null : <span className="min-w-0 truncate">{layer.headBranch}</span>}
          <span className="min-w-0 truncate">{state.label}</span>
        </span>
      </span>
      {badge}
    </>
  );
}
