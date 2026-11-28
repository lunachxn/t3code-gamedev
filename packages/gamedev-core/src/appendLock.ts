import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Writers in other languages (PowerShell, Python, Luau) follow the same protocol:
// create `<file>.lock` exclusively, append, delete it. A lock older than this is a crashed writer.
const STALE_AFTER_MS = 30_000;
const RETRY_DELAY = Duration.millis(25);
const MAX_ATTEMPTS = 400;

export class GameVcsLockTimeoutError extends Schema.TaggedError<GameVcsLockTimeoutError>()(
  "GameVcsLockTimeoutError",
  { filePath: Schema.String },
) {
  override get message(): string {
    return `Timed out waiting for the append lock on ${this.filePath}.`;
  }
}

const acquire = Effect.fn("gamedev.appendLock.acquire")(function* (lockPath: string) {
  const fs = yield* FileSystem.FileSystem;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const created = yield* fs
      .writeFileString(lockPath, "", { flag: "wx" })
      .pipe(Effect.as(true), Effect.catchTags({ PlatformError: () => Effect.succeed(false) }));
    if (created) return;
    const info = yield* fs.stat(lockPath).pipe(Effect.option);
    const now = yield* Clock.currentTimeMillis;
    if (
      Option.isSome(info) &&
      Option.isSome(info.value.mtime) &&
      now - info.value.mtime.value.getTime() > STALE_AFTER_MS
    ) {
      yield* fs.remove(lockPath).pipe(Effect.ignore);
      continue;
    }
    yield* Effect.sleep(RETRY_DELAY);
  }
  return yield* new GameVcsLockTimeoutError({ filePath: lockPath });
});

/** Runs `effect` while holding the advisory append lock for `filePath`. */
export const withAppendLock = Effect.fn("gamedev.appendLock.withAppendLock")(function* <A, E, R>(
  filePath: string,
  effect: Effect.Effect<A, E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const lockPath = `${filePath}.lock`;
  return yield* Effect.acquireUseRelease(
    acquire(lockPath),
    () => effect,
    () => fs.remove(lockPath).pipe(Effect.ignore),
  );
});
