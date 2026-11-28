import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import { GameVcsStage } from "@t3tools/gamedev-contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { requestUrl } from "../requestUrl.ts";
import * as GameDevService from "./GameDevService.ts";

const NO_STORE = { "Cache-Control": "no-store" } as const;

const LeaseTouchPayload = Schema.Struct({
  projectId: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  threadId: Schema.String,
  model: Schema.String,
  worktree: Schema.String,
  path: Schema.String,
  assetId: Schema.optionalKey(Schema.String),
  ttlMs: Schema.optionalKey(Schema.Finite),
});

const RevisionPayload = Schema.Struct({
  projectId: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  assetId: Schema.String,
  stage: GameVcsStage,
  authorModel: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
  gitCommitSha: Schema.optionalKey(Schema.String),
  tripoProjectId: Schema.optionalKey(Schema.String),
  mayaApprovalToken: Schema.optionalKey(Schema.String),
  localOnlyLicense: Schema.optionalKey(Schema.Boolean),
  note: Schema.optionalKey(Schema.String),
  blobHashes: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const jsonError = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

const authenticateScope = Effect.fn("gamedev.http.authenticateScope")(function* (
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  request: HttpServerRequest.HttpServerRequest,
  scope: AuthEnvironmentScope,
) {
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.result);
  if (session._tag === "Failure") {
    return Option.some(jsonError(401, "unauthorized"));
  }
  if (!session.success.scopes.includes(scope)) {
    return Option.some(jsonError(403, "forbidden"));
  }
  return Option.none();
});

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const gamedev = yield* GameDevService.GameDevService;

    return Layer.mergeAll(
      HttpRouter.add(
        "GET",
        "/api/gamedev/snapshot",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const denied = yield* authenticateScope(auth, request, AuthOrchestrationReadScope);
          if (Option.isSome(denied)) return denied.value;

          const parsedUrl = requestUrl(request);
          const params = Option.isSome(parsedUrl)
            ? parsedUrl.value.searchParams
            : new URLSearchParams();
          const projectId = params.get("projectId") ?? undefined;
          const cwd = params.get("cwd") ?? undefined;
          const refresh = params.get("refresh") === "1" || params.get("refresh") === "true";

          return yield* gamedev.snapshot({ projectId, cwd, refresh }).pipe(
            Effect.map((snap) => HttpServerResponse.jsonUnsafe(snap, { headers: NO_STORE })),
            Effect.catch((error) =>
              Effect.succeed(
                jsonError(error.code === "invalid_workspace" ? 400 : 500, error.message),
              ),
            ),
          );
        }),
      ),
      HttpRouter.add(
        "GET",
        "/api/gamedev/rules",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const denied = yield* authenticateScope(auth, request, AuthOrchestrationReadScope);
          if (Option.isSome(denied)) return denied.value;

          const parsedUrl = requestUrl(request);
          const params = Option.isSome(parsedUrl)
            ? parsedUrl.value.searchParams
            : new URLSearchParams();
          const projectId = params.get("projectId") ?? undefined;
          const cwd = params.get("cwd") ?? undefined;
          const pathsParam = params.get("paths") ?? "";
          const paths = pathsParam
            .split(",")
            .map((p) => p.trim())
            .filter((p) => p.length > 0);

          return yield* gamedev.rulesForPaths({ projectId, cwd, paths }).pipe(
            Effect.map((rules) => HttpServerResponse.jsonUnsafe({ rules }, { headers: NO_STORE })),
            Effect.catch((error) =>
              Effect.succeed(
                jsonError(error.code === "invalid_workspace" ? 400 : 500, error.message),
              ),
            ),
          );
        }),
      ),
      HttpRouter.add(
        "POST",
        "/api/gamedev/leases/touch",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const denied = yield* authenticateScope(auth, request, AuthOrchestrationOperateScope);
          if (Option.isSome(denied)) return denied.value;

          const body = yield* HttpServerRequest.schemaBodyJson(LeaseTouchPayload).pipe(
            Effect.option,
          );
          if (Option.isNone(body)) {
            return jsonError(400, "Invalid lease payload.");
          }

          return yield* gamedev.recordLeaseTouch(body.value).pipe(
            Effect.map((record) => HttpServerResponse.jsonUnsafe(record, { headers: NO_STORE })),
            Effect.catch((error) =>
              Effect.succeed(
                jsonError(error.code === "invalid_workspace" ? 400 : 500, error.message),
              ),
            ),
          );
        }),
      ),
      HttpRouter.add(
        "POST",
        "/api/gamedev/revisions",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const denied = yield* authenticateScope(auth, request, AuthOrchestrationOperateScope);
          if (Option.isSome(denied)) return denied.value;

          const body = yield* HttpServerRequest.schemaBodyJson(RevisionPayload).pipe(Effect.option);
          if (Option.isNone(body)) {
            return jsonError(400, "Invalid revision payload.");
          }

          return yield* gamedev.recordRevision(body.value).pipe(
            Effect.map((record) => HttpServerResponse.jsonUnsafe(record, { headers: NO_STORE })),
            Effect.catch((error) =>
              Effect.succeed(
                jsonError(error.code === "invalid_workspace" ? 400 : 500, error.message),
              ),
            ),
          );
        }),
      ),
    );
  }),
);
