import { useMemo, useState } from 'react';
import { Compass, Loader2, Play } from 'lucide-react';
import { solveTangentLinkProfile } from '../engine/sketchConstraintSolver';

interface ConstraintSketchLabProps {
  loading: boolean;
  onExtrudePrompt: (prompt: string) => void;
}

interface SketchPreset {
  id: string;
  label: string;
  hub1Od: number;
  hub2Od: number;
  centerDist: number;
  bore1: number;
  bore2: number;
  thickness: number;
}

const SKETCH_PRESETS: SketchPreset[] = [
  { id: 'crank', label: 'Crank Arm', hub1Od: 42, hub2Od: 24, centerDist: 75, bore1: 20, bore2: 10, thickness: 12 },
  { id: 'servo', label: 'Servo Horn', hub1Od: 28, hub2Od: 14, centerDist: 48, bore1: 10, bore2: 5, thickness: 6 },
  { id: 'tensioner', label: 'Belt Tensioner', hub1Od: 50, hub2Od: 32, centerDist: 95, bore1: 24, bore2: 16, thickness: 14 },
  { id: 'sym_link', label: 'Symmetric Link', hub1Od: 34, hub2Od: 34, centerDist: 80, bore1: 16, bore2: 16, thickness: 10 },
];

export function ConstraintSketchLab({ loading, onExtrudePrompt }: ConstraintSketchLabProps) {
  const [hub1Od, setHub1Od] = useState(42);
  const [hub2Od, setHub2Od] = useState(24);
  const [centerDist, setCenterDist] = useState(75);
  const [bore1, setBore1] = useState(20);
  const [bore2, setBore2] = useState(10);
  const [thickness, setThickness] = useState(12);

  const solved = useMemo(() => {
    try {
      const safeCd = Math.max(Math.abs(hub1Od - hub2Od) / 2 + 6, centerDist);
      return { ok: true as const, data: solveTangentLinkProfile(hub1Od / 2, hub2Od / 2, safeCd) };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : 'Sketch constraints conflicting.',
      };
    }
  }, [hub1Od, hub2Od, centerDist]);

  const applyPreset = (p: SketchPreset) => {
    setHub1Od(p.hub1Od);
    setHub2Od(p.hub2Od);
    setCenterDist(p.centerDist);
    setBore1(p.bore1);
    setBore2(p.bore2);
    setThickness(p.thickness);
  };

  const handleExtrude = () => {
    const prompt = `Create a tangent crank arm with ${hub1Od} mm drive hub and ${hub2Od} mm end hub, ${centerDist} mm center-to-center, ${thickness} mm thick, with ${bore1} mm and ${bore2} mm bores`;
    onExtrudePrompt(prompt);
  };

  // Compute crisp SVG viewport framing around the solved C1-tangent contour
  const svgContent = useMemo(() => {
    if (!solved.ok) return null;
    const d = solved.data;
    const minX = -d.r1 - 12;
    const maxX = d.c2[0] + d.r2 + 12;
    const maxR = Math.max(d.r1, d.r2) + 14;
    const vbW = maxX - minX;
    const vbH = maxR * 2;
    // Flip Y for SVG (+Y up in engineering CAD)
    const pt = (p: [number, number]) => `${p[0].toFixed(2)},${(-p[1]).toFixed(2)}`;
    const largeArc1 = d.r1 >= d.r2 ? 1 : 0;
    const largeArc2 = d.r2 > d.r1 ? 1 : 0;

    // Exact SVG outer C1 tangent loop path:
    // topA -> topB -> arc around c2 (clockwise in SVG Y-down => sweep=1) to botB -> botA -> arc around c1 (sweep=1) to topA
    const outerPath = [
      `M ${pt(d.topA)}`,
      `L ${pt(d.topB)}`,
      `A ${d.r2} ${d.r2} 0 ${largeArc2} 1 ${pt(d.botB)}`,
      `L ${pt(d.botA)}`,
      `A ${d.r1} ${d.r1} 0 ${largeArc1} 1 ${pt(d.topA)}`,
      'Z',
    ].join(' ');

    return { viewBox: `${minX.toFixed(1)} ${(-maxR).toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}`, outerPath, d };
  }, [solved]);

  return (
    <div className="space-y-2.5" data-testid="constraint-sketch-lab">
      <div className="grid grid-cols-2 gap-1">
        {SKETCH_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            data-testid={`sketch-preset-${p.id}`}
            onClick={() => applyPreset(p)}
            className="py-1 px-2 rounded bg-[#0C101A] hover:bg-[#131B2B] border border-[#1E2636] text-[10px] font-mono text-[#CBD5E1] transition-colors text-left"
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Live 2D Levenberg-Marquardt Solved SVG Sketch Canvas */}
      <div className="rounded-md bg-[#070B12] border border-[#1E2636] p-2 space-y-1.5">
        <div className="flex items-center justify-between text-[9.5px] font-mono">
          <span className="text-cyan-300 inline-flex items-center gap-1 font-semibold">
            <Compass className="w-3 h-3" />
            <span>2D LM Solver</span>
          </span>
          {solved.ok ? (
            <span className="text-emerald-400 font-semibold" data-testid="sketch-dof-badge">
              {solved.data.solveReport.status} · DOF={solved.data.solveReport.degreesOfFreedom}
            </span>
          ) : (
            <span className="text-rose-400 font-semibold">CONFLICTING</span>
          )}
        </div>

        {svgContent ? (
          <svg
            viewBox={svgContent.viewBox}
            className="w-full h-36 rounded bg-[#0A101B] border border-[#162033]"
            role="img"
            aria-label="Solved 2D geometric constraint sketch preview"
          >
            {/* Centerline axis */}
            <line
              x1={-svgContent.d.r1 - 6}
              y1={0}
              x2={svgContent.d.c2[0] + svgContent.d.r2 + 6}
              y2={0}
              stroke="#334155"
              strokeWidth={0.6}
              strokeDasharray="3 2"
            />
            {/* Solved C1 External Tangent Profile */}
            <path
              d={svgContent.outerPath}
              fill="rgba(34, 211, 238, 0.14)"
              stroke="#22D3EE"
              strokeWidth={1.1}
            />
            {/* Bores */}
            <circle cx={0} cy={0} r={Math.min(bore1 / 2, svgContent.d.r1 - 1)} fill="#070B12" stroke="#34D399" strokeWidth={0.9} />
            <circle cx={svgContent.d.c2[0]} cy={0} r={Math.min(bore2 / 2, svgContent.d.r2 - 1)} fill="#070B12" stroke="#34D399" strokeWidth={0.9} />
            {/* Radius-to-tangent perpendicularity construction lines */}
            <line x1={0} y1={0} x2={svgContent.d.topA[0]} y2={-svgContent.d.topA[1]} stroke="#F59E0B" strokeWidth={0.5} strokeDasharray="1.5 1.5" />
            <line x1={svgContent.d.c2[0]} y1={0} x2={svgContent.d.topB[0]} y2={-svgContent.d.topB[1]} stroke="#F59E0B" strokeWidth={0.5} strokeDasharray="1.5 1.5" />
            {/* Solved tangent contact points T1, T2, B1, B2 */}
            {[svgContent.d.topA, svgContent.d.topB, svgContent.d.botA, svgContent.d.botB].map((pt, i) => (
              <circle key={i} cx={pt[0]} cy={-pt[1]} r={1.6} fill="#F59E0B" />
            ))}
            {/* Center-to-center dimension label */}
            <line x1={0} y1={Math.max(svgContent.d.r1, svgContent.d.r2) + 5} x2={svgContent.d.c2[0]} y2={Math.max(svgContent.d.r1, svgContent.d.r2) + 5} stroke="#94A3B8" strokeWidth={0.6} />
            <text
              x={svgContent.d.c2[0] / 2}
              y={Math.max(svgContent.d.r1, svgContent.d.r2) + 10.5}
              textAnchor="middle"
              fill="#CBD5E1"
              fontSize={5.5}
              fontFamily="monospace"
            >
              C = {centerDist} mm · θ = {svgContent.d.tangentAngleDeg}°
            </text>
          </svg>
        ) : (
          <p className="text-[10px] font-mono text-rose-400 p-2">{solved.error}</p>
        )}

        {solved.ok && (
          <div className="grid grid-cols-3 gap-1 text-[9.5px] font-mono text-[#94A3B8] tabular-nums">
            <span>Rank {solved.data.solveReport.jacobianRank}/{solved.data.solveReport.unknownCount}</span>
            <span className="text-center">{solved.data.solveReport.iterations} LM iters</span>
            <span className="text-right text-emerald-400">
              err {solved.data.solveReport.maxResidualMm.toExponential(1)}
            </span>
          </div>
        )}
      </div>

      {/* Live Constrained Dimensions */}
      <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono">
        <label className="space-y-0.5">
          <span className="text-[#8E9BB0] block">Drive Hub OD (mm)</span>
          <input
            aria-label="Drive hub outer diameter"
            type="number"
            min={14}
            max={120}
            value={hub1Od}
            onChange={(e) => setHub1Od(Math.max(14, Number(e.target.value) || 40))}
            className="w-full rounded bg-[#0A0D14] border border-[#243047] px-2 py-1 text-[#E8EDF5] tabular-nums"
          />
        </label>
        <label className="space-y-0.5">
          <span className="text-[#8E9BB0] block">End Hub OD (mm)</span>
          <input
            aria-label="End hub outer diameter"
            type="number"
            min={10}
            max={100}
            value={hub2Od}
            onChange={(e) => setHub2Od(Math.max(10, Number(e.target.value) || 24))}
            className="w-full rounded bg-[#0A0D14] border border-[#243047] px-2 py-1 text-[#E8EDF5] tabular-nums"
          />
        </label>
        <label className="space-y-0.5">
          <span className="text-[#8E9BB0] block">Center Span (mm)</span>
          <input
            aria-label="Center to center distance"
            type="number"
            min={25}
            max={250}
            value={centerDist}
            onChange={(e) => setCenterDist(Math.max(25, Number(e.target.value) || 75))}
            className="w-full rounded bg-[#0A0D14] border border-[#243047] px-2 py-1 text-[#E8EDF5] tabular-nums"
          />
        </label>
        <label className="space-y-0.5">
          <span className="text-[#8E9BB0] block">Thickness Z (mm)</span>
          <input
            aria-label="Linkage thickness"
            type="number"
            min={3}
            max={50}
            value={thickness}
            onChange={(e) => setThickness(Math.max(3, Number(e.target.value) || 12))}
            className="w-full rounded bg-[#0A0D14] border border-[#243047] px-2 py-1 text-[#E8EDF5] tabular-nums"
          />
        </label>
        <label className="space-y-0.5">
          <span className="text-[#8E9BB0] block">Drive Bore (mm)</span>
          <input
            aria-label="Drive hub bore diameter"
            type="number"
            min={3}
            max={Math.max(4, hub1Od - 6)}
            value={bore1}
            onChange={(e) => setBore1(Math.max(3, Number(e.target.value) || 20))}
            className="w-full rounded bg-[#0A0D14] border border-[#243047] px-2 py-1 text-[#E8EDF5] tabular-nums"
          />
        </label>
        <label className="space-y-0.5">
          <span className="text-[#8E9BB0] block">End Bore (mm)</span>
          <input
            aria-label="End hub bore diameter"
            type="number"
            min={3}
            max={Math.max(4, hub2Od - 4)}
            value={bore2}
            onChange={(e) => setBore2(Math.max(3, Number(e.target.value) || 10))}
            className="w-full rounded bg-[#0A0D14] border border-[#243047] px-2 py-1 text-[#E8EDF5] tabular-nums"
          />
        </label>
      </div>

      <button
        type="button"
        data-testid="btn-extrude-sketch-occt"
        disabled={loading || !solved.ok}
        onClick={handleExtrude}
        className="w-full py-2 px-3 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-200 text-[11px] font-mono font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
      >
        {loading ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>Extruding in OCCT 8.0...</span>
          </>
        ) : (
          <>
            <Play className="w-3.5 h-3.5 shrink-0" />
            <span>Extrude Sketch to Live OCCT 8.0</span>
          </>
        )}
      </button>
    </div>
  );
}
