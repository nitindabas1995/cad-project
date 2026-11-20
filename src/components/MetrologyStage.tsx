import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  RefreshCw,
  Ruler,
  Wrench,
  XCircle,
  AlertTriangle,
} from 'lucide-react';
import { getFeatureMap } from '../engine/constraintSolver';
import type { EnhancedMetrologyReport } from '../engine/metrology';
import type { OcctClientState } from '../engine/occtTypes';
import { computeDfmAudit, type BuildAxis } from '../engine/structuralDfm';
import type {
  ExtractedBlueprintSpec,
  MetrologyViewMode,
  ToleranceEnvelope,
} from '../engine/types';

interface MetrologyStageProps {
  spec: ExtractedBlueprintSpec;
  report: EnhancedMetrologyReport;
  viewMode: MetrologyViewMode;
  iouThreshold: number;
  envelope: ToleranceEnvelope;
  buildAxis: BuildAxis;
  occtState: OcctClientState;
  onChangeViewMode: (v: MetrologyViewMode) => void;
  onChangeIouThreshold: (t: number) => void;
  onChangeBuildAxis: (axis: BuildAxis) => void;
  onApplyAutoPatch: () => void;
  onProceedToFluid: () => void;
}

export function MetrologyStage({
  spec,
  report,
  viewMode,
  iouThreshold,
  envelope,
  buildAxis,
  occtState,
  onChangeViewMode,
  onChangeIouThreshold,
  onChangeBuildAxis,
  onApplyAutoPatch,
  onProceedToFluid,
}: MetrologyStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [overlayOpacity, setOverlayOpacity] = useState(85);
  const [showDiscrepancyMap, setShowDiscrepancyMap] = useState(true);
  const [rightTab, setRightTab] = useState<'CMM' | 'DFM'>('CMM');

  // Direct Uploaded-Sheet vs. Live OpenCASCADE 8.0 HLR Overlay controls
  const [sheetOverlayMode, setSheetOverlayMode] = useState<boolean>(Boolean(spec.uploadedImageUrl));
  const [sheetImg, setSheetImg] = useState<HTMLImageElement | null>(null);
  const [hlrScale, setHlrScale] = useState<number>(1.0);
  const [hlrOffsetX, setHlrOffsetX] = useState<number>(0);
  const [hlrOffsetY, setHlrOffsetY] = useState<number>(0);
  const [sheetInkHitPct, setSheetInkHitPct] = useState<number | null>(null);

  useEffect(() => {
    setSheetOverlayMode(Boolean(spec.uploadedImageUrl));
    if (!spec.uploadedImageUrl) {
      setSheetImg(null);
      setSheetInkHitPct(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => setSheetImg(img);
    img.onerror = () => setSheetImg(null);
    img.src = spec.uploadedImageUrl;
  }, [spec.uploadedImageUrl]);

  // 2-Point Scan Scale Calibration tool state
  const [calibrateMode, setCalibrateMode] = useState(false);
  const [calPoints, setCalPoints] = useState<{ x: number; y: number }[]>([]);
  const fNom = useMemo(() => getFeatureMap(spec, envelope), [spec, envelope]);
  const [knownRefMm, setKnownRefMm] = useState<number>(fNom.flange_od);

  const dfmReport = useMemo(
    () => computeDfmAudit(spec, buildAxis, envelope),
    [spec, buildAxis, envelope],
  );

  const calPixelDist =
    calPoints.length === 2
      ? Math.hypot(
          calPoints[1].x - calPoints[0].x,
          calPoints[1].y - calPoints[0].y,
        )
      : 0;
  const calPxPerMm = calPixelDist > 1 && knownRefMm > 0 ? calPixelDist / knownRefMm : null;

  function handleCanvasClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!calibrateMode || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvasRef.current.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvasRef.current.height;
    setCalPoints((prev) => (prev.length >= 2 ? [{ x, y }] : [...prev, { x, y }]));
  }

  // Render authentic orthographic & Section A-A / HLR Visual Diff on HTML5 Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = '#080C14';
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = '#141E30';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = 0; y < H; y += 28) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }

    const f = getFeatureMap(spec, envelope);
    const cx = W * 0.48;
    const cy = H * 0.5;
    const scale = 3.1;

    const rFlange = (f.flange_od / 2) * scale;
    const rShroudO = (f.shroud_od / 2) * scale;
    const rShroudI = (f.shroud_id / 2) * scale;
    const rHubO = (f.hub_od / 2) * scale;
    const rHubI = (f.hub_bore / 2) * scale;
    const boltPcdR = ((f.flange_od + f.shroud_od) / 4) * scale;
    const vanes = Math.max(4, Math.round(f.vane_count));
    const bolts = Math.max(4, Math.round(f.bolt_count));
    const clockingRad = (spec.reconstructionClockingOffsetDeg * Math.PI) / 180;
    const alpha = overlayOpacity / 100;

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.setLineDash([8, 4, 2, 4]);
    ctx.beginPath();
    ctx.moveTo(cx - rFlange - 40, cy);
    ctx.lineTo(cx + rFlange + 40, cy);
    ctx.moveTo(cx, cy - rFlange - 40);
    ctx.lineTo(cx, cy + rFlange + 40);
    ctx.stroke();
    ctx.setLineDash([]);

    const drawFrontContours = (
      offsetRad: number,
      strokeColor: string,
      lineWidth: number,
      dashed = false,
    ) => {
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = lineWidth;
      if (dashed) ctx.setLineDash([5, 4]);

      [rFlange, rShroudO, rShroudI, rHubO, rHubI].forEach((r) => {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
      });

      const twist = ((f.vane_exit_angle * Math.PI) / 180) * 0.32;
      for (let i = 0; i < vanes; i++) {
        const a0 = offsetRad + (i / vanes) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a0) * rHubO, cy + Math.sin(a0) * rHubO);
        ctx.lineTo(cx + Math.cos(a0 + twist) * rShroudI, cy + Math.sin(a0 + twist) * rShroudI);
        ctx.stroke();
      }

      for (let i = 0; i < bolts; i++) {
        const a = offsetRad + (i / bolts) * Math.PI * 2 + Math.PI / bolts;
        const bx = cx + Math.cos(a) * boltPcdR;
        const by = cy + Math.sin(a) * boltPcdR;
        ctx.beginPath();
        ctx.arc(bx, by, 9, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(offsetRad);
      ctx.strokeRect(rFlange - 10, -6, 12, 12);
      ctx.restore();

      ctx.restore();
    };

    const drawSectionContours = (
      phaseShiftPx: number,
      strokeColor: string,
      lineWidth: number,
      dashed = false,
    ) => {
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = lineWidth;
      if (dashed) ctx.setLineDash([5, 4]);

      const secLen = f.axial_length * 5.2;
      const x0 = cx - secLen / 2;
      const flangeT = Math.max(24, secLen * 0.22);

      for (const sign of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(x0, cy + sign * rFlange);
        ctx.lineTo(x0 + flangeT, cy + sign * rFlange);
        ctx.lineTo(x0 + flangeT, cy + sign * rShroudO);
        ctx.lineTo(x0 + secLen, cy + sign * rShroudO);
        ctx.lineTo(x0 + secLen, cy + sign * rShroudI);
        ctx.lineTo(x0, cy + sign * rShroudI);
        ctx.closePath();
        ctx.stroke();

        ctx.strokeRect(
          x0,
          sign < 0 ? cy - rHubO : cy + rHubI,
          secLen,
          rHubO - rHubI,
        );

        ctx.beginPath();
        ctx.moveTo(x0 + flangeT * 0.65 + phaseShiftPx, cy + sign * rHubO);
        ctx.quadraticCurveTo(
          x0 + secLen * 0.54 + phaseShiftPx * 1.4,
          cy + sign * ((rHubO + rShroudI) * 0.5),
          x0 + secLen - 8 + phaseShiftPx * 1.6,
          cy + sign * rShroudI,
        );
        ctx.stroke();

        if (viewMode === 'HLR_COMPOSITE') {
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(x0 + flangeT * 0.85 - phaseShiftPx * 0.7, cy + sign * (rHubO + 8));
          ctx.lineTo(x0 + secLen - 14 - phaseShiftPx, cy + sign * (rShroudI - 8));
          ctx.stroke();
          ctx.restore();
        }
      }

      ctx.restore();
    };

    const hasResidual = Math.abs(spec.reconstructionClockingOffsetDeg) > 0.15;
    const occtEdges = occtState.solidMesh?.edgeLines ?? [];
    const hasUploadedSheet = Boolean(sheetOverlayMode && sheetImg && sheetImg.naturalWidth > 0);
    const useOcctHlr =
      hasUploadedSheet ||
      (occtEdges.length >= 6 &&
        (spec.partFamily === 'precision_lathe_spool' ||
          spec.partFamily === 'custom_program'));

    if (useOcctHlr) {
      let imgData: ImageData | null = null;
      let dx = 18;
      let dy = 18;
      let dw = W - 36;
      let dh = H - 36;

      if (hasUploadedSheet && sheetImg) {
        // Draw the actual uploaded 2D engineering drawing fitted cleanly inside the canvas
        const pad = 14;
        const availW = W - pad * 2;
        const availH = H - pad * 2;
        const imgAspect = sheetImg.naturalWidth / sheetImg.naturalHeight;
        dw = availW;
        dh = dw / imgAspect;
        if (dh > availH) {
          dh = availH;
          dw = dh * imgAspect;
        }
        dx = (W - dw) / 2;
        dy = (H - dh) / 2;
        ctx.fillStyle = '#0B101B';
        ctx.fillRect(0, 0, W, H);
        ctx.drawImage(sheetImg, dx, dy, dw, dh);
        try {
          imgData = ctx.getImageData(0, 0, W, H);
        } catch {
          imgData = null;
        }
      }

      if (occtEdges.length >= 6) {
        // Compute bounding box of projected OCCT 3D edges in the active orthographic view
        const projPt = (x: number, y: number, z: number): [number, number] => {
          if (viewMode === 'FRONT') return [x, -y];
          if (viewMode === 'TOP') return [z, x];
          // SECTION_A_A or HLR_COMPOSITE: axial side elevation (Z horizontal, Y vertical)
          return [z, -y];
        };

        let minU = Infinity;
        let maxU = -Infinity;
        let minV = Infinity;
        let maxV = -Infinity;
        for (let i = 0; i < occtEdges.length; i += 3) {
          const [u, v] = projPt(occtEdges[i], occtEdges[i + 1], occtEdges[i + 2]);
          if (u < minU) minU = u;
          if (u > maxU) maxU = u;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
        const spanU = Math.max(1, maxU - minU);
        const spanV = Math.max(1, maxV - minV);
        const midU = (minU + maxU) / 2;
        const midV = (minV + maxV) / 2;

        // Anchor projection directly to drawn sheet rect (dx, dy, dw, dh) for exact registration
        const isLatheSheet =
          hasUploadedSheet && spec.partFamily === 'precision_lathe_spool';
        const baseScale = isLatheSheet
          ? viewMode === 'FRONT'
            ? (dw * 0.193) / spanU
            : (dw * 0.363) / spanU
          : Math.min((dw * 0.66) / spanU, (dh * 0.66) / spanV);
        const pScale = baseScale * hlrScale;
        const targetCx = isLatheSheet
          ? dx + dw * (viewMode === 'FRONT' ? 0.8515 : 0.3845) + hlrOffsetX
          : cx + hlrOffsetX;
        const targetCy = isLatheSheet
          ? dy + dh * 0.2745 + hlrOffsetY
          : cy + hlrOffsetY;

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = hasUploadedSheet ? '#0284C7' : '#22D3EE';
        ctx.lineWidth = hasUploadedSheet ? 1.9 : 1.5;
        ctx.beginPath();

        let sampleCount = 0;
        let inkHitCount = 0;
        const stride = Math.max(6, Math.floor(occtEdges.length / 6000) * 6);

        for (let i = 0; i < occtEdges.length - 5; i += 6) {
          const [u1, v1] = projPt(occtEdges[i], occtEdges[i + 1], occtEdges[i + 2]);
          const [u2, v2] = projPt(occtEdges[i + 3], occtEdges[i + 4], occtEdges[i + 5]);
          const sx1 = targetCx + (u1 - midU) * pScale;
          const sy1 = targetCy + (v1 - midV) * pScale;
          const sx2 = targetCx + (u2 - midU) * pScale;
          const sy2 = targetCy + (v2 - midV) * pScale;
          ctx.moveTo(sx1, sy1);
          ctx.lineTo(sx2, sy2);

          if (imgData && i % stride === 0) {
            // Sample 7x7 neighborhood around edge midpoint against dark blueprint ink pixels
            const mx = Math.round((sx1 + sx2) * 0.5);
            const my = Math.round((sy1 + sy2) * 0.5);
            if (mx >= 4 && mx < W - 4 && my >= 4 && my < H - 4) {
              sampleCount++;
              let hit = false;
              for (let oy = -3; oy <= 3 && !hit; oy++) {
                for (let ox = -3; ox <= 3; ox++) {
                  const idx = ((my + oy) * W + (mx + ox)) * 4;
                  const lum =
                    imgData.data[idx] * 0.299 +
                    imgData.data[idx + 1] * 0.587 +
                    imgData.data[idx + 2] * 0.114;
                  if (lum < 175) {
                    hit = true;
                    break;
                  }
                }
              }
              if (hit) inkHitCount++;
            }
          }
        }
        ctx.stroke();
        ctx.restore();

        if (imgData && sampleCount > 10) {
          setSheetInkHitPct(Number(((inkHitCount / sampleCount) * 100).toFixed(1)));
        } else {
          setSheetInkHitPct(null);
        }
      } else {
        setSheetInkHitPct(null);
      }

      // Badge indicating live OpenCASCADE 8.0 B-Rep HLR edge projection
      ctx.save();
      ctx.fillStyle = 'rgba(11, 18, 32, 0.92)';
      ctx.strokeStyle = '#0891B2';
      ctx.lineWidth = 1;
      const badgeLabel =
        occtEdges.length >= 6
          ? hasUploadedSheet
            ? `LIVE OCCT 8.0 HLR OVER UPLOADED SHEET (${Math.round(occtEdges.length / 6)} edges)`
            : `LIVE OCCT 8.0 ORTHOGRAPHIC HLR (${Math.round(occtEdges.length / 6)} edges)`
          : 'COMPILING OPEN-CASCADE 8.0 HLR EDGES...';
      ctx.font = '10.5px "JetBrains Mono", monospace';
      const badgeW = Math.max(290, ctx.measureText(badgeLabel).width + 20);
      ctx.fillRect(14, 14, badgeW, 24);
      ctx.strokeRect(14, 14, badgeW, 24);
      ctx.fillStyle = '#E0F2FE';
      ctx.fillText(badgeLabel, 24, 30);
      ctx.restore();
    } else if (viewMode === 'FRONT' || viewMode === 'TOP') {
      drawFrontContours(0, showDiscrepancyMap && hasResidual ? '#22D3EE' : '#10B981', 2.4);
      ctx.globalAlpha = alpha;
      drawFrontContours(
        clockingRad,
        showDiscrepancyMap && hasResidual ? '#F43F5E' : '#10B981',
        2.0,
        hasResidual,
      );
      ctx.globalAlpha = 1;
    } else {
      const shiftPx = spec.reconstructionClockingOffsetDeg * 3.8;
      drawSectionContours(0, showDiscrepancyMap && hasResidual ? '#22D3EE' : '#10B981', 2.4);
      ctx.globalAlpha = alpha;
      drawSectionContours(
        shiftPx,
        showDiscrepancyMap && hasResidual ? '#F43F5E' : '#10B981',
        2.0,
        hasResidual,
      );
      ctx.globalAlpha = 1;

      if (showDiscrepancyMap && hasResidual) {
        const secLen = f.axial_length * 5.2;
        const x0 = cx - secLen / 2;
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(
          x0 + secLen * 0.25,
          cy - rShroudI - 6,
          secLen * 0.7,
          rShroudI - rHubO + 12,
        );
        ctx.setLineDash([]);
        ctx.fillStyle = '#F59E0B';
        ctx.font = '11px "JetBrains Mono", monospace';
        ctx.fillText(
          `LOCALIZED PHASE DRIFT: +${spec.reconstructionClockingOffsetDeg.toFixed(1)}°`,
          x0 + secLen * 0.25,
          cy - rShroudI - 12,
        );
      }
    }

    // 2-Point Scan Calibration Overlay
    if (calPoints.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#FACC15';
      ctx.fillStyle = '#FACC15';
      ctx.lineWidth = 1.8;
      for (const pt of calPoints) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      if (calPoints.length === 2) {
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(calPoints[0].x, calPoints[0].y);
        ctx.lineTo(calPoints[1].x, calPoints[1].y);
        ctx.stroke();
        ctx.setLineDash([]);
        const mx = (calPoints[0].x + calPoints[1].x) / 2;
        const my = (calPoints[0].y + calPoints[1].y) / 2 - 10;
        ctx.font = '11px "JetBrains Mono", monospace';
        ctx.fillText(`${calPixelDist.toFixed(1)} px`, mx - 24, my);
      }
      ctx.restore();
    }

    // Polar Clocking Compass (Top-Right corner — hidden when overlaying uploaded drawing so it never obscures right end view)
    if (!hasUploadedSheet) {
      const pcx = W - 82;
      const pcy = 82;
      const pr = 46;
      ctx.save();
      ctx.fillStyle = 'rgba(13, 18, 29, 0.92)';
      ctx.strokeStyle = '#24324B';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(pcx, pcy, pr + 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#33486B';
      ctx.beginPath();
      ctx.arc(pcx, pcy, pr, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#22D3EE';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pcx, pcy);
      ctx.lineTo(pcx + pr, pcy);
      ctx.stroke();

      ctx.strokeStyle = hasResidual ? '#F43F5E' : '#10B981';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pcx, pcy);
      ctx.lineTo(
        pcx + Math.cos(clockingRad * 3) * pr,
        pcy + Math.sin(clockingRad * 3) * pr,
      );
      ctx.stroke();

      ctx.fillStyle = '#CBD5E1';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('CLOCKING', pcx, pcy - pr + 14);
      ctx.fillStyle = hasResidual ? '#FDA4AF' : '#34D399';
      ctx.fillText(`Δθ ${report.clockingDeltaDeg.toFixed(1)}°`, pcx, pcy + pr - 6);
      ctx.restore();
    }
  }, [
    spec,
    viewMode,
    envelope,
    overlayOpacity,
    showDiscrepancyMap,
    report.clockingDeltaDeg,
    calPoints,
    calPixelDist,
    occtState.solidMesh,
    sheetOverlayMode,
    sheetImg,
    hlrScale,
    hlrOffsetX,
    hlrOffsetY,
  ]);

  // Multi-iteration closed-loop optimizer convergence polyline coordinates
  const optTrace = report.optimizationTrace;
  const optSvgPoints = useMemo(() => {
    const iters = optTrace.iterations;
    if (iters.length === 0) return '';
    const minIou = Math.min(0.82, ...iters.map((it) => it.pixelIou));
    const maxIou = 1.0;
    return iters
      .map((it, idx) => {
        const x = 22 + (idx / Math.max(1, iters.length - 1)) * 226;
        const y = 68 - ((it.pixelIou - minIou) / Math.max(0.01, maxIou - minIou)) * 54;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [optTrace]);

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
      {/* LEFT RAIL: View Plane Controls & Multi-Iteration Closed-Loop Auto-Patch */}
      <aside className="w-full lg:w-[320px] shrink-0 bg-[#111622] border-b lg:border-b-0 lg:border-r border-[#1E2636] flex flex-col overflow-y-auto divide-y divide-[#1E2636]">
        <section className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Projection &amp; Diff Plane
            </h2>
            <span className="text-[11px] font-mono text-[#64748B]">
              {report.rasterDiff.gridSize}×{report.rasterDiff.gridSize} px
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Metrology projection planes">
            {(
              [
                { id: 'SECTION_A_A', label: 'Section A-A' },
                { id: 'HLR_COMPOSITE', label: 'HLR Edges' },
                { id: 'FRONT', label: 'Front View' },
                { id: 'TOP', label: 'Top Plan' },
              ] as { id: MetrologyViewMode; label: string }[]
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onChangeViewMode(m.id)}
                className={`px-2.5 py-2 rounded text-xs font-medium border whitespace-nowrap transition-colors ${
                  viewMode === m.id
                    ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
                    : 'bg-[#0A0D14] border-[#1E2636] text-[#94A3B8] hover:text-[#E8EDF5]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="diff-opacity" className="text-[#94A3B8]">
                3D Projection Overlay Opacity
              </label>
              <span className="font-mono tabular-nums text-[#E8EDF5]">
                {overlayOpacity}%
              </span>
            </div>
            <input
              id="diff-opacity"
              type="range"
              min={20}
              max={100}
              value={overlayOpacity}
              onChange={(e) => setOverlayOpacity(Number(e.target.value))}
              className="w-full accent-cyan-500"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="iou-threshold" className="text-[#94A3B8]">
                Pass Gate IoU Threshold
              </label>
              <span className="font-mono tabular-nums text-[#E8EDF5]">
                {iouThreshold.toFixed(2)}
              </span>
            </div>
            <input
              id="iou-threshold"
              type="range"
              min={0.9}
              max={0.99}
              step={0.01}
              value={iouThreshold}
              onChange={(e) => onChangeIouThreshold(Number(e.target.value))}
              className="w-full accent-cyan-500"
            />
          </div>

          <label className="flex items-center justify-between text-xs text-[#CBD5E1] cursor-pointer pt-1">
            <span>Highlight Discrepancy Heatmap</span>
            <input
              type="checkbox"
              checked={showDiscrepancyMap}
              onChange={(e) => setShowDiscrepancyMap(e.target.checked)}
              className="accent-cyan-500 w-4 h-4 rounded"
            />
          </label>

          {spec.uploadedImageUrl && (
            <div className="pt-2 mt-1 border-t border-[#1E2636] space-y-2">
              <label className="flex items-center justify-between text-xs text-cyan-300 cursor-pointer">
                <span>Uploaded Sheet vs. OCCT HLR</span>
                <input
                  type="checkbox"
                  checked={sheetOverlayMode}
                  onChange={(e) => setSheetOverlayMode(e.target.checked)}
                  className="accent-cyan-500 w-4 h-4 rounded"
                />
              </label>

              {sheetOverlayMode && (
                <div className="space-y-1.5 text-[11px]">
                  {sheetInkHitPct !== null && (
                    <div
                      data-testid="sheet-hlr-overlap"
                      className="flex items-center justify-between px-2 py-1 rounded bg-[#0A0D14] border border-cyan-500/30 font-mono tabular-nums"
                    >
                      <span className="text-[#94A3B8]">OCCT-to-Ink Alignment</span>
                      <span className="text-emerald-400 font-semibold">
                        {sheetInkHitPct.toFixed(1)}%
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <label htmlFor="hlr-scale" className="text-[#8E9BB0]">HLR Scale</label>
                    <span className="font-mono tabular-nums text-[#E8EDF5]">{(hlrScale * 100).toFixed(0)}%</span>
                  </div>
                  <input
                    id="hlr-scale"
                    type="range"
                    min={0.6}
                    max={1.6}
                    step={0.02}
                    value={hlrScale}
                    onChange={(e) => setHlrScale(Number(e.target.value))}
                    className="w-full accent-cyan-500"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <div className="flex justify-between text-[10px] text-[#8E9BB0]">
                        <span>Shift X</span>
                        <span className="font-mono">{hlrOffsetX}px</span>
                      </div>
                      <input
                        aria-label="Shift HLR X"
                        type="range"
                        min={-160}
                        max={160}
                        step={2}
                        value={hlrOffsetX}
                        onChange={(e) => setHlrOffsetX(Number(e.target.value))}
                        className="w-full accent-cyan-500"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[10px] text-[#8E9BB0]">
                        <span>Shift Y</span>
                        <span className="font-mono">{hlrOffsetY}px</span>
                      </div>
                      <input
                        aria-label="Shift HLR Y"
                        type="range"
                        min={-160}
                        max={160}
                        step={2}
                        value={hlrOffsetY}
                        onChange={(e) => setHlrOffsetY(Number(e.target.value))}
                        className="w-full accent-cyan-500"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Track C #2: Closed-Loop Coordinate-Descent Optimizer & Convergence Chart */}
        <section className="p-4 flex-1 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Closed-Loop Optimizer
            </h2>
            <span
              className={`text-[11px] font-mono ${
                report.overallPass ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {report.overallPass ? 'CONVERGED' : 'ACTION NEEDED'}
            </span>
          </div>

          {/* Multi-Iteration Convergence SVG Chart */}
          <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-mono text-[#8E9BB0] tabular-nums">
              <span>Coordinate Descent ({optTrace.iterations.length - 1} steps)</span>
              <span className="text-cyan-300">
                {optTrace.initialIou.toFixed(3)} → {optTrace.finalIou.toFixed(3)}
              </span>
            </div>
            <svg viewBox="0 0 264 82" className="w-full h-[78px]" aria-label="Optimizer IoU convergence chart">
              <line x1="22" y1="14" x2="248" y2="14" stroke="#1E293B" strokeDasharray="3 3" strokeWidth="0.8" />
              <line x1="22" y1="68" x2="248" y2="68" stroke="#24324B" strokeWidth="1" />
              <line x1="22" y1="12" x2="22" y2="68" stroke="#24324B" strokeWidth="1" />
              <polyline
                fill="none"
                stroke="#22D3EE"
                strokeWidth="2"
                points={optSvgPoints}
              />
              {optTrace.iterations.map((it, idx) => {
                const minIou = Math.min(0.82, ...optTrace.iterations.map((p) => p.pixelIou));
                const x = 22 + (idx / Math.max(1, optTrace.iterations.length - 1)) * 226;
                const y = 68 - ((it.pixelIou - minIou) / Math.max(0.01, 1.0 - minIou)) * 54;
                return (
                  <circle
                    key={`opt-${it.iteration}`}
                    cx={x}
                    cy={y}
                    r={idx === optTrace.iterations.length - 1 ? 3.5 : 2.3}
                    fill={idx === optTrace.iterations.length - 1 ? '#10B981' : '#38BDF8'}
                  />
                );
              })}
              <text x="18" y="16" textAnchor="end" fill="#64748B" fontSize="8" fontFamily="JetBrains Mono">1.0</text>
              <text x="18" y="68" textAnchor="end" fill="#64748B" fontSize="8" fontFamily="JetBrains Mono">0.8</text>
              <text x="22" y="79" fill="#64748B" fontSize="8" fontFamily="JetBrains Mono">Iter 0</text>
              <text x="248" y="79" textAnchor="end" fill="#10B981" fontSize="8" fontFamily="JetBrains Mono">
                Iter {optTrace.iterations.length - 1} ({optTrace.finalOffsetDeg.toFixed(1)}°)
              </text>
            </svg>
          </div>

          {report.autoPatch ? (
            <div className="p-3 rounded-md bg-rose-500/10 border border-rose-500/35 space-y-2.5">
              <div className="flex items-start gap-2">
                <Wrench className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-[#E8EDF5]">
                    {report.autoPatch.offendingFeatureLabel}
                  </div>
                  <p className="text-[11px] text-[#CBD5E1] leading-relaxed">
                    {report.autoPatch.diagnosis}
                  </p>
                </div>
              </div>

              <div className="p-2 rounded bg-[#0A0D14] border border-[#243047] font-mono text-[11px] tabular-nums space-y-1">
                <div className="flex justify-between">
                  <span className="text-[#8E9BB0]">Optimal Patch:</span>
                  <span className="text-amber-300">{report.autoPatch.deltaLabel}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#8E9BB0]">Pixel IoU Gain:</span>
                  <span className="text-emerald-400">
                    {report.autoPatch.predictedIouBefore.toFixed(3)} →{' '}
                    {report.autoPatch.predictedIouAfter.toFixed(3)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={onApplyAutoPatch}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0D14] text-xs font-semibold transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Apply Verified Patch &amp; Re-Audit</span>
              </button>
            </div>
          ) : (
            <div className="p-3 rounded-md bg-emerald-500/10 border border-emerald-500/30 space-y-2.5">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-emerald-300">
                    Metrology Gate Passed
                  </div>
                  <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                    128×128 pixel-buffer IoU and Chamfer Distance Transform converged within aerospace tolerance.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onProceedToFluid}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors"
              >
                <span>Extract Fluid Domain &amp; Mesh</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </section>
      </aside>

      {/* CENTER: Visual Diff Studio Canvas + 2-Point Scan Scale Calibrator */}
      <main className="flex-1 min-w-0 flex flex-col bg-[#080C14] overflow-hidden">
        <div className="h-10 shrink-0 px-4 border-b border-[#1E2636] bg-[#0D111A] flex items-center justify-between gap-2 text-xs text-[#8E9BB0]">
          <div className="flex items-center gap-3 font-mono text-[11px] min-w-0 truncate">
            <span className="text-[#E8EDF5]">Diff: {viewMode.replace(/_/g, ' ')}</span>
            <span className="text-emerald-400">■ Matched</span>
            <span className="text-rose-400">■ Excess ({report.rasterDiff.excessCount} px)</span>
            <span className="text-cyan-400">■ Ref ({report.rasterDiff.missingCount} px)</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setCalibrateMode((c) => !c);
                setCalPoints([]);
              }}
              data-testid="toggle-scan-calibrate"
              className={`px-2 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 border whitespace-nowrap shrink-0 transition-colors ${
                calibrateMode
                  ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                  : 'bg-[#141C2B] border-[#25324B] text-[#CBD5E1] hover:bg-[#1B2539]'
              }`}
            >
              <Ruler className="w-3 h-3 text-amber-400 shrink-0" />
              <span>{calibrateMode ? 'Pick 2 Pts' : 'Calibrate px/mm'}</span>
            </button>
            <span
              className={`font-mono font-semibold text-[11px] ${
                report.overallPass ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {report.overallPass ? 'PASS' : 'FAIL'}
            </span>
          </div>
        </div>

        {/* Inline 2-Point Calibration Bar (only when active) */}
        {calibrateMode && (
          <div className="px-4 py-2 bg-[#111827] border-b border-[#25324B] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
            <span className="text-amber-300">
              {calPoints.length === 0
                ? 'Click Point 1 on reference contour...'
                : calPoints.length === 1
                  ? 'Click Point 2 to measure pixel span...'
                  : `Measured ${calPixelDist.toFixed(1)} px`}
            </span>
            <div className="flex items-center gap-2">
              <label className="text-[#94A3B8] flex items-center gap-1.5">
                <span>Known mm:</span>
                <input
                  type="number"
                  value={knownRefMm}
                  min={1}
                  step={0.5}
                  onChange={(e) => setKnownRefMm(Number(e.target.value))}
                  className="w-20 bg-[#0A0D14] border border-[#243047] rounded px-2 py-0.5 text-[#E8EDF5] tabular-nums"
                />
              </label>
              {calPxPerMm && (
                <span className="text-emerald-400 tabular-nums">
                  Scale: {calPxPerMm.toFixed(3)} px/mm ({(1000 / calPxPerMm).toFixed(0)} µm/px)
                </span>
              )}
            </div>
          </div>
        )}

        <div className="flex-1 flex items-center justify-center p-4 overflow-auto">
          <canvas
            ref={canvasRef}
            width={820}
            height={540}
            onClick={handleCanvasClick}
            data-testid="metrology-diff-canvas"
            className={`w-full max-w-[820px] aspect-[820/540] border border-[#1E2636] rounded bg-[#080C14] ${
              calibrateMode ? 'cursor-crosshair' : ''
            }`}
          />
        </div>
      </main>

      {/* RIGHT INSPECTOR: Tabbed [CMM & Raster Metrics] | [DFM / LPBF Printability] */}
      <aside className="w-full lg:w-[360px] shrink-0 bg-[#111622] border-t lg:border-t-0 lg:border-l border-[#1E2636] flex flex-col overflow-hidden">
        <div
          className="h-10 shrink-0 px-2 border-b border-[#1E2636] flex items-center gap-1 bg-[#0D111A]"
          role="tablist"
          aria-label="Metrology and DFM inspection tabs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'CMM'}
            onClick={() => setRightTab('CMM')}
            className={`px-2.5 py-1.5 rounded text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              rightTab === 'CMM'
                ? 'bg-[#1A2233] text-cyan-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            CMM &amp; Raster
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'DFM'}
            data-testid="tab-dfm-lpbf"
            onClick={() => setRightTab('DFM')}
            className={`px-2.5 py-1.5 rounded text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              rightTab === 'DFM'
                ? 'bg-[#1A2233] text-cyan-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            DFM / LPBF Audit
          </button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#1E2636]">
          {rightTab === 'CMM' && (
            <>
              <section className="p-4 space-y-3">
                <h2 className="text-xs font-semibold text-[#CBD5E1]">
                  Pixel-Buffer Diff Metrics
                </h2>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[11px] text-[#8E9BB0]">Section/HLR IoU</div>
                    <div
                      className={`text-xl font-mono font-semibold tabular-nums mt-0.5 ${
                        report.sectionEdgeIou >= iouThreshold
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {report.sectionEdgeIou.toFixed(3)}
                    </div>
                    <div className="text-[10px] font-mono text-[#64748B]">
                      Gate ≥ {iouThreshold.toFixed(2)}
                    </div>
                  </div>

                  <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[11px] text-[#8E9BB0]">External Silhouette</div>
                    <div className="text-xl font-mono font-semibold tabular-nums text-[#E8EDF5] mt-0.5">
                      {report.silhouetteIou.toFixed(3)}
                    </div>
                    <div className="text-[10px] font-mono text-[#64748B]">
                      Pitch {report.rasterDiff.mmPerPixel.toFixed(2)} mm/px
                    </div>
                  </div>

                  <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[11px] text-[#8E9BB0]">Hausdorff 95%</div>
                    <div className="text-lg font-mono font-semibold tabular-nums text-[#E8EDF5] mt-0.5">
                      {report.hausdorffErrorMm.toFixed(3)}
                      <span className="text-[11px] text-[#8E9BB0] ml-1">mm</span>
                    </div>
                    <div className="text-[10px] font-mono text-[#64748B]">
                      Chamfer {report.chamferMeanMm.toFixed(3)} mm
                    </div>
                  </div>

                  <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[11px] text-[#8E9BB0]">Clocking Error</div>
                    <div
                      className={`text-lg font-mono font-semibold tabular-nums mt-0.5 ${
                        Math.abs(report.clockingDeltaDeg) <= 0.25
                          ? 'text-emerald-400'
                          : 'text-amber-400'
                      }`}
                    >
                      {report.clockingDeltaDeg.toFixed(2)}°
                    </div>
                    <div className="text-[10px] font-mono text-[#64748B]">
                      Datum C Phase
                    </div>
                  </div>
                </div>
              </section>

              <section className="p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-[#CBD5E1]">
                    Topology, Mass &amp; Inertia Tensor
                  </h2>
                  {occtState.audit && (
                    <span className="text-[10px] font-mono text-cyan-400">
                      OCCT 8.0 B-Rep
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-y-1.5 text-[11px] font-mono tabular-nums">
                  <span className="text-[#8E9BB0]">OCCT BRepCheck</span>
                  <span
                    className={`text-right ${
                      occtState.audit
                        ? occtState.audit.isValid
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                        : 'text-emerald-400'
                    }`}
                  >
                    {occtState.audit
                      ? occtState.audit.isValid
                        ? `VALID (${occtState.audit.solidCount} Solid)`
                        : 'INVALID'
                      : occtState.status === 'COMPILING'
                        ? 'COMPILING OCCT...'
                        : report.topology.watertight
                          ? 'PASS (Mesh)'
                          : 'FAIL'}
                  </span>
                  {occtState.audit && (
                    <>
                      <span className="text-[#8E9BB0]">B-Rep Faces / Edges</span>
                      <span className="text-right text-[#E8EDF5]">
                        {occtState.audit.faceCount} F · {occtState.audit.edgeCount} E
                      </span>
                    </>
                  )}
                  <span className="text-[#8E9BB0]">Volume / Mass</span>
                  <span className="text-right text-cyan-300">
                    {(occtState.audit?.volumeCm3 ?? report.topology.volumeCm3).toFixed(1)} cm³ ·{' '}
                    {(occtState.audit?.massGrams ?? report.topology.massGrams).toFixed(0)} g
                  </span>
                  <span className="text-[#8E9BB0]">Ixx / Iyy / Izz</span>
                  <span className="text-right text-[#CBD5E1]">
                    {report.meshProperties.inertiaGCm2.ixx} / {report.meshProperties.inertiaGCm2.iyy} /{' '}
                    {report.meshProperties.inertiaGCm2.izz}
                  </span>
                  <span className="text-[#8E9BB0]">Min Wall Ligament</span>
                  <span className="text-right text-[#E8EDF5]">
                    {report.topology.minWallThicknessMm.toFixed(2)} mm
                  </span>
                </div>
              </section>

              <section className="p-4 space-y-2.5">
                <h2 className="text-xs font-semibold text-[#CBD5E1]">
                  Virtual CMM Inspection Table
                </h2>
                <div className="border border-[#1E2636] rounded divide-y divide-[#1A2233]">
                  {report.cmmChecks.map((row) => (
                    <div
                      key={row.featureId}
                      className="px-2.5 py-2 bg-[#0C101A] flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="text-[#E8EDF5] truncate font-medium">
                          <span className="font-mono text-[#64748B] mr-1.5">
                            {row.featureId}
                          </span>
                          {row.label}
                        </div>
                        <div className="font-mono text-[10px] text-[#8E9BB0] tabular-nums">
                          Nom {row.nominal} · Meas {row.measured} · {row.gdtSummary}
                        </div>
                      </div>
                      <span
                        className={`font-mono text-[11px] inline-flex items-center gap-1 shrink-0 ${
                          row.pass ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {row.pass ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>PASS</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="w-3.5 h-3.5" />
                            <span>OUT</span>
                          </>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}

          {/* Track C #5: Automated Aerospace DFM & Metal AM (LPBF / 5-Axis CNC) Audit */}
          {rightTab === 'DFM' && (
            <div className="p-4 space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-[#CBD5E1]">
                    LPBF Build Orientation
                  </h2>
                  <span
                    className={`text-[11px] font-mono ${
                      dfmReport.overallPass ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {dfmReport.overallPass ? 'PRINTABLE' : 'SUPPORT RISK'}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-1 p-1 rounded bg-[#0A0D14] border border-[#1E2636]">
                  {(
                    [
                      { id: 'Z_POS', label: '+Z Axial' },
                      { id: 'Z_NEG', label: '-Z Inv' },
                      { id: 'X_POS', label: '+X Side' },
                    ] as { id: BuildAxis; label: string }[]
                  ).map((ax) => (
                    <button
                      key={ax.id}
                      type="button"
                      onClick={() => onChangeBuildAxis(ax.id)}
                      className={`py-1.5 text-[11px] font-mono rounded whitespace-nowrap transition-colors ${
                        buildAxis === ax.id
                          ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                          : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                      }`}
                    >
                      {ax.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                  <div className="text-[#8E9BB0]">Overhang &lt;45°</div>
                  <div
                    className={`text-lg font-semibold mt-0.5 ${
                      dfmReport.overhangAreaPercent <= 18
                        ? 'text-emerald-400'
                        : dfmReport.overhangAreaPercent <= 32
                          ? 'text-amber-400'
                          : 'text-rose-400'
                    }`}
                  >
                    {dfmReport.overhangAreaPercent.toFixed(1)}%
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                  <div className="text-[#8E9BB0]">Powder Escape</div>
                  <div className="text-lg font-semibold text-[#E8EDF5] mt-0.5">
                    {dfmReport.powderEscapeAreaMm2.toFixed(0)} mm²
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                  <div className="text-[#8E9BB0]">Min Thin Wall</div>
                  <div className="text-lg font-semibold text-cyan-300 mt-0.5">
                    {dfmReport.minWallMm.toFixed(2)} mm
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                  <div className="text-[#8E9BB0]">CNC Bore L/D</div>
                  <div className="text-lg font-semibold text-[#E8EDF5] mt-0.5">
                    {dfmReport.boreLdRatio.toFixed(2)}x
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#CBD5E1]">
                  LPBF &amp; 5-Axis CNC Manufacturability Rules
                </h3>
                <div className="space-y-2">
                  {dfmReport.checks.map((chk) => (
                    <div
                      key={chk.id}
                      className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] space-y-1 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[#E8EDF5] truncate">
                          {chk.label}
                        </span>
                        <span
                          className={`font-mono inline-flex items-center gap-1 shrink-0 ${
                            chk.status === 'PASS'
                              ? 'text-emerald-400'
                              : chk.status === 'WARN'
                                ? 'text-amber-400'
                                : 'text-rose-400'
                          }`}
                        >
                          {chk.status === 'PASS' ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : chk.status === 'WARN' ? (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5" />
                          )}
                          <span>{chk.status}</span>
                        </span>
                      </div>
                      <div className="flex items-center justify-between font-mono text-[10px] text-[#8E9BB0] tabular-nums">
                        <span>{chk.category.replace('_', ' ')}</span>
                        <span>
                          {chk.measured} (Limit: {chk.limit})
                        </span>
                      </div>
                      <p className="text-[10.5px] text-[#94A3B8] leading-snug">
                        {chk.detail}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
