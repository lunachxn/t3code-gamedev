import { isOfficialT3Home } from "@t3tools/shared/devHome";
import * as Option from "effect/Option";

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(
  t3Home: Option.Option<string>,
  homeDirectory: string,
): Option.Option<string> {
  if (Option.isNone(t3Home)) {
    return Option.none();
  }
  const trimmed = t3Home.value.trim();
  return trimmed.length > 0 && !isOfficialT3Home(trimmed, homeDirectory)
    ? Option.some(trimmed)
    : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.t3Home, input.homeDirectory), () =>
    input.joinPath(input.homeDirectory, ".forge-studio"),
  );
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly homeDirectory: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment &&
    Option.isNone(normalizeConfiguredBaseDir(input.t3Home, input.homeDirectory));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
