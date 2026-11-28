import { GameVcsRevisionRecord } from "@t3tools/gamedev-contracts";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { withAppendLock } from "./appendLock.ts";

const GAMEVCS_DIR = ".gamevcs";
const REVISIONS_FILE = "revisions.jsonl";

const SHA256_HEX = /^[0-9a-f]{64}$/;

export class GameVcsMissingBlobError extends Schema.TaggedError<GameVcsMissingBlobError>()(
  "GameVcsMissingBlobError",
  { role: Schema.String, sha256: Schema.String },
) {
  override get message(): string {
    return `Blob "${this.role}" (${this.sha256}) is not a stored CAS object.`;
  }
}

const casObjectPath = (path: Path.Path, workspaceRoot: string, sha256: string) =>
  path.join(workspaceRoot, GAMEVCS_DIR, "objects", "sha256", sha256.slice(0, 2), sha256);

const decodeRevisionLine = Schema.decodeUnknownEffect(Schema.fromJsonString(GameVcsRevisionRecord));
const encodeRevisionLine = Schema.encodeEffect(Schema.fromJsonString(GameVcsRevisionRecord));

export interface StoredCasBlob {
  readonly sha256: string;
  readonly bytes: number;
  readonly objectPath: string;
  readonly localOnlyLicense: boolean;
}

export interface RecordGameVcsRevisionInput {
  readonly assetId: string;
  readonly stage: GameVcsRevisionRecord["stage"];
  readonly authorModel?: string;
  readonly threadId?: string;
  readonly gitCommitSha?: string;
  readonly tripoProjectId?: string;
  readonly mayaApprovalToken?: string;
  readonly localOnlyLicense?: boolean;
  readonly note?: string;
  readonly blobHashes?: Readonly<Record<string, string>>;
}

/**
 * Stores binary or text content in the local SHA-256 Content-Addressed Store.
 * Never uploads externally; respects `localOnlyLicense` markers for store kits.
 */
export const storeCasBlob = Effect.fn("gamedev.cas.storeCasBlob")(function* (
  workspaceRoot: string,
  data: Uint8Array | string,
  options?: { readonly localOnlyLicense?: boolean },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;

  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const hashBytes = yield* digest.digest(Digest.sha256, bytes);
  const sha256 = Hex.encode(hashBytes);
  const objectPath = casObjectPath(path, workspaceRoot, sha256);

  yield* fs.makeDirectory(path.dirname(objectPath), { recursive: true });
  if (!(yield* fs.exists(objectPath))) {
    // Write then rename, so a reader never sees a half-written object under its final name.
    const random = yield* SecureRandom.SecureRandom;
    const tempPath = `${objectPath}.tmp-${(yield* random.uuidV4()).slice(0, 8)}`;
    yield* fs.writeFile(tempPath, bytes);
    yield* fs.rename(tempPath, objectPath);
  }
  return {
    sha256,
    bytes: bytes.byteLength,
    objectPath,
    localOnlyLicense: options?.localOnlyLicense ?? false,
  } satisfies StoredCasBlob;
});

export const listGameVcsRevisions = Effect.fn("gamedev.cas.listRevisions")(function* (
  workspaceRoot: string,
  assetId?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const filePath = path.join(workspaceRoot, GAMEVCS_DIR, REVISIONS_FILE);
  const raw = yield* fs.readFileString(filePath).pipe(Effect.option);
  if (Option.isNone(raw)) return [] as Array<GameVcsRevisionRecord>;

  const rows: Array<GameVcsRevisionRecord> = [];
  for (const line of raw.value.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = yield* decodeRevisionLine(trimmed).pipe(Effect.option);
    if (Option.isSome(parsed) && (!assetId || parsed.value.assetId === assetId)) {
      rows.push(parsed.value);
    }
  }
  return rows.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
});

export const recordGameVcsRevision = Effect.fn("gamedev.cas.recordRevision")(function* (
  workspaceRoot: string,
  input: RecordGameVcsRevisionInput,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;

  for (const [role, sha256] of Object.entries(input.blobHashes ?? {})) {
    if (
      !SHA256_HEX.test(sha256) ||
      !(yield* fs.exists(casObjectPath(path, workspaceRoot, sha256)))
    ) {
      return yield* new GameVcsMissingBlobError({ role, sha256 });
    }
  }

  const dir = path.join(workspaceRoot, GAMEVCS_DIR);
  const filePath = path.join(dir, REVISIONS_FILE);
  yield* fs.makeDirectory(dir, { recursive: true });
  return yield* withAppendLock(
    filePath,
    Effect.gen(function* () {
      const existing = yield* listGameVcsRevisions(workspaceRoot, input.assetId);
      const nextRev = existing.reduce((max, row) => Math.max(max, row.assetRev), 0) + 1;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const suffix = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 8);

      const record: GameVcsRevisionRecord = {
        revId: `rev_${now.epochMilliseconds.toString(36)}_${suffix}`,
        assetId: input.assetId,
        assetRev: nextRev,
        stage: input.stage,
        createdAt: nowIso,
        ...(input.authorModel !== undefined ? { authorModel: input.authorModel } : {}),
        ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
        ...(input.gitCommitSha !== undefined ? { gitCommitSha: input.gitCommitSha } : {}),
        ...(input.tripoProjectId !== undefined ? { tripoProjectId: input.tripoProjectId } : {}),
        ...(input.mayaApprovalToken !== undefined
          ? { mayaApprovalToken: input.mayaApprovalToken }
          : {}),
        localOnlyLicense: input.localOnlyLicense ?? false,
        ...(input.note !== undefined ? { note: input.note } : {}),
        blobHashes: { ...input.blobHashes },
      };

      const encoded = yield* encodeRevisionLine(record);
      yield* fs.writeFileString(filePath, `${encoded}\n`, { flag: "a" });
      return record;
    }),
  );
});
