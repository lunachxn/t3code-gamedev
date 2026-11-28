import {
  ActiveLeaseRecord,
  DesignRuleRecord,
  ForgeConfig,
  type ActiveWorktreeRecord,
  type AssetMention,
  type AssetStorageHome,
  type ForgeDocSignal,
  type GameAssetKind,
  type GameAssetRecord,
  type GameDevSnapshot,
  type LifecycleState,
  type MergeClashRecord,
  type OutcomeSummary,
  type PlanGapRecord,
} from "@t3tools/gamedev-contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { listGameVcsRevisions } from "./cas.ts";

const VALID_KINDS = new Set<string>([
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

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "Packages",
  "ServerPackages",
  "dist",
  "build",
  "tmp",
  "backup",
]);

const DEFAULT_LEASE_TTL_MS = 6 * 60 * 60 * 1000;

const RawRegistryAssetSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  what: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  studio: Schema.optionalKey(Schema.String),
  place: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
  licence: Schema.optionalKey(Schema.String),
  license: Schema.optionalKey(Schema.String),
  local: Schema.optionalKey(Schema.Boolean),
  note: Schema.optionalKey(Schema.String),
});
type RawRegistryAsset = typeof RawRegistryAssetSchema.Type;

const RawRegistryFileSchema = Schema.Struct({
  assets: Schema.optionalKey(Schema.Array(RawRegistryAssetSchema)),
});

const RawOutcomeRowSchema = Schema.Struct({
  date: Schema.optionalKey(Schema.String),
  plan: Schema.optionalKey(Schema.String),
  task: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(Schema.String),
  verified: Schema.optionalKey(Schema.String),
  rework: Schema.optionalKey(Schema.String),
  owed: Schema.optionalKey(Schema.String),
});

const decodeRegistryFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RawRegistryFileSchema));
const decodeOutcomeRow = Schema.decodeUnknownEffect(Schema.fromJsonString(RawOutcomeRowSchema));
const decodeDesignRule = Schema.decodeUnknownEffect(Schema.fromJsonString(DesignRuleRecord));
const decodeForgeConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(ForgeConfig));

const DEFAULT_REGISTRY = "assets/registry.json";

/** Reads `.gamevcs/forge.json`; a repo without one (or with an invalid one) gets the defaults. */
const loadForgeConfig = Effect.fn("gamedev.indexer.loadForgeConfig")(function* (
  workspaceRoot: string,
) {
  const path = yield* Path.Path;
  const raw = yield* safeReadText(path.join(workspaceRoot, ".gamevcs", "forge.json"));
  if (!raw) return {} satisfies ForgeConfig;
  return yield* decodeForgeConfig(raw).pipe(Effect.orElseSucceed((): ForgeConfig => ({})));
});

const signalExcerpt = (line: string) =>
  line
    .replace(/^\s*-\s*/, "")
    .replace(/^\|\s*|\s*\|$/g, "")
    .trim()
    .slice(0, 220);
const decodeLeaseLine = Schema.decodeUnknownEffect(Schema.fromJsonString(ActiveLeaseRecord));
const encodeLeaseLine = Schema.encodeEffect(Schema.fromJsonString(ActiveLeaseRecord));

const runGit = Effect.fn("gamedev.indexer.runGit")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("git", [...args], {
          cwd,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return {
        exitCode: Number(exitCode),
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      };
    }),
  ).pipe(
    Effect.timeoutOption("5 seconds"),
    Effect.map(Option.getOrElse(() => ({ exitCode: -1, stdout: "", stderr: "" }))),
    Effect.orElseSucceed(() => ({ exitCode: -1, stdout: "", stderr: "" })),
  );
});

const safeReadText = Effect.fn("gamedev.indexer.safeReadText")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const content = yield* fs.readFileString(filePath).pipe(Effect.option);
  return Option.isSome(content) ? content.value : null;
});

