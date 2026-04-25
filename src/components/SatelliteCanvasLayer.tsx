/**
 * SatelliteCanvasLayer
 *
 * Draws all satellite position dots on a single <canvas> element overlaid on
 * the Leaflet map. This replaces per-satellite <Marker> DOM elements — making
 * it viable to display 10 000+ satellites at once without browser slowdown.
 *
 * Responsibilities:
 *   - Draws a small filled circle for every satellite with showLocation=true
 *   - Highlights the selected satellite with a glow ring
 *   - Re-draws on pan / zoom / data changes via requestAnimationFrame
 *   - Handles map click → picks nearest visible dot → calls onSelect
 */

import { useCallback, useEffect, useRef } from 'react';
import { useMap, useMapEvents } from 'react-leaflet';
import type { StoredSatellite } from '../types/satellite';

const DOT_RADIUS = 3;
const SEL_RADIUS = 7;
const CLICK_HIT_PX = 14; // max px distance for a click to register as a sat hit

export interface PositionEntry {
  lat: number;
  lon: number;
  alt: number;
  velocity?: number;
  inShadow?: boolean;
}

interface Props {
  satellites: StoredSatellite[];
  positions: Record<string, PositionEntry>;
  selectedId: string | null;
  onSelect?: (id: string) => void;
}

export default function SatelliteCanvasLayer({
  satellites,
  positions,
  selectedId,
  onSelect,
}: Props) {
  const map = useMap();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);

  // Keep latest props in refs so the stable draw callback always reads fresh values
  const satsRef = useRef(satellites);
  const posRef = useRef(positions);
  const selRef = useRef(selectedId);
  satsRef.current = satellites;
  posRef.current = positions;
  selRef.current = selectedId;

  // ── Core draw ────────────────────────────────────────────────────────────────
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const sz = map.getSize();
    if (canvas.width !== sz.x) canvas.width = sz.x;
    if (canvas.height !== sz.y) canvas.height = sz.y;
    ctx.clearRect(0, 0, sz.x, sz.y);

    const sats = satsRef.current;
    const pos = posRef.current;
    const selId = selRef.current;

    // 1. Draw all non-selected satellites
    for (const sat of sats) {
      if (sat.id === selId) continue;
      if (sat.showLocation !== true) continue;
      const p = pos[sat.id];
      if (!p) continue;

      const pt = map.latLngToContainerPoint([p.lat, p.lon]);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, DOT_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = sat.color;
      ctx.fill();
    }

    // 2. Draw selected satellite on top with glow
    if (selId) {
      const selSat = sats.find((s) => s.id === selId);
      const p = selSat ? pos[selId] : null;
      if (selSat && p && selSat.showLocation === true) {
        const pt = map.latLngToContainerPoint([p.lat, p.lon]);
        ctx.save();
        ctx.shadowColor = selSat.color;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, SEL_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = selSat.color;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.8)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
    }
  }, [map]);

  // ── Debounced scheduler ───────────────────────────────────────────────────────
  const scheduleDraw = useCallback(() => {
    if (rafRef.current !== null) return; // already queued
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      draw();
    });
  }, [draw]);

  // ── Mount canvas into map container ─────────────────────────────────────────
  useEffect(() => {
    const container = map.getContainer();
    const canvas = document.createElement('canvas');
    const sz = map.getSize();
    canvas.width = sz.x;
    canvas.height = sz.y;
    // Sit above all Leaflet panes (marker pane is 600, tooltip is 650 — use 660)
    canvas.style.cssText =
      'position:absolute;top:0;left:0;pointer-events:none;z-index:660;';
    container.appendChild(canvas);
    canvasRef.current = canvas;
    // Trigger the first draw immediately after the canvas exists
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      draw();
    });

    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      container.removeChild(canvas);
      canvasRef.current = null;
    };
  }, [map]);

  // ── Redraw when props change or map moves ────────────────────────────────────
  useEffect(() => {
    scheduleDraw();
  }, [satellites, positions, selectedId, scheduleDraw]);

  useMapEvents({
    move: scheduleDraw,
    zoom: scheduleDraw,
    resize() {
      if (canvasRef.current) {
        const sz = map.getSize();
        canvasRef.current.width = sz.x;
        canvasRef.current.height = sz.y;
      }
      scheduleDraw();
    },
  });

  // ── Click → nearest visible satellite ────────────────────────────────────────
  useMapEvents({
    click(e) {
      if (!onSelect) return;
      const clickPt = map.latLngToContainerPoint(e.latlng);
      let closest: { id: string; dist: number } | null = null;

      for (const sat of satsRef.current) {
        if (sat.showLocation !== true) continue;
        const p = posRef.current[sat.id];
        if (!p) continue;
        const pt = map.latLngToContainerPoint([p.lat, p.lon]);
        const dist = Math.hypot(clickPt.x - pt.x, clickPt.y - pt.y);
        if (dist < CLICK_HIT_PX && (!closest || dist < closest.dist)) {
          closest = { id: sat.id, dist };
        }
      }
      if (closest) onSelect(closest.id);
    },
  });

  return null;
}
