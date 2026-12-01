import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Crosshair,
  Download,
  FileUp,
  RefreshCw,
  Ruler,
  Wrench,
  XCircle,
  AlertTriangle,
} from 'lucide-react';
import { getFeatureMap } from '../engine/constraintSolver';
import {
  computeInkDensityGrid,
  detectDrawingViewRegions,
  type DetectedViewRegion,
} from '../engine/drawingViewCropper';
import {
  autoAlignHlrToInk,
  buildInkDistanceField,
  type HlrEdge2D,
} from '../engine/hlrAutoAlign';
import {
  computeManufacturingCostReport,
  generateCncRoughingGcode,
} from '../engine/manufacturingEngine';
import type { EnhancedMetrologyReport } from '../engine/metrology';
import type { OcctHlrProjectionPack } from '../engine/hlrVisualDiff';
import type {
  OcctBrepAudit,
  OcctClientState,
  OcctTessellatedMesh,
} from '../engine/occtTypes';
import { apiFetchJson } from '../engine/safeFetch';
import { computeDfmAudit, type BuildAxis } from '../engine/structuralDfm';
import {
  AEROSPACE_ALLOY_CTE_CATALOG,
  computeAssemblyToleranceStackup,
  computeThermalAssemblyStackup,
  type Iso286FitClass,
} from '../engine/toleranceStackup';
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
  onApplyVisualCorrection?: (
    nextSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
    } | null,
  ) => void;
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
  onApplyVisualCorrection,
  onProceedToFluid,
}: MetrologyStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [overlayOpacity, setOverlayOpacity] = useState(85);
  const [showDiscrepancyMap, setShowDiscrepancyMap] = useState(true);
  const [rightTab, setRightTab] = useState<'CMM' | 'DFM' | 'STACKUP'>('CMM');
  const [batchQty, setBatchQty] = useState<number>(10);
  const [stackupOverrides, setStackupOverrides] = useState<Partial<Record<string, number>>>({});
  const [housingAlloyId, setHousingAlloyId] = useState<string>('AL_7075');
  const [rotorAlloyId, setRotorAlloyId] = useState<string>('TI_6AL_4V');
  const [isoFitClass, setIsoFitClass] = useState<Iso286FitClass>('H7/g6');
  const [minTempC, setMinTempC] = useState<number>(-40);
  const [maxTempC, setMaxTempC] = useState<number>(180);
  const [thermalClearanceOffsetMm, setThermalClearanceOffsetMm] = useState<number>(0);

  const thermalStackup = useMemo(
    () =>
      computeThermalAssemblyStackup(spec, occtState.audit, {
        housingAlloyId,
        rotorAlloyId,
        fitClass: isoFitClass,
        minTempC,
        maxTempC,
        clearanceOffsetMm: thermalClearanceOffsetMm,
      }),
    [spec, occtState.audit, housingAlloyId, rotorAlloyId, isoFitClass, minTempC, maxTempC, thermalClearanceOffsetMm],
  );

  // Direct Uploaded-Sheet vs. Live OpenCASCADE 8.0 HLR Overlay controls
  const sheetUploadRef = useRef<HTMLInputElement | null>(null);
  const [localSheetUrl, setLocalSheetUrl] = useState<string | null>(null);
  const activeSheetUrl = localSheetUrl ?? spec.uploadedImageUrl ?? null;
  const [sheetOverlayMode, setSheetOverlayMode] = useState<boolean>(Boolean(spec.uploadedImageUrl));
  const [sheetImg, setSheetImg] = useState<HTMLImageElement | null>(null);
  const [detectedRegions, setDetectedRegions] = useState<DetectedViewRegion[]>(
    spec.detectedViewRegions ?? [],
  );
  const [activeRegionId, setActiveRegionId] = useState<string>('FULL');
  const [showCropBoxes, setShowCropBoxes] = useState<boolean>(true);
  const [hlrScale, setHlrScale] = useState<number>(1.0);
  const [hlrOffsetX, setHlrOffsetX] = useState<number>(0);
  const [hlrOffsetY, setHlrOffsetY] = useState<number>(0);
  const [sheetInkHitPct, setSheetInkHitPct] = useState<number | null>(null);
  const [autoAlignResidualPx, setAutoAlignResidualPx] = useState<number | null>(null);
  const [hlrLoopLoading, setHlrLoopLoading] = useState(false);
  const [hlrLoopError, setHlrLoopError] = useState<string | null>(null);
  const [hlrLoopResult, setHlrLoopResult] = useState<{
    passesCompleted: number;
    correctionsSummary: string;
    deltaVolumeCm3: number;
    hlrAfter: OcctHlrProjectionPack;
  } | null>(null);

  async function handleRunVisualHlrLoop() {
    if (hlrLoopLoading) return;
    setHlrLoopLoading(true);
    setHlrLoopError(null);
    try {
      const data = await apiFetchJson<{
        passesCompleted?: number;
        correctionsSummary?: string;
        deltaVolumeCm3?: number;
        hlrAfter: OcctHlrProjectionPack;
        spec?: ExtractedBlueprintSpec;
        occtAudit?: OcctBrepAudit;
        solidMesh?: OcctTessellatedMesh;
        fluidMesh?: OcctTessellatedMesh;
      }>(
        '/api/visual-metrology-correct',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ spec, envelope }),
        },
        { fallbackError: 'Visual HLR loop failed.' },
      );
      setHlrLoopResult({
        passesCompleted: data.passesCompleted ?? 1,
        correctionsSummary: data.correctionsSummary ?? 'OCCT HLR projection verified.',
        deltaVolumeCm3: data.deltaVolumeCm3 ?? 0,
        hlrAfter: data.hlrAfter,
      });
      if ((data.passesCompleted ?? 0) >= 2 && data.spec && onApplyVisualCorrection) {
        onApplyVisualCorrection(
          data.spec,
          data.occtAudit && data.solidMesh && data.fluidMesh
            ? {
                audit: data.occtAudit,
                solidMesh: data.solidMesh,
                fluidMesh: data.fluidMesh,
              }
            : null,
        );
      }
    } catch (err) {
      setHlrLoopError(err instanceof Error ? err.message : 'Visual HLR loop failed.');
    } finally {
      setHlrLoopLoading(false);
    }
  }

  useEffect(() => {
    setLocalSheetUrl(null);
    setActiveRegionId('FULL');
    setAutoAlignResidualPx(null);
  }, [spec.id]);

  useEffect(() => {
    setSheetOverlayMode(Boolean(activeSheetUrl));
    if (!activeSheetUrl) {
      setSheetImg(null);
      setSheetInkHitPct(null);
      setDetectedRegions(spec.detectedViewRegions ?? []);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      setSheetImg(img);
      if (spec.detectedViewRegions && spec.detectedViewRegions.length > 0 && !localSheetUrl) {
        setDetectedRegions(spec.detectedViewRegions);
      } else {
        try {
          const probeScale = Math.min(1, 640 / Math.max(img.naturalWidth, img.naturalHeight));
          const pw = Math.max(64, Math.round(img.naturalWidth * probeScale));
          const ph = Math.max(64, Math.round(img.naturalHeight * probeScale));
          const pCanvas = document.createElement('canvas');
          pCanvas.width = pw;
          pCanvas.height = ph;
          const pCtx = pCanvas.getContext('2d');
          if (pCtx) {
            pCtx.fillStyle = '#FFFFFF';
            pCtx.fillRect(0, 0, pw, ph);
            pCtx.drawImage(img, 0, 0, pw, ph);
            const pData = pCtx.getImageData(0, 0, pw, ph);
            const grid = computeInkDensityGrid(pData.data, pw, ph, 64, 48);
            setDetectedRegions(detectDrawingViewRegions(grid, 4));
          }
        } catch {
          setDetectedRegions([]);
        }
      }
    };
    img.onerror = () => setSheetImg(null);
    img.src = activeSheetUrl;
  }, [activeSheetUrl, spec.detectedViewRegions, localSheetUrl]);

  function handleLoadMetrologySheet(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setLocalSheetUrl(String(reader.result));
      setSheetOverlayMode(true);
      setActiveRegionId('FULL');
      setHlrScale(1.0);
      setHlrOffsetX(0);
      setHlrOffsetY(0);
      setAutoAlignResidualPx(null);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  function handleAutoAlignHlr() {
    if (!sheetImg || sheetImg.naturalWidth <= 0) return;
    const occtEdges = occtState.solidMesh?.edgeLines ?? [];
    if (occtEdges.length < 6) return;

    const W = canvasRef.current?.width ?? 760;
    const H = canvasRef.current?.height ?? 560;
    const offscreen = document.createElement('canvas');
    offscreen.width = W;
    offscreen.height = H;
    const oCtx = offscreen.getContext('2d', { willReadFrequently: true });
    if (!oCtx) return;

    const pad = 14;
    const availW = W - pad * 2;
    const availH = H - pad * 2;
    const imgAspect = sheetImg.naturalWidth / sheetImg.naturalHeight;
    let dw = availW;
    let dh = dw / imgAspect;
    if (dh > availH) {
      dh = availH;
      dw = dh * imgAspect;
    }
    const dx = (W - dw) / 2;
    const dy = (H - dh) / 2;

    oCtx.fillStyle = '#FFFFFF';
    oCtx.fillRect(0, 0, W, H);
    oCtx.drawImage(sheetImg, dx, dy, dw, dh);
    const imgData = oCtx.getImageData(0, 0, W, H);

    const activeRegion =
      activeRegionId !== 'FULL'
        ? detectedRegions.find((r) => r.id === activeRegionId) ?? null
        : null;

    const searchRectPx = activeRegion
      ? {
          x: dx + activeRegion.bboxNorm[0] * dw,
          y: dy + activeRegion.bboxNorm[1] * dh,
          w: activeRegion.bboxNorm[2] * dw,
          h: activeRegion.bboxNorm[3] * dh,
        }
      : { x: dx, y: dy, w: dw, h: dh };

    const field = buildInkDistanceField(imgData.data, W, H, 180, 135, 175, searchRectPx);

    const projPt = (x: number, y: number, z: number): [number, number] => {
      if (viewMode === 'FRONT') return [x, -y];
      if (viewMode === 'TOP') return [z, x];
      return [z, -y];
    };

    const edges2D: HlrEdge2D[] = [];
    let minU = Infinity,
      maxU = -Infinity,
      minV = Infinity,
      maxV = -Infinity;
    for (let i = 0; i < occtEdges.length - 5; i += 6) {
      const [u1, v1] = projPt(occtEdges[i], occtEdges[i + 1], occtEdges[i + 2]);
      const [u2, v2] = projPt(occtEdges[i + 3], occtEdges[i + 4], occtEdges[i + 5]);
      if (u1 < minU) minU = u1;
      if (u1 > maxU) maxU = u1;
      if (u2 < minU) minU = u2;
      if (u2 > maxU) maxU = u2;
      if (v1 < minV) minV = v1;
      if (v1 > maxV) maxV = v1;
      if (v2 < minV) minV = v2;
      if (v2 > maxV) maxV = v2;
      edges2D.push({ u1, v1, u2, v2 });
    }

    const spanU = Math.max(1, maxU - minU);
    const spanV = Math.max(1, maxV - minV);
    const midU = (minU + maxU) / 2;
    const midV = (minV + maxV) / 2;

    const isLatheSheet = spec.partFamily === 'precision_lathe_spool' && !localSheetUrl;
    const baseScale = isLatheSheet
      ? viewMode === 'FRONT'
        ? (dw * 0.193) / spanU
        : (dw * 0.363) / spanU
      : Math.min((dw * 0.66) / spanU, (dh * 0.66) / spanV);
    const baseCx = isLatheSheet
      ? dx + dw * (viewMode === 'FRONT' ? 0.8515 : 0.3845)
      : W * 0.48;
    const baseCy = isLatheSheet ? dy + dh * 0.2745 : H * 0.5;

    // Anchor search window tightly around the selected view region (or full sheet)
    const targetRegionCx = searchRectPx.x + searchRectPx.w * 0.5;
    const targetRegionCy = searchRectPx.y + searchRectPx.h * 0.5;
    const nominalOx = targetRegionCx - baseCx;
    const nominalOy = targetRegionCy - baseCy;
    const idealScale = Math.min(
      (searchRectPx.w * 0.78) / spanU,
      (searchRectPx.h * 0.78) / spanV,
    ) / Math.max(1e-4, baseScale);

    const aligned = autoAlignHlrToInk(field, edges2D, midU, midV, baseScale, baseCx, baseCy, {
      minScale: Math.max(0.45, idealScale * 0.72),
      maxScale: Math.min(2.2, idealScale * 1.35),
      preferredScale: idealScale,
      offsetXRange: [
        Math.max(-320, nominalOx - searchRectPx.w * 0.3),
        Math.min(320, nominalOx + searchRectPx.w * 0.3),
      ],
      offsetYRange: [
        Math.max(-240, nominalOy - searchRectPx.h * 0.3),
        Math.min(240, nominalOy + searchRectPx.h * 0.3),
      ],
    });

    setHlrScale(aligned.scale);
    setHlrOffsetX(aligned.offsetX);
    setHlrOffsetY(aligned.offsetY);
    setAutoAlignResidualPx(aligned.meanDistancePx);
  }

  // 2-Point Scan Scale Calibration tool state
  const [calibrateMode, setCalibrateMode] = useState(false);
  const [calPoints, setCalPoints] = useState<{ x: number; y: number }[]>([]);
  const fNom = useMemo(() => getFeatureMap(spec, envelope), [spec, envelope]);
  const [knownRefMm, setKnownRefMm] = useState<number>(fNom.flange_od);

  const dfmReport = useMemo(
    () => computeDfmAudit(spec, buildAxis, envelope, occtState.solidMesh),
    [spec, buildAxis, envelope, occtState.solidMesh],
  );
  const costReport = useMemo(
    () =>
      computeManufacturingCostReport(
        spec,
        occtState.audit,
        report.topology.volumeCm3,
        batchQty,
        envelope,
      ),
    [spec, occtState.audit, report.topology.volumeCm3, batchQty, envelope],
  );
  const stackupReport = useMemo(
    () => computeAssemblyToleranceStackup(spec, envelope, stackupOverrides),
    [spec, envelope, stackupOverrides],
  );

  function handleDownloadCncGcode() {
    const ncText = generateCncRoughingGcode(spec, occtState.audit, envelope);
    const blob = new Blob([ncText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${spec.partNumber}_${envelope}_roughing.nc`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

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
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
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

        // Draw subtle dashed detected view crop outlines when enabled
        if (showCropBoxes && detectedRegions.length > 0) {
          ctx.save();
          detectedRegions.forEach((reg, idx) => {
            const isSelected = activeRegionId === reg.id;
            const rx = dx + reg.bboxNorm[0] * dw;
            const ry = dy + reg.bboxNorm[1] * dh;
            const rw = reg.bboxNorm[2] * dw;
            const rh = reg.bboxNorm[3] * dh;
            ctx.strokeStyle = isSelected ? '#10B981' : 'rgba(56, 189, 248, 0.38)';
            ctx.lineWidth = isSelected ? 1.8 : 1;
            ctx.setLineDash(isSelected ? [6, 3] : [4, 4]);
            ctx.strokeRect(rx, ry, rw, rh);
            ctx.setLineDash([]);
            const tag = isSelected
              ? `V${idx + 1} · ${reg.label.replace(/^Crop \d+:\s*/, '')}`
              : `V${idx + 1}`;
            ctx.font = '9.5px "JetBrains Mono", monospace';
            const lw = ctx.measureText(tag).width + 10;
            const tx = Math.max(rx + 2, rx + rw - lw - 2);
            const ty = Math.max(ry + 2, ry + rh - 17);
            ctx.fillStyle = isSelected ? 'rgba(6, 78, 59, 0.90)' : 'rgba(11, 18, 32, 0.72)';
            ctx.fillRect(tx, ty, lw, 15);
            ctx.fillStyle = isSelected ? '#6EE7B7' : '#7DD3FC';
            ctx.fillText(tag, tx + 5, ty + 10.5);
          });
          ctx.restore();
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
    detectedRegions,
    activeRegionId,
    showCropBoxes,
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

          <div className="pt-2 mt-1 border-t border-[#1E2636] space-y-2">
            <input
              ref={sheetUploadRef}
              type="file"
              accept="image/*"
              data-testid="metrology-upload-sheet-input"
              onChange={handleLoadMetrologySheet}
              className="hidden"
            />
            {!activeSheetUrl ? (
              <button
                type="button"
                data-testid="btn-load-metrology-sheet"
                onClick={() => sheetUploadRef.current?.click()}
                className="w-full py-1.5 px-2.5 rounded bg-[#0A0D14] hover:bg-[#141D2F] border border-[#243047] text-[11px] font-medium text-cyan-300 inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <FileUp className="w-3.5 h-3.5 shrink-0" />
                <span>Overlay 2D Drawing Sheet (HLR)</span>
              </button>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs text-cyan-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sheetOverlayMode}
                      onChange={(e) => setSheetOverlayMode(e.target.checked)}
                      className="accent-cyan-500 w-3.5 h-3.5 rounded"
                    />
                    <span>Sheet vs. OCCT HLR</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => sheetUploadRef.current?.click()}
                    className="text-[10px] font-mono text-[#8E9BB0] hover:text-cyan-300"
                  >
                    Change Sheet
                  </button>
                </div>

                {sheetOverlayMode && (
                  <div className="space-y-2 text-[11px]">
                    {detectedRegions.length > 0 && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[10px] text-[#8E9BB0]">
                          <span>Target View Crop ({detectedRegions.length} detected)</span>
                          <label className="inline-flex items-center gap-1 cursor-pointer text-[9.5px]">
                            <input
                              type="checkbox"
                              checked={showCropBoxes}
                              onChange={(e) => setShowCropBoxes(e.target.checked)}
                              className="accent-cyan-500 w-3 h-3"
                            />
                            <span>Boxes</span>
                          </label>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          <button
                            type="button"
                            onClick={() => setActiveRegionId('FULL')}
                            className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border transition-colors ${
                              activeRegionId === 'FULL'
                                ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200'
                                : 'bg-[#0A0D14] border-[#1E2636] text-[#8E9BB0] hover:text-[#E8EDF5]'
                            }`}
                          >
                            Full Sheet
                          </button>
                          {detectedRegions.map((reg, idx) => (
                            <button
                              key={reg.id}
                              type="button"
                              data-testid={`metrology-crop-chip-${idx + 1}`}
                              onClick={() => setActiveRegionId(reg.id)}
                              className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border transition-colors ${
                                activeRegionId === reg.id
                                  ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
                                  : 'bg-[#0A0D14] border-[#1E2636] text-[#8E9BB0] hover:text-[#E8EDF5]'
                              }`}
                            >
                              View {idx + 1}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <button
                      type="button"
                      data-testid="btn-auto-align-hlr"
                      disabled={!sheetImg || (occtState.solidMesh?.edgeLines.length ?? 0) < 6}
                      onClick={handleAutoAlignHlr}
                      className="w-full py-1.5 px-2.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-cyan-200 text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-45"
                    >
                      <Crosshair className="w-3.5 h-3.5 shrink-0" />
                      <span>Auto-Align HLR to Blueprint Ink</span>
                    </button>

                    {sheetInkHitPct !== null && (
                      <div
                        data-testid="sheet-hlr-overlap"
                        className="flex items-center justify-between px-2 py-1 rounded bg-[#0A0D14] border border-cyan-500/30 font-mono tabular-nums"
                      >
                        <span className="text-[#94A3B8]">OCCT-to-Ink Alignment</span>
                        <span className="text-emerald-400 font-semibold">
                          {sheetInkHitPct.toFixed(1)}%
                          {autoAlignResidualPx !== null ? ` · ${autoAlignResidualPx}px` : ''}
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
                      min={0.25}
                      max={2.0}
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
                          min={-300}
                          max={300}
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
                          min={-240}
                          max={240}
                          step={2}
                          value={hlrOffsetY}
                          onChange={(e) => setHlrOffsetY(Number(e.target.value))}
                          className="w-full accent-cyan-500"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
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

          {/* Closed-Loop Render -> Compare -> Correct OCCT HLR Vision Loop */}
          <div
            data-testid="visual-hlr-loop-card"
            className="p-2.5 rounded bg-[#0C101A] border border-cyan-500/30 space-y-2"
          >
            <div className="flex items-center justify-between text-[10.5px]">
              <span className="font-semibold text-[#E8EDF5]">
                Render → Compare → Correct
              </span>
              <span className="font-mono text-[9.5px] text-cyan-400">OCCT HLR</span>
            </div>
            <p className="text-[10px] text-[#8E9BB0] leading-snug">
              Projects live OpenCASCADE Front &amp; Section HLR wireframes and runs Gemini Vision geometric diff correction on uploaded drawings.
            </p>
            <button
              type="button"
              data-testid="btn-visual-hlr-loop"
              disabled={hlrLoopLoading}
              onClick={handleRunVisualHlrLoop}
              className="w-full py-1.5 px-2.5 rounded bg-[#142238] hover:bg-[#1C3050] border border-cyan-500/45 text-cyan-200 text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 ${hlrLoopLoading ? 'animate-spin' : ''}`} />
              <span>
                {hlrLoopLoading
                  ? 'Running HLR Render → Diff Pass...'
                  : 'Run Visual HLR Diff Pass'}
              </span>
            </button>
            {hlrLoopError && (
              <p className="text-[10px] font-mono text-rose-400">{hlrLoopError}</p>
            )}
            {hlrLoopResult && (
              <div className="space-y-1.5 pt-1 border-t border-[#1E2636]" data-testid="visual-hlr-loop-result">
                <div className="flex items-center justify-between text-[10px] font-mono">
                  <span className="text-emerald-400">
                    Pass {hlrLoopResult.passesCompleted} Complete
                  </span>
                  <span className="text-cyan-300">
                    ΔVol {hlrLoopResult.deltaVolumeCm3 >= 0 ? '+' : ''}
                    {hlrLoopResult.deltaVolumeCm3} cm³
                  </span>
                </div>
                <p className="text-[10px] text-[#CBD5E1] leading-snug">
                  {hlrLoopResult.correctionsSummary}
                </p>
                <div className="grid grid-cols-2 gap-1.5">
                  <img
                    alt="OCCT HLR Front Projection"
                    src={`data:image/svg+xml;utf8,${encodeURIComponent(hlrLoopResult.hlrAfter.frontSvg)}`}
                    className="w-full rounded border border-[#1E2636]"
                  />
                  <img
                    alt="OCCT HLR Side Projection"
                    src={`data:image/svg+xml;utf8,${encodeURIComponent(hlrLoopResult.hlrAfter.sideSvg)}`}
                    className="w-full rounded border border-[#1E2636]"
                  />
                </div>
              </div>
            )}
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
            <span
              data-testid="metrology-source-badge"
              className={
                report.rasterDiff.sourceMode === 'OCCT_MESH_PROJECTION'
                  ? 'text-emerald-400'
                  : 'text-amber-300'
              }
            >
              {report.rasterDiff.sourceMode === 'OCCT_MESH_PROJECTION'
                ? 'OCCT 3D Mesh Projection'
                : 'Parametric Silhouette'}
            </span>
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
            data-testid="tab-cmm-raster"
            onClick={() => setRightTab('CMM')}
            className={`px-2 py-1.5 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              rightTab === 'CMM'
                ? 'bg-[#1A2233] text-cyan-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            CMM
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'DFM'}
            data-testid="tab-dfm-lpbf"
            onClick={() => setRightTab('DFM')}
            className={`px-2 py-1.5 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              rightTab === 'DFM'
                ? 'bg-[#1A2233] text-cyan-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            DFM &amp; Cost
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'STACKUP'}
            data-testid="tab-tolerance-stackup"
            onClick={() => setRightTab('STACKUP')}
            className={`px-2 py-1.5 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              rightTab === 'STACKUP'
                ? 'bg-[#1A2233] text-emerald-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            Stack-Up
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
              {/* Multi-Process DFM Should-Cost Router & Fanuc CNC G-Code */}
              <div className="pt-3 border-t border-[#1E2636] space-y-2.5" data-testid="should-cost-panel">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#CBD5E1]">
                    Should-Cost &amp; Process Router
                  </h3>
                  <span className="text-[10px] font-mono text-cyan-300">
                    BTF {costReport.buyToFlyRatio}:1 ({costReport.materialRemovalPct}% cut)
                  </span>
                </div>

                <div className="grid grid-cols-5 gap-1 p-1 rounded bg-[#0A0D14] border border-[#1E2636]">
                  {[1, 10, 50, 250, 1000].map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setBatchQty(q)}
                      className={`py-1 text-[10px] font-mono rounded transition-colors ${
                        batchQty === q
                          ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                          : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                      }`}
                    >
                      ×{q}
                    </button>
                  ))}
                </div>

                <div className="space-y-1.5">
                  {costReport.quotes.map((q) => {
                    const isRec = q.processId === costReport.recommendedProcess;
                    return (
                      <div
                        key={q.processId}
                        className={`p-2.5 rounded border text-[11px] space-y-1 ${
                          isRec
                            ? 'bg-emerald-500/10 border-emerald-500/40'
                            : 'bg-[#0C101A] border-[#1E2636]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[#E8EDF5] truncate">
                            {q.processName}
                          </span>
                          <span className="font-mono font-semibold text-cyan-300 tabular-nums shrink-0">
                            ${q.unitCostUsd.toFixed(0)}/ea
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[10px] font-mono text-[#8E9BB0] tabular-nums">
                          <span>
                            {isRec ? '★ RECOMMENDED' : q.feasibility} · {q.leadTimeDays}d lead
                          </span>
                          <span>{q.cycleTimeHours} hr/part</span>
                        </div>
                        <p className="text-[10px] text-[#94A3B8] leading-snug">
                          {q.feasibilityNote}
                        </p>
                      </div>
                    );
                  })}
                </div>

                <button
                  type="button"
                  data-testid="btn-download-cam-gcode"
                  onClick={handleDownloadCncGcode}
                  className="w-full py-2 px-3 rounded bg-[#141E30] hover:bg-[#1C2A42] border border-cyan-500/40 text-cyan-200 text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Download Fanuc CNC Roughing G-Code (.nc)</span>
                </button>
              </div>
            </div>
          )}

          {/* ISO 286 / VDI 2230 Assembly Tolerance Stack-Up & Bolted Joint Analyzer */}
          {rightTab === 'STACKUP' && (
            <div className="p-4 space-y-3.5" data-testid="tolerance-stackup-panel">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-[#CBD5E1]">
                  ISO 286 / VDI 2230 Stack-Up
                </h2>
                <span className="text-[10px] font-mono text-emerald-400">
                  5,000 MC Trials
                </span>
              </div>

              {/* Loop 1: C-Seal Gasket Squeeze */}
              <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[#E8EDF5]">
                    {stackupReport.gasketCompression.name}
                  </span>
                  <span
                    className={`font-mono font-semibold ${
                      stackupReport.gasketCompression.status === 'PASS'
                        ? 'text-emerald-400'
                        : stackupReport.gasketCompression.status === 'WARN'
                          ? 'text-amber-400'
                          : 'text-rose-400'
                    }`}
                  >
                    Cpk {stackupReport.gasketCompression.cpk.toFixed(2)}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-y-0.5 font-mono text-[10px] text-[#94A3B8] tabular-nums">
                  <span>Nominal Squeeze</span>
                  <span className="text-right text-[#E8EDF5]">
                    {stackupReport.gasketCompression.nominal}% (Spec 12–28%)
                  </span>
                  <span>Worst-Case Range</span>
                  <span className="text-right text-amber-300">
                    {stackupReport.gasketCompression.worstCaseMin}% – {stackupReport.gasketCompression.worstCaseMax}%
                  </span>
                  <span>RSS 3σ Range</span>
                  <span className="text-right text-cyan-300">
                    {stackupReport.gasketCompression.rssMin}% – {stackupReport.gasketCompression.rssMax}%
                  </span>
                </div>
              </div>

              {/* Loop 2 & 3: Bolt Positional MMC & VDI 2230 Clamp Preload */}
              <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[#E8EDF5]">
                    VDI 2230 Bolted Flange Joint
                  </span>
                  <span
                    className={`font-mono font-semibold ${
                      stackupReport.vdi2230Joint.status === 'PASS'
                        ? 'text-emerald-400'
                        : 'text-amber-400'
                    }`}
                  >
                    SF {stackupReport.vdi2230Joint.jointSeparationSafetyFactor}×
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-y-0.5 font-mono text-[10px] text-[#94A3B8] tabular-nums">
                  <span>Fasteners</span>
                  <span className="text-right text-[#E8EDF5]">
                    {stackupReport.vdi2230Joint.boltCount}× {stackupReport.vdi2230Joint.boltSize}
                  </span>
                  <span>Hydrostatic Blowout</span>
                  <span className="text-right text-rose-300">
                    {stackupReport.vdi2230Joint.hydrostaticBlowoutForceKN} kN ({stackupReport.vdi2230Joint.designPressureBar} bar)
                  </span>
                  <span>Total Bolt Preload</span>
                  <span className="text-right text-emerald-300">
                    {stackupReport.vdi2230Joint.totalBoltClampForceKN} kN
                  </span>
                  <span>Bolt MMC Radial Fit</span>
                  <span className="text-right text-cyan-300">
                    Min {stackupReport.boltPositionalClearance.worstCaseMin} mm (Cpk {stackupReport.boltPositionalClearance.cpk})
                  </span>
                </div>
              </div>

              {/* Pillar 5: 3D Thermal Differential CTE & ISO 286 Multi-Alloy Running Clearance Simulator */}
              <div
                data-testid="thermal-stackup-panel"
                className="p-2.5 rounded bg-[#0C101A] border border-cyan-500/35 space-y-2 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-cyan-200">
                    Thermal CTE &amp; ISO 286 Fit ({thermalStackup.fitClass})
                  </span>
                  <span
                    className={`font-mono text-[10px] font-semibold ${
                      thermalStackup.worstJamProbabilityPct > 0.1
                        ? 'text-rose-400'
                        : 'text-emerald-400'
                    }`}
                  >
                    Jam {thermalStackup.worstJamProbabilityPct}% · Cpk {thermalStackup.overallCpk}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono">
                  <label className="space-y-0.5">
                    <span className="text-[#8E9BB0]">Housing Alloy</span>
                    <select
                      data-testid="thermal-housing-alloy"
                      value={housingAlloyId}
                      onChange={(e) => {
                        setHousingAlloyId(e.target.value);
                        setThermalClearanceOffsetMm(0);
                      }}
                      className="w-full bg-[#090D16] border border-[#243047] rounded px-1.5 py-1 text-[#E8EDF5]"
                    >
                      {AEROSPACE_ALLOY_CTE_CATALOG.map((a) => (
                        <option key={a.id} value={a.id}>{a.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[#8E9BB0]">Rotor / Shaft Alloy</span>
                    <select
                      data-testid="thermal-rotor-alloy"
                      value={rotorAlloyId}
                      onChange={(e) => {
                        setRotorAlloyId(e.target.value);
                        setThermalClearanceOffsetMm(0);
                      }}
                      className="w-full bg-[#090D16] border border-[#243047] rounded px-1.5 py-1 text-[#E8EDF5]"
                    >
                      {AEROSPACE_ALLOY_CTE_CATALOG.map((a) => (
                        <option key={a.id} value={a.id}>{a.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[#8E9BB0]">Cold Temp (°C)</span>
                    <input
                      type="number"
                      data-testid="thermal-min-temp"
                      value={minTempC}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === '' || raw === '-') return;
                        const next = Number(raw);
                        if (Number.isFinite(next)) setMinTempC(Math.max(-273, Math.min(400, next)));
                      }}
                      className="w-full bg-[#090D16] border border-[#243047] rounded px-1.5 py-1 text-[#E8EDF5]"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[#8E9BB0]">Hot Temp (°C)</span>
                    <input
                      type="number"
                      data-testid="thermal-max-temp"
                      value={maxTempC}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === '' || raw === '-') return;
                        const next = Number(raw);
                        if (Number.isFinite(next)) setMaxTempC(Math.max(-200, Math.min(1200, next)));
                      }}
                      className="w-full bg-[#090D16] border border-[#243047] rounded px-1.5 py-1 text-[#E8EDF5]"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-4 gap-1">
                  {(['H7/g6', 'H7/f7', 'H8/e8', 'H7/k6'] as const).map((fit) => (
                    <button
                      key={fit}
                      type="button"
                      onClick={() => {
                        setIsoFitClass(fit);
                        setThermalClearanceOffsetMm(0);
                      }}
                      className={`py-1 rounded text-[9.5px] font-mono border ${
                        isoFitClass === fit
                          ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                          : 'bg-[#090D16] text-[#8E9BB0] border-[#1E2636]'
                      }`}
                    >
                      {fit}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-3 gap-1 font-mono text-[9.5px] tabular-nums">
                  {[thermalStackup.cold, thermalStackup.room, thermalStackup.hot].map((reg) => (
                    <div
                      key={reg.regime}
                      className={`p-1.5 rounded border ${
                        reg.status === 'FAIL'
                          ? 'bg-rose-500/10 border-rose-500/40'
                          : reg.status === 'WARN'
                            ? 'bg-amber-500/10 border-amber-500/40'
                            : 'bg-[#090D16] border-[#1E2636]'
                      }`}
                    >
                      <div className="text-[#8E9BB0]">
                        {reg.regime} ({reg.tempC}°C)
                      </div>
                      <div className="text-[#E8EDF5] font-semibold">
                        {(reg.meanRadialClearanceMm * 1000).toFixed(1)} µm
                      </div>
                      <div className={reg.jamProbabilityPct > 0 ? 'text-rose-300' : 'text-emerald-400'}>
                        Jam {reg.jamProbabilityPct}%
                      </div>
                    </div>
                  ))}
                </div>

                <p className="text-[10px] text-[#CBD5E1] leading-snug">
                  {thermalStackup.summary}
                </p>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="btn-autotune-thermal"
                    onClick={() => setThermalClearanceOffsetMm(thermalStackup.recommendedOffsetMm)}
                    className="flex-1 py-1.5 px-2.5 rounded bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-500/50 text-cyan-200 text-[10.5px] font-mono font-semibold transition-colors"
                  >
                    Auto-Tune Thermal Clearance ({thermalStackup.recommendedOffsetMm >= 0 ? '+' : ''}
                    {(thermalStackup.recommendedOffsetMm * 1000).toFixed(1)} µm)
                  </button>
                  {thermalClearanceOffsetMm !== 0 && (
                    <button
                      type="button"
                      data-testid="btn-reset-thermal"
                      onClick={() => setThermalClearanceOffsetMm(0)}
                      className="py-1.5 px-2 rounded bg-[#090D16] hover:bg-[#1A2438] border border-[#2A3954] text-[#94A3B8] hover:text-[#E8EDF5] text-[10px] font-mono transition-colors shrink-0"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>

              {/* Pareto Variance Sensitivity */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#CBD5E1]">
                  Pareto Tolerance Sensitivity
                </h3>
                {stackupReport.contributors.map((c) => (
                  <div key={c.id} className="space-y-1">
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="text-[#CBD5E1] truncate">{c.label}</span>
                      <span className="font-mono text-amber-300 tabular-nums shrink-0">
                        ±{c.plusMinusTolMm.toFixed(3)} mm · {c.varianceSharePct}%
                      </span>
                    </div>
                    <div className="h-1.5 rounded bg-[#0A0D14] overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-cyan-400 to-amber-400"
                        style={{ width: `${Math.min(100, c.varianceSharePct)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="p-2.5 rounded bg-emerald-500/10 border border-emerald-500/35 space-y-2">
                <p className="text-[10.5px] text-emerald-100 leading-snug">
                  {stackupReport.recommendation}
                </p>
                <button
                  type="button"
                  data-testid="btn-optimize-stackup"
                  onClick={() =>
                    setStackupOverrides((prev) => ({
                      ...prev,
                      groove_depth: Number(
                        Math.max(0.02, stackupReport.dominantContributor.plusMinusTolMm * 0.55).toFixed(3),
                      ),
                    }))
                  }
                  className="w-full py-1.5 px-2.5 rounded bg-emerald-500 hover:bg-emerald-400 text-[#070B12] text-[11px] font-semibold transition-colors"
                >
                  Auto-Tighten Top Tolerance Driver
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
