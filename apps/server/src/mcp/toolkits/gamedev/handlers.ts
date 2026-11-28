import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as GameDevService from "../../../gamedev/GameDevService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { GameDevToolkit } from "./tools.ts";

const mapGameDevError = (error: GameDevService.GameDevServiceError) =>
  new OrchestratorMcpFailure({
    code: error.code === "operation_failed" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(GameDevToolkit, {
  gamedev_snapshot: McpToolAccess.reads(({ projectId, cwd, refresh }) =>
    Effect.gen(function* () {
      const service = yield* GameDevService.GameDevService;
      const snap = yield* service
        .snapshot({ projectId, cwd, refresh })
        .pipe(Effect.mapError(mapGameDevError));
      return {
        workspaceRoot: snap.workspaceRoot,
        generatedAt: snap.generatedAt,
        gitBranch: snap.gitBranch,
        gitHead: snap.gitHead,
        stats: snap.stats,
        planGaps: snap.planGaps,
        clashes: snap.clashes,
        rules: snap.rules,
      };
    }),
  ),
  gamedev_asset_search: McpToolAccess.reads(
    ({ projectId, cwd, query, kind, storageHome, localOnly, hasNotes }) =>
      Effect.gen(function* () {
        const service = yield* GameDevService.GameDevService;
        const snap = yield* service
          .snapshot({ projectId, cwd })
          .pipe(Effect.mapError(mapGameDevError));
        const q = query?.trim().toLowerCase() ?? "";
        const filtered = snap.assets.filter((asset) => {
          if (kind !== undefined && asset.kind !== kind) return false;
          if (storageHome !== undefined && asset.storageHome !== storageHome) return false;
          if (localOnly !== undefined && asset.localOnly !== localOnly) return false;
          if (hasNotes === true && asset.notes.length === 0) return false;
          if (hasNotes === false && asset.notes.length > 0) return false;
          if (q.length > 0) {
            const haystack = [
              asset.id,
              asset.name,
              asset.what,
              asset.repoPath ?? "",
              asset.studioPath ?? "",
              asset.source ?? "",
              ...asset.usedBy,
              ...asset.notes.map((n) => `${n.tag} ${n.excerpt}`),
            ]
              .join(" ")
              .toLowerCase();
            if (!haystack.includes(q)) return false;
          }
          return true;
        });
        return {
          workspaceRoot: snap.workspaceRoot,
          total: filtered.length,
          assets: filtered.slice(0, 50),
        };
      }),
  ),
  gamedev_asset_inspect: McpToolAccess.reads(({ projectId, cwd, assetId }) =>
    Effect.gen(function* () {
      const service = yield* GameDevService.GameDevService;
      const snap = yield* service
        .snapshot({ projectId, cwd })
        .pipe(Effect.mapError(mapGameDevError));
      const asset = snap.assets.find((a) => a.id === assetId);
      if (!asset) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Game asset not found: ${assetId}`,
        });
      }
      const revisions = snap.revisions.filter((r) => r.assetId === assetId);
      return {
        workspaceRoot: snap.workspaceRoot,
        asset,
        revisions,
      };
    }),
  ),
  gamedev_who_is_touching: McpToolAccess.reads(({ projectId, cwd, refresh }) =>
    Effect.gen(function* () {
      const service = yield* GameDevService.GameDevService;
      return yield* service
        .whoIsTouching({ projectId, cwd, refresh })
        .pipe(Effect.mapError(mapGameDevError));
    }),
  ),
  gamedev_record_touch: McpToolAccess.writesEnvironment(
    ({ projectId, cwd, path, model, worktree, assetId, ttlMs }, check) =>
      Effect.gen(function* () {
        yield* check;
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* GameDevService.GameDevService;
        return yield* service
          .recordLeaseTouch({
            projectId,
            cwd,
            threadId: scope.thread?.threadId ?? "mcp-client",
            model,
            worktree,
            path,
            assetId,
            ttlMs,
          })
          .pipe(Effect.mapError(mapGameDevError));
      }),
  ),
  gamedev_record_asset_revision: McpToolAccess.writesEnvironment(
    (
      {
        projectId,
        cwd,
        assetId,
        stage,
        authorModel,
        gitCommitSha,
        tripoProjectId,
        mayaApprovalToken,
        localOnlyLicense,
        note,
        blobHashes,
      },
      check,
    ) =>
      Effect.gen(function* () {
        yield* check;
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* GameDevService.GameDevService;
        return yield* service
          .recordRevision({
            projectId,
            cwd,
            assetId,
            stage,
            authorModel,
            threadId: scope.thread?.threadId,
            gitCommitSha,
            tripoProjectId,
            mayaApprovalToken,
            localOnlyLicense,
            note,
            blobHashes,
          })
          .pipe(Effect.mapError(mapGameDevError));
      }),
  ),
  gamedev_lineage_append: McpToolAccess.writesEnvironment(
    ({ projectId, cwd, by, inputs, outputs, ...record }, check) =>
      Effect.gen(function* () {
        yield* check;
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* GameDevService.GameDevService;
        return yield* service
          .appendLineage({
            projectId,
            cwd,
            record: {
              ...record,
              by: by ?? "agent",
              inputs: inputs ?? [],
              outputs: outputs ?? [],
              ...(scope.thread ? { thread: scope.thread.threadId } : {}),
            },
          })
          .pipe(Effect.mapError(mapGameDevError));
      }),
  ),
  gamedev_lineage_read: McpToolAccess.reads(({ projectId, cwd, entity }) =>
    Effect.gen(function* () {
      const service = yield* GameDevService.GameDevService;
      if (entity === undefined) {
        const entities = yield* service
          .listLineageEntities({ projectId, cwd })
          .pipe(Effect.mapError(mapGameDevError));
        return { entities };
      }
      const state = yield* service
        .readLineage({ projectId, cwd, entity })
        .pipe(Effect.mapError(mapGameDevError));
      return { state };
    }),
  ),
  gamedev_rules_for_paths: McpToolAccess.reads(({ projectId, cwd, paths }) =>
    Effect.gen(function* () {
      const service = yield* GameDevService.GameDevService;
      const rules = yield* service
        .rulesForPaths({ projectId, cwd, paths })
        .pipe(Effect.mapError(mapGameDevError));
      return { rules };
    }),
  ),
});
