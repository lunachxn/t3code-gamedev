import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import { recordGameVcsRevision, storeCasBlob, withAppendLock } from "./index.ts";

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  Digest.layerWebCrypto,
  SecureRandom.layerWebCrypto,
);

describe("GameVCS revisions", () => {
  it.live("gives concurrent revisions of one asset unique, gapless numbers", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gamevcs-rev-" });
        const revisions = yield* Effect.forEach(
          Array.from({ length: 20 }, (_, index) => index),
          () => recordGameVcsRevision(dir, { assetId: "class.berserker", stage: "tripo_raw" }),
          { concurrency: "unbounded" },
        );
        expect(revisions.map((rev) => rev.assetRev).toSorted((a, b) => a - b)).toEqual(
          Array.from({ length: 20 }, (_, index) => index + 1),
        );
      }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect("refuses a revision whose blob is not in the store", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gamevcs-blob-" });
        const stored = yield* storeCasBlob(dir, "anim-bytes");
        const missing = "0".repeat(64);

        const error = yield* recordGameVcsRevision(dir, {
          assetId: "class.berserker",
          stage: "tripo_raw",
          blobHashes: { idle: stored.sha256, run: missing },
        }).pipe(Effect.flip);
        expect(error._tag).toBe("GameVcsMissingBlobError");

        const traversal = yield* recordGameVcsRevision(dir, {
          assetId: "class.berserker",
          stage: "tripo_raw",
          blobHashes: { idle: "../../etc/passwd" },
        }).pipe(Effect.flip);
        expect(traversal._tag).toBe("GameVcsMissingBlobError");
      }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.live("reclaims a lock a crashed writer left behind", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gamevcs-lock-" });
        const file = path.join(dir, "ledger.jsonl");
        yield* fs.writeFileString(`${file}.lock`, "");
        // A minute old is past the 30 s staleness window.
        const old = DateTime.toDateUtc(DateTime.subtract(yield* DateTime.now, { minutes: 1 }));
        yield* fs.utimes(`${file}.lock`, old, old);

        const result = yield* withAppendLock(file, Effect.succeed("written"));
        expect(result).toBe("written");
        expect(yield* fs.exists(`${file}.lock`)).toBe(false);
      }),
    ).pipe(Effect.provide(testLayer)),
  );
});
