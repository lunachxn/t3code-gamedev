import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as GameDevService from "./GameDevService.ts";

const makeTestLayer = (workspaceDir: string) =>
  GameDevService.layer.pipe(
    Layer.provide(ServerConfig.ServerConfig.layerTest(workspaceDir, workspaceDir)),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        list: () => Effect.succeed([]),
        get: () => Effect.succeedNone,
        findActiveByWorkspaceRoot: () => Effect.succeedNone,
        getShell: () => Effect.succeedNone,
        listShells: () => Effect.succeed([]),
        apply: () => Effect.void,
      }),
    ),
    Layer.provide(NodeServices.layer),
  );

describe("GameDevService", () => {
  it.layer(NodeServices.layer)("service operations", (it) => {
    it.effect(
      "indexes workspace, records leases and GameVCS revisions, and rejects outside cwds",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gamedev-svc-" });
            yield* fs.makeDirectory(path.join(dir, "assets"), { recursive: true });
            yield* fs.writeFileString(
              path.join(dir, "assets/registry.json"),
              JSON.stringify({
                assets: [
                  {
                    id: "vfx.sunyata_slash",
                    kind: "vfx",
                    what: "Sunyata slash flipbook",
                    path: "src/ReplicatedStorage/Content/Effects/Sunyata.rbxmx",
                  },
                ],
              }),
            );
            yield* fs.makeDirectory(path.join(dir, ".gamevcs/rules"), { recursive: true });
            yield* fs.writeFileString(
              path.join(dir, ".gamevcs/rules/perf.json"),
              JSON.stringify({
                id: "perf-render-prepare-guard",
                version: "v1",
                title: "No per-frame render writes",
                tier: "floor_blocker",
                appliesTo: ["src/**/*.luau"],
                summary: "Set render properties once on spawn.",
                sourcePath: "AGENTS.md",
              }),
            );

            yield* Effect.gen(function* () {
              const service = yield* GameDevService.GameDevService;
              const snap1 = yield* service.snapshot();
              expect(snap1.stats.assetCollections).toBe(1);
              expect(snap1.rules.some((r) => r.id === "perf-render-prepare-guard")).toBe(true);

              const lease = yield* service.recordLeaseTouch({
                threadId: "t-1",
                model: "opus-5.5",
                worktree: "t/vfx",
                path: "src/ReplicatedStorage/Content/Effects/Sunyata.rbxmx",
                assetId: "vfx.sunyata_slash",
              });
              expect(lease.assetId).toBe("vfx.sunyata_slash");

              const rev = yield* service.recordRevision({
                assetId: "vfx.sunyata_slash",
                stage: "studio_qa",
                authorModel: "gemini-4-neon",
                note: "Validated in VFX Forge",
              });
              expect(rev.assetRev).toBe(1);

              const snap2 = yield* service.snapshot();
              expect(snap2.stats.activeLeases).toBe(1);
              expect(snap2.stats.casRevisionCount).toBe(1);

              yield* service.appendLineage({
                record: {
                  entity: "vfx.sunyata_slash",
                  pipeline: "flipbook",
                  stage: "render",
                  variant: "base",
                  tool: "vfx-forge",
                  status: "done",
                  by: "gemini-4-neon",
                  inputs: [],
                  outputs: [],
                  next: ["upload"],
                },
              });
              const lineage = yield* service.readLineage({ entity: "vfx.sunyata_slash" });
              expect(lineage.missing.map((m) => m.stage)).toEqual(["upload"]);
              expect(yield* service.listLineageEntities()).toEqual(["vfx.sunyata_slash"]);
              const badEntity = yield* service
                .readLineage({ entity: "../escape" })
                .pipe(Effect.flip);
              expect(badEntity.code).toBe("invalid_input");

              const denied = yield* service.snapshot({ cwd: "/tmp" }).pipe(Effect.flip);
              expect(denied.code).toBe("invalid_workspace");
            }).pipe(Effect.provide(makeTestLayer(dir)));
          }),
        ),
    );
  });
});
