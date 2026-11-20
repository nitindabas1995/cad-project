import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Code2,
  Cpu,
  Crosshair,
  Download,
  FileJson,
  Layers,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { generateCadQueryScript, generateOcctAsciiStl } from '../engine/exporters';
import { buildParametricTriangleMesh } from '../engine/meshBuilder';
import type { OcctClientState } from '../engine/occtTypes';
import { computeStructuralThermalFea, type BuildAxis } from '../engine/structuralDfm';
import type {
  CadProgramIR,
  ExtractedBlueprintSpec,
  ToleranceEnvelope,
} from '../engine/types';
import {
  CadViewport3D,
  type FieldColormapMode,
  type PickedPartInfo,
  type ViewportDisplayMode,
} from './CadViewport3D';
import { GdtFeatureFrame } from './GdtFeatureFrame';

interface CadStageProps {
  spec: ExtractedBlueprintSpec;
  envelope: ToleranceEnvelope;
  fieldMode: FieldColormapMode;
  buildAxis: BuildAxis;
  occtState: OcctClientState;
  canUndoCadEdit: boolean;
  onChangeEnvelope: (env: ToleranceEnvelope) => void;
  onChangeFieldMode: (mode: FieldColormapMode) => void;
  onChangeBuildAxis: (axis: BuildAxis) => void;
  onUpdateFeature: (key: string, value: number) => void;
  onUpdateCadProgram: (program: CadProgramIR) => void;
  onApplyConversationalEdit: (nextSpec: ExtractedBlueprintSpec) => void;
  onUndoCadEdit: () => void;
  onJumpToBlueprintFeature: (featureId: string) => void;
  onDownloadRealStep: (target: 'solid' | 'fluid') => void;
  onProceedToMetrology: () => void;
}