const countFilesBounded = Effect.fn("gamedev.indexer.countFilesBounded")(function* (
  targetPath: string,
  limit = 500,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const rootStat = yield* fs.stat(targetPath).pipe(Effect.option);
  if (Option.isNone(rootStat)) return 0;
  if (rootStat.value.type === "File") return 1;
  if (rootStat.value.type !== "Directory") return 0;

  let count = 0;
  const stack = [targetPath];
  while (stack.length > 0 && count < limit) {
    const dir = stack.pop();
    if (!dir) break;
    const entries = yield* fs.readDirectory(dir).pipe(Effect.option);
    if (Option.isNone(entries)) continue;
    for (const name of entries.value) {
      if (SKIP_DIRS.has(name)) continue;
      const full = path.join(dir, name);
      const info = yield* fs.stat(full).pipe(Effect.option);
      if (Option.isNone(info)) continue;
      if (info.value.type === "Directory") {
        stack.push(full);
      } else {
        count += 1;
        if (count >= limit) break;
      }
    }
  }
  return count;
});

interface ScannedSourceIndex {
  readonly uiStoryCount: number;
  readonly luauFiles: ReadonlyArray<{ readonly relPath: string; readonly content: string }>;
}

const scanLuauSources = Effect.fn("gamedev.indexer.scanLuauSources")(function* (
  workspaceRoot: string,
  uiStoryDirs: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const srcRoot = path.join(workspaceRoot, "src");
  const exists = yield* fs.exists(srcRoot).pipe(Effect.orElseSucceed(() => false));
  if (!exists) {
    return { uiStoryCount: 0, luauFiles: [] } satisfies ScannedSourceIndex;
  }

  let uiStoryCount = 0;
  const luauFiles: Array<{ relPath: string; content: string }> = [];
  const stack = [srcRoot];
  const MAX_FILES = 900;

  while (stack.length > 0 && luauFiles.length < MAX_FILES) {
    const dir = stack.pop();
    if (!dir) break;
    const entries = yield* fs.readDirectory(dir).pipe(Effect.option);
    if (Option.isNone(entries)) continue;
    for (const name of entries.value) {
      if (SKIP_DIRS.has(name)) continue;
      const full = path.join(dir, name);
      const info = yield* fs.stat(full).pipe(Effect.option);
      if (Option.isNone(info)) continue;
      if (info.value.type === "Directory") {
        stack.push(full);
      } else if (name.endsWith(".luau") || name.endsWith(".lua")) {
        const relPath = path.relative(workspaceRoot, full).replace(/\\/g, "/");
        if (
          name.endsWith(".story.luau") ||
          uiStoryDirs.some((dir) => relPath.startsWith(`${dir.replace(/\/+$/, "")}/`))
        ) {
          uiStoryCount += 1;
        }
        if (Number(info.value.size) <= 120_000) {
          const content = yield* safeReadText(full);
          if (content !== null) {
            luauFiles.push({ relPath, content });
          }
        }
        if (luauFiles.length >= MAX_FILES) break;
      }
    }
  }
  return { uiStoryCount, luauFiles } satisfies ScannedSourceIndex;
});

function findLuauCallers(
  luauFiles: ReadonlyArray<{ readonly relPath: string; readonly content: string }>,
  repoPath: string | undefined,
): Array<string> {
  if (!repoPath) return [];
  const normalized = repoPath.replace(/\\/g, "/");
  const parts = normalized.split("/");
  const fileName = parts[parts.length - 1] ?? "";
  const base = fileName.replace(/\.(luau|lua|rbxmx|rbxm|json)$/i, "");
  if (base.length < 3) return [];

  const callers: Array<string> = [];
  for (const file of luauFiles) {
    if (file.relPath === normalized) continue;
    if (file.content.includes(base)) {
      callers.push(file.relPath);
      if (callers.length >= 12) break;
    }
  }
  return callers;
}

function inferStorageHome(raw: RawRegistryAsset): AssetStorageHome {
  if (raw.local) return "local-kit";
  if (raw.path) return "repo";
  if (raw.studio || raw.place) return "studio-only";
  return "external-tool";
}

