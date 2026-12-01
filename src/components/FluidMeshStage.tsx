import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Download,
  Loader2,
  Play,
  Pause,
  AlertTriangle,
  Sparkles,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import {
  generateAnsysPreprocessScript,
  generateComsolImportScript,
  generateGmshGeo,
  generateLsDynaKeywordDeck,
  generateOpenFoamVelocityBC,
  generateSu2Config,
} from '../engine/exporters';
import { runParametricDoeSweep } from '../engine/doeSweep';
import { computeAxisymmetricMocReport } from '../engine/mocSolver';
import {
  generateSampleSolverExport,
  parseExternalSolverResults,
} from '../engine/solverFeedback';
import {
  computeRadialAeroProfile,
  computeStructuralThermalFea,
  runMonteCarloYield,
} from '../engine/structuralDfm';
import { runExternalSolverPreflightAudit } from '../engine/externalSolverPreflight';
import {
  computeAsmeGciVerification,
  generateGciThreeMeshStudyScript,
} from '../engine/gciMeshConvergence';
import type { CaeDefeatureTwinReport } from '../engine/caeDefeatureCompiler';
import { apiFetchJson } from '../engine/safeFetch';
import type { ExternalSolverReport, OcctClientState } from '../engine/occtTypes';
import type {
  AeroThermalReport,
  ExtractedBlueprintSpec,
  MeshConfig,
  MeshDensity,
  OperatingConditions,
  ToleranceEnvelope,
} from '../engine/types';
import {
  CadViewport3D,
  type ViewportDomainMode,
} from './CadViewport3D';

interface FluidMeshStageProps {
  spec: ExtractedBlueprintSpec;
  envelope: ToleranceEnvelope;
  meshConfig: MeshConfig;
  aeroReport: AeroThermalReport;
  occtState: OcctClientState;
  externalSolverReport: ExternalSolverReport | null;
  onChangeMeshConfig: (next: MeshConfig) => void;
  onUpdateOperatingConditions: (patch: Partial<OperatingConditions>) => void;
  onApplyFeatureValue: (key: string, value: number) => void;
  onLoadExternalSolverReport: (report: ExternalSolverReport | null) => void;
  onApplySolverRedesign: (report: ExternalSolverReport) => void;
  onProceedToExport: () => void;
}

