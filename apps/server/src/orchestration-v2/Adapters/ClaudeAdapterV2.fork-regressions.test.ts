import type {
  SDKControlGetContextUsageResponse,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ChatAttachmentId,
  type ChatAttachment,
  ChatFileAttachment,
  ChatImageAttachment,
  CheckpointId,
  ClaudeSettings,
  type ContextBreakdown,
  EnvironmentId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { formatClaudeResumeCompactionQuestion } from "@t3tools/shared/claudeCompaction";
import * as PortScanner from "../../preview/PortScanner.ts";
import { attachmentRelativePath } from "../../attachmentStore.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { type ClaudeModelCatalog } from "../../provider/ClaudeModelCatalog.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as ClaudeAdapterV2 from "./ClaudeAdapterV2.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
const contextUsageUnsupported = Effect.fail(
  new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
    method: "getContextUsage",
    cause: new Error("Unsupported control request subtype"),
  }),
);
const resolveTestSettings: typeof import("@anthropic-ai/claude-agent-sdk").resolveSettings =
  async () => ({ effective: {}, provenance: {}, sources: [] });
const layerAdapterTest = Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const CLAUDE_TEST_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "ultrathink" }],
} satisfies ModelSelection;
const CLAUDE_TEST_RESTART_MODEL_SELECTION = {
  ...CLAUDE_TEST_MODEL_SELECTION,
  model: "claude-haiku-4-5-20251001",
  options: [{ id: "thinking", value: false }],
} satisfies ModelSelection;
const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});
function makeClaudeTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly title?: string;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: input.title ?? "Claude attachment test",
    providerInstanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: input.providerThread.id,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}
function makeClaudeTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
  readonly attachments: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["attachments"];
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly title?: string;
  readonly messageCreatedBy?: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["createdBy"];
  readonly messageCreationSource?: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["creationSource"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
}): ProviderAdapter.ProviderAdapterV2TurnInput {
  return {
    appThread: makeClaudeTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: input.providerTurnOrdinal ?? 1,
    ...(input.nativeThreadHasTurns === undefined
      ? {}
      : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: input.messageCreatedBy ?? "user",
      creationSource: input.messageCreationSource ?? "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: input.attachments,
    },
    modelSelection: input.modelSelection ?? CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: input.runtimePolicy ?? CLAUDE_TEST_RUNTIME_POLICY,
  };
}
describe("ClaudeAdapterV2 Auto-accept edits", () => {
  it.effect("asks before a command instead of allowing it", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-accept-edits-",
      });
      let openedOptions: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions | undefined;
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        queryRunner: {
          allocateSessionId: Effect.succeed("native-thread-claude-accept-edits"),
          open: (input) =>
            Effect.sync(() => {
              openedOptions = input.options;
              return {
                messages: Stream.never,
                offer: () => Effect.void,
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                getContextUsage: contextUsageUnsupported,
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Effect.void,
              };
            }),
          forkSession: () => Effect.die("unused"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        cwd: "/workspace",
      });
      const threadId = ThreadId.make("thread-claude-accept-edits");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-accept-edits"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-accept-edits"),
          text: "Run node.",
          attachments: [],
          runtimePolicy,
        }),
      );
      assert.equal(openedOptions?.permissionMode, "acceptEdits");
      const canUseTool = openedOptions?.canUseTool;
      assert.isFunction(canUseTool);
      const requestEvent = yield* runtime.events.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
        ),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const command = { command: "node -e 'console.log(42)'" };
      const decision = yield* Effect.promise(() =>
        canUseTool!("Bash", command, {
          signal: new AbortController().signal,
          toolUseID: "tool-bash-accept-edits",
          requestId: "request-bash-accept-edits",
          description: "Check the Node runtime",
        }),
      ).pipe(Effect.forkScoped);
      const first = yield* Effect.raceFirst(
        Fiber.join(requestEvent).pipe(Effect.map((event) => ({ type: "request", event }) as const)),
        Fiber.join(decision).pipe(Effect.map((result) => ({ type: "decision", result }) as const)),
      );
      assert.equal(first.type, "request", "the command ran without asking");
      if (first.type !== "request") return;
      const event = first.event.find((event) => event.type === "runtime_request.updated");
      assert.equal(event?.runtimeRequest.kind, "command");
      const approval = first.event.findLast((event) => event.type === "turn_item.updated");
      assert.equal(
        approval?.turnItem.type === "approval_request" ? approval.turnItem.prompt : undefined,
        command.command,
      );
      yield* runtime.respondToRuntimeRequest({
        requestId: event!.runtimeRequest.id,
        decision: "accept",
      });
      assert.equal((yield* Fiber.join(decision))?.behavior, "allow");
    }).pipe(Effect.provide(layerAdapterTest)),
  );
  it.effect("keeps an MCP approval prompt on a code point boundary", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-approval-unicode-",
      });
      let openedOptions: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions | undefined;
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        queryRunner: {
          allocateSessionId: Effect.succeed("native-thread-claude-approval-unicode"),
          open: (input) =>
            Effect.sync(() => {
              openedOptions = input.options;
              return {
                messages: Stream.never,
                offer: () => Effect.void,
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                getContextUsage: contextUsageUnsupported,
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Effect.void,
              };
            }),
          forkSession: () => Effect.die("unused"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        cwd: "/workspace",
      });
      const threadId = ThreadId.make("thread-claude-approval-unicode");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-approval-unicode"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-approval-unicode"),
          text: "Run the query.",
          attachments: [],
          runtimePolicy,
        }),
      );
      const canUseTool = openedOptions?.canUseTool;
      assert.isFunction(canUseTool);
      const requestEvent = yield* runtime.events.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
        ),
        Stream.runCollect,
        Effect.forkScoped,
      );
      // With no command or path field the prompt is the serialized input cut at 397
      // code units, which lands between the rocket's two surrogates.
      const query = "x".repeat(386) + "\u{1F680}" + "y".repeat(20);
      const decision = yield* Effect.promise(() =>
        canUseTool!(
          "mcp__acme__query",
          { query },
          {
            signal: new AbortController().signal,
            toolUseID: "tool-mcp-unicode",
            requestId: "request-mcp-unicode",
          },
        ),
      ).pipe(Effect.forkScoped);
      const events = yield* Fiber.join(requestEvent);
      const approval = events.findLast(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
      );
      assert.equal(
        approval?.type === "turn_item.updated" && approval.turnItem.type === "approval_request"
          ? approval.turnItem.prompt
          : undefined,
        `mcp__acme__query: {"query":"${"x".repeat(386)}...`,
      );
      const request = events.find((event) => event.type === "runtime_request.updated");
      assert.equal(request?.runtimeRequest.kind, "command");
      yield* runtime.respondToRuntimeRequest({
        requestId: request!.runtimeRequest.id,
        decision: "accept",
      });
      assert.equal((yield* Fiber.join(decision))?.behavior, "allow");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
      Effect.scoped,
    ),
  );
});
describe("ClaudeAdapterV2 provider installation gate", () => {
  it.effect("opens each turn's Claude process inside the installation gate", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const log: Array<string> = [];
      const instanceId = ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID;
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-gate-" }),
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        installationGate: ProviderInstallationGate.ProviderInstallationGate.of({
          execute: (gatedInstanceId, effect) =>
            Effect.sync(() => log.push(`enter ${gatedInstanceId}`)).pipe(
              Effect.andThen(effect),
              Effect.ensuring(Effect.sync(() => log.push("exit"))),
            ),
          update: () => Effect.die("unused"),
        }),
        queryRunner: {
          allocateSessionId: Effect.succeed("native-thread-claude-gate"),
          open: (input) =>
            Effect.gen(function* () {
              log.push("open query");
              if (input.onStartupPhase !== undefined) yield* input.onStartupPhase("mcp");
              return {
                messages: Stream.never,
                offer: () => Effect.void,
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                getContextUsage: Effect.fail(
                  new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                    method: "getContextUsage",
                    cause: new Error("Unsupported control request subtype"),
                  }),
                ),
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Effect.void,
              } satisfies ClaudeAdapterV2.ClaudeAgentSdkQuerySession;
            }),
          forkSession: () => Effect.die("unused"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-gate-cwd-" }),
      });
      const threadId = ThreadId.make("thread-claude-gate");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-gate"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy,
      });
      assert.deepStrictEqual(log, []);
      // No CLI runs until a turn launches one, and turn start publishes this record.
      assert.equal(runtime.providerSession.startupPhase, "launch");
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-claude-gate"),
          text: "Hello",
          attachments: [],
          runtimePolicy,
        }),
      );
      assert.deepStrictEqual(log, [`enter ${instanceId}`, "open query", "exit"]);
      // Once the open's own step ends, the CLI is still launching when the turn runs.
      const startup = yield* runtime.events.pipe(
        Stream.filter(
          (event) =>
            event.type === "provider_session.updated" || event.type === "provider_turn.updated",
        ),
        Stream.take(4),
        Stream.runCollect,
      );
      assert.deepStrictEqual(
        Array.from(startup, (event) =>
          event.type === "provider_session.updated"
            ? (event.providerSession.startupPhase ?? null)
            : event.type === "provider_turn.updated"
              ? event.providerTurn.status
              : null,
        ),
        ["launch", "mcp", "launch", "running"],
      );
    }).pipe(Effect.provide(layerAdapterTest)),
  );
});
describe("ClaudeAdapterV2 user tools", () => {
  it.effect("opens the turn's query with the user's servers and skill switches", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-user-tools-",
        });
        let openedOptions: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions | undefined;
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          resolveSettings: resolveTestSettings,
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          random: yield* SecureRandom.SecureRandom,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-thread-claude-user-tools"),
            open: (input) =>
              Effect.sync(() => {
                openedOptions = input.options;
                return {
                  messages: Stream.never,
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: () => Effect.void,
                  renameSession: () => Effect.void,
                  backgroundTasks: () => Effect.succeed(false),
                  getContextUsage: contextUsageUnsupported,
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.void,
                };
              }),
            forkSession: () => Effect.die("unused"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-user-tools-turn");
        yield* mcpSessions.set({
          environmentId: EnvironmentId.make("environment-claude-user-tools"),
          threadId,
          providerSessionId: "mcp-session-claude-user-tools",
          providerInstanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer secret-claude-token",
          browserToolsAvailable: true,
          tools: {
            servers: [
              {
                name: "docs",
                transport: { type: "stdio", command: "npx", args: ["docs-mcp"], env: [] },
              },
            ],
            disabledSkills: ["grill-me"],
            fingerprint: "a",
          },
        });
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-user-tools"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-user-tools"),
            text: "Hello.",
            attachments: [],
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          }),
        );
        assert.deepInclude(openedOptions?.mcpServers ?? {}, {
          docs: { type: "stdio", command: "npx", args: ["docs-mcp"], env: {} },
        });
        const settings = openedOptions?.settings;
        assert.deepEqual(typeof settings === "object" ? settings.skillOverrides : undefined, {
          "grill-me": "off",
        });
      }).pipe(Effect.provide(layerAdapterTest)),
    ),
  );
});
describe("ClaudeAdapterV2 resume compaction", () => {
  it.effect("resolves and cancels the SDK resume dialog through structured runtime input", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-resume-",
      });
      let openedOptions: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions | undefined;
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        queryRunner: {
          allocateSessionId: Effect.succeed("native-thread-claude-resume"),
          open: (input) =>
            Effect.sync(() => {
              openedOptions = input.options;
              return {
                messages: Stream.never,
                offer: () => Effect.void,
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                getContextUsage: contextUsageUnsupported,
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Effect.void,
              };
            }),
          forkSession: () => Effect.die("unused"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-resume");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-resume"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-resume"),
          text: "continue",
          attachments: [],
        }),
      );
      const callback = openedOptions?.onUserDialog;
      assert.isFunction(callback);
      const canUseTool = openedOptions?.canUseTool;
      assert.isFunction(canUseTool);
      const shellSafetyReason =
        "Dangerous rm operation not ruled out — the shell may read this command differently than it was parsed";
      for (const [safetyIndex, { askRule, reason }] of [
        { askRule: false, reason: shellSafetyReason },
        { askRule: true, reason: shellSafetyReason },
        {
          askRule: false,
          reason:
            "Dangerous rm operation on possibly-empty variable path: $TARGET\nUse a literal absolute path instead.",
        },
        { askRule: false, reason: "This shell -c script runs rm and could not be checked" },
        { askRule: false, reason: "A permission rule denies a command in this shell -c script" },
        {
          askRule: false,
          reason:
            "Claude Code can't be sure it read this command the way the shell will, so it can't rule out a dangerous removal. Read the command, and don't go ahead if you can't tell what it does.",
        },
      ].entries()) {
        const safetyRequest = yield* runtime.events.pipe(
          Stream.filter((event) => event.type === "runtime_request.updated"),
          Stream.runHead,
          Effect.forkScoped,
        );
        const safetySignal = yield* Effect.abortSignal;
        const safetyDecision = yield* Effect.promise(() =>
          canUseTool!(
            "Bash",
            { command: "for pair in a b; do echo $pair; done" },
            {
              signal: safetySignal,
              toolUseID: `tool-shell-safety-${safetyIndex}`,
              requestId: `request-shell-safety-${safetyIndex}`,
              decisionReason: `\u001b[33m${reason}\u001b[39m`,
              suppressAlwaysAllowRule: true,
              ...(askRule
                ? {
                    matchedAskRule: {
                      source: "userSettings" as const,
                      toolName: "Bash",
                      ruleContent: "*",
                    },
                  }
                : {}),
            },
          ),
        ).pipe(Effect.forkScoped);
        const safety = yield* Effect.raceFirst(
          Fiber.join(safetyDecision).pipe(
            Effect.map((result) => ({ type: "decision", result }) as const),
          ),
          Fiber.join(safetyRequest).pipe(
            Effect.map((event) => ({ type: "approval", event }) as const),
          ),
        );
        assert.equal(safety.type, askRule ? "approval" : "decision");
        if (safety.type === "decision") {
          assert.equal(safety.result?.behavior, "deny");
          if (safety.result?.behavior === "deny") {
            assert.include(safety.result.message, reason);
            assert.notInclude(safety.result.message, "\u001b[");
          }
        } else if (
          Option.isSome(safety.event) &&
          safety.event.value.type === "runtime_request.updated"
        ) {
          yield* runtime.respondToRuntimeRequest({
            requestId: safety.event.value.runtimeRequest.id,
            decision: "decline",
          });
          assert.equal((yield* Fiber.join(safetyDecision))?.behavior, "deny");
        }
        yield* Fiber.interrupt(safetyRequest);
      }
      const longQuestion = `Choose a deployment target: ${"region ".repeat(80)}`;
      const questionRequestEvent = yield* runtime.events.pipe(
        Stream.filter((event) => event.type === "runtime_request.updated"),
        Stream.runHead,
        Effect.forkScoped,
      );
      const questionResult = yield* Effect.promise(() =>
        canUseTool!(
          "AskUserQuestion",
          {
            questions: [
              {
                header: "Target",
                question: longQuestion,
                options: [
                  { label: "Production", description: "Deploy to production." },
                  { label: "Staging", description: "Deploy to staging." },
                ],
                multiSelect: true,
              },
            ],
          },
          {
            signal: new AbortController().signal,
            toolUseID: "tool-question-full-access",
            requestId: "request-question-full-access",
          },
        ),
      ).pipe(Effect.forkScoped);
      const questionEvent = yield* Fiber.join(questionRequestEvent);
      assert.isTrue(Option.isSome(questionEvent));
      if (Option.isNone(questionEvent) || questionEvent.value.type !== "runtime_request.updated") {
        return;
      }
      yield* runtime.respondToRuntimeRequest({
        requestId: questionEvent.value.runtimeRequest.id,
        answers: { [longQuestion]: ["Production", "Staging"] },
      });
      assert.deepEqual(yield* Fiber.join(questionResult), {
        behavior: "allow",
        updatedInput: {
          questions: [
            {
              header: "Target",
              question: longQuestion,
              options: [
                { label: "Production", description: "Deploy to production." },
                { label: "Staging", description: "Deploy to staging." },
              ],
              multiSelect: true,
            },
          ],
          answers: { [longQuestion]: "Production, Staging" },
        },
        toolUseID: "tool-question-full-access",
      });
      const longPlan = `# Deployment plan\n\n${"Validate every region before promotion.\n".repeat(120)}`;
      const proposedPlanEvent = yield* runtime.events.pipe(
        Stream.filter((event) => event.type === "plan.updated"),
        Stream.runHead,
        Effect.forkScoped,
      );
      const exitPlanResult = yield* Effect.promise(() =>
        canUseTool!(
          "ExitPlanMode",
          { plan: longPlan },
          {
            signal: new AbortController().signal,
            toolUseID: "tool-exit-plan-full-access",
            requestId: "request-exit-plan-full-access",
          },
        ),
      );
      assert.deepEqual(exitPlanResult, {
        behavior: "deny",
        message:
          "The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.",
        toolUseID: "tool-exit-plan-full-access",
      });
      const planEvent = yield* Fiber.join(proposedPlanEvent);
      assert.isTrue(Option.isSome(planEvent));
      if (Option.isSome(planEvent) && planEvent.value.type === "plan.updated") {
        assert.equal(planEvent.value.plan.kind, "proposed_plan");
        if (planEvent.value.plan.kind === "proposed_plan") {
          assert.equal(planEvent.value.plan.markdown, longPlan.trim());
        }
      }
      const requestEvent = yield* runtime.events.pipe(
        Stream.filter((event) => event.type === "runtime_request.updated"),
        Stream.runHead,
        Effect.forkScoped,
      );
      const signal = yield* Effect.abortSignal;
      const dialog = yield* Effect.promise(() =>
        callback!(
          {
            dialogKind: "resume_return",
            payload: { sessionAgeMinutes: 90, estimatedTokens: 120000 },
          },
          { signal, requestId: "dialog-resume-1" },
        ),
      ).pipe(Effect.forkScoped);
      const event = yield* Fiber.join(requestEvent);
      assert.isTrue(Option.isSome(event));
      if (Option.isNone(event) || event.value.type !== "runtime_request.updated") return;
      const question = formatClaudeResumeCompactionQuestion({
        ageMinutes: 90,
        estimatedTokens: 120000,
      });
      yield* runtime.respondToRuntimeRequest({
        requestId: event.value.runtimeRequest.id,
        answers: { [question]: "Compact and continue" },
      });
      assert.deepEqual(yield* Fiber.join(dialog), { behavior: "completed", result: "compact" });
      assert.deepEqual(
        yield* Effect.promise(() =>
          callback!(
            {
              dialogKind: "resume_return",
              payload: { sessionAgeMinutes: 90, estimatedTokens: 120000 },
            },
            { signal: AbortSignal.abort(), requestId: "dialog-resume-2" },
          ),
        ),
        { behavior: "cancelled" },
      );
    }).pipe(Effect.provide(layerAdapterTest)),
  );
});
describe("ClaudeAdapterV2 attachments", () => {
  it.effect.each([
    {
      name: "ordinary text",
      prompt: "What’s in this image?",
      expectedText: "Ultrathink:\nWhat’s in this image?",
      command: undefined,
      ultrathink: true,
      resumed: false,
      budget: "none",
    },
    {
      name: "mid-sentence skill",
      prompt: "please $implement fixes\n\nThen report the result",
      expectedText: "Ultrathink:\nplease /implement fixes\n\nThen report the result",
      command: "/implement fixes\n\nThen report the result",
      ultrathink: true,
      resumed: false,
      budget: "none",
    },
    {
      name: "prompt-leading skill",
      prompt: "$implement fixes",
      expectedText: "/implement fixes",
      command: undefined,
      ultrathink: false,
      resumed: false,
      budget: "none",
    },
  ])(
    "preserves $name with native PDFs, images, and paths on sends and steering",
    ({ prompt, expectedText, command, ultrathink, resumed, budget }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const claudeHome = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-v2-skills-home-",
        });
        yield* fileSystem.makeDirectory(path.join(claudeHome, "skills", "implement"), {
          recursive: true,
        });
        yield* fileSystem.writeFileString(
          path.join(claudeHome, "skills", "implement", "SKILL.md"),
          "---\ndescription: Implement the requested change\n---\nImplement it.\n",
        );
        const modelSelection = {
          ...CLAUDE_TEST_MODEL_SELECTION,
          options: ultrathink ? CLAUDE_TEST_MODEL_SELECTION.options : [],
        };
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-v2-attachments-",
        });
        const offeredMessages: Array<SDKUserMessage> = [];
        let failOpen = false;
        let failOffer = false;
        let cancelAfterQueue = false;
        const queued = yield* Deferred.make<void>();
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          resolveSettings: resolveTestSettings,
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: { ...DEFAULT_CLAUDE_SETTINGS, homePath: claudeHome },
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          random: yield* SecureRandom.SecureRandom,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-thread-claude-attachments"),
            open: () =>
              Effect.gen(function* () {
                if (failOpen) {
                  failOpen = false;
                  return yield* new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                    method: "open",
                    cause: "rejected open",
                  });
                }
                const messages = yield* Queue.unbounded<SDKMessage>();
                return {
                  messages: Stream.fromQueue(messages),
                  offer: (message, onQueued) =>
                    Effect.suspend(() => {
                      if (failOffer) {
                        failOffer = false;
                        return Effect.fail(
                          new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                            method: "offer",
                            cause: "rejected offer",
                          }),
                        );
                      }
                      return Effect.sync(() => {
                        offeredMessages.push(message);
                        onQueued?.();
                      }).pipe(
                        Effect.andThen(() =>
                          cancelAfterQueue
                            ? Deferred.succeed(queued, undefined).pipe(Effect.andThen(Effect.never))
                            : Effect.void,
                        ),
                      );
                    }),
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: () => Effect.void,
                  renameSession: () => Effect.void,
                  backgroundTasks: () => Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  getContextUsage: contextUsageUnsupported,
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Queue.shutdown(messages),
                };
              }),
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-attachments");
        const providerSessionId = ProviderSessionId.make("provider-session-claude-attachments");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const attachment = ChatImageAttachment.make({
          type: "image",
          id: ChatAttachmentId.make(
            "thread-claude-attachments-12345678-1234-1234-1234-123456789abc",
          ),
          name: "diagram.png",
          mimeType: "image/png",
          sizeBytes: 4,
        });
        const document = ChatFileAttachment.make({
          type: "file",
          id: ChatAttachmentId.make(
            "thread-claude-attachments-abcdefab-1234-1234-1234-123456789abc",
          ),
          name: "requirements.pdf",
          mimeType: "application/pdf",
          sizeBytes: 4,
        });
        yield* fileSystem.writeFile(
          path.join(attachmentsDir, attachmentRelativePath(attachment)!),
          Uint8Array.from([1, 2, 3, 4]),
        );
        const pdfBytes = Buffer.from(
          "%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n%%EOF",
        );
        yield* fileSystem.writeFile(
          path.join(attachmentsDir, attachmentRelativePath(document)!),
          pdfBytes,
        );
        const attemptId = RunAttemptId.make("attempt-claude-attachments");
        const now = yield* DateTime.now;
        const turnInput = {
          ...makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId,
            modelSelection,
            text: prompt,
            attachments: resumed ? [attachment] : [attachment, document],
          }),
          nativeThreadHasTurns: resumed,
        };
        if (budget === "cancelled-send" || budget === "cancelled-steer") {
          const documentPath = path.join(attachmentsDir, attachmentRelativePath(document)!);
          const pages = Buffer.from(
            `%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count 60 >> endobj\n${Array.from({ length: 60 }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R >> endobj`).join("\n")}\n`,
          );
          yield* fileSystem.writeFile(
            documentPath,
            Buffer.concat([
              pages,
              Buffer.alloc(19 * 1024 * 1024 - pages.length - 5, 32),
              Buffer.from("%%EOF"),
            ]),
          );
          const message = { ...turnInput.message, attachments: [document] };
          if (budget === "cancelled-steer") {
            yield* runtime.startTurn({ ...turnInput, message: { ...message, attachments: [] } });
          }
          const deliver =
            budget === "cancelled-send"
              ? runtime.startTurn({ ...turnInput, message })
              : runtime.steerTurn({
                  threadId,
                  runId: turnInput.runId,
                  providerThread,
                  providerTurnId: idAllocator.derive.providerTurn({
                    driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
                    nativeTurnId: `turn:${attemptId}`,
                  }),
                  message,
                });
          cancelAfterQueue = true;
          const delivering = yield* deliver.pipe(Effect.forkChild);
          yield* Deferred.await(queued);
          yield* Fiber.interrupt(delivering);
          const delivered = offeredMessages.at(-1)!.message.content;
          assert.include(JSON.stringify(delivered), '"type":"document"');
          cancelAfterQueue = false;
          if (budget === "cancelled-send") {
            yield* runtime.interruptTurn({
              providerThread,
              providerTurnId: idAllocator.derive.providerTurn({
                driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
                nativeTurnId: `turn:${attemptId}`,
              }),
            });
          }
          yield* deliver;
          const retried = offeredMessages.at(-1)!.message.content;
          assert.notInclude(JSON.stringify(retried), '"type":"document"');
          assert.include(JSON.stringify(retried), JSON.stringify(documentPath).slice(1, -1));
          assert.isBelow(Buffer.byteLength(JSON.stringify(offeredMessages)), 32000000);
          return;
        }
        if (budget !== "none") {
          const providerTurnId = idAllocator.derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${attemptId}`,
          });
          const imagePath = path.join(attachmentsDir, attachmentRelativePath(attachment)!);
          // The on-disk length deliberately disagrees with sizeBytes.
          yield* fileSystem.writeFile(imagePath, Buffer.alloc(4 * 1024 * 1024));
          if (["later-images", "partial-images"].includes(budget)) {
            const documentPath = path.join(attachmentsDir, attachmentRelativePath(document)!);
            yield* fileSystem.writeFile(
              documentPath,
              Buffer.concat([
                pdfBytes.subarray(0, -5),
                Buffer.alloc(
                  (budget === "later-images" ? 19 : 16) * 1024 * 1024 - pdfBytes.length,
                  32,
                ),
                Buffer.from("%%EOF"),
              ]),
            );
            yield* runtime.startTurn({
              ...turnInput,
              message: { ...turnInput.message, attachments: [document] },
            });
            assert.include(
              JSON.stringify(offeredMessages[0]!.message.content),
              '"type":"document"',
            );
            const message = { ...turnInput.message, attachments: [attachment, attachment] };
            yield* runtime.interruptTurn({ providerThread, providerTurnId });
            const laterAttemptId = RunAttemptId.make("attempt-claude-attachments-later");
            yield* runtime.startTurn({
              ...turnInput,
              attemptId: laterAttemptId,
              providerTurnOrdinal: 2,
              nativeThreadHasTurns: true,
              message,
            });
            const sent = offeredMessages.at(-1)!.message.content;
            assert.isArray(sent);
            assert.lengthOf(
              typeof sent === "string" ? [] : sent.filter((block) => block.type === "image"),
              budget === "partial-images" ? 1 : 0,
            );
            assert.include(JSON.stringify(sent), JSON.stringify(imagePath).slice(1, -1));
            yield* runtime.steerTurn({
              threadId,
              runId: RunId.make("run-claude-attachments"),
              providerThread,
              providerTurnId: idAllocator.derive.providerTurn({
                driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
                nativeTurnId: `turn:${laterAttemptId}`,
              }),
              message,
            });
            const steered = offeredMessages.at(-1)!.message.content;
            assert.isArray(steered);
            assert.lengthOf(
              typeof steered === "string" ? [] : steered.filter((block) => block.type === "image"),
              0,
            );
            assert.include(JSON.stringify(steered), JSON.stringify(imagePath).slice(1, -1));
            assert.isBelow(
              Buffer.byteLength(JSON.stringify(offeredMessages.map((message) => message.message))),
              32000000,
            );
            return;
          }
          if (budget === "retained-documents") {
            yield* fileSystem.writeFile(
              path.join(attachmentsDir, attachmentRelativePath(document)!),
              Buffer.concat([
                pdfBytes.subarray(0, pdfBytes.length - 5),
                Buffer.alloc(10 * 1024 * 1024, 32),
                Buffer.from("%%EOF"),
              ]),
            );
          }
          yield* runtime.startTurn({
            ...turnInput,
            message: {
              ...turnInput.message,
              text: budget === "retained-text" ? "x".repeat(10 * 1024 * 1024) : prompt,
              attachments:
                budget === "retained-text"
                  ? []
                  : budget === "retained-documents"
                    ? [document]
                    : [attachment, attachment],
            },
          });
          const largePdf = Buffer.concat([
            pdfBytes.subarray(0, pdfBytes.length - 5),
            Buffer.alloc(
              (budget === "retained-documents" ? 20 : 19) * 1024 * 1024 - pdfBytes.length,
              32,
            ),
            Buffer.from("%%EOF"),
          ]);
          const documentPath = path.join(attachmentsDir, attachmentRelativePath(document)!);
          yield* fileSystem.writeFile(documentPath, largePdf);
          yield* runtime.steerTurn({
            threadId,
            runId: RunId.make("run-claude-attachments"),
            providerThread,
            providerTurnId,
            message: {
              ...turnInput.message,
              attachments:
                budget === "same-message-images" ? [document, attachment, attachment] : [document],
            },
          });
          const sent = offeredMessages.at(-1)!.message.content;
          assert.isArray(sent);
          assert.lengthOf(
            typeof sent === "string" ? [] : sent.filter((block) => block.type === "document"),
            0,
            budget,
          );
          assert.include(JSON.stringify(sent), JSON.stringify(documentPath).slice(1, -1));
          return;
        }
        if (!resumed) {
          const undelivered = Buffer.from(
            `%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count 60 >> endobj\n${Array.from({ length: 60 }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R >> endobj`).join("\n")}\n%%EOF`,
          );
          yield* fileSystem.writeFile(
            path.join(attachmentsDir, attachmentRelativePath(document)!),
            undelivered,
          );
          failOpen = true;
          assert.isTrue(Exit.isFailure(yield* runtime.startTurn(turnInput).pipe(Effect.exit)));
          assert.lengthOf(offeredMessages, 0);
          yield* fileSystem.writeFile(
            path.join(attachmentsDir, attachmentRelativePath(document)!),
            pdfBytes,
          );
        }
        yield* runtime.startTurn(turnInput);
        const expectedImageBlock = {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "AQIDBA==",
          },
        } as const;
        const expectedDocumentBlock = {
          type: "document",
          source: {
            type: "base64",
            media_type: "application/pdf",
            data: Buffer.from(pdfBytes).toString("base64"),
          },
        } as const;
        const expectedAttachmentPath = path.join(
          attachmentsDir,
          attachmentRelativePath(attachment)!,
        );
        const expectedDocumentPath = path.join(attachmentsDir, attachmentRelativePath(document)!);
        const attachmentNotes = `\n\n[Attached image "diagram.png" is saved at: ${expectedAttachmentPath}]${resumed ? "" : `\n\n[Attached file "requirements.pdf" is saved at: ${expectedDocumentPath}]`}`;
        const requestBlock = { type: "text" as const, text: expectedText + attachmentNotes };
        const expectedContent = command
          ? [
              requestBlock,
              expectedImageBlock,
              ...(!resumed ? [expectedDocumentBlock] : []),
              { type: "text" as const, text: command + attachmentNotes },
            ]
          : [expectedImageBlock, ...(!resumed ? [expectedDocumentBlock] : []), requestBlock];
        assert.deepEqual(offeredMessages[0]?.message.content, expectedContent);
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        });
        const steering = runtime.steerTurn({
          threadId,
          runId: RunId.make("run-claude-attachments"),
          providerThread,
          providerTurnId,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-claude-attachments-steer"),
            text: prompt,
            attachments: resumed ? [attachment] : [attachment, document],
          },
        });
        if (prompt.includes("$implement")) {
          const declined = yield* Effect.flip(steering);
          assert.equal(declined._tag, "ProviderAdapterSteerDeclinedError");
          assert.lengthOf(offeredMessages, 1);
          return;
        }
        yield* steering;
        assert.equal(offeredMessages[1]?.priority, "next");
        assert.deepEqual(offeredMessages[1]?.message.content, expectedContent);
        const documentPath = path.join(attachmentsDir, attachmentRelativePath(document)!);
        for (const scenario of [
          "pages",
          "bytes",
          "invalid",
          "invalid-page-tree",
          "object-stream",
          "encrypted",
          "cyclic-tree",
          "unterminated-string",
          "missing-eof",
          "escaped-name",
          "incremental",
          "indirect-count",
          "indirect-type",
          "indirect-kids",
          "indirect-101-pages",
          "aggregate-pages",
          "retained-pages",
          "delivery-failure",
          "pasted-text",
          "text-only",
        ]) {
          let attachments: ReadonlyArray<ChatAttachment> = [document];
          if (
            ["pages", "aggregate-pages", "retained-pages", "delivery-failure"].includes(scenario)
          ) {
            const pages = scenario === "pages" ? 101 : scenario === "delivery-failure" ? 30 : 60;
            const large = Buffer.from(
              `%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count ${pages} >> endobj\n${Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R >> endobj`).join("\n")}\n%%EOF`,
            );
            yield* fileSystem.writeFile(documentPath, large);
            if (scenario === "aggregate-pages") {
              const second = {
                ...document,
                id: ChatAttachmentId.make("second-pdf"),
                name: "second.pdf",
              };
              yield* fileSystem.copyFile(
                documentPath,
                path.join(attachmentsDir, attachmentRelativePath(second)!),
              );
              attachments = [document, second];
            }
          } else if (scenario.startsWith("indirect-")) {
            const raw =
              scenario === "indirect-count" || scenario === "indirect-101-pages"
                ? `%PDF-1.7\n1 0 obj ${scenario === "indirect-count" ? 1 : 101} endobj\n2 0 obj << /Type /Catalog /Pages 3 0 R >> endobj\n3 0 obj << /Type /Pages /Count 1 0 R /Kids [${Array.from({ length: scenario === "indirect-count" ? 1 : 101 }, (_, i) => `${i + 4} 0 R`).join(" ")}] >> endobj\n4 0 obj << /Type /Page /Parent 3 0 R >> endobj\n${scenario === "indirect-count" ? "" : Array.from({ length: 100 }, (_, i) => `${i + 5} 0 obj << /Type 105 0 R /Parent 3 0 R >> endobj`).join("\n")}\n105 0 obj /Page endobj\n%%EOF`
                : scenario === "indirect-type"
                  ? pdfBytes
                      .toString()
                      .replace(
                        "%%EOF",
                        "4 0 obj << /Type 5 0 R >> endobj\n5 0 obj /Annot endobj\n%%EOF",
                      )
                  : pdfBytes
                      .toString()
                      .replace("/Kids [3 0 R]", "/Kids 4 0 R")
                      .replace("%%EOF", "4 0 obj [3 0 R] endobj\n%%EOF");
            yield* fileSystem.writeFileString(documentPath, raw);
          } else if (scenario === "bytes") {
            yield* fileSystem.truncate(documentPath, 20 * 1024 * 1024 + 1);
          } else if (scenario === "invalid") {
            yield* fileSystem.writeFileString(documentPath, "This is not a PDF");
          } else if (scenario === "invalid-page-tree") {
            const malformedBytes = Buffer.from(
              "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 42 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF",
            );
            yield* fileSystem.writeFile(documentPath, malformedBytes);
          } else if (["object-stream", "encrypted", "cyclic-tree"].includes(scenario)) {
            const suffix =
              scenario === "encrypted"
                ? "/Encrypt 9 0 R"
                : scenario === "cyclic-tree"
                  ? "/Count 0 /Kids [2 0 R]"
                  : "/Type /ObjStm /Filter /FlateDecode /Length 1000000000";
            yield* fileSystem.writeFile(
              documentPath,
              Buffer.concat([
                pdfBytes.subarray(0, pdfBytes.length - 5),
                Buffer.from(`\n4 0 obj << ${suffix} >> stream\nx\nendstream endobj\n%%EOF`),
              ]),
            );
          } else if (
            ["unterminated-string", "missing-eof", "escaped-name", "incremental"].includes(scenario)
          ) {
            const raw = pdfBytes.toString();
            yield* fileSystem.writeFileString(
              documentPath,
              scenario === "missing-eof"
                ? raw.slice(0, -5)
                : scenario === "escaped-name"
                  ? raw.replace("/Type /Page ", "/Type /Pa#67e ")
                  : raw.replace(
                      "%%EOF",
                      scenario === "incremental" ? "/Prev 42\n%%EOF" : "(unfinished\n%%EOF",
                    ),
            );
          } else if (scenario === "pasted-text") {
            yield* fileSystem.writeFile(documentPath, pdfBytes);
            attachments = [{ ...document, source: { _tag: "pasted-text" } }];
          } else {
            attachments = [];
            yield* fileSystem.remove(documentPath);
          }
          const steering = {
            threadId,
            runId: RunId.make("run-claude-attachments"),
            providerThread,
            providerTurnId,
            message: {
              createdBy: "user",
              creationSource: "web",
              messageId: MessageId.make(`message-${scenario}`),
              text: "Continue.",
              attachments,
            },
          } satisfies ProviderAdapter.ProviderAdapterV2SteerInput;
          if (scenario === "delivery-failure") {
            failOffer = true;
            assert.isTrue(Exit.isFailure(yield* runtime.steerTurn(steering).pipe(Effect.exit)));
          }
          yield* runtime.steerTurn(steering);
          const sent = offeredMessages.at(-1)!.message.content;
          const documents =
            typeof sent === "string" ? [] : sent.filter((block) => block.type === "document");
          assert.lengthOf(
            documents,
            ["aggregate-pages", "delivery-failure"].includes(scenario) ? 1 : 0,
            scenario,
          );
          if (scenario === "text-only")
            assert.equal(sent, ultrathink ? "Ultrathink:\nContinue." : "Continue.");
          else assert.include(JSON.stringify(sent), JSON.stringify(documentPath).slice(1, -1));
        }
      }).pipe(Effect.provide(layerAdapterTest)),
  );
});
describe("ClaudeAdapterV2 native fork", () => {
  it.effect("forks a session from its original directory after the workspace root changes", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-v2-fork-attachments-",
      });
      const configDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-root-change-",
      });
      const sourceSessionId = "11111111-1111-4111-8111-111111111111";
      const sourceCursor = "aaaaaaaa-0000-4000-8000-000000000002";
      const projectDir = (yield* Path.Path).join(configDir, "projects", "-old-workspace");
      yield* fileSystem.makeDirectory(projectDir, { recursive: true });
      const entry = (uuid: string, parentUuid: string | null, message: unknown) => ({
        type: parentUuid === null ? "user" : "assistant",
        uuid,
        parentUuid,
        sessionId: sourceSessionId,
        cwd: "/old-workspace",
        isSidechain: false,
        timestamp: "2026-10-01T00:00:00.000Z",
        message,
      });
      yield* fileSystem.writeFileString(
        (yield* Path.Path).join(projectDir, `${sourceSessionId}.jsonl`),
        [
          entry("aaaaaaaa-0000-4000-8000-000000000001", null, { role: "user", content: "hello" }),
          entry(sourceCursor, "aaaaaaaa-0000-4000-8000-000000000001", {
            role: "assistant",
            content: [{ type: "text", text: "inherited answer" }],
          }),
        ]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      );
      const realRunner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
        Effect.provide(
          ClaudeAdapterV2.layerQueryRunner.pipe(
            Layer.provide(PortScanner.layerTest),
            Layer.provide(
              Layer.succeed(ProviderEventLoggers.ProviderEventLoggers, {
                native: undefined,
                canonical: undefined,
              }),
            ),
          ),
        ),
      );
      const openedQueries: Array<ClaudeAdapterV2.ClaudeAgentSdkQueryOpenInput> = [];
      const forkCalls: Array<ClaudeAdapterV2.ClaudeAgentSdkSessionForkInput> = [];
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: { CLAUDE_CONFIG_DIR: configDir },
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        queryRunner: {
          allocateSessionId: Effect.succeed(sourceSessionId),
          open: (input) =>
            Effect.sync(() => {
              openedQueries.push(input);
              return {
                messages: Stream.never,
                offer: () => Effect.void,
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                getContextUsage: contextUsageUnsupported,
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Effect.void,
              };
            }),
          forkSession: (input) =>
            Effect.gen(function* () {
              forkCalls.push(input);
              return yield* realRunner.forkSession(input);
            }),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const providerSessionId = ProviderSessionId.make("provider-session-claude-fork");
      const sourceThreadId = ThreadId.make("thread-claude-fork-source");
      const targetThreadId = ThreadId.make("thread-claude-fork-target");
      const runtime = yield* adapter.openSession({
        threadId: sourceThreadId,
        providerSessionId,
        modelSelection: {
          instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
          model: "claude-sonnet-4-6",
        },
        runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/workspace",
        }),
      });
      const sourceProviderThread = yield* runtime.ensureThread({
        threadId: sourceThreadId,
        modelSelection: {
          instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
          model: "claude-sonnet-4-6",
        },
        runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/workspace",
        }),
      });
      const now = yield* DateTime.now;
      const providerTurnId = ProviderTurnId.make("provider-turn-claude-source");
      const forkedProviderThread = yield* runtime.forkThread({
        sourceProviderThread,
        sourceProviderTurns: [
          {
            id: providerTurnId,
            providerThreadId: sourceProviderThread.id,
            nodeId: NodeId.make("node-claude-source"),
            runAttemptId: RunAttemptId.make("run-attempt-claude-source"),
            nativeTurnRef: {
              driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
              nativeId: sourceCursor,
              strength: "weak",
            },
            ordinal: 1,
            status: "completed",
            startedAt: now,
            completedAt: now,
          },
        ],
        providerTurnId,
        targetThreadId,
      });
      assert.deepEqual(forkCalls, [
        {
          sessionId: sourceSessionId,
          options: {
            upToMessageId: sourceCursor,
          },
          environment: { CLAUDE_CONFIG_DIR: configDir },
          threadId: targetThreadId,
          providerSessionId,
        },
      ]);
      const forkedSessionId = forkedProviderThread.nativeThreadRef?.nativeId;
      assert.isString(forkedSessionId);
      assert.notEqual(forkedSessionId, sourceSessionId);
      const forkedTranscript = yield* fileSystem.readFileString(
        (yield* Path.Path).join(projectDir, `${forkedSessionId}.jsonl`),
      );
      assert.include(forkedTranscript, "inherited answer");
      assert.equal(forkedProviderThread.forkedFrom?.providerThreadId, sourceProviderThread.id);
      assert.equal(forkedProviderThread.forkedFrom?.providerTurnId, providerTurnId);
      yield* runtime.startTurn({
        appThread: {
          createdBy: "user",
          creationSource: "web",
          id: targetThreadId,
          projectId: ProjectId.make("project-claude-fork-target"),
          title: "Claude fork target",
          providerInstanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
          modelSelection: {
            instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
            model: "claude-sonnet-4-6",
          },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: forkedProviderThread.id,
          lineage: {
            parentThreadId: sourceThreadId,
            relationshipToParent: "fork",
            rootThreadId: sourceThreadId,
          },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
        threadId: targetThreadId,
        runId: RunId.make("run-claude-fork-target"),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: RunAttemptId.make("run-attempt-claude-fork-target"),
        rootNodeId: NodeId.make("node-claude-fork-target-root"),
        providerThread: forkedProviderThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message-claude-fork-target"),
          text: "Respond with fork ok",
          attachments: [],
        },
        modelSelection: {
          instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
          model: "claude-sonnet-4-6",
        },
        runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/workspace",
        }),
      });
      assert.equal(openedQueries[0]?.options.resume, forkedSessionId);
      assert.equal(openedQueries[0]?.options.sessionId, undefined);
      assert.equal(openedQueries[0]?.options.cwd, (yield* Path.Path).resolve("/workspace"));
    }).pipe(Effect.provide(layerAdapterTest)),
  );
});
describe("ClaudeAdapterV2 background compaction", () => {
  it.effect(
    "reserves a fork mid-turn, compacts it after settlement, and preserves work after the cut",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-bg-compaction-attachments-",
        });
        const configDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-bg-compaction-",
        });
        const sourceSessionId = "22222222-2222-4222-8222-222222222222";
        const path = yield* Path.Path;
        const projectDir = path.join(configDir, "projects", "-workspace");
        yield* fileSystem.makeDirectory(projectDir, { recursive: true });
        const sourcePath = (yield* Path.Path).join(projectDir, `${sourceSessionId}.jsonl`);
        const uuid = (index: number) =>
          `bbbbbbbb-0000-4000-8000-${String(index).padStart(12, "0")}`;
        const entry = (
          index: number,
          type: "user" | "assistant",
          content: unknown,
          stopReason?: string,
        ) =>
          JSON.stringify({
            type,
            uuid: uuid(index),
            parentUuid: index === 1 ? null : uuid(index - 1),
            sessionId: sourceSessionId,
            cwd: "/workspace",
            isSidechain: false,
            timestamp: "2026-12-10T00:00:00.000Z",
            message:
              type === "user"
                ? { role: "user", content }
                : { role: "assistant", content, stop_reason: stopReason ?? null },
          });
        const toolUse = (id: string) => [{ type: "tool_use", id, name: "Bash", input: {} }];
        const toolResult = (id: string, text: string) => [
          { type: "tool_result", tool_use_id: id, content: text },
        ];
        const document = {
          type: "document",
          source: {
            type: "base64",
            media_type: "application/pdf",
            data: Buffer.from(
              "%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n%%EOF",
            ).toString("base64"),
          },
        };
        const beforeCut = [
          entry(1, "user", [document, { type: "text", text: "Run the steps" }]),
          entry(2, "assistant", toolUse("tool-1"), "tool_use"),
          entry(3, "user", toolResult("tool-1", "step one done")),
          // In flight when the copy is cut.
          entry(4, "assistant", toolUse("tool-2"), "tool_use"),
        ];
        const afterCut = [
          entry(5, "user", [...toolResult("tool-2", "TAIL-FACT"), document]),
          entry(6, "assistant", [{ type: "text", text: "done" }], "end_turn"),
          JSON.stringify({
            type: "attachment",
            uuid: uuid(9),
            parentUuid: uuid(6),
            sessionId: sourceSessionId,
            attachment: { type: "queued_command", prompt: [document] },
          }),
        ];
        yield* fileSystem.writeFileString(sourcePath, `${beforeCut.join("\n")}\n`);
        const realRunner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
          Effect.provide(
            ClaudeAdapterV2.layerQueryRunner.pipe(
              Layer.provide(PortScanner.layerTest),
              Layer.provide(
                Layer.succeed(ProviderEventLoggers.ProviderEventLoggers, {
                  native: undefined,
                  canonical: undefined,
                }),
              ),
            ),
          ),
        );
        const liveMessages = yield* Queue.unbounded<SDKMessage>();
        const openedQueries: Array<ClaudeAdapterV2.ClaudeAgentSdkQueryOpenInput> = [];
        const compactionPrompts: Array<SDKUserMessage> = [];
        const querySession = (
          messages: Stream.Stream<SDKMessage>,
          offer: (message: SDKUserMessage) => Effect.Effect<void> = () => Effect.void,
          close: Effect.Effect<void> = Effect.void,
        ): ClaudeAdapterV2.ClaudeAgentSdkQuerySession => ({
          messages,
          offer,
          setModel: () => Effect.void,
          applyFlagSettings: () => Effect.void,
          setPermissionMode: () => Effect.void,
          renameSession: () => Effect.void,
          backgroundTasks: () => Effect.succeed(false),
          getContextUsage: contextUsageUnsupported,
          mcpServerStatus: Effect.succeed([]),
          readMcpResource: () => Effect.die("unexpected MCP resource read"),
          callMcpTool: () => Effect.die("unexpected MCP tool call"),
          mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
          mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
          reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
          listPermissionRules: Effect.succeed([]),
          stopTask: () => Effect.void,
          interrupt: Effect.void,
          close,
        });
        const frame = (value: unknown) => value as SDKMessage;
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          resolveSettings: resolveTestSettings,
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: { CLAUDE_CONFIG_DIR: configDir },
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          random: yield* SecureRandom.SecureRandom,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed(sourceSessionId),
            open: (input) =>
              Effect.gen(function* () {
                openedQueries.push(input);
                const copyId = input.options.resume;
                if (copyId === undefined)
                  return querySession(
                    Stream.fromQueue(liveMessages),
                    undefined,
                    // Claude writes the turn's last entry as it exits.
                    fileSystem
                      .writeFileString(sourcePath, `${[...beforeCut, ...afterCut].join("\n")}\n`)
                      .pipe(Effect.orDie, Effect.andThen(Queue.shutdown(liveMessages))),
                  );
                // Stands in for Claude's /compact on the copy: a boundary and a summary.
                const copyPath = path.join(projectDir, `${copyId}.jsonl`);
                const copied = (yield* fileSystem.readFileString(copyPath)).trim().split("\n");
                const head = JSON.parse(copied.at(-1)!).uuid;
                yield* fileSystem.writeFileString(
                  copyPath,
                  `${[
                    {
                      type: "system",
                      subtype: "compact_boundary",
                      uuid: uuid(100),
                      parentUuid: null,
                      logicalParentUuid: head,
                      compactMetadata: {
                        preservedMessages: { uuids: [JSON.parse(copied[0]!).uuid] },
                      },
                      sessionId: copyId,
                    },
                    {
                      type: "user",
                      uuid: uuid(101),
                      parentUuid: uuid(100),
                      isCompactSummary: true,
                      sessionId: copyId,
                      message: { role: "user", content: "Summary: step one done." },
                    },
                    { type: "last-prompt", leafUuid: uuid(101), sessionId: copyId },
                  ]
                    .map((line) => JSON.stringify(line))
                    .join("\n")}\n`,
                  { flag: "a" },
                );
                return querySession(
                  Stream.make(
                    frame({
                      type: "system",
                      subtype: "compact_boundary",
                      compact_metadata: {
                        trigger: "manual",
                        pre_tokens: 50000,
                        post_tokens: 8000,
                      },
                      uuid: uuid(100),
                      session_id: copyId,
                    }),
                    frame({
                      type: "result",
                      subtype: "success",
                      is_error: false,
                      result: "",
                      uuid: uuid(102),
                      session_id: copyId,
                    }),
                  ),
                  (message) =>
                    Effect.sync(() => {
                      compactionPrompts.push(message);
                    }),
                );
              }).pipe(Effect.orDie),
            forkSession: realRunner.forkSession,
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-bg-compaction");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-bg-compaction"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          backgroundCompaction: Effect.succeed(true),
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-bg-compaction"),
            text: "Run the steps",
            attachments: [],
          }),
        );
        const preparation = yield* runtime.prepareCompaction!({
          providerThread,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        }).pipe(Effect.forkScoped({ startImmediately: true }));
        // A preparation reserved during a turn must leave the live SDK query alone.
        assert.lengthOf(openedQueries, 1);
        const terminal = yield* runtime.events.pipe(
          Stream.filter((event) => event.type === "turn.terminal"),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* Queue.offer(
          liveMessages,
          frame({
            type: "result",
            subtype: "success",
            duration_ms: 10,
            duration_api_ms: 10,
            is_error: false,
            num_turns: 1,
            result: "done",
            stop_reason: "end_turn",
            total_cost_usd: 0,
            usage: {
              input_tokens: 1,
              output_tokens: 1,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
            modelUsage: {},
            permission_denials: [],
            uuid: uuid(200),
            session_id: sourceSessionId,
            terminal_reason: "completed",
          }),
        );
        yield* Fiber.join(terminal);
        const prepared = yield* Fiber.join(preparation);
        if (prepared === null)
          return yield* Effect.die(new Error("Expected a prepared compaction"));
        const applyInput = {
          providerThread: {
            ...providerThread,
            nativeMetadata: {
              claudeAttachmentBudget: { bytesUsed: 28 * 1024 * 1024, pagesUsed: 100 },
            },
          },
          prepared,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        };
        assert.equal(prepared.sourceNativeThreadId, sourceSessionId);
        assert.equal(prepared.cutPoint, uuid(3));
        assert.equal(prepared.afterTokenCount, 8000);
        assert.equal(prepared.tokensAtCut, 50000);
        assert.notEqual(prepared.nativeThreadId, sourceSessionId);
        const compactionQuery = openedQueries[1];
        assert.equal(compactionQuery?.options.resume, prepared.nativeThreadId);
        assert.equal(compactionQuery?.options.model, openedQueries[0]?.options.model);
        // Force stop and OOM reports for the thread keep pointing at the agent's process.
        assert.isTrue(compactionQuery?.untracked);
        // The copy runs no tools or dialogs, and the SDK rejects dialog kinds without a handler.
        assert.isFunction(openedQueries[0]?.options.onUserDialog);
        assert.isDefined(openedQueries[0]?.options.supportedDialogKinds);
        for (const key of [
          "sessionId",
          "resumeSessionAt",
          "canUseTool",
          "onUserDialog",
          "supportedDialogKinds",
          "onElicitation",
          "hooks",
        ]) {
          assert.notProperty(compactionQuery?.options ?? {}, key);
        }
        assert.deepEqual(
          compactionPrompts.map((message) => message.message.content),
          ["/compact"],
        );
        // A /compact the source ran itself since the cut makes the copy stale.
        const compactedSource = JSON.stringify({
          type: "system",
          subtype: "compact_boundary",
          uuid: uuid(300),
          parentUuid: null,
          logicalParentUuid: uuid(6),
          sessionId: sourceSessionId,
        });
        yield* fileSystem.writeFileString(
          sourcePath,
          `${[...beforeCut, ...afterCut, compactedSource].join("\n")}\n`,
        );
        assert.isNull(yield* runtime.applyPreparedCompaction!(applyInput));
        // So does a rewind to before the cut.
        yield* fileSystem.writeFileString(
          sourcePath,
          `${[...beforeCut.slice(0, 2), entry(7, "user", "Rewound").replace(`"parentUuid":"${uuid(6)}"`, `"parentUuid":"${uuid(2)}"`)].join("\n")}\n`,
        );
        assert.isNull(yield* runtime.applyPreparedCompaction!(applyInput));
        // So does a branch after the cut that no message in the tail owns: an assistant entry
        // without a message id cannot be placed where Claude's resume would put it.
        yield* fileSystem.writeFileString(
          sourcePath,
          `${[
            ...beforeCut,
            JSON.stringify({
              ...JSON.parse(entry(7, "assistant", toolUse("tool-3"), "tool_use")),
              parentUuid: uuid(4),
            }),
            entry(8, "user", toolResult("tool-3", "SIBLING-FACT")),
            ...afterCut,
          ].join("\n")}\n`,
        );
        assert.isNull(yield* runtime.applyPreparedCompaction!(applyInput));
        // Another Claude client continued the fork. Neither apply nor cleanup may take it.
        const forkPath = (yield* Path.Path).join(projectDir, `${prepared.nativeThreadId}.jsonl`);
        const original = yield* fileSystem.readFileString(forkPath);
        const continued = original + entry(9, "user", "another session");
        yield* fileSystem.writeFileString(forkPath, continued);
        assert.isNull(yield* runtime.applyPreparedCompaction!(applyInput));
        yield* runtime.discardPreparedCompaction!(prepared);
        assert.equal(yield* fileSystem.readFileString(forkPath), continued);
        yield* fileSystem.writeFileString(forkPath, original);
        // The last entry is still half written when the turn ends.
        yield* fileSystem.writeFileString(
          sourcePath,
          `${[...beforeCut, afterCut[0]].join("\n")}\n${afterCut[1]!.slice(0, 40)}`,
        );
        const applied = yield* runtime.applyPreparedCompaction!(applyInput);
        assert.equal(applied?.id, providerThread.id);
        assert.equal(applied?.nativeThreadRef?.nativeId, prepared.nativeThreadId);
        const retained = applied?.nativeMetadata?.claudeAttachmentBudget;
        assert.equal(retained?.pagesUsed, 3);
        assert.isAtLeast(retained!.bytesUsed, 3 * document.source.data.length);
        assert.isBelow(retained!.bytesUsed, 1536);
        const copy = (yield* fileSystem.readFileString(
          (yield* Path.Path).join(projectDir, `${prepared.nativeThreadId}.jsonl`),
        ))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        const tail = copy.slice(copy.findIndex((line) => line.uuid === uuid(101)) + 2);
        assert.deepEqual(
          tail.map((line) => line.forkedFrom?.messageUuid ?? line.type),
          [uuid(4), uuid(5), uuid(6), uuid(9), "last-prompt"],
        );
        assert.equal(tail[0].parentUuid, uuid(101));
        assert.equal(tail[1].parentUuid, tail[0].uuid);
        assert.equal(tail[2].parentUuid, tail[1].uuid);
        assert.equal(tail[4].leafUuid, tail[3].uuid);
        assert.isTrue(
          tail.every(
            (line) =>
              line.sessionId === prepared.nativeThreadId &&
              (line.forkedFrom === undefined || line.forkedFrom.sessionId === sourceSessionId),
          ),
        );
        assert.include(JSON.stringify(tail[1].message), "TAIL-FACT");
        // A rewind to a turn from before the move finds that turn's copy.
        const target = {
          type: "provider_turn",
          checkpointId: CheckpointId.make("checkpoint-bg-compaction"),
          appRunOrdinal: 1,
          providerTurn: {
            id: ProviderTurnId.make("provider-turn-bg-compaction"),
            providerThreadId: providerThread.id,
            nodeId: NodeId.make("node-bg-compaction"),
            runAttemptId: RunAttemptId.make("attempt-claude-bg-compaction"),
            nativeTurnRef: {
              driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
              nativeId: uuid(6),
              strength: "weak",
            },
            ordinal: 1,
            status: "completed",
            startedAt: now,
            completedAt: now,
          },
        } as const;
        const rolledBack = yield* runtime.rollbackThread({
          providerThread: applied!,
          target,
          providerThreadTurns: [],
        });
        assert.equal(rolledBack.providerThread.nativeConversationHeadRef?.nativeId, tail[2].uuid);
        // Each later switch copies from the one before, so the cursor is several copies back.
        let newest = { sessionId: prepared.nativeThreadId, uuid: tail[2].uuid };
        for (let hop = 1; hop <= 5; hop++) {
          const copy = {
            sessionId: `33333333-3333-4333-8333-${String(hop).padStart(12, "0")}`,
            uuid: `cccccccc-0000-4000-8000-${String(hop).padStart(12, "0")}`,
          };
          yield* fileSystem.writeFileString(
            (yield* Path.Path).join(projectDir, `${copy.sessionId}.jsonl`),
            `${JSON.stringify({
              type: "assistant",
              uuid: copy.uuid,
              parentUuid: null,
              sessionId: copy.sessionId,
              cwd: "/workspace",
              isSidechain: false,
              timestamp: "2026-12-10T00:00:00.000Z",
              message: { role: "assistant", content: [{ type: "text", text: "done" }] },
              forkedFrom: { sessionId: newest.sessionId, messageUuid: newest.uuid },
            })}\n`,
          );
          newest = copy;
        }
        const rolledBackAfterSwitches = yield* runtime.rollbackThread({
          providerThread: {
            ...applied!,
            nativeThreadRef: { ...applied!.nativeThreadRef!, nativeId: newest.sessionId },
          },
          target,
          providerThreadTurns: [],
        });
        assert.equal(
          rolledBackAfterSwitches.providerThread.nativeConversationHeadRef?.nativeId,
          newest.uuid,
        );
      }).pipe(Effect.provide(layerAdapterTest)),
  );
});
const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
describe("ClaudeAdapterV2 background wake turns", () => {
  const WAKE_NATIVE_SESSION = "native-thread-claude-wake";
  const WAKE_TASK_ID = "bdqirlcyw";
  const WAKE_TOOL_USE_ID = "toolu_01Rs6JNNf5SqHRxpq5DeJHrW";
  const WAKE_TASK_DESCRIPTION = "Background sleep test";
  const WAKE_SUMMARY = 'Background command "Background sleep test" completed (exit code 0)';
  const WAKE_ASSISTANT_TEXT = "WAKE_DONE";
  const WAKE_RESULT_TEXT = "WAKE_DONE";
  function claudeSdkFrame(frame: unknown): SDKMessage {
    if (
      typeof frame !== "object" ||
      frame === null ||
      typeof Reflect.get(frame, "type") !== "string"
    ) {
      throw new Error("Frame is not a Claude Agent SDK message.");
    }
    return frame as SDKMessage;
  }
  const wakeTaskStarted = claudeSdkFrame({
    type: "system",
    subtype: "task_started",
    task_id: WAKE_TASK_ID,
    tool_use_id: WAKE_TOOL_USE_ID,
    description: WAKE_TASK_DESCRIPTION,
    is_backgrounded: true,
    task_type: "local_bash",
    uuid: "00000000-0000-4000-8000-000000000101",
    session_id: WAKE_NATIVE_SESSION,
  });
  const makeAssistantTextFrame = (input: {
    readonly uuid: string;
    readonly text: string;
    readonly model?: string;
  }) =>
    claudeSdkFrame({
      type: "assistant",
      message: {
        model: input.model ?? "claude-sonnet-4-6",
        id: `msg_${input.uuid}`,
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: input.text }],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
      parent_tool_use_id: null,
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  const makeResultFrame = (input: {
    readonly uuid: string;
    readonly result: string;
    readonly numTurns?: number;
    readonly origin?: {
      readonly kind: "task-notification";
    };
    readonly subtype?: string;
    readonly isError?: boolean;
    readonly errors?: ReadonlyArray<string>;
    readonly apiErrorStatus?: number;
    // null omits the field, as the CLI does on a zero-turn result.
    readonly terminalReason?: SDKResultMessage["terminal_reason"] | null;
    readonly usage?: {
      readonly input_tokens: number;
      readonly output_tokens: number;
      readonly cache_creation_input_tokens: number;
      readonly cache_read_input_tokens: number;
    };
    readonly modelUsage?: SDKResultMessage["modelUsage"];
  }) =>
    claudeSdkFrame({
      type: "result",
      subtype: input.subtype ?? "success",
      duration_ms: 10,
      duration_api_ms: 10,
      is_error: input.isError ?? false,
      num_turns: input.numTurns ?? 1,
      result: input.result,
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: input.usage ?? {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: input.modelUsage ?? {},
      permission_denials: [],
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
      ...(input.origin === undefined ? {} : { origin: input.origin }),
      ...(input.errors === undefined ? {} : { errors: input.errors }),
      ...(input.apiErrorStatus === undefined ? {} : { api_error_status: input.apiErrorStatus }),
      ...(input.terminalReason === null
        ? {}
        : { terminal_reason: input.terminalReason ?? "completed" }),
    });
  const turnOneResult = makeResultFrame({
    uuid: "00000000-0000-4000-8000-000000000102",
    result: "Kicked off the build in the background.",
  });
  const wakeNotification = claudeSdkFrame({
    type: "system",
    subtype: "task_notification",
    task_id: WAKE_TASK_ID,
    tool_use_id: WAKE_TOOL_USE_ID,
    status: "completed",
    output_file: `/tmp/claude-replay/tasks/${WAKE_TASK_ID}.output`,
    summary: WAKE_SUMMARY,
    uuid: "00000000-0000-4000-8000-000000000103",
    session_id: WAKE_NATIVE_SESSION,
  });
  const wakeResult = makeResultFrame({
    uuid: "00000000-0000-4000-8000-000000000104",
    result: WAKE_RESULT_TEXT,
    origin: { kind: "task-notification" },
  });
  // Harnesses notify after every recorded event, continuation, or prompt, so a
  // wait re-checks exactly when the state it reads changes. Subscribing before
  // the first check means a change that lands in between is not lost.
  const makeChangeSignal = Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<void>();
    const until = (predicate: () => boolean): Effect.Effect<void> =>
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          while (!predicate()) yield* PubSub.take(subscription);
        }),
      );
    return { notify: PubSub.publish(changes, undefined), until };
  });
  // Fixed quiet windows for asserting that nothing happens after input the
  // harness cannot observe being handled (a shut-down query, a replaced process).
  const yieldTicks = (ticks: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      for (let tick = 0; tick < ticks; tick++) yield* Effect.yieldNow;
    });
  const makeWakeHarnessWithOptions = (options?: {
    readonly close?: (sdkMessages: Queue.Queue<SDKMessage>) => Effect.Effect<void>;
    readonly interrupt?: Effect.Effect<void, ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError>;
    readonly setPermissionMode?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["setPermissionMode"];
    readonly setModel?: (
      model: string,
      offerAndWait: (message: SDKMessage) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
    readonly renameSession?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["renameSession"];
    readonly applyFlagSettings?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["applyFlagSettings"];
    readonly stopTask?: (
      taskId: string,
    ) => Effect.Effect<void, ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError>;
    readonly backgroundTasks?: (
      toolUseId: string,
    ) => Effect.Effect<boolean, ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError>;
    readonly mcp?: Pick<
      ClaudeAdapterV2.ClaudeAgentSdkQuerySession,
      "mcpServerStatus" | "readMcpResource" | "callMcpTool"
    > &
      Partial<Pick<ClaudeAdapterV2.ClaudeAgentSdkQuerySession, "listPermissionRules">>;
    readonly getContextUsage?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["getContextUsage"];
    readonly environment?: NodeJS.ProcessEnv;
    readonly onSessionInit?: (cwd: string) => Effect.Effect<void>;
    readonly subagentLaunchToolUseId?: string;
    readonly subagentModel?: string;
    readonly nativeSessionId?: string;
    readonly settings?: ClaudeSettings;
    readonly modelCatalog?: Effect.Effect<ClaudeModelCatalog>;
    readonly freshQueueOnReopen?: boolean;
    readonly forkSession?: ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerShape["forkSession"];
    readonly allocateSessionId?: Effect.Effect<string>;
    readonly offer?: (message: SDKUserMessage) => Effect.Effect<void>;
    readonly promptSuggestions?: boolean;
    readonly routeModelCatalog?: ClaudeAdapterV2.ClaudeAdapterV2Options["routeModelCatalog"];
  }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-v2-wake-",
      });
      const sdkMessages = yield* Queue.unbounded<SDKMessage>();
      const processQueues: Array<Queue.Queue<SDKMessage>> = [];
      const processedMessages = new WeakMap<SDKMessage, Deferred.Deferred<void>>();
      const offerAndWait = Effect.fnUntraced(function* (
        message: SDKMessage,
        offered?: Deferred.Deferred<void>,
      ) {
        const processed = yield* Deferred.make<void>();
        processedMessages.set(message, processed);
        yield* Queue.offer(processQueues.at(-1) ?? sdkMessages, message);
        if (offered !== undefined) yield* Deferred.succeed(offered, undefined);
        yield* Deferred.await(processed);
      });
      const changes = yield* makeChangeSignal;
      const offeredMessages: Array<SDKUserMessage> = [];
      const permissionModeChanges: Array<string> = [];
      const renameCalls: Array<string> = [];
      const liveSelectionChanges: Array<unknown> = [];
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const continuationReceipts =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const terminalReceipts = yield* Queue.unbounded<
        Extract<
          ProviderAdapter.ProviderAdapterV2Event,
          {
            type: "turn.terminal";
          }
        >
      >();
      const subagentReceipts = yield* Queue.unbounded<
        Extract<
          ProviderAdapter.ProviderAdapterV2Event,
          {
            type: "subagent.updated";
          }
        >
      >();
      const systemNoticeReceipts = yield* Queue.unbounded<
        Extract<
          ProviderAdapter.ProviderAdapterV2Event,
          {
            type: "turn_item.updated";
          }
        >
      >();
      const runtimeRequestReceipts = yield* Queue.unbounded<
        Extract<
          ProviderAdapter.ProviderAdapterV2Event,
          {
            type: "runtime_request.updated";
          }
        >
      >();
      const planReceipts = yield* Queue.unbounded<
        Extract<
          ProviderAdapter.ProviderAdapterV2Event,
          {
            type: "plan.updated";
          }
        >
      >();
      const providerThreadReceipts = yield* Queue.unbounded<
        Extract<
          ProviderAdapter.ProviderAdapterV2Event,
          {
            type: "provider_thread.updated";
          }
        >
      >();
      let openedOptions: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions | undefined;
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: options?.settings ?? DEFAULT_CLAUDE_SETTINGS,
        ...(options?.modelCatalog === undefined ? {} : { modelCatalog: options.modelCatalog }),
        environment: options?.environment ?? {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        ...(options?.onSessionInit ? { onSessionInit: options.onSessionInit } : {}),
        ...(options?.routeModelCatalog ? { routeModelCatalog: options.routeModelCatalog } : {}),
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }).pipe(
              Effect.andThen(Queue.offer(continuationReceipts, request)),
              Effect.andThen(changes.notify),
            ),
        },
        queryRunner: {
          allocateSessionId:
            options?.allocateSessionId ??
            Effect.succeed(options?.nativeSessionId ?? WAKE_NATIVE_SESSION),
          open: (input) =>
            Effect.gen(function* () {
              openedOptions = input.options;
              const processMessages =
                options?.freshQueueOnReopen === true && processQueues.length > 0
                  ? yield* Queue.unbounded<SDKMessage>()
                  : sdkMessages;
              const messages = Stream.fromQueue(processMessages).pipe(
                Stream.flatMap((message) =>
                  Stream.make(message).pipe(
                    Stream.concat(
                      Stream.fromEffect(
                        Effect.suspend(() => {
                          const processed = processedMessages.get(message);
                          return processed === undefined
                            ? Effect.void
                            : Deferred.succeed(processed, undefined);
                        }),
                      ).pipe(Stream.drain),
                    ),
                  ),
                ),
              );
              if (options?.freshQueueOnReopen === true && processQueues.length > 0) {
                processQueues.push(processMessages);
                return {
                  messages,
                  offer: (message: SDKUserMessage) =>
                    Effect.sync(() => {
                      offeredMessages.push(message);
                    }).pipe(Effect.andThen(changes.notify)),
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: (mode) =>
                    Effect.sync(() => {
                      permissionModeChanges.push(mode);
                    }).pipe(
                      Effect.andThen(() => options?.setPermissionMode?.(mode) ?? Effect.void),
                    ),
                  renameSession: (title) =>
                    Effect.sync(() => {
                      renameCalls.push(title);
                    }).pipe(Effect.andThen(() => options?.renameSession?.(title) ?? Effect.void)),
                  backgroundTasks: options?.backgroundTasks ?? (() => Effect.succeed(false)),
                  mcpServerStatus: options?.mcp?.mcpServerStatus ?? Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  getContextUsage: contextUsageUnsupported,
                  stopTask: options?.stopTask ?? (() => Effect.void),
                  interrupt: Effect.void,
                  close: Queue.shutdown(processMessages),
                };
              }
              processQueues.push(sdkMessages);
              return {
                messages,
                offer: (message) =>
                  Effect.sync(() => {
                    offeredMessages.push(message);
                  }).pipe(
                    Effect.andThen(changes.notify),
                    Effect.andThen(options?.offer?.(message) ?? Effect.void),
                  ),
                setModel: (model) =>
                  Effect.sync(() => {
                    liveSelectionChanges.push({ model });
                  }).pipe(
                    Effect.andThen(() => options?.setModel?.(model, offerAndWait) ?? Effect.void),
                  ),
                applyFlagSettings: (settings) =>
                  Effect.sync(() => {
                    liveSelectionChanges.push(settings);
                  }).pipe(
                    Effect.andThen(() => options?.applyFlagSettings?.(settings) ?? Effect.void),
                  ),
                setPermissionMode: (mode) =>
                  Effect.sync(() => {
                    permissionModeChanges.push(mode);
                  }).pipe(Effect.andThen(() => options?.setPermissionMode?.(mode) ?? Effect.void)),
                renameSession: (title) =>
                  Effect.sync(() => {
                    renameCalls.push(title);
                  }).pipe(Effect.andThen(() => options?.renameSession?.(title) ?? Effect.void)),
                backgroundTasks: options?.backgroundTasks ?? (() => Effect.succeed(false)),
                mcpServerStatus: options?.mcp?.mcpServerStatus ?? Effect.succeed([]),
                readMcpResource:
                  options?.mcp?.readMcpResource ??
                  (() => Effect.die("unexpected MCP resource read")),
                callMcpTool:
                  options?.mcp?.callMcpTool ?? (() => Effect.die("unexpected MCP tool call")),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: options?.mcp?.listPermissionRules ?? Effect.succeed([]),
                getContextUsage: options?.getContextUsage ?? contextUsageUnsupported,
                stopTask: options?.stopTask ?? (() => Effect.void),
                interrupt: options?.interrupt ?? Effect.void,
                close: options?.close?.(sdkMessages) ?? Effect.void,
              };
            }),
          forkSession: options?.forkSession ?? (() => Effect.die("unused forkSession")),
          subagentLaunchToolUseId: () => Effect.succeed(options?.subagentLaunchToolUseId ?? null),
          subagentModel: () => Effect.succeed(options?.subagentModel ?? null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-wake");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-wake"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        promptSuggestions: Effect.succeed(options?.promptSuggestions === true),
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "subagent.updated") {
              yield* Queue.offer(subagentReceipts, event);
            }
            if (event.type === "turn.terminal") {
              yield* Queue.offer(terminalReceipts, event);
            }
            if (event.type === "runtime_request.updated") {
              yield* Queue.offer(runtimeRequestReceipts, event);
            }
            if (event.type === "plan.updated") {
              yield* Queue.offer(planReceipts, event);
            }
            if (event.type === "provider_thread.updated") {
              yield* Queue.offer(providerThreadReceipts, event);
            }
            if (event.type === "turn_item.updated" && event.turnItem.type === "system_notice") {
              yield* Queue.offer(systemNoticeReceipts, event);
            }
            yield* changes.notify;
          }),
        ),
        Effect.forkScoped,
      );
      if (runtime.hasPendingBackgroundWork === undefined) {
        throw new Error("Claude adapter runtime must expose hasPendingBackgroundWork.");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const terminalEvents = () =>
        events.filter(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            {
              type: "turn.terminal";
            }
          > => event.type === "turn.terminal",
        );
      return {
        adapter,
        attachmentsDir,
        runtime,
        providerThread,
        threadId,
        sdkMessages,
        processQueues,
        offerAndWait,
        offeredMessages,
        promptUuid: (index: number) => {
          const uuid = offeredMessages[index]?.uuid;
          if (uuid === undefined) throw new Error(`No prompt offered at index ${index}.`);
          return uuid;
        },
        permissionModeChanges,
        renameCalls,
        liveSelectionChanges,
        continuationRequests,
        continuationReceipts,
        events,
        terminalReceipts,
        subagentReceipts,
        systemNoticeReceipts,
        runtimeRequestReceipts,
        planReceipts,
        providerThreadReceipts,
        getOpenedOptions: () => openedOptions,
        terminalEvents,
        hasPendingBackgroundWork,
        until: changes.until,
        awaitTerminal: (count: number) => changes.until(() => terminalEvents().length >= count),
        awaitContinuation: (count: number) =>
          changes.until(() => continuationRequests.length >= count),
      };
    });
  const makeWakeHarness = makeWakeHarnessWithOptions();
  it.effect.each([
    {
      name: "fails a /compact the usage limit stopped",
      limited: true,
      compaction: "failed",
      compact: true,
      status: "failed",
    },
    {
      name: "completes an unlimited failed /compact",
      limited: false,
      compaction: "failed",
      compact: true,
      status: "completed",
    },
    {
      name: "completes a successful limited /compact",
      limited: true,
      compaction: "success",
      compact: true,
      status: "completed",
    },
    {
      name: "completes a failed automatic compaction",
      limited: true,
      compaction: "failed",
      compact: false,
      status: "completed",
    },
  ] as const)("$name", ({ name, limited, compaction, compact, status }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      const resetsAt = 1791991200;
      const compactError =
        "Error during compaction: You've hit your session limit · resets 5:20pm (Europe/Berlin).";
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make(`attempt-claude-compaction-${name}`),
          text: compact ? "/compact" : "Continue.",
          attachments: [],
        }),
      );
      // Failed /compact reports success without a terminal reason; status frames carry outcomes, including automatic compaction.
      const result = makeResultFrame({
        uuid: "00000000-0000-4000-8000-000000000613",
        result: compact ? "" : "Done.",
        numTurns: compact ? 0 : 1,
        terminalReason: null,
      });
      yield* Queue.offerAll(harness.sdkMessages, [
        ...(limited
          ? [
              claudeSdkFrame({
                type: "rate_limit_event",
                rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt },
                uuid: "00000000-0000-4000-8000-000000000611",
                session_id: WAKE_NATIVE_SESSION,
              }),
            ]
          : []),
        claudeSdkFrame({
          type: "system",
          subtype: "status",
          status: "compacting",
          uuid: "00000000-0000-4000-8000-000000000610",
          session_id: WAKE_NATIVE_SESSION,
        }),
        claudeSdkFrame({
          type: "system",
          subtype: "status",
          status: null,
          compact_result: compaction,
          ...(compaction === "failed"
            ? { compact_error: limited ? compactError : "Not enough messages to compact." }
            : {}),
          uuid: "00000000-0000-4000-8000-000000000612",
          session_id: WAKE_NATIVE_SESSION,
        }),
        claudeSdkFrame({
          type: "system",
          subtype: "informational",
          content: "Compaction finished; turn continues.",
          level: "warning",
          uuid: "00000000-0000-4000-8000-000000000614",
          session_id: WAKE_NATIVE_SESSION,
        }),
      ]);
      yield* Queue.take(harness.systemNoticeReceipts);
      const updates = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "compaction"
          ? [event.turnItem]
          : [],
      );
      assert.lengthOf(updates, 2);
      const [running, settled] = updates;
      assert.equal(running?.status, "running");
      assert.equal(settled?.status, compaction === "success" ? "completed" : "failed");
      assert.equal(
        settled?.type === "compaction" ? settled.summary : undefined,
        compaction === "failed"
          ? limited
            ? compactError
            : "Not enough messages to compact."
          : undefined,
      );
      assert.equal(settled?.id, running?.id);
      assert.equal(settled?.ordinal, running?.ordinal);
      assert.deepEqual(settled?.startedAt, running?.startedAt);
      assert.isNotNull(settled?.completedAt);
      assert.isEmpty(harness.terminalEvents());
      yield* Queue.offerAll(
        harness.sdkMessages,
        compact
          ? [
              // Claude Code echoes the command's stdout as a synthetic assistant message.
              claudeSdkFrame({
                ...makeAssistantTextFrame({
                  uuid: "00000000-0000-4000-8000-000000000615",
                  text: "Compacted.",
                }),
                local_command_source: "<local-command-stdout>Compacted.</local-command-stdout>",
              }),
              claudeSdkFrame({ ...result, local_command: "compact" }),
            ]
          : [result],
      );
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.deepEqual(
        harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "compaction"
            ? [event.turnItem]
            : [],
        ),
        updates,
      );
      assert.equal(terminal.status, status);
      assert.equal(
        harness.events.some(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        ),
        !compact,
      );
      if (terminal.status !== "failed") return;
      assert.equal(terminal.failure.class, "usage_limit");
      assert.equal(terminal.failure.message, compactError);
      assert.equal(
        terminal.failure.resetAt,
        DateTime.formatIso(DateTime.makeUnsafe(resetsAt * 1000)),
      );
    }).pipe(Effect.provide(layerAdapterTest)),
  );
  const usageStreamFrame = (event: unknown, parentToolUseId: string | null = null) =>
    claudeSdkFrame({
      type: "stream_event",
      event,
      parent_tool_use_id: parentToolUseId,
      session_id: WAKE_NATIVE_SESSION,
      uuid: "usage-stream-frame",
    });
  const usageSnapshotFrame = (id: string, uuid: string, usage: unknown) =>
    claudeSdkFrame({
      type: "assistant",
      message: {
        model: "claude-sonnet-4-6",
        id,
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "Working." }],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
      parent_tool_use_id: null,
      uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  const zeroUsage = {
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
  const reportedContextTokens = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
    events.flatMap((event) =>
      event.type === "provider_turn.updated" && event.providerTurn.tokenUsage
        ? [event.providerTurn.tokenUsage.usedTokens]
        : [],
    );
  const claudeContextUsage = {
    categories: [
      { id: "system_prompt", name: "System prompt", tokens: 3000, color: "", kind: "used" },
      { id: "system_tools", name: "System tools", tokens: 9000, color: "", kind: "used" },
      { id: "mcp_tools", name: "MCP tools", tokens: 5000, color: "", kind: "used" },
      { id: "mcp_tools_deferred", name: "MCP tools", tokens: 20000, color: "", kind: "deferred" },
      { id: "mcp_instructions", name: "MCP instructions", tokens: 100, color: "", kind: "used" },
      { id: "memory_files", name: "Memory files", tokens: 1200, color: "", kind: "used" },
      { id: "messages", name: "Messages", tokens: 800, color: "", kind: "used" },
      { id: "autocompact_buffer", name: "Buffer", tokens: 33000, color: "", kind: "buffer" },
      { id: "free_space", name: "Free space", tokens: 900000, color: "", kind: "free" },
    ],
    totalTokens: 19100,
    maxTokens: 1000000,
    rawMaxTokens: 1000000,
    percentage: 2,
    gridRows: [],
    model: "claude-haiku-5-5",
    memoryFiles: [],
    mcpTools: [
      { name: "thread_read", serverName: "t3-code", tokens: 1500, isLoaded: true },
      { name: "request_secret", serverName: "t3-code", tokens: 500 },
      { name: "thread_send", serverName: "t3-code", tokens: 900, isLoaded: false },
      { name: "search", serverName: "docs", tokens: 3000, isLoaded: true },
    ],
    agents: [],
    isAutoCompactEnabled: true,
    apiUsage: null,
  } satisfies SDKControlGetContextUsageResponse;
  it.effect.each([
    {
      name: "attaches Claude's in-window categories at turn end, with T3 tools split out",
      getContextUsage: Effect.succeed(claudeContextUsage),
      timesOut: false,
      breakdowns: [
        [
          { kind: "system_prompt", tokens: 3000 },
          { kind: "system_tools", tokens: 9000 },
          { kind: "mcp_tools", tokens: 3000 },
          { kind: "other", tokens: 100 },
          { kind: "memory_files", tokens: 1200 },
          { kind: "messages", tokens: 800 },
          { kind: "t3_tools", tokens: 2000 },
        ],
      ] satisfies ReadonlyArray<ContextBreakdown>,
    },
    {
      name: "keeps plain usage when Claude cannot report categories",
      getContextUsage: contextUsageUnsupported,
      timesOut: false,
      breakdowns: [] satisfies ReadonlyArray<ContextBreakdown>,
    },
    {
      name: "completes the turn when Claude's context summary never responds",
      getContextUsage: Effect.never,
      timesOut: true,
      breakdowns: [] satisfies ReadonlyArray<ContextBreakdown>,
    },
  ])("$name", ({ getContextUsage, timesOut, breakdowns }) =>
    Effect.gen(function* () {
      const contextRequested = yield* Deferred.make<void>();
      const harness = yield* makeWakeHarnessWithOptions({
        getContextUsage: Deferred.succeed(contextRequested, undefined).pipe(
          Effect.andThen(getContextUsage),
        ),
      });
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-context-breakdown"),
          text: "Continue.",
          attachments: [],
        }),
      );
      const usage = { ...zeroUsage, input_tokens: 19000, output_tokens: 100 };
      yield* Queue.offer(
        harness.sdkMessages,
        usageStreamFrame({ type: "message_start", message: { id: "msg_breakdown", usage } }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000690", result: "OK" }),
      );
      yield* Deferred.await(contextRequested);
      if (timesOut) yield* TestClock.adjust("2 seconds");
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "completed");
      const usages = harness.events.flatMap((event) =>
        event.type === "provider_turn.updated" && event.providerTurn.tokenUsage
          ? [event.providerTurn.tokenUsage]
          : [],
      );
      assert.deepEqual(
        usages.map((tokenUsage) => tokenUsage.usedTokens),
        [19100, ...breakdowns.map(() => 19100)],
      );
      assert.deepEqual(
        usages.flatMap((tokenUsage) => (tokenUsage.breakdown ? [tokenUsage.breakdown] : [])),
        breakdowns,
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
  it.effect("rejects a steer that arrives while waiting for the final context summary", () =>
    Effect.gen(function* () {
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const contextRequested = yield* Deferred.make<void>();
      const releaseContext = yield* Deferred.make<SDKControlGetContextUsageResponse>();
      const harness = yield* makeWakeHarnessWithOptions({
        getContextUsage: Deferred.succeed(contextRequested, undefined).pipe(
          Effect.andThen(Deferred.await(releaseContext)),
        ),
      });
      const input = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make("attempt-steer-context-summary-race"),
        text: "Continue.",
        attachments: [],
      });
      yield* harness.runtime.startTurn(input);
      const usage = { ...zeroUsage, input_tokens: 19000, output_tokens: 100 };
      yield* Queue.offer(
        harness.sdkMessages,
        usageStreamFrame({ type: "message_start", message: { id: "msg_steer_race", usage } }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000691", result: "OK" }),
      );
      yield* Deferred.await(contextRequested);
      const steer = yield* harness.runtime
        .steerTurn({
          threadId: harness.threadId,
          runId: input.runId,
          providerThread: harness.providerThread,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${input.attemptId}`,
          }),
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("steer-during-context-summary"),
            text: "Too late.",
            attachments: [],
          },
        })
        .pipe(Effect.result);
      assert.equal(steer._tag, "Failure");
      assert.lengthOf(harness.offeredMessages, 1);
      yield* Deferred.succeed(releaseContext, claudeContextUsage);
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "completed");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
  it.effect.each([400, undefined])(
    "merges stream usage and clears categories after compaction to %s",
    (postTokens) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions({
          settings: { ...DEFAULT_CLAUDE_SETTINGS, autoCompactWindow: "150000" },
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-merged-stream-usage"),
            text: "Continue.",
            attachments: [],
          }),
        );
        const startUsage = {
          input_tokens: 10,
          output_tokens: 1,
          cache_creation_input_tokens: 200,
          cache_read_input_tokens: 1000,
        };
        const frames = [
          usageStreamFrame({
            type: "message_start",
            message: { id: "msg_native", usage: startUsage },
          }),
          usageSnapshotFrame("msg_native", "00000000-0000-4000-8000-000000000680", startUsage),
          usageStreamFrame({
            type: "message_delta",
            delta: { stop_reason: null, stop_sequence: null },
            usage: { input_tokens: null, output_tokens: 20 },
          }),
          usageStreamFrame({
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: {
              input_tokens: 25,
              output_tokens: 50,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 1000,
            },
          }),
          usageSnapshotFrame("msg_native", "00000000-0000-4000-8000-000000000681", startUsage),
          claudeSdkFrame({
            type: "system",
            subtype: "compact_boundary",
            compact_metadata: {
              trigger: "auto",
              pre_tokens: 1075,
              ...(postTokens === undefined ? {} : { post_tokens: postTokens }),
            },
            uuid: "00000000-0000-4000-8000-000000000682",
            session_id: WAKE_NATIVE_SESSION,
          }),
          usageSnapshotFrame("msg_native", "00000000-0000-4000-8000-000000000684", startUsage),
          usageStreamFrame({
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { input_tokens: null, output_tokens: 60 },
          }),
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000683", result: "Done." }),
        ];
        for (const frame of frames) yield* Queue.offer(harness.sdkMessages, frame);
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "completed");
        assert.deepEqual(reportedContextTokens(harness.events), [
          1211,
          1230,
          1075,
          postTokens ?? 1075,
        ]);
        assert.deepEqual(
          harness.events.flatMap((event) =>
            event.type === "provider_turn.updated" && event.providerTurn.tokenUsage
              ? [event.providerTurn.tokenUsage.breakdown]
              : [],
          ),
          [undefined, undefined, undefined, []],
        );
        assert.deepEqual(
          harness.events.flatMap((event) =>
            event.type === "provider_turn.updated" && event.providerTurn.tokenUsage
              ? [event.providerTurn.tokenUsage.autoCompactThreshold]
              : [],
          ),
          [117000, 117000, 117000, 117000],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  const providerThreadRosterEvents = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
  ) =>
    events.filter(
      (
        event,
      ): event is Extract<
        ProviderAdapter.ProviderAdapterV2Event,
        {
          type: "provider_thread.updated";
        }
      > => event.type === "provider_thread.updated",
    );
  it.effect.each([
    { teardown: "before Stop" as const },
    { teardown: "during Stop's interrupt write" as const },
  ])("Stop with session teardown $teardown does not fail on the closed CLI", ({ teardown }) =>
    Effect.gen(function* () {
      const sessionScope = yield* Scope.make();
      let queryClosed = false;
      const harness = yield* makeWakeHarnessWithOptions({
        close: (sdkMessages) =>
          Effect.sync(() => {
            queryClosed = true;
          }).pipe(Effect.andThen(Queue.shutdown(sdkMessages))),
        interrupt: Effect.suspend(() =>
          teardown === "before Stop" ? Effect.void : Scope.close(sessionScope, Exit.void),
        ).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              queryClosed
                ? Effect.fail(
                    new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                      method: "interrupt",
                      cause: new Error("ProcessTransport is not ready for writing"),
                    }),
                  )
                : Effect.void,
            ),
          ),
        ),
      }).pipe(Scope.provide(sessionScope));
      const now = yield* DateTime.now;
      const attemptId = RunAttemptId.make("attempt-claude-closed-scope-stop");
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId,
          text: "Hand this thread off to a worktree.",
          attachments: [],
        }),
      );
      // A workspace handoff detaches the session, closing its scope while the turn streams.
      if (teardown === "before Stop") {
        yield* Scope.close(sessionScope, Exit.void);
        assert.isTrue(queryClosed);
      }
      const interrupted = yield* Effect.exit(
        harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${attemptId}`,
          }),
          requestRuntimeRestart: true,
        }),
      );
      assert.isTrue(Exit.isSuccess(interrupted), String(interrupted));
      assert.isTrue(queryClosed);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
  it.effect("a settled Stop leaves a turn that replaced the closing process alone", () =>
    Effect.gen(function* () {
      const changes = yield* makeChangeSignal;
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-v2-settled-stop-replaced-",
      });
      const processQueues: Array<Queue.Queue<SDKMessage>> = [];
      const firstCloseRequested = yield* Deferred.make<void>();
      const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }).pipe(Effect.andThen(changes.notify)),
        },
        queryRunner: {
          allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
          open: () =>
            Effect.gen(function* () {
              const sdkMessages = yield* Queue.unbounded<SDKMessage>();
              const isFirstProcess = processQueues.length === 0;
              processQueues.push(sdkMessages);
              return {
                messages: Stream.fromQueue(sdkMessages),
                offer: () => Effect.void,
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                getContextUsage: contextUsageUnsupported,
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: isFirstProcess
                  ? Deferred.succeed(firstCloseRequested, undefined).pipe(Effect.asVoid)
                  : Queue.shutdown(sdkMessages),
              };
            }),
          forkSession: () => Effect.die("unused forkSession"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-settled-stop-replaced");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-settled-stop"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
          }).pipe(Effect.andThen(changes.notify)),
        ),
        Effect.forkScoped,
      );
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die("Claude adapter runtime must expose hasPendingBackgroundWork.");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const terminals = () => events.filter((event) => event.type === "turn.terminal");
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-settled-stop-replaced-a"),
          text: "Run the build in the background.",
          attachments: [],
        }),
      );
      yield* Queue.offer(processQueues[0]!, wakeTaskStarted);
      yield* Queue.offer(processQueues[0]!, turnOneResult);
      yield* changes.until(() => terminals().length === 1);
      const settledThread = providerThreadRosterEvents(events).at(-1)?.providerThread;
      const settledTurn = terminals()[0];
      assert.equal(settledThread?.pendingBackgroundTasks?.[0]?.taskId, WAKE_TASK_ID);
      const stop = yield* runtime
        .interruptTurn({
          providerThread: settledThread ?? providerThread,
          providerTurnId: settledTurn!.providerTurnId,
          requestRuntimeRestart: true,
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(firstCloseRequested);
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread: { ...providerThread, status: "active" },
          now,
          attemptId: RunAttemptId.make("attempt-claude-settled-stop-replaced-b"),
          text: "Start another background build.",
          attachments: [],
          providerTurnOrdinal: 2,
          modelSelection: {
            ...CLAUDE_TEST_MODEL_SELECTION,
            model: "claude-haiku-4-5-20251001",
          },
        }),
      );
      assert.lengthOf(processQueues, 2);
      const replacementTaskId = "replacement-task";
      yield* Queue.offer(
        processQueues[1]!,
        claudeSdkFrame({
          ...wakeTaskStarted,
          task_id: replacementTaskId,
          uuid: "00000000-0000-4000-8000-000000000905",
        }),
      );
      yield* changes.until(
        () =>
          providerThreadRosterEvents(events).at(-1)?.providerThread.pendingBackgroundTasks?.[0]
            ?.taskId === replacementTaskId,
      );
      yield* Queue.shutdown(processQueues[0]!);
      yield* Fiber.join(stop);
      assert.isTrue(yield* hasPendingBackgroundWork);
      yield* yieldTicks(50);
      const latestThread = providerThreadRosterEvents(events).at(-1)?.providerThread;
      assert.equal(latestThread?.status, "active");
      assert.deepEqual(
        latestThread?.pendingBackgroundTasks?.map((task) => task.taskId),
        [replacementTaskId],
      );
      yield* Queue.offer(
        processQueues[1]!,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000906",
          result: "Started another build.",
        }),
      );
      yield* changes.until(() => terminals().length === 2);
      yield* Queue.offer(
        processQueues[1]!,
        claudeSdkFrame({
          ...wakeNotification,
          task_id: replacementTaskId,
          uuid: "00000000-0000-4000-8000-000000000907",
        }),
      );
      yield* Queue.offer(
        processQueues[1]!,
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000000908",
          text: WAKE_ASSISTANT_TEXT,
        }),
      );
      yield* changes.until(() => continuationRequests.length === 1);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
  it.effect(
    "clears the replaced sibling native thread roster when openQuery switches processes",
    () =>
      Effect.gen(function* () {
        const changes = yield* makeChangeSignal;
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-v2-sibling-replace-",
        });
        const nativeIds = ["native-thread-roster-a", "native-thread-roster-b"] as const;
        let allocateIndex = 0;
        // A shared queue would hide sibling process death on replacement.
        const processQueues: Array<{
          readonly nativeThreadId: string;
          readonly queue: Queue.Queue<SDKMessage>;
        }> = [];
        const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          resolveSettings: resolveTestSettings,
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          random: yield* SecureRandom.SecureRandom,
          idAllocator,
          continuationRequests: {
            offer: () => Effect.void,
          },
          queryRunner: {
            allocateSessionId: Effect.sync(() => {
              const next =
                nativeIds[allocateIndex] ?? `native-thread-roster-extra-${allocateIndex}`;
              allocateIndex += 1;
              return next;
            }),
            open: (openInput) =>
              Effect.gen(function* () {
                const nativeThreadId = openInput.options.sessionId ?? openInput.options.resume;
                if (typeof nativeThreadId !== "string" || nativeThreadId.length === 0) {
                  return yield* Effect.die("openQuery must supply a native session id");
                }
                const queue = yield* Queue.unbounded<SDKMessage>();
                processQueues.push({ nativeThreadId, queue });
                return {
                  messages: Stream.fromQueue(queue),
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: () => Effect.void,
                  renameSession: () => Effect.void,
                  backgroundTasks: () => Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  getContextUsage: contextUsageUnsupported,
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Queue.shutdown(queue),
                };
              }),
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const appThreadA = ThreadId.make("thread-claude-roster-a");
        const appThreadB = ThreadId.make("thread-claude-roster-b");
        const runtime = yield* adapter.openSession({
          threadId: appThreadA,
          providerSessionId: ProviderSessionId.make("provider-session-claude-sibling-replace"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThreadA = yield* runtime.ensureThread({
          threadId: appThreadA,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThreadB = yield* runtime.ensureThread({
          threadId: appThreadB,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        assert.notEqual(
          providerThreadA.nativeThreadRef?.nativeId,
          providerThreadB.nativeThreadRef?.nativeId,
        );
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }).pipe(Effect.andThen(changes.notify)),
          ),
          Effect.forkScoped,
        );
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die("Claude adapter runtime must expose hasPendingBackgroundWork.");
        }
        if (runtime.hasPendingBackgroundWorkForThread === undefined) {
          return yield* Effect.die(
            "Claude adapter runtime must expose hasPendingBackgroundWorkForThread.",
          );
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const hasPendingBackgroundWorkForThread = runtime.hasPendingBackgroundWorkForThread;
        const now = yield* DateTime.now;
        const taskA = "task-roster-a";
        const taskB = "task-roster-b";
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: appThreadA,
            providerThread: providerThreadA,
            now,
            attemptId: RunAttemptId.make("attempt-roster-iso-a"),
            text: "Background work on A.",
            attachments: [],
          }),
        );
        assert.equal(processQueues.length, 1);
        const processA = processQueues[0]!;
        yield* Queue.offer(
          processA.queue,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: taskA,
            tool_use_id: "toolu-roster-a",
            description: "work on A",
            is_backgrounded: true,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000000301",
            session_id: nativeIds[0],
          }),
        );
        yield* Queue.offer(
          processA.queue,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000302",
            result: "A settled with background work.",
          }),
        );
        yield* changes.until(() =>
          events.some(
            (event) =>
              event.type === "turn.terminal" &&
              event.providerThreadId === providerThreadA.id &&
              event.status === "completed",
          ),
        );
        const rosterAAfterSettle = providerThreadRosterEvents(events).findLast(
          (event) => event.providerThread.id === providerThreadA.id,
        )?.providerThread.pendingBackgroundTasks;
        assert.deepEqual(rosterAAfterSettle ?? [], [
          {
            taskId: taskA,
            description: "work on A",
            kind: "command",
            nativeItemId: "toolu-roster-a",
          },
        ]);
        assert.isTrue(yield* hasPendingBackgroundWork);
        assert.isTrue(yield* hasPendingBackgroundWorkForThread(providerThreadA));
        assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadB));
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: appThreadB,
            providerThread: { ...providerThreadB, status: "active" },
            now,
            attemptId: RunAttemptId.make("attempt-roster-iso-b"),
            text: "Background work on B.",
            attachments: [],
          }),
        );
        assert.equal(processQueues.length, 2);
        yield* changes.until(() =>
          providerThreadRosterEvents(events).some(
            (event) =>
              event.providerThread.id === providerThreadA.id &&
              event.providerThread.status === "idle" &&
              (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
          ),
        );
        assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadA));
        const processB = processQueues[1]!;
        yield* Queue.offer(
          processB.queue,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: taskB,
            tool_use_id: "toolu-roster-b",
            description: "work on B",
            is_backgrounded: true,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000000303",
            session_id: nativeIds[1],
          }),
        );
        yield* changes.until(() =>
          providerThreadRosterEvents(events).some(
            (event) =>
              event.providerThread.id === providerThreadB.id &&
              (event.providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
          ),
        );
        assert.isTrue(yield* hasPendingBackgroundWorkForThread(providerThreadB));
        assert.isTrue(yield* hasPendingBackgroundWork);
        assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadA));
        yield* Queue.offer(
          processB.queue,
          claudeSdkFrame({
            type: "result",
            subtype: "error_during_execution",
            duration_ms: 10,
            duration_api_ms: 10,
            is_error: true,
            num_turns: 1,
            result: "B failed",
            stop_reason: "end_turn",
            total_cost_usd: 0,
            usage: {
              input_tokens: 1,
              output_tokens: 1,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
            modelUsage: {},
            permission_denials: [],
            errors: ["B failed"],
            terminal_reason: "model_error",
            uuid: "00000000-0000-4000-8000-000000000304",
            session_id: nativeIds[1],
          }),
        );
        yield* changes.until(() =>
          events.some(
            (event) =>
              event.type === "turn.terminal" &&
              event.providerThreadId === providerThreadB.id &&
              event.status === "failed",
          ),
        );
        const rosterBAfterFail = providerThreadRosterEvents(events).findLast(
          (event) => event.providerThread.id === providerThreadB.id,
        )?.providerThread.pendingBackgroundTasks;
        assert.deepEqual(rosterBAfterFail ?? [], [
          {
            taskId: taskB,
            description: "work on B",
            kind: "command",
            nativeItemId: "toolu-roster-b",
          },
        ]);
        assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadA));
        assert.isTrue(yield* hasPendingBackgroundWorkForThread(providerThreadB));
        assert.isTrue(yield* hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  it.effect.each(["full-access", "approval-required"] as const)(
    "keeps a queued wake turn's tool callback with its continuation in %s mode",
    (runtimeMode) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode,
          interactionMode: "default",
          cwd: "/workspace",
        });
        const firstAttempt = RunAttemptId.make("attempt-claude-wake-callback-1");
        const userAttempt = RunAttemptId.make("attempt-claude-wake-callback-2");
        const continuationAttempt = RunAttemptId.make("attempt-claude-wake-callback-3");
        const planToolUseId = "toolu_01WakePlanExitPlanMode";
        const planMarkdown = "# Wake plan\n\n1. Report the background result.";
        const stamp = (frame: SDKMessage, promptIndex: number) =>
          claudeSdkFrame({
            ...frame,
            user_message_uuid: harness.promptUuid(promptIndex),
          });
        const runOf = (attemptId: RunAttemptId) => RunId.make(`run-${attemptId}`);
        const planToolUse = claudeSdkFrame({
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            id: "msg_wake_plan",
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: planToolUseId,
                name: "ExitPlanMode",
                input: { plan: planMarkdown },
              },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000741",
          session_id: WAKE_NATIVE_SESSION,
        });
        const planToolResult = claudeSdkFrame({
          type: "user",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: planToolUseId,
                content:
                  "The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.",
                is_error: true,
              },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000742",
          session_id: WAKE_NATIVE_SESSION,
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: firstAttempt,
            text: "Run the build in the background.",
            attachments: [],
            runtimePolicy,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, stamp(wakeTaskStarted, 0));
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000740", result: "STARTED" }),
            0,
          ),
        );
        yield* harness.awaitTerminal(1);
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: userAttempt,
            text: "Reply with exactly: USER_REPLY",
            attachments: [],
            runtimePolicy,
            providerTurnOrdinal: 2,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        // The SDK asks for permission only after streaming the tool_use.
        yield* harness.offerAndWait(planToolUse);
        const canUseTool = harness.getOpenedOptions()?.canUseTool;
        assert.isFunction(canUseTool);
        const callback = yield* Effect.promise(() =>
          canUseTool!(
            "ExitPlanMode",
            { plan: planMarkdown },
            {
              signal: new AbortController().signal,
              toolUseID: planToolUseId,
              requestId: "request-wake-plan",
            },
          ),
        );
        assert.equal(callback?.behavior, "deny");
        assert.include(
          callback?.behavior === "deny" ? callback.message : "",
          "The client captured your proposed plan",
        );
        yield* Queue.offer(harness.sdkMessages, planToolResult);
        yield* Queue.offer(harness.sdkMessages, wakeResult);
        yield* harness.awaitContinuation(1);
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeAssistantTextFrame({
              uuid: "00000000-0000-4000-8000-000000000743",
              text: "USER_REPLY",
            }),
            1,
          ),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000744",
              result: "USER_REPLY",
            }),
            1,
          ),
        );
        yield* harness.awaitTerminal(2);
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: continuationAttempt,
            text: "Background task completed.",
            attachments: [],
            runtimePolicy,
            providerTurnOrdinal: 3,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* harness.awaitTerminal(3);
        const latestItems = new Map(
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" ? [[String(event.turnItem.id), event.turnItem]] : [],
          ),
        );
        const planTool = [...latestItems.values()].find(
          (item) => item.type === "dynamic_tool" && item.nativeItemRef?.nativeId === planToolUseId,
        );
        const proposedPlans = [...latestItems.values()].filter(
          (item) => item.type === "proposed_plan",
        );
        const plans = harness.events.flatMap((event) =>
          event.type === "plan.updated" && event.plan.kind === "proposed_plan" ? [event.plan] : [],
        );
        const planToolRuns = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === planToolUseId &&
          event.turnItem.type === "dynamic_tool"
            ? [event.turnItem.runId]
            : [],
        );
        assert.isNotEmpty(planToolRuns);
        assert.isTrue(planToolRuns.every((runId) => runId === runOf(continuationAttempt)));
        assert.equal(planTool?.runId, runOf(continuationAttempt));
        assert.lengthOf(proposedPlans, 1);
        assert.equal(proposedPlans[0]?.runId, runOf(continuationAttempt));
        assert.isTrue(plans.length > 0);
        assert.isTrue(plans.every((plan) => plan.runId === runOf(continuationAttempt)));
        const userRunItems = [...latestItems.values()].filter(
          (item) => item.runId === runOf(userAttempt),
        );
        assert.deepEqual(
          userRunItems.map((item) => item.type),
          ["assistant_message"],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  const makeSubagentAssistantFrames = (input: {
    readonly parentToolUseId: string;
    readonly uuid: string;
    readonly messageId?: string;
    readonly text?: string;
    readonly bashToolUseId?: string;
  }): ReadonlyArray<SDKMessage> =>
    [
      ...(input.text === undefined ? [] : [{ type: "text", text: input.text }]),
      ...(input.bashToolUseId === undefined
        ? []
        : [
            {
              type: "tool_use",
              id: input.bashToolUseId,
              name: "Bash",
              input: { command: "git log -5" },
            },
          ]),
    ].map((block, index) =>
      claudeSdkFrame({
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6",
          id: input.messageId ?? `msg_${input.uuid}`,
          type: "message",
          role: "assistant",
          content: [block],
        },
        parent_tool_use_id: input.parentToolUseId,
        uuid: index === 0 ? input.uuid : `${input.uuid}:${index}`,
        session_id: WAKE_NATIVE_SESSION,
      }),
    );
  const makeSubagentToolResultFrame = (input: {
    readonly parentToolUseId: string;
    readonly uuid: string;
    readonly toolUseId: string;
  }) =>
    claudeSdkFrame({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: input.toolUseId, content: "ok" }],
      },
      parent_tool_use_id: input.parentToolUseId,
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  it.effect("re-opens a resumed subagent whose task_started races past settle", () =>
    Effect.gen(function* () {
      const SUBAGENT_TASK_ID = "task-resume-postsettle";
      const SUBAGENT_TOOL_USE_ID = "toolu-resume-postsettle";
      const RESUME_TOOL_USE_ID = "toolu-resume-postsettle-sendmessage";
      const FIRST_SUMMARY = "Answered early.";
      const SECOND_SUMMARY = "RESUME_SETTLE_DONE";
      const subagentTaskStarted = claudeSdkFrame({
        type: "system",
        subtype: "task_started",
        task_id: SUBAGENT_TASK_ID,
        tool_use_id: SUBAGENT_TOOL_USE_ID,
        description: "Sleep then echo done token",
        subagent_type: "general-purpose",
        task_type: "local_agent",
        prompt: "Run the shell command, then return exactly RESUME_SETTLE_DONE.",
        uuid: "00000000-0000-4000-8000-000000000501",
        session_id: WAKE_NATIVE_SESSION,
      });
      const firstNotification = claudeSdkFrame({
        type: "system",
        subtype: "task_notification",
        task_id: SUBAGENT_TASK_ID,
        tool_use_id: SUBAGENT_TOOL_USE_ID,
        status: "completed",
        output_file: "/tmp/task-resume-postsettle.output",
        summary: FIRST_SUMMARY,
        uuid: "00000000-0000-4000-8000-000000000502",
        session_id: WAKE_NATIVE_SESSION,
      });
      const resumeTaskStarted = claudeSdkFrame({
        type: "system",
        subtype: "task_started",
        task_id: SUBAGENT_TASK_ID,
        tool_use_id: RESUME_TOOL_USE_ID,
        description: "Sleep then echo done token",
        is_backgrounded: true,
        task_type: "local_agent",
        uuid: "00000000-0000-4000-8000-000000000505",
        session_id: WAKE_NATIVE_SESSION,
      });
      const secondNotification = claudeSdkFrame({
        type: "system",
        subtype: "task_notification",
        task_id: SUBAGENT_TASK_ID,
        tool_use_id: RESUME_TOOL_USE_ID,
        status: "completed",
        output_file: "/tmp/task-resume-postsettle.output",
        summary: SECOND_SUMMARY,
        uuid: "00000000-0000-4000-8000-000000000506",
        session_id: WAKE_NATIVE_SESSION,
      });
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      const subagentEvents = () =>
        harness.events.filter(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            {
              type: "subagent.updated";
            }
          > => event.type === "subagent.updated",
        );
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-9a"),
          text: "Spawn a background subagent and stop.",
          attachments: [],
        }),
      );
      yield* Queue.offer(harness.sdkMessages, subagentTaskStarted);
      yield* harness.until(() => subagentEvents().length >= 1);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000503",
          result: "Spawned the subagent in the background.",
        }),
      );
      yield* harness.awaitTerminal(1);
      yield* Queue.offer(harness.sdkMessages, firstNotification);
      yield* harness.awaitContinuation(1);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000504",
          result: "The subagent answered early.",
        }),
      );
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-9b"),
          text: "Background task completed.",
          attachments: [],
          providerTurnOrdinal: 2,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );
      yield* harness.awaitTerminal(2);
      assert.equal(subagentEvents().at(-1)?.subagent.status, "completed");
      assert.equal(subagentEvents().at(-1)?.subagent.result, FIRST_SUMMARY);
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            id: "msg_resume_postsettle_sendmessage",
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: RESUME_TOOL_USE_ID,
                name: "SendMessage",
                input: {
                  to: SUBAGENT_TASK_ID,
                  summary: "Resume the subagent",
                  message: "Continue and return the token.",
                },
              },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000508",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(harness.sdkMessages, resumeTaskStarted);
      const resumeAck = {
        success: true,
        message: `Resuming agent ${SUBAGENT_TASK_ID.slice(0, 7)}`,
        resumedAgentId: SUBAGENT_TASK_ID,
        pin: { id: SUBAGENT_TASK_ID, name: SUBAGENT_TASK_ID, ref: "42ab31" },
      };
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "user",
          message: {
            role: "user",
            content: [
              {
                tool_use_id: RESUME_TOOL_USE_ID,
                type: "tool_result",
                content: [
                  {
                    type: "text",
                    text: encodeJsonString(resumeAck),
                  },
                ],
              },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000509",
          session_id: WAKE_NATIVE_SESSION,
          tool_use_result: resumeAck,
        }),
      );
      for (const frame of [
        ...makeSubagentAssistantFrames({
          parentToolUseId: SUBAGENT_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000961",
          text: "RESUMED_WORK",
          bashToolUseId: "toolu-resume-postsettle-bash",
        }),
        makeSubagentToolResultFrame({
          parentToolUseId: SUBAGENT_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000962",
          toolUseId: "toolu-resume-postsettle-bash",
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* Queue.offer(harness.sdkMessages, secondNotification);
      yield* harness.awaitContinuation(2);
      assert.equal(harness.continuationRequests[1]?.detail, SECOND_SUMMARY);
      assert.isTrue(yield* harness.hasPendingBackgroundWork);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000507",
          result: "The subagent finished with RESUME_SETTLE_DONE.",
        }),
      );
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-9c"),
          text: "Background task completed.",
          attachments: [],
          providerTurnOrdinal: 3,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );
      yield* harness.awaitTerminal(3);
      const statuses = subagentEvents().map((event) => event.subagent.status);
      const firstCompleted = statuses.indexOf("completed");
      const reopenedIndex = statuses.lastIndexOf("running");
      assert.isAbove(reopenedIndex, firstCompleted);
      assert.isNull(subagentEvents()[reopenedIndex]?.subagent.result);
      assert.equal(subagentEvents()[reopenedIndex]?.subagent.runId, "run-attempt-claude-wake-9c");
      const nodeStatuses = harness.events
        .filter(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            {
              type: "node.updated";
            }
          > =>
            event.type === "node.updated" &&
            event.node.kind === "subagent" &&
            event.node.nativeItemRef?.nativeId === SUBAGENT_TASK_ID,
        )
        .map((event) => event.node.status);
      assert.isAbove(nodeStatuses.lastIndexOf("running"), nodeStatuses.indexOf("completed"));
      const finalSubagent = subagentEvents().at(-1)?.subagent;
      assert.equal(finalSubagent?.status, "completed");
      assert.equal(finalSubagent?.result, SECOND_SUMMARY);
      assert.equal(finalSubagent?.runId, "run-attempt-claude-wake-9c");
      const reopenIndex = harness.events.findIndex(
        (event) =>
          event.type === "subagent.updated" &&
          event.subagent.status === "running" &&
          event.subagent.runId === "run-attempt-claude-wake-9c",
      );
      assert.isAtLeast(reopenIndex, 0);
      const resumedWorkIndexes = harness.events.flatMap((event, index) =>
        event.type === "message.updated" && event.message.text === "RESUMED_WORK" ? [index] : [],
      );
      assert.lengthOf(resumedWorkIndexes, 1);
      assert.isAbove(resumedWorkIndexes[0] ?? -1, reopenIndex);
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
  it.effect("resets Waiting roster and wake eligibility when the CLI process is replaced", () =>
    Effect.gen(function* () {
      const changes = yield* makeChangeSignal;
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-v2-process-reset-",
      });
      const processQueues: Array<Queue.Queue<SDKMessage>> = [];
      const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }).pipe(Effect.andThen(changes.notify)),
        },
        queryRunner: {
          allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
          open: () =>
            Effect.gen(function* () {
              const sdkMessages = yield* Queue.unbounded<SDKMessage>();
              processQueues.push(sdkMessages);
              return {
                messages: Stream.fromQueue(sdkMessages),
                offer: () => Effect.void,
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                getContextUsage: contextUsageUnsupported,
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Queue.shutdown(sdkMessages),
              };
            }),
          forkSession: () => Effect.die("unused forkSession"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-process-reset");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-process-reset"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
          }).pipe(Effect.andThen(changes.notify)),
        ),
        Effect.forkScoped,
      );
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die("Claude adapter runtime must expose hasPendingBackgroundWork.");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-process-reset-a"),
          text: "Run the build in the background.",
          attachments: [],
        }),
      );
      assert.equal(processQueues.length, 1);
      const firstProcess = processQueues[0]!;
      yield* Queue.offer(firstProcess, wakeTaskStarted);
      yield* Queue.offer(
        firstProcess,
        claudeSdkFrame({
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [],
          uuid: "00000000-0000-4000-8000-000000000603",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(firstProcess, turnOneResult);
      yield* changes.until(() => events.some((event) => event.type === "turn.terminal"));
      assert.isFalse(yield* hasPendingBackgroundWork);
      const alternateModel = CLAUDE_TEST_RESTART_MODEL_SELECTION;
      const activeProviderThread = {
        ...providerThread,
        status: "active" as const,
      } satisfies OrchestrationV2ProviderThread;
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread: activeProviderThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-process-reset-b"),
          text: "Continue after process restart.",
          attachments: [],
          providerTurnOrdinal: 2,
          modelSelection: alternateModel,
        }),
      );
      assert.equal(processQueues.length, 2);
      yield* changes.until(() =>
        providerThreadRosterEvents(events).some(
          (event) =>
            event.providerThread.status === "active" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0 &&
            event.providerThread.updatedAt !== undefined,
        ),
      );
      assert.isFalse(yield* hasPendingBackgroundWork);
      const emptyActiveRosterEvents = providerThreadRosterEvents(events).filter(
        (event) =>
          event.providerThread.status === "active" &&
          (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
      );
      assert.isAtLeast(emptyActiveRosterEvents.length, 1);
      assert.deepEqual(
        emptyActiveRosterEvents.at(-1)?.providerThread.pendingBackgroundTasks ?? [],
        [],
      );
      assert.equal(emptyActiveRosterEvents.at(-1)?.providerThread.status, "active");
      const secondProcess = processQueues[1]!;
      yield* Queue.offer(secondProcess, wakeNotification);
      yield* yieldTicks(50);
      assert.lengthOf(continuationRequests, 0);
      yield* Queue.offer(
        secondProcess,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000602",
          result: "Process restart turn finished.",
        }),
      );
      yield* changes.until(
        () => events.filter((event) => event.type === "turn.terminal").length === 2,
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
  it.effect(
    "preserves buffered local_bash notification classification across model/policy query replacement",
    () =>
      Effect.gen(function* () {
        const changes = yield* makeChangeSignal;
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-v2-buffer-replace-",
        });
        const processQueues: Array<Queue.Queue<SDKMessage>> = [];
        const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          resolveSettings: resolveTestSettings,
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          random: yield* SecureRandom.SecureRandom,
          idAllocator,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }).pipe(Effect.andThen(changes.notify)),
          },
          queryRunner: {
            allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
            open: () =>
              Effect.gen(function* () {
                const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                processQueues.push(sdkMessages);
                return {
                  messages: Stream.fromQueue(sdkMessages),
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: () => Effect.void,
                  renameSession: () => Effect.void,
                  backgroundTasks: () => Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  getContextUsage: contextUsageUnsupported,
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Queue.shutdown(sdkMessages),
                };
              }),
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-buffer-replace");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-buffer-replace"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }).pipe(Effect.andThen(changes.notify)),
          ),
          Effect.forkScoped,
        );
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die("Claude adapter runtime must expose hasPendingBackgroundWork.");
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-buffer-replace-a"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        assert.equal(processQueues.length, 1);
        const firstProcess = processQueues[0]!;
        yield* Queue.offer(firstProcess, wakeTaskStarted);
        yield* Queue.offer(firstProcess, turnOneResult);
        yield* changes.until(() => events.some((event) => event.type === "turn.terminal"));
        assert.isTrue(yield* hasPendingBackgroundWork);
        yield* Queue.offer(firstProcess, wakeNotification);
        yield* yieldTicks(50);
        assert.lengthOf(continuationRequests, 0);
        const alternateModel = CLAUDE_TEST_RESTART_MODEL_SELECTION;
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread: { ...providerThread, status: "active" },
            now,
            attemptId: RunAttemptId.make("attempt-claude-buffer-replace-user"),
            text: "Switch model while background work completes.",
            attachments: [],
            providerTurnOrdinal: 2,
            modelSelection: alternateModel,
          }),
        );
        assert.equal(processQueues.length, 2);
        const secondProcess = processQueues[1]!;
        yield* Queue.offer(
          secondProcess,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000701",
            result: "User turn finished after model switch.",
          }),
        );
        yield* changes.until(
          () => events.filter((event) => event.type === "turn.terminal").length === 2,
        );
        assert.isFalse(yield* hasPendingBackgroundWork);
        assert.lengthOf(continuationRequests, 0);
        yield* Queue.offer(secondProcess, wakeResult);
        yield* changes.until(() => continuationRequests.length === 1);
        assert.equal(continuationRequests[0]?.detail, WAKE_SUMMARY);
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread: { ...providerThread, status: "active" },
            now,
            attemptId: RunAttemptId.make("attempt-claude-buffer-replace-cont"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 3,
            modelSelection: alternateModel,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* changes.until(
          () => events.filter((event) => event.type === "turn.terminal").length === 3,
        );
        assert.isTrue(
          events.some(
            (event) => event.type === "message.updated" && event.message.text === WAKE_RESULT_TEXT,
          ),
        );
        assert.isFalse(
          events.some(
            (event) =>
              event.type === "subagent.updated" ||
              (event.type === "node.updated" && event.node.kind === "subagent"),
          ),
        );
        assert.isFalse(
          events.some(
            (event) =>
              event.type !== "provider_thread.updated" &&
              JSON.stringify(event).includes(WAKE_TASK_ID),
          ),
        );
        assert.isFalse(yield* hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  it.effect("refuses a thinking change that would kill a running background subagent", () =>
    Effect.gen(function* () {
      const changes = yield* makeChangeSignal;
      const SUBAGENT_TASK_ID = "task-model-change-running-subagent";
      const SUBAGENT_TOOL_USE_ID = "toolu-model-change-running-subagent";
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-v2-model-change-running-subagent-",
      });
      const processQueues: Array<Queue.Queue<SDKMessage>> = [];
      const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        continuationRequests: { offer: () => Effect.void },
        queryRunner: {
          allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
          open: () =>
            Effect.gen(function* () {
              const sdkMessages = yield* Queue.unbounded<SDKMessage>();
              processQueues.push(sdkMessages);
              return {
                messages: Stream.fromQueue(sdkMessages),
                offer: () => Effect.void,
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                getContextUsage: contextUsageUnsupported,
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Queue.shutdown(sdkMessages),
              };
            }),
          forkSession: () => Effect.die("unused forkSession"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-model-change-running-subagent");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-claude-model-change-running-subagent",
        ),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
          }).pipe(Effect.andThen(changes.notify)),
        ),
        Effect.forkScoped,
      );
      const terminals = () => events.filter((event) => event.type === "turn.terminal");
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-model-change-running-subagent-a"),
          text: "Spawn a background subagent and stop.",
          attachments: [],
        }),
      );
      const firstProcess = processQueues[0]!;
      yield* Queue.offer(
        firstProcess,
        claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: SUBAGENT_TASK_ID,
          tool_use_id: SUBAGENT_TOOL_USE_ID,
          description: "Background research",
          subagent_type: "general-purpose",
          task_type: "local_agent",
          prompt: "Research, then report.",
          uuid: "00000000-0000-4000-8000-000000000901",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(
        firstProcess,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000902",
          result: "Spawned the subagent in the background.",
        }),
      );
      yield* changes.until(() => terminals().length === 1);
      const settledTurn = terminals()[0]!;
      assert.isFalse(yield* runtime.hasPendingBackgroundWorkForThread!(providerThread));
      assert.isTrue(
        yield* runtime.hasPendingBackgroundWorkForThread!(providerThread, {
          includeSubagents: true,
        }),
      );
      assert.isFalse(
        yield* runtime.hasPendingBackgroundWorkForThread!(
          {
            ...providerThread,
            nativeThreadRef: {
              ...providerThread.nativeThreadRef!,
              nativeId: "sibling-native-session",
            },
          },
          { includeSubagents: true },
        ),
      );
      const alternateModel = CLAUDE_TEST_RESTART_MODEL_SELECTION;
      const switchTurn = (attempt: string) =>
        runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread: { ...providerThread, status: "active" },
            now,
            attemptId: RunAttemptId.make(attempt),
            text: "Switch model while the subagent runs.",
            attachments: [],
            providerTurnOrdinal: 2,
            modelSelection: alternateModel,
          }),
        );
      const refused = yield* switchTurn("attempt-claude-model-change-running-subagent-b").pipe(
        Effect.flip,
      );
      assert.equal(
        makeProviderFailure({ cause: refused, class: "provider_error" }).message,
        new ClaudeAdapterV2.ClaudeBackgroundWorkBlocksQueryReplacementError().message,
      );
      assert.lengthOf(processQueues, 1);
      yield* runtime.interruptTurn({
        providerThread,
        providerTurnId: settledTurn.providerTurnId,
        requestRuntimeRestart: true,
      });
      yield* switchTurn("attempt-claude-model-change-running-subagent-c");
      assert.lengthOf(processQueues, 2);
      yield* Queue.offer(
        processQueues[1]!,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000903",
          result: "Switched model.",
        }),
      );
      yield* changes.until(() => terminals().length === 2);
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread: { ...providerThread, status: "active" },
          now,
          attemptId: RunAttemptId.make("attempt-claude-model-change-running-subagent-d"),
          text: "Switch back.",
          attachments: [],
          providerTurnOrdinal: 3,
        }),
      );
      assert.lengthOf(processQueues, 3);
    }).pipe(Effect.provide(layerAdapterTest)),
  );
  // regression: #20413 an unreadable append file must not tear down the running process
  it.effect("keeps the live process when its replacement cannot read the append file", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-append-replacement-",
      });
      const appendFile = (yield* Path.Path).join(cwd, "rules.md");
      yield* fileSystem.writeFileString(appendFile, "File sentinel\n");
      const processQueues: Array<Queue.Queue<SDKMessage>> = [];
      let closes = 0;
      const firstTurnTerminal = yield* Deferred.make<void>();
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: {
          ...DEFAULT_CLAUDE_SETTINGS,
          launchArgs: "--append-system-prompt-file rules.md",
        },
        environment: {},
        attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-append-replacement-attachments-",
        }),
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        continuationRequests: { offer: () => Effect.void },
        queryRunner: {
          allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
          open: () =>
            Effect.gen(function* () {
              const sdkMessages = yield* Queue.unbounded<SDKMessage>();
              processQueues.push(sdkMessages);
              return {
                messages: Stream.fromQueue(sdkMessages),
                offer: () => Effect.void,
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                getContextUsage: contextUsageUnsupported,
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Effect.sync(() => {
                  closes += 1;
                }).pipe(Effect.andThen(Queue.shutdown(sdkMessages))),
              };
            }),
          forkSession: () => Effect.die("unused forkSession"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd,
      });
      const threadId = ThreadId.make("thread-claude-append-replacement");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-append-replacement"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy,
      });
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          event.type === "turn.terminal"
            ? Deferred.succeed(firstTurnTerminal, undefined)
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-append-replacement-a"),
          text: "What is the sentinel?",
          attachments: [],
          runtimePolicy,
        }),
      );
      yield* Queue.offer(
        processQueues[0]!,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000a01",
          result: "File sentinel",
        }),
      );
      yield* Deferred.await(firstTurnTerminal);
      yield* fileSystem.remove(appendFile);
      // A thinking change cannot apply live, so this turn must replace the process.
      const refused = yield* runtime
        .startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread: { ...providerThread, status: "active" },
            now,
            attemptId: RunAttemptId.make("attempt-claude-append-replacement-b"),
            text: "Switch model.",
            attachments: [],
            providerTurnOrdinal: 2,
            modelSelection: CLAUDE_TEST_RESTART_MODEL_SELECTION,
            runtimePolicy,
          }),
        )
        .pipe(Effect.flip);
      assert.equal(
        makeProviderFailure({ cause: refused, class: "provider_error" }).message,
        new ClaudeAdapterV2.ClaudeAppendSystemPromptFileError({ path: appendFile }).message,
      );
      assert.lengthOf(processQueues, 1);
      assert.equal(closes, 0);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
  it.effect(
    "keeps the process and its roster when a model change meets a running background shell",
    () =>
      Effect.gen(function* () {
        const changes = yield* makeChangeSignal;
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-v2-replace-open-fail-",
        });
        let openCount = 0;
        const processQueues: Array<Queue.Queue<SDKMessage>> = [];
        const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          resolveSettings: resolveTestSettings,
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          random: yield* SecureRandom.SecureRandom,
          idAllocator,
          continuationRequests: {
            offer: () => Effect.void,
          },
          queryRunner: {
            allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
            open: () => {
              openCount += 1;
              if (openCount === 2) {
                return Effect.fail(
                  new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                    method: "open",
                    cause: "forced replacement open failure",
                  }),
                );
              }
              return Effect.gen(function* () {
                const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                processQueues.push(sdkMessages);
                return {
                  messages: Stream.fromQueue(sdkMessages),
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: () => Effect.void,
                  renameSession: () => Effect.void,
                  backgroundTasks: () => Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  getContextUsage: contextUsageUnsupported,
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Queue.shutdown(sdkMessages),
                };
              });
            },
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-replace-open-fail");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-replace-open-fail"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }).pipe(Effect.andThen(changes.notify)),
          ),
          Effect.forkScoped,
        );
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die("Claude adapter runtime must expose hasPendingBackgroundWork.");
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-replace-open-fail-a"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        assert.equal(processQueues.length, 1);
        yield* Queue.offer(processQueues[0]!, wakeTaskStarted);
        yield* Queue.offer(processQueues[0]!, turnOneResult);
        yield* changes.until(() => events.some((event) => event.type === "turn.terminal"));
        assert.isTrue(yield* hasPendingBackgroundWork);
        const alternateModel = CLAUDE_TEST_RESTART_MODEL_SELECTION;
        const failedStart = yield* runtime
          .startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-claude-replace-open-fail-b"),
              text: "Replace process but fail open.",
              attachments: [],
              providerTurnOrdinal: 2,
              modelSelection: alternateModel,
            }),
          )
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(failedStart));
        assert.equal(openCount, 1);
        assert.isTrue(yield* hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  // regression: #26082 a killed Claude process names its signal on the failed turn
  it.effect("names the signal that killed the Claude process on the failed turn", () =>
    Effect.gen(function* () {
      const changes = yield* makeChangeSignal;
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-v2-process-signal-",
      });
      const sdkMessages = yield* Queue.unbounded<
        SDKMessage,
        ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError
      >();
      const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        resolveSettings: resolveTestSettings,
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        queryRunner: {
          allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
          open: () =>
            Effect.succeed({
              messages: Stream.fromQueue(sdkMessages),
              offer: () => Effect.void,
              setModel: () => Effect.void,
              applyFlagSettings: () => Effect.void,
              setPermissionMode: () => Effect.void,
              renameSession: () => Effect.void,
              backgroundTasks: () => Effect.succeed(false),
              mcpServerStatus: Effect.succeed([]),
              readMcpResource: () => Effect.die("unexpected MCP resource read"),
              callMcpTool: () => Effect.die("unexpected MCP tool call"),
              mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
              mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
              reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
              listPermissionRules: Effect.die("unexpected permission rules read"),
              getContextUsage: contextUsageUnsupported,
              stopTask: () => Effect.void,
              interrupt: Effect.void,
              close: Queue.shutdown(sdkMessages),
            }),
          forkSession: () => Effect.die("unused forkSession"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-process-signal");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-process-signal"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
          }).pipe(Effect.andThen(changes.notify)),
        ),
        Effect.forkScoped,
      );
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-claude-process-signal"),
          text: "Write a long reply.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        sdkMessages,
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000026082",
          text: "Here is the first part",
        }),
      );
      // Mirrors ProcessTransport.getProcessExitError in @anthropic-ai/claude-agent-sdk.
      const processExit = Object.assign(
        new Error(
          "Claude Code process terminated by signal SIGABRT. stderr: fork failed: Resource temporarily unavailable",
        ),
        {
          telemetryMessage: "Claude Code process terminated by signal SIGABRT",
          errorClass: "process_killed_by_signal",
          signal: "SIGABRT",
        },
      );
      yield* Queue.fail(
        sdkMessages,
        new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
          method: "messages",
          cause: processExit,
        }),
      );
      yield* changes.until(() => events.some((event) => event.type === "turn.terminal"));
      const terminal = events.find((event) => event.type === "turn.terminal");
      assert.equal(terminal?.status, "failed");
      if (terminal?.status !== "failed") return;
      assert.include(terminal.failure.message, "Claude Code process terminated by signal SIGABRT");
      assert.notInclude(terminal.failure.message, "stderr");
      assert.equal(terminal.failure.code, "process_killed_by_signal");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
});
