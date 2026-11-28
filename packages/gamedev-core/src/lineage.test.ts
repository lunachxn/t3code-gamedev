import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import { appendLineage, listLineageEntities, readLineage } from "./index.ts";

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  Digest.layerWebCrypto,
  SecureRandom.layerWebCrypto,
);

const sha1Of = (text: string) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    return Hex.encode(yield* digest.digest(Digest.sha1, new TextEncoder().encode(text)));
  });

const stage = (
  stageName: string,
  variant: string,
  extra: Partial<Parameters<typeof appendLineage>[1]> = {},
) => ({
  entity: "class.berserker",
  pipeline: "anim-import",
  stage: stageName,
  variant,
  tool: "scripts/anim/bake.py",
  status: "done" as const,
  by: "opus-5.5",
  inputs: [],
  outputs: [],
  ...extra,
});

describe("lineage ledger", () => {
  it.effect("reports a baked variant that was never uploaded, and inputs that changed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "lineage-" });
        yield* fs.makeDirectory(path.join(dir, "anims"));
        yield* fs.writeFileString(path.join(dir, "anims/base.fbx"), "base v1");
        yield* fs.writeFileString(path.join(dir, "anims/dax_look.fbx"), "dax v1");

        const baseInput = { path: "anims/base.fbx", sha1: yield* sha1Of("base v1") };
        const daxInput = { path: "anims/dax_look.fbx", sha1: yield* sha1Of("dax v1") };
        yield* appendLineage(dir, stage("bake", "base", { inputs: [baseInput], next: ["upload"] }));
        yield* appendLineage(
          dir,
          stage("upload", "base", {
            tool: "upload.ps1",
            outputs: [{ assetId: "rbxassetid://101" }],
            next: ["register"],
          }),
        );
        yield* appendLineage(dir, stage("register", "base", { tool: "register.luau" }));
        yield* appendLineage(
          dir,
          stage("bake", "dax_look", {
            inputs: [daxInput],
            next: ["upload"],
            thread: "thread-42",
          }),
        );
        yield* fs.writeFileString(path.join(dir, "anims/base.fbx"), "base v2");

        const state = yield* readLineage(dir, "class.berserker");
        expect(state.recordCount).toBe(4);
        expect(state.missing).toEqual([
          { pipeline: "anim-import", stage: "upload", variant: "dax_look", after: "bake" },
        ]);
        const baseBake = state.stages.find((s) => s.variant === "base" && s.stage === "bake");
        expect(baseBake?.staleInputs).toEqual(["anims/base.fbx"]);
        const daxBake = state.stages.find((s) => s.variant === "dax_look");
        expect(daxBake).toMatchObject({ staleInputs: [], thread: "thread-42" });
        expect(state.stages.find((s) => s.stage === "upload")?.outputs).toEqual([
          { assetId: "rbxassetid://101" },
        ]);
        expect(yield* listLineageEntities(dir)).toEqual(["class.berserker"]);
      }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect("keeps the last settled outputs when a re-run fails, and counts corrupt lines", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "lineage-" });
        yield* appendLineage(dir, stage("upload", "base", { outputs: [{ assetId: "rbx://1" }] }));
        yield* fs.writeFileString(
          path.join(dir, ".gamevcs/lineage/class.berserker.jsonl"),
          '{"ts":"2026-11-27T00:00:00Z","entity":"class.ber',
          { flag: "a" },
        );
        yield* fs.writeFileString(path.join(dir, ".gamevcs/lineage/class.berserker.jsonl"), "\n", {
          flag: "a",
        });
        yield* appendLineage(dir, stage("upload", "base", { status: "failed" }));

        const state = yield* readLineage(dir, "class.berserker");
        expect(state.skippedLines).toBe(1);
        expect(state.stages).toEqual([
          expect.objectContaining({ status: "failed", outputs: [{ assetId: "rbx://1" }] }),
        ]);
      }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect("refuses entity ids that could escape the ledger directory", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "lineage-" });
        const error = yield* readLineage(dir, "../secrets").pipe(Effect.flip);
        expect(error._tag).toBe("GameVcsInvalidEntityError");
        const appendError = yield* appendLineage(dir, {
          ...stage("bake", "base"),
          entity: "a/b",
        }).pipe(Effect.flip);
        expect(appendError._tag).toBe("GameVcsInvalidEntityError");
      }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps every line whole when ten writers append at once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "lineage-" });
        yield* Effect.forEach(
          Array.from({ length: 10 }, (_, writer) => writer),
          (writer) =>
            Effect.forEach(
              Array.from({ length: 100 }, (_, index) => index),
              (index) => appendLineage(dir, stage(`s${index}`, `w${writer}`)),
            ),
          { concurrency: "unbounded" },
        );
        const state = yield* readLineage(dir, "class.berserker", { checkInputs: false });
        expect(state.recordCount).toBe(1000);
        expect(state.skippedLines).toBe(0);
        expect(state.stages).toHaveLength(1000);
      }),
    ).pipe(Effect.provide(testLayer)),
  );
});
