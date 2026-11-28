import * as Schema from "effect/Schema";

export const GameAssetKind = Schema.Literals([
  "place",
  "animation",
  "icon",
  "ui-art",
  "prop",
  "model",
  "mob",
  "weapon",
  "armor",
  "mount",
  "pet",
  "character",
  "vfx",
  "sound",
  "map-kit",
  "catalog",
]);
export type GameAssetKind = typeof GameAssetKind.Type;

export const AssetStorageHome = Schema.Literals([
  "repo",
  "studio-only",
  "local-kit",
  "gamevcs-cas",
  "external-tool",
]);
export type AssetStorageHome = typeof AssetStorageHome.Type;

export const LifecycleState = Schema.Literals([
  "concept",
  "in_progress",
  "iterating_retouched",
  "awaiting_review",
  "approved",
  "mounted_live",
  "drifted",
  "plan_gap",
  "deprecated",
]);
export type LifecycleState = typeof LifecycleState.Type;

export const AssetMentionSeverity = Schema.Literals(["ban", "defect", "note", "approved"]);
export type AssetMentionSeverity = typeof AssetMentionSeverity.Type;

export const AssetMention = Schema.Struct({
  id: Schema.String,
  assetId: Schema.String,
  severity: AssetMentionSeverity,
  tag: Schema.String,
  author: Schema.String,
  date: Schema.String,
  excerpt: Schema.String,
  sourcePath: Schema.String,
  sourceLine: Schema.optionalKey(Schema.Number),
});
export type AssetMention = typeof AssetMention.Type;

export const GameAssetRecord = Schema.Struct({
  id: Schema.String,
  kind: GameAssetKind,
  name: Schema.String,
  what: Schema.String,
  storageHome: AssetStorageHome,
  repoPath: Schema.optionalKey(Schema.String),
  studioPath: Schema.optionalKey(Schema.String),
  placeId: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
  license: Schema.optionalKey(Schema.String),
  localOnly: Schema.Boolean,
  status: LifecycleState,
  usedBy: Schema.Array(Schema.String),
  notes: Schema.Array(AssetMention),
  fileCount: Schema.Number,
});
export type GameAssetRecord = typeof GameAssetRecord.Type;

export const PlanGapKind = Schema.Literals([
  "designed-not-built",
  "built-not-mounted",
  "asset-incomplete",
  "unverified",
]);
export type PlanGapKind = typeof PlanGapKind.Type;

export const PlanGapRecord = Schema.Struct({
  id: Schema.String,
  kind: PlanGapKind,
  title: Schema.String,
  detail: Schema.String,
  sourcePath: Schema.String,
  sourceLine: Schema.optionalKey(Schema.Number),
  system: Schema.String,
});
export type PlanGapRecord = typeof PlanGapRecord.Type;

export const ActiveWorktreeRecord = Schema.Struct({
  path: Schema.String,
  branch: Schema.String,
  head: Schema.String,
  isMain: Schema.Boolean,
  dirtyCount: Schema.Number,
  touchedFiles: Schema.Array(Schema.String),
});
export type ActiveWorktreeRecord = typeof ActiveWorktreeRecord.Type;

export const MergeClashRecord = Schema.Struct({
  id: Schema.String,
  branchA: Schema.String,
  branchB: Schema.String,
  conflictingFiles: Schema.Array(Schema.String),
  summary: Schema.String,
});
export type MergeClashRecord = typeof MergeClashRecord.Type;

export const ActiveLeaseRecord = Schema.Struct({
  threadId: Schema.String,
  model: Schema.String,
  worktree: Schema.String,
  path: Schema.String,
  assetId: Schema.optionalKey(Schema.String),
  touchedAt: Schema.String,
  ttlExpiresAt: Schema.String,
});
export type ActiveLeaseRecord = typeof ActiveLeaseRecord.Type;

export const DesignRuleRecord = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
  title: Schema.String,
  tier: Schema.Literals(["floor_blocker", "cohesion_guideline", "taste_reference"]),
  appliesTo: Schema.Array(Schema.String),
  summary: Schema.String,
  sourcePath: Schema.String,
  automatedCheck: Schema.optionalKey(Schema.String),
});
export type DesignRuleRecord = typeof DesignRuleRecord.Type;

export const OutcomeSummary = Schema.Struct({
  date: Schema.String,
  plan: Schema.String,
  task: Schema.String,
  outcome: Schema.String,
  verified: Schema.optionalKey(Schema.String),
  rework: Schema.optionalKey(Schema.String),
  owed: Schema.optionalKey(Schema.String),
});
export type OutcomeSummary = typeof OutcomeSummary.Type;

export const GameVcsStage = Schema.Literals([
  "refs_4view",
  "tripo_raw",
  "blender_fit",
  "roblox_uploaded",
  "studio_qa",
  "shipped",
]);
export type GameVcsStage = typeof GameVcsStage.Type;

export const GameVcsRevisionRecord = Schema.Struct({
  revId: Schema.String,
  assetId: Schema.String,
  assetRev: Schema.Number,
  stage: GameVcsStage,
  createdAt: Schema.String,
  authorModel: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
  gitCommitSha: Schema.optionalKey(Schema.String),
  tripoProjectId: Schema.optionalKey(Schema.String),
  mayaApprovalToken: Schema.optionalKey(Schema.String),
  localOnlyLicense: Schema.Boolean,
  note: Schema.optionalKey(Schema.String),
  blobHashes: Schema.Record(Schema.String, Schema.String),
});
export type GameVcsRevisionRecord = typeof GameVcsRevisionRecord.Type;

