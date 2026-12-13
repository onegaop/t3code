import "~/index.css";
import { EnvironmentId, ProjectId, PullRequestOperationError } from "@t3tools/contracts";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { render } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { PullRequestActionsMenu } from "./PullRequestActionsMenu";

const reference = { projectId: ProjectId.make("project"), repository: "owner/repo", number: 7 };
const environmentId = EnvironmentId.make("environment");

// Tests restamp the detail on each reading; the menu takes that stamp beside it.
type Detail = Parameters<typeof PullRequestActionsMenu>[0]["detail"] & { observedAt?: number };

const openDetail: Detail = {
  repository: reference.repository,
  author: { login: "author", name: null, avatarUrl: null },
  url: "https://github.com/owner/repo/pull/7",
  state: "open",
  isDraft: false,
  headBranch: "feature",
  maintainerCanModify: true,
  observedAt: 1,
  capabilities: {
    diff: true,
    comment: true,
    actions: [],
    mergeMethods: [],
    search: true,
    review: { inlineComment: true, reply: true, resolve: true, verdicts: [] },
    reviewers: { request: true, listCandidates: true },
    edit: { changeRequest: true, comment: true, maintainerEdits: true },
  },
  viewerPermissions: {
    actions: [],
    comment: true,
    resolve: true,
    verdicts: [],
    requestReviewers: true,
    maintainerEdits: true,
  },
};

function setup() {
  return (detail: Detail = openDetail) => (
    <PullRequestActionsMenu
      environmentId={environmentId}
      reference={reference}
      pullRequestKey="owner/repo/7"
      detail={detail}
      observedAt={detail.observedAt}
      terminology={sourceControlClients.get("github").changeRequest}
      threadRef={null}
      linkThreadRef={null}
      onThreadPickerOpenChange={() => {}}
      refreshing={false}
      refreshFromHost={async () => {}}
      timelineOrder={null}
      onToggleTimelineOrder={() => {}}
      handoff={null}
      attachesToComposer={false}
      askAboutPullRequest={() => {}}
      explainPullRequest={() => {}}
      canFixFindings={false}
      startFixFindings={() => {}}
      handoffLabels={{ fixFindings: "Fix review findings" }}
      canWriteGuide={false}
      guideRunning={false}
      guideWritten={false}
      writeGuide={() => {}}
      pickableEnvironments={[]}
      actingEnvironmentId={environmentId}
      onActingEnvironmentChange={() => {}}
      can={() => false}
      autoMergeArmed={false}
      showsDraftToggle={false}
      showsMergeNow={false}
      showsAutoMerge={false}
      showsMergeMethods={false}
      allowedMergeMethods={[]}
      selectedMergeMethod="squash"
      onSelectMergeMethod={() => {}}
      showsDeleteBranch={false}
      environmentConnected={true}
      canWriteSourceControl={true}
      onMaintainerEditsSaved={() => {}}
      confirmDeleteBranch={async () => {}}
      pendingAction={null}
      perform={async () => true}
      openOnHostText="Open on GitHub"
      copyReference={() => {}}
      inlineConfirm={{
        isArmed: () => false,
        props: () => ({ ref: undefined, onClick: () => {}, onBlur: () => {} }),
      }}
      showCheckout={false}
      checkoutMenuItems={null}
      onEditTitle={() => {}}
      repositoryUrl={null}
      checkoutCommand={null}
    />
  );
}

it("saves maintainer edits, locks while saving, and restores the saved value when a save fails", async () => {
  using update = vi.spyOn(pullRequestEnvironment.update, "run").mockReturnValue(Effect.void);
  using notify = vi.spyOn(toastManager, "add");
  const control = setup();
  await using screen = await render(control());
  await screen.getByRole("button", { name: "More pull request actions" }).click();
  const checkbox = page.getByRole("menuitemcheckbox", { name: "Allow edits from maintainers" });
  await expect.element(checkbox).toBeChecked();
  await checkbox.click();
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();
  expect(update).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    environmentId,
    input: { ...reference, maintainerCanModify: false },
  });

  const refusal = new PullRequestOperationError({
    operation: "update",
    detail: "Resource not accessible by integration",
  });
  let settle!: () => void;
  update.mockReturnValueOnce(
    Effect.callback<void, PullRequestOperationError>((resume) => {
      settle = () => resume(Effect.fail(refusal));
    }),
  );
  await checkbox.click();
  await expect.element(checkbox).toBeChecked();
  await expect.element(checkbox).toBeDisabled();
  await expect.element(page.getByRole("status")).toHaveTextContent("Saving…");
  settle();
  await expect.element(checkbox).not.toBeChecked();
  expect(notify).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: "error",
      title: "Could not save maintainer access",
      description: expect.stringContaining("Resource not accessible by integration"),
    }),
  );
});

it("keeps a saved choice through a stale refresh, then follows the host", async () => {
  const control = setup();
  await using screen = await render(control());
  await screen.getByRole("button", { name: "More pull request actions" }).click();
  const checkbox = page.getByRole("menuitemcheckbox", { name: "Allow edits from maintainers" });
  let settle!: () => void;
  using _update = vi.spyOn(pullRequestEnvironment.update, "run").mockReturnValueOnce(
    Effect.callback<void>((resume) => {
      settle = () => resume(Effect.void);
    }),
  );
  await checkbox.click();
  await screen.rerender(control({ ...openDetail, observedAt: 2 }));
  settle();
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();
  await screen.rerender(control({ ...openDetail, observedAt: 2 }));
  await expect.element(checkbox).not.toBeChecked();
  await screen.rerender(control({ ...openDetail, maintainerCanModify: false, observedAt: 3 }));
  await expect.element(checkbox).not.toBeChecked();
  await screen.rerender(control({ ...openDetail, maintainerCanModify: true, observedAt: 4 }));
  await expect.element(checkbox).toBeChecked();
});

it("follows the host's first reading after a save, even when it matches the old value", async () => {
  using _update = vi.spyOn(pullRequestEnvironment.update, "run").mockReturnValue(Effect.void);
  const control = setup();
  await using screen = await render(control());
  await screen.getByRole("button", { name: "More pull request actions" }).click();
  const checkbox = page.getByRole("menuitemcheckbox", { name: "Allow edits from maintainers" });
  await checkbox.click();
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();
  await expect.element(checkbox).not.toBeChecked();
  await screen.rerender(control({ ...openDetail, observedAt: 2 }));
  await expect.element(checkbox).toBeChecked();
});

it.each<[string, Detail]>([
  ["closed", { ...openDetail, state: "closed" }],
  [
    "not authored by the viewer",
    {
      ...openDetail,
      viewerPermissions: { ...openDetail.viewerPermissions, maintainerEdits: false },
    },
  ],
  [
    "on a host without maintainer edits",
    {
      ...openDetail,
      capabilities: { ...openDetail.capabilities, edit: { changeRequest: true, comment: true } },
    },
  ],
])("hides maintainer edits on a pull request that is %s", async (_, detail) => {
  const control = setup();
  await using screen = await render(control(detail));
  await screen.getByRole("button", { name: "More pull request actions" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Open on GitHub" })).toBeVisible();
  expect(document.querySelector('[role="menuitemcheckbox"]')).toBeNull();
});
