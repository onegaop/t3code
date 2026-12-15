import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { useAtomCommand } from "~/state/use-atom-command";
import type { EnvironmentId, PullRequestDetailView, PullRequestRef } from "@t3tools/contracts";
import { getMessages, msg, select, T, useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { pullRequestEnvironment } from "~/state/pullRequests";

import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useWorkItemCommentForm, WorkItemCommentForm } from "../workItem/WorkItemCommentForm";
import { PullRequestGlyph } from "./pullRequestIcons";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";
import { pullRequestReviewKey, usePullRequestReviewStore } from "./pullRequestReviewStore";
import { useInlineActionConfirm } from "./useInlineActionConfirm";

import { changeRequestTermKind } from "./changeRequestTerm";

/** A fresh object each time, so quoting the same comment twice still lands. */
export type PullRequestQuoteRequest = { readonly text: string };

export function PullRequestCommentForm({
  environmentId,
  active,
  reference,
  detail,
  actionPending,
  textareaRef,
  quoteRequest,
  onCommentAction,
  onCommented,
  onClose,
  onQuoted,
}: {
  environmentId: EnvironmentId;
  /** False while the form stays mounted but hidden; dictation is cancelled then. */
  active: boolean;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  actionPending: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  quoteRequest?: PullRequestQuoteRequest | undefined;
  onCommentAction: (
    body: string,
    action: "close" | "reopen",
  ) => Promise<{ readonly commentPosted: boolean }>;
  onCommented: () => void;
  onClose: () => void;
  /** A quote deferred past a successful post lands after `onClose`, so the form asks to be shown again. */
  onQuoted: () => void;
}) {
  const gt = useGT();
  const reviewKey = pullRequestReviewKey(reference);
  const body = usePullRequestReviewStore((store) => store.commentBodies[reviewKey] ?? "");
  const setCommentBody = usePullRequestReviewStore((store) => store.setCommentBody);
  const clearCommentBody = usePullRequestReviewStore((store) => store.clearCommentBody);
  const postComment = useAtomCommand(pullRequestEnvironment.comment, {
    reportFailure: false,
  });
  const inlineConfirm = useInlineActionConfirm(reviewKey);
  const followUpAction =
    detail.state === "open" &&
    detail.capabilities.actions.includes("close") &&
    detail.viewerPermissions.actions.includes("close")
      ? ("close" as const)
      : detail.state === "closed" &&
          detail.capabilities.actions.includes("reopen") &&
          detail.viewerPermissions.actions.includes("reopen")
        ? ("reopen" as const)
        : null;

  const submit = async (
    action: "comment" | "close" | "reopen",
    text: string,
    draftText: string,
  ) => {
    if (action !== "comment") {
      const result = await onCommentAction(text, action);
      if (result.commentPosted) {
        clearCommentBody(reviewKey, draftText);
        onClose();
      }
      return result.commentPosted;
    }
    const result = await postComment({ environmentId, input: { ...reference, body: text } });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: (await getMessages())(msg("Could not post the comment")),
      });
      return false;
    }
    clearCommentBody(reviewKey, draftText);
    onClose();
    onCommented();
    return true;
  };

  const form = useWorkItemCommentForm<"close" | "reopen">({
    environmentId,
    projectId: reference.projectId,
    ownerKey: JSON.stringify(["pr-comment", environmentId, reference]),
    active,
    textareaRef,
    locked: actionPending,
    controlledDraft: { body, setBody: (next) => setCommentBody(reviewKey, next) },
    onSubmit: submit,
  });

  const [answeredQuoteRequest, setAnsweredQuoteRequest] = useState(quoteRequest);
  const [pendingQuotes, setPendingQuotes] = useState<ReadonlyArray<string>>([]);
  const [readyQuotes, setReadyQuotes] = useState<ReadonlyArray<string>>([]);
  const appliedQuote = useRef<{
    batch: ReadonlyArray<string>;
    body: string;
    caretMoved: boolean;
  } | null>(null);
  if (quoteRequest !== answeredQuoteRequest) {
    setAnsweredQuoteRequest(quoteRequest);
    if (quoteRequest) setPendingQuotes((quotes) => [...quotes, quoteRequest.text]);
  } else if (!form.locked && pendingQuotes.length > 0) {
    setReadyQuotes(pendingQuotes);
    setPendingQuotes([]);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a successful post clears its draft; quotes enter the external store once posting settles
  useLayoutEffect(() => {
    if (readyQuotes.length === 0 || appliedQuote.current?.batch === readyQuotes) return;
    const current = usePullRequestReviewStore.getState().commentBodies[reviewKey] ?? "";
    const next = [current.trimEnd(), ...readyQuotes].filter((part) => part.length > 0).join("\n\n");
    appliedQuote.current = { batch: readyQuotes, body: next, caretMoved: false };
    setCommentBody(reviewKey, next);
  }, [readyQuotes, reviewKey, setCommentBody]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals the composer and moves the DOM caret after the new text has rendered
  useEffect(() => {
    const textarea = textareaRef.current;
    const applied = appliedQuote.current;
    if (
      !textarea ||
      !applied ||
      applied.batch !== readyQuotes ||
      applied.caretMoved ||
      body !== applied.body
    )
      return;
    applied.caretMoved = true;
    onQuoted();
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    textarea.scrollTop = textarea.scrollHeight;
  }, [body, readyQuotes, textareaRef, onQuoted]);

  return (
    <WorkItemCommentForm
      form={form}
      textareaRef={textareaRef}
      completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
      label={gt`Comment on this ${select(
        { term: changeRequestTermKind(sourceControlClients.get(detail.provider).changeRequest) },
        { mr: "merge request", cr: "change request", other: "pull request" },
      )}`}
      placeholder={gt`Leave a comment`}
    >
      {followUpAction === null ? null : (
        <Button
          size="xs"
          variant={followUpAction === "close" ? "destructive-outline" : "secondary"}
          disabled={form.submitDisabled}
          {...(followUpAction === "close"
            ? inlineConfirm.props("close", () => form.submit("close"))
            : { onClick: () => form.submit("reopen") })}
        >
          {followUpAction === "close" ? (
            <PullRequestGlyph.closed className="size-3.5" />
          ) : (
            <PullRequestGlyph.reopen className="size-3.5" />
          )}
          {followUpAction === "close" ? (
            // The longest label holds the width, so the confirming click lands on the button.
            <span className="inline-grid">
              <span aria-hidden className="invisible col-start-1 row-start-1">
                <T>Close with comment</T>
              </span>
              <span className="col-start-1 row-start-1">
                {form.submitting === "close"
                  ? gt`Closing...`
                  : inlineConfirm.isArmed("close")
                    ? gt`Confirm close?`
                    : gt`Close with comment`}
              </span>
            </span>
          ) : form.submitting === "reopen" ? (
            gt`Reopening...`
          ) : (
            gt`Reopen with comment`
          )}
        </Button>
      )}
    </WorkItemCommentForm>
  );
}