function inferAssetStatus(raw: RawRegistryAsset, callersCount: number): LifecycleState {
  const noteLower = (raw.note ?? "").toLowerCase();
  if (noteLower.includes("do not use") || noteLower.includes("retired")) {
    return "deprecated";
  }
  if (raw.local) return "approved";
  if (raw.path && callersCount > 0) return "mounted_live";
  if (raw.studio || raw.place) return "mounted_live";
  return "in_progress";
}

const mineRepoMentionsAndGaps = Effect.fn("gamedev.indexer.mineRepoMentionsAndGaps")(function* (
  workspaceRoot: string,
  notesByAsset: Map<string, Array<AssetMention>>,
  config: ForgeConfig,
) {
  const path = yield* Path.Path;
  const planGaps: Array<PlanGapRecord> = [];
  const recentOutcomes: Array<OutcomeSummary> = [];

  const pushNote = (assetId: string, mention: Omit<AssetMention, "id" | "assetId">) => {
    const list = notesByAsset.get(assetId);
    if (!list) return;
    list.push({
      id: `${assetId}:note:${list.length + 1}`,
      assetId,
      ...mention,
    });
  };

  const signalsByFile = new Map<string, Array<ForgeDocSignal>>();
  for (const signal of config.signals ?? []) {
    signalsByFile.set(signal.file, [...(signalsByFile.get(signal.file) ?? []), signal]);
  }
  for (const [file, signals] of signalsByFile) {
    const text = yield* safeReadText(path.join(workspaceRoot, file));
    if (!text) continue;
    for (const [idx, line] of text.split(/\r?\n/).entries()) {
      const lineNo = idx + 1;
      for (const signal of signals) {
        if (!line.includes(signal.contains)) continue;
        if (signal.note) {
          pushNote(signal.note.assetId, {
            severity: signal.note.severity,
            tag: signal.note.tag,
            author: signal.note.author,
            date: signal.note.date ?? path.basename(file),
            excerpt: signal.note.excerpt ?? signalExcerpt(line),
            sourcePath: file,
            sourceLine: lineNo,
          });
        }
        if (signal.gap) {
          planGaps.push({
            id: `${signal.gap.id}-${lineNo}`,
            kind: signal.gap.kind,
            title: signal.gap.title,
            detail: signal.gap.detail ?? signalExcerpt(line),
            sourcePath: file,
            sourceLine: lineNo,
            system: signal.gap.system,
          });
        }
      }
    }
  }

  const outcomesRaw = config.outcomes
    ? yield* safeReadText(path.join(workspaceRoot, config.outcomes))
    : null;
  if (config.outcomes && outcomesRaw) {
    const lines = outcomesRaw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const tail = lines.slice(-12).toReversed();
    for (const rawLine of tail) {
      const parsed = yield* decodeOutcomeRow(rawLine).pipe(Effect.option);
      if (Option.isNone(parsed)) continue;
      const row = parsed.value;
      const summary: OutcomeSummary = {
        date: row.date ?? "",
        plan: row.plan ?? "",
        task: row.task ?? "",
        outcome: row.outcome ?? "",
        ...(row.verified !== undefined ? { verified: row.verified } : {}),
        ...(row.rework !== undefined ? { rework: row.rework } : {}),
        ...(row.owed !== undefined ? { owed: row.owed } : {}),
      };
      recentOutcomes.push(summary);
      if (summary.owed && planGaps.length < 18) {
        planGaps.push({
          id: `gap-owed-${summary.date}-${planGaps.length}`,
          kind: "unverified",
          title: `Owed follow-up: ${summary.plan}`,
          detail: summary.owed.slice(0, 220),
          sourcePath: config.outcomes,
          system: summary.plan,
        });
      }
    }
  }

  return { planGaps, recentOutcomes };
});

