import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  EnvironmentRegistry,
} from "@t3tools/client-runtime/connection";
import {
  createRuntimeCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  WS_METHODS,
  type ResourceTelemetryHistory,
  type ResourceTelemetrySnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  ENVIRONMENT_ID,
  answerRpc,
  fakeDriver,
  installFakeEnvironment,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { ResourceTelemetryDiagnostics } from "../components/settings/ResourceTelemetryDiagnostics";
import { connectionAtomRuntime, connectionDriverOverride } from "../connection/runtime";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";

const environmentId = ENVIRONMENT_ID;
const otherEnvironmentId = EnvironmentId.make("other");
const startError = "The resource monitor is not available.";
const historyError = "Resource history could not start.";

class MonitorError extends Schema.TaggedError<MonitorError>()("MonitorError", {
  message: Schema.String,
}) {}

function setup({ retryFails = false, holdRetry = false, pendingSnapshot = false } = {}) {
  const readAt = DateTime.makeUnsafe(0);
  const aggregate = {
    processCount: 0,
    currentCpuPercent: 0,
    cpuTimeMs: 0,
    currentRssBytes: 0,
    peakRssBytes: 0,
    ioReadBytes: 0,
    ioWriteBytes: 0,
    ioReadBytesPerSecond: 0,
    ioWriteBytesPerSecond: 0,
    processStarts: 0,
    processExits: 0,
  };
  const source = {
    status: "healthy" as const,
    lastSampleAt: Option.some(readAt),
    lastError: Option.none<string>(),
  };
  const snapshot: ResourceTelemetrySnapshot = {
    readAt,
    sampleIntervalMs: 1000,
    processes: [],
    groups: { backend: aggregate, electron: aggregate, monitor: aggregate, allT3: aggregate },
    power: {
      source: "unknown",
      idle: "unknown",
      idleSeconds: null,
      locked: "unknown",
      suspended: false,
      onBattery: "unknown",
      lowPowerMode: "unknown",
      thermalState: "unknown",
      stale: false,
      updatedAt: readAt,
    },
    speedLimitPercent: Option.none(),
    attribution: { readAt, entries: [] },
    health: {
      native: source,
      desktop: source,
      sidecarVersion: Option.none(),
      sidecarPid: Option.none(),
      restartCount: 1,
      collectionDurationMicros: 0,
      scannedProcessCount: 0,
      retainedProcessCount: 0,
      inaccessibleProcessCount: 0,
    },
  };
  const history: ResourceTelemetryHistory = {
    readAt,
    windowMs: 900000,
    bucketMs: 30000,
    sampleIntervalMs: 1000,
    retainedSampleCount: 0,
    buckets: [],
    topProcesses: [],
    health: snapshot.health,
  };
  let running = false;
  const historyReads = vi.fn<(key: string) => void>();
  const retry = vi.fn<(environmentId: EnvironmentId, input: unknown) => void>();
  const retryRelease = Deferred.makeUnsafe<void>();
  const liveSnapshot = Deferred.makeUnsafe<ResourceTelemetrySnapshot>();
  const previous = appAtomRegistry.get(connectionDriverOverride);
  appAtomRegistry.set(connectionDriverOverride, fakeDriver);
  const fixtures = new DisposableStack();
  fixtures.defer(() => appAtomRegistry.set(connectionDriverOverride, previous));
  fixtures.use(installFakeEnvironment([]));
  for (const id of [environmentId, otherEnvironmentId]) {
    fixtures.use(
      answerRpc(
        WS_METHODS.subscribeResourceTelemetry,
        () =>
          pendingSnapshot
            ? Stream.concat(Stream.fromEffect(Deferred.await(liveSnapshot)), Stream.never)
            : Stream.unwrap(
                Effect.sync(() =>
                  running && id === environmentId
                    ? Stream.concat(Stream.make(snapshot), Stream.never)
                    : Stream.fail(new MonitorError({ message: startError })),
                ),
              ),
        id,
      ),
    );
    fixtures.use(
      answerRpc(
        WS_METHODS.serverGetResourceTelemetryHistory,
        (input: { windowMs: number; bucketMs: number }) =>
          Effect.suspend(() => {
            historyReads(`${id}:${input.windowMs}`);
            return running && id === environmentId
              ? Effect.succeed({ ...history, windowMs: input.windowMs, bucketMs: input.bucketMs })
              : Effect.fail(new MonitorError({ message: historyError }));
          }),
        id,
      ),
    );
    fixtures.use(
      answerRpc(
        WS_METHODS.serverRetryResourceTelemetry,
        (input: unknown) =>
          Effect.gen(function* () {
            retry(id, input);
            if (holdRetry) yield* Deferred.await(retryRelease);
            if (retryFails) return yield* new MonitorError({ message: "Restart failed." });
            running = true;
            return { accepted: true, snapshot };
          }),
        id,
      ),
    );
  }
  return {
    snapshot,
    historyReads,
    retry,
    releaseRetry: () => Deferred.doneUnsafe(retryRelease, Effect.void),
    emit: (value: ResourceTelemetrySnapshot) =>
      Deferred.doneUnsafe(liveSnapshot, Effect.succeed(value)),
    [Symbol.dispose]: () => fixtures.dispose(),
  };
}

function view(selectedEnvironment: EnvironmentId = environmentId) {
  return (
    <AppAtomRegistryProvider>
      <ResourceTelemetryDiagnostics environmentId={selectedEnvironment} />
    </AppAtomRegistryProvider>
  );
}

async function connectOtherEnvironment(): Promise<AsyncDisposable> {
  const label = "Other fixture";
  const connectionId = "resource-telemetry-other";
  const target = new BearerConnectionTarget({
    environmentId: otherEnvironmentId,
    label,
    connectionId,
  });
  const registration = new BearerConnectionRegistration({
    target,
    profile: new BearerConnectionProfile({
      environmentId: otherEnvironmentId,
      label,
      connectionId,
      httpBaseUrl: window.location.origin,
      wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
    }),
    credential: new BearerConnectionCredential({ token: "browser-fixture" }),
  });
  const unmount = appAtomRegistry.mount(connectionAtomRuntime);
  const fixtureConnection = createRuntimeCommand(connectionAtomRuntime, {
    label: "resource telemetry fixture connection",
    execute: (operation: "register" | "remove") =>
      Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        if (operation === "remove") {
          yield* registry.remove(otherEnvironmentId);
          return;
        }
        if (!(yield* registry.register(registration))) {
          return yield* new MonitorError({
            message: "The second fixture environment was not registered.",
          });
        }
      }),
  });
  const run = async (operation: "register" | "remove") => {
    const result = await runAtomCommand(appAtomRegistry, fixtureConnection, operation);
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  };
  try {
    await run("register");
  } catch (error) {
    unmount();
    throw error;
  }
  return {
    async [Symbol.asyncDispose]() {
      try {
        await run("remove");
      } finally {
        unmount();
      }
    },
  };
}

