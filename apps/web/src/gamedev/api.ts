import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { ActiveLeaseRecord, GameDevSnapshot } from "@t3tools/gamedev-contracts";

function buildHeaders(
  connection: PreparedConnection | null,
  extra?: Record<string, string>,
): { readonly headers: Record<string, string>; readonly credentials: RequestCredentials } {
  const headers: Record<string, string> = { ...extra };
  if (connection?.httpAuthorization?._tag === "Bearer") {
    headers.authorization = `Bearer ${connection.httpAuthorization.token}`;
    return { headers, credentials: "same-origin" };
  }
  return { headers, credentials: "include" };
}

function buildUrl(connection: PreparedConnection | null, path: string): string {
  if (!connection || !connection.httpBaseUrl) return path;
  const base = connection.httpBaseUrl.endsWith("/")
    ? connection.httpBaseUrl.slice(0, -1)
    : connection.httpBaseUrl;
  return `${base}${path}`;
}

export async function fetchGameDevSnapshot(
  connection: PreparedConnection | null,
  options: {
    readonly projectId?: string;
    readonly cwd?: string;
    readonly refresh?: boolean;
    readonly signal?: AbortSignal;
  } = {},
): Promise<GameDevSnapshot> {
  const params = new URLSearchParams();
  if (options.projectId) params.set("projectId", options.projectId);
  if (options.cwd) params.set("cwd", options.cwd);
  if (options.refresh) params.set("refresh", "1");
  const qs = params.toString();
  const url = buildUrl(connection, `/api/gamedev/snapshot${qs ? `?${qs}` : ""}`);
  const { headers, credentials } = buildHeaders(connection);

  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
    credentials,
    headers,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to load Forge Studio snapshot (${response.status}): ${text}`);
  }
  return (await response.json()) as GameDevSnapshot;
}

export async function postGameDevLeaseTouch(
  connection: PreparedConnection | null,
  payload: {
    readonly projectId?: string;
    readonly cwd?: string;
    readonly threadId: string;
    readonly model: string;
    readonly worktree: string;
    readonly path: string;
    readonly assetId?: string;
  },
): Promise<ActiveLeaseRecord> {
  const url = buildUrl(connection, "/api/gamedev/leases/touch");
  const { headers, credentials } = buildHeaders(connection, { "Content-Type": "application/json" });
  const response = await fetch(url, {
    method: "POST",
    cache: "no-store",
    credentials,
    headers,
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(`Failed to record advisory lease (${response.status})`);
  }
  return (await response.json()) as ActiveLeaseRecord;
}