const loadDesignRules = Effect.fn("gamedev.indexer.loadDesignRules")(function* (
  workspaceRoot: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rules: Array<DesignRuleRecord> = [];

  const rulesDir = path.join(workspaceRoot, ".gamevcs", "rules");
  const ruleFiles = yield* fs.readDirectory(rulesDir).pipe(Effect.option);
  if (Option.isSome(ruleFiles)) {
    for (const file of ruleFiles.value.toSorted()) {
      if (!file.endsWith(".json")) continue;
      const raw = yield* safeReadText(path.join(rulesDir, file));
      if (!raw) continue;
      const parsed = yield* decodeDesignRule(raw).pipe(Effect.option);
      if (Option.isSome(parsed)) rules.push(parsed.value);
    }
  }

  return rules;
});

const scanWorktreesAndClashes = Effect.fn("gamedev.indexer.scanWorktreesAndClashes")(function* (
  workspaceRoot: string,
) {
  const wtRes = yield* runGit(workspaceRoot, ["worktree", "list", "--porcelain"]);
  if (wtRes.exitCode !== 0 || !wtRes.stdout) {
    return {
      worktrees: [] as Array<ActiveWorktreeRecord>,
      clashes: [] as Array<MergeClashRecord>,
    };
  }
  const blocks = wtRes.stdout.split(/\n\n+/);
  const rawWorktrees: Array<{ path: string; branch: string; head: string; isMain: boolean }> = [];

  for (const [idx, block] of blocks.entries()) {
    let wtPath = "";
    let head = "";
    let branch = "detached";
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) wtPath = line.slice("worktree ".length).trim();
      else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length).trim().slice(0, 8);
      else if (line.startsWith("branch ")) {
        branch = line
          .slice("branch ".length)
          .trim()
          .replace(/^refs\/heads\//, "");
      }
    }
    if (!wtPath) continue;
    rawWorktrees.push({ path: wtPath, branch, head, isMain: idx === 0 });
  }

  const worktrees = yield* Effect.forEach(
    rawWorktrees,
    (wt) =>
      Effect.gen(function* () {
        const statusRes = yield* runGit(wt.path, ["status", "--porcelain"]);
        const statusLines =
          statusRes.exitCode === 0
            ? statusRes.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)
            : [];
        const touchedFiles = statusLines.slice(0, 20).map((l) => l.slice(3).trim());
        return {
          path: wt.path,
          branch: wt.branch,
          head: wt.head,
          isMain: wt.isMain,
          dirtyCount: statusLines.length,
          touchedFiles,
        } satisfies ActiveWorktreeRecord;
      }),
    { concurrency: 8 },
  );

  // Zero-checkout pairwise dry-merge via `git merge-tree --write-tree` across active named branches
  const namedBranches = worktrees
    .filter((w) => w.branch !== "detached")
    .toSorted((a, b) => Number(b.isMain) - Number(a.isMain) || b.dirtyCount - a.dirtyCount)
    .map((w) => w.branch)
    .filter((b, i, arr) => arr.indexOf(b) === i)
    .slice(0, 5);

  const branchPairs: Array<readonly [string, string]> = [];
  for (let i = 0; i < namedBranches.length; i += 1) {
    for (let j = i + 1; j < namedBranches.length; j += 1) {
      branchPairs.push([namedBranches[i]!, namedBranches[j]!]);
    }
  }

  const clashResults = yield* Effect.forEach(
    branchPairs,
    ([branchA, branchB]): Effect.Effect<
      MergeClashRecord | null,
      never,
      ChildProcessSpawner.ChildProcessSpawner
    > =>
      Effect.gen(function* () {
        const mergeRes = yield* runGit(workspaceRoot, [
          "merge-tree",
          "--write-tree",
          "--name-only",
          branchA,
          branchB,
        ]);
        if (mergeRes.exitCode !== 1) return null;
        const output = `${mergeRes.stdout}\n${mergeRes.stderr}`;
        const conflictingFiles: Array<string> = [];
        for (const line of output.split(/\r?\n/)) {
          const match = /^CONFLICT \([^)]+\): .* in (.+)$/.exec(line.trim());
          if (match?.[1]) conflictingFiles.push(match[1].trim());
        }
        return {
          id: `clash:${branchA}:${branchB}`,
          branchA,
          branchB,
          conflictingFiles,
          summary:
            conflictingFiles.length > 0
              ? `${conflictingFiles.length} conflicting file(s) between ${branchA} and ${branchB}`
              : `Dry-merge conflict detected between ${branchA} and ${branchB}`,
        };
      }),
    { concurrency: 6 },
  );
  const clashes = clashResults.filter((item): item is MergeClashRecord => item !== null);

  return { worktrees, clashes };
});

