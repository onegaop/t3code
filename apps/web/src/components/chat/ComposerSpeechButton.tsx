import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { useNavigate } from "@tanstack/react-router";
import { speechModelDownloadPercent } from "@t3tools/shared/speech";
import { mSource, msg, useGT, useMessages } from "gt-react";
import { CircleAlertIcon, MicIcon, XIcon } from "lucide-react";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

import {
  COMPOSER_PILL_SLOT_BUTTON_ACTIVE_CLASS_NAME,
  COMPOSER_PILL_SLOT_BUTTON_CLASS_NAME,
  COMPOSER_PILL_SLOT_BUTTON_UNAVAILABLE_CLASS_NAME,
} from "./ComposerPrimaryActions";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { VoiceInputErrorPill } from "./VoiceInputErrorPill";
import { VoiceLevelLine } from "./VoiceLevelLine";
import { VoiceInputPill } from "./VoiceInputPill";
import type { MessageResolver } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import {
  IDLE_VOICE_STATE,
  SILENT_LEVEL_HISTORY,
  useRetainedVoiceInputSession,
  useVoiceInputSessionSnapshot,
} from "~/speech/voiceInputSession";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type DownloadProgress = { downloaded: number; total: number } | null;

const keepFocus = (event: PointerEvent) => event.preventDefault();

/** One short status line per phase; also mirrored into the preview annotation editor. */
export function resolveSpeechPresentation(
  state: VoiceInputState,
  progress: DownloadProgress,
  resolve: MessageResolver = mSource,
): { status: string | null; active: boolean } {
  switch (state.phase) {
    case "idle":
      return { status: null, active: false };
    case "error":
      return { status: state.error ?? resolve(msg`Voice input failed`), active: false };
    case "preparing":
      return {
        status: progress
          ? resolve(
              msg`Downloading model ${{
                percent: speechModelDownloadPercent(
                  progress.downloaded,
                  Math.max(1, progress.total),
                ),
              }}%`,
            )
          : resolve(msg`Starting…`),
        active: true,
      };
    case "recording":
      return {
        status: resolve(msg({ context: "voice input status" })`Recording`),
        active: true,
      };
    case "transcribing":
      return { status: resolve(msg`Transcribing…`), active: true };
    case "post-processing":
      return { status: resolve(msg`Cleaning up…`), active: true };
  }
}

// Each bar reads the level a sample apart, so the three never move in lockstep, and the
// middle bar reaches highest so loud speech reads as a wave rather than a flat block.
const SPEECH_BAR_SAMPLE_OFFSETS = [1, 0, 2] as const;
const SPEECH_BAR_GAINS = [0.7, 1, 0.85] as const;
const SPEECH_BAR_RESTING_SCALE = 0.25;
const SPEECH_BAR_STATIC_SCALE = 0.6;

