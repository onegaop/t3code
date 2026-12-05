import {
  NAVIGATION_ENTRY_LABELS,
  OPTIONAL_NAVIGATION_ENTRIES,
} from "@t3tools/client-runtime/navigation-entries";
import { T, useGT, useMessages } from "gt-react";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

import { ChartNoAxesColumnIcon } from "lucide-react";
import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";

const NAVIGATION_ENTRY_ICONS = {
  pullRequests: PullRequestGlyph.pullRequest,
  issues: IssueGlyph.issue,
  usage: ChartNoAxesColumnIcon,
} as const;
export function SidebarNavigationSettings() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const [hidden, setHidden] = useHiddenNavigationEntries();
  const visibleCount = OPTIONAL_NAVIGATION_ENTRIES.filter(
    (entry) => !hidden.includes(entry),
  ).length;
  return (
    <SettingsRow
      {...setting("navigation-entries")}
      devicePreference
      description={
        <T>
          Choose which links appear in the sidebar. Settings always stays visible. Saved on this
          device.
        </T>
      }
      resetAction={
        hidden.length > 0 ? (
          <SettingResetButton
            ariaLabel={gt`Show all navigation entries`}
            onClick={() => setHidden([])}
          />
        ) : null
      }
      control={
        <div
          role="group"
          aria-label={gt`Navigation entries: ${{ enabled: visibleCount }} of ${{ total: OPTIONAL_NAVIGATION_ENTRIES.length }} on`}
          className="flex w-44 flex-col gap-3"
        >
          {OPTIONAL_NAVIGATION_ENTRIES.map((entry) => {
            const Icon = NAVIGATION_ENTRY_ICONS[entry];
            const label = m(NAVIGATION_ENTRY_LABELS[entry]);
            return (
              <label key={entry} className="flex items-center justify-between gap-4 text-body">
                <span className="flex items-center gap-2">
                  <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  {label}
                </span>
                <Switch
                  aria-label={gt`Show ${{ entry: label }} in navigation`}
                  checked={!hidden.includes(entry)}
                  onCheckedChange={(checked) =>
                    setHidden((current) =>
                      checked ? current.filter((value) => value !== entry) : [...current, entry],
                    )
                  }
                />
              </label>
            );
          })}
        </div>
      }
    />
  );
}