export const readActiveLeases = Effect.fn("gamedev.indexer.readActiveLeases")(function* (
  workspaceRoot: string,
) {
  const path = yield* Path.Path;
  const now = yield* DateTime.now;
  const leasePath = path.join(workspaceRoot, ".gamevcs", "leases.jsonl");
  const raw = yield* safeReadText(leasePath);
  if (!raw) return [] as Array<ActiveLeaseRecord>;

  const latestByKey = new Map<string, ActiveLeaseRecord>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = yield* decodeLeaseLine(trimmed).pipe(Effect.option);
    if (Option.isNone(parsed)) continue;
    const rec = parsed.value;
    const exp = DateTime.make(rec.ttlExpiresAt);
    if (Option.isSome(exp) && exp.value.epochMilliseconds > now.epochMilliseconds) {
      latestByKey.set(`${rec.threadId}::${rec.path}`, rec);
    }
  }
  return Array.from(latestByKey.values()).toSorted((a, b) =>
    b.touchedAt.localeCompare(a.touchedAt),
  );
});

export const recordActiveLeaseTouch = Effect.fn("gamedev.indexer.recordActiveLeaseTouch")(
  function* (
    workspaceRoot: string,
    input: {
      readonly threadId: string;
      readonly model: string;
      readonly worktree: string;
      readonly path: string;
      readonly assetId?: string;
      readonly ttlMs?: number;
    },
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const now = yield* DateTime.now;
    const ttlMs = input.ttlMs ?? DEFAULT_LEASE_TTL_MS;
    const expiresAt =
      ttlMs >= 0
        ? DateTime.addDuration(now, Duration.millis(ttlMs))
        : DateTime.subtractDuration(now, Duration.millis(-ttlMs));

    const rec: ActiveLeaseRecord = {
      threadId: input.threadId,
      model: input.model,
      worktree: input.worktree,
      path: input.path,
      ...(input.assetId !== undefined ? { assetId: input.assetId } : {}),
      touchedAt: DateTime.formatIso(now),
      ttlExpiresAt: DateTime.formatIso(expiresAt),
    };
    const encoded = yield* encodeLeaseLine(rec);
    const dir = path.join(workspaceRoot, ".gamevcs");
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, "leases.jsonl"), `${encoded}\n`, { flag: "a" });
    return rec;
  },
);

