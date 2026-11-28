import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  ActiveLeaseRecord,
  ActiveWorktreeRecord,
  AssetStorageHome,
  DesignRuleRecord,
  GameAssetKind,
  GameAssetRecord,
  GameVcsRevisionRecord,
  GameVcsStage,
  LineageEntityState,
  LineageRecord,
  MergeClashRecord,
  PlanGapRecord,
} from "@t3tools/gamedev-contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as GameDevService from "../../../gamedev/GameDevService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    GameDevService.GameDevService,
  ],
};

const GameDevSnapshotTool = Tool.make("gamedev_snapshot", {
  ...shared,
  description:
    "Read a game-dev workspace's live cohesion snapshot: asset inventory stats, plan gaps, merge clashes, active worktrees, leases, and Design Handbook rules.",
  parameters: Schema.Struct({
    projectId: Schema.optionalKey(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    refresh: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    workspaceRoot: Schema.String,
    generatedAt: Schema.String,
    gitBranch: Schema.String,
    gitHead: Schema.String,
    stats: Schema.Struct({
      assetCollections: Schema.Int,
      totalModelNotes: Schema.Int,
      planGaps: Schema.Int,
      uiStoryCount: Schema.Int,
      activeWorktrees: Schema.Int,
      mergeClashes: Schema.Int,
      activeLeases: Schema.Int,
      casRevisionCount: Schema.Int,
    }),
    planGaps: Schema.Array(PlanGapRecord),
    clashes: Schema.Array(MergeClashRecord),
    rules: Schema.Array(DesignRuleRecord),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const GameDevAssetSearchTool = Tool.make("gamedev_asset_search", {
  ...shared,
  description:
    "Search and filter game assets by kind, storage home (repo, studio-only, local-kit, external-tool), keyword, localOnly license guard, or presence of cross-repo model notes.",
  parameters: Schema.Struct({
    projectId: Schema.optionalKey(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(Schema.String),
    kind: Schema.optionalKey(GameAssetKind),
    storageHome: Schema.optionalKey(AssetStorageHome),
    localOnly: Schema.optionalKey(Schema.Boolean),
    hasNotes: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    workspaceRoot: Schema.String,
    total: Schema.Int,
    assets: Schema.Array(GameAssetRecord),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const GameDevAssetInspectTool = Tool.make("gamedev_asset_inspect", {
  ...shared,
  description:
    "Inspect one game asset by id: storage home, license guard, reverse Luau callers, ALL cross-repo model notes/bans, and GameVCS revision history.",
  parameters: Schema.Struct({
    projectId: Schema.optionalKey(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    assetId: Schema.String,
  }),
  success: Schema.Struct({
    workspaceRoot: Schema.String,
    asset: GameAssetRecord,
    revisions: Schema.Array(GameVcsRevisionRecord),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const GameDevWhoIsTouchingTool = Tool.make("gamedev_who_is_touching", {
  ...shared,
  description:
    "Check active git worktrees, passive advisory TTL leases, and zero-checkout `git merge-tree` branch clashes before editing hot seams.",
  parameters: Schema.Struct({
    projectId: Schema.optionalKey(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    refresh: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    workspaceRoot: Schema.String,
    worktrees: Schema.Array(ActiveWorktreeRecord),
    clashes: Schema.Array(MergeClashRecord),
    leases: Schema.Array(ActiveLeaseRecord),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const GameDevRecordTouchTool = Tool.make("gamedev_record_touch", {
  ...shared,
  description:
    "Record a passive advisory TTL lease in `.gamevcs/leases.jsonl` noting which file or asset this agent thread is actively editing.",
  parameters: Schema.Struct({
    projectId: Schema.optionalKey(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    path: Schema.String,
    model: Schema.String,
    worktree: Schema.String,
    assetId: Schema.optionalKey(Schema.String),
    ttlMs: Schema.optionalKey(Schema.Finite),
  }),
  success: ActiveLeaseRecord,
}).annotate(Tool.Destructive, false);

const GameDevRecordAssetRevisionTool = Tool.make("gamedev_record_asset_revision", {
  ...shared,
  description:
    "Append a GameVCS asset revision to `.gamevcs/revisions.jsonl` linking 4-view refs, Tripo/Blender/Studio stages, Maya approval tokens, and localOnlyLicense flags.",
  parameters: Schema.Struct({
    projectId: Schema.optionalKey(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    assetId: Schema.String,
    stage: GameVcsStage,
    authorModel: Schema.optionalKey(Schema.String),
    gitCommitSha: Schema.optionalKey(Schema.String),
    tripoProjectId: Schema.optionalKey(Schema.String),
    mayaApprovalToken: Schema.optionalKey(Schema.String),
    localOnlyLicense: Schema.optionalKey(Schema.Boolean),
    note: Schema.optionalKey(Schema.String),
    blobHashes: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
  success: GameVcsRevisionRecord,
}).annotate(Tool.Destructive, false);

const GameDevRulesForPathsTool = Tool.make("gamedev_rules_for_paths", {
  ...shared,
  description:
    "Return compact Design Handbook rules (floor blockers and cohesion guidelines) scoped to the target file paths.",
  parameters: Schema.Struct({
    projectId: Schema.optionalKey(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    paths: Schema.Array(Schema.String),
  }),
  success: Schema.Struct({
    rules: Schema.Array(DesignRuleRecord),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const GameDevLineageAppendTool = Tool.make("gamedev_lineage_append", {
  ...shared,
  description:
    "Record a pipeline step for a game entity (bake, retime, upload, register…) in its lineage ledger. Call it when a step starts, finishes or fails, with input/output sha1s and the `next` stages, so a later thread can see what was done and what is left.",
  parameters: Schema.Struct({
    projectId: Schema.optionalKey(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    ...LineageRecord.mapFields(({ ts: _ts, thread: _thread, by, inputs, outputs, ...rest }) => ({
      ...rest,
      by: Schema.optionalKey(by),
      inputs: Schema.optionalKey(inputs),
      outputs: Schema.optionalKey(outputs),
    })).fields,
  }),
  success: LineageRecord,
}).annotate(Tool.Destructive, false);

const GameDevLineageReadTool = Tool.make("gamedev_lineage_read", {
  ...shared,
  description:
    "Read a game entity's pipeline state: latest status per pipeline, stage and variant, its outputs, inputs changed since, and `missing` stages nobody has recorded. Read it before redoing pipeline work. Without `entity`, list the entities that have a ledger.",
  parameters: Schema.Struct({
    projectId: Schema.optionalKey(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    entity: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({
    entities: Schema.optionalKey(Schema.Array(Schema.String)),
    state: Schema.optionalKey(LineageEntityState),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const GameDevToolkit = Toolkit.make(
  GameDevSnapshotTool,
  GameDevAssetSearchTool,
  GameDevAssetInspectTool,
  GameDevWhoIsTouchingTool,
  GameDevRecordTouchTool,
  GameDevRecordAssetRevisionTool,
  GameDevRulesForPathsTool,
  GameDevLineageAppendTool,
  GameDevLineageReadTool,
);
