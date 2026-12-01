import { useMemo, useRef, useState } from 'react';
import { ZoomIn, ZoomOut, RotateCcw, ScanSearch, Loader2, X } from 'lucide-react';
import { getFeatureMap } from '../engine/constraintSolver';
import { apiFetchJson } from '../engine/safeFetch';
import type { OcctClientState } from '../engine/occtTypes';
import type { ExtractedBlueprintSpec, ParametricFeature } from '../engine/types';

interface CropVisionResult {
  calloutText?: string;
  nominalValue?: number;
  unit?: string;
  tolPlus?: number;
  tolMinus?: number;
  gdtSymbol?: string;
  datums?: string[];
  confidence?: number;
  notes?: string;
}

interface BlueprintSheetCanvasProps {
  spec: ExtractedBlueprintSpec;
  selectedFeatureId: string | null;
  occtState?: OcctClientState;
  onSelectFeature: (feature: ParametricFeature) => void;
}

export function BlueprintSheetCanvas({
  spec,
  selectedFeatureId,
  occtState,
  onSelectFeature,
}: BlueprintSheetCanvasProps) {
  const [zoom, setZoom] = useState(1);
  const [cropMode, setCropMode] = useState(false);
  const [showViewCrops, setShowViewCrops] = useState(true);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [cropRect, setCropRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [cropLoading, setCropLoading] = useState(false);
  const [cropError, setCropError] = useState<string | null>(null);
  const [cropResult, setCropResult] = useState<CropVisionResult | null>(null);

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const f = getFeatureMap(spec, 'NOMINAL');

  // Scale millimeter coordinates into the 1000 x 660 engineering drawing sheet
  const scale = 1.95;
  const frontCx = 250;
  const frontCy = 320;

  const rFlange = (f.flange_od / 2) * scale;
  const rShroudO = (f.shroud_od / 2) * scale;
  const rShroudI = (f.shroud_id / 2) * scale;
  const rHubO = (f.hub_od / 2) * scale;
  const rHubI = (f.hub_bore / 2) * scale;
  const boltPcdR = ((f.flange_od + f.shroud_od) / 4) * scale;

  const secX0 = 560;
  const secCy = 320;
  const secLen = f.axial_length * 3.1;
  const flangeT = Math.max(14, secLen * 0.22);

  const vanes = Math.max(4, Math.round(f.vane_count));
  const bolts = Math.max(4, Math.round(f.bolt_count));

  const isCustomProjectedSheet = !spec.uploadedImageUrl && spec.partFamily === 'custom_program';

  // Live OpenCASCADE 8.0 2-View Orthographic Projection (Front XY + Side/Axial XZ) from exact B-Rep edge segments
  const occtOrthoProjection = useMemo(() => {
    if (!isCustomProjectedSheet) return null;
    const edges = occtState?.solidMesh?.edgeLines;
    if (!edges || edges.length < 6) return null;

    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < edges.length; i += 3) {
      const x = edges[i];
      const y = edges[i + 1];
      const z = edges[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }

    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const spanZ = Math.max(1, maxZ - minZ);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = (minZ + maxZ) / 2;

    // Fit cleanly into Left View (center 260, 310, box 360x360) and Right View (center 700, 310, box 380x360)
    const maxDim = Math.max(spanX, spanY, spanZ);
    const pxScale = Math.min(310 / Math.max(spanX, spanY), 330 / Math.max(spanZ, spanX), 310 / maxDim);

    const leftCx = 265;
    const leftCy = 310;
    const rightCx = 695;
    const rightCy = 310;

    // Subsample gracefully if very dense (> 4000 segments) so SVG renders instantaneously
    const totalSegs = Math.floor(edges.length / 6);
    const stride = totalSegs > 2400 ? Math.ceil(totalSegs / 2400) : 1;

    const frontPaths: string[] = [];
    const sidePaths: string[] = [];

    for (let s = 0; s < totalSegs; s += stride) {
      const idx = s * 6;
      const x1 = edges[idx], y1 = edges[idx + 1], z1 = edges[idx + 2];
      const x2 = edges[idx + 3], y2 = edges[idx + 4], z2 = edges[idx + 5];

      // Front Elevation (XY)
      const fx1 = leftCx + (x1 - cx) * pxScale;
      const fy1 = leftCy - (y1 - cy) * pxScale;
      const fx2 = leftCx + (x2 - cx) * pxScale;
      const fy2 = leftCy - (y2 - cy) * pxScale;
      if (Math.hypot(fx2 - fx1, fy2 - fy1) > 0.35) {
        frontPaths.push(`M${fx1.toFixed(1)},${fy1.toFixed(1)}L${fx2.toFixed(1)},${fy2.toFixed(1)}`);
      }

      // Axial / Side Elevation (Z horizontal, Y vertical)
      const sx1 = rightCx + (z1 - cz) * pxScale;
      const sy1 = rightCy - (y1 - cy) * pxScale;
      const sx2 = rightCx + (z2 - cz) * pxScale;
      const sy2 = rightCy - (y2 - cy) * pxScale;
      if (Math.hypot(sx2 - sx1, sy2 - sy1) > 0.35) {
        sidePaths.push(`M${sx1.toFixed(1)},${sy1.toFixed(1)}L${sx2.toFixed(1)},${sy2.toFixed(1)}`);
      }
    }

    return {
      frontD: frontPaths.join(' '),
      sideD: sidePaths.join(' '),
      spanX,
      spanY,
      spanZ,
      pxScale,
      leftCx,
      leftCy,
      rightCx,
      rightCy,
      halfWFront: (spanX * pxScale) / 2,
      halfHFront: (spanY * pxScale) / 2,
      halfWSide: (spanZ * pxScale) / 2,
      halfHSide: (spanY * pxScale) / 2,
    };
  }, [isCustomProjectedSheet, occtState?.solidMesh?.edgeLines]);

  function getNormCoords(e: React.PointerEvent<HTMLDivElement>) {
    const el = sheetRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y };
  }

  async function runCropVisionExtraction(rect: { x: number; y: number; w: number; h: number }) {
    setCropLoading(true);
    setCropError(null);
    setCropResult(null);

    try {
      const outW = Math.max(160, Math.round(rect.w * 1000));
      const outH = Math.max(100, Math.round(rect.h * 660));
      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas context unavailable for crop extraction.');

      ctx.fillStyle = '#0B1220';
      ctx.fillRect(0, 0, outW, outH);

      if (spec.uploadedImageUrl && imgRef.current) {
        const img = imgRef.current;
        const sx = rect.x * img.naturalWidth;
        const sy = rect.y * img.naturalHeight;
        const sw = rect.w * img.naturalWidth;
        const sh = rect.h * img.naturalHeight;
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
      } else if (svgRef.current) {
        const svgStr = new XMLSerializer().serializeToString(svgRef.current);
        const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        try {
          const loadedImg = await new Promise<HTMLImageElement>((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = () => reject(new Error('Failed to rasterize blueprint crop.'));
            i.src = url;
          });
          ctx.drawImage(
            loadedImg,
            rect.x * 1000,
            rect.y * 660,
            rect.w * 1000,
            rect.h * 660,
            0,
            0,
            outW,
            outH,
          );
        } finally {
          URL.revokeObjectURL(url);
        }
      }

      const dataUrl = canvas.toDataURL('image/png');
      const imageBase64 = dataUrl.split(',')[1] ?? '';

      // Identify nearest callout label as contextual hint
      const cx = rect.x + rect.w / 2;
      const cy = rect.y + rect.h / 2;
      const nearby = spec.features.find((ft) => {
        const [bx, by, bw, bh] = ft.bboxNorm;
        return cx >= bx - 0.04 && cx <= bx + bw + 0.04 && cy >= by - 0.04 && cy <= by + bh + 0.04;
      });

      const data = await apiFetchJson<{
        cropResult?: {
          calloutText?: string;
          nominalValue?: number;
          unit?: string;
          tolPlus?: number;
          tolMinus?: number;
          gdtSymbol?: string;
          datums?: string[];
          confidence?: number;
          notes?: string;
        };
      }>(
        '/api/extract-crop',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imageBase64,
            mimeType: 'image/png',
            hintLabel: nearby ? `${nearby.id} ${nearby.label}` : spec.partName,
          }),
        },
        { fallbackError: 'High-DPI crop extraction failed.' },
      );
      setCropResult(data.cropResult ?? {});
    } catch (err) {
      setCropError(err instanceof Error ? err.message : 'Unable to inspect cropped region.');
    } finally {
      setCropLoading(false);
    }
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!cropMode) return;
    e.preventDefault();
    const pt = getNormCoords(e);
    setDragStart(pt);
    setCropRect({ x: pt.x, y: pt.y, w: 0, h: 0 });
    setCropError(null);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!cropMode || !dragStart) return;
    const pt = getNormCoords(e);
    setCropRect({
      x: Math.min(dragStart.x, pt.x),
      y: Math.min(dragStart.y, pt.y),
      w: Math.abs(pt.x - dragStart.x),
      h: Math.abs(pt.y - dragStart.y),
    });
  }

  function handlePointerUp() {
    if (!cropMode || !dragStart) return;
    setDragStart(null);
    if (cropRect && cropRect.w >= 0.03 && cropRect.h >= 0.03) {
      void runCropVisionExtraction(cropRect);
    } else {
      setCropRect(null);
    }
  }

  return (
    <div className="relative flex-1 h-full flex flex-col bg-[#090D16] overflow-hidden">
      {/* Subtle blueprint toolbar */}
      <div className="h-10 shrink-0 px-4 border-b border-[#1E2636] bg-[#0D111A] flex items-center justify-between gap-2 text-xs text-[#8E9BB0]">
        <div className="flex items-center gap-2 font-mono tabular-nums min-w-0 truncate">
          <span className="text-[#E8EDF5] font-medium">{spec.partNumber}</span>
          <span aria-hidden="true">·</span>
          <span>{spec.draftingStandard.replace(/_/g, ' ')}</span>
          <span aria-hidden="true">·</span>
          <span>{spec.projectionAngle === 'THIRD_ANGLE' ? 'Third-Angle' : 'First-Angle'}</span>
          <span aria-hidden="true">·</span>
          <span>Units: mm</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setCropMode((m) => !m);
              setCropRect(null);
              setCropError(null);
            }}
            data-testid="toggle-crop-roi"
            className={`px-2.5 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1.5 border whitespace-nowrap shrink-0 transition-colors ${
              cropMode
                ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                : 'bg-[#141C2B] border-[#25324B] text-[#CBD5E1] hover:bg-[#1B2539]'
            }`}
          >
            <ScanSearch className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>{cropMode ? 'Drag ROI Box...' : 'Crop-to-Inspect'}</span>
          </button>

          {spec.uploadedImageUrl &&
            spec.detectedViewRegions &&
            spec.detectedViewRegions.length > 0 && (
              <button
                type="button"
                data-testid="toggle-view-crops"
                onClick={() => setShowViewCrops((v) => !v)}
                className={`px-2 py-1 rounded text-[11px] font-mono border whitespace-nowrap shrink-0 transition-colors ${
                  showViewCrops
                    ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300'
                    : 'bg-[#141C2B] border-[#25324B] text-[#8E9BB0] hover:text-[#E8EDF5]'
                }`}
              >
                {spec.detectedViewRegions.length} View Crops
              </button>
            )}

          <span className="h-4 w-px bg-[#243047]" aria-hidden="true" />

          <button
            type="button"
            aria-label="Zoom out blueprint"
            onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.15).toFixed(2))))}
            className="p-1.5 rounded hover:bg-[#1A2233] text-[#94A3B8] hover:text-[#E8EDF5] transition-colors"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="w-11 text-center font-mono tabular-nums text-[#E8EDF5]">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom in blueprint"
            onClick={() => setZoom((z) => Math.min(1.75, Number((z + 0.15).toFixed(2))))}
            className="p-1.5 rounded hover:bg-[#1A2233] text-[#94A3B8] hover:text-[#E8EDF5] transition-colors"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Reset blueprint zoom"
            onClick={() => setZoom(1)}
            className="p-1.5 rounded hover:bg-[#1A2233] text-[#94A3B8] hover:text-[#E8EDF5] transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Sheet Viewport */}
      <div className="flex-1 overflow-auto flex items-center justify-center p-5 cursor-crosshair">
        <div
          ref={sheetRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
          className="relative w-full max-w-[980px] aspect-[1000/660] bg-[#0B1220] border border-[#24324B] transition-transform duration-150 select-none"
          data-testid="blueprint-sheet"
        >
          {spec.uploadedImageUrl ? (
            <>
              <img
                ref={imgRef}
                src={spec.uploadedImageUrl}
                alt={`Uploaded 2D engineering blueprint for ${spec.partName}`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain bg-[#0B1220] pointer-events-none"
              />
              {showViewCrops &&
                spec.detectedViewRegions &&
                spec.detectedViewRegions.length > 0 && (
                  <div
                    data-testid="detected-view-crops-overlay"
                    className="absolute inset-0 pointer-events-none"
                  >
                    {spec.detectedViewRegions.map((region) => (
                      <div
                        key={region.id}
                        style={{
                          left: `${region.bboxNorm[0] * 100}%`,
                          top: `${region.bboxNorm[1] * 100}%`,
                          width: `${region.bboxNorm[2] * 100}%`,
                          height: `${region.bboxNorm[3] * 100}%`,
                        }}
                        className="absolute border border-dashed border-emerald-400/75 bg-emerald-400/[0.04]"
                      >
                        <span className="inline-block px-1.5 py-0.5 bg-[#090D16]/90 border-r border-b border-emerald-500/50 text-[9px] font-mono text-emerald-300">
                          {region.label} ({region.inkCoveragePct}%)
                        </span>
                      </div>
                    ))}
                  </div>
                )}
            </>
          ) : (
            <svg
              ref={svgRef}
              viewBox="0 0 1000 660"
              className="w-full h-full select-none pointer-events-none"
              role="img"
              aria-label={`2D orthographic engineering drawing of ${spec.partName}`}
            >
              <defs>
                <pattern
                  id="bp-grid"
                  width="20"
                  height="20"
                  patternUnits="userSpaceOnUse"
                >
                  <path
                    d="M 20 0 L 0 0 0 20"
                    fill="none"
                    stroke="#152238"
                    strokeWidth="0.6"
                  />
                </pattern>
                <pattern
                  id="section-hatch"
                  width="8"
                  height="8"
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(45)"
                >
                  <line
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="8"
                    stroke="#38BDF8"
                    strokeOpacity="0.45"
                    strokeWidth="1"
                  />
                </pattern>
              </defs>

              {/* Drafting sheet background & ISO border */}
              <rect width="1000" height="660" fill="url(#bp-grid)" />
              <rect
                x="14"
                y="14"
                width="972"
                height="632"
                fill="none"
                stroke="#33486B"
                strokeWidth="1.5"
              />
              <rect
                x="20"
                y="20"
                width="960"
                height="620"
                fill="none"
                stroke="#22324D"
                strokeWidth="0.8"
              />

              {isCustomProjectedSheet ? (
                <>
                  {/* LIVE OPENCASCADE 8.0 2-VIEW ORTHOGRAPHIC PROJECTION FOR ARBITRARY B-REP PARTS */}
                  <text
                    x="265"
                    y="54"
                    textAnchor="middle"
                    fill="#94A3B8"
                    fontSize="11"
                    fontFamily="JetBrains Mono, monospace"
                    letterSpacing="1.2"
                  >
                    FRONT ELEVATION — XY (OCCT 8.0 LIVE HLR)
                  </text>
                  <text
                    x="695"
                    y="54"
                    textAnchor="middle"
                    fill="#94A3B8"
                    fontSize="11"
                    fontFamily="JetBrains Mono, monospace"
                    letterSpacing="1.2"
                  >
                    AXIAL / SIDE ELEVATION — ZY (SCALE TO FIT)
                  </text>

                  {occtOrthoProjection ? (
                    <>
                      {/* Centerlines */}
                      <line
                        x1={occtOrthoProjection.leftCx - occtOrthoProjection.halfWFront - 28}
                        y1={occtOrthoProjection.leftCy}
                        x2={occtOrthoProjection.leftCx + occtOrthoProjection.halfWFront + 28}
                        y2={occtOrthoProjection.leftCy}
                        stroke="#38BDF8"
                        strokeOpacity="0.45"
                        strokeDasharray="12 4 3 4"
                        strokeWidth="0.9"
                      />
                      <line
                        x1={occtOrthoProjection.leftCx}
                        y1={occtOrthoProjection.leftCy - occtOrthoProjection.halfHFront - 28}
                        x2={occtOrthoProjection.leftCx}
                        y2={occtOrthoProjection.leftCy + occtOrthoProjection.halfHFront + 28}
                        stroke="#38BDF8"
                        strokeOpacity="0.45"
                        strokeDasharray="12 4 3 4"
                        strokeWidth="0.9"
                      />
                      <line
                        x1={occtOrthoProjection.rightCx - occtOrthoProjection.halfWSide - 30}
                        y1={occtOrthoProjection.rightCy}
                        x2={occtOrthoProjection.rightCx + occtOrthoProjection.halfWSide + 30}
                        y2={occtOrthoProjection.rightCy}
                        stroke="#38BDF8"
                        strokeOpacity="0.45"
                        strokeDasharray="12 4 3 4"
                        strokeWidth="0.9"
                      />

                      {/* Projected OpenCASCADE 8.0 B-Rep analytical edge curves */}
                      <path
                        d={occtOrthoProjection.frontD}
                        fill="none"
                        stroke="#E2E8F0"
                        strokeWidth="1.25"
                        strokeLinecap="round"
                        data-testid="occt-blueprint-front-hlr"
                      />
                      <path
                        d={occtOrthoProjection.sideD}
                        fill="none"
                        stroke="#E2E8F0"
                        strokeWidth="1.25"
                        strokeLinecap="round"
                        data-testid="occt-blueprint-side-hlr"
                      />

                      {/* Auto-Dimension Envelope Callout: Front Width ΔX */}
                      <g stroke="#22D3EE" strokeWidth="0.9">
                        <line
                          x1={occtOrthoProjection.leftCx - occtOrthoProjection.halfWFront}
                          y1={occtOrthoProjection.leftCy - occtOrthoProjection.halfHFront - 8}
                          x2={occtOrthoProjection.leftCx - occtOrthoProjection.halfWFront}
                          y2={occtOrthoProjection.leftCy - occtOrthoProjection.halfHFront - 34}
                        />
                        <line
                          x1={occtOrthoProjection.leftCx + occtOrthoProjection.halfWFront}
                          y1={occtOrthoProjection.leftCy - occtOrthoProjection.halfHFront - 8}
                          x2={occtOrthoProjection.leftCx + occtOrthoProjection.halfWFront}
                          y2={occtOrthoProjection.leftCy - occtOrthoProjection.halfHFront - 34}
                        />
                        <line
                          x1={occtOrthoProjection.leftCx - occtOrthoProjection.halfWFront}
                          y1={occtOrthoProjection.leftCy - occtOrthoProjection.halfHFront - 26}
                          x2={occtOrthoProjection.leftCx + occtOrthoProjection.halfWFront}
                          y2={occtOrthoProjection.leftCy - occtOrthoProjection.halfHFront - 26}
                        />
                      </g>
                      <text
                        x={occtOrthoProjection.leftCx}
                        y={occtOrthoProjection.leftCy - occtOrthoProjection.halfHFront - 32}
                        textAnchor="middle"
                        fill="#22D3EE"
                        fontSize="11.5"
                        fontFamily="JetBrains Mono, monospace"
                        fontWeight="600"
                      >
                        ⌀ / ΔX = {occtOrthoProjection.spanX.toFixed(1)} mm
                      </text>

                      {/* Auto-Dimension Envelope Callout: Axial Length ΔZ */}
                      <g stroke="#F59E0B" strokeWidth="0.9">
                        <line
                          x1={occtOrthoProjection.rightCx - occtOrthoProjection.halfWSide}
                          y1={occtOrthoProjection.rightCy - occtOrthoProjection.halfHSide - 8}
                          x2={occtOrthoProjection.rightCx - occtOrthoProjection.halfWSide}
                          y2={occtOrthoProjection.rightCy - occtOrthoProjection.halfHSide - 34}
                        />
                        <line
                          x1={occtOrthoProjection.rightCx + occtOrthoProjection.halfWSide}
                          y1={occtOrthoProjection.rightCy - occtOrthoProjection.halfHSide - 8}
                          x2={occtOrthoProjection.rightCx + occtOrthoProjection.halfWSide}
                          y2={occtOrthoProjection.rightCy - occtOrthoProjection.halfHSide - 34}
                        />
                        <line
                          x1={occtOrthoProjection.rightCx - occtOrthoProjection.halfWSide}
                          y1={occtOrthoProjection.rightCy - occtOrthoProjection.halfHSide - 26}
                          x2={occtOrthoProjection.rightCx + occtOrthoProjection.halfWSide}
                          y2={occtOrthoProjection.rightCy - occtOrthoProjection.halfHSide - 26}
                        />
                      </g>
                      <text
                        x={occtOrthoProjection.rightCx}
                        y={occtOrthoProjection.rightCy - occtOrthoProjection.halfHSide - 32}
                        textAnchor="middle"
                        fill="#F59E0B"
                        fontSize="11.5"
                        fontFamily="JetBrains Mono, monospace"
                        fontWeight="600"
                      >
                        L (ΔZ) = {occtOrthoProjection.spanZ.toFixed(1)} mm
                      </text>

                      {/* OCCT Audit Strip Bottom Left */}
                      <g transform="translate(36, 565)">
                        <rect x="0" y="0" width="540" height="58" fill="#0D1422" stroke="#25344E" strokeWidth="1" />
                        <text x="12" y="22" fill="#22D3EE" fontSize="10.5" fontFamily="JetBrains Mono" fontWeight="600">
                          OPENCASCADE 8.0 ANALYTICAL B-REP · {occtState?.audit?.faceCount ?? 0} FACES · {occtState?.audit?.isValid ? 'WATERTIGHT VALID' : 'CHECKING'}
                        </text>
                        <text x="12" y="42" fill="#CBD5E1" fontSize="10" fontFamily="JetBrains Mono">
                          ENVELOPE: {occtOrthoProjection.spanX.toFixed(1)} × {occtOrthoProjection.spanY.toFixed(1)} × {occtOrthoProjection.spanZ.toFixed(1)} mm · VOL {occtState?.audit?.volumeCm3?.toFixed(2) ?? '—'} cm³ · MASS {occtState?.audit?.massGrams?.toFixed(1) ?? '—'} g
                        </text>
                      </g>
                    </>
                  ) : (
                    <g>
                      <rect x="260" y="255" width="480" height="84" rx="6" fill="#0D1422" stroke="#263858" strokeWidth="1.2" />
                      <text x="500" y="292" textAnchor="middle" fill="#22D3EE" fontSize="13" fontFamily="JetBrains Mono" fontWeight="600">
                        PROJECTING LIVE OPENCASCADE 8.0 B-REP HLR...
                      </text>
                      <text x="500" y="316" textAnchor="middle" fill="#94A3B8" fontSize="11" fontFamily="JetBrains Mono">
                        Compiling {spec.partNumber} ({spec.cadProgram?.base.kind ?? 'custom'} · {spec.cadProgram?.operations.length ?? 0} Boolean ops)
                      </text>
                    </g>
                  )}
                </>
              ) : (
                <>
              {/* ================= FRONT ELEVATION (LEFT) ================= */}
              <text
                x={frontCx}
                y="54"
                textAnchor="middle"
                fill="#94A3B8"
                fontSize="11"
                fontFamily="JetBrains Mono, monospace"
                letterSpacing="1.2"
              >
                FRONT ELEVATION (VIEW A)
              </text>

              {/* Centerlines */}
              <line
                x1={frontCx - rFlange - 26}
                y1={frontCy}
                x2={frontCx + rFlange + 26}
                y2={frontCy}
                stroke="#38BDF8"
                strokeOpacity="0.45"
                strokeDasharray="12 4 3 4"
                strokeWidth="0.9"
              />
              <line
                x1={frontCx}
                y1={frontCy - rFlange - 26}
                x2={frontCx}
                y2={frontCy + rFlange + 26}
                stroke="#38BDF8"
                strokeOpacity="0.45"
                strokeDasharray="12 4 3 4"
                strokeWidth="0.9"
              />

              {/* Section A-A cutting plane line */}
              <line
                x1={frontCx}
                y1={frontCy - rFlange - 34}
                x2={frontCx}
                y2={frontCy + rFlange + 34}
                stroke="#F59E0B"
                strokeDasharray="16 5 4 5"
                strokeWidth="1.4"
              />
              <text
                x={frontCx + 8}
                y={frontCy - rFlange - 26}
                fill="#F59E0B"
                fontSize="12"
                fontFamily="JetBrains Mono, monospace"
                fontWeight="600"
              >
                A
              </text>
              <text
                x={frontCx + 8}
                y={frontCy + rFlange + 34}
                fill="#F59E0B"
                fontSize="12"
                fontFamily="JetBrains Mono, monospace"
                fontWeight="600"
              >
                A
              </text>

              {/* Concentric circles */}
              <circle
                cx={frontCx}
                cy={frontCy}
                r={rFlange}
                fill="none"
                stroke="#E2E8F0"
                strokeWidth="1.6"
              />
              <circle
                cx={frontCx}
                cy={frontCy}
                r={boltPcdR}
                fill="none"
                stroke="#38BDF8"
                strokeOpacity="0.55"
                strokeDasharray="6 4"
                strokeWidth="0.9"
              />
              <circle
                cx={frontCx}
                cy={frontCy}
                r={rShroudO}
                fill="none"
                stroke="#E2E8F0"
                strokeWidth="1.5"
              />
              <circle
                cx={frontCx}
                cy={frontCy}
                r={rShroudI}
                fill="none"
                stroke="#CBD5E1"
                strokeWidth="1.2"
              />
              <circle
                cx={frontCx}
                cy={frontCy}
                r={rHubO}
                fill="none"
                stroke="#E2E8F0"
                strokeWidth="1.4"
              />
              <circle
                cx={frontCx}
                cy={frontCy}
                r={rHubI}
                fill="none"
                stroke="#CBD5E1"
                strokeWidth="1.2"
              />

              {/* Datum C Keyway notch at 0 deg (+X) */}
              <rect
                x={frontCx + rFlange - 7}
                y={frontCy - 4}
                width="9"
                height="8"
                fill="#0B1220"
                stroke="#F59E0B"
                strokeWidth="1.2"
              />
              <g transform={`translate(${frontCx + rFlange + 18}, ${frontCy - 12})`}>
                <rect x="0" y="0" width="22" height="22" fill="#0B1220" stroke="#F59E0B" strokeWidth="1.2" />
                <text x="11" y="15" textAnchor="middle" fill="#F59E0B" fontSize="11" fontFamily="JetBrains Mono">
                  C
                </text>
              </g>

              {/* Radial/Helical swirl vanes projected onto Front View */}
              {Array.from({ length: vanes }).map((_, i) => {
                const a0 = (i / vanes) * Math.PI * 2;
                const twist = (f.vane_exit_angle * Math.PI) / 180 * 0.28;
                const x1 = frontCx + Math.cos(a0) * rHubO;
                const y1 = frontCy + Math.sin(a0) * rHubO;
                const x2 = frontCx + Math.cos(a0 + twist) * rShroudI;
                const y2 = frontCy + Math.sin(a0 + twist) * rShroudI;
                return (
                  <line
                    key={`vane-${i}`}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke="#93C5FD"
                    strokeWidth={Math.max(1.1, f.vane_thickness * 0.6)}
                  />
                );
              })}

              {/* Mounting flange bolt circle */}
              {Array.from({ length: bolts }).map((_, i) => {
                const a = (i / bolts) * Math.PI * 2 + Math.PI / bolts;
                const bx = frontCx + Math.cos(a) * boltPcdR;
                const by = frontCy + Math.sin(a) * boltPcdR;
                return (
                  <g key={`bolt-${i}`}>
                    <circle cx={bx} cy={by} r={5.2} fill="none" stroke="#E2E8F0" strokeWidth="1.2" />
                    <circle cx={bx} cy={by} r={8.2} fill="none" stroke="#94A3B8" strokeDasharray="2 2" strokeWidth="0.8" />
                  </g>
                );
              })}

              {/* ================= SECTION A-A (RIGHT) ================= */}
              <text
                x={secX0 + secLen / 2}
                y="54"
                textAnchor="middle"
                fill="#94A3B8"
                fontSize="11"
                fontFamily="JetBrains Mono, monospace"
                letterSpacing="1.2"
              >
                SECTION A-A (SCALE 1:1)
              </text>

              {/* Centerline B */}
              <line
                x1={secX0 - 30}
                y1={secCy}
                x2={secX0 + secLen + 36}
                y2={secCy}
                stroke="#38BDF8"
                strokeOpacity="0.5"
                strokeDasharray="12 4 3 4"
                strokeWidth="0.9"
              />

              {/* Top & Bottom Flange + Shroud wall (hatched solid metal) */}
              <path
                d={`M ${secX0} ${secCy - rFlange}
                    L ${secX0 + flangeT} ${secCy - rFlange}
                    L ${secX0 + flangeT} ${secCy - rShroudO}
                    L ${secX0 + secLen} ${secCy - rShroudO}
                    L ${secX0 + secLen} ${secCy - rShroudI}
                    L ${secX0} ${secCy - rShroudI} Z`}
                fill="url(#section-hatch)"
                stroke="#E2E8F0"
                strokeWidth="1.5"
              />
              <path
                d={`M ${secX0} ${secCy + rFlange}
                    L ${secX0 + flangeT} ${secCy + rFlange}
                    L ${secX0 + flangeT} ${secCy + rShroudO}
                    L ${secX0 + secLen} ${secCy + rShroudO}
                    L ${secX0 + secLen} ${secCy + rShroudI}
                    L ${secX0} ${secCy + rShroudI} Z`}
                fill="url(#section-hatch)"
                stroke="#E2E8F0"
                strokeWidth="1.5"
              />

              {/* Hub solid walls top & bottom of pilot bore */}
              <rect
                x={secX0}
                y={secCy - rHubO}
                width={secLen}
                height={Math.max(4, rHubO - rHubI)}
                fill="url(#section-hatch)"
                stroke="#E2E8F0"
                strokeWidth="1.4"
              />
              <rect
                x={secX0}
                y={secCy + rHubI}
                width={secLen}
                height={Math.max(4, rHubO - rHubI)}
                fill="url(#section-hatch)"
                stroke="#E2E8F0"
                strokeWidth="1.4"
              />

              {/* Internal helical vane profile inside annular passage */}
              <path
                d={`M ${secX0 + flangeT * 0.7} ${secCy - rHubO}
                    Q ${secX0 + secLen * 0.55} ${secCy - (rHubO + rShroudI) * 0.48}
                      ${secX0 + secLen - 6} ${secCy - rShroudI}`}
                fill="none"
                stroke="#38BDF8"
                strokeWidth="1.6"
              />
              <path
                d={`M ${secX0 + flangeT * 0.7} ${secCy + rHubO}
                    Q ${secX0 + secLen * 0.55} ${secCy + (rHubO + rShroudI) * 0.48}
                      ${secX0 + secLen - 6} ${secCy + rShroudI}`}
                fill="none"
                stroke="#38BDF8"
                strokeWidth="1.6"
              />

              {/* Datum A & B flags */}
              <g transform={`translate(${secX0 - 26}, ${secCy - rFlange - 24})`}>
                <rect x="0" y="0" width="22" height="22" fill="#0B1220" stroke="#F59E0B" strokeWidth="1.2" />
                <text x="11" y="15" textAnchor="middle" fill="#F59E0B" fontSize="11" fontFamily="JetBrains Mono">
                  A
                </text>
              </g>
              <g transform={`translate(${secX0 + secLen + 14}, ${secCy - 11})`}>
                <rect x="0" y="0" width="22" height="22" fill="#0B1220" stroke="#F59E0B" strokeWidth="1.2" />
                <text x="11" y="15" textAnchor="middle" fill="#F59E0B" fontSize="11" fontFamily="JetBrains Mono">
                  B
                </text>
              </g>

              {/* ================= DETAIL B CALLOUT (TOP RIGHT) ================= */}
              <g transform="translate(760, 74)">
                <rect x="0" y="0" width="198" height="175" fill="#0E1729" stroke="#2C3E5E" strokeWidth="1" />
                <text x="10" y="18" fill="#94A3B8" fontSize="10" fontFamily="JetBrains Mono">
                  DETAIL B — VANE PROFILE (2:1)
                </text>
                <path
                  d="M 28 145 C 58 110, 110 85, 165 48 L 176 58 C 122 96, 72 122, 42 155 Z"
                  fill="url(#section-hatch)"
                  stroke="#E2E8F0"
                  strokeWidth="1.4"
                />
                <line x1="115" y1="90" x2="175" y2="90" stroke="#38BDF8" strokeDasharray="3 3" strokeWidth="0.9" />
                <text x="128" y="84" fill="#F59E0B" fontSize="11" fontFamily="JetBrains Mono">
                  α = {f.vane_exit_angle.toFixed(1)}°
                </text>
                <text x="26" y="64" fill="#CBD5E1" fontSize="10" fontFamily="JetBrains Mono">
                  t = {f.vane_thickness.toFixed(2)} mm
                </text>
              </g>
                </>
              )}

              {/* ================= ENGINEERING TITLE BLOCK (BOTTOM RIGHT) ================= */}
              <g transform="translate(610, 520)">
                <rect x="0" y="0" width="366" height="116" fill="#0D1422" stroke="#33486B" strokeWidth="1.2" />
                <line x1="0" y1="34" x2="366" y2="34" stroke="#25344E" strokeWidth="1" />
                <line x1="0" y1="74" x2="366" y2="74" stroke="#25344E" strokeWidth="1" />
                <line x1="220" y1="34" x2="220" y2="116" stroke="#25344E" strokeWidth="1" />

                <text x="10" y="21" fill="#E8EDF5" fontSize="12" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
                  {spec.partName}
                </text>
                <text x="10" y="52" fill="#94A3B8" fontSize="9.5" fontFamily="JetBrains Mono">
                  DWG NO: {spec.partNumber}
                </text>
                <text x="10" y="66" fill="#94A3B8" fontSize="9.5" fontFamily="JetBrains Mono">
                  MATL: {spec.material}
                </text>
                <text x="10" y="92" fill="#38BDF8" fontSize="9.5" fontFamily="JetBrains Mono">
                  OP: {spec.operatingConditions.fluidMedium}
                </text>
                <text x="10" y="106" fill="#94A3B8" fontSize="9.5" fontFamily="JetBrains Mono">
                  T={spec.operatingConditions.inletTempK}K · P={spec.operatingConditions.designPressureBar} BAR
                </text>

                {/* Projection angle symbol */}
                <text x="232" y="52" fill="#94A3B8" fontSize="9" fontFamily="JetBrains Mono">
                  {spec.projectionAngle === 'THIRD_ANGLE' ? '3RD ANGLE' : '1ST ANGLE'}
                </text>
                <polygon
                  points={
                    spec.projectionAngle === 'THIRD_ANGLE'
                      ? '235,64 265,58 265,70 235,64'
                      : '295,64 265,58 265,70 295,64'
                  }
                  fill="none"
                  stroke="#CBD5E1"
                  strokeWidth="1"
                />
                <circle cx="315" cy="64" r="6" fill="none" stroke="#CBD5E1" strokeWidth="1" />
                <circle cx="315" cy="64" r="2.5" fill="none" stroke="#CBD5E1" strokeWidth="1" />

                <text x="232" y="93" fill="#94A3B8" fontSize="9" fontFamily="JetBrains Mono">
                  REV: {spec.revision} · {spec.draftingStandard.split('_')[0]}
                </text>
                <text x="232" y="107" fill="#94A3B8" fontSize="9" fontFamily="JetBrains Mono">
                  Ra {spec.operatingConditions.surfaceRoughnessUm} um · {spec.operatingConditions.massFlowKgS} kg/s
                </text>
              </g>
            </svg>
          )}

          {/* Interactive GD&T Callout Bounding Boxes Overlay (hidden on custom_program sheets whose feature boxes are not pixel-calibrated) */}
          {!isCustomProjectedSheet && spec.partFamily !== 'custom_program' && spec.features.map((feat) => {
            const [x, y, w, h] = feat.bboxNorm;
            const isSelected = selectedFeatureId === feat.id;
            const isAmbiguous = feat.status === 'AMBIGUOUS' || feat.status === 'CONFLICTING';
            const isResolved = feat.status === 'RESOLVED';
            const isPaperDrawing = Boolean(spec.uploadedImageUrl);

            const borderClass = isPaperDrawing
              ? isAmbiguous
                ? isSelected
                  ? 'border-amber-500 bg-amber-400/20 shadow-[0_0_0_1px_rgba(245,158,11,0.5)]'
                  : 'border-amber-500/80 bg-amber-400/10 hover:bg-amber-400/20'
                : isSelected
                  ? 'border-cyan-600 bg-cyan-500/15 shadow-[0_0_0_1px_rgba(8,145,178,0.65)]'
                  : 'border-cyan-600/55 bg-cyan-500/[0.04] hover:border-cyan-600 hover:bg-cyan-500/10'
              : isAmbiguous
                ? isSelected
                  ? 'border-amber-400 bg-amber-500/20'
                  : 'border-amber-400/80 bg-amber-500/10 hover:bg-amber-500/20'
                : isResolved
                  ? isSelected
                    ? 'border-emerald-400 bg-emerald-500/20'
                    : 'border-emerald-500/60 bg-emerald-500/10 hover:bg-emerald-500/15'
                  : isSelected
                    ? 'border-cyan-400 bg-cyan-500/20'
                    : 'border-cyan-500/45 bg-cyan-500/5 hover:bg-cyan-500/15';

            const isDiameterKey =
              feat.key === 'shroud_od' ||
              feat.key === 'shroud_id' ||
              feat.key === 'hub_od' ||
              feat.key === 'hub_bore' ||
              feat.key === 'flange_od';
            const labelText =
              feat.unit === 'count'
                ? `${feat.nominal}x`
                : feat.unit === 'deg'
                  ? `${feat.nominal.toFixed(1)}°`
                  : isDiameterKey
                    ? `⌀${feat.nominal.toFixed(1)}`
                    : feat.key === 'vane_thickness'
                      ? `t=${feat.nominal.toFixed(1)}`
                      : `L=${feat.nominal.toFixed(1)}`;

            return (
              <button
                key={feat.id}
                type="button"
                onClick={() => onSelectFeature(feat)}
                aria-label={`Inspect ${feat.label} (${feat.id}): ${feat.nominal} ${feat.unit}, status ${feat.status}`}
                style={{
                  left: `${x * 100}%`,
                  top: `${y * 100}%`,
                  width: `${w * 100}%`,
                  height: `${h * 100}%`,
                }}
                className={`absolute border transition-colors text-left ${
                  isPaperDrawing ? 'p-0.5 flex items-start justify-start' : 'px-1.5 py-0.5 flex flex-col justify-between'
                } focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                  cropMode ? 'pointer-events-none opacity-65' : ''
                } ${borderClass}`}
              >
                {isPaperDrawing ? (
                  <span
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs text-[9px] font-mono leading-none tabular-nums shadow-sm ${
                      isAmbiguous
                        ? 'bg-amber-950/95 text-amber-200 border border-amber-500/70'
                        : isSelected
                          ? 'bg-[#08101D]/95 text-cyan-200 border border-cyan-400'
                          : 'bg-[#0B1220]/90 text-[#E8EDF5] border border-cyan-600/60'
                    }`}
                  >
                    <span className={isAmbiguous ? 'text-amber-300 font-semibold' : 'text-cyan-300 font-semibold'}>
                      {feat.id}
                    </span>
                    <span>{labelText}</span>
                  </span>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-1 text-[10px] font-mono leading-tight">
                      <span
                        className={
                          isAmbiguous
                            ? 'text-amber-300 font-semibold'
                            : isResolved
                              ? 'text-emerald-300 font-semibold'
                              : 'text-cyan-300 font-semibold'
                        }
                      >
                        {feat.id}
                      </span>
                      <span className="text-[#E8EDF5] font-mono tabular-nums truncate">
                        {labelText}
                      </span>
                    </div>
                    <div className="text-[9px] font-mono text-[#CBD5E1] truncate">
                      {isAmbiguous ? 'REVIEW REQUIRED' : feat.label}
                    </div>
                  </>
                )}
              </button>
            );
          })}

          {/* Interactive Marquee ROI Selection Rectangle */}
          {cropRect && (
            <div
              style={{
                left: `${cropRect.x * 100}%`,
                top: `${cropRect.y * 100}%`,
                width: `${cropRect.w * 100}%`,
                height: `${cropRect.h * 100}%`,
              }}
              className="pointer-events-none absolute border-2 border-dashed border-cyan-400 bg-cyan-400/15"
            />
          )}
        </div>
      </div>

      {/* High-DPI Crop-to-Inspect Vision Result / Status Overlay */}
      {(cropLoading || cropResult || cropError) && (
        <div className="absolute bottom-4 left-4 z-20 w-[330px] rounded-md bg-[#0E1524] border border-[#283956] p-3 shadow-lg space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#E8EDF5] flex items-center gap-1.5">
              {cropLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
              ) : (
                <ScanSearch className="w-3.5 h-3.5 text-cyan-400" />
              )}
              <span>High-DPI Crop Inspection</span>
            </span>
            <button
              type="button"
              aria-label="Close crop inspection result"
              onClick={() => {
                setCropResult(null);
                setCropError(null);
                setCropRect(null);
              }}
              className="p-0.5 text-[#8E9BB0] hover:text-[#E8EDF5]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {cropLoading && (
            <p className="text-[11px] text-[#94A3B8]">
              Running coarse-to-fine vision OCR &amp; GD&amp;T parse on selected ROI...
            </p>
          )}

          {cropError && (
            <p className="text-[11px] text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1.5">
              {cropError}
            </p>
          )}

          {cropResult && !cropLoading && (
            <div className="space-y-1.5 font-mono text-[11px] tabular-nums">
              {cropResult.calloutText && (
                <div className="text-cyan-300 font-semibold break-words">
                  {cropResult.calloutText}
                </div>
              )}
              <div className="grid grid-cols-2 gap-1 text-[#CBD5E1]">
                <span className="text-[#8E9BB0]">Nominal:</span>
                <span className="text-right">
                  {cropResult.nominalValue ?? '—'} {cropResult.unit ?? ''}
                </span>
                <span className="text-[#8E9BB0]">Tolerance:</span>
                <span className="text-right">
                  +{cropResult.tolPlus ?? 0} / {cropResult.tolMinus ?? 0}
                </span>
                <span className="text-[#8E9BB0]">GD&amp;T / Datums:</span>
                <span className="text-right">
                  {cropResult.gdtSymbol || 'None'} {cropResult.datums?.join('|') || ''}
                </span>
                <span className="text-[#8E9BB0]">Confidence:</span>
                <span className="text-right text-emerald-400">
                  {cropResult.confidence !== undefined
                    ? `${Math.round(cropResult.confidence * 100)}%`
                    : '—'}
                </span>
              </div>
              {cropResult.notes && (
                <p className="font-sans text-[11px] text-[#94A3B8] pt-1 border-t border-[#1E2636]">
                  {cropResult.notes}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
