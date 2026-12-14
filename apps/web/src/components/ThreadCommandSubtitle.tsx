import type { ProviderDriverKind } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FolderGit2Icon, FolderIcon, GitBranchIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { textDirection } from "~/textDirection";
import { MiddleTruncate } from "./ui/middle-truncate";
import { ProjectFavicon, type ProjectFaviconProject } from "./ProjectFavicon";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

export type ThreadCommandSubtitleVariant =
  | "favicon-workspace-harness"
  | "favicon-workspace"
  | "favicon-branch-harness";

export const COMMAND_PALETTE_META_ICON_CLASS = "size-3 shrink-0 text-muted-foreground/70";

export function ThreadCommandSubtitle(props: {
  project: ProjectFaviconProject | null;
  projectTitle: string | null;
  environmentLabel?: string | null;
  branch: string | null;
  worktreePath: string | null;
  isCurrent: boolean;
  driverKind?: ProviderDriverKind | null;
  providerDisplayName?: string | null;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  variant?: ThreadCommandSubtitleVariant;
  className?: string;
}) {
  const gt = useGT();
  const projectLabel = props.projectTitle?.trim() || null;
  const branchLabel = props.branch?.trim() || null;
  const environmentLabel = props.environmentLabel?.trim() || null;
  const label = projectLabel || branchLabel || environmentLabel || gt`Thread`;
  const providerName =
    props.variant === "favicon-workspace"
      ? null
      : props.providerDisplayName?.trim() || props.driverKind || null;
  const BranchIcon = props.worktreePath?.trim()
    ? FolderGit2Icon
    : props.variant === "favicon-branch-harness"
      ? GitBranchIcon
      : FolderIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            className={cn(
              "inline-flex min-w-0 max-w-full items-center gap-1 text-meta text-muted-foreground",
              props.className,
            )}
          />
        }
      >
        {props.project ? (
          <ProjectFavicon project={props.project} className="size-3 shrink-0" />
        ) : null}
        <span className="truncate" dir={textDirection(label)}>
          {label}
        </span>
      </TooltipTrigger>
      <TooltipPopup>
        <span className="block" dir={textDirection(label)}>
          {label}
        </span>
        {environmentLabel && environmentLabel !== label ? (
          <span className="block" dir={textDirection(environmentLabel)}>
            {environmentLabel}
          </span>
        ) : null}
        {branchLabel && branchLabel !== label ? (
          <span className="flex min-w-0 items-center gap-1">
            <BranchIcon className={COMMAND_PALETTE_META_ICON_CLASS} aria-hidden />
            <MiddleTruncate value={branchLabel} />
          </span>
        ) : null}
        {providerName && providerName !== label ? (
          <span className="flex min-w-0 items-center gap-1">
            {props.driverKind ? (
              <ProviderInstanceIcon
                driverKind={props.driverKind}
                displayName={providerName}
                acpRegistryAgentId={props.acpRegistryAgentId}
                acpRegistryIconUrl={props.acpRegistryIconUrl}
                iconClassName="size-3 shrink-0 opacity-70"
              />
            ) : null}
            <span className="truncate">{providerName}</span>
          </span>
        ) : null}
        {props.isCurrent ? <span className="block">{gt`Current thread`}</span> : null}
      </TooltipPopup>
    </Tooltip>
  );
}
