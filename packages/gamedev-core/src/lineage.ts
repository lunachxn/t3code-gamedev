import {
  LineageRecord,
  type LineageEntityState,
  type LineageMissingStage,
  type LineageOutput,
  type LineageStageState,
} from "@t3tools/gamedev-contracts";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { withAppendLock } from "./appendLock.ts";

const LINEAGE_DIR = ".gamevcs/lineage";
const ENTITY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// Hashing a huge bake to check staleness costs more than the answer is worth.
const MAX_HASHED_INPUT_BYTES = 512 * 1024 * 1024;

const decodeRecord = Schema.decodeUnknownEffect(LineageRecord);
const decodeRecordLine = Schema.decodeUnknownEffect(Schema.fromJsonString(LineageRecord));
const encodeRecordLine = Schema.encodeEffect(Schema.fromJsonString(LineageRecord));

export class GameVcsInvalidEntityError extends Schema.TaggedError<GameVcsInvalidEntityError>()(
  "GameVcsInvalidEntityError",
  { entity: Schema.String },
) {
  override get message(): string {
    return `"${this.entity}" is not a valid entity id (letters, digits, ".", "_", "-"; at most 128).`;
  }
}

export type AppendLineageInput = Omit<LineageRecord, "ts"> & { readonly ts?: string };

const ledgerPath = Effect.fn("gamedev.lineage.ledgerPath")(function* (
  workspaceRoot: string,
  entity: string,
) {
  if (!ENTITY_ID.test(entity)) return yield* new GameVcsInvalidEntityError({ entity });
  const path = yield* Path.Path;
  return path.join(workspaceRoot, LINEAGE_DIR, `${entity}.jsonl`);
});

/** Appends one record to the entity's ledger. `ts` defaults to now. */
export const appendLineage = Effect.fn("gamedev.lineage.append")(function* (
  workspaceRoot: string,
  input: AppendLineageInput,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = yield* ledgerPath(workspaceRoot, input.entity);
  const record = yield* decodeRecord({
    ...input,
    ts: input.ts ?? DateTime.formatIso(yield* DateTime.now),
  });
  const line = yield* encodeRecordLine(record);
  yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
  yield* withAppendLock(filePath, fs.writeFileString(filePath, `${line}\n`, { flag: "a" }));
  return record;
});

/** Entities that have a ledger, sorted. */
export const listLineageEntities = Effect.fn("gamedev.lineage.listEntities")(function* (
  workspaceRoot: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs
    .readDirectory(path.join(workspaceRoot, LINEAGE_DIR))
    .pipe(Effect.orElseSucceed((): Array<string> => []));
  return names
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => name.slice(0, -".jsonl".length))
    .filter((entity) => ENTITY_ID.test(entity))
    .toSorted();
});

const stageKey = (record: Pick<LineageRecord, "pipeline" | "stage" | "variant">) =>
  `${record.pipeline}\u0000${record.stage}\u0000${record.variant}`;

const isSettled = (status: LineageRecord["status"]) => status === "done" || status === "approved";

/**
 * Folds an entity's ledger into the current state of each (pipeline, stage, variant):
 * the latest record, the outputs of the latest settled run, inputs whose file no longer
 * matches its recorded sha1, and `next` stages nothing has recorded yet.
 */
export const readLineage = Effect.fn("gamedev.lineage.read")(function* (
  workspaceRoot: string,
  entity: string,
  options?: { readonly checkInputs?: boolean },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const filePath = yield* ledgerPath(workspaceRoot, entity);
  const raw = yield* fs.readFileString(filePath).pipe(Effect.option);

  const latest = new Map<string, LineageRecord>();
  const settledOutputs = new Map<string, ReadonlyArray<LineageOutput>>();
  let recordCount = 0;
  let skippedLines = 0;
  for (const line of Option.getOrElse(raw, () => "").split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    const parsed = yield* decodeRecordLine(line).pipe(Effect.option);
    if (Option.isNone(parsed) || parsed.value.entity !== entity) {
      skippedLines += 1;
      continue;
    }
    const record = parsed.value;
    recordCount += 1;
    const key = stageKey(record);
    latest.set(key, record);
    if (isSettled(record.status) && record.outputs.length > 0) {
      settledOutputs.set(key, record.outputs);
    }
  }

  // undefined: too large to hash, so never reported stale. null: missing or outside the repo.
  const hashes = new Map<string, string | null | undefined>();
  const currentSha1 = Effect.fn("gamedev.lineage.currentSha1")(function* (relPath: string) {
    if (hashes.has(relPath)) return hashes.get(relPath);
    const absolute = path.resolve(workspaceRoot, relPath);
    const relative = path.relative(workspaceRoot, absolute);
    let sha1: string | null | undefined = null;
    if (!relative.startsWith("..") && !path.isAbsolute(relative)) {
      const info = yield* fs.stat(absolute).pipe(Effect.option);
      if (Option.isSome(info) && Number(info.value.size) > MAX_HASHED_INPUT_BYTES) {
        sha1 = undefined;
      } else {
        const bytes = yield* fs.readFile(absolute).pipe(Effect.option);
        if (Option.isSome(bytes)) {
          sha1 = Hex.encode(yield* digest.digest(Digest.sha1, bytes.value));
        }
      }
    }
    hashes.set(relPath, sha1);
    return sha1;
  });

  const stages: Array<LineageStageState> = [];
  const missing: Array<LineageMissingStage> = [];
  for (const [key, record] of latest) {
    const staleInputs: Array<string> = [];
    if (options?.checkInputs !== false && isSettled(record.status)) {
      for (const input of record.inputs) {
        const sha1 = yield* currentSha1(input.path);
        if (sha1 !== undefined && sha1 !== input.sha1) staleInputs.push(input.path);
      }
    }
    stages.push({
      pipeline: record.pipeline,
      stage: record.stage,
      variant: record.variant,
      status: record.status,
      ts: record.ts,
      by: record.by,
      tool: record.tool,
      outputs: settledOutputs.get(key) ?? [],
      staleInputs,
      ...(record.thread !== undefined ? { thread: record.thread } : {}),
      ...(record.checkpoint !== undefined ? { checkpoint: record.checkpoint } : {}),
      ...(record.note !== undefined ? { note: record.note } : {}),
    });
    if (!isSettled(record.status)) continue;
    for (const next of record.next ?? []) {
      if (!latest.has(stageKey({ ...record, stage: next }))) {
        missing.push({
          pipeline: record.pipeline,
          stage: next,
          variant: record.variant,
          after: record.stage,
        });
      }
    }
  }

  return {
    entity,
    recordCount,
    skippedLines,
    stages: stages.toSorted(
      (a, b) =>
        a.pipeline.localeCompare(b.pipeline) ||
        a.variant.localeCompare(b.variant) ||
        a.ts.localeCompare(b.ts),
    ),
    missing,
  } satisfies LineageEntityState;
});
