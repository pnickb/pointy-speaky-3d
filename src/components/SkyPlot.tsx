import React, { useEffect, useRef, useState } from 'react';
import type { SatellitePass } from '../types/satellite';

interface Props {
  passes: SatellitePass[];
  satColor: string;
  currentAzimuth?: number;
  currentElevation?: number;
}

/** CSS size of the plot; the canvases are scaled by devicePixelRatio for crisp lines. */
const SIZE = 180;

type Geometry = { cx: number; cy: number; maxR: number };

const geometry = (): Geometry => ({ cx: SIZE / 2, cy: SIZE / 2, maxR: SIZE / 2 - 14 });

/** Polar projection: zenith at the center, horizon on the outer ring, north up. */
function project(g: Geometry, azimuth: number, elevation: number): [number, number] {
  const r = g.maxR * (1 - Math.max(0, elevation) / 90);
  const a = (azimuth * Math.PI) / 180;
  return [g.cx + r * Math.sin(a), g.cy - r * Math.cos(a)];
}

/** Sizes the canvas backing store for the display's pixel ratio and returns a context in CSS px. */
function prepare(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const dpr = window.devicePixelRatio || 1;
  const px = Math.round(SIZE * dpr);
  if (canvas.width !== px || canvas.height !== px) {
    canvas.width = px;
    canvas.height = px;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, SIZE, SIZE);
  return ctx;
}

function drawBackground(ctx: CanvasRenderingContext2D, g: Geometry) {
  const { cx, cy, maxR } = g;
  ctx.fillStyle = '#060912';
  ctx.fillRect(0, 0, SIZE, SIZE);

  // Elevation rings: 0°, 30°, 60° (and the zenith).
  [0, 30, 60].forEach((el) => {
    const r = maxR * (1 - el / 90);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, 2 * Math.PI);
    ctx.strokeStyle = el === 0 ? 'rgba(34,211,238,0.3)' : 'rgba(34,211,238,0.12)';
    ctx.lineWidth = el === 0 ? 1.5 : 1;
    ctx.stroke();
    if (el > 0) {
      ctx.fillStyle = 'rgba(34,211,238,0.4)';
      ctx.font = '9px JetBrains Mono, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(`${el}°`, cx + r + 2, cy - 2);
    }
  });

  ['N', 'E', 'S', 'W'].forEach((dir, i) => {
    const a = (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + maxR * Math.sin(a), cy - maxR * Math.cos(a));
    ctx.strokeStyle = 'rgba(34,211,238,0.15)';
    ctx.lineWidth = 0.5;
    ctx.stroke();
    ctx.fillStyle = dir === 'N' ? '#f59e0b' : 'rgba(34,211,238,0.6)';
    ctx.font = 'bold 10px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(dir, cx + (maxR + 10) * Math.sin(a), cy - (maxR + 10) * Math.cos(a));
  });

  ctx.fillStyle = 'rgba(34,211,238,0.4)';
  ctx.font = '8px JetBrains Mono, monospace';
  ctx.fillText('Z', cx, cy);
}

function drawPass(ctx: CanvasRenderingContext2D, g: Geometry, pass: SatellitePass, color: string) {
  // The real sampled path (~60 points): it curves correctly and never takes the long
  // way round when the azimuth wraps through north, unlike interpolating az/el values.
  const points = pass.track.length >= 2
    ? pass.track.map((p) => project(g, p.azimuth, p.elevation))
    : [pass.rise, pass.maxEl, pass.set].map((e) => project(g, e.azimuth, e.elevation));

  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
  ctx.strokeStyle = color;
  ctx.lineWidth = pass.isVisualPass ? 2 : 1.5;
  ctx.globalAlpha = 0.7;
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Rise marker
  ctx.fillStyle = color;
  ctx.font = '8px JetBrains Mono, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('▶', points[0][0], points[0][1]);

  // Max elevation dot, at the actual time of closest approach
  const [mx, my] = project(g, pass.maxEl.azimuth, pass.maxElevation);
  ctx.beginPath();
  ctx.arc(mx, my, 3, 0, 2 * Math.PI);
  ctx.fillStyle = pass.isVisualPass ? '#f59e0b' : color;
  ctx.fill();
}

/** devicePixelRatio, updated when it changes (browser zoom, moving to another screen). */
function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    const query = window.matchMedia(`(resolution: ${dpr}dppx)`);
    const onChange = () => setDpr(window.devicePixelRatio || 1);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [dpr]);
  return dpr;
}

/**
 * Polar sky plot of upcoming passes plus the satellite's live position.
 * Two stacked canvases: the grid and pass paths redraw only when the passes or color
 * change; the live marker layer redraws with telemetry (~2 Hz).
 */
export default function SkyPlot({ passes, satColor, currentAzimuth, currentElevation }: Props) {
  const baseRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const dpr = useDevicePixelRatio();

  useEffect(() => {
    const ctx = baseRef.current && prepare(baseRef.current);
    if (!ctx) return;
    const g = geometry();
    drawBackground(ctx, g);
    passes.forEach((pass) => drawPass(ctx, g, pass, satColor));
  }, [passes, satColor, dpr]);

  useEffect(() => {
    const ctx = liveRef.current && prepare(liveRef.current);
    if (!ctx) return;
    if (currentAzimuth === undefined || currentElevation === undefined || currentElevation < 0) return;
    const [px, py] = project(geometry(), currentAzimuth, currentElevation);
    ctx.beginPath();
    ctx.arc(px, py, 5, 0, 2 * Math.PI);
    ctx.fillStyle = satColor;
    ctx.fill();
    ctx.strokeStyle = 'white';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }, [satColor, currentAzimuth, currentElevation, dpr]);

  const style: React.CSSProperties = { position: 'absolute', inset: 0, width: SIZE, height: SIZE };
  return (
    <div style={{ position: 'relative', width: SIZE, height: SIZE, margin: '0 auto' }}>
      <canvas ref={baseRef} style={style} />
      <canvas ref={liveRef} style={style} />
    </div>
  );
}
