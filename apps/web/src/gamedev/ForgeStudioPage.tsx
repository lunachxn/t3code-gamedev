import type {
  AssetStorageHome,
  GameAssetRecord,
  GameDevSnapshot,
} from "@t3tools/gamedev-contracts";
import * as Option from "effect/Option";
import {
  AlertTriangleIcon,
  BookOpenIcon,
  BoxIcon,
  CheckCircle2Icon,
  CopyIcon,
  GitBranchIcon,
  LayersIcon,
  LockIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  BotIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import { useProjects } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { usePreparedConnection } from "../state/session";
import { SidebarInset } from "../components/ui/sidebar";
import { fetchGameDevSnapshot, postGameDevLeaseTouch } from "./api";
import { AssetViewportCanvas } from "./AssetViewportCanvas";
import { ForgeThreadPanel } from "./ForgeThreadPanel";

type WorkspacePreset = "director" | "vault" | "gaps" | "radar" | "handbook";

const STORAGE_LABELS: Record<AssetStorageHome, string> = {
  repo: "src / Repo",
  "studio-only": "Studio Only",
  "local-kit": "Local-Only Kit",
  "external-tool": "External Tool",
  "gamevcs-cas": "GameVCS CAS",
};

function severityBadgeClass(severity: string): string {
  if (severity === "ban") {
    return "border-rose-500/60 bg-rose-500/15 text-rose-300";
  }
  if (severity === "defect") {
    return "border-amber-500/60 bg-amber-500/15 text-amber-300";
  }
  if (severity === "approved") {
    return "border-emerald-500/60 bg-emerald-500/15 text-emerald-300";
  }
  return "border-sky-500/50 bg-sky-500/15 text-sky-300";
}

function buildIterationBrief(snapshot: GameDevSnapshot, asset: GameAssetRecord | null): string {
  const lines: Array<string> = [
    `# Forge Studio Iteration Brief (${snapshot.gitBranch} @ ${snapshot.gitHead})`,
    `Workspace: ${snapshot.workspaceRoot}`,
  ];
  if (asset) {
    lines.push(
      ``,
      `## Target Asset: ${asset.id} (${asset.kind})`,
      `- Storage Home: ${asset.storageHome}${asset.localOnly ? " [LOCAL-ONLY: NEVER UPLOAD OR REDISTRIBUTE]" : ""}`,
      ...(asset.repoPath ? [`- Repo Path: ${asset.repoPath}`] : []),
      ...(asset.studioPath ? [`- Studio Path: ${asset.studioPath}`] : []),
      `- Reverse Luau Callers (${asset.usedBy.length}): ${asset.usedBy.join(", ") || "none indexed"}`,
    );
    if (asset.notes.length > 0) {
      lines.push(``, `### Repo-Wide Model Notes & Bans`);
      for (const note of asset.notes) {
        lines.push(
          `- [${note.severity.toUpperCase()} · ${note.tag}] ${note.excerpt} (${note.sourcePath}${note.sourceLine ? `:${note.sourceLine}` : ""})`,
        );
      }
    }
  }
  if (snapshot.clashes.length > 0) {
    lines.push(``, `## Active Merge Clashes (${snapshot.clashes.length})`);
    for (const clash of snapshot.clashes) {
      lines.push(`- ${clash.branchA} <-> ${clash.branchB}: ${clash.conflictingFiles.join(", ")}`);
    }
  }
  if (snapshot.rules.length > 0) {
    lines.push(``, `## Active Design Handbook Rules`);
    for (const rule of snapshot.rules) {
      lines.push(`- [${rule.tier}] ${rule.title} (${rule.sourcePath}): ${rule.summary}`);
    }
  }
  return lines.join("\n");
}

export function ForgeStudioPage() {
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const prepared = Option.getOrNull(usePreparedConnection(primaryEnvironmentId));

  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [preset, setPreset] = useState<WorkspacePreset>("director");
  const [snapshot, setSnapshot] = useState<GameDevSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [storageFilter, setStorageFilter] = useState<string>("all");
  const [onlyNoted, setOnlyNoted] = useState(false);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [leaseBusy, setLeaseBusy] = useState(false);
  const [selectedThread, setSelectedThread] = useState<{ id: string; model: string } | null>(null);

  const defaultProject =
    projects.find((p) => p.title.toLowerCase().includes("alchemy")) ?? projects[0] ?? null;
  const activeProjectId = selectedProjectId || (defaultProject?.id ?? "");
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const loadSnapshot = useStableCallback(
    async (
      connection: typeof prepared,
      projectId: string,
      refresh: boolean = false,
      signal?: AbortSignal,
    ) => {
      setLoading(true);
      setError(null);
      const result = await fetchGameDevSnapshot(connection, {
        ...(projectId ? { projectId } : {}),
        refresh,
        ...(signal ? { signal } : {}),
      }).then(
        (data) => ({ ok: true as const, data }),
        (err: unknown) => ({
          ok: false as const,
          message: err instanceof Error ? err.message : "Failed to load Forge Studio snapshot.",
        }),
      );
      if (signal?.aborted) return;
      setLoading(false);
      if (result.ok) {
        setSnapshot(result.data);
        if (result.data.assets.length > 0) {
          setSelectedAssetId((current) => {
            if (current && result.data.assets.some((a) => a.id === current)) return current;
            const noted = result.data.assets.find((a) => a.notes.length > 0);
            return noted?.id ?? result.data.assets[0]?.id ?? null;
          });
        }
      } else {
        setError(result.message);
      }
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the snapshot over HTTP and aborts it on unmount or project change
  useEffect(() => {
    const controller = new AbortController();
    void loadSnapshot(prepared, activeProjectId, false, controller.signal);
    return () => {
      controller.abort();
    };
  }, [activeProjectId, loadSnapshot, prepared]);

  const assets = snapshot?.assets ?? [];
  const availableKinds = Array.from(new Set(assets.map((a) => a.kind))).toSorted();

  const filteredAssets = assets.filter((asset) => {
    if (kindFilter !== "all" && asset.kind !== kindFilter) return false;
    if (storageFilter !== "all" && asset.storageHome !== storageFilter) return false;
    if (onlyNoted && asset.notes.length === 0) return false;
    const q = searchQuery.trim().toLowerCase();
    if (q.length > 0) {
      const hay = [
        asset.id,
        asset.what,
        asset.kind,
        asset.storageHome,
        asset.repoPath ?? "",
        asset.studioPath ?? "",
        ...asset.usedBy,
        ...asset.notes.map((n) => `${n.tag} ${n.excerpt}`),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const selectedAsset =
    assets.find((a) => a.id === selectedAssetId) ?? filteredAssets[0] ?? assets[0] ?? null;

  const handleCopyBrief = useStableCallback(async () => {
    if (!snapshot) return;
    const brief = buildIterationBrief(snapshot, selectedAsset);
    await navigator.clipboard.writeText(brief).catch(() => undefined);
    setCopiedNotice(true);
    setTimeout(() => setCopiedNotice(false), 1800);
  });

  const handleTouchLease = useStableCallback(async () => {
    if (!snapshot || !selectedAsset) return;
    setLeaseBusy(true);
    const targetPath = selectedAsset.repoPath ?? selectedAsset.studioPath ?? selectedAsset.id;
    await postGameDevLeaseTouch(prepared, {
      ...(activeProjectId ? { projectId: activeProjectId } : {}),
      threadId: selectedThread?.id ?? "forge-director-ui",
      model: selectedThread?.model ?? "director-cockpit",
      worktree: snapshot.gitBranch,
      path: targetPath,
      assetId: selectedAsset.id,
    }).catch(() => undefined);
    setLeaseBusy(false);
    void loadSnapshot(prepared, activeProjectId, true);
  });

  const clashCount = snapshot?.stats.mergeClashes ?? 0;
  const gapCount = snapshot?.stats.planGaps ?? 0;
  const noteCount = snapshot?.stats.totalModelNotes ?? 0;

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-col overflow-hidden bg-[#0b0e14] text-slate-100">
      {/* Top Command Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 bg-[#101520] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="flex size-6 items-center justify-center rounded border border-amber-500/50 bg-amber-500/15 text-amber-300">
              <LayersIcon className="size-3.5" />
            </span>
            <span className="font-semibold tracking-tight text-sm text-slate-100">
              Forge Studio
            </span>
            <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-3xs text-amber-300">
              DIRECTOR
            </span>
          </div>

          {projects.length > 0 ? (
            <select
              aria-label="Game project workspace"
              value={activeProjectId}
              onChange={(event) => setSelectedProjectId(event.target.value)}
              className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-xs text-slate-100 outline-none focus:border-amber-500"
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          ) : null}

          {snapshot ? (
            <div className="flex items-center gap-1.5 font-mono text-2xs text-slate-400">
              <GitBranchIcon className="size-3.5 text-amber-400" />
              <span className="text-slate-200">{snapshot.gitBranch}</span>
              <span>@ {snapshot.gitHead}</span>
            </div>
          ) : null}
        </div>

        {/* Workspace Presets */}
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              ["director", "Director 4-Tile"],
              ["vault", "Asset Vault"],
              ["gaps", "Plan Gaps"],
              ["radar", "Merge Radar"],
              ["handbook", "Handbook"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setPreset(id)}
              className={
                preset === id
                  ? "rounded border border-amber-500/60 bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-200"
                  : "rounded border border-transparent px-2.5 py-1 text-xs text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
              }
            >
              {label}
            </button>
          ))}
        </div>

        {/* Live Telemetry & Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopyBrief()}
            disabled={!snapshot}
            className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 hover:border-amber-500/60 disabled:opacity-40"
          >
            <CopyIcon className="size-3.5 text-amber-300" />
            <span>{copiedNotice ? "Copied Brief" : "Copy Scoped Brief"}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadSnapshot(prepared, activeProjectId, true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded border border-amber-500/50 bg-amber-500/15 px-2.5 py-1 text-xs text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
          >
            <RefreshCwIcon className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
            <span>{loading ? "Indexing..." : "Refresh"}</span>
          </button>
        </div>
      </header>

      {/* Iteration Pulse & Stats Strip */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 bg-[#0e131d] px-4 py-1.5 font-mono text-2xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1 text-slate-300">
            <BoxIcon className="size-3 text-sky-400" />
            <strong>{snapshot?.stats.assetCollections ?? 0}</strong> assets
          </span>
          <span className="inline-flex items-center gap-1 text-amber-300">
            <BotIcon className="size-3" />
            <strong>{noteCount}</strong> model notes
          </span>
          <span className="inline-flex items-center gap-1 text-orange-300">
            <AlertTriangleIcon className="size-3" />
            <strong>{gapCount}</strong> plan gaps
          </span>
          <span className="text-slate-300">
            <strong>{snapshot?.stats.uiStoryCount ?? 0}</strong> UI stories
          </span>
          <span className="text-slate-300">
            <strong>{snapshot?.stats.activeWorktrees ?? 0}</strong> worktrees
          </span>
          <span className={clashCount > 0 ? "text-rose-300 font-semibold" : "text-emerald-300"}>
            <strong>{clashCount}</strong> merge clashes
          </span>
          <span className="text-indigo-300">
            <strong>{snapshot?.stats.activeLeases ?? 0}</strong> active leases
          </span>
        </div>
        {snapshot ? (
          <span className="truncate text-3xs text-slate-500">{snapshot.workspaceRoot}</span>
        ) : null}
      </div>

      {error ? (
        <div className="m-4 rounded-md border border-rose-500/50 bg-rose-500/10 p-3 font-mono text-xs text-rose-200">
          {error}
        </div>
      ) : null}

      {/* Main Spatial Workspace Body */}
      <main className="min-h-0 flex-1 overflow-auto p-3 scrollbar-gutter-both">
        {preset === "director" ? (
          <div className="grid h-full min-h-[640px] grid-cols-1 gap-3 xl:grid-cols-12">
            {/* Tile 1: Blueprint Cohesion, Plan Gaps & Outcomes */}
            <section className="flex min-h-[300px] flex-col rounded-lg border border-slate-800 bg-[#111622] p-3 xl:col-span-5">
              <div className="mb-2 flex items-center justify-between border-b border-slate-800/80 pb-2">
                <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                  1 · Cohesion Radar & Plan Gaps
                </h2>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-3xs text-slate-300">
                  {snapshot?.planGaps.length ?? 0} open
                </span>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto pr-1">
                {(snapshot?.planGaps ?? []).length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">
                    No open plan gaps indexed in this workspace.
                  </p>
                ) : (
                  (snapshot?.planGaps ?? []).map((gap) => (
                    <div
                      key={gap.id}
                      className="rounded border border-slate-800/90 bg-slate-950/60 p-2.5"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-3xs uppercase text-amber-200">
                          {gap.kind}
                        </span>
                        <span className="truncate font-mono text-3xs text-slate-400">
                          {gap.system}
                        </span>
                      </div>
                      <p className="text-xs font-medium text-slate-100">{gap.title}</p>
                      <p className="mt-1 text-2xs leading-relaxed text-slate-400">{gap.detail}</p>
                      <p className="mt-1.5 font-mono text-3xs text-slate-500">
                        {gap.sourcePath}
                        {gap.sourceLine ? `:${gap.sourceLine}` : ""}
                      </p>
                    </div>
                  ))
                )}

                {(snapshot?.recentOutcomes ?? []).length > 0 ? (
                  <div className="pt-2">
                    <div className="mb-1.5 font-mono text-3xs uppercase tracking-wider text-slate-400">
                      Recent Agent Outcomes
                    </div>
                    <div className="space-y-1.5">
                      {(snapshot?.recentOutcomes ?? []).slice(0, 5).map((outcome) => (
                        <div
                          key={`${outcome.date}-${outcome.plan}-${outcome.outcome}`}
                          className="rounded border border-slate-800/70 bg-slate-950/40 px-2.5 py-1.5 text-2xs"
                        >
                          <div className="flex items-center justify-between gap-2 font-mono text-3xs">
                            <span className="text-emerald-300">{outcome.plan}</span>
                            <span className="text-slate-500">{outcome.date}</span>
                          </div>
                          <p className="mt-0.5 text-slate-200">{outcome.task || outcome.outcome}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </section>

            {/* Tile 2: Adaptive Live Asset Viewport */}
            <section className="flex min-h-[300px] flex-col rounded-lg border border-slate-800 bg-[#111622] p-3 xl:col-span-7">
              <div className="mb-2 flex items-center justify-between border-b border-slate-800/80 pb-2">
                <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                  2 · Live Adaptive Asset Viewport
                </h2>
                {selectedAsset ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleTouchLease()}
                      disabled={leaseBusy}
                      className="rounded border border-indigo-400/50 bg-indigo-500/15 px-2 py-0.5 font-mono text-3xs text-indigo-200 hover:bg-indigo-500/25"
                    >
                      {leaseBusy ? "Recording..." : "+ Touch Advisory Lease"}
                    </button>
                  </div>
                ) : null}
              </div>
              <div className="min-h-0 flex-1">
                <AssetViewportCanvas asset={selectedAsset} />
              </div>
            </section>

            {/* Tile 3: Unified Asset Vault + Cross-Repo Model Notes */}
            <section className="flex min-h-[320px] flex-col rounded-lg border border-slate-800 bg-[#111622] p-3 xl:col-span-7">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                  3 · Unified Asset Vault, Storage Homes & Model Notes
                </h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Filter assets, callers, notes..."
                    className="w-44 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-2xs text-slate-100 outline-none focus:border-amber-500"
                  />
                  <select
                    aria-label="Filter asset kind"
                    value={kindFilter}
                    onChange={(event) => setKindFilter(event.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-2xs text-slate-200"
                  >
                    <option value="all">All kinds</option>
                    {availableKinds.map((kind) => (
                      <option key={kind} value={kind}>
                        {kind}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter storage home"
                    value={storageFilter}
                    onChange={(event) => setStorageFilter(event.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-2xs text-slate-200"
                  >
                    <option value="all">All homes</option>
                    <option value="repo">src / Repo</option>
                    <option value="studio-only">Studio Only</option>
                    <option value="local-kit">Local-Only Kit</option>
                    <option value="external-tool">External Tool</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setOnlyNoted((v) => !v)}
                    className={
                      onlyNoted
                        ? "rounded border border-amber-500/60 bg-amber-500/20 px-2 py-1 font-mono text-3xs text-amber-200"
                        : "rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-3xs text-slate-400"
                    }
                  >
                    Noted Only
                  </button>
                </div>
              </div>

              <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-12">
                {/* Asset List */}
                <div className="space-y-1.5 overflow-y-auto pr-1 md:col-span-6">
                  {filteredAssets.map((asset) => {
                    const active = selectedAsset?.id === asset.id;
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() => setSelectedAssetId(asset.id)}
                        className={
                          active
                            ? "w-full rounded border border-amber-500/70 bg-amber-500/10 p-2 text-left"
                            : "w-full rounded border border-slate-800/80 bg-slate-950/60 p-2 text-left hover:border-slate-700"
                        }
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-mono text-xs font-semibold text-slate-100">
                            {asset.id}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            {asset.localOnly ? <LockIcon className="size-3 text-rose-400" /> : null}
                            {asset.notes.length > 0 ? (
                              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-3xs text-amber-200">
                                {asset.notes.length} note{asset.notes.length === 1 ? "" : "s"}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <p className="mt-0.5 line-clamp-1 text-2xs text-slate-400">
                          {asset.what || asset.repoPath || asset.studioPath}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-3xs text-slate-400">
                          <span className="rounded bg-slate-900 px-1.5 py-0.5 uppercase text-sky-300">
                            {asset.kind}
                          </span>
                          <span className="rounded bg-slate-900 px-1.5 py-0.5">
                            {STORAGE_LABELS[asset.storageHome]}
                          </span>
                          <span>{asset.usedBy.length} callers</span>
                          {asset.fileCount > 0 ? <span>{asset.fileCount} files</span> : null}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Selected Asset Inspector + Repo-Wide Model Notes */}
                <div className="flex flex-col gap-2 overflow-y-auto rounded border border-slate-800/90 bg-slate-950/70 p-2.5 md:col-span-6">
                  {selectedAsset ? (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-mono text-xs font-semibold text-amber-200">
                            {selectedAsset.id}
                          </div>
                          <p className="mt-0.5 text-2xs text-slate-300">{selectedAsset.what}</p>
                        </div>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-3xs uppercase text-slate-200">
                          {selectedAsset.status}
                        </span>
                      </div>

                      <div className="space-y-1 rounded border border-slate-800/80 bg-slate-900/50 p-2 font-mono text-3xs text-slate-300">
                        <div>
                          <span className="text-slate-500">HOME: </span>
                          {STORAGE_LABELS[selectedAsset.storageHome]}
                        </div>
                        {selectedAsset.repoPath ? (
                          <div className="truncate">
                            <span className="text-slate-500">DISK: </span>
                            {selectedAsset.repoPath}
                          </div>
                        ) : null}
                        {selectedAsset.studioPath ? (
                          <div className="truncate">
                            <span className="text-slate-500">STUDIO: </span>
                            {selectedAsset.studioPath}
                          </div>
                        ) : null}
                        {selectedAsset.license ? (
                          <div className="text-rose-300">
                            <span className="text-slate-500">LICENSE: </span>
                            {selectedAsset.license}
                          </div>
                        ) : null}
                      </div>

                      {/* Reverse Callers */}
                      <div>
                        <div className="mb-1 font-mono text-3xs uppercase tracking-wider text-slate-400">
                          Used By ({selectedAsset.usedBy.length} Luau Callers)
                        </div>
                        {selectedAsset.usedBy.length === 0 ? (
                          <p className="font-mono text-3xs text-slate-500">
                            No direct Luau require/path hits indexed.
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {selectedAsset.usedBy.slice(0, 8).map((caller) => (
                              <span
                                key={caller}
                                className="max-w-full truncate rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 font-mono text-3xs text-sky-300"
                              >
                                {caller}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Repo-Wide Model Notes & Bans */}
                      <div>
                        <div className="mb-1 font-mono text-3xs uppercase tracking-wider text-amber-300">
                          Model Notes, Plans & Warnings ({selectedAsset.notes.length})
                        </div>
                        {selectedAsset.notes.length === 0 ? (
                          <p className="font-mono text-3xs text-slate-500">
                            No model warnings or plan notes linked to this asset.
                          </p>
                        ) : (
                          <div className="space-y-1.5">
                            {selectedAsset.notes.map((note) => (
                              <div
                                key={note.id}
                                className="rounded border border-slate-800 bg-slate-900/70 p-2 text-2xs"
                              >
                                <div className="mb-1 flex items-center justify-between gap-1">
                                  <span
                                    className={`rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase ${severityBadgeClass(note.severity)}`}
                                  >
                                    {note.tag}
                                  </span>
                                  <span className="font-mono text-3xs text-slate-500">
                                    {note.author}
                                  </span>
                                </div>
                                <p className="text-slate-200">{note.excerpt}</p>
                                <p className="mt-1 font-mono text-3xs text-slate-500">
                                  {note.sourcePath}
                                  {note.sourceLine ? `:${note.sourceLine}` : ""}
                                </p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    <p className="py-8 text-center text-xs text-slate-500">
                      Select an asset to inspect callers, storage home, and cross-repo model notes.
                    </p>
                  )}
                </div>
              </div>
            </section>

            {/* Tile 4: Merge Radar, Worktrees, Advisory Leases & Scoped Design Rules */}
            <section className="flex min-h-[320px] flex-col rounded-lg border border-slate-800 bg-[#111622] p-3 xl:col-span-5">
              <div className="mb-2 flex items-center justify-between border-b border-slate-800/80 pb-2">
                <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                  4 · Merge Radar, Active Leases & Design Rules
                </h2>
                <span
                  className={
                    clashCount > 0
                      ? "rounded border border-rose-500/50 bg-rose-500/15 px-1.5 py-0.5 font-mono text-3xs text-rose-200"
                      : "rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-3xs text-emerald-300"
                  }
                >
                  {clashCount > 0 ? `${clashCount} CLASHES` : "MERGE SAFE"}
                </span>
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto pr-1">
                {/* Clashes */}
                {(snapshot?.clashes ?? []).length > 0 ? (
                  <div className="space-y-1.5">
                    {(snapshot?.clashes ?? []).map((clash) => (
                      <div
                        key={clash.id}
                        className="rounded border border-rose-500/60 bg-rose-500/10 p-2 text-xs text-rose-100"
                      >
                        <div className="flex items-center gap-1.5 font-mono font-semibold">
                          <ShieldAlertIcon className="size-3.5 text-rose-400" />
                          <span>
                            {clash.branchA} ↔ {clash.branchB}
                          </span>
                        </div>
                        <p className="mt-1 text-2xs text-rose-200/90">{clash.summary}</p>
                        {clash.conflictingFiles.length > 0 ? (
                          <div className="mt-1 font-mono text-3xs text-rose-300">
                            {clash.conflictingFiles.join(", ")}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 rounded border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-1.5 font-mono text-2xs text-emerald-300">
                    <CheckCircle2Icon className="size-3.5 shrink-0" />
                    <span>Zero git merge-tree conflicts across active named branches.</span>
                  </div>
                )}

                {/* Active Leases */}
                <div>
                  <div className="mb-1 font-mono text-3xs uppercase tracking-wider text-indigo-300">
                    Advisory TTL Leases ({snapshot?.leases.length ?? 0})
                  </div>
                  {(snapshot?.leases ?? []).length === 0 ? (
                    <p className="font-mono text-3xs text-slate-500">
                      No active leases in .gamevcs/leases.jsonl.
                    </p>
                  ) : (
                    <div className="space-y-1">
                      {(snapshot?.leases ?? []).slice(0, 6).map((lease) => (
                        <div
                          key={`${lease.threadId}-${lease.path}`}
                          className="rounded border border-indigo-500/30 bg-indigo-500/10 px-2 py-1 font-mono text-3xs"
                        >
                          <div className="flex justify-between gap-2 text-indigo-200">
                            <span className="truncate">{lease.path}</span>
                            <span className="shrink-0">{lease.model}</span>
                          </div>
                          <div className="text-slate-400">
                            {lease.worktree} · {lease.threadId}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Active Worktrees */}
                <div>
                  <div className="mb-1 font-mono text-3xs uppercase tracking-wider text-slate-400">
                    Active Git Worktrees ({snapshot?.worktrees.length ?? 0})
                  </div>
                  <div className="space-y-1">
                    {(snapshot?.worktrees ?? []).slice(0, 8).map((wt) => (
                      <div
                        key={wt.path}
                        className="flex items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-950/60 px-2 py-1 font-mono text-3xs"
                      >
                        <span className="truncate text-slate-200">
                          {wt.isMain ? "★ " : ""}
                          {wt.branch}
                        </span>
                        <span className="shrink-0 text-slate-400">
                          {wt.dirtyCount > 0 ? `${wt.dirtyCount} dirty` : "clean"} · {wt.head}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Scoped Design Handbook Rules */}
                <div>
                  <div className="mb-1 flex items-center gap-1.5 font-mono text-3xs uppercase tracking-wider text-amber-300">
                    <BookOpenIcon className="size-3" />
                    <span>Design Handbook Rules ({snapshot?.rules.length ?? 0})</span>
                  </div>
                  <div className="space-y-1.5">
                    {(snapshot?.rules ?? []).map((rule) => (
                      <div
                        key={rule.id}
                        className="rounded border border-slate-800 bg-slate-950/70 p-2 text-2xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-100">{rule.title}</span>
                          <span
                            className={
                              rule.tier === "floor_blocker"
                                ? "shrink-0 rounded border border-rose-500/50 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[9px] uppercase text-rose-200"
                                : "shrink-0 rounded border border-sky-500/50 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[9px] uppercase text-sky-200"
                            }
                          >
                            {rule.tier === "floor_blocker" ? "BLOCKER" : "COHESION"}
                          </span>
                        </div>
                        <p className="mt-1 text-3xs text-slate-400">{rule.summary}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            <ForgeThreadPanel
              project={activeProject}
              selectedThreadId={selectedThread?.id ?? null}
              onSelectThread={(thread) =>
                setSelectedThread({ id: thread.id, model: thread.modelSelection?.model ?? "" })
              }
              brief={snapshot ? buildIterationBrief(snapshot, selectedAsset) : null}
            />
          </div>
        ) : preset === "vault" ? (
          <div className="grid h-full grid-cols-1 gap-3 lg:grid-cols-12">
            <div className="flex flex-col rounded-lg border border-slate-800 bg-[#111622] p-3 lg:col-span-5">
              <div className="mb-2 flex items-center gap-2">
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder="Search all assets, callers, warnings..."
                  className="flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                />
                <span className="font-mono text-xs text-slate-400">{filteredAssets.length}</span>
              </div>
              <div className="flex-1 space-y-1.5 overflow-y-auto">
                {filteredAssets.map((asset) => (
                  <button
                    key={asset.id}
                    type="button"
                    onClick={() => setSelectedAssetId(asset.id)}
                    className={
                      selectedAsset?.id === asset.id
                        ? "w-full rounded border border-amber-500/70 bg-amber-500/10 p-2.5 text-left"
                        : "w-full rounded border border-slate-800 bg-slate-950/60 p-2.5 text-left hover:border-slate-700"
                    }
                  >
                    <div className="flex items-center justify-between font-mono text-xs">
                      <span className="font-semibold text-slate-100">{asset.id}</span>
                      <span className="text-3xs text-sky-300 uppercase">{asset.kind}</span>
                    </div>
                    <p className="mt-1 text-2xs text-slate-400">{asset.what}</p>
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-3 rounded-lg border border-slate-800 bg-[#111622] p-3 lg:col-span-7">
              <div className="h-[320px]">
                <AssetViewportCanvas asset={selectedAsset} />
              </div>
              {selectedAsset ? (
                <div className="flex-1 overflow-y-auto rounded border border-slate-800 bg-slate-950/70 p-3 font-mono text-xs">
                  <div className="font-semibold text-amber-200">{selectedAsset.id}</div>
                  <p className="mt-1 font-sans text-slate-300">{selectedAsset.what}</p>
                  <div className="mt-3 space-y-1.5">
                    {selectedAsset.notes.map((note) => (
                      <div key={note.id} className="rounded border border-slate-800 p-2">
                        <span className="text-amber-300">[{note.tag}]</span> {note.excerpt}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : preset === "gaps" ? (
          <div className="mx-auto max-w-5xl space-y-3">
            {(snapshot?.planGaps ?? []).map((gap) => (
              <div key={gap.id} className="rounded-lg border border-slate-800 bg-[#111622] p-4">
                <div className="flex items-center justify-between font-mono text-xs">
                  <span className="text-amber-300 uppercase">{gap.kind}</span>
                  <span className="text-slate-400">{gap.system}</span>
                </div>
                <h3 className="mt-1 text-sm font-semibold text-slate-100">{gap.title}</h3>
                <p className="mt-1 text-xs text-slate-300">{gap.detail}</p>
                <p className="mt-2 font-mono text-2xs text-slate-500">
                  {gap.sourcePath}
                  {gap.sourceLine ? `:${gap.sourceLine}` : ""}
                </p>
              </div>
            ))}
          </div>
        ) : preset === "radar" ? (
          <div className="mx-auto max-w-5xl space-y-3">
            <div className="rounded-lg border border-slate-800 bg-[#111622] p-4">
              <h3 className="font-mono text-xs font-semibold uppercase text-amber-300">
                Git Worktrees ({snapshot?.worktrees.length ?? 0}) & Dry-Merge Clashes ({clashCount})
              </h3>
              <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
                {(snapshot?.worktrees ?? []).map((wt) => (
                  <div
                    key={wt.path}
                    className="rounded border border-slate-800 bg-slate-950/70 p-2.5 font-mono text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-100">{wt.branch}</span>
                      <span className="text-3xs text-slate-400">
                        {wt.dirtyCount} dirty · {wt.head}
                      </span>
                    </div>
                    <div className="mt-1 truncate text-3xs text-slate-500">{wt.path}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-5xl space-y-3">
            {(snapshot?.rules ?? []).map((rule) => (
              <div key={rule.id} className="rounded-lg border border-slate-800 bg-[#111622] p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-100">{rule.title}</h3>
                  <span className="rounded border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 font-mono text-3xs uppercase text-amber-200">
                    {rule.tier} · {rule.version}
                  </span>
                </div>
                <p className="mt-2 text-xs text-slate-300">{rule.summary}</p>
                <div className="mt-2 flex flex-wrap gap-1.5 font-mono text-3xs text-slate-400">
                  {rule.appliesTo.map((glob) => (
                    <span key={glob} className="rounded bg-slate-900 px-1.5 py-0.5">
                      {glob}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
    </SidebarInset>
  );
}