/** The mic glyph while recording: three bars whose heights follow the microphone level. */
function ComposerSpeechBars(props: { level: number; inPill: boolean }) {
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const barsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const historyRef = useRef([0, 0, 0]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes microphone levels to the bar transforms; mounted only while recording
  useEffect(() => {
    const history = historyRef.current;
    history.copyWithin(0, 1);
    history[2] = props.level;
    barsRef.current.forEach((bar, index) => {
      if (!bar) return;
      const value = Math.min(1, history[2 - SPEECH_BAR_SAMPLE_OFFSETS[index]!] ?? 0);
      // The curve spreads the loud end, where speech levels bunch up.
      const scale = prefersReducedMotion
        ? SPEECH_BAR_STATIC_SCALE
        : SPEECH_BAR_RESTING_SCALE +
          (1 - SPEECH_BAR_RESTING_SCALE) * value ** 1.5 * SPEECH_BAR_GAINS[index]!;
      bar.style.transform = `scaleY(${scale})`;
    });
  }, [prefersReducedMotion, props.level]);

  return (
    <span
      aria-hidden
      className={cn(
        "flex items-center justify-center gap-0.5 text-foreground",
        props.inPill ? "size-3.5" : "size-4",
      )}
    >
      {SPEECH_BAR_SAMPLE_OFFSETS.map((offset, index) => (
        <span
          key={offset}
          ref={(bar) => {
            barsRef.current[index] = bar;
          }}
          className="h-full w-0.5 origin-center rounded-full bg-current transition-transform duration-100 ease-out motion-reduce:transition-none"
          style={{
            transform: `scaleY(${prefersReducedMotion ? SPEECH_BAR_STATIC_SCALE : SPEECH_BAR_RESTING_SCALE})`,
          }}
        />
      ))}
    </span>
  );
}

function useRecordingElapsed(startedAt: number | null | undefined) {
  const [elapsed, setElapsed] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The clock updates only during a live recording.
  useEffect(() => {
    if (startedAt == null) return;
    const update = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1_000)));
    update();
    const timer = window.setInterval(update, 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return startedAt == null
    ? null
    : `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
}

/**
 * The one dictation control. Its own glyph and tone show the phase: mic, spinner, level bars,
 * or an alert. Clicking it starts, finishes, skips cleanup or retries; Esc and its context menu
 * cancel or dismiss. In the send pill it is one 32px slot; elsewhere a quiet icon button.
 */
export function ComposerSpeechButton(props: {
  inPill?: boolean;
  rawAudio?: boolean;
  state: VoiceInputState;
  shortcutLabel?: string | null;
  disabled?: boolean;
  recordingStartedAt?: number | null | undefined;
  /** Compact matches the `xs` buttons beside text-field editors. */
  size?: "default" | "compact";
  /** Set when voice input cannot start here yet: the mic shows dimmed and the tooltip says why. */
  unavailableReason?: string | null | undefined;
  dictation: { level: number; onStop(): void; onCancel(): void; onSkipPostProcessing(): void };
  onPrewarm?: (() => void) | undefined;
  onStart(): void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const inPill = props.inPill ?? false;
  const { state, dictation } = props;
  const { phase } = state;

  const unavailable = phase === "idle" ? (props.unavailableReason ?? null) : null;
  const isError = phase === "error";
  const isRecording = phase === "recording";
  const elapsed = useRecordingElapsed(isRecording ? props.recordingStartedAt : null);
  const isBusy = phase === "preparing" || phase === "transcribing";
  const isActive = phase !== "idle" && !isError;
  const openSettings = isError && state.errorAction === "settings";
  const errorMessage = state.error ?? gt`Voice input failed`;

  const label = isRecording
    ? gt`Finish voice input`
    : phase === "preparing"
      ? gt`Preparing voice input`
      : phase === "transcribing"
        ? props.rawAudio
          ? gt`Saving…`
          : gt`Transcribing`
        : phase === "post-processing"
          ? gt`Skip post-processing`
          : openSettings
            ? gt`Open voice settings`
            : isError
              ? state.errorCode === "transcription-failed"
                ? gt`Retry transcription`
                : gt`Record again`
              : props.rawAudio
                ? gt`Record audio`
                : gt`Start voice input`;
  const showsShortcut = (phase === "idle" || isRecording) && !unavailable;
  const cancelLabel = isError ? gt`Dismiss voice input error` : gt`Cancel voice input`;

  const glyph = isRecording ? (
    <ComposerSpeechBars level={dictation.level} inPill={inPill} />
  ) : isError ? (
    <CircleAlertIcon
      aria-hidden
      className={cn("text-destructive-foreground", inPill ? "size-3.5" : "size-4")}
    />
  ) : phase === "idle" ? (
    <MicIcon aria-hidden className={cn("text-composer-icon", inPill && "size-3.5")} />
  ) : (
    // The spinner draws in currentColor, so the wrapper gives it the mic glyph's colour.
    <span aria-hidden className="flex text-composer-icon">
      <Spinner size={inPill ? "sm" : "md"} />
    </span>
  );
  const accessibilityProps = unavailable
    ? ({ "aria-disabled": true, "aria-label": unavailable } as const)
    : isBusy
      ? ({ "aria-disabled": true, "aria-label": label } as const)
      : { "aria-label": label };
  const onClick = () => {
    if (isRecording) dictation.onStop();
    else if (phase === "post-processing") dictation.onSkipPostProcessing();
    else if (openSettings) {
      dictation.onCancel();
      void navigate({ to: "/settings/voice" });
    } else if ((phase === "idle" || isError) && !props.disabled && !unavailable) props.onStart();
  };
  // Right-click or long-press reaches cancel without a second button in the pill.
  const onContextMenu = async (event: MouseEvent) => {
    if (phase === "idle") return;
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const clicked = await api.contextMenu.show(
      [
        ...(isRecording ? ([{ id: "finish", label: gt`Finish voice input` }] as const) : []),
        { id: "cancel", label: cancelLabel },
      ] as const,
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (clicked === "finish") dictation.onStop();
    else if (clicked === "cancel") dictation.onCancel();
  };
  const disabled = (phase === "idle" || isError) && props.disabled;
  // Focus on the mic itself keeps Esc meaningful wherever it sits, even without a window shortcut.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || phase === "idle") return;
    event.preventDefault();
    event.stopPropagation();
    dictation.onCancel();
  };

  return (
    <>
      <SharedTooltipTrigger
        render={
          inPill ? (
            <button
              type="button"
              {...accessibilityProps}
              aria-pressed={isActive}
              data-voice-phase={phase}
              disabled={disabled}
              onPointerDown={keepFocus}
              onPointerEnter={phase === "idle" && !unavailable ? props.onPrewarm : undefined}
              onFocus={phase === "idle" && !unavailable ? props.onPrewarm : undefined}
              onClick={onClick}
              onContextMenu={(event) => void onContextMenu(event)}
              onKeyDown={onKeyDown}
              className={
                unavailable
                  ? COMPOSER_PILL_SLOT_BUTTON_UNAVAILABLE_CLASS_NAME
                  : isActive
                    ? COMPOSER_PILL_SLOT_BUTTON_ACTIVE_CLASS_NAME
                    : COMPOSER_PILL_SLOT_BUTTON_CLASS_NAME
              }
            />
          ) : (
            <Button
              type="button"
              size={props.size === "compact" ? "icon-xs" : "icon-sm"}
              variant={isActive ? "secondary" : "ghost"}
              {...accessibilityProps}
              aria-pressed={isActive}
              data-voice-phase={phase}
              disabled={disabled}
              onPointerDown={keepFocus}
              onPointerEnter={phase === "idle" && !unavailable ? props.onPrewarm : undefined}
              onFocus={phase === "idle" && !unavailable ? props.onPrewarm : undefined}
              onClick={onClick}
              onContextMenu={(event) => void onContextMenu(event)}
              onKeyDown={onKeyDown}
              className="shrink-0"
            />
          )
        }
        label={
          <>
            {isError ? <div>{errorMessage}</div> : null}
            {elapsed === null ? null : <div>{gt`Recording ${{ elapsed }}`}</div>}
            <div>
              {unavailable ?? label}
              {showsShortcut && props.shortcutLabel ? ` (${props.shortcutLabel})` : ""}
            </div>
            {phase !== "idle" ? (
              <div>{isError ? gt`Dismiss (${{ shortcut: "Esc" }})` : `${cancelLabel} (Esc)`}</div>
            ) : null}
          </>
        }
      >
        {glyph}
      </SharedTooltipTrigger>
      {/* The button's name says what a click does; this says what is happening. */}
      <span role="status" className="sr-only">
        {isError
          ? errorMessage
          : isBusy || phase === "post-processing"
            ? resolveSpeechPresentation(state, null, messages).status
            : ""}
      </span>
    </>
  );
}

/** The recording-stop square, the same shape as the composer's Interrupt glyph. */
export function StopGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="currentColor"
      aria-hidden="true"
      className="size-3 text-destructive"
    >
      <rect x="2" y="2" width="8" height="8" rx="1.5" />
    </svg>
  );
}

type SpeechControlsProps = {
  unavailableReason?: string | null | undefined;
  state: VoiceInputState;
  rawAudio?: boolean | undefined;
  shortcutLabel?: string | null | undefined;
  disabled?: boolean | undefined;
  /** Compact matches the `xs` buttons beside text-field editors. */
  size?: "default" | "compact" | undefined;
  /**
   * Errors, a model download and transcript cleanup report in `ComposerSpeechNotice`, floating
   * beside this control, so the control keeps one size in every state.
   */
  floatingStatus?: boolean | undefined;
  /** A first-use model download in progress: the mic waits as a spinner until it ends. */
  download?: DownloadProgress | undefined;
  onStart(): void;
  onStop(): void;
  /** Called when the pointer or focus reaches the idle mic, so the model loads before a press. */
  onPrewarm?: (() => void) | undefined;
};

/**
 * The one dictation control: a mic that becomes Stop while it records and a spinner while
 * dictation starts or the transcript is on its way. It never moves or grows.
 */
/** True inside the composer's filled pill, where the pill's own color and fill replace a button's. */
export const ComposerFilledPillContext = createContext(false);

function ComposerSpeechToggle(props: SpeechControlsProps & { onCancel(): void }) {
  const inFilledPill = use(ComposerFilledPillContext);
  const gt = useGT();
  const m = useMessages();
  const { phase } = props.state;
  if (phase === "error" && !props.floatingStatus) return null;
  const download = props.rawAudio ? null : (props.download ?? null);
  const recording = phase === "recording";
  // With its notice floating, a failed dictation leaves the mic ready to record again.
  const idle = (phase === "idle" || phase === "error") && download === null;
  // A failed transcription keeps its audio, so the next press retries it instead of recording.
  const retries =
    !props.rawAudio && phase === "error" && props.state.errorCode === "transcription-failed";
  const label = idle
    ? retries
      ? gt`Retry transcription`
      : props.rawAudio
        ? gt`Record audio`
        : gt`Start voice input`
    : recording
      ? gt`Stop voice input`
      : phase === "transcribing" && props.rawAudio
        ? gt`Saving…`
        : (resolveSpeechPresentation(
            download ? { ...props.state, phase: "preparing" } : props.state,
            download,
            m,
          ).status ?? "");
  const unavailable = idle ? props.unavailableReason : null;
  const showsShortcut = (idle || recording) && props.shortcutLabel;
  const onClick = () => {
    if (recording) props.onStop();
    else if (idle && !props.disabled && !unavailable) props.onStart();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !recording) return;
    event.preventDefault();
    event.stopPropagation();
    props.onCancel();
  };

  return (
    <SharedTooltipTrigger
      render={
        inFilledPill ? (
          <Button
            variant="ghost"
            size="icon-sm-pill"
            type="button"
            aria-label={label}
            aria-busy={!idle && !recording ? true : undefined}
            aria-disabled={unavailable || (!idle && !recording) ? true : undefined}
            disabled={idle && props.disabled}
            onPointerDown={keepFocus}
            onPointerEnter={idle && !unavailable ? props.onPrewarm : undefined}
            onFocus={idle && !unavailable ? props.onPrewarm : undefined}
            onClick={onClick}
            onKeyDown={onKeyDown}
            className="size-9 shrink-0 sm:size-8"
          />
        ) : (
          <Button
            type="button"
            size={props.size === "compact" ? "icon-xs" : "icon-sm"}
            variant="ghost"
            aria-label={label}
            aria-busy={!idle && !recording ? true : undefined}
            aria-disabled={unavailable || (!idle && !recording) ? true : undefined}
            disabled={idle && props.disabled}
            onPointerDown={keepFocus}
            onPointerEnter={idle && !unavailable ? props.onPrewarm : undefined}
            onFocus={idle && !unavailable ? props.onPrewarm : undefined}
            onClick={onClick}
            onKeyDown={onKeyDown}
            className="shrink-0"
          />
        )
      }
      label={
        <>
          <div>
            {unavailable ?? label}
            {showsShortcut ? ` (${props.shortcutLabel})` : ""}
          </div>
          {recording ? <div>{gt`Esc discards the recording`}</div> : null}
        </>
      }
    >
      {idle ? <MicIcon /> : recording ? <StopGlyph /> : <Spinner aria-hidden size="sm" />}
    </SharedTooltipTrigger>
  );
}

/** Every dictation state for one editor: the mic, its error, and Skip while a transcript is cleaned up. */
export function ComposerSpeechControls(
  props: SpeechControlsProps & { onCancel(): void; onSkipPostProcessing(): void },
) {
  const gt = useGT();
  const inFilledPill = use(ComposerFilledPillContext);
  // With a floating status, ComposerSpeechNotice shows (and clears) the note instead.
  const heardNothing = useQuietNoSpeech(
    props.floatingStatus ? IDLE_VOICE_STATE : props.state,
    props.onCancel,
  );
  if (props.floatingStatus) return <ComposerSpeechToggle {...props} />;
  if (heardNothing) {
    return (
      <VoiceInputPill size={props.size}>
        <span role="status" className="px-3 text-body text-muted-foreground">
          {gt`No speech heard`}
        </span>
      </VoiceInputPill>
    );
  }
  if (props.state.phase === "error") {
    return (
      <VoiceInputErrorPill
        size={props.size}
        error={props.state.error}
        errorAction={props.state.errorAction}
        errorCode={props.state.errorCode}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    );
  }
  return (
    <>
      {props.state.phase !== "post-processing" ? null : inFilledPill ? (
        <Button
          variant="ghost"
          size="sm-pill"
          type="button"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="h-9 shrink-0 sm:h-8"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      ) : (
        <Button
          type="button"
          size={props.size === "compact" ? "xs-pill" : "sm-pill"}
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      )}
      <ComposerSpeechToggle {...props} />
    </>
  );
}

/** A first-use model download, reported where the mic sits until dictation can start. */
function ComposerSpeechDownload(props: {
  progress: NonNullable<DownloadProgress>;
  onCancel(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { status } = resolveSpeechPresentation(
    { phase: "preparing", error: null, errorAction: null },
    props.progress,
    m,
  );
  return (
    <VoiceInputPill>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm-pill"
            variant="ghost"
            aria-label={gt`Cancel download`}
            onPointerDown={keepFocus}
            onClick={props.onCancel}
            className="shrink-0"
          />
        }
        label={gt`Cancel download`}
      >
        <XIcon />
      </SharedTooltipTrigger>
      <div role="status" className="flex min-w-0 items-center gap-2 pe-2.5">
        <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
        <span className="min-w-0 truncate text-body text-muted-foreground">{status}</span>
      </div>
    </VoiceInputPill>
  );
}

/** Subscribe here so microphone levels never re-render the editor. */
export function ComposerDictationLevel(props: {
  ownerKey: string;
  live: boolean;
  /** `row` fills an empty draft; `pill` is the short meter that floats above the editor. `compact` shares the controls row. */
  size?: "row" | "pill" | "compact";
}) {
  const { session } = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  const { target } = useVoiceInputSessionSnapshot(session);
  const owns = session !== null && target?.ownerKey === props.ownerKey;
  // After Stop the bars hold their last shape, dimmed, until the transcript takes their place.
  return (
    <VoiceLevelLine
      subscribe={owns ? session.subscribeLevel : undefined}
      history={session?.getLevelHistory() ?? SILENT_LEVEL_HISTORY}
      fadeEdges
      className={cn(
        "text-foreground",
        props.size === "pill"
          ? "h-5 w-40 shrink-0"
          : props.size === "compact"
            ? "h-5 min-w-6 flex-1"
            : "h-8 w-full",
        !props.live && "opacity-50",
      )}
    />
  );
}

export function ComposerDictationLevelPill(props: { ownerKey: string; live: boolean }) {
  return (
    // The capsule is translucent; this backs it so the conversation under it does not show through.
    <div className="rounded-full surface-floating">
      <VoiceInputPill>
        <span className="flex items-center px-3">
          <ComposerDictationLevel size="pill" ownerKey={props.ownerKey} live={props.live} />
        </span>
      </VoiceInputPill>
    </div>
  );
}

/**
 * Silence is not a failure: its note is quiet and clears itself. True while `state` is that note,
 * which `onDismiss` ends after a moment.
 */
export function useQuietNoSpeech(state: VoiceInputState, onDismiss: () => void): boolean {
  const heardNothing = state.phase === "error" && state.errorCode === "no-speech";
  const dismiss = useEffectEvent(onDismiss);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer clears the "no speech" note
  useEffect(() => {
    if (!heardNothing) return;
    const timer = window.setTimeout(dismiss, 2_500);
    return () => window.clearTimeout(timer);
  }, [heardNothing]);
  return heardNothing;
}

/**
 * What dictation has to say while its control stays put: a failure and how to recover, a model
 * download with its cancel, or transcript cleanup with Skip. Null when there is nothing to say.
 */
export function ComposerSpeechNotice(props: {
  state: VoiceInputState;
  download: DownloadProgress;
  disabled?: boolean;
  onStart(): void;
  onCancel(): void;
  onCancelDownload(): void;
  onSkipPostProcessing(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { phase } = props.state;
  const heardNothing = useQuietNoSpeech(props.state, props.onCancel);

  const content =
    phase === "idle" && props.download ? (
      <ComposerSpeechDownload progress={props.download} onCancel={props.onCancelDownload} />
    ) : heardNothing ? (
      <VoiceInputPill>
        <span role="status" className="px-3 text-body text-muted-foreground">
          {gt`No speech heard`}
        </span>
      </VoiceInputPill>
    ) : phase === "error" ? (
      <VoiceInputErrorPill
        error={props.state.error}
        errorAction={props.state.errorAction}
        errorCode={props.state.errorCode}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    ) : phase === "post-processing" ? (
      <VoiceInputPill>
        <div role="status" className="flex min-w-0 items-center gap-2 ps-3">
          <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
          <span className="min-w-0 truncate text-body text-muted-foreground">
            {resolveSpeechPresentation(props.state, null, m).status}
          </span>
        </div>
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      </VoiceInputPill>
    ) : null;
  // The capsules are translucent; this backs them so text under the notice does not show through.
  return content ? <div className="rounded-full surface-popover ">{content}</div> : null;
}
