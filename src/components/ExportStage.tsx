import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  PackageCheck,
  RotateCcw,
  AlertTriangle,
} from 'lucide-react';
import {
  buildAllEngineeringArtifacts,
  createEngineeringBundleZip,
  type GeneratedArtifact,
} from '../engine/exporters';
import { runExternalSolverPreflightAudit } from '../engine/externalSolverPreflight';
import type { ExternalSolverReport, OcctClientState } from '../engine/occtTypes';
import type {
  AeroThermalReport,
  ConstraintSolverReport,
  ExtractedBlueprintSpec,
  MeshConfig,
  MetrologyReport,
  ToleranceEnvelope,
} from '../engine/types';

interface ExportStageProps {
  spec: ExtractedBlueprintSpec;
  constraints: ConstraintSolverReport;
  metrology: MetrologyReport;
  aero: AeroThermalReport;
  meshConfig: MeshConfig;
  envelope: ToleranceEnvelope;
  occtState: OcctClientState;
  assemblyStep?: string | null;
  externalSolverReport?: ExternalSolverReport | null;
  onRequestOcctStep: () => void;
  onRetryOcctBuild?: () => void;
}

function triggerFileDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const PREVIEW_MAX_LINES = 350;

export function ExportStage({
  spec,
  constraints,
  metrology,
  aero,
  meshConfig,
  envelope,
  occtState,
  assemblyStep,
  externalSolverReport,
  onRequestOcctStep,
  onRetryOcctBuild,
}: ExportStageProps) {
  // App.tsx automatically requests the AP242 STEP payload when entering Stage 5.
  // Only re-trigger on user retry if the previous build errored.
  useEffect(() => {
    if (occtState.status === 'IDLE' && !occtState.solidStep) {
      onRequestOcctStep();
    }
  }, [occtState.status, occtState.solidStep, onRequestOcctStep]);

  const preflightReport = useMemo(
    () =>
      runExternalSolverPreflightAudit({
        spec,
        meshConfig,
        aero,
        occtAudit: occtState.audit ?? null,
        envelope,
      }),
    [spec, meshConfig, aero, occtState.audit, envelope],
  );

  const artifacts = useMemo(
    () =>
      buildAllEngineeringArtifacts(
        spec,
        constraints,
        metrology,
        aero,
        meshConfig,
        envelope,
        {
          solidStep: occtState.solidStep ?? undefined,
          fluidStep: occtState.fluidStep ?? undefined,
          assemblyStep: assemblyStep ?? undefined,
          solidMesh: occtState.solidMesh ?? undefined,
          audit: occtState.audit ?? undefined,
          externalSolverReport: externalSolverReport ?? null,
          preflightReport,
        },
      ),
    [
      spec,
      constraints,
      metrology,
      aero,
      meshConfig,
      envelope,
      occtState.audit,
      preflightReport,
      occtState.solidStep,
      occtState.fluidStep,
      occtState.solidMesh,
      assemblyStep,
      externalSolverReport,
    ],
  );

  const [selectedPath, setSelectedPath] = useState<string>(artifacts[0].path);
  const [exportingZip, setExportingZip] = useState(false);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const selectedArtifact: GeneratedArtifact =
    artifacts.find((a) => a.path === selectedPath) ?? artifacts[0];

  const previewInfo = useMemo(() => {
    const lines = selectedArtifact.content.split('\n');
    const totalLines = lines.length;
    if (totalLines <= PREVIEW_MAX_LINES) {
      return { text: selectedArtifact.content, totalLines, truncated: false };
    }
    const remaining = totalLines - PREVIEW_MAX_LINES;
    return {
      text: `${lines.slice(0, PREVIEW_MAX_LINES).join('\n')}\n\n/* ... ${remaining.toLocaleString()} additional lines omitted from preview for responsiveness — full untruncated file is exported on download ... */`,
      totalLines,
      truncated: true,
    };
  }, [selectedArtifact]);

  async function handleDownloadZip() {
    setExportingZip(true);
    try {
      const zipBlob = await createEngineeringBundleZip(artifacts);
      triggerFileDownload(
        zipBlob,
        `${spec.partNumber.toLowerCase()}_engineering_package.zip`,
      );
    } finally {
      setExportingZip(false);
    }
  }

  function handleDownloadSingle(item: GeneratedArtifact) {
    const fileName = item.path.split('/').pop() ?? 'artifact.txt';
    const blob = new Blob([item.content], { type: 'text/plain;charset=utf-8' });
    triggerFileDownload(blob, fileName);
  }

  async function handleCopySingle(item: GeneratedArtifact) {
    try {
      await navigator.clipboard.writeText(item.content);
      setCopiedPath(item.path);
      window.setTimeout(() => {
        setCopiedPath((prev) => (prev === item.path ? null : prev));
      }, 1800);
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  }

  const hasRealStep = Boolean(occtState.solidStep && occtState.audit?.isValid);

  const gates = [
    {
      label: '1. Blueprint & GD&T Gate',
      pass: constraints.canUnlockCad,
      detail: `${constraints.dofStatus.replace(/_/g, ' ')} · ${spec.resolutionAuditLog.length} audit entries`,
    },
    {
      label: '2. OpenCASCADE 8.0 B-Rep CAD',
      pass: occtState.audit ? occtState.audit.isValid : metrology.topology.watertight,
      detail: occtState.audit
        ? `AP242 B-Rep (${occtState.audit.faceCount} faces) · ${occtState.audit.massGrams.toFixed(1)} g`
        : `Compiling OCCT 8.0 B-Rep · ${metrology.topology.massGrams.toFixed(1)} g`,
    },
    {
      label: '3. Metrology & Visual Diff',
      pass: metrology.overallPass,
      detail: `Section IoU ${metrology.sectionEdgeIou.toFixed(3)} · Δθ ${metrology.clockingDeltaDeg.toFixed(2)}°`,
    },
    {
      label: '4. Fluid Mesh & Solver Prep',
      pass: aero.mesh.gatePassed,
      detail: `${aero.mesh.totalCells.toLocaleString()} cells · Min J ${aero.mesh.minJacobian.toFixed(3)}`,
    },
  ];

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
      {/* LEFT RAIL: Verification Summary & Artifact Manifest */}
      <aside className="w-full lg:w-[390px] shrink-0 bg-[#111622] border-b lg:border-b-0 lg:border-r border-[#1E2636] flex flex-col overflow-y-auto divide-y divide-[#1E2636]">
        {/* Deterministic Gate Checklist */}
        <section className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Pipeline Verification Gates
            </h2>
            <span className="text-[11px] font-mono text-cyan-400">
              {spec.partNumber}
            </span>
          </div>

          <div className="space-y-2">
            {gates.map((g) => (
              <div
                key={g.label}
                className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] flex items-start justify-between gap-2"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="text-xs font-medium text-[#E8EDF5] truncate">
                    {g.label}
                  </div>
                  <div className="text-[11px] font-mono text-[#8E9BB0] tabular-nums truncate">
                    {g.detail}
                  </div>
                </div>
                <span
                  className={`inline-flex items-center gap-1 text-[11px] font-mono shrink-0 ${
                    g.pass ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {g.pass ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>PASS</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>WARN</span>
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>

          {occtState.status === 'ERROR' && (
            <div
              data-testid="export-occt-error-banner"
              className="p-2.5 rounded bg-rose-500/10 border border-rose-500/40 space-y-2 text-[11px]"
            >
              <div className="text-rose-200 leading-snug">
                {occtState.error || 'OpenCASCADE AP242 STEP compilation failed.'}
              </div>
              {onRetryOcctBuild && (
                <button
                  type="button"
                  onClick={onRetryOcctBuild}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/50 text-rose-100 text-[11px] font-medium transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Retry STEP Compilation</span>
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            disabled={exportingZip || occtState.status === 'COMPILING'}
            onClick={handleDownloadZip}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors disabled:opacity-60"
          >
            <PackageCheck className="w-4 h-4 shrink-0" />
            <span>
              {occtState.status === 'COMPILING'
                ? 'Compiling OpenCASCADE AP242 STEP...'
                : exportingZip
                  ? 'Bundling Engineering Package...'
                  : `Download Complete Bundle (.zip · ${artifacts.length} files)`}
            </span>
          </button>
        </section>

        {/* Artifact Manifest */}
        <section className="p-4 flex-1 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Generated Engineering Deliverables
            </h2>
            {hasRealStep && (
              <span className="text-[10px] font-mono text-emerald-400">
                AP242 B-Rep Ready
              </span>
            )}
          </div>

          <div
            data-testid="export-artifact-list"
            className="border border-[#1E2636] rounded divide-y divide-[#1A2233]"
          >
            {artifacts.map((art) => {
              const isSelected = art.path === selectedArtifact.path;
              return (
                <div
                  key={art.path}
                  className={`flex items-center justify-between gap-2 px-2.5 py-2 transition-colors ${
                    isSelected ? 'bg-[#1A2438]' : 'bg-[#0C101A] hover:bg-[#131A29]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedPath(art.path)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="text-xs font-medium text-[#E8EDF5] truncate">
                      {art.label}
                    </div>
                    <div className="text-[10.5px] font-mono text-[#8E9BB0] truncate">
                      {art.path} · {(art.content.length / 1024).toFixed(1)} KB
                    </div>
                  </button>

                  <button
                    type="button"
                    aria-label={`Download ${art.label}`}
                    onClick={() => handleDownloadSingle(art)}
                    className="p-1.5 rounded hover:bg-[#24314A] text-[#94A3B8] hover:text-cyan-300 transition-colors shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      </aside>

      {/* CENTER/RIGHT: Live Artifact File Content Previewer */}
      <main className="flex-1 min-w-0 flex flex-col bg-[#080C14] overflow-hidden">
        <div className="h-11 shrink-0 px-5 border-b border-[#1E2636] bg-[#0D111A] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 min-w-0">
            <FileCode2 className="w-4 h-4 text-cyan-400 shrink-0" />
            <span className="text-xs font-mono text-[#E8EDF5] truncate">
              {selectedArtifact.path}
            </span>
            <span className="text-[11px] font-mono text-[#64748B] shrink-0">
              · {selectedArtifact.category} · {previewInfo.totalLines.toLocaleString()} lines
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="export-copy-artifact-btn"
              onClick={() => void handleCopySingle(selectedArtifact)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#141C2B] hover:bg-[#1E2A42] border border-[#26334B] text-xs font-medium text-[#CBD5E1] whitespace-nowrap transition-colors"
            >
              {copiedPath === selectedArtifact.path ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-[#94A3B8]" />
                  <span>Copy</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => handleDownloadSingle(selectedArtifact)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#182133] hover:bg-[#212E47] border border-[#2A3852] text-xs font-medium text-[#E8EDF5] whitespace-nowrap transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-cyan-400" />
              <span>Download File</span>
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-5">
          <pre
            data-testid="export-artifact-preview"
            className="text-xs font-mono leading-relaxed text-[#CBD5E1] whitespace-pre"
          >
            {previewInfo.text}
          </pre>
        </div>
      </main>
    </div>
  );
}

