import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, vi } from "vite-plus/test";

import { isPrivateGitHubUpdate, readPrivateGitHubUpdateFeed } from "./PrivateGitHubUpdate.ts";

const { readKeychain } = vi.hoisted(() => ({ readKeychain: vi.fn() }));
vi.mock("node:child_process", () => ({
  execFile: readKeychain,
}));

const privateFeed = {
  provider: "github",
  owner: "example-owner",
  repo: "private-updates",
  private: "true",
};

describe("private GitHub desktop update feed", () => {
  it("only requests credentials for the dedicated private GitHub feed", () => {
    expect(isPrivateGitHubUpdate(privateFeed)).toBe(true);
    expect(isPrivateGitHubUpdate({ ...privateFeed, private: "false" })).toBe(false);
    expect(isPrivateGitHubUpdate({ ...privateFeed, host: "example.invalid" })).toBe(false);
    expect(isPrivateGitHubUpdate({ ...privateFeed, provider: "generic" })).toBe(false);
  });

  it.effect("passes the Keychain credential as an explicit provider token", () =>
    Effect.gen(function* () {
      readKeychain.mockImplementation((_file, _args, _options, callback) =>
        callback(null, { stdout: "github_pat_example\n" }),
      );
      const result = yield* readPrivateGitHubUpdateFeed(Option.some(privateFeed));
      expect(result).toEqual(
        Option.some({
          provider: "github",
          owner: "example-owner",
          repo: "private-updates",
          token: "github_pat_example",
        }),
      );
      expect(readKeychain).toHaveBeenCalledWith(
        "/usr/bin/security",
        [
          "find-generic-password",
          "-s",
          "com.t3tools.t3code.private-update",
          "-a",
          "example-owner/private-updates",
          "-w",
        ],
        expect.objectContaining({ timeout: 5_000 }),
        expect.any(Function),
      );
    }),
  );

  it.effect("rejects a classic token and handles an unavailable Keychain item", () =>
    Effect.gen(function* () {
      readKeychain.mockImplementationOnce((_file, _args, _options, callback) =>
        callback(null, { stdout: "ghp_example" }),
      );
      readKeychain.mockImplementationOnce((_file, _args, _options, callback) =>
        callback(new Error("Keychain item unavailable")),
      );
      expect(yield* readPrivateGitHubUpdateFeed(Option.some(privateFeed))).toEqual(Option.none());
      expect(yield* readPrivateGitHubUpdateFeed(Option.some(privateFeed))).toEqual(Option.none());
    }),
  );
});