export function FluidMeshStage({
  spec,
  envelope,
  meshConfig,
  aeroReport,
  occtState,
  externalSolverReport,
  onChangeMeshConfig,
  onUpdateOperatingConditions,
  onApplyFeatureValue,
  onLoadExternalSolverReport,
  onApplySolverRedesign,
  onProceedToExport,
}: FluidMeshStageProps) {
  const solverFileRef = useRef<HTMLInputElement | null>(null);
  const isFlowPart = aeroReport.isFlowPart;
  const hasVanes = aeroReport.hasVanes;
  const isNozzleFlowPart =
    isFlowPart && /nozzle|bell|laval|thruster/i.test(`${spec.partName} ${spec.cadProgram?.summary ?? ''}`);

  const [domainMode, setDomainMode] = useState<ViewportDomainMode>(
    isFlowPart ? 'FLUID_CAVITY' : 'HYBRID_CUTAWAY',
  );
  const [showMeshOverlay, setShowMeshOverlay] = useState(true);
  const [animateStreamlines, setAnimateStreamlines] = useState(isFlowPart);
  const [sectionCut, setSectionCut] = useState(0);
  const [inspectorTab, setInspectorTab] = useState<'SOLVER' | 'SCREENING' | 'FEEDBACK'>('SOLVER');
  const [screeningSubTab, setScreeningSubTab] = useState<'STRESS' | 'AERO' | 'MOC' | 'DOE' | 'YIELD'>(
    isFlowPart ? 'AERO' : 'STRESS',
  );
  const [solverUploadError, setSolverUploadError] = useState<string | null>(null);
  const [ambientBar, setAmbientBar] = useState(1.013);
  const [mcSpecBandPct, setMcSpecBandPct] = useState(3.0);
  const [doeFeatureKey, setDoeFeatureKey] = useState<string>(
    spec.features[0]?.key ?? 'shroud_od',
  );
  const [defeatureLoading, setDefeatureLoading] = useState(false);
  const [defeatureError, setDefeatureError] = useState<string | null>(null);
  const [defeatureReport, setDefeatureReport] = useState<CaeDefeatureTwinReport | null>(null);
  const [gciQuantity, setGciQuantity] = useState('Peak Von Mises Stress');
  const [gciUnit, setGciUnit] = useState('MPa');
  const [gciCoarse, setGciCoarse] = useState('248.4');
  const [gciMedium, setGciMedium] = useState('258.1');
  const [gciFine, setGciFine] = useState('262.9');
  const [gciRatio, setGciRatio] = useState('1.414');

  useEffect(() => {
    setDomainMode(isFlowPart ? 'FLUID_CAVITY' : 'HYBRID_CUTAWAY');
    setAnimateStreamlines(isFlowPart);
    setScreeningSubTab(isFlowPart ? 'AERO' : 'STRESS');
    setDoeFeatureKey(spec.features[0]?.key ?? 'shroud_od');
    setDefeatureReport(null);
    setDefeatureError(null);
  }, [spec.id, isFlowPart, spec.features]);

  async function handleCompileCaeDefeatureTwin() {
    if (defeatureLoading) return;
    setDefeatureLoading(true);
    setDefeatureError(null);
    try {
      const data = await apiFetchJson<{ report: CaeDefeatureTwinReport }>(
        '/api/cae-defeature-twin',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            spec,
            envelope,
            options: { maxFilletRadiusMm: 2.5, maxChamferMm: 2.5, suppressKeyways: true },
          }),
        },
      );
      setDefeatureReport(data.report);
    } catch (err) {
      setDefeatureError(
        err instanceof Error ? err.message : 'Dual-Twin CAE defeature compilation failed.',
      );
    } finally {
      setDefeatureLoading(false);
    }
  }

  function handleDownloadDefeaturedStep() {
    if (!defeatureReport?.defeaturedStepText) return;
    const blob = new Blob([defeatureReport.defeaturedStepText], { type: 'application/step' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${spec.partNumber}_CAE_DEFEATURED.step`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function handleDownloadGciStudyScript() {
    const scriptText = generateGciThreeMeshStudyScript(
      spec,
      meshConfig,
      aeroReport,
      occtState.audit ?? null,
      Number(gciRatio) || 1.4142,
    );
    const blob = new Blob([scriptText], { type: 'text/x-shellscript' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${spec.partNumber}_gci_3mesh_study.sh`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleSolverResultUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setSolverUploadError(null);
    try {
      const text = await file.text();
      const report = parseExternalSolverResults(
        text,
        file.name,
        spec,
        occtState.audit?.faceCatalog,
      );
      onLoadExternalSolverReport(report);
      setDomainMode('HYBRID_CUTAWAY');
    } catch (err) {
      setSolverUploadError(
        err instanceof Error ? err.message : 'Unable to parse external solver CSV/VTK/VTU/FRD.',
      );
    } finally {
      if (solverFileRef.current) solverFileRef.current.value = '';
    }
  }

  function handleLoadSampleSolver(
    preset: 'ANSYS_STRESS' | 'FLUENT_SEPARATION' | 'LSDYNA_STRAIN' | 'CALCULIX_FRD' | 'OPENFOAM_VTU',
  ) {
    setSolverUploadError(null);
    const { fileName, content } = generateSampleSolverExport(
      spec,
      preset,
      occtState.audit?.faceCatalog,
    );
    const report = parseExternalSolverResults(
      content,
      fileName,
      spec,
      occtState.audit?.faceCatalog,
    );
    onLoadExternalSolverReport(report);
    setDomainMode('HYBRID_CUTAWAY');
  }

  const feaReport = useMemo(
    () => computeStructuralThermalFea(spec, envelope),
    [spec, envelope],
  );
  const radialReport = useMemo(
    () => computeRadialAeroProfile(spec, envelope),
    [spec, envelope],
  );
  const mcReport = useMemo(
    () => runMonteCarloYield(spec, 1000, mcSpecBandPct),
    [spec, mcSpecBandPct],
  );
  const doeReport = useMemo(
    () => runParametricDoeSweep(spec, doeFeatureKey, meshConfig, 7),
    [spec, doeFeatureKey, meshConfig],
  );
  const mocReport = useMemo(
    () => computeAxisymmetricMocReport(spec, envelope, ambientBar),
    [spec, envelope, ambientBar],
  );
  const preflightReport = useMemo(
    () =>
      runExternalSolverPreflightAudit({
        spec,
        meshConfig,
        aero: aeroReport,
        occtAudit: occtState.audit ?? null,
        envelope,
      }),
    [spec, meshConfig, aeroReport, occtState.audit, envelope],
  );
  const gciReport = useMemo(
    () =>
      computeAsmeGciVerification({
        quantityLabel: gciQuantity,
        unit: gciUnit,
        phiCoarse: Number(gciCoarse),
        phiMedium: Number(gciMedium),
        phiFine: Number(gciFine),
        r21: Number(gciRatio) || 1.4142,
      }),
    [gciQuantity, gciUnit, gciCoarse, gciMedium, gciFine, gciRatio],
  );

  const solverPreview =
    meshConfig.solverFormat === 'ANSYS'
      ? generateAnsysPreprocessScript(spec, aeroReport, meshConfig, occtState.audit)
      : meshConfig.solverFormat === 'LS_DYNA'
        ? generateLsDynaKeywordDeck(spec, aeroReport)
        : meshConfig.solverFormat === 'COMSOL'
          ? generateComsolImportScript(spec, aeroReport)
          : meshConfig.solverFormat === 'SU2'
            ? generateSu2Config(spec, aeroReport)
            : `${generateGmshGeo(spec, meshConfig, aeroReport)}\n// --- OpenFOAM 0/U ---\n${generateOpenFoamVelocityBC(spec, aeroReport)}`;

  // Radial profile SVG coordinates (Vz and Vtheta normalized to shared velocity axis)
  const radialSvgData = useMemo(() => {
    const maxV = Math.max(
      10,
      ...radialReport.stations.flatMap((s) => [s.axialVelocityMs, s.tangentialVelocityMs]),
    );
    const vzPts = radialReport.stations
      .map((s) => {
        const x = 30 + s.rNorm * 265;
        const y = 92 - (s.axialVelocityMs / maxV) * 76;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const vtPts = radialReport.stations
      .map((s) => {
        const x = 30 + s.rNorm * 265;
        const y = 92 - (s.tangentialVelocityMs / maxV) * 76;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    return { maxV, vzPts, vtPts };
  }, [radialReport]);

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
      {/* LEFT RAIL: Fluid Domain, Field Overlay, Mesh Controls & Operating Conditions */}
      <aside className="w-full lg:w-[320px] shrink-0 bg-[#111622] border-b lg:border-b-0 lg:border-r border-[#1E2636] flex flex-col overflow-y-auto divide-y divide-[#1E2636]">
        {/* Domain & Visualization Controls */}
        <section className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              {isFlowPart ? 'CAE Pre-Processor & Fluid Domain' : 'Structural & Thermal FEA Prep'}
            </h2>
            <span className="text-[11px] font-mono text-cyan-400 tabular-nums">
              {isFlowPart && occtState.audit
                ? `OCCT ${occtState.audit.fluidVolumeCm3.toFixed(1)} cm³`
                : occtState.audit
                  ? `OCCT ${occtState.audit.volumeCm3.toFixed(1)} cm³`
                  : 'B-Rep Prep'}
            </span>
          </div>
          {!isFlowPart ? (
            <p
              data-testid="mechanical-part-cae-banner"
              className="text-[10.5px] leading-snug text-amber-200 bg-amber-500/10 border border-amber-500/35 rounded px-2.5 py-2"
            >
              Mechanical Part Mode — Prepares watertight AP242 B-Rep &amp; Structural/Thermal Named Selections for <span className="font-semibold">ANSYS Mechanical, COMSOL &amp; LS-DYNA</span>. Internal CFD streamlines &amp; vane screening are disabled.
            </p>
          ) : (
            <p className="text-[10.5px] leading-snug text-[#8E9BB0] bg-[#0B101C] border border-[#1E2636] rounded px-2.5 py-2">
              Prepares watertight AP242 B-Rep, Named Selections &amp; y+ mesh sizing for external 3D solvers (<span className="text-[#CBD5E1]">ANSYS, COMSOL, LS-DYNA, OpenFOAM</span>). In-app numbers are 1D pre-solve sanity checks.
            </p>
          )}
          {occtState.audit && (
            <div
              data-testid="brep-meshability-audit"
              className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums"
            >
              <div className="p-1.5 rounded bg-[#0A0D14] border border-[#1E2636]">
                <div className="text-[#64748B]">Meshability</div>
                <div className={occtState.audit.meshabilityGrade === 'SOLVER_READY' ? 'text-emerald-400 font-semibold' : 'text-amber-300 font-semibold'}>
                  {occtState.audit.meshabilityGrade === 'SOLVER_READY' ? 'READY' : 'CHECK'}
                </div>
              </div>
              <div className="p-1.5 rounded bg-[#0A0D14] border border-[#1E2636]">
                <div className="text-[#64748B]">Min Edge</div>
                <div className="text-[#E8EDF5] font-semibold">{occtState.audit.minEdgeLengthMm} mm</div>
              </div>
              <div className="p-1.5 rounded bg-[#0A0D14] border border-[#1E2636]">
                <div className="text-[#64748B]">Slivers</div>
                <div className={occtState.audit.sliverFaceCount === 0 ? 'text-emerald-400 font-semibold' : 'text-amber-300 font-semibold'}>
                  {occtState.audit.sliverFaceCount} faces
                </div>
              </div>
            </div>
          )}

          {isFlowPart && (
            <>
              <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Domain view mode">
                <button
                  type="button"
                  onClick={() => setDomainMode('FLUID_CAVITY')}
                  className={`py-1.5 px-2 rounded text-xs font-medium border whitespace-nowrap transition-colors ${
                    domainMode === 'FLUID_CAVITY'
                      ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300'
                      : 'bg-[#0A0D14] border-[#1E2636] text-[#94A3B8] hover:text-[#E8EDF5]'
                  }`}
                >
                  Negative Fluid
                </button>
                <button
                  type="button"
                  onClick={() => setDomainMode('HYBRID_CUTAWAY')}
                  className={`py-1.5 px-2 rounded text-xs font-medium border whitespace-nowrap transition-colors ${
                    domainMode === 'HYBRID_CUTAWAY'
                      ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300'
                      : 'bg-[#0A0D14] border-[#1E2636] text-[#94A3B8] hover:text-[#E8EDF5]'
                  }`}
                >
                  Solid + Fluid
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showMeshOverlay}
                    onChange={(e) => setShowMeshOverlay(e.target.checked)}
                    className="accent-cyan-500 w-4 h-4 rounded"
                  />
                  <span>Gmsh Surface Mesh</span>
                </label>

                <button
                  type="button"
                  onClick={() => setAnimateStreamlines((s) => !s)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium bg-[#182133] border border-[#2A3852] text-[#E8EDF5] hover:bg-[#202C44] whitespace-nowrap shrink-0 transition-colors"
                >
                  {animateStreamlines ? (
                    <>
                      <Pause className="w-3 h-3 text-cyan-400" />
                      <span>Pause Flow</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3 h-3 text-cyan-400" />
                      <span>Streamlines</span>
                    </>
                  )}
                </button>
              </div>
            </>
          )}

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="fluid-section-cut" className="text-[#94A3B8]">
                {isFlowPart ? 'Cavity Section Cutaway' : 'Solid Section Cutaway'}
              </label>
              <span className="font-mono tabular-nums text-[#E8EDF5]">
                {sectionCut}%
              </span>
            </div>
            <input
              id="fluid-section-cut"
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

        {/* Gmsh Discretization & Boundary Layer Controls */}
        <section className="p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Gmsh Volume &amp; Prism Layers
            </h2>
            <span
              className={`text-[11px] font-mono ${
                aeroReport.mesh.gatePassed ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {aeroReport.mesh.gatePassed ? 'GATE PASS' : 'REFINE MESH'}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1 p-1 rounded bg-[#0A0D14] border border-[#1E2636]">
            {(['COARSE', 'MEDIUM', 'FINE'] as MeshDensity[]).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onChangeMeshConfig({ ...meshConfig, density: d })}
                className={`py-1 text-[11px] font-mono rounded whitespace-nowrap transition-colors ${
                  meshConfig.density === d
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                    : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                }`}
              >
                {d}
              </button>
            ))}
          </div>

          {isFlowPart && (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="bl-layers" className="text-[#94A3B8]">
                    Prism Inflation Layers
                  </label>
                  <span className="font-mono tabular-nums text-[#E8EDF5]">
                    {meshConfig.boundaryLayers}
                  </span>
                </div>
                <input
                  id="bl-layers"
                  type="range"
                  min={3}
                  max={12}
                  step={1}
                  value={meshConfig.boundaryLayers}
                  onChange={(e) =>
                    onChangeMeshConfig({
                      ...meshConfig,
                      boundaryLayers: Number(e.target.value),
                    })
                  }
                  className="w-full accent-cyan-500"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="target-yplus" className="text-[#94A3B8]">
                    Target Wall y+
                  </label>
                  <span className="font-mono tabular-nums text-[#E8EDF5]">
                    {meshConfig.targetYPlus} (Δy₁ {aeroReport.nominal.firstCellHeightUm} µm)
                  </span>
                </div>
                <input
                  id="target-yplus"
                  type="range"
                  min={1}
                  max={60}
                  step={1}
                  value={meshConfig.targetYPlus}
                  onChange={(e) =>
                    onChangeMeshConfig({
                      ...meshConfig,
                      targetYPlus: Number(e.target.value),
                    })
                  }
                  className="w-full accent-cyan-500"
                />
              </div>
            </>
          )}
        </section>

        {/* Title-Block Operating Conditions */}
        <section className="p-4 flex-1 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              {isFlowPart ? 'Operating Conditions' : 'Thermal & Load Environment'}
            </h2>
            <span className="text-[11px] font-mono text-[#64748B]">
              {isFlowPart ? spec.operatingConditions.fluidMedium : spec.material.split(' ')[0]}
            </span>
          </div>

          <div className="space-y-2 text-xs">
            <div className="space-y-1">
              <div className="flex justify-between">
                <label htmlFor="op-temp" className="text-[#94A3B8]">
                  {isFlowPart ? 'Inlet Temp' : 'Operating Temp'}
                </label>
                <span className="font-mono tabular-nums text-[#E8EDF5]">
                  {spec.operatingConditions.inletTempK} K
                </span>
              </div>
              <input
                id="op-temp"
                type="range"
                min={80}
                max={950}
                step={5}
                value={spec.operatingConditions.inletTempK}
                onChange={(e) =>
                  onUpdateOperatingConditions({ inletTempK: Number(e.target.value) })
                }
                className="w-full accent-cyan-500"
              />
            </div>

            {isFlowPart && (
              <>
                <div className="space-y-1">
                  <div className="flex justify-between">
                    <label htmlFor="op-press" className="text-[#94A3B8]">Design Pressure</label>
                    <span className="font-mono tabular-nums text-[#E8EDF5]">
                      {spec.operatingConditions.designPressureBar.toFixed(1)} bar
                    </span>
                  </div>
                  <input
                    id="op-press"
                    type="range"
                    min={2}
                    max={80}
                    step={0.5}
                    value={spec.operatingConditions.designPressureBar}
                    onChange={(e) =>
                      onUpdateOperatingConditions({ designPressureBar: Number(e.target.value) })
                    }
                    className="w-full accent-cyan-500"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between">
                    <label htmlFor="op-mdot" className="text-[#94A3B8]">Mass Flow Rate</label>
                    <span className="font-mono tabular-nums text-[#E8EDF5]">
                      {spec.operatingConditions.massFlowKgS.toFixed(2)} kg/s
                    </span>
                  </div>
                  <input
                    id="op-mdot"
                    type="range"
                    min={0.1}
                    max={3.5}
                    step={0.05}
                    value={spec.operatingConditions.massFlowKgS}
                    onChange={(e) =>
                      onUpdateOperatingConditions({ massFlowKgS: Number(e.target.value) })
                    }
                    className="w-full accent-cyan-500"
                  />
                </div>
              </>
            )}
          </div>

          <div className="pt-2">
            <button
              type="button"
              onClick={onProceedToExport}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors"
            >
              <span>Review &amp; Export Package</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </section>
      </aside>

      {/* CENTER: 3D Extracted Fluid Cavity / Structural Solid Viewport */}
      <main className="flex-1 min-w-0 min-h-[380px] flex flex-col">
        <CadViewport3D
          spec={spec}
          envelope={envelope}
          domainMode={isFlowPart ? domainMode : 'SOLID'}
          displayMode="SHADED"
          fieldMode="ALLOY"
          showDatums={false}
          sectionCutPercent={sectionCut}
          showMeshOverlay={isFlowPart && showMeshOverlay}
          meshDensity={meshConfig.density}
          animateStreamlines={isFlowPart && animateStreamlines}
          occtState={occtState}
          solverHotspots={externalSolverReport?.hotspots}
        />
      </main>

      {/* RIGHT INSPECTOR: 3 Clean Tabs [Solver Setup] | [1D Screening] | [Solver Feedback] */}
      <aside className="w-full lg:w-[390px] shrink-0 bg-[#111622] border-t lg:border-t-0 lg:border-l border-[#1E2636] flex flex-col overflow-hidden">
        <div
          className="h-10 shrink-0 px-2 border-b border-[#1E2636] flex items-center gap-1 bg-[#0D111A]"
          role="tablist"
          aria-label="CAE pre-processing and screening tabs"
        >
          {(
            [
              { id: 'SOLVER', label: 'Solver Setup' },
              { id: 'SCREENING', label: '1D Screening' },
              { id: 'FEEDBACK', label: 'Solver Feedback' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={inspectorTab === t.id}
              data-testid={`fluid-tab-${t.id.toLowerCase()}`}
              onClick={() => setInspectorTab(t.id)}
              className={`flex-1 px-2 py-1.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
                inspectorTab === t.id
                  ? 'bg-[#1A2233] text-cyan-300'
                  : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {inspectorTab === 'SCREENING' && (
            <div className="space-y-4">
              {/* Part-Aware Sub-Selector inside 1D Screening */}
              <div className="flex flex-wrap gap-1 p-1 rounded bg-[#0A0D14] border border-[#1E2636]">
                {(
                  [
                    { id: 'STRESS', label: 'Stress / Thermal', show: true },
                    { id: 'AERO', label: 'Aero UQ', show: isFlowPart },
                    { id: 'MOC', label: '2D MOC', show: isNozzleFlowPart },
                    { id: 'DOE', label: 'DOE Pareto', show: true },
                    { id: 'YIELD', label: 'MC Yield', show: isFlowPart },
                  ] as const
                )
                  .filter((item) => item.show)
                  .map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      data-testid={`screening-sub-${sub.id.toLowerCase()}`}
                      onClick={() => setScreeningSubTab(sub.id)}
                      className={`flex-1 py-1 px-2 rounded text-[10.5px] font-mono whitespace-nowrap transition-colors ${
                        screeningSubTab === sub.id
                          ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                          : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                      }`}
                    >
                      {sub.label}
                    </button>
                  ))}
              </div>
            </div>
          )}

          {inspectorTab === 'SCREENING' && screeningSubTab === 'MOC' && isNozzleFlowPart && (
            <div className="space-y-4" data-testid="moc-contour-panel">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#E8EDF5]">
                  2D Axisymmetric MOC Flow Solver
                </h3>
                <span className="text-[10px] font-mono text-cyan-400">
                  γ = {mocReport.gamma} · {mocReport.chokedFlow ? 'CHOKED' : 'SUBSONIC'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] font-mono tabular-nums">
                <div className="p-2 rounded bg-[#0A0D14] border border-[#1E2636]">
                  <div className="text-[10px] text-[#8E9BB0]">Exit Mach (Me)</div>
                  <div className="text-sm font-semibold text-cyan-300">
                    M {mocReport.exitMach.toFixed(2)}
                  </div>
                  <div className="text-[9.5px] text-[#64748B]">
                    ε = {mocReport.areaExpansionRatio}:1
                  </div>
                </div>
                <div className="p-2 rounded bg-[#0A0D14] border border-[#1E2636]">
                  <div className="text-[10px] text-[#8E9BB0]">Thrust Coeff (Cf)</div>
                  <div className="text-sm font-semibold text-emerald-300">
                    {mocReport.thrustCoeffCf.toFixed(3)}
                  </div>
                  <div className="text-[9.5px] text-[#64748B]">
                    Pe = {mocReport.exitPressureBar.toFixed(2)} bar
                  </div>
                </div>
              </div>

              {/* Ambient Back-Pressure Control (Sea-Level vs High Altitude) */}
              <div className="p-2.5 rounded bg-[#0A0D14] border border-[#1E2636] space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#CBD5E1]">Ambient Back-Pressure (Pa)</span>
                  <span className="font-mono text-amber-300 tabular-nums">
                    {ambientBar.toFixed(2)} bar
                  </span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={2.0}
                  step={0.05}
                  value={ambientBar}
                  onChange={(e) => setAmbientBar(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
                <div className="flex items-center justify-between text-[10px] font-mono">
                  <span className="text-[#8E9BB0]">
                    Summerfield Pe/Pa = {mocReport.summerfieldRatioPePa.toFixed(2)}
                  </span>
                  <span
                    className={
                      mocReport.separationRisk === 'NO_SEPARATION'
                        ? 'text-emerald-400 font-semibold'
                        : mocReport.separationRisk === 'OVEREXPANDED_WARNING'
                          ? 'text-amber-300 font-semibold'
                          : 'text-rose-400 font-semibold'
                    }
                  >
                    {mocReport.separationRisk}
                  </span>
                </div>
              </div>

              {/* 2D Axisymmetric Mach Contour + C+/C- Characteristic Web SVG */}
              {(() => {
                const maxZ = Math.max(1, mocReport.stations[mocReport.stations.length - 1]?.zMm ?? 50);
                const maxR = Math.max(5, ...mocReport.stations.map((s) => s.wallRadiusMm));
                const W = 336;
                const H = 166;
                const cy = H / 2;
                const mapX = (z: number) => 18 + (z / maxZ) * (W - 36);
                const mapY = (r: number) => cy - (r / maxR) * (H * 0.37);
                const mapYBot = (r: number) => cy + (r / maxR) * (H * 0.37);

                const machColor = (m: number) => {
                  if (m < 0.6) return '#1D4ED8';
                  if (m < 0.98) return '#0891B2';
                  if (m < 1.35) return '#10B981';
                  if (m < 2.1) return '#F59E0B';
                  return '#EF4444';
                };

                const upperWall = mocReport.stations
                  .map((s) => `${mapX(s.zMm).toFixed(1)},${mapY(s.wallRadiusMm).toFixed(1)}`)
                  .join(' ');
                const lowerWall = mocReport.stations
                  .map((s) => `${mapX(s.zMm).toFixed(1)},${mapYBot(s.wallRadiusMm).toFixed(1)}`)
                  .join(' ');

                return (
                  <div className="rounded bg-[#070B12] border border-[#1E2636] p-2 space-y-1.5">
                    <div className="flex items-center justify-between text-[10px] font-mono text-[#8E9BB0]">
                      <span>Mach Field M(z,r) &amp; C+/C− Web</span>
                      <span className="text-emerald-300">
                        {mocReport.characteristics.length} Mach lines
                      </span>
                    </div>
                    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-40">
                      {/* Mach-colored axial ribbon slices */}
                      {mocReport.stations.slice(0, -1).map((s, idx) => {
                        const nxt = mocReport.stations[idx + 1];
                        const pts = [
                          `${mapX(s.zMm).toFixed(1)},${mapY(s.wallRadiusMm).toFixed(1)}`,
                          `${mapX(nxt.zMm).toFixed(1)},${mapY(nxt.wallRadiusMm).toFixed(1)}`,
                          `${mapX(nxt.zMm).toFixed(1)},${mapYBot(nxt.wallRadiusMm).toFixed(1)}`,
                          `${mapX(s.zMm).toFixed(1)},${mapYBot(s.wallRadiusMm).toFixed(1)}`,
                        ].join(' ');
                        return (
                          <polygon
                            key={`rib-${idx}`}
                            points={pts}
                            fill={machColor((s.machCenterline + nxt.machCenterline) / 2)}
                            fillOpacity={0.34}
                          />
                        );
                      })}
                      {/* Axis centerline */}
                      <line
                        x1="12"
                        y1={cy}
                        x2={W - 12}
                        y2={cy}
                        stroke="#475569"
                        strokeDasharray="5 3"
                        strokeWidth="0.9"
                      />
                      {/* C+ and C- Characteristic Mach Web (Upper & Mirrored Lower) */}
                      {mocReport.characteristics.map((ch, idx) => {
                        const upPts = ch.points
                          .map(([z, r]) => `${mapX(z).toFixed(1)},${mapY(r).toFixed(1)}`)
                          .join(' ');
                        const loPts = ch.points
                          .map(([z, r]) => `${mapX(z).toFixed(1)},${mapYBot(r).toFixed(1)}`)
                          .join(' ');
                        const stroke = ch.family === 'C_PLUS' ? '#34D399' : '#FBBF24';
                        return (
                          <g key={`ch-${idx}`}>
                            <polyline points={upPts} fill="none" stroke={stroke} strokeWidth="1" strokeOpacity="0.85" />
                            <polyline points={loPts} fill="none" stroke={stroke} strokeWidth="1" strokeOpacity="0.55" />
                          </g>
                        );
                      })}
                      {/* Nozzle / Passage Walls */}
                      <polyline points={upperWall} fill="none" stroke="#E2E8F0" strokeWidth="2" />
                      <polyline points={lowerWall} fill="none" stroke="#E2E8F0" strokeWidth="2" />
                      <text x="18" y="14" fill="#94A3B8" fontSize="8.5" fontFamily="monospace">
                        Inlet (P0={mocReport.stagnationPressureBar} bar)
                      </text>
                      <text x={W - 18} y="14" textAnchor="end" fill="#FBBF24" fontSize="8.5" fontFamily="monospace">
                        Exit M={mocReport.exitMach.toFixed(2)}
                      </text>
                    </svg>
                    <div className="flex items-center justify-between text-[9.5px] font-mono text-[#8E9BB0]">
                      <span className="text-blue-400">Subsonic</span>
                      <span className="text-emerald-400">Sonic M=1 (C+)</span>
                      <span className="text-amber-300">Supersonic (C−)</span>
                      <span className="text-rose-400">M &gt; 2.1</span>
                    </div>
                  </div>
                );
              })()}

              {/* Wall Static Pressure & Mach Station Table */}
              <div className="rounded bg-[#0A0D14] border border-[#1E2636] overflow-hidden">
                <table className="w-full text-[10px] font-mono tabular-nums">
                  <thead className="bg-[#0D1320] text-[#8E9BB0]">
                    <tr>
                      <th className="py-1.5 px-2 text-left">z (mm)</th>
                      <th className="py-1.5 px-2 text-right">R (mm)</th>
                      <th className="py-1.5 px-2 text-right">Mach</th>
                      <th className="py-1.5 px-2 text-right">P (bar)</th>
                      <th className="py-1.5 px-2 text-right">T (K)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#182030] text-[#CBD5E1]">
                    {mocReport.stations
                      .filter((_, i) => i === 0 || i === 7 || i === 12 || i === 18 || i === mocReport.stations.length - 1)
                      .map((st) => (
                        <tr key={st.zMm}>
                          <td className="py-1 px-2">{st.zMm.toFixed(1)}</td>
                          <td className="py-1 px-2 text-right">{st.wallRadiusMm.toFixed(1)}</td>
                          <td className="py-1 px-2 text-right text-cyan-300">{st.machCenterline.toFixed(2)}</td>
                          <td className="py-1 px-2 text-right">{st.staticPressureBar.toFixed(2)}</td>
                          <td className="py-1 px-2 text-right text-amber-300">{st.staticTempK.toFixed(0)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>

              <p className="text-[10px] leading-snug text-[#8E9BB0] bg-[#0B101C] border border-[#1E2636] rounded p-2">
                {mocReport.solverScopeNote}
              </p>
            </div>
          )}
          {inspectorTab === 'FEEDBACK' && (
            <div className="space-y-4" data-testid="solver-feedback-panel">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#E8EDF5]">
                    External Solver Results Feedback Loop
                  </h3>
                  <span className="text-[10px] font-mono text-cyan-400">
                    .FRD / .VTU / .VTK / .CSV
                  </span>
                </div>
                <p className="text-[11px] leading-snug text-[#94A3B8] bg-[#0B101C] border border-[#1E2636] rounded p-2.5">
                  Run true 3D CFD/FEM externally in <span className="text-[#E8EDF5] font-medium">OpenFOAM, CalculiX, ANSYS Mechanical/Fluent, COMSOL, or LS-DYNA</span> — then drop nodal results here to project hotspots onto exact OCCT B-Rep Faces + Semantic DNA and auto-mutate parameters.
                </p>

                <input
                  ref={solverFileRef}
                  type="file"
                  accept=".csv,.txt,.vtk,.vtu,.frd"
                  onChange={handleSolverResultUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  data-testid="btn-upload-solver-results"
                  onClick={() => solverFileRef.current?.click()}
                  className="w-full py-2 px-3 rounded bg-[#152035] hover:bg-[#1C2A45] border border-cyan-500/40 text-cyan-200 text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <Upload className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Import External Results (.FRD / .VTU / .VTK / .CSV)</span>
                </button>

                <div className="space-y-1">
                  <div className="text-[10px] font-mono text-[#64748B]">
                    Or load a face-anchored external solver export:
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      data-testid="sample-calculix-frd"
                      onClick={() => handleLoadSampleSolver('CALCULIX_FRD')}
                      className="py-1.5 px-1.5 rounded bg-[#0C101A] hover:bg-[#172136] border border-emerald-500/40 text-[10px] font-mono text-emerald-300 transition-colors"
                    >
                      CalculiX .frd
                    </button>
                    <button
                      type="button"
                      data-testid="sample-openfoam-vtu"
                      onClick={() => handleLoadSampleSolver('OPENFOAM_VTU')}
                      className="py-1.5 px-1.5 rounded bg-[#0C101A] hover:bg-[#172136] border border-sky-500/40 text-[10px] font-mono text-sky-300 transition-colors"
                    >
                      OpenFOAM .vtu
                    </button>
                    <button
                      type="button"
                      data-testid="sample-ansys-stress"
                      onClick={() => handleLoadSampleSolver('ANSYS_STRESS')}
                      className="py-1.5 px-1.5 rounded bg-[#0C101A] hover:bg-[#172136] border border-[#243047] text-[10px] font-mono text-amber-300 transition-colors"
                    >
                      ANSYS .csv
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      data-testid="sample-fluent-sep"
                      onClick={() => handleLoadSampleSolver('FLUENT_SEPARATION')}
                      className="py-1 px-1.5 rounded bg-[#0C101A] hover:bg-[#172136] border border-[#243047] text-[9.5px] font-mono text-cyan-300 transition-colors"
                    >
                      Fluent Separation .csv
                    </button>
                    <button
                      type="button"
                      data-testid="sample-lsdyna-strain"
                      onClick={() => handleLoadSampleSolver('LSDYNA_STRAIN')}
                      className="py-1 px-1.5 rounded bg-[#0C101A] hover:bg-[#172136] border border-[#243047] text-[9.5px] font-mono text-rose-300 transition-colors"
                    >
                      LS-DYNA Strain .csv
                    </button>
                  </div>
                </div>

                {solverUploadError && (
                  <p className="text-[11px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2.5 py-1.5">
                    {solverUploadError}
                  </p>
                )}
              </div>

              {externalSolverReport && (
                <div
                  data-testid="solver-feedback-report"
                  className="space-y-3 pt-2 border-t border-[#1E2636]"
                >
                  <div className="p-2.5 rounded bg-[#0C101A] border border-[#25334F] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono font-semibold text-cyan-300 truncate">
                        {externalSolverReport.solverKind.replace(/_/g, ' ')} ·{' '}
                        {externalSolverReport.nodeCount} nodes
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-semibold ${
                            externalSolverReport.verdict === 'REDESIGN_REQUIRED'
                              ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                              : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          }`}
                        >
                          {externalSolverReport.verdict}
                        </span>
                        <button
                          type="button"
                          aria-label="Clear imported solver report"
                          onClick={() => onLoadExternalSolverReport(null)}
                          className="p-0.5 text-[#64748B] hover:text-[#E8EDF5]"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono tabular-nums">
                      <div className="p-2 rounded bg-[#090D16] border border-[#1E2636]">
                        <div className="text-[10px] text-[#8E9BB0]">
                          Peak {externalSolverReport.fieldLabel}
                        </div>
                        <div className="text-sm font-semibold text-rose-400">
                          {externalSolverReport.maxVal} {externalSolverReport.unit}
                        </div>
                      </div>
                      <div className="p-2 rounded bg-[#090D16] border border-[#1E2636]">
                        <div className="text-[10px] text-[#8E9BB0]">Allowable Limit</div>
                        <div className="text-sm font-semibold text-emerald-400">
                          {externalSolverReport.allowableLimit} {externalSolverReport.unit}
                        </div>
                      </div>
                    </div>

                    <p className="text-[11px] text-[#CBD5E1] leading-snug">
                      {externalSolverReport.redesignAction.rationale}
                    </p>
                  </div>

                  {/* Top 3D Pinned Hotspots Table */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#CBD5E1]">
                        Pinned 3D Solver Hotspots ({externalSolverReport.hotspots.length})
                      </span>
                      <span className="text-[10px] font-mono text-rose-400">
                        Visible on 3D Model
                      </span>
                    </div>
                    <div className="border border-[#1E2636] rounded overflow-hidden">
                      <table className="w-full text-[10px] font-mono tabular-nums text-left">
                        <thead className="bg-[#0D111A] text-[#8E9BB0] border-b border-[#1E2636]">
                          <tr>
                            <th className="py-1.5 px-2">Projected OCCT Face &amp; DNA</th>
                            <th className="py-1.5 px-2 text-right">Value</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#1A2233] bg-[#0C101A]">
                          {externalSolverReport.hotspots.map((hs) => (
                            <tr key={hs.id}>
                              <td className="py-1.5 px-2 text-[#CBD5E1]">
                                <div className="truncate max-w-[190px]">{hs.regionLabel}</div>
                                <div className="text-[9px] text-[#64748B]">
                                  {hs.matchedFaceDna ? (
                                    <span className="text-emerald-400 mr-1.5">{hs.matchedFaceDna}</span>
                                  ) : null}
                                  ({hs.xMm}, {hs.yMm}, {hs.zMm}) mm
                                </div>
                              </td>
                              <td
                                className={`py-1.5 px-2 text-right font-semibold align-top whitespace-nowrap ${
                                  hs.severity === 'CRITICAL'
                                    ? 'text-rose-400'
                                    : hs.severity === 'WARNING'
                                      ? 'text-amber-300'
                                      : 'text-cyan-300'
                                }`}
                              >
                                {hs.value} {hs.unit}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* 1-Click Solver-Guided CAD Redesign -> 3D Boolean Diff */}
                  {externalSolverReport.redesignAction && (
                    <div className="p-3 rounded bg-emerald-500/10 border border-emerald-500/40 space-y-2">
                      <div className="text-[11px] font-semibold text-emerald-300">
                        Recommended CAD Redesign: {externalSolverReport.redesignAction.summary}
                      </div>
                      <p className="text-[10.5px] text-[#CBD5E1] leading-snug">
                        {externalSolverReport.redesignAction.rationale}
                      </p>
                      <button
                        type="button"
                        data-testid="btn-apply-solver-redesign"
                        onClick={() => onApplySolverRedesign(externalSolverReport)}
                        className="w-full py-2 px-3 rounded bg-emerald-500 hover:bg-emerald-400 text-[#071016] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Wand2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Apply Solver-Guided Redesign → 3D Diff</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* v17.0: ASME V&V 20-2009 Grid Convergence Index (GCI) Verifier */}
              <section
                data-testid="gci-verifier-panel"
                className="space-y-2.5 pt-3 border-t border-[#1E2636]"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#E8EDF5]">
                    ASME V&amp;V 20 Grid Convergence (GCI)
                  </h3>
                  <span
                    data-testid="gci-verdict-badge"
                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-semibold ${
                      gciReport.verdict === 'MESH_INDEPENDENT'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : gciReport.verdict === 'ACCEPTABLE_UNCERTAINTY'
                          ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                          : gciReport.verdict === 'REFINE_FURTHER'
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                    }`}
                  >
                    {gciReport.verdict}
                  </span>
                </div>
                <p className="text-[10.5px] text-[#8E9BB0] leading-snug">
                  Enter 3 external solver outputs (Coarse → Medium → Fine) to prove mesh independence via Richardson Extrapolation.
                </p>

                <div className="grid grid-cols-3 gap-1">
                  <button
                    type="button"
                    data-testid="gci-preset-stress"
                    onClick={() => {
                      setGciQuantity('Peak Von Mises Stress');
                      setGciUnit('MPa');
                      setGciCoarse('248.4');
                      setGciMedium('258.1');
                      setGciFine('262.9');
                      setGciRatio('1.414');
                    }}
                    className="py-1 px-1.5 rounded bg-[#0C101A] hover:bg-[#172136] border border-[#243047] text-[9.5px] font-mono text-emerald-300 transition-colors"
                  >
                    CalculiX MPa
                  </button>
                  <button
                    type="button"
                    data-testid="gci-preset-dp"
                    onClick={() => {
                      setGciQuantity('OpenFOAM Pressure Drop');
                      setGciUnit('bar');
                      setGciCoarse('1.842');
                      setGciMedium('1.715');
                      setGciFine('1.651');
                      setGciRatio('1.414');
                    }}
                    className="py-1 px-1.5 rounded bg-[#0C101A] hover:bg-[#172136] border border-[#243047] text-[9.5px] font-mono text-cyan-300 transition-colors"
                  >
                    OpenFOAM ΔP
                  </button>
                  <button
                    type="button"
                    data-testid="gci-preset-underresolved"
                    onClick={() => {
                      setGciQuantity('Peak Tip Stress');
                      setGciUnit('MPa');
                      setGciCoarse('180.0');
                      setGciMedium('224.0');
                      setGciFine('252.0');
                      setGciRatio('1.414');
                    }}
                    className="py-1 px-1.5 rounded bg-[#0C101A] hover:bg-[#172136] border border-[#243047] text-[9.5px] font-mono text-amber-300 transition-colors"
                  >
                    Under-Resolved
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1.5 text-[10.5px] font-mono">
                  <label className="space-y-0.5">
                    <span className="text-[9.5px] text-[#8E9BB0]">Coarse φ₃ ({gciUnit})</span>
                    <input
                      type="number"
                      step="any"
                      value={gciCoarse}
                      onChange={(e) => setGciCoarse(e.target.value)}
                      className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[#E8EDF5] tabular-nums focus:outline-none focus:border-cyan-500"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[9.5px] text-[#8E9BB0]">Medium φ₂ ({gciUnit})</span>
                    <input
                      type="number"
                      step="any"
                      value={gciMedium}
                      onChange={(e) => setGciMedium(e.target.value)}
                      className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[#E8EDF5] tabular-nums focus:outline-none focus:border-cyan-500"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[9.5px] text-[#8E9BB0]">Fine φ₁ ({gciUnit})</span>
                    <input
                      type="number"
                      step="any"
                      value={gciFine}
                      onChange={(e) => setGciFine(e.target.value)}
                      className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[#E8EDF5] tabular-nums focus:outline-none focus:border-cyan-500"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[9.5px] text-[#8E9BB0]">Refinement Ratio r</span>
                    <input
                      type="number"
                      step="0.01"
                      min="1.1"
                      max="4"
                      value={gciRatio}
                      onChange={(e) => setGciRatio(e.target.value)}
                      className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[#E8EDF5] tabular-nums focus:outline-none focus:border-cyan-500"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-1.5 font-mono text-[10.5px] tabular-nums">
                  <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0] text-[9.5px]">Observed Order p</div>
                    <div className="text-[#E8EDF5] font-semibold">
                      p = {gciReport.observedOrderP.toFixed(2)}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0] text-[9.5px]">Continuum φ_ext</div>
                    <div className="text-cyan-300 font-semibold">
                      {gciReport.extrapolatedContinuumPhi.toFixed(2)} {gciReport.unit}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0] text-[9.5px]">Fine Grid GCI₂₁</div>
                    <div
                      className={`font-semibold ${
                        gciReport.gciFinePct <= 3.0
                          ? 'text-emerald-400'
                          : gciReport.gciFinePct <= 8.0
                            ? 'text-amber-300'
                            : 'text-rose-400'
                      }`}
                    >
                      ±{gciReport.gciFinePct.toFixed(2)}%
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0] text-[9.5px]">Asymptotic Ratio</div>
                    <div
                      className={`font-semibold ${
                        gciReport.inAsymptoticRange ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {gciReport.asymptoticRangeRatio.toFixed(3)} {gciReport.inAsymptoticRange ? '(OK)' : '(Off)'}
                    </div>
                  </div>
                </div>

                <p className="text-[10px] text-[#94A3B8] leading-snug bg-[#0A0D14] border border-[#1E2636] rounded px-2 py-1.5">
                  {gciReport.summary}
                </p>
              </section>
            </div>
          )}
          {inspectorTab === 'SCREENING' && screeningSubTab === 'AERO' && isFlowPart && (
            <>
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#CBD5E1]">
                    MMC / LMC Aero-Thermal UQ Sweep
                  </h3>
                  <span className="text-[11px] font-mono text-amber-300 tabular-nums">
                    ΔA {aeroReport.areaDriftPercent > 0 ? '+' : ''}
                    {aeroReport.areaDriftPercent}%
                  </span>
                </div>

                <div className="overflow-x-auto border border-[#1E2636] rounded">
                  <table className="w-full text-[11px] font-mono tabular-nums text-left">
                    <thead className="bg-[#0D111A] text-[#8E9BB0] border-b border-[#1E2636]">
                      <tr>
                        <th className="py-1.5 px-2 font-medium">Metric</th>
                        <th className="py-1.5 px-2 text-right font-medium">MMC</th>
                        <th className="py-1.5 px-2 text-right font-medium text-cyan-300">Nom</th>
                        <th className="py-1.5 px-2 text-right font-medium">LMC</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1A2233] bg-[#0C101A] text-[#E8EDF5]">
                      <tr>
                        <td className="py-1.5 px-2 text-[#94A3B8]">Flow Area (mm²)</td>
                        <td className="py-1.5 px-2 text-right">{aeroReport.mmc.effectiveFlowAreaMm2}</td>
                        <td className="py-1.5 px-2 text-right text-cyan-300 font-semibold">{aeroReport.nominal.effectiveFlowAreaMm2}</td>
                        <td className="py-1.5 px-2 text-right">{aeroReport.lmc.effectiveFlowAreaMm2}</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 px-2 text-[#94A3B8]">Swirl No. (S)</td>
                        <td className="py-1.5 px-2 text-right">{aeroReport.mmc.swirlNumber}</td>
                        <td className="py-1.5 px-2 text-right text-cyan-300 font-semibold">{aeroReport.nominal.swirlNumber}</td>
                        <td className="py-1.5 px-2 text-right">{aeroReport.lmc.swirlNumber}</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 px-2 text-[#94A3B8]">ΔP Drop (bar)</td>
                        <td className="py-1.5 px-2 text-right text-amber-300">{aeroReport.mmc.pressureDropBar}</td>
                        <td className="py-1.5 px-2 text-right text-cyan-300 font-semibold">{aeroReport.nominal.pressureDropBar}</td>
                        <td className="py-1.5 px-2 text-right">{aeroReport.lmc.pressureDropBar}</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 px-2 text-[#94A3B8]">Axial Vel (m/s)</td>
                        <td className="py-1.5 px-2 text-right">{aeroReport.mmc.axialVelocityMs}</td>
                        <td className="py-1.5 px-2 text-right text-cyan-300 font-semibold">{aeroReport.nominal.axialVelocityMs}</td>
                        <td className="py-1.5 px-2 text-right">{aeroReport.lmc.axialVelocityMs}</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 px-2 text-[#94A3B8]">Throat Mach</td>
                        <td className="py-1.5 px-2 text-right">{aeroReport.mmc.throatMach}</td>
                        <td className="py-1.5 px-2 text-right text-cyan-300 font-semibold">{aeroReport.nominal.throatMach}</td>
                        <td className="py-1.5 px-2 text-right">{aeroReport.lmc.throatMach}</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 px-2 text-[#94A3B8]">Reynolds No.</td>
                        <td className="py-1.5 px-2 text-right">{(aeroReport.mmc.reynoldsNumber / 1000).toFixed(0)}k</td>
                        <td className="py-1.5 px-2 text-right text-cyan-300 font-semibold">{(aeroReport.nominal.reynoldsNumber / 1000).toFixed(0)}k</td>
                        <td className="py-1.5 px-2 text-right">{(aeroReport.lmc.reynoldsNumber / 1000).toFixed(0)}k</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="space-y-2.5 pt-2 border-t border-[#1E2636]">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#CBD5E1]">
                    Mesh Quality Gates (Gmsh)
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-mono ${
                      aeroReport.mesh.gatePassed ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {aeroReport.mesh.gatePassed ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>PASS</span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>LOW JACOBIAN</span>
                      </>
                    )}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                  <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0]">Total Cells</div>
                    <div className="text-sm font-semibold text-[#E8EDF5]">
                      {aeroReport.mesh.totalCells.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0]">Min Jacobian</div>
                    <div
                      className={`text-sm font-semibold ${
                        aeroReport.mesh.minJacobian >= 0.35
                          ? 'text-emerald-400'
                          : 'text-amber-400'
                      }`}
                    >
                      {aeroReport.mesh.minJacobian.toFixed(3)}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0]">Max Skewness</div>
                    <div className="text-sm font-semibold text-[#E8EDF5]">
                      {aeroReport.mesh.maxSkewness.toFixed(3)}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0]">Max Aspect Ratio</div>
                    <div className="text-sm font-semibold text-[#E8EDF5]">
                      {aeroReport.mesh.maxAspectRatio.toFixed(1)}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] text-[#8E9BB0]">
                    Scaled Jacobian Distribution
                  </div>
                  {aeroReport.mesh.qualityHistogram.map((bin) => (
                    <div
                      key={bin.bucket}
                      className="flex items-center gap-2 text-[10px] font-mono tabular-nums"
                    >
                      <span className="w-12 text-[#8E9BB0] shrink-0">{bin.bucket}</span>
                      <div className="flex-1 h-2 bg-[#0A0D14] rounded overflow-hidden">
                        <div
                          style={{ width: `${Math.min(100, bin.percent * 2)}%` }}
                          className={`h-full ${
                            bin.pass ? 'bg-cyan-500/80' : 'bg-amber-500'
                          }`}
                        />
                      </div>
                      <span className="w-10 text-right text-[#CBD5E1]">
                        {bin.percent.toFixed(1)}%
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}

          {/* 1D Pre-Solve Stress & Thermal Sanity Check + Optional Hub-to-Shroud Radial Swirl Profile */}
          {inspectorTab === 'SCREENING' && screeningSubTab === 'STRESS' && (
            <div className="space-y-4">
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#CBD5E1]">
                    1D Pre-Solve Stress &amp; Thermal Sanity Check
                  </h3>
                  <span
                    className={`text-[11px] font-mono font-semibold ${
                      feaReport.structuralPass ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    FoS {feaReport.factorOfSafety.toFixed(2)}x ({feaReport.structuralPass ? 'PASS' : 'LOW'})
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                  <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0]">Von Mises Peak</div>
                    <div className="text-base font-semibold text-amber-300 mt-0.5">
                      {feaReport.vonMisesStressMpa.toFixed(1)} MPa
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0]">Alloy σy({feaReport.operatingTempK}K)</div>
                    <div className="text-base font-semibold text-emerald-400 mt-0.5">
                      {feaReport.yieldStrengthAtTempMpa.toFixed(0)} MPa
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0]">Lamé Hoop σθ</div>
                    <div className="text-sm font-semibold text-[#E8EDF5] mt-0.5">
                      {feaReport.lameHoopStressMpa.toFixed(1)} MPa
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                    <div className="text-[#8E9BB0]">Thermal σth</div>
                    <div className="text-sm font-semibold text-[#E8EDF5] mt-0.5">
                      {feaReport.thermalStressMpa.toFixed(1)} MPa
                    </div>
                  </div>
                </div>

                <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] space-y-1 text-[11px]">
                  <div className="flex justify-between font-mono tabular-nums">
                    <span className="text-[#8E9BB0]">Envelope ΔD (CTE {feaReport.cteUmPerMK} µm/mK)</span>
                    <span className="text-cyan-300">
                      {feaReport.shroudThermalShiftMm >= 0 ? '+' : ''}
                      {feaReport.shroudThermalShiftMm.toFixed(3)} mm
                    </span>
                  </div>
                  <p className="text-[10.5px] text-[#94A3B8] leading-snug">
                    {feaReport.thermalNote}
                  </p>
                </div>
              </section>

              {/* 11-Station Hub-to-Shroud Radial Velocity Profile (only shown on vaned flow parts) */}
              {hasVanes && (
                <section className="space-y-2 pt-3 border-t border-[#1E2636]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-[#CBD5E1]">
                      Hub-to-Shroud Radial Profile
                    </h3>
                    <span
                      className={`text-[10px] font-mono ${
                        radialReport.vortexBreakdownDetected
                          ? 'text-cyan-300'
                          : 'text-[#8E9BB0]'
                      }`}
                    >
                      {radialReport.vortexBreakdownDetected
                        ? `CTRZ Active (S=${radialReport.swirlNumber})`
                        : `Attached Flow (S=${radialReport.swirlNumber})`}
                    </span>
                  </div>

                  <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] space-y-1.5">
                    <div className="flex items-center gap-3 text-[10px] font-mono">
                      <span className="text-cyan-400">━ Axial Vz (m/s)</span>
                      <span className="text-amber-400">━ Swirl Vθ (m/s)</span>
                    </div>
                    <svg viewBox="0 0 310 112" className="w-full h-[112px]" aria-label="Hub to shroud radial velocity profile">
                      <line x1="30" y1="16" x2="295" y2="16" stroke="#1E293B" strokeDasharray="3 3" strokeWidth="0.8" />
                      <line x1="30" y1="54" x2="295" y2="54" stroke="#1E293B" strokeDasharray="3 3" strokeWidth="0.8" />
                      <line x1="30" y1="92" x2="295" y2="92" stroke="#33486B" strokeWidth="1" />
                      <line x1="30" y1="12" x2="30" y2="92" stroke="#33486B" strokeWidth="1" />
                      <polyline fill="none" stroke="#22D3EE" strokeWidth="2" points={radialSvgData.vzPts} />
                      <polyline fill="none" stroke="#F59E0B" strokeWidth="2" points={radialSvgData.vtPts} />
                      <text x="26" y="18" textAnchor="end" fill="#64748B" fontSize="8" fontFamily="JetBrains Mono">
                        {radialSvgData.maxV.toFixed(0)}
                      </text>
                      <text x="26" y="92" textAnchor="end" fill="#64748B" fontSize="8" fontFamily="JetBrains Mono">
                        0
                      </text>
                      <text x="30" y="106" fill="#94A3B8" fontSize="8.5" fontFamily="JetBrains Mono">
                        Hub r*=0
                      </text>
                      <text x="295" y="106" textAnchor="end" fill="#94A3B8" fontSize="8.5" fontFamily="JetBrains Mono">
                        Shroud r*=1
                      </text>
                    </svg>
                    <p className="text-[10.5px] text-[#94A3B8] leading-snug">
                      {radialReport.recirculationNote}
                    </p>
                  </div>
                </section>
              )}
            </div>
          )}

          {/* 1,000-Sample Monte Carlo Tolerance Yield & Cp/Cpk Simulator (flow parts only) */}
          {inspectorTab === 'SCREENING' && screeningSubTab === 'YIELD' && isFlowPart && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#CBD5E1]">
                    1,000-Part Monte Carlo Tolerance Yield
                  </h3>
                  <span className="text-[11px] font-mono text-cyan-400">
                    N = {mcReport.sampleCount.toLocaleString()}
                  </span>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <label htmlFor="mc-spec-band" className="text-[#94A3B8]">
                      Flow-Bench ΔP Spec Band
                    </label>
                    <span className="font-mono tabular-nums text-[#E8EDF5]">
                      ±{mcSpecBandPct.toFixed(1)}%
                    </span>
                  </div>
                  <input
                    id="mc-spec-band"
                    type="range"
                    min={1.5}
                    max={5.0}
                    step={0.5}
                    value={mcSpecBandPct}
                    onChange={(e) => setMcSpecBandPct(Number(e.target.value))}
                    className="w-full accent-cyan-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 font-mono tabular-nums text-[11px]">
                <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                  <div className="text-[#8E9BB0] text-[10px]">Batch Yield</div>
                  <div
                    className={`text-base font-semibold mt-0.5 ${
                      mcReport.yieldPercent >= 95
                        ? 'text-emerald-400'
                        : mcReport.yieldPercent >= 85
                          ? 'text-amber-400'
                          : 'text-rose-400'
                    }`}
                  >
                    {mcReport.yieldPercent.toFixed(1)}%
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                  <div className="text-[#8E9BB0] text-[10px]">Process Cp</div>
                  <div className="text-base font-semibold text-[#E8EDF5] mt-0.5">
                    {mcReport.cp.toFixed(2)}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636]">
                  <div className="text-[#8E9BB0] text-[10px]">Process Cpk</div>
                  <div
                    className={`text-base font-semibold mt-0.5 ${
                      mcReport.cpk >= 1.33 ? 'text-emerald-400' : 'text-amber-300'
                    }`}
                  >
                    {mcReport.cpk.toFixed(2)}
                  </div>
                </div>
              </div>

              {/* ΔP Distribution Histogram */}
              <div className="p-3 rounded bg-[#0C101A] border border-[#1E2636] space-y-2">
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                  <span className="text-[#CBD5E1] font-sans font-medium">
                    ΔP Drop Distribution (bar)
                  </span>
                  <span className="text-cyan-300">
                    μ={mcReport.deltaPMeanBar} ± {mcReport.deltaPStdBar}
                  </span>
                </div>
                <div className="h-[88px] flex items-end gap-1 pt-2">
                  {(() => {
                    const maxC = Math.max(1, ...mcReport.deltaPHistogram.map((b) => b.count));
                    return mcReport.deltaPHistogram.map((b, i) => (
                      <div key={`dp-bin-${i}`} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                        <div
                          style={{ height: `${Math.max(4, (b.count / maxC) * 100)}%` }}
                          className={`w-full rounded-t-xs ${
                            b.inSpec ? 'bg-emerald-500/80' : 'bg-rose-500/80'
                          }`}
                          title={`${b.label} bar: ${b.count} parts`}
                        />
                      </div>
                    ));
                  })()}
                </div>
                <div className="flex justify-between text-[9.5px] font-mono text-[#64748B] tabular-nums">
                  <span>{mcReport.deltaPHistogram[0]?.label} bar</span>
                  <span>Green = In Spec · Rose = Reject</span>
                  <span>{mcReport.deltaPHistogram[mcReport.deltaPHistogram.length - 1]?.label} bar</span>
                </div>
              </div>

              {/* Swirl Number Distribution Histogram */}
              <div className="p-3 rounded bg-[#0C101A] border border-[#1E2636] space-y-2">
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                  <span className="text-[#CBD5E1] font-sans font-medium">
                    Swirl Number (S) Distribution
                  </span>
                  <span className="text-amber-300">
                    μ={mcReport.swirlMean} ± {mcReport.swirlStd}
                  </span>
                </div>
                <div className="h-[64px] flex items-end gap-1 pt-1">
                  {(() => {
                    const maxC = Math.max(1, ...mcReport.swirlHistogram.map((b) => b.count));
                    return mcReport.swirlHistogram.map((b, i) => (
                      <div key={`sw-bin-${i}`} className="flex-1 flex flex-col items-center h-full justify-end">
                        <div
                          style={{ height: `${Math.max(4, (b.count / maxC) * 100)}%` }}
                          className="w-full rounded-t-xs bg-cyan-500/75"
                          title={`S=${b.label}: ${b.count} parts`}
                        />
                      </div>
                    ));
                  })()}
                </div>
                <div className="flex justify-between text-[9.5px] font-mono text-[#64748B] tabular-nums">
                  <span>S={mcReport.swirlHistogram[0]?.label}</span>
                  <span>S={mcReport.swirlHistogram[mcReport.swirlHistogram.length - 1]?.label}</span>
                </div>
              </div>
            </div>
          )}

          {inspectorTab === 'SCREENING' && screeningSubTab === 'DOE' && (
            <div className="space-y-4" data-testid="doe-pareto-panel">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#CBD5E1]">
                    Parametric DOE &amp; Pareto Trade Study
                  </h3>
                  <span className="text-[10.5px] font-mono text-emerald-400">
                    {doeReport.paretoCount} Pareto Optimal
                  </span>
                </div>
                <label className="block space-y-1">
                  <span className="text-[11px] text-[#8E9BB0]">Sweep Design Parameter (±15%)</span>
                  <select
                    data-testid="doe-feature-select"
                    value={doeReport.featureKey}
                    onChange={(e) => setDoeFeatureKey(e.target.value)}
                    className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2.5 py-1.5 text-xs text-[#E8EDF5] focus:outline-none focus:border-cyan-500"
                  >
                    {spec.features.map((feat) => (
                      <option key={feat.key} value={feat.key}>
                        {feat.label} ({feat.nominal} {feat.unit})
                      </option>
                    ))}
                  </select>
                </label>
                <p className="text-[10.5px] font-mono text-cyan-300 bg-[#0B101C] border border-cyan-500/30 rounded px-2.5 py-1.5 leading-snug">
                  {doeReport.summaryNote}
                </p>
              </div>

              {/* Interactive Mass vs. Safety Factor Pareto Frontier SVG */}
              <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-mono text-[#8E9BB0]">
                  <span>Pareto Frontier: Mass (g) vs. Safety Factor</span>
                  <span className="text-emerald-400">● Pareto Optimal</span>
                </div>
                {(() => {
                  const masses = doeReport.variants.map((v) => v.massGrams);
                  const foss = doeReport.variants.map((v) => v.factorOfSafety);
                  const minM = Math.min(...masses);
                  const maxM = Math.max(...masses, minM + 1);
                  const minF = Math.min(...foss);
                  const maxF = Math.max(...foss, minF + 0.1);
                  const mapX = (m: number) => 36 + ((m - minM) / (maxM - minM)) * 250;
                  const mapY = (fos: number) => 94 - ((fos - minF) / (maxF - minF)) * 74;
                  const polyPts = doeReport.variants
                    .map((v) => `${mapX(v.massGrams).toFixed(1)},${mapY(v.factorOfSafety).toFixed(1)}`)
                    .join(' ');
                  return (
                    <svg viewBox="0 0 310 116" className="w-full h-[116px]" aria-label="Pareto trade study chart">
                      <line x1="36" y1="20" x2="292" y2="20" stroke="#1E293B" strokeDasharray="3 3" strokeWidth="0.8" />
                      <line x1="36" y1="57" x2="292" y2="57" stroke="#1E293B" strokeDasharray="3 3" strokeWidth="0.8" />
                      <line x1="36" y1="94" x2="292" y2="94" stroke="#33486B" strokeWidth="1" />
                      <line x1="36" y1="14" x2="36" y2="94" stroke="#33486B" strokeWidth="1" />
                      <polyline fill="none" stroke="#38BDF8" strokeOpacity="0.6" strokeWidth="1.5" points={polyPts} />
                      {doeReport.variants.map((v) => {
                        const cx = mapX(v.massGrams);
                        const cy = mapY(v.factorOfSafety);
                        const isRec = v.index === doeReport.recommendedIndex;
                        return (
                          <g key={`doe-pt-${v.index}`}>
                            <circle
                              cx={cx}
                              cy={cy}
                              r={isRec ? 5.5 : v.isParetoOptimal ? 4 : 3}
                              fill={isRec ? '#22D3EE' : v.isParetoOptimal ? '#10B981' : '#64748B'}
                              stroke={v.isBaseline ? '#F59E0B' : '#0A0D14'}
                              strokeWidth={v.isBaseline ? 1.8 : 1}
                            />
                          </g>
                        );
                      })}
                      <text x="32" y="22" textAnchor="end" fill="#64748B" fontSize="8" fontFamily="JetBrains Mono">
                        {maxF.toFixed(1)}x
                      </text>
                      <text x="32" y="95" textAnchor="end" fill="#64748B" fontSize="8" fontFamily="JetBrains Mono">
                        {minF.toFixed(1)}x
                      </text>
                      <text x="36" y="109" fill="#94A3B8" fontSize="8.5" fontFamily="JetBrains Mono">
                        {minM.toFixed(0)}g (Light)
                      </text>
                      <text x="292" y="109" textAnchor="end" fill="#94A3B8" fontSize="8.5" fontFamily="JetBrains Mono">
                        {maxM.toFixed(0)}g (Heavy)
                      </text>
                    </svg>
                  );
                })()}
              </div>

              {/* 7-Variant Sweep Table with 1-Click Apply */}
              <div className="overflow-x-auto border border-[#1E2636] rounded">
                <table className="w-full text-[10.5px] font-mono tabular-nums text-left">
                  <thead className="bg-[#0D111A] text-[#8E9BB0] border-b border-[#1E2636]">
                    <tr>
                      <th className="py-1.5 px-2 font-medium">Value</th>
                      <th className="py-1.5 px-1.5 text-right font-medium">Mass</th>
                      <th className="py-1.5 px-1.5 text-right font-medium">FoS</th>
                      <th className="py-1.5 px-1.5 text-right font-medium">ΔP</th>
                      <th className="py-1.5 px-2 text-right font-medium">CAD</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1A2233] bg-[#0C101A] text-[#E8EDF5]">
                    {doeReport.variants.map((v) => {
                      const isRec = v.index === doeReport.recommendedIndex;
                      return (
                        <tr
                          key={`doe-row-${v.index}`}
                          className={isRec ? 'bg-cyan-500/10' : ''}
                        >
                          <td className="py-1.5 px-2">
                            <span className={isRec ? 'text-cyan-300 font-semibold' : ''}>
                              {v.parameterValue}
                            </span>
                            <span className="text-[#64748B] ml-1 text-[9.5px]">
                              {v.isBaseline ? 'BASE' : `${v.deltaPercent > 0 ? '+' : ''}${v.deltaPercent}%`}
                            </span>
                          </td>
                          <td className="py-1.5 px-1.5 text-right">{v.massGrams}g</td>
                          <td
                            className={`py-1.5 px-1.5 text-right font-semibold ${
                              v.isParetoOptimal ? 'text-emerald-400' : 'text-[#CBD5E1]'
                            }`}
                          >
                            {v.factorOfSafety}x
                          </td>
                          <td className="py-1.5 px-1.5 text-right text-[#94A3B8]">
                            {v.pressureDropBar}
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            <button
                              type="button"
                              data-testid={`doe-apply-${v.index}`}
                              disabled={v.isBaseline}
                              onClick={() => onApplyFeatureValue(doeReport.featureKey, v.parameterValue)}
                              className={`px-1.5 py-0.5 rounded text-[9.5px] font-semibold transition-colors ${
                                v.isBaseline
                                  ? 'text-[#64748B] cursor-default'
                                  : 'bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-500/40 text-cyan-200'
                              }`}
                            >
                              {v.isBaseline ? 'Active' : 'Apply'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {inspectorTab === 'SOLVER' && (
            <div className="space-y-4">
              {/* v17.0: Multi-Solver Pre-Flight Gatekeeper & Opposite-Wall Prism Collision Verifier */}
              <section
                data-testid="solver-preflight-panel"
                className="space-y-2.5 pb-3 border-b border-[#1E2636]"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#E8EDF5]">
                    Multi-Solver Pre-Flight Gatekeeper
                  </h3>
                  <span
                    data-testid="solver-preflight-verdict"
                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-semibold ${
                      preflightReport.verdict === 'FLIGHT_READY'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : preflightReport.verdict === 'WARNINGS'
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                          : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                    }`}
                  >
                    {preflightReport.verdict} · {preflightReport.overallScore}/100
                  </span>
                </div>

                {/* 6 External Solver Deck Health Matrix */}
                <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px] tabular-nums">
                  {preflightReport.solverChecks.map((chk) => (
                    <div
                      key={chk.solver}
                      title={chk.findings.join(' ')}
                      className="px-2 py-1.5 rounded bg-[#0C101A] border border-[#1E2636] flex items-center justify-between gap-1"
                    >
                      <span className="text-[#CBD5E1] truncate">{chk.solver}</span>
                      <span
                        className={`font-semibold shrink-0 ${
                          chk.status === 'PASS'
                            ? 'text-emerald-400'
                            : chk.status === 'WARN'
                              ? 'text-amber-300'
                              : 'text-rose-400'
                        }`}
                      >
                        {chk.checksPassed}/{chk.checksTotal}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Opposite-Wall Boundary-Layer Prism Stack Clearance */}
                <div className="p-2.5 rounded bg-[#0A0D14] border border-[#1E2636] space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] font-mono tabular-nums">
                    <span className="text-[#94A3B8]">Dual-Wall Prism Stack vs Gap</span>
                    <span
                      className={
                        preflightReport.prismCheck.status === 'PASS'
                          ? 'text-emerald-400 font-semibold'
                          : preflightReport.prismCheck.status === 'WARN'
                            ? 'text-amber-300 font-semibold'
                            : 'text-rose-400 font-semibold'
                      }
                    >
                      {preflightReport.prismCheck.dualWallThicknessMm.toFixed(2)} /{' '}
                      {preflightReport.prismCheck.estimatedPassageGapMm.toFixed(1)} mm (
                      {preflightReport.prismCheck.gapFillPct}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded bg-[#151D2E] overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        preflightReport.prismCheck.status === 'PASS'
                          ? 'bg-emerald-500'
                          : preflightReport.prismCheck.status === 'WARN'
                            ? 'bg-amber-400'
                            : 'bg-rose-500'
                      }`}
                      style={{
                        width: `${Math.min(100, Math.max(3, preflightReport.prismCheck.gapFillPct))}%`,
                      }}
                    />
                  </div>
                  <p className="text-[10px] text-[#94A3B8] leading-snug">
                    {preflightReport.prismCheck.note}
                  </p>
                </div>

                {preflightReport.recommendedMeshPatch && (
                  <button
                    type="button"
                    data-testid="btn-autofix-prism-mesh"
                    onClick={() =>
                      onChangeMeshConfig({
                        ...meshConfig,
                        ...preflightReport.recommendedMeshPatch,
                      })
                    }
                    className="w-full py-1.5 px-2.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/45 text-amber-200 text-[11px] font-mono font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Wand2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Auto-Tune Mesh for Zero Prism Collision</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="btn-download-gci-script"
                  onClick={handleDownloadGciStudyScript}
                  className="w-full py-1.5 px-2.5 rounded bg-[#0C101A] hover:bg-[#172136] border border-[#243047] text-[#CBD5E1] text-[10.5px] font-mono inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span>Download ASME 3-Mesh GCI Study (.sh)</span>
                </button>
              </section>

              {/* v15.0: Real OCCT 8.0 B-Rep External-Solver Pre-Meshing Health Audit */}
              {occtState.audit?.mesherReadiness && (
                <section
                  data-testid="external-mesher-readiness-panel"
                  className="space-y-2 pb-3 border-b border-[#1E2636]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[#CBD5E1]">
                      OCCT B-Rep Mesher Readiness
                    </h3>
                    <span
                      className={`text-[10.5px] font-mono font-semibold ${
                        occtState.audit.mesherReadiness.readiness === 'MESHER_READY'
                          ? 'text-emerald-400'
                          : occtState.audit.mesherReadiness.readiness === 'NEEDS_DEFEATURING'
                            ? 'text-amber-300'
                            : 'text-rose-400'
                      }`}
                    >
                      Grade {occtState.audit.mesherReadiness.grade} · {occtState.audit.mesherReadiness.score}/100
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 font-mono text-[10.5px] tabular-nums">
                    <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                      <div className="text-[#8E9BB0] text-[9.5px]">Sliver / Micro Faces</div>
                      <div className="text-[#E8EDF5] font-semibold">
                        {occtState.audit.mesherReadiness.sliverFaceCount} / {occtState.audit.mesherReadiness.microFaceCount}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                      <div className="text-[#8E9BB0] text-[9.5px]">Gmsh h_min / h_max</div>
                      <div className="text-cyan-300 font-semibold">
                        {occtState.audit.mesherReadiness.recommendedGmshMinMm}–{occtState.audit.mesherReadiness.recommendedGmshMaxMm} mm
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                      <div className="text-[#8E9BB0] text-[9.5px]">snappyHexMesh Lvl</div>
                      <div className="text-[#E8EDF5] font-semibold">
                        ({occtState.audit.mesherReadiness.recommendedSnappyLevels[0]} {occtState.audit.mesherReadiness.recommendedSnappyLevels[1]}) · {occtState.audit.mesherReadiness.recommendedCalculixElement}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[#0C101A] border border-[#1E2636]">
                      <div className="text-[#8E9BB0] text-[9.5px]">Worst Tri Aspect</div>
                      <div className="text-[#E8EDF5] font-semibold">
                        {occtState.audit.mesherReadiness.worstTriangleAspectRatio.toFixed(1)}× ({occtState.audit.mesherReadiness.featureGradingRatio}:1)
                      </div>
                    </div>
                  </div>
                  <div className="space-y-1">
                    {occtState.audit.mesherReadiness.findings.map((finding, idx) => (
                      <p
                        key={idx}
                        className="text-[10px] text-[#94A3B8] leading-snug bg-[#0A0D14] border border-[#1E2636] rounded px-2 py-1"
                      >
                        {finding}
                      </p>
                    ))}
                  </div>
                </section>
              )}

              {/* v16.0 Breakthrough 2: Dual-Twin Automatic CAE Defeaturing Compiler for External Solvers */}
              <section
                data-testid="cae-defeature-twin-panel"
                className="space-y-2 pb-3 border-b border-[#1E2636]"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Dual-Twin CAE Defeaturing</span>
                  </h3>
                  <span className="text-[9.5px] font-mono text-cyan-300">AP242 Twin</span>
                </div>
                <p className="text-[10px] text-[#8E9BB0] leading-snug">
                  Suppresses cosmetic fillets, micro-chamfers &amp; keyways in OCCT 8.0 to export a
                  mesher-clean STEP twin for OpenFOAM / Gmsh / CalculiX / ANSYS.
                </p>
                <button
                  type="button"
                  data-testid="btn-compile-cae-twin"
                  disabled={defeatureLoading}
                  onClick={() => void handleCompileCaeDefeatureTwin()}
                  className="w-full py-1.5 px-2.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/45 text-cyan-200 text-[11px] font-mono font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {defeatureLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>Compiling CAE-Clean STEP Twin...</span>
                    </>
                  ) : (
                    <span>Compile CAE-Clean Defeatured Twin</span>
                  )}
                </button>
                {defeatureError && (
                  <p className="text-[10px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                    {defeatureError}
                  </p>
                )}
                {defeatureReport && (
                  <div
                    data-testid="cae-defeature-twin-result"
                    className="p-2.5 rounded bg-[#0A0D14] border border-cyan-500/35 space-y-2 font-mono text-[10px] tabular-nums"
                  >
                    <div className="grid grid-cols-2 gap-1.5">
                      <div className="p-1.5 rounded bg-[#0E131F] border border-[#1E2636]">
                        <div className="text-[#8E9BB0] text-[9px]">Faces (Mfg → CAE)</div>
                        <div className="text-[#E8EDF5] font-semibold">
                          {defeatureReport.manufacturingTwin.faceCount} →{' '}
                          {defeatureReport.caeCleanTwin.faceCount}
                          {defeatureReport.faceReductionPct > 0 && (
                            <span className="text-emerald-400 ml-1">
                              (-{defeatureReport.faceReductionPct}%)
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="p-1.5 rounded bg-[#0E131F] border border-[#1E2636]">
                        <div className="text-[#8E9BB0] text-[9px]">Volume ΔV / Grade</div>
                        <div className="text-emerald-400 font-semibold">
                          Δ{defeatureReport.volumeDeltaPct}% · Grade {defeatureReport.caeCleanTwin.mesherGrade}
                        </div>
                      </div>
                    </div>
                    <p className="text-[10px] font-sans text-[#94A3B8] leading-snug">
                      {defeatureReport.summary}
                    </p>
                    {defeatureReport.defeaturedStepText.length > 100 && (
                      <button
                        type="button"
                        data-testid="btn-download-defeatured-step"
                        onClick={handleDownloadDefeaturedStep}
                        className="w-full py-1.5 px-2 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-200 text-[10.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Download className="w-3.5 h-3.5 shrink-0" />
                        <span>Download CAE-Clean AP242 .STEP</span>
                      </button>
                    )}
                  </div>
                )}
              </section>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#CBD5E1]">
                  Invariant Semantic Boundary Patches
                </h3>
                <div className="space-y-1.5">
                  {aeroReport.patches.map((patch) => (
                    <div
                      key={patch.name}
                      className="p-2 rounded bg-[#0C101A] border border-[#1E2636] flex items-center justify-between text-[11px] font-mono"
                    >
                      <span className="text-[#E8EDF5] flex items-center gap-2 truncate">
                        <span
                          className="w-2 h-2 rounded-xs shrink-0"
                          style={{ backgroundColor: patch.colorHex }}
                        />
                        <span className="truncate">{patch.name}</span>
                      </span>
                      <span className="text-[#8E9BB0] tabular-nums shrink-0">
                        {patch.areaMm2} mm²
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5 pt-2 border-t border-[#1E2636]">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#CBD5E1]">
                    External Solver Pre-Processor Decks
                  </h3>
                  <span className="text-[10px] font-mono text-emerald-400">
                    AP242 Named Faces
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1 p-1 rounded bg-[#0A0D14] border border-[#1E2636]">
                  {(
                    [
                      { id: 'ANSYS', label: 'ANSYS' },
                      { id: 'LS_DYNA', label: 'LS-DYNA' },
                      { id: 'COMSOL', label: 'COMSOL' },
                      { id: 'OPENFOAM', label: 'FOAM' },
                      { id: 'SU2', label: 'SU2' },
                    ] as const
                  ).map((fmt) => (
                    <button
                      key={fmt.id}
                      type="button"
                      onClick={() =>
                        onChangeMeshConfig({ ...meshConfig, solverFormat: fmt.id })
                      }
                      className={`py-1.5 text-[10px] font-mono rounded whitespace-nowrap transition-colors ${
                        meshConfig.solverFormat === fmt.id
                          ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                          : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                      }`}
                    >
                      {fmt.label}
                    </button>
                  ))}
                </div>
                <pre
                  data-testid="solver-deck-preview"
                  className="p-3 rounded bg-[#0A0D14] border border-[#1E2636] text-[10.5px] font-mono text-[#CBD5E1] whitespace-pre overflow-x-auto leading-relaxed"
                >
                  {solverPreview}
                </pre>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