export function CadStage({
  spec,
  envelope,
  fieldMode,
  buildAxis,
  occtState,
  canUndoCadEdit,
  onChangeEnvelope,
  onChangeFieldMode,
  onChangeBuildAxis,
  onUpdateFeature,
  onUpdateCadProgram,
  onApplyConversationalEdit,
  onUndoCadEdit,
  onJumpToBlueprintFeature,
  onDownloadRealStep,
  onProceedToMetrology,
}: CadStageProps) {
  const [displayMode, setDisplayMode] = useState<ViewportDisplayMode>('SHADED');
  const [showDatums, setShowDatums] = useState(true);
  const [sectionCut, setSectionCut] = useState(0);
  const [sectionAxis, setSectionAxis] = useState<'X' | 'Y' | 'Z'>('X');
  const [rightTab, setRightTab] = useState<'CADQUERY' | 'DATUMS' | 'IR' | 'JSON'>('CADQUERY');
  const [pickedPart, setPickedPart] = useState<PickedPartInfo | null>(null);
  const [irDraft, setIrDraft] = useState<string>(
    spec.cadProgram ? JSON.stringify(spec.cadProgram, null, 2) : '',
  );
  const [irError, setIrError] = useState<string | null>(null);
  const [copilotPrompt, setCopilotPrompt] = useState('');
  const [copilotLoading, setCopilotLoading] = useState(false);
  const [copilotStatus, setCopilotStatus] = useState<string | null>(null);
  const [copilotError, setCopilotError] = useState<string | null>(null);

  useEffect(() => {
    setIrDraft(spec.cadProgram ? JSON.stringify(spec.cadProgram, null, 2) : '');
    setIrError(null);
  }, [spec.id, spec.cadProgram]);

  async function handleRunCopilotEdit() {
    if (!copilotPrompt.trim() || copilotLoading) return;
    setCopilotLoading(true);
    setCopilotError(null);
    setCopilotStatus(null);
    try {
      const res = await fetch('/api/edit-cad', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec, instruction: copilotPrompt.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Conversational B-Rep edit failed.');
      }
      onApplyConversationalEdit(data.spec);
      setCopilotStatus(
        `${data.changeSummary} (${data.occtAudit?.faceCount ?? '?'} faces · ${data.occtAudit?.volumeCm3 ?? '?'} cm³)`,
      );
      setCopilotPrompt('');
    } catch (err) {
      setCopilotError(err instanceof Error ? err.message : 'B-Rep edit failed.');
    } finally {
      setCopilotLoading(false);
    }
  }

  const cadQueryCode = useMemo(
    () => generateCadQueryScript(spec, envelope),
    [spec, envelope],
  );
  const meshProps = useMemo(
    () => buildParametricTriangleMesh(spec, envelope).properties,
    [spec, envelope],
  );
  const fea = useMemo(
    () => computeStructuralThermalFea(spec, envelope),
    [spec, envelope],
  );

  const pickedFeature = pickedPart
    ? spec.features.find((f) => f.key === pickedPart.featureKey) ??
      spec.features.find((f) => f.semanticFaceTag === pickedPart.partTag) ??
      spec.features[0]
    : null;

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
      {/* LEFT RAIL: Parametric Feature Tree, Field Overlay & Tolerance Envelope */}
      <aside className="w-full lg:w-[310px] shrink-0 bg-[#111622] border-b lg:border-b-0 lg:border-r border-[#1E2636] flex flex-col overflow-y-auto divide-y divide-[#1E2636]">
        {/* Tolerance Envelope Switcher */}
        <section className="p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Tolerance Envelope
            </h2>
            <span className="text-[11px] font-mono text-cyan-400">
              {envelope}
            </span>
          </div>

          <div
            className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[#0A0D14] border border-[#1E2636]"
            role="group"
            aria-label="Tolerance condition envelope"
          >
            {(['NOMINAL', 'MMC', 'LMC'] as ToleranceEnvelope[]).map((env) => (
              <button
                key={env}
                type="button"
                onClick={() => onChangeEnvelope(env)}
                className={`py-1.5 text-[11px] font-mono font-medium rounded whitespace-nowrap transition-colors ${
                  envelope === env
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                    : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                }`}
              >
                {env}
              </button>
            ))}
          </div>
        </section>

        {/* Track C #4: 3D Physics & DFM Field Colormap Overlay */}
        <section className="p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              3D Physics / DFM Field
            </h2>
            <span className="text-[11px] font-mono text-cyan-400">
              {fieldMode}
            </span>
          </div>

          <div
            className="grid grid-cols-3 gap-1"
            role="group"
            aria-label="3D field colormap mode"
          >
            {(
              [
                { id: 'ALLOY', label: 'Alloy' },
                { id: 'STRESS', label: 'Stress' },
                { id: 'TEMP', label: 'Temp' },
                { id: 'PRESSURE', label: 'Pressure' },
                { id: 'OVERHANG', label: 'Overhang' },
              ] as { id: FieldColormapMode; label: string }[]
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                data-testid={`field-mode-${m.id.toLowerCase()}`}
                onClick={() => onChangeFieldMode(m.id)}
                className={`py-1.5 px-1.5 rounded text-[11px] font-mono whitespace-nowrap border transition-colors ${
                  fieldMode === m.id
                    ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300 font-semibold'
                    : 'bg-[#0A0D14] border-[#1E2636] text-[#94A3B8] hover:text-[#E8EDF5]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {fieldMode === 'OVERHANG' && (
            <div className="pt-1 space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[#8E9BB0]">LPBF Build Axis</span>
                <span className="font-mono text-amber-300">
                  {meshProps.overhangAreaPercent[buildAxis]}% &lt;45°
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
                    className={`py-1 text-[10px] font-mono rounded whitespace-nowrap transition-colors ${
                      buildAxis === ax.id
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                    }`}
                  >
                    {ax.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Inspection Aids: Datums & Section Plane */}
        <section className="p-4 space-y-3">
          <h2 className="text-xs font-semibold text-[#CBD5E1]">
            Section &amp; Datums
          </h2>

          <label className="flex items-center justify-between text-xs text-[#CBD5E1] cursor-pointer">
            <span>Show Datum Planes (A / B / C)</span>
            <input
              type="checkbox"
              checked={showDatums}
              onChange={(e) => setShowDatums(e.target.checked)}
              className="accent-cyan-500 w-4 h-4 rounded"
            />
          </label>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs gap-2">
              <label htmlFor="cad-section-cut" className="text-[#94A3B8]">
                {sectionAxis}-Plane Section Cutaway
              </label>
              <div className="flex items-center gap-1">
                {(['X', 'Y', 'Z'] as const).map((ax) => (
                  <button
                    key={ax}
                    type="button"
                    data-testid={`section-axis-${ax.toLowerCase()}`}
                    onClick={() => setSectionAxis(ax)}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono border transition-colors ${
                      sectionAxis === ax
                        ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300 font-semibold'
                        : 'bg-[#0A0D14] border-[#1E2636] text-[#8E9BB0] hover:text-[#E8EDF5]'
                    }`}
                  >
                    {ax}
                  </button>
                ))}
                <span className="font-mono tabular-nums text-[#E8EDF5] w-8 text-right">
                  {sectionCut}%
                </span>
              </div>
            </div>
            <input
              id="cad-section-cut"
              type="range"
              min={0}
              max={100}
              step={2}
              value={sectionCut}
              onChange={(e) => setSectionCut(Number(e.target.value))}
              className="w-full accent-cyan-500"
            />
          </div>
        </section>

        {/* Multi-Turn Conversational AI B-Rep Copilot */}
        <section className="p-4 space-y-2" data-testid="ai-cad-copilot-panel">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
              <span>AI B-Rep Edit Copilot</span>
            </h2>
            {canUndoCadEdit && (
              <button
                type="button"
                data-testid="btn-undo-cad-edit"
                onClick={onUndoCadEdit}
                className="text-[10.5px] font-mono text-amber-300 hover:text-amber-200 inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Undo</span>
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={copilotPrompt}
              onChange={(e) => setCopilotPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRunCopilotEdit();
              }}
              data-testid="ai-cad-edit-input"
              placeholder="e.g. Add 8×M5 bolts or 1 mm fillets..."
              className="flex-1 min-w-0 bg-[#0A0D14] border border-[#243047] rounded px-2.5 py-1.5 text-[11px] text-[#E8EDF5] placeholder:text-[#64748B] focus:outline-none focus:border-cyan-500"
            />
            <button
              type="button"
              disabled={copilotLoading || !copilotPrompt.trim()}
              data-testid="btn-apply-cad-edit"
              onClick={() => void handleRunCopilotEdit()}
              className="px-2.5 py-1.5 rounded bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors disabled:opacity-50"
            >
              {copilotLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Apply'}
            </button>
          </div>
          {copilotStatus && (
            <p className="text-[10.5px] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 rounded px-2 py-1 leading-snug">
              {copilotStatus}
            </p>
          )}
          {copilotError && (
            <p className="text-[10.5px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1 leading-snug">
              {copilotError}
            </p>
          )}
        </section>

        {/* Live Parametric Feature Controls */}
        <section className="p-4 flex-1 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Parametric Feature Tree
            </h2>
            <span className="text-[11px] font-mono text-[#64748B]">
              Click 3D to Pick
            </span>
          </div>

          <div className="space-y-3">
            {spec.features.map((feat) => (
              <div key={feat.id} className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label
                    htmlFor={`param-${feat.key}`}
                    className="text-[#CBD5E1] truncate pr-2"
                  >
                    {feat.label}
                  </label>
                  <span className="font-mono tabular-nums text-cyan-300 shrink-0">
                    {feat.nominal} {feat.unit}
                  </span>
                </div>
                <input
                  id={`param-${feat.key}`}
                  type="range"
                  min={feat.min}
                  max={feat.max}
                  step={feat.step}
                  value={feat.nominal}
                  onChange={(e) =>
                    onUpdateFeature(feat.key, Number(e.target.value))
                  }
                  className="w-full accent-cyan-500"
                />
              </div>
            ))}
          </div>

          <div className="pt-2 space-y-2">
            <button
              type="button"
              data-testid="cad-download-step"
              disabled={occtState.status === 'COMPILING'}
              onClick={() => onDownloadRealStep('solid')}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-[#162033] hover:bg-[#1E2C45] border border-cyan-500/40 text-cyan-200 text-xs font-medium transition-colors disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span>
                {occtState.status === 'COMPILING'
                  ? 'Compiling OCCT 8.0 B-Rep...'
                  : 'Download AP242 STEP (.step)'}
              </span>
            </button>
            <button
              type="button"
              onClick={onProceedToMetrology}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors"
            >
              <span>Run Metrology &amp; Visual Diff</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </section>
      </aside>

      {/* CENTER: Full-Height 3D Parametric CAD Viewport + Raycast Picked Component Card */}
      <main className="relative flex-1 min-w-0 min-h-[380px] flex flex-col">
        <CadViewport3D
          spec={spec}
          envelope={envelope}
          domainMode="SOLID"
          displayMode={displayMode}
          fieldMode={fieldMode}
          buildAxis={buildAxis}
          showDatums={showDatums}
          sectionCutPercent={sectionCut}
          sectionAxis={sectionAxis}
          selectedPartTag={pickedPart?.partTag ?? null}
          occtState={occtState}
          onChangeDisplayMode={setDisplayMode}
          onPickPart={setPickedPart}
        />

        {/* Track C #6: Bidirectional 3D Raycast Component Inspector Card (solid opaque surface, no backdrop-filter) */}
        {pickedPart && pickedFeature && (
          <div
            data-testid="picked-3d-part-card"
            className="absolute bottom-20 left-3 z-20 w-[290px] rounded-md bg-[#0E1524] border border-cyan-500/50 p-3 space-y-2 text-xs shadow-lg"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-1.5 text-cyan-300 font-semibold truncate">
                  <Crosshair className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{pickedPart.label}</span>
                </div>
                <div className="font-mono text-[10px] text-[#8E9BB0] truncate">
                  Tag: {pickedPart.partTag} · {pickedFeature.id}
                </div>
              </div>
              <button
                type="button"
                aria-label="Clear 3D selection"
                onClick={() => setPickedPart(null)}
                className="p-0.5 text-[#8E9BB0] hover:text-[#E8EDF5]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums bg-[#090D16] border border-[#1E2636] rounded p-2">
              <span className="text-[#8E9BB0]">Nominal:</span>
              <span className="text-right text-[#E8EDF5]">
                {pickedFeature.nominal} {pickedFeature.unit}
              </span>
              <span className="text-[#8E9BB0]">Peak Von Mises:</span>
              <span className="text-right text-amber-300">
                {fea.vonMisesStressMpa.toFixed(1)} MPa
              </span>
              <span className="text-[#8E9BB0]">Struct FoS:</span>
              <span className="text-right text-emerald-400">
                {fea.factorOfSafety.toFixed(2)}x
              </span>
            </div>

            {pickedFeature.gdt && <GdtFeatureFrame frame={pickedFeature.gdt} />}

            <button
              type="button"
              onClick={() => onJumpToBlueprintFeature(pickedFeature.id)}
              className="w-full py-1.5 px-2.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/50 text-cyan-200 text-[11px] font-medium transition-colors"
            >
              Inspect {pickedFeature.id} on 2D Blueprint →
            </button>
          </div>
        )}
      </main>

      {/* RIGHT INSPECTOR: Live CadQuery 2.x Code, Mesh Inertia & Semantic Face Tags */}
      <aside className="w-full lg:w-[360px] shrink-0 bg-[#111622] border-t lg:border-t-0 lg:border-l border-[#1E2636] flex flex-col overflow-hidden">
        <div
          className="h-10 shrink-0 px-2 border-b border-[#1E2636] flex items-center gap-1 bg-[#0D111A]"
          role="tablist"
          aria-label="CAD code and specification inspector"
        >
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'CADQUERY'}
            onClick={() => setRightTab('CADQUERY')}
            className={`px-2 py-1.5 rounded text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              rightTab === 'CADQUERY'
                ? 'bg-[#1A2233] text-cyan-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            <Code2 className="w-3 h-3 shrink-0" />
            <span>CadQuery</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'DATUMS'}
            onClick={() => setRightTab('DATUMS')}
            className={`px-2 py-1.5 rounded text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              rightTab === 'DATUMS'
                ? 'bg-[#1A2233] text-cyan-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            <Layers className="w-3 h-3 shrink-0" />
            <span>B-Rep &amp; Mass</span>
          </button>
          {spec.cadProgram && (
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'IR'}
              data-testid="tab-cad-program-ir"
              onClick={() => setRightTab('IR')}
              className={`px-2 py-1.5 rounded text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                rightTab === 'IR'
                  ? 'bg-[#1A2233] text-cyan-300'
                  : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
              }`}
            >
              <Cpu className="w-3 h-3 shrink-0" />
              <span>CAD IR</span>
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'JSON'}
            onClick={() => setRightTab('JSON')}
            className={`px-2 py-1.5 rounded text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              rightTab === 'JSON'
                ? 'bg-[#1A2233] text-cyan-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            <FileJson className="w-3 h-3 shrink-0" />
            <span>JSON</span>
          </button>
        </div>

        <div className="flex-1 overflow-auto p-4">
          {rightTab === 'CADQUERY' && (
            <pre className="text-[11px] font-mono leading-relaxed text-[#CBD5E1] whitespace-pre overflow-x-auto">
              {cadQueryCode}
            </pre>
          )}

          {rightTab === 'DATUMS' && (
            <div className="space-y-4">
              {/* Real OpenCASCADE Technology 8.0 Analytical B-Rep Audit Card */}
              <div
                data-testid="occt-brep-card"
                className="p-3 rounded bg-[#0C101A] border border-cyan-500/35 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#E8EDF5]">
                    OpenCASCADE 8.0 B-Rep Kernel
                  </h3>
                  <span
                    className={`text-[10px] font-mono ${
                      occtState.audit?.isValid
                        ? 'text-emerald-400'
                        : occtState.status === 'ERROR'
                          ? 'text-rose-400'
                          : 'text-amber-300'
                    }`}
                  >
                    {occtState.status === 'READY' && occtState.audit
                      ? occtState.audit.isValid
                        ? 'BRepCheck: VALID'
                        : 'BRepCheck: WARN'
                      : occtState.status === 'ERROR'
                        ? 'KERNEL ERR'
                        : 'COMPILING...'}
                  </span>
                </div>

                {occtState.audit ? (
                  <>
                    <div className="grid grid-cols-2 gap-y-1 text-[11px] font-mono tabular-nums">
                      <span className="text-[#8E9BB0]">Topology (F/E/V)</span>
                      <span className="text-right text-[#E8EDF5]">
                        {occtState.audit.faceCount} / {occtState.audit.edgeCount} /{' '}
                        {occtState.audit.vertexCount}
                      </span>
                      <span className="text-[#8E9BB0]">Exact B-Rep Vol</span>
                      <span className="text-right text-cyan-300 font-semibold">
                        {occtState.audit.volumeCm3.toFixed(2)} cm³
                      </span>
                      <span className="text-[#8E9BB0]">Exact Mass</span>
                      <span className="text-right text-[#E8EDF5]">
                        {occtState.audit.massGrams.toFixed(1)} g
                      </span>
                      <span className="text-[#8E9BB0]">Boolean Fluid Vol</span>
                      <span className="text-right text-emerald-300">
                        {occtState.audit.fluidVolumeCm3.toFixed(2)} cm³
                      </span>
                      <span className="text-[#8E9BB0]">AP242 STEP Size</span>
                      <span className="text-right text-[#CBD5E1]">
                        {(occtState.audit.solidStepBytes / 1024).toFixed(0)} KB ·{' '}
                        {occtState.audit.buildTimeMs} ms
                      </span>
                      <span className="text-[#8E9BB0]">Meshability Gate</span>
                      <span
                        className={`text-right font-semibold ${
                          occtState.audit.meshabilityGrade === 'SOLVER_READY'
                            ? 'text-emerald-400'
                            : 'text-amber-300'
                        }`}
                      >
                        {occtState.audit.meshabilityGrade} (min{' '}
                        {occtState.audit.minEdgeLengthMm.toFixed(2)} mm ·{' '}
                        {occtState.audit.sliverFaceCount} slivers)
                      </span>
                    </div>
                    {occtState.audit.namedSelections.length > 0 && (
                      <div className="pt-1.5 border-t border-[#1A2233] space-y-1">
                        <div className="text-[10px] font-mono text-[#8E9BB0]">
                          AP242 STEP Named Selections (ANSYS / COMSOL):
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {occtState.audit.namedSelections.map((tag) => (
                            <span
                              key={tag}
                              className="px-1.5 py-0.5 rounded bg-[#141D2F] border border-[#25334F] text-[10px] font-mono text-cyan-300"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="grid grid-cols-3 gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => onDownloadRealStep('solid')}
                        className="py-1.5 px-1.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 text-[10.5px] font-mono inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
                      >
                        <Download className="w-3 h-3 shrink-0" />
                        <span>Solid .STEP</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDownloadRealStep('fluid')}
                        className="py-1.5 px-1.5 rounded bg-[#141D2F] hover:bg-[#1C2840] border border-[#2B3B59] text-[#CBD5E1] text-[10.5px] font-mono inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
                      >
                        <Download className="w-3 h-3 shrink-0 text-cyan-400" />
                        <span>Fluid .STEP</span>
                      </button>
                      <button
                        type="button"
                        data-testid="cad-download-stl"
                        disabled={!occtState.solidMesh}
                        onClick={() => {
                          if (!occtState.solidMesh) return;
                          const stl = generateOcctAsciiStl(
                            occtState.solidMesh,
                            `${spec.partNumber}_${envelope}`,
                          );
                          const blob = new Blob([stl], { type: 'model/stl;charset=utf-8' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `${spec.partNumber}_${envelope}.stl`;
                          document.body.appendChild(a);
                          a.click();
                          document.body.removeChild(a);
                          URL.revokeObjectURL(url);
                        }}
                        className="py-1.5 px-1.5 rounded bg-[#141D2F] hover:bg-[#1C2840] border border-[#2B3B59] text-[#CBD5E1] text-[10.5px] font-mono inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors disabled:opacity-50"
                      >
                        <Download className="w-3 h-3 shrink-0 text-emerald-400" />
                        <span>Solid .STL</span>
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="text-[11px] font-mono text-[#8E9BB0]">
                    {occtState.error
                      ? occtState.error
                      : 'Running OpenCASCADE WASM analytical B-Rep solver & Boolean fluid subtraction...'}
                  </p>
                )}
              </div>

              {/* Track C #1: Divergence-Theorem Triangle Mesh Mass & Inertia Properties */}
              <div className="p-3 rounded bg-[#0C101A] border border-[#1E2636] space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#CBD5E1]">
                    Mesh Topology &amp; Inertia Tensor
                  </h3>
                  <span className="text-[10px] font-mono text-emerald-400">
                    {meshProps.triangleCount.toLocaleString()} tris
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-y-1 text-[11px] font-mono tabular-nums">
                  <span className="text-[#8E9BB0]">Signed Volume</span>
                  <span className="text-right text-[#E8EDF5]">
                    {meshProps.signedVolumeCm3.toFixed(2)} cm³
                  </span>
                  <span className="text-[#8E9BB0]">Wetted Area</span>
                  <span className="text-right text-[#E8EDF5]">
                    {meshProps.surfaceAreaCm2.toFixed(1)} cm²
                  </span>
                  <span className="text-[#8E9BB0]">Alloy Mass</span>
                  <span className="text-right text-cyan-300 font-semibold">
                    {meshProps.massGrams.toFixed(1)} g
                  </span>
                  <span className="text-[#8E9BB0]">COM (x,y,z)</span>
                  <span className="text-right text-[#CBD5E1]">
                    ({meshProps.centerOfMassMm.join(', ')}) mm
                  </span>
                  <span className="text-[#8E9BB0]">Ixx / Iyy / Izz</span>
                  <span className="text-right text-[#CBD5E1]">
                    {meshProps.inertiaGCm2.ixx} / {meshProps.inertiaGCm2.iyy} /{' '}
                    {meshProps.inertiaGCm2.izz} g·cm²
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#CBD5E1]">
                  Datum Reference Frame (DRF)
                </h3>
                {spec.datums.map((d) => (
                  <div
                    key={d.id}
                    className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] space-y-1"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-semibold text-amber-300">
                        Datum {d.id} ({d.type})
                      </span>
                      <span className="text-[#CBD5E1]">{d.feature}</span>
                    </div>
                    <p className="text-[11px] text-[#8E9BB0]">{d.description}</p>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#CBD5E1]">
                  Invariant Semantic Face Tags (TNP-Safe)
                </h3>
                <div className="border border-[#1E2636] rounded divide-y divide-[#1A2233]">
                  {spec.features.map((feat) => (
                    <div
                      key={feat.id}
                      className="px-2.5 py-2 flex items-center justify-between text-[11px] font-mono bg-[#0C101A]"
                    >
                      <span className="text-cyan-300">{feat.semanticFaceTag}</span>
                      <span className="text-[#8E9BB0]">{feat.id}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {rightTab === 'IR' && spec.cadProgram && (
            <div className="space-y-3 h-full flex flex-col">
              <div className="space-y-1">
                <h3 className="text-xs font-semibold text-[#E8EDF5]">
                  Live Executable CadProgramIR (OpenCASCADE 8.0)
                </h3>
                <p className="text-[11px] text-[#8E9BB0]">
                  Edit extrusion depth, polygon vertices, or Boolean ops (`cylinder_cut`,
                  `bolt_circle_cut`, `box_cut`) and recompile directly in OpenCASCADE.
                </p>
              </div>
              <textarea
                value={irDraft}
                onChange={(e) => {
                  setIrDraft(e.target.value);
                  setIrError(null);
                }}
                spellCheck={false}
                data-testid="cad-program-ir-editor"
                className="flex-1 min-h-[280px] w-full bg-[#090D16] border border-[#243047] rounded p-2.5 text-[11px] font-mono text-[#E2E8F0] leading-relaxed focus:outline-none focus:border-cyan-500 resize-none"
              />
              {irError && (
                <p className="text-[11px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2.5 py-1.5">
                  {irError}
                </p>
              )}
              <button
                type="button"
                data-testid="recompile-cad-ir-btn"
                onClick={() => {
                  try {
                    const parsed = JSON.parse(irDraft) as CadProgramIR;
                    if (
                      !parsed.base ||
                      (parsed.base.kind !== 'revolve' &&
                        parsed.base.kind !== 'extrude' &&
                        parsed.base.kind !== 'loft') ||
                      !Array.isArray(parsed.operations)
                    ) {
                      throw new Error(
                        'CadProgramIR requires base.kind ("revolve" | "extrude" | "loft") and operations[].',
                      );
                    }
                    setIrError(null);
                    onUpdateCadProgram(parsed);
                  } catch (err) {
                    setIrError(
                      err instanceof Error ? err.message : 'Invalid CadProgramIR JSON.',
                    );
                  }
                }}
                className="w-full py-2 px-3 rounded bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors"
              >
                Recompile Live in OpenCASCADE 8.0
              </button>
            </div>
          )}

          {rightTab === 'JSON' && (
            <pre className="text-[11px] font-mono leading-relaxed text-[#94A3B8] whitespace-pre-wrap break-all">
              {JSON.stringify(
                {
                  partNumber: spec.partNumber,
                  partFamily: spec.partFamily,
                  envelope,
                  material: spec.material,
                  meshProperties: meshProps,
                  features: spec.features.map((f) => ({
                    id: f.id,
                    key: f.key,
                    nominal: f.nominal,
                    tol: [f.tolMinus, f.tolPlus],
                    status: f.status,
                  })),
                },
                null,
                2,
              )}
            </pre>
          )}
        </div>
      </aside>
    </div>
  );
}
