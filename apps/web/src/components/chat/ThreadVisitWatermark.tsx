import { useLayoutPane } from "../../layout/layoutPaneContext";
import { useAtomMount } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { createThreadVisitTracker } from "@t3tools/client-runtime/state/thread-visits";
import { type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../../connection/catalog";
import { useThreadHtmlPreviewTheme } from "../../hooks/useHtmlRenderTheme";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useUiStateStore } from "../../uiStateStore";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { findLayoutTab, type LayoutTab } from "../../layout/layoutModel";
import { useLayoutStore } from "../../layout/layoutStore";
import { threadOpens } from "~/state/threadOpens";

// A thread pop-out is viewed through its own window, so each window has its own tracker.
const threadVisitTrackers = new WeakMap<
  Window,
  Map<string | null, ReturnType<typeof createThreadVisitTracker>>
>();

// A scheduled wake can take effect without a newer server update, so the
// tracker is told when one does and can clear Woke at once.
const wakeAwareVisitShell = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get) => {
    const shell = get(environmentThreadShells.threadShellAtom(ref));
    if (shell === null) return null;
    const nowMs = Date.now();
    const wokeAt = threadWokeAt(shell, { now: new Date(nowMs).toISOString() });
    const wakeAtMs = shell.snoozedUntil == null ? NaN : Date.parse(shell.snoozedUntil);
    if (wokeAt === null && wakeAtMs > nowMs) {
      const timer = setTimeout(
        () => get.refreshSelf(),
        Math.min(wakeAtMs - nowMs + 50, 2_147_483_647),
      );
      get.addFinalizer(() => clearTimeout(timer));
    }
    return { ...shell, wokeAt };
  }).pipe(Atom.withLabel(`web-thread-visit-shell:${key}`));
});

function layoutTabThreadKey(tab: LayoutTab) {
  const content = tab.content;
  if (content.kind === "surface") return scopedThreadKey(content.threadRef);
  if (content.kind === "chat" && content.target.kind === "server") {
    return scopedThreadKey(content.target.threadRef);
  }
  return null;
}

function threadVisitTrackerFor(view: Window, tabId: string | null) {
  let trackers = threadVisitTrackers.get(view);
  if (!trackers) {
    trackers = new Map();
    threadVisitTrackers.set(view, trackers);
  }
  const existing = trackers.get(tabId);
  if (existing) return existing;
  const isViewed = () => {
    const activity = getDocumentActivity(view);
    return activity.visible && activity.focused;
  };
  const tracker = createThreadVisitTracker({
    threadOpens,
    dispatchedVisits: new Map(),
    threadShellAtom: (ref) => wakeAwareVisitShell(threadKey(ref)),
    sessionGenerationAtom: environmentCatalog.sessionGenerationAtom,
    visit: threadEnvironment.visit,
    markLocalVisit: (ref, visitedAt) =>
      useUiStateStore.getState().markThreadVisited(scopedThreadKey(ref), visitedAt),
    viewingAtom: Atom.make((get) => {
      get.addFinalizer(subscribeDocumentActivity(() => get.setSelf(isViewed()), view));
      return isViewed();
    }).pipe(Atom.withLabel("document-viewed")),
  });
  trackers.set(tabId, tracker);
  return tracker;
}

// The visit watermark is the one part of the chat view that follows the
// shell's updatedAt, which ticks while a run streams. The tracker subscribes to
// it outside React, so ChatView keeps reading the quiet shell.
export function ThreadVisitWatermark(props: { readonly threadRef: ScopedThreadRef }) {
  const { visible, tabId } = useLayoutPane();
  const tab = useLayoutStore(
    (state) => findLayoutTab(state.layout, (candidate) => candidate.id === tabId)?.tab ?? null,
  );
  const tabThreadKey = tab ? layoutTabThreadKey(tab) : null;
  const onScreen = useLayoutStore(
    (state) => tabThreadKey === null || state.onScreenThreadKeys.has(tabThreadKey),
  );
  const ownerWindow = useOwnerWindow();
  useAtomMount(
    threadVisitTrackerFor(ownerWindow, tabId)(visible && onScreen ? props.threadRef : null),
  );
  useThreadHtmlPreviewTheme(props.threadRef);
  return null;
}