describe("resource monitor retry", () => {
  it("clears the settings and history errors after a successful retry without remounting", async () => {
    using _fixture = setup();
    await using screen = await render(view());
    await expect.element(screen.getByText(startError, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(historyError, { exact: true })).toBeVisible();

    await screen.getByRole("button", { name: "Retry monitor" }).click();

    await expect.element(screen.getByText(startError, { exact: true })).not.toBeInTheDocument();
    await expect.element(screen.getByText(historyError, { exact: true })).not.toBeInTheDocument();
    await expect.element(screen.getByText("Native healthy", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Retry monitor" }))
      .not.toBeInTheDocument();
  });

  it.each([false, true])(
    "refreshes the changed history window only in the retry environment (switch environment: %s)",
    async (switchEnvironment) => {
      using fixture = setup({ holdRetry: true });
      await using screen = await render(view(environmentId));
      await expect.element(screen.getByText(historyError, { exact: true })).toBeVisible();
      await screen.getByRole("button", { name: "Retry monitor" }).click();
      await expect.element(screen.getByRole("button", { name: "Retry monitor" })).toBeDisabled();
      await using _other = switchEnvironment ? await connectOtherEnvironment() : undefined;
      const selectedEnvironment = switchEnvironment ? otherEnvironmentId : environmentId;
      if (switchEnvironment) await screen.rerender(view(selectedEnvironment));
      await screen.getByRole("button", { name: "5m", exact: true }).click();
      await expect.element(screen.getByText(historyError, { exact: true })).toBeVisible();
      const selectedKey = `${selectedEnvironment}:300000`;
      expect(
        appAtomRegistry.get(
          serverEnvironment.resourceTelemetryHistory({
            environmentId: selectedEnvironment,
            input: { windowMs: 300000, bucketMs: 15000 },
          }),
        )._tag,
      ).toBe("Failure");
      fixture.historyReads.mockClear();

      await act(() => fixture.releaseRetry());

      if (switchEnvironment) {
        await expect.element(screen.getByRole("button", { name: "Retry monitor" })).toBeEnabled();
        await expect.element(screen.getByText(historyError, { exact: true })).toBeVisible();
        expect(
          appAtomRegistry.get(
            serverEnvironment.resourceTelemetryHistory({
              environmentId: selectedEnvironment,
              input: { windowMs: 300000, bucketMs: 15000 },
            }),
          )._tag,
        ).toBe("Failure");
        expect(fixture.historyReads).not.toHaveBeenCalled();
      } else {
        await expect.element(screen.getByText(startError, { exact: true })).not.toBeInTheDocument();
        await expect
          .element(screen.getByText(historyError, { exact: true }))
          .not.toBeInTheDocument();
        expect(
          appAtomRegistry.get(
            serverEnvironment.resourceTelemetryHistory({
              environmentId: selectedEnvironment,
              input: { windowMs: 300000, bucketMs: 15000 },
            }),
          )._tag,
        ).toBe("Success");
        expect(fixture.historyReads.mock.calls.map(([key]) => key)).toEqual([selectedKey]);
        await screen.getByRole("button", { name: "15m", exact: true }).click();
        await expect
          .element(screen.getByText(historyError, { exact: true }))
          .not.toBeInTheDocument();
      }
      if (switchEnvironment) {
        await screen.rerender(view(environmentId));
        await expect
          .element(screen.getByText(historyError, { exact: true }))
          .not.toBeInTheDocument();
        await expect.element(screen.getByText("Native healthy", { exact: true })).toBeVisible();
      }
      expect(fixture.retry).toHaveBeenCalledExactlyOnceWith(environmentId, {});
    },
  );

  it("keeps the failed monitor and history errors visible when retry fails", async () => {
    using fixture = setup({ retryFails: true });
    await using screen = await render(view());
    await expect.element(screen.getByText(startError, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(historyError, { exact: true })).toBeVisible();

    await screen.getByRole("button", { name: "Retry monitor" }).click();

    await expect.element(screen.getByRole("button", { name: "Retry monitor" })).toBeEnabled();
    expect(fixture.retry).toHaveBeenCalledExactlyOnceWith(environmentId, {});
    await expect.element(screen.getByText(startError, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(historyError, { exact: true })).toBeVisible();
  });

  it("stops showing refresh as pending after the first live snapshot arrives", async () => {
    using fixture = setup({ pendingSnapshot: true });
    await using screen = await render(view());
    const refreshButton = screen.getByRole("button", { name: "Refresh resource telemetry" });
    await expect.element(refreshButton).toBeDisabled();

    await act(() => fixture.emit(fixture.snapshot));
    await expect.element(refreshButton).toBeEnabled();
  });

  it("stops showing refresh as pending after a live subscription error", async () => {
    using _fixture = setup();
    await using screen = await render(view());
    await expect.element(screen.getByText(startError, { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Refresh resource telemetry" }))
      .toBeEnabled();
  });
});

it.each([
  [1, 0, "1 start", "0 exits"],
  [2, 1, "2 starts", "1 exit"],
])(
  "pluralizes process starts and exits independently (%i, %i)",
  async (processStarts, processExits, starts, exits) => {
    using fixture = setup({ pendingSnapshot: true });
    const { groups } = fixture.snapshot;
    fixture.emit({
      ...fixture.snapshot,
      groups: { ...groups, allT3: { ...groups.allT3, processStarts, processExits } },
    });
    await using screen = await render(view());
    // Starts and exits are two lines here.
    await expect.element(screen.getByText(starts, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(exits, { exact: true })).toBeVisible();
  },
);

it("shows process counts, I/O totals and the process scan in German", async () => {
  using fixture = setup({ pendingSnapshot: true });
  const { groups, health } = fixture.snapshot;
  fixture.emit({
    ...fixture.snapshot,
    groups: {
      ...groups,
      backend: { ...groups.backend, processCount: 3 },
      electron: { ...groups.electron, processCount: 1 },
      allT3: { ...groups.allT3, ioReadBytes: 512, ioWriteBytes: 300 },
    },
    health: { ...health, scannedProcessCount: 40, retainedProcessCount: 12 },
  });
  await using screen = await render(view(), { locale: "de" });
  await expect.element(screen.getByText("3 Prozesse", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("1 Prozess", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("512 B beobachtet", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("300 B beobachtet", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("12/40 gespeichert", { exact: true })).toBeVisible();
});
