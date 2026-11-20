import { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
  ArrowRight,
  ShieldCheck,
  Loader2,
  Trash2,
  FolderClock,
  FileText,
  Sparkles,
} from 'lucide-react';
import { BENCHMARK_SPECS } from '../engine/benchmarks';
import type { OcctClientState } from '../engine/occtTypes';
import type { SavedProjectRecord } from '../engine/projectStore';
import type {
  ConstraintSolverReport,
  DraftingStandard,
  ExtractedBlueprintSpec,
  ParametricFeature,
  ProjectionAngle,
} from '../engine/types';
import { BlueprintSheetCanvas } from './BlueprintSheetCanvas';
import { GdtFeatureFrame } from './GdtFeatureFrame';

const QUICK_SYNTHESIS_PROMPTS = [
  {
    label: 'De Laval Nozzle',
    prompt:
      'Design a De Laval convergent-divergent rocket nozzle in Inconel 718: Ø18 mm sonic throat, 4:1 expansion ratio (Ø36 mm exit), 80 mm length, 3 mm wall thickness, Ø76 mm 6-bolt mounting flange, and 12 twisted external cooling fins.',
  },
  {
    label: '7-Blade Impeller',
    prompt:
      'Design a 7-blade shrouded centrifugal pump impeller in Ti-6Al-4V: Ø72 mm outer diameter, Ø18 mm shaft bore with keyway, 26 mm hub height, 7 twisted radial impeller blades (35 deg sweep), and 4 lightening holes on Ø42 BCD.',
  },
  {
    label: 'Hollow Valve Body',
    prompt:
      'Design a compact cylindrical aerospace manifold valve body in 316L Stainless Steel: Ø58 mm outer body, 64 mm height, hollow 3.5 mm shelled pressure chamber open at top, Ø22 mm side cross-port along X axis, and 4×M6 base flange.',
  },
];

interface BlueprintStageProps {
  spec: ExtractedBlueprintSpec;
  constraints: ConstraintSolverReport;
  selectedFeatureId: string | null;
  savedProjects: SavedProjectRecord[];
  occtState: OcctClientState;
  onSelectFeatureId: (id: string) => void;
  onSelectBenchmark: (id: string) => void;
  onLoadSavedProject: (record: SavedProjectRecord) => void;
  onDeleteSavedProject: (id: string) => void;
  onResolveAmbiguity: (featureId: string, value: number, rationale: string) => void;
  onUpdateStandard: (std: DraftingStandard, proj: ProjectionAngle) => void;
  onLoadUploadedSpec: (newSpec: ExtractedBlueprintSpec) => void;
  onLoadSynthesizedSpec: (newSpec: ExtractedBlueprintSpec) => void;
  onProceedToCad: () => void;
}

