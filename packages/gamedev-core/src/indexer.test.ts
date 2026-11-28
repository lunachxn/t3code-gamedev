import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";
import {
  buildGameDevSnapshot,
  findRulesForPaths,
  listGameVcsRevisions,
  readActiveLeases,
  recordActiveLeaseTouch,
  recordGameVcsRevision,
  storeCasBlob,
} from "./index.ts";

const makeTempWorkspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gamedev-core-test-" });
  yield* fs.makeDirectory(path.join(dir, "assets"), { recursive: true });
  yield* fs.makeDirectory(path.join(dir, "src/ReplicatedStorage/Content"), { recursive: true });
  yield* fs.makeDirectory(path.join(dir, "src/ServerStorage/UILab/Stories"), { recursive: true });
  yield* fs.makeDirectory(path.join(dir, "docs/hyperplan"), { recursive: true });

  yield* fs.writeFileString(
    path.join(dir, "assets/registry.json"),
    JSON.stringify({
      assets: [
        {
          id: "armor.catalog",
          kind: "armor",
          what: "Armor catalog sets",
          path: "src/ReplicatedStorage/Content/ArmorCatalog.luau",
        },
        {
          id: "mapkit.bought",
          kind: "map-kit",
          what: "Bought store maps",
          path: "tmp/maps",
          local: true,
          licence: "bought; no redistribution",
          note: "Do not use Neon Spirit Realm.",
        },
      ],
    }),
  );
  yield* fs.writeFileString(
    path.join(dir, "src/ReplicatedStorage/Content/ArmorCatalog.luau"),
    "return { iron_knight = true }\n",
  );
  yield* fs.writeFileString(
    path.join(dir, "src/ReplicatedStorage/ArmorConsumer.luau"),
    "local ArmorCatalog = require(script.Parent.Content.ArmorCatalog)\nreturn ArmorCatalog\n",
  );
  yield* fs.writeFileString(
    path.join(dir, "src/ServerStorage/UILab/Stories/Bag.story.luau"),
    "return function() end\n",
  );
  yield* fs.writeFileString(
    path.join(dir, "AGENTS.md"),
    "Render-Prepare / FastCluster Guard\nNano Banana 2\n",
  );
  yield* fs.writeFileString(path.join(dir, "docs/GAME_UI.md"), "no AI-made packs\n");
  return dir;
});

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  Digest.layerWebCrypto,
  SecureRandom.layerWebCrypto,
);

describe("gamedev-core indexer & GameVCS CAS", () => {
  it.layer(testLayer)("gamedev-core", (it) => {
    it.effect("indexes assets, reverse Luau callers, ban notes, UI stories, and rules", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* makeTempWorkspace;
          const snap = yield* buildGameDevSnapshot(dir);
          expect(snap.stats.assetCollections).toBe(2);
          expect(snap.stats.uiStoryCount).toBe(1);

          const armor = snap.assets.find((a) => a.id === "armor.catalog");
          expect(armor?.usedBy).toContain("src/ReplicatedStorage/ArmorConsumer.luau");
          expect(armor?.status).toBe("mounted_live");

          const bought = snap.assets.find((a) => a.id === "mapkit.bought");
          expect(bought?.localOnly).toBe(true);
          expect(bought?.storageHome).toBe("local-kit");
          expect(bought?.notes[0]?.severity).toBe("ban");

          const uiRules = yield* findRulesForPaths(dir, [
            "src/ReplicatedStorage/UI/Game/Kit/Bag.luau",
          ]);
          expect(uiRules.some((r) => r.id === "D720-tempered-steel-ui")).toBe(true);
          expect(uiRules.some((r) => r.id === "perf-render-prepare-guard")).toBe(true);
        }),
      ),
    );

    it.effect("stores CAS blobs, increments GameVCS revisions, and expires TTL leases", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* makeTempWorkspace;
          const blob = yield* storeCasBlob(dir, "mesh-bytes", { localOnlyLicense: true });
          expect(blob.sha256.length).toBe(64);
          expect(yield* fs.exists(blob.objectPath)).toBe(true);

          const rev1 = yield* recordGameVcsRevision(dir, {
            assetId: "armor.iron_knight",
            stage: "refs_4view",
            blobHashes: { front: blob.sha256 },
            localOnlyLicense: true,
          });
          const rev2 = yield* recordGameVcsRevision(dir, {
            assetId: "armor.iron_knight",
            stage: "blender_fit",
            mayaApprovalToken: "tok_abc",
          });
          expect(rev1.assetRev).toBe(1);
          expect(rev2.assetRev).toBe(2);
          const allRevs = yield* listGameVcsRevisions(dir, "armor.iron_knight");
          expect(allRevs.length).toBe(2);

          yield* recordActiveLeaseTouch(dir, {
            threadId: "t-expired",
            model: "opus-5.5",
            worktree: "t/old",
            path: "src/Old.luau",
            ttlMs: -1_000,
          });
          yield* recordActiveLeaseTouch(dir, {
            threadId: "t-live",
            model: "gemini-4-neon",
            worktree: "t/live",
            path: "src/Live.luau",
            assetId: "armor.catalog",
            ttlMs: 60_000,
          });
          const leases = yield* readActiveLeases(dir);
          expect(leases.length).toBe(1);
          expect(leases[0]?.threadId).toBe("t-live");
        }),
      ),
    );
  });
});
