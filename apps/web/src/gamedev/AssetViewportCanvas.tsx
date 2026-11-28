import type { GameAssetRecord } from "@t3tools/gamedev-contracts";
import { useEffect, useRef, useState, type PointerEvent } from "react";

type ViewportMode = "3d" | "vfx" | "ui";

interface AssetViewportCanvasProps {
  readonly asset: GameAssetRecord | null;
}

function defaultModeForAsset(asset: GameAssetRecord | null): ViewportMode {
  if (!asset) return "3d";
  if (asset.kind === "vfx" || asset.kind === "animation" || asset.kind === "sound") return "vfx";
  if (asset.kind === "ui-art" || asset.kind === "icon" || asset.kind === "catalog") return "ui";
  return "3d";
}

function draw3dRigPreview(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  yaw: number,
  pitch: number,
  opts: {
    readonly wireframe: boolean;
    readonly showBones: boolean;
    readonly emissive: boolean;
    readonly kind: string;
  },
) {
  ctx.clearRect(0, 0, w, h);

  // Studio backdrop gradient
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.42, 16, w * 0.5, h * 0.5, w * 0.62);
  grad.addColorStop(0, "#1c2330");
  grad.addColorStop(1, "#0b0e14");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.58;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);

  const project = (x: number, y: number, z: number): readonly [number, number, number] => {
    const rx = x * cosY - z * sinY;
    const rz0 = x * sinY + z * cosY;
    const ry = y * cosP - rz0 * sinP;
    const rz = y * sinP + rz0 * cosP;
    const fov = 320 / (rz + 5.8);
    return [cx + rx * fov, cy - ry * fov, rz];
  };

  // Floor stud grid
  ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
  ctx.lineWidth = 1;
  for (let i = -3; i <= 3; i += 1) {
    const [x1, y1] = project(i * 0.6, -1.35, -1.8);
    const [x2, y2] = project(i * 0.6, -1.35, 1.8);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    const [x3, y3] = project(-1.8, -1.35, i * 0.6);
    const [x4, y4] = project(1.8, -1.35, i * 0.6);
    ctx.beginPath();
    ctx.moveTo(x3, y3);
    ctx.lineTo(x4, y4);
    ctx.stroke();
  }

  // Stylized block-R15 / prop / weapon volumes
  const boxes: ReadonlyArray<{
    readonly pos: readonly [number, number, number];
    readonly size: readonly [number, number, number];
    readonly fill: string;
    readonly accent?: boolean;
  }> =
    opts.kind === "weapon"
      ? [
          { pos: [0, -0.35, 0], size: [0.16, 0.9, 0.16], fill: "#6b543a" },
          { pos: [0, 0.18, 0], size: [0.82, 0.14, 0.2], fill: "#c6a36b", accent: true },
          { pos: [0, 0.95, 0], size: [0.24, 1.45, 0.08], fill: "#94a3b8", accent: true },
        ]
      : [
          { pos: [0, 1.15, 0], size: [0.68, 0.68, 0.68], fill: "#475569" },
          { pos: [0, 0.25, 0], size: [1.18, 1.12, 0.64], fill: "#64748b", accent: true },
          { pos: [-0.88, 0.25, 0], size: [0.46, 1.08, 0.46], fill: "#475569" },
          { pos: [0.88, 0.25, 0], size: [0.46, 1.08, 0.46], fill: "#475569" },
          { pos: [-0.32, -0.78, 0], size: [0.48, 1.06, 0.48], fill: "#334155" },
          { pos: [0.32, -0.78, 0], size: [0.48, 1.06, 0.48], fill: "#334155" },
        ];

  const faceIndices: ReadonlyArray<readonly [number, number, number, number]> = [
    [0, 1, 2, 3],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [1, 2, 6, 5],
    [0, 3, 7, 4],
  ];

  const quads: Array<{
    readonly pts: ReadonlyArray<readonly [number, number, number]>;
    readonly depth: number;
    readonly fill: string;
    readonly accent: boolean;
  }> = [];

  for (const box of boxes) {
    const [bx, by, bz] = box.pos;
    const [sx, sy, sz] = box.size;
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    const verts = [
      project(bx - hx, by - hy, bz - hz),
      project(bx + hx, by - hy, bz - hz),
      project(bx + hx, by + hy, bz - hz),
      project(bx - hx, by + hy, bz - hz),
      project(bx - hx, by - hy, bz + hz),
      project(bx + hx, by - hy, bz + hz),
      project(bx + hx, by + hy, bz + hz),
      project(bx - hx, by + hy, bz + hz),
    ];
    for (const [a, b, c, d] of faceIndices) {
      const pts = [verts[a]!, verts[b]!, verts[c]!, verts[d]!];
      const depth = (pts[0]![2] + pts[1]![2] + pts[2]![2] + pts[3]![2]) / 4;
      quads.push({ pts, depth, fill: box.fill, accent: Boolean(box.accent) });
    }
  }

  quads.sort((a, b) => b.depth - a.depth);
  for (const q of quads) {
    ctx.beginPath();
    ctx.moveTo(q.pts[0]![0], q.pts[0]![1]);
    ctx.lineTo(q.pts[1]![0], q.pts[1]![1]);
    ctx.lineTo(q.pts[2]![0], q.pts[2]![1]);
    ctx.lineTo(q.pts[3]![0], q.pts[3]![1]);
    ctx.closePath();

    if (!opts.wireframe) {
      ctx.fillStyle = opts.emissive && q.accent ? "#d97706" : q.fill;
      ctx.globalAlpha = opts.emissive && q.accent ? 0.88 : 0.82;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = opts.wireframe
      ? "#38bdf8"
      : opts.emissive && q.accent
        ? "#fbbf24"
        : "rgba(226, 232, 240, 0.32)";
    ctx.lineWidth = opts.wireframe ? 1.2 : 0.9;
    ctx.stroke();
  }

  if (opts.showBones) {
    const joints: ReadonlyArray<readonly [number, number, number]> = [
      [0, -1.25, 0],
      [0, -0.25, 0],
      [0, 0.72, 0],
      [0, 1.15, 0],
      [-0.88, 0.65, 0],
      [-0.88, -0.2, 0],
      [0.88, 0.65, 0],
      [0.88, -0.2, 0],
      [-0.32, -0.25, 0],
      [-0.32, -1.25, 0],
      [0.32, -0.25, 0],
      [0.32, -1.25, 0],
    ];
    const links: ReadonlyArray<readonly [number, number]> = [
      [0, 1],
      [1, 2],
      [2, 3],
      [2, 4],
      [4, 5],
      [2, 6],
      [6, 7],
      [1, 8],
      [8, 9],
      [1, 10],
      [10, 11],
    ];
    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = 2;
    for (const [i, j] of links) {
      const a = project(...joints[i]!);
      const b = project(...joints[j]!);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
    ctx.fillStyle = "#a7f3d0";
    for (const pt of joints) {
      const p = project(...pt);
      ctx.beginPath();
      ctx.arc(p[0], p[1], 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawVfxPreview(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  ctx.fillStyle = "#090c12";
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.52;
  const phase = (t % 2.4) / 2.4;

  // Shockwave rings
  for (let r = 0; r < 3; r += 1) {
    const p = (phase + r * 0.33) % 1;
    ctx.strokeStyle = `rgba(251, 191, 36, ${(1 - p) * 0.7})`;
    ctx.lineWidth = 3 * (1 - p) + 0.5;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 24 + p * 110, 10 + p * 44, -0.22, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Slash arc
  const arcStart = -Math.PI * 0.85 + phase * Math.PI * 1.4;
  const arcEnd = arcStart + Math.PI * 0.72;
  const grad = ctx.createLinearGradient(cx - 90, cy - 60, cx + 90, cy + 60);
  grad.addColorStop(0, "rgba(245, 158, 11, 0)");
  grad.addColorStop(0.55, "rgba(251, 191, 36, 0.92)");
  grad.addColorStop(1, "rgba(254, 243, 199, 0.98)");
  ctx.strokeStyle = grad;
  ctx.lineWidth = 10;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, 66, arcStart, arcEnd);
  ctx.stroke();

  // Embers
  for (let i = 0; i < 18; i += 1) {
    const angle = i * 0.7 + t * 1.3;
    const dist = 28 + ((i * 19 + t * 48) % 90);
    const x = cx + Math.cos(angle) * dist;
    const y = cy + Math.sin(angle) * dist * 0.65;
    ctx.fillStyle = i % 2 === 0 ? "rgba(251, 191, 36, 0.85)" : "rgba(56, 189, 248, 0.75)";
    ctx.beginPath();
    ctx.arc(x, y, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawUiHitmapPreview(ctx: CanvasRenderingContext2D, w: number, h: number, label: string) {
  ctx.fillStyle = "#0c1017";
  ctx.fillRect(0, 0, w, h);

  const px = 26;
  const py = 20;
  const pw = w - 52;
  const ph = h - 40;

  // D720 Tempered Steel window shell
  ctx.fillStyle = "#161b24";
  ctx.strokeStyle = "#8a6d3b";
  ctx.lineWidth = 1.5;
  ctx.fillRect(px, py, pw, ph);
  ctx.strokeRect(px, py, pw, ph);

  // Bronze title strip
  ctx.fillStyle = "#3a2e1f";
  ctx.fillRect(px + 1, py + 1, pw - 2, 24);
  ctx.fillStyle = "#e6c78b";
  ctx.font = "600 11px monospace";
  ctx.fillText(`D720 SURFACE · ${label.slice(0, 28)}`, px + 10, py + 16);

  // 2px corner-cut square slot wells
  const cols = 6;
  const slotSize = Math.min(34, Math.floor((pw - 36) / cols) - 6);
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const sx = px + 14 + c * (slotSize + 6);
      const sy = py + 38 + r * (slotSize + 6);
      ctx.fillStyle = "#0f131b";
      ctx.strokeStyle = r === 0 && c < 2 ? "#d97706" : "#334155";
      ctx.lineWidth = 1;
      ctx.fillRect(sx, sy, slotSize, slotSize);
      ctx.strokeRect(sx, sy, slotSize, slotSize);
    }
  }

  // Hitmap bounding badge
  ctx.strokeStyle = "rgba(52, 211, 153, 0.7)";
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(px + 10, py + 34, cols * (slotSize + 6) + 2, 3 * (slotSize + 6) + 2);
  ctx.setLineDash([]);
}

export function AssetViewportCanvas({ asset }: AssetViewportCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [modeOverride, setModeOverride] = useState<ViewportMode | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [showBones, setShowBones] = useState(true);
  const [emissive, setEmissive] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [yaw, setYaw] = useState(0.55);
  const [pitch, setPitch] = useState(0.28);
  const dragRef = useRef<{ active: boolean; x: number; y: number }>({ active: false, x: 0, y: 0 });
  const animTimeRef = useRef(0);

  const activeMode = modeOverride ?? defaultModeForAsset(asset);
  const assetKind = asset?.kind ?? "model";
  const assetLabel = asset?.id ?? "No asset selected";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws the 2D canvas; loops only while playback runs
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      if (playing) {
        animTimeRef.current += dt;
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          if (activeMode === "3d") {
            const effectiveYaw =
              playing && !dragRef.current.active ? yaw + animTimeRef.current * 0.45 : yaw;
            draw3dRigPreview(ctx, w, h, effectiveYaw, pitch, {
              wireframe,
              showBones,
              emissive,
              kind: assetKind,
            });
          } else if (activeMode === "vfx") {
            drawVfxPreview(ctx, w, h, animTimeRef.current);
          } else {
            drawUiHitmapPreview(ctx, w, h, assetLabel);
          }
        }
      }

      if (playing) rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [activeMode, assetKind, assetLabel, emissive, pitch, playing, showBones, wireframe, yaw]);

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { active: true, x: event.clientX, y: event.clientY };
  };

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const dx = event.clientX - dragRef.current.x;
    const dy = event.clientY - dragRef.current.y;
    dragRef.current = { active: true, x: event.clientX, y: event.clientY };
    setYaw((prev) => prev + dx * 0.012);
    setPitch((prev) => Math.max(-0.9, Math.min(0.9, prev + dy * 0.01)));
  };

  const handlePointerUp = () => {
    dragRef.current = { active: false, x: 0, y: 0 };
  };

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-1.5 text-2xs">
        <div className="flex items-center gap-1">
          {(["3d", "vfx", "ui"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setModeOverride(mode)}
              className={
                activeMode === mode
                  ? "rounded border border-amber-500/60 bg-amber-500/20 px-2 py-0.5 font-mono text-amber-200"
                  : "rounded border border-border/60 bg-background/40 px-2 py-0.5 font-mono text-muted-foreground hover:text-foreground"
              }
            >
              {mode === "3d" ? "3D Orbit" : mode === "vfx" ? "VFX / Anim" : "UI Hitmap"}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          {activeMode === "3d" ? (
            <>
              <button
                type="button"
                onClick={() => setWireframe((v) => !v)}
                className={
                  wireframe
                    ? "rounded border border-sky-400/60 bg-sky-500/20 px-1.5 py-0.5 font-mono text-sky-200"
                    : "rounded border border-border/60 px-1.5 py-0.5 font-mono text-muted-foreground hover:text-foreground"
                }
              >
                Wire
              </button>
              <button
                type="button"
                onClick={() => setShowBones((v) => !v)}
                className={
                  showBones
                    ? "rounded border border-emerald-400/60 bg-emerald-500/20 px-1.5 py-0.5 font-mono text-emerald-200"
                    : "rounded border border-border/60 px-1.5 py-0.5 font-mono text-muted-foreground hover:text-foreground"
                }
              >
                Bones
              </button>
              <button
                type="button"
                onClick={() => setEmissive((v) => !v)}
                className={
                  emissive
                    ? "rounded border border-amber-400/60 bg-amber-500/20 px-1.5 py-0.5 font-mono text-amber-200"
                    : "rounded border border-border/60 px-1.5 py-0.5 font-mono text-muted-foreground hover:text-foreground"
                }
              >
                Emissive
              </button>
            </>
          ) : null}
          <button
            type="button"
            onClick={() => setPlaying((v) => !v)}
            className="rounded border border-border/60 px-1.5 py-0.5 font-mono text-muted-foreground hover:text-foreground"
          >
            {playing ? "Pause" : "Play"}
          </button>
        </div>
      </div>

      <div className="relative flex-1 overflow-hidden rounded-md border border-border/70 bg-black/70">
        <canvas
          ref={canvasRef}
          width={560}
          height={260}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="h-full w-full cursor-grab active:cursor-grabbing"
        />
        {asset ? (
          <div className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center justify-between gap-2 rounded bg-black/75 px-2.5 py-1.5 font-mono text-3xs text-slate-200 backdrop-blur-xs">
            <span className="truncate font-semibold text-amber-300">{asset.id}</span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span className="rounded bg-slate-800 px-1.5 py-0.5 uppercase">{asset.kind}</span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5">{asset.storageHome}</span>
              {asset.localOnly ? (
                <span className="rounded border border-rose-500/60 bg-rose-500/20 px-1.5 py-0.5 text-rose-200">
                  LOCAL-ONLY GUARD
                </span>
              ) : null}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