export const GameDevSnapshot = Schema.Struct({
  workspaceRoot: Schema.String,
  generatedAt: Schema.String,
  gitBranch: Schema.String,
  gitHead: Schema.String,
  stats: Schema.Struct({
    assetCollections: Schema.Number,
    totalModelNotes: Schema.Number,
    planGaps: Schema.Number,
    uiStoryCount: Schema.Number,
    activeWorktrees: Schema.Number,
    mergeClashes: Schema.Number,
    activeLeases: Schema.Number,
    casRevisionCount: Schema.Number,
  }),
  assets: Schema.Array(GameAssetRecord),
  planGaps: Schema.Array(PlanGapRecord),
  rules: Schema.Array(DesignRuleRecord),
  worktrees: Schema.Array(ActiveWorktreeRecord),
  clashes: Schema.Array(MergeClashRecord),
  leases: Schema.Array(ActiveLeaseRecord),
  recentOutcomes: Schema.Array(OutcomeSummary),
  revisions: Schema.Array(GameVcsRevisionRecord),
});
export type GameDevSnapshot = typeof GameDevSnapshot.Type;

/**
 * A line in `file` containing `contains` raises a plan gap and/or an asset note.
 * `detail`/`excerpt` default to the matched line.
 */
export const ForgeDocSignal = Schema.Struct({
  file: Schema.String,
  contains: Schema.String,
  gap: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      kind: PlanGapKind,
      title: Schema.String,
      system: Schema.String,
      detail: Schema.optionalKey(Schema.String),
    }),
  ),
  note: Schema.optionalKey(
    Schema.Struct({
      assetId: Schema.String,
      severity: AssetMentionSeverity,
      tag: Schema.String,
      author: Schema.String,
      date: Schema.optionalKey(Schema.String),
      excerpt: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type ForgeDocSignal = typeof ForgeDocSignal.Type;

/** `<repo>/.gamevcs/forge.json`. Design rules live beside it in `.gamevcs/rules/*.json`. */
export const ForgeConfig = Schema.Struct({
  registry: Schema.optionalKey(Schema.String),
  outcomes: Schema.optionalKey(Schema.String),
  uiStoryDirs: Schema.optionalKey(Schema.Array(Schema.String)),
  signals: Schema.optionalKey(Schema.Array(ForgeDocSignal)),
});
export type ForgeConfig = typeof ForgeConfig.Type;

const LineageText = Schema.String.check(Schema.isMaxLength(2_048));
const LineageId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/));
const Sha1Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/));
const bounded = <S extends Schema.Top>(item: S) =>
  Schema.Array(item).check(Schema.isMaxLength(256));

export const LineageStatus = Schema.Literals([
  "planned",
  "running",
  "done",
  "failed",
  "approved",
  "superseded",
]);
export type LineageStatus = typeof LineageStatus.Type;

export const LineageFileRef = Schema.Struct({ path: LineageText, sha1: Sha1Hex });
export type LineageFileRef = typeof LineageFileRef.Type;

export const LineageOutput = Schema.Union([
  LineageFileRef,
  Schema.Struct({ assetId: LineageText }),
]);
export type LineageOutput = typeof LineageOutput.Type;

/**
 * One line of `<repo>/.gamevcs/lineage/<entity>.jsonl`: a pipeline stage of one variant of
 * an entity changed state. `next` names the stages that should follow once it is done.
 */
export const LineageRecord = Schema.Struct({
  ts: Schema.String,
  entity: LineageId,
  pipeline: LineageId,
  stage: LineageId,
  variant: LineageId,
  tool: LineageText,
  status: LineageStatus,
  by: LineageText,
  cfgSha1: Schema.optionalKey(Sha1Hex),
  params: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([LineageText, Schema.Number, Schema.Boolean])),
  ),
  inputs: bounded(LineageFileRef),
  outputs: bounded(LineageOutput),
  thread: Schema.optionalKey(LineageText),
  checkpoint: Schema.optionalKey(LineageText),
  next: Schema.optionalKey(bounded(LineageId)),
  note: Schema.optionalKey(LineageText),
});
export type LineageRecord = typeof LineageRecord.Type;

/** The latest record for one (pipeline, stage, variant), with inputs whose file changed since. */
export const LineageStageState = Schema.Struct({
  pipeline: Schema.String,
  stage: Schema.String,
  variant: Schema.String,
  status: LineageStatus,
  ts: Schema.String,
  by: Schema.String,
  tool: Schema.String,
  outputs: Schema.Array(LineageOutput),
  staleInputs: Schema.Array(Schema.String),
  thread: Schema.optionalKey(Schema.String),
  checkpoint: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
});
export type LineageStageState = typeof LineageStageState.Type;

export const LineageMissingStage = Schema.Struct({
  pipeline: Schema.String,
  stage: Schema.String,
  variant: Schema.String,
  after: Schema.String,
});
export type LineageMissingStage = typeof LineageMissingStage.Type;

export const LineageEntityState = Schema.Struct({
  entity: Schema.String,
  recordCount: Schema.Number,
  /** Lines that are not valid records, e.g. a half-written line from a crashed writer. */
  skippedLines: Schema.Number,
  stages: Schema.Array(LineageStageState),
  missing: Schema.Array(LineageMissingStage),
});
export type LineageEntityState = typeof LineageEntityState.Type;