function globMatchesPath(pattern: string, targetPath: string): boolean {
  const normTarget = targetPath.replace(/\\/g, "/");
  const escaped = pattern
    .replace(/\\/g, "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLE_STAR__/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(normTarget);
}

export const findRulesForPaths = Effect.fn("gamedev.indexer.findRulesForPaths")(function* (
  workspaceRoot: string,
  paths: ReadonlyArray<string>,
) {
  const allRules = yield* loadDesignRules(workspaceRoot);
  if (paths.length === 0) return allRules;
  return allRules.filter((rule) =>
    paths.some((p) => rule.appliesTo.some((glob) => globMatchesPath(glob, p))),
  );
});

export const buildGameDevSnapshot = Effect.fn("gamedev.indexer.buildSnapshot")(function* (
  workspaceRoot: string,
) {
  const path = yield* Path.Path;
  const now = yield* DateTime.now;
  const config = yield* loadForgeConfig(workspaceRoot);
  const registryPath = config.registry ?? DEFAULT_REGISTRY;

  const [branchRes, headRes, luauIndex] = yield* Effect.all(
    [
      runGit(workspaceRoot, ["rev-parse", "--abbrev-ref", "HEAD"]),
      runGit(workspaceRoot, ["rev-parse", "--short", "HEAD"]),
      scanLuauSources(workspaceRoot, config.uiStoryDirs ?? []),
    ],
    { concurrency: "unbounded" },
  );

  const assetsDraft: Array<Omit<GameAssetRecord, "notes">> = [];
  const notesByAsset = new Map<string, Array<AssetMention>>();

  const registryRaw = yield* safeReadText(path.join(workspaceRoot, registryPath));
  if (registryRaw) {
    const parsed = yield* decodeRegistryFile(registryRaw).pipe(Effect.option);
    if (Option.isSome(parsed)) {
      const rawAssets = parsed.value.assets ?? [];
      const fileCounts = yield* Effect.forEach(
        rawAssets,
        (raw) =>
          raw.path ? countFilesBounded(path.join(workspaceRoot, raw.path)) : Effect.succeed(0),
        { concurrency: 12 },
      );
      for (const [idx, raw] of rawAssets.entries()) {
        const id = raw.id ?? `asset.${idx + 1}`;
        const kind = (VALID_KINDS.has(raw.kind ?? "") ? raw.kind : "model") as GameAssetKind;
        const callers = findLuauCallers(luauIndex.luauFiles, raw.path);
        const notes: Array<AssetMention> = [];
        if (raw.note) {
          const lower = raw.note.toLowerCase();
          notes.push({
            id: `${id}:registry-note`,
            assetId: id,
            severity: lower.includes("do not use") || lower.includes("never") ? "ban" : "note",
            tag: lower.includes("do not use")
              ? "DO NOT USE"
              : lower.includes("retired")
                ? "MIGRATION"
                : "REGISTRY NOTE",
            author: registryPath,
            date: "registry",
            excerpt: raw.note,
            sourcePath: registryPath,
          });
        }
        notesByAsset.set(id, notes);
        const license = raw.licence ?? raw.license;
        const fileCount = fileCounts[idx] ?? 0;
        assetsDraft.push({
          id,
          kind,
          name: id,
          what: raw.what ?? "",
          storageHome: inferStorageHome(raw),
          ...(raw.path ? { repoPath: raw.path } : {}),
          ...(raw.studio ? { studioPath: raw.studio } : {}),
          ...(raw.place ? { placeId: raw.place } : {}),
          ...(raw.source ? { source: raw.source } : {}),
          ...(license ? { license } : {}),
          localOnly: Boolean(raw.local),
          status: inferAssetStatus(raw, callers.length),
          usedBy: callers,
          fileCount,
        });
      }
    }
  }

  const [{ planGaps, recentOutcomes }, rules, { worktrees, clashes }, leases, revisions] =
    yield* Effect.all(
      [
        mineRepoMentionsAndGaps(workspaceRoot, notesByAsset, config),
        loadDesignRules(workspaceRoot),
        scanWorktreesAndClashes(workspaceRoot),
        readActiveLeases(workspaceRoot),
        listGameVcsRevisions(workspaceRoot),
      ],
      { concurrency: "unbounded" },
    );

  const assets: Array<GameAssetRecord> = assetsDraft.map((draft) => ({
    ...draft,
    notes: notesByAsset.get(draft.id) ?? [],
  }));

  const totalModelNotes = assets.reduce((sum, asset) => sum + asset.notes.length, 0);

  return {
    workspaceRoot,
    generatedAt: DateTime.formatIso(now),
    gitBranch: branchRes.exitCode === 0 && branchRes.stdout ? branchRes.stdout : "unknown",
    gitHead: headRes.exitCode === 0 && headRes.stdout ? headRes.stdout : "uncommitted",
    stats: {
      assetCollections: assets.length,
      totalModelNotes,
      planGaps: planGaps.length,
      uiStoryCount: luauIndex.uiStoryCount,
      activeWorktrees: worktrees.length,
      mergeClashes: clashes.length,
      activeLeases: leases.length,
      casRevisionCount: revisions.length,
    },
    assets,
    planGaps,
    rules,
    worktrees,
    clashes,
    leases,
    recentOutcomes,
    revisions,
  } satisfies GameDevSnapshot;
});
