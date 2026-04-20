import React, { useRef, useEffect } from 'react';
import type { StoredSatellite, Observer, SatellitePass } from '../types/satellite';
import { getSatelliteEci, getLookAngles } from '../utils/propagator';

interface Props {
  passes: SatellitePass[];
  satColor: string;
  observer: Observer;
  sat: StoredSatellite | null;
  currentAzimuth?: number;
  currentElevation?: number;
}

export default function SkyPlot({ passes, satColor, currentAzimuth, currentElevation }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    const cx = W / 2;
    const cy = H / 2;
    const maxR = Math.min(cx, cy) - 14;

    ctx.clearRect(0, 0, W, H);

    // Background
    ctx.fillStyle = '#060912';
    ctx.fillRect(0, 0, W, H);

    // Grid rings (elevation lines: 0°, 30°, 60°, 90°)
    [0, 30, 60, 90].forEach((el) => {
      const r = maxR * (1 - el / 90);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, 2 * Math.PI);
      ctx.strokeStyle = el === 0 ? 'rgba(34,211,238,0.3)' : 'rgba(34,211,238,0.12)';
      ctx.lineWidth = el === 0 ? 1.5 : 1;
      ctx.stroke();
      if (el > 0 && el < 90) {
        ctx.fillStyle = 'rgba(34,211,238,0.4)';
        ctx.font = '9px JetBrains Mono, monospace';
        ctx.fillText(`${el}°`, cx + r + 2, cy - 2);
      }
    });

    // Cardinal lines
    ['N', 'E', 'S', 'W'].forEach((dir, i) => {
      const a = (i * 90 * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + maxR * Math.sin(a), cy - maxR * Math.cos(a));
      ctx.strokeStyle = 'rgba(34,211,238,0.15)';
      ctx.lineWidth = 0.5;
      ctx.stroke();

      const lx = cx + (maxR + 10) * Math.sin(a);
      const ly = cy - (maxR + 10) * Math.cos(a);
      ctx.fillStyle = dir === 'N' ? '#f59e0b' : 'rgba(34,211,238,0.6)';
      ctx.font = `bold 10px JetBrains Mono, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(dir, lx, ly);
    });

    // Draw pass tracks
    passes.forEach((pass) => {
      // Sample the pass track at intervals
      const samples: Array<[number, number]> = [];
      const totalMs = pass.set.time.getTime() - pass.rise.time.getTime();
      const steps = 60;

      for (let i = 0; i <= steps; i++) {
        const t = new Date(pass.rise.time.getTime() + (i / steps) * totalMs);
        // We'll use the precomputed rise/TCA/set to interpolate
        // Approximate with linear interpolation of the stored events
        let az: number, el: number;
        const frac = i / steps;
        if (frac <= 0.5) {
          const f = frac * 2;
          az = pass.rise.azimuth + (pass.maxEl.azimuth - pass.rise.azimuth) * f;
          el = pass.rise.elevation + (pass.maxElevation - pass.rise.elevation) * f;
        } else {
          const f = (frac - 0.5) * 2;
          az = pass.maxEl.azimuth + (pass.set.azimuth - pass.maxEl.azimuth) * f;
          el = pass.maxElevation + (pass.set.elevation - pass.maxElevation) * f;
        }
        const r = maxR * (1 - el / 90);
        const azRad = (az * Math.PI) / 180;
        samples.push([cx + r * Math.sin(azRad), cy - r * Math.cos(azRad)]);
      }

      // Draw path
      ctx.beginPath();
      ctx.moveTo(samples[0][0], samples[0][1]);
      for (let i = 1; i < samples.length; i++) {
        ctx.lineTo(samples[i][0], samples[i][1]);
      }
      ctx.strokeStyle = satColor;
      ctx.lineWidth = pass.isVisualPass ? 2 : 1.5;
      ctx.globalAlpha = 0.7;
      ctx.stroke();
      ctx.globalAlpha = 1;

      // AOS label
      ctx.fillStyle = satColor;
      ctx.font = '8px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('▶', samples[0][0], samples[0][1]);

      // Max elevation dot
      const midSample = samples[Math.floor(samples.length / 2)];
      ctx.beginPath();
      ctx.arc(midSample[0], midSample[1], 3, 0, 2 * Math.PI);
      ctx.fillStyle = pass.isVisualPass ? '#f59e0b' : satColor;
      ctx.fill();
    });

    // Current position
    if (currentAzimuth !== undefined && currentElevation !== undefined && currentElevation >= 0) {
      const r = maxR * (1 - currentElevation / 90);
      const azRad = (currentAzimuth * Math.PI) / 180;
      const px = cx + r * Math.sin(azRad);
      const py = cy - r * Math.cos(azRad);

      ctx.beginPath();
      ctx.arc(px, py, 5, 0, 2 * Math.PI);
      ctx.fillStyle = satColor;
      ctx.fill();
      ctx.strokeStyle = 'white';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Zenith label
    ctx.fillStyle = 'rgba(34,211,238,0.4)';
    ctx.font = '8px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Z', cx, cy);
  }, [passes, satColor, currentAzimuth, currentElevation]);

  return (
    <canvas
      ref={canvasRef}
      width={180}
      height={180}
      style={{ display: 'block', margin: '0 auto' }}
    />
  );
}