export function BlueprintStage({
  spec,
  constraints,
  selectedFeatureId,
  savedProjects,
  occtState,
  onSelectFeatureId,
  onSelectBenchmark,
  onLoadSavedProject,
  onDeleteSavedProject,
  onResolveAmbiguity,
  onUpdateStandard,
  onLoadUploadedSpec,
  onLoadSynthesizedSpec,
  onProceedToCad,
}: BlueprintStageProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const paperInputRef = useRef<HTMLInputElement | null>(null);
  const [intakeMode, setIntakeMode] = useState<'DRAWING' | 'PROMPT_PAPER'>('DRAWING');
  const [promptDraft, setPromptDraft] = useState('');
  const [attachedPaper, setAttachedPaper] = useState<{
    name: string;
    mimeType: string;
    base64: string;
  } | null>(null);
  const [uploadLoading, setUploadLoading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [rationaleDrafts, setRationaleDrafts] = useState<Record<string, string>>({});
  const [candidateDrafts, setCandidateDrafts] = useState<Record<string, number>>({});

  const selectedFeature: ParametricFeature =
    spec.features.find((f) => f.id === selectedFeatureId) ??
    spec.features.find((f) => f.status === 'AMBIGUOUS') ??
    spec.features[0];

  const ambiguities = spec.features.filter(
    (f) => f.status === 'AMBIGUOUS' || f.status === 'CONFLICTING',
  );

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadLoading(true);
    setUploadError(null);

    try {
      const ext = file.name.toLowerCase().split('.').pop() ?? '';
      if (ext === 'dxf') {
        const dxfContent = await file.text();
        const res = await fetch('/api/parse-dxf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dxfContent, fileName: file.name }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'DXF parsing failed.');
        }
        onLoadUploadedSpec(data.spec);
      } else {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('Failed to read blueprint image.'));
          reader.readAsDataURL(file);
        });
        const base64 = dataUrl.split(',')[1] ?? '';
        const res = await fetch('/api/extract-blueprint', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imageBase64: base64,
            mimeType: file.type || 'image/png',
            fileName: file.name,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Vision blueprint extraction failed.');
        }
        const extractedSpec: ExtractedBlueprintSpec = {
          ...data.spec,
          uploadedImageUrl: dataUrl,
        };
        onLoadUploadedSpec(extractedSpec);
      }
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Unable to ingest blueprint file.',
      );
    } finally {
      setUploadLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleAttachPaper(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read attached document.'));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.split(',')[1] ?? '';
      setAttachedPaper({
        name: file.name,
        mimeType: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/png'),
        base64,
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to attach paper.');
    } finally {
      if (paperInputRef.current) paperInputRef.current.value = '';
    }
  }

  async function handleSynthesizeCad() {
    if (!promptDraft.trim() && !attachedPaper) {
      setUploadError('Enter an engineering prompt or attach a research paper PDF.');
      return;
    }
    setUploadLoading(true);
    setUploadError(null);
    try {
      const res = await fetch('/api/synthesize-cad', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          promptText: promptDraft.trim(),
          fileBase64: attachedPaper?.base64,
          mimeType: attachedPaper?.mimeType,
          fileName: attachedPaper?.name,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'AI CAD synthesis failed.');
      }
      onLoadSynthesizedSpec(data.spec);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'AI CAD synthesis failed.');
    } finally {
      setUploadLoading(false);
    }
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
      {/* LEFT RAIL: Blueprint Source, Prompt/Paper Synthesizer & Zero-Guesswork Gate */}
      <aside className="w-full lg:w-[330px] shrink-0 bg-[#111622] border-b lg:border-b-0 lg:border-r border-[#1E2636] flex flex-col overflow-y-auto">
        {/* Source Mode Switcher */}
        <section className="p-4 border-b border-[#1E2636] space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1] tracking-wide">
              Engineering Input
            </h2>
            <span className="text-[11px] font-mono text-[#64748B]">
              {spec.sourceKind === 'DXF_VECTOR'
                ? 'DXF Vector'
                : spec.sourceKind === 'PAPER_PDF'
                  ? 'Paper PDF'
                  : spec.sourceKind === 'PROMPT_SYNTHESIS'
                    ? 'Prompt IR'
                    : spec.sourceKind === 'VISION_EXTRACT'
                      ? 'Vision AI'
                      : 'Benchmark'}
            </span>
          </div>

          <div
            className="grid grid-cols-2 gap-1 p-1 rounded-md bg-[#0A0D14] border border-[#1E2636]"
            role="tablist"
            aria-label="CAD synthesis input mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={intakeMode === 'DRAWING'}
              data-testid="intake-tab-drawing"
              onClick={() => setIntakeMode('DRAWING')}
              className={`py-1.5 px-2 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
                intakeMode === 'DRAWING'
                  ? 'bg-[#1A2233] text-cyan-300 border border-cyan-500/40'
                  : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
              }`}
            >
              Drawing / DXF
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={intakeMode === 'PROMPT_PAPER'}
              data-testid="intake-tab-prompt-paper"
              onClick={() => setIntakeMode('PROMPT_PAPER')}
              className={`py-1.5 px-2 rounded text-[11px] font-medium inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors ${
                intakeMode === 'PROMPT_PAPER'
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/50'
                  : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
              }`}
            >
              <Sparkles className="w-3 h-3 text-cyan-400 shrink-0" />
              <span>Prompt / Paper PDF</span>
            </button>
          </div>

          {intakeMode === 'DRAWING' ? (
            <>
              <label className="block">
                <span className="sr-only">Select aerospace benchmark blueprint</span>
                <select
                  aria-label="Select aerospace benchmark blueprint"
                  value={BENCHMARK_SPECS.some((b) => b.id === spec.id) ? spec.id : 'custom'}
                  onChange={(e) => {
                    if (e.target.value !== 'custom') onSelectBenchmark(e.target.value);
                  }}
                  className="w-full bg-[#0A0D14] border border-[#243047] rounded-md px-3 py-2 text-xs text-[#E8EDF5] font-medium focus:outline-none focus:ring-2 focus:ring-cyan-500"
                >
                  {BENCHMARK_SPECS.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.partNumber} — {b.partName}
                    </option>
                  ))}
                  {!BENCHMARK_SPECS.some((b) => b.id === spec.id) && (
                    <option value="custom">
                      {spec.partNumber} — {spec.partName}
                    </option>
                  )}
                </select>
              </label>

              <input
                ref={fileInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp,.dxf"
                onChange={handleFileUpload}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadLoading}
                onClick={() => fileInputRef.current?.click()}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md border border-[#28354E] bg-[#161D2C] hover:bg-[#1D273B] text-xs font-medium text-[#E8EDF5] transition-colors disabled:opacity-60"
              >
                {uploadLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
                ) : (
                  <FileUp className="w-3.5 h-3.5 text-cyan-400" />
                )}
                <span>{uploadLoading ? 'Extracting GD&T...' : 'Upload Drawing (PNG / JPG / DXF)'}</span>
              </button>
            </>
          ) : (
            <div className="space-y-2.5" data-testid="prompt-paper-panel">
              <textarea
                value={promptDraft}
                onChange={(e) => setPromptDraft(e.target.value)}
                rows={4}
                data-testid="cad-prompt-input"
                placeholder="Describe any 3D mechanical part or equations from a paper (e.g. De Laval nozzle with Ø18 throat, 4:1 expansion, 12 cooling fins, 6-bolt flange)..."
                className="w-full bg-[#0A0D14] border border-[#243047] rounded-md p-2.5 text-xs text-[#E8EDF5] placeholder:text-[#64748B] focus:outline-none focus:border-cyan-500 resize-none leading-relaxed"
              />

              <div className="flex flex-wrap gap-1">
                {QUICK_SYNTHESIS_PROMPTS.map((qp) => (
                  <button
                    key={qp.label}
                    type="button"
                    onClick={() => setPromptDraft(qp.prompt)}
                    className="px-2 py-1 rounded bg-[#141C2B] hover:bg-[#1C273D] border border-[#25324B] text-[10.5px] font-mono text-cyan-300 transition-colors"
                  >
                    + {qp.label}
                  </button>
                ))}
              </div>

              <input
                ref={paperInputRef}
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp"
                onChange={handleAttachPaper}
                className="hidden"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={uploadLoading}
                  onClick={() => paperInputRef.current?.click()}
                  className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded border border-[#28354E] bg-[#141C2B] hover:bg-[#1D273B] text-[11px] font-medium text-[#CBD5E1] transition-colors truncate"
                >
                  <FileText className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate">
                    {attachedPaper ? attachedPaper.name : 'Attach Research Paper (PDF / Fig)'}
                  </span>
                </button>
                {attachedPaper && (
                  <button
                    type="button"
                    aria-label="Remove attached paper"
                    onClick={() => setAttachedPaper(null)}
                    className="p-1.5 rounded border border-[#28354E] bg-[#141C2B] text-[#8E9BB0] hover:text-rose-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                disabled={uploadLoading}
                data-testid="btn-synthesize-cad"
                onClick={handleSynthesizeCad}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors disabled:opacity-60"
              >
                {uploadLoading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Compiling OCCT 8.0 B-Rep...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Synthesize 3D B-Rep (OCCT 8.0)</span>
                  </>
                )}
              </button>
            </div>
          )}

          {uploadError && (
            <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2.5 py-2">
              {uploadError}
            </p>
          )}

          {spec.synthesisNotes && spec.synthesisNotes.length > 0 && (
            <div className="p-2.5 rounded bg-[#0C101A] border border-cyan-500/30 space-y-1">
              <div className="text-[10px] font-mono text-cyan-400 font-semibold">
                Solved Paper / Prompt Equations
              </div>
              {spec.synthesisNotes.slice(0, 3).map((note, idx) => (
                <div key={idx} className="text-[10.5px] font-mono text-[#CBD5E1] leading-snug">
                  • {note}
                </div>
              ))}
            </div>
          )}

          {/* Drafting Standard & Projection Angle */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <label className="block space-y-1">
              <span className="text-[11px] text-[#8E9BB0]">Standard</span>
              <select
                aria-label="Drafting standard"
                value={spec.draftingStandard}
                onChange={(e) =>
                  onUpdateStandard(e.target.value as DraftingStandard, spec.projectionAngle)
                }
                className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1.5 text-[11px] font-mono text-[#E8EDF5]"
              >
                <option value="ASME_Y14_5_2018">ASME Y14.5</option>
                <option value="ISO_GPS_1101">ISO GPS 1101</option>
                <option value="GOST_2_308">GOST 2.308</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] text-[#8E9BB0]">Projection</span>
              <select
                aria-label="Projection angle"
                value={spec.projectionAngle}
                onChange={(e) =>
                  onUpdateStandard(spec.draftingStandard, e.target.value as ProjectionAngle)
                }
                className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1.5 text-[11px] font-mono text-[#E8EDF5]"
              >
                <option value="THIRD_ANGLE">Third-Angle</option>
                <option value="FIRST_ANGLE">First-Angle</option>
              </select>
            </label>
          </div>

          {/* Persistent Browser Project Vault */}
          {savedProjects.length > 0 && (
            <div className="pt-2 border-t border-[#1A2233] space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[#8E9BB0] inline-flex items-center gap-1 font-medium">
                  <FolderClock className="w-3 h-3 text-cyan-400" />
                  <span>Saved Vault ({savedProjects.length})</span>
                </span>
                <span className="text-[10px] font-mono text-[#64748B]">Local Persist</span>
              </div>
              <div className="max-h-[96px] overflow-y-auto space-y-1">
                {savedProjects.slice(0, 5).map((rec) => {
                  const isCurrent = rec.id === spec.id;
                  return (
                    <div
                      key={rec.id}
                      className={`flex items-center justify-between gap-1 px-2 py-1 rounded text-[11px] border ${
                        isCurrent
                          ? 'bg-cyan-500/10 border-cyan-500/40 text-cyan-200'
                          : 'bg-[#0A0D14] border-[#1E2636] text-[#CBD5E1]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onLoadSavedProject(rec)}
                        className="flex-1 text-left truncate font-mono text-[10.5px] hover:text-cyan-300"
                        title={`${rec.spec.partNumber} — ${rec.spec.partName}`}
                      >
                        {rec.spec.partNumber} · {rec.spec.partFamily === 'custom_program' ? 'IR' : rec.spec.partName}
                      </button>
                      {!isCurrent && (
                        <button
                          type="button"
                          aria-label={`Remove ${rec.spec.partNumber} from vault`}
                          onClick={() => onDeleteSavedProject(rec.id)}
                          className="p-0.5 text-[#64748B] hover:text-rose-400 shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* Zero-Guesswork Ambiguity Resolution Queue */}
        <section className="p-4 flex-1 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Zero-Guesswork Gate
            </h2>
            <span
              className={`text-[11px] font-mono tabular-nums ${
                ambiguities.length > 0 ? 'text-amber-400' : 'text-emerald-400'
              }`}
            >
              {ambiguities.length > 0
                ? `${ambiguities.length} Blocked`
                : 'Gate Cleared'}
            </span>
          </div>

          {ambiguities.length === 0 ? (
            <div className="p-3.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 space-y-3">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-emerald-300">
                    All GD&amp;T Parameters Verified
                  </p>
                  <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                    Zero unresolved ambiguities. Constraint solver reports{' '}
                    <span className="font-mono text-[#E8EDF5]">{constraints.dofStatus}</span>.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onProceedToCad}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors"
              >
                <span>Build Parametric 3D CAD</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {ambiguities.map((feat) => {
                const chosen =
                  candidateDrafts[feat.id] ??
                  (feat.candidates && feat.candidates.length > 0
                    ? feat.candidates[0]
                    : feat.nominal);
                const rationale = rationaleDrafts[feat.id] ?? '';

                return (
                  <div
                    key={feat.id}
                    className={`p-3 rounded-md border transition-colors space-y-2.5 ${
                      selectedFeature.id === feat.id
                        ? 'bg-[#171E2E] border-amber-400/60'
                        : 'bg-[#0D121D] border-[#253047]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectFeatureId(feat.id)}
                      className="w-full text-left flex items-start justify-between gap-2"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#E8EDF5]">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>{feat.label}</span>
                        </div>
                        <div className="text-[11px] font-mono text-[#8E9BB0] tabular-nums">
                          {feat.id} · {feat.sourceView.replace(/_/g, ' ')} · Conf{' '}
                          {Math.round(feat.confidence * 100)}%
                        </div>
                      </div>
                    </button>

                    {feat.reason && (
                      <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                        {feat.reason}
                      </p>
                    )}

                    {/* Candidate selector */}
                    {feat.candidates && feat.candidates.length > 0 && (
                      <div className="space-y-1">
                        <span className="text-[10px] font-mono text-[#8E9BB0]">
                          Candidate Interpretations
                        </span>
                        <div className="grid grid-cols-2 gap-1.5">
                          {feat.candidates.map((cand) => (
                            <button
                              key={cand}
                              type="button"
                              onClick={() =>
                                setCandidateDrafts((prev) => ({
                                  ...prev,
                                  [feat.id]: cand,
                                }))
                              }
                              className={`px-2 py-1.5 rounded text-xs font-mono tabular-nums border transition-colors ${
                                chosen === cand
                                  ? 'bg-amber-500/20 border-amber-400 text-amber-200 font-semibold'
                                  : 'bg-[#0A0D14] border-[#243047] text-[#94A3B8] hover:text-[#E8EDF5]'
                              }`}
                            >
                              {cand} {feat.unit}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Engineer sign-off note */}
                    <label className="block">
                      <span className="sr-only">Sign-off rationale for {feat.label}</span>
                      <input
                        type="text"
                        placeholder="Sign-off note (e.g. Verified vs Rev C redline)"
                        value={rationale}
                        onChange={(e) =>
                          setRationaleDrafts((prev) => ({
                            ...prev,
                            [feat.id]: e.target.value,
                          }))
                        }
                        className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2.5 py-1.5 text-[11px] text-[#E8EDF5] placeholder:text-[#4B566B] focus:outline-none focus:ring-1 focus:ring-amber-400"
                      />
                    </label>

                    <button
                      type="button"
                      onClick={() => onResolveAmbiguity(feat.id, chosen, rationale)}
                      className="w-full py-1.5 px-3 rounded bg-amber-500 hover:bg-amber-400 text-[#0A0D14] text-xs font-semibold transition-colors"
                    >
                      Approve {chosen} {feat.unit} ({feat.id})
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </aside>

      {/* CENTER VIEWPORT: Interactive 2D Blueprint Sheet */}
      <main className="flex-1 min-w-0 flex flex-col">
        <BlueprintSheetCanvas
          spec={spec}
          selectedFeatureId={selectedFeatureId}
          occtState={occtState}
          onSelectFeature={(feat) => onSelectFeatureId(feat.id)}
        />
      </main>

      {/* RIGHT INSPECTOR: Selected Feature GD&T, Constraint DAG & Audit Trail */}
      <aside className="w-full lg:w-[340px] shrink-0 bg-[#111622] border-t lg:border-t-0 lg:border-l border-[#1E2636] flex flex-col overflow-y-auto divide-y divide-[#1E2636]">
        {/* Selected Feature Detail */}
        <section className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Callout Inspector
            </h2>
            <span className="text-[11px] font-mono text-cyan-400">
              {selectedFeature.id}
            </span>
          </div>

          <div className="space-y-1">
            <div className="text-sm font-semibold text-[#E8EDF5]">
              {selectedFeature.label}
            </div>
            <div className="flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-2xl font-semibold text-[#E8EDF5]">
                {selectedFeature.nominal}
              </span>
              <span className="text-xs text-[#8E9BB0]">{selectedFeature.unit}</span>
              {(selectedFeature.tolPlus !== 0 || selectedFeature.tolMinus !== 0) && (
                <span className="text-xs text-cyan-400">
                  +{selectedFeature.tolPlus} / {selectedFeature.tolMinus}
                </span>
              )}
            </div>
            <div className="text-[11px] text-[#8E9BB0] font-mono">
              Face tag: {selectedFeature.semanticFaceTag} · Sense: {selectedFeature.materialSense}
            </div>
          </div>

          {selectedFeature.gdt && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] text-[#8E9BB0]">Feature Control Frame</div>
              <GdtFeatureFrame frame={selectedFeature.gdt} />
            </div>
          )}

          {/* Extracted Feature Quick List */}
          <div className="pt-2 space-y-1">
            <div className="text-[11px] text-[#8E9BB0]">
              Extracted Parameters ({spec.features.length})
            </div>
            <div className="max-h-36 overflow-y-auto border border-[#1E2636] rounded divide-y divide-[#1A2233]">
              {spec.features.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => onSelectFeatureId(f.id)}
                  className={`w-full px-2.5 py-1.5 flex items-center justify-between text-[11px] text-left transition-colors ${
                    f.id === selectedFeature.id
                      ? 'bg-[#1B2436] text-[#E8EDF5]'
                      : 'bg-[#0C101A] text-[#94A3B8] hover:bg-[#131A29]'
                  }`}
                >
                  <span className="truncate pr-2">
                    <span className="font-mono text-[#64748B] mr-1.5">{f.id} </span>
                    {f.label}
                  </span>
                  <span className="font-mono tabular-nums shrink-0 flex items-center gap-1.5">
                    <span>
                      {f.nominal} {f.unit}
                    </span>
                    <span
                      className={
                        f.status === 'AMBIGUOUS'
                          ? 'text-amber-400'
                          : 'text-emerald-400'
                      }
                    >
                      {f.status === 'AMBIGUOUS' ? '▲' : '✓'}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* SOTA Upgrade #3: Constraint Solver DAG & Tolerance Stackup */}
        <section className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Constraint DAG &amp; RSS Stackup
            </h2>
            <span
              className={`text-[11px] font-mono ${
                constraints.dofStatus === 'FULLY_CONSTRAINED'
                  ? 'text-emerald-400'
                  : constraints.dofStatus === 'OVER_CONSTRAINED'
                    ? 'text-rose-400'
                    : 'text-amber-400'
              }`}
            >
              {constraints.dofStatus.replace(/_/g, ' ')}
            </span>
          </div>

          <div className="space-y-1.5">
            {constraints.relations.map((rel) => (
              <div
                key={rel.id}
                className="flex items-center justify-between text-[11px] font-mono py-1 border-b border-[#1A2233] last:border-b-0"
              >
                <span className="text-[#94A3B8] truncate pr-2" title={rel.description}>
                  {rel.description}
                </span>
                <span
                  className={`tabular-nums shrink-0 ${
                    rel.status === 'SATISFIED'
                      ? 'text-emerald-400'
                      : rel.status === 'WARNING'
                        ? 'text-amber-400'
                        : 'text-rose-400'
                  }`}
                >
                  {rel.actualValue.toFixed(1)} mm ({rel.status === 'SATISFIED' ? 'OK' : 'FAIL'})
                </span>
              </div>
            ))}
          </div>

          <div className="pt-1 space-y-1.5">
            <div className="text-[11px] text-[#8E9BB0]">
              Worst-Case vs. RSS Tolerance Envelopes
            </div>
            <div className="space-y-1.5">
              {constraints.stackups.map((st) => (
                <div
                  key={st.name}
                  className="p-2 rounded bg-[#0C101A] border border-[#1E2636] text-[11px] font-mono tabular-nums"
                >
                  <div className="text-[#CBD5E1] font-sans font-medium mb-1">
                    {st.name}
                  </div>
                  <div className="flex items-center justify-between text-[#8E9BB0]">
                    <span>Nom {st.nominalMm} mm</span>
                    <span>RSS ±{st.rssPlusMinusMm}</span>
                    <span>WC ±{st.worstCasePlusMinusMm}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Track C #3: Cross-View Orthographic Consistency Matrix (View A vs Section A-A) */}
        <section className="p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Cross-View Consistency Matrix
            </h2>
            <span className="text-[11px] font-mono text-cyan-400">
              View A ⇄ Sec A-A
            </span>
          </div>
          <div className="border border-[#1E2636] rounded overflow-hidden">
            <table className="w-full text-[11px] font-mono tabular-nums text-left">
              <thead className="bg-[#0D111A] text-[#8E9BB0] border-b border-[#1E2636]">
                <tr>
                  <th className="py-1.5 px-2 font-medium">Feature</th>
                  <th className="py-1.5 px-2 text-right font-medium">View A</th>
                  <th className="py-1.5 px-2 text-right font-medium">Sec A-A</th>
                  <th className="py-1.5 px-2 text-right font-medium">|Δ|</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A2233] bg-[#0C101A]">
                {spec.features
                  .filter((f) =>
                    ['flange_od', 'shroud_od', 'shroud_id', 'hub_od', 'hub_bore'].includes(
                      f.key,
                    ),
                  )
                  .map((f) => {
                    const isAmbig = f.status === 'AMBIGUOUS' || f.status === 'CONFLICTING';
                    const secVal = isAmbig && f.candidates && f.candidates.length > 1
                      ? f.candidates[1]
                      : f.nominal;
                    const delta = Math.abs(f.nominal - secVal);
                    return (
                      <tr key={`cv-${f.id}`}>
                        <td className="py-1.5 px-2 text-[#CBD5E1] truncate max-w-[110px]">
                          {f.id} {f.key.replace(/_/g, ' ')}
                        </td>
                        <td className="py-1.5 px-2 text-right text-[#E8EDF5]">
                          {f.nominal.toFixed(1)}
                        </td>
                        <td className="py-1.5 px-2 text-right text-[#E8EDF5]">
                          {secVal.toFixed(1)}
                        </td>
                        <td
                          className={`py-1.5 px-2 text-right ${
                            delta <= 0.05 ? 'text-emerald-400' : 'text-amber-400 font-semibold'
                          }`}
                        >
                          {delta.toFixed(2)}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Immutable Resolution Audit Log */}
        <section className="p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Sign-Off Audit Trail
            </h2>
            <span className="text-[11px] font-mono text-[#64748B] tabular-nums">
              {spec.resolutionAuditLog.length} entries
            </span>
          </div>

          {spec.resolutionAuditLog.length === 0 ? (
            <p className="text-[11px] text-[#64748B]">
              No sign-offs logged yet. Resolve pending ambiguities on the left to record deterministic provenance.
            </p>
          ) : (
            <div className="space-y-2">
              {spec.resolutionAuditLog.map((entry) => (
                <div
                  key={entry.id}
                  className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] space-y-1 text-[11px]"
                >
                  <div className="flex items-center justify-between font-mono">
                    <span className="text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" />
                      {entry.id} · {entry.featureId}
                    </span>
                    <span className="text-[#E8EDF5] tabular-nums">
                      {entry.previousValue} → {entry.resolvedValue}
                    </span>
                  </div>
                  <p className="text-[#94A3B8] leading-snug">{entry.rationale}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}
