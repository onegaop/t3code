import { createRef } from "react";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { SpeechTextField } from "~/speech/useTextFieldSpeech";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { act, render } from "../../../test/render";
import { PullRequestReviewForm } from "./PullRequestReviewForm";
import { pullRequestReviewKey, usePullRequestReviewStore } from "./pullRequestReviewStore";

const queue = vi.fn<(submit: (text: string) => void) => void>();

function QueuedSpeechField({ children, ...props }: Parameters<typeof SpeechTextField>[0]) {
  return (
    <SpeechTextField {...props}>
      {(speech) => children({ ...speech, blocksSubmission: true, submitAfterDictation: queue })}
    </SpeechTextField>
  );
}

it("submits only the line comments still in the draft when dictation finishes", async () => {
  using submit = vi.spyOn(pullRequestEnvironment.submitReview, "run").mockReturnValue(Effect.void);
  queue.mockClear();
  const reference = { projectId: ProjectId.make("test"), repository: "test/repo", number: 1 };
  const key = pullRequestReviewKey(reference);
  const store = usePullRequestReviewStore.getState();
  store.clear(key);
  store.addComment(key, {
    id: "removed",
    body: "Do not post",
    path: "a.ts",
    position: { kind: "added", newLine: 1 },
  });
  await using screen = await render(
    <PullRequestReviewForm
      active
      environmentId={EnvironmentId.make("test")}
      reference={reference}
      headSha="reviewed-head"
      completionScope={null}
      term="pr"
      verdict="comment"
      requestChangesSummaryRequired={false}
      approvalAdvisory={false}
      SpeechField={QueuedSpeechField}
      textareaRef={createRef()}
      pending={false}
      onPendingChange={vi.fn()}
      onSubmitted={vi.fn()}
      onRefused={vi.fn()}
    />,
  );
  await screen.getByRole("button", { name: "Submit review" }).click();
  await act(() => store.clear(key));
  await act(() => queue.mock.calls[0]![0]("Dictated summary"));
  expect(submit).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      input: expect.objectContaining({
        body: "Dictated summary",
        comments: [],
        expectedHeadSha: "reviewed-head",
      }),
    }),
  );
});
