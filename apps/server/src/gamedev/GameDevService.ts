import { ProjectId } from "@t3tools/contracts";
import type {
  ActiveLeaseRecord,
  ActiveWorktreeRecord,
  DesignRuleRecord,
  GameDevSnapshot,
  GameVcsRevisionRecord,
  LineageEntityState,
  LineageRecord,
  MergeClashRecord,
} from "@t3tools/gamedev-contracts";
import {
  appendLineage,
  buildGameDevSnapshot,
  listLineageEntities,
  readLineage,
  type AppendLineageInput,
  findRulesForPaths,
  recordActiveLeaseTouch,
  recordGameVcsRevision,
} from "@t3tools/gamedev-core";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";

const SNAPSHOT_CACHE_TTL_MS = 15_000;

export class GameDevServiceError extends Schema.TaggedError<GameDevServiceError>()(
  "GameDevServiceError",
  {
    code: Schema.Literals(["invalid_workspace", "invalid_input", "operation_failed"]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export interface GameDevTargetInput {
  readonly projectId?: string | undefined;
  readonly cwd?: string | undefined;
  readonly refresh?: boolean | undefined;
}

export interface GameDevWhoIsTouchingResult {
  readonly workspaceRoot: string;
  readonly worktrees: ReadonlyArray<ActiveWorktreeRecord>;
  readonly clashes: ReadonlyArray<MergeClashRecord>;
  readonly leases: ReadonlyArray<ActiveLeaseRecord>;
}

export interface GameDevRecordLeaseInput {
  readonly projectId?: string | undefined;
  readonly cwd?: string | undefined;
  readonly threadId: string;
  readonly model: string;
  readonly worktree: string;
  readonly path: string;
  readonly assetId?: string | undefined;
  readonly ttlMs?: number | undefined;
}

export interface GameDevRecordRevisionInput {
  readonly projectId?: string | undefined;
  readonly cwd?: string | undefined;
  readonly assetId: string;
  readonly stage: GameVcsRevisionRecord["stage"];
  readonly authorModel?: string | undefined;
  readonly threadId?: string | undefined;
  readonly gitCommitSha?: string | undefined;
  readonly tripoProjectId?: string | undefined;
  readonly mayaApprovalToken?: string | undefined;
  readonly localOnlyLicense?: boolean | undefined;
  readonly note?: string | undefined;
  readonly blobHashes?: Readonly<Record<string, string>> | undefined;
}

interface CachedSnapshot {
  readonly cachedAtMs: number;
  readonly snapshot: GameDevSnapshot;
}

export class GameDevService extends Context.Service<
  GameDevService,
  {
    readonly snapshot: (
      input?: GameDevTargetInput,
    ) => Effect.Effect<GameDevSnapshot, GameDevServiceError>;
    readonly rulesForPaths: (
      input: GameDevTargetInput & { readonly paths: ReadonlyArray<string> },
    ) => Effect.Effect<ReadonlyArray<DesignRuleRecord>, GameDevServiceError>;
    readonly whoIsTouching: (
      input?: GameDevTargetInput,
    ) => Effect.Effect<GameDevWhoIsTouchingResult, GameDevServiceError>;
    readonly recordLeaseTouch: (
      input: GameDevRecordLeaseInput,
    ) => Effect.Effect<ActiveLeaseRecord, GameDevServiceError>;
    readonly recordRevision: (
      input: GameDevRecordRevisionInput,
    ) => Effect.Effect<GameVcsRevisionRecord, GameDevServiceError>;
    readonly appendLineage: (
      input: GameDevTargetInput & { readonly record: AppendLineageInput },
    ) => Effect.Effect<LineageRecord, GameDevServiceError>;
    readonly readLineage: (
      input: GameDevTargetInput & { readonly entity: string },
    ) => Effect.Effect<LineageEntityState, GameDevServiceError>;
    readonly listLineageEntities: (
      input?: GameDevTargetInput,
    ) => Effect.Effect<ReadonlyArray<string>, GameDevServiceError>;
  }
>()("t3/gamedev/GameDevService") {}

const isSameOrInside = (root: string, candidate: string, sep: string): boolean => {
  const normRoot = root.endsWith(sep) ? root.slice(0, -1) : root;
  const normCand = candidate.endsWith(sep) ? candidate.slice(0, -1) : candidate;
  return normCand === normRoot || normCand.startsWith(`${normRoot}${sep}`);
};

export const layer = Layer.effect(
  GameDevService,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const digest = yield* Digest.Digest;
    const random = yield* SecureRandom.SecureRandom;
    const cacheRef = yield* Ref.make(new Map<string, CachedSnapshot>());

    const provideCoreEnv = <A, E>(
      effect: Effect.Effect<
        A,
        E,
        | FileSystem.FileSystem
        | Path.Path
        | ChildProcessSpawner.ChildProcessSpawner
        | Digest.Digest
        | SecureRandom.SecureRandom
      >,
    ) =>
      effect.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(Digest.Digest, digest),
        Effect.provideService(SecureRandom.SecureRandom, random),
      );

    const resolveWorkspaceRoot = Effect.fn("GameDevService.resolveWorkspaceRoot")(function* (
      input?: GameDevTargetInput,
    ) {
      const projects = yield* projectStore.list().pipe(Effect.orElseSucceed(() => []));
      const allowedRoots = [
        ...projects.map((p) => path.resolve(p.workspaceRoot)),
        path.resolve(config.cwd),
      ];

      if (input?.projectId) {
        const matched = projects.find((p) => p.projectId === ProjectId.make(input.projectId!));
        if (matched) {
          return path.resolve(matched.workspaceRoot);
        }
        return yield* new GameDevServiceError({
          code: "invalid_workspace",
          message: `Unknown projectId: ${input.projectId}`,
        });
      }

      if (input?.cwd && input.cwd.trim().length > 0) {
        const resolved = path.resolve(input.cwd.trim());
        const allowed = allowedRoots.some((root) => isSameOrInside(root, resolved, path.sep));
        if (!allowed) {
          return yield* new GameDevServiceError({
            code: "invalid_workspace",
            message: "Requested workspace path is outside registered projects.",
          });
        }
        const exists = yield* fs.exists(resolved).pipe(Effect.orElseSucceed(() => false));
        if (!exists) {
          return yield* new GameDevServiceError({
            code: "invalid_workspace",
            message: "Requested workspace directory does not exist.",
          });
        }
        return resolved;
      }

      // Default to first registered project that has assets/registry.json, else first project, else config.cwd.
      for (const project of projects) {
        const root = path.resolve(project.workspaceRoot);
        const hasRegistry = yield* fs
          .exists(path.join(root, "assets/registry.json"))
          .pipe(Effect.orElseSucceed(() => false));
        if (hasRegistry) return root;
      }
      if (projects[0]) {
        return path.resolve(projects[0].workspaceRoot);
      }
      return path.resolve(config.cwd);
    });

    const invalidateCache = (workspaceRoot: string) =>
      Ref.update(cacheRef, (map) => {
        const next = new Map(map);
        next.delete(workspaceRoot);
        return next;
      });

    const snapshot = Effect.fn("GameDevService.snapshot")(function* (input?: GameDevTargetInput) {
      const workspaceRoot = yield* resolveWorkspaceRoot(input);
      const nowMs = (yield* DateTime.now).epochMilliseconds;

      if (!input?.refresh) {
        const cached = (yield* Ref.get(cacheRef)).get(workspaceRoot);
        if (cached && nowMs - cached.cachedAtMs < SNAPSHOT_CACHE_TTL_MS) {
          return cached.snapshot;
        }
      }

      const fresh = yield* provideCoreEnv(buildGameDevSnapshot(workspaceRoot)).pipe(
        Effect.mapError(
          (cause) =>
            new GameDevServiceError({
              code: "operation_failed",
              message: "Failed to build game-dev workspace snapshot.",
              cause,
            }),
        ),
      );

      yield* Ref.update(cacheRef, (map) => {
        const next = new Map(map);
        next.set(workspaceRoot, { cachedAtMs: nowMs, snapshot: fresh });
        return next;
      });
      return fresh;
    });

    const rulesForPaths = Effect.fn("GameDevService.rulesForPaths")(function* (
      input: GameDevTargetInput & { readonly paths: ReadonlyArray<string> },
    ) {
      const workspaceRoot = yield* resolveWorkspaceRoot(input);
      return yield* provideCoreEnv(findRulesForPaths(workspaceRoot, input.paths)).pipe(
        Effect.mapError(
          (cause) =>
            new GameDevServiceError({
              code: "operation_failed",
              message: "Failed to evaluate Design Handbook rules.",
              cause,
            }),
        ),
      );
    });

    const whoIsTouching = Effect.fn("GameDevService.whoIsTouching")(function* (
      input?: GameDevTargetInput,
    ) {
      const snap = yield* snapshot(input);
      return {
        workspaceRoot: snap.workspaceRoot,
        worktrees: snap.worktrees,
        clashes: snap.clashes,
        leases: snap.leases,
      } satisfies GameDevWhoIsTouchingResult;
    });

    const recordLeaseTouch = Effect.fn("GameDevService.recordLeaseTouch")(function* (
      input: GameDevRecordLeaseInput,
    ) {
      const workspaceRoot = yield* resolveWorkspaceRoot(input);
      const record = yield* provideCoreEnv(
        recordActiveLeaseTouch(workspaceRoot, {
          threadId: input.threadId,
          model: input.model,
          worktree: input.worktree,
          path: input.path,
          ...(input.assetId !== undefined ? { assetId: input.assetId } : {}),
          ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new GameDevServiceError({
              code: "operation_failed",
              message: "Failed to record advisory lease.",
              cause,
            }),
        ),
      );
      yield* invalidateCache(workspaceRoot);
      return record;
    });

    const recordRevision = Effect.fn("GameDevService.recordRevision")(function* (
      input: GameDevRecordRevisionInput,
    ) {
      const workspaceRoot = yield* resolveWorkspaceRoot(input);
      const record = yield* provideCoreEnv(
        recordGameVcsRevision(workspaceRoot, {
          assetId: input.assetId,
          stage: input.stage,
          ...(input.authorModel !== undefined ? { authorModel: input.authorModel } : {}),
          ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
          ...(input.gitCommitSha !== undefined ? { gitCommitSha: input.gitCommitSha } : {}),
          ...(input.tripoProjectId !== undefined ? { tripoProjectId: input.tripoProjectId } : {}),
          ...(input.mayaApprovalToken !== undefined
            ? { mayaApprovalToken: input.mayaApprovalToken }
            : {}),
          ...(input.localOnlyLicense !== undefined
            ? { localOnlyLicense: input.localOnlyLicense }
            : {}),
          ...(input.note !== undefined ? { note: input.note } : {}),
          ...(input.blobHashes !== undefined ? { blobHashes: input.blobHashes } : {}),
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new GameDevServiceError({
              code: "operation_failed",
              message:
                cause._tag === "GameVcsMissingBlobError"
                  ? cause.message
                  : "Failed to record GameVCS asset revision.",
              cause,
            }),
        ),
      );
      yield* invalidateCache(workspaceRoot);
      return record;
    });

    const lineageError =
      (fallback: string) => (cause: { readonly _tag: string; readonly message: string }) =>
        new GameDevServiceError({
          code:
            cause._tag === "GameVcsInvalidEntityError" || cause._tag === "SchemaError"
              ? "invalid_input"
              : "operation_failed",
          message:
            cause._tag === "GameVcsInvalidEntityError" || cause._tag === "SchemaError"
              ? cause.message
              : fallback,
          cause,
        });

    const appendLineageRecord = Effect.fn("GameDevService.appendLineage")(function* (
      input: GameDevTargetInput & { readonly record: AppendLineageInput },
    ) {
      const workspaceRoot = yield* resolveWorkspaceRoot(input);
      return yield* provideCoreEnv(appendLineage(workspaceRoot, input.record)).pipe(
        Effect.mapError(lineageError("Failed to append the lineage record.")),
      );
    });

    const readLineageState = Effect.fn("GameDevService.readLineage")(function* (
      input: GameDevTargetInput & { readonly entity: string },
    ) {
      const workspaceRoot = yield* resolveWorkspaceRoot(input);
      return yield* provideCoreEnv(readLineage(workspaceRoot, input.entity)).pipe(
        Effect.mapError(lineageError("Failed to read the lineage ledger.")),
      );
    });

    const listEntities = Effect.fn("GameDevService.listLineageEntities")(function* (
      input?: GameDevTargetInput,
    ) {
      const workspaceRoot = yield* resolveWorkspaceRoot(input);
      return yield* provideCoreEnv(listLineageEntities(workspaceRoot)).pipe(
        Effect.mapError(lineageError("Failed to list lineage entities.")),
      );
    });

    return GameDevService.of({
      snapshot,
      rulesForPaths,
      whoIsTouching,
      recordLeaseTouch,
      recordRevision,
      appendLineage: appendLineageRecord,
      readLineage: readLineageState,
      listLineageEntities: listEntities,
    });
  }),
).pipe(Layer.provide(Layer.merge(Digest.layerWebCrypto, SecureRandom.layerWebCrypto)));
