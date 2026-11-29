// @effect-diagnostics nodeBuiltinImport:off -- Bound Keychain subprocess output and suppress lookup errors.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const service = "com.t3tools.t3code.private-update";
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const segment = /^[A-Za-z0-9_.-]+$/;

export const isPrivateGitHubUpdate = (feed: Readonly<Record<string, string>>) =>
  feed.provider === "github" &&
  feed.private === "true" &&
  segment.test(feed.owner ?? "") &&
  segment.test(feed.repo ?? "") &&
  !feed.host &&
  !feed.protocol;

export const readPrivateGitHubUpdateFeed = (
  config: Option.Option<Readonly<Record<string, string>>>,
) =>
  Option.match(config, {
    onNone: () => Effect.succeedNone,
    onSome: (feed) =>
      !isPrivateGitHubUpdate(feed)
        ? Effect.succeedNone
        : Effect.tryPromise({
            try: () =>
              execFile(
                "/usr/bin/security",
                ["find-generic-password", "-s", service, "-a", `${feed.owner}/${feed.repo}`, "-w"],
                { timeout: 5_000, maxBuffer: 4_096 },
              ),
            catch: () => undefined,
          }).pipe(
            Effect.map(({ stdout }) => {
              const token = stdout.trim();
              return /^github_pat_[A-Za-z0-9_]+$/.test(token)
                ? Option.some({
                    provider: "github" as const,
                    owner: feed.owner!,
                    repo: feed.repo!,
                    token,
                  })
                : Option.none();
            }),
            Effect.orElseSucceed(Option.none),
          ),
  });
