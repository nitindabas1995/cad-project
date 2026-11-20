import { useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Play, Pause, AlertTriangle } from 'lucide-react';
import {
  generateAnsysPreprocessScript,
  generateComsolImportScript,
  generateGmshGeo,
  generateLsDynaKeywordDeck,
  generateOpenFoamVelocityBC,
  generateSu2Config,
} from '../engine/exporters';
import { runParametricDoeSweep } from '../engine/doeSweep';
import {
  computeRadialAeroProfile,
  computeStructuralThermalFea,
  runMonteCarloYield,
} from '../engine/structuralDfm';
import type { OcctClientState } from '../engine/occtTypes';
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
  type FieldColormapMode,
  type ViewportDomainMode,
} from './CadViewport3D';

interface FluidMeshStageProps {
  spec: ExtractedBlueprintSpec;
  envelope: ToleranceEnvelope;
  meshConfig: MeshConfig;
  aeroReport: AeroThermalReport;
  occtState: OcctClientState;
  onChangeMeshConfig: (next: MeshConfig) => void;
  onUpdateOperatingConditions: (patch: Partial<OperatingConditions>) => void;
  onApplyFeatureValue: (key: string, value: number) => void;
  onProceedToExport: () => void;
}

export function FluidMeshStage({
  spec,
  envelope,
  meshConfig,
  aeroReport,
  occtState,
  onChangeMeshConfig,
  onUpdateOperatingConditions,
  onApplyFeatureValue,
  onProceedToExport,
}: FluidMeshStageProps) {
  const [domainMode, setDomainMode] = useState<ViewportDomainMode>('FLUID_CAVITY');
  const [surfaceField, setSurfaceField] = useState<FieldColormapMode>('ALLOY');
  const [showMeshOverlay, setShowMeshOverlay] = useState(true);
  const [animateStreamlines, setAnimateStreamlines] = useState(true);
  const [sectionCut, setSectionCut] = useState(0);
  const [inspectorTab, setInspectorTab] = useState<'UQ' | 'FEA' | 'MC' | 'DOE' | 'SOLVER'>('SOLVER');
  const [mcSpecBandPct, setMcSpecBandPct] = useState(3.0);
  const [doeFeatureKey, setDoeFeatureKey] = useState<string>(
    spec.features[0]?.key ?? 'shroud_od',
  );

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
              CAE Pre-Processor &amp; Fluid Domain
            </h2>
            <span className="text-[11px] font-mono text-cyan-400 tabular-nums">
              {occtState.audit
                ? `OCCT ${occtState.audit.fluidVolumeCm3.toFixed(1)} cm³`
                : 'B-Rep Prep'}
            </span>
          </div>
          <p className="text-[10.5px] leading-snug text-[#8E9BB0] bg-[#0B101C] border border-[#1E2636] rounded px-2.5 py-2">
            Prepares watertight AP242 B-Rep, Named Selections &amp; y+ mesh sizing for external 3D solvers (<span className="text-[#CBD5E1]">ANSYS, COMSOL, LS-DYNA, OpenFOAM</span>). In-app metrics are 1D pre-solve sanity checks.
          </p>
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

          {/* 3D Surface Field Colormap Mode */}
          <div className="space-y-1">
            <span className="text-[11px] text-[#8E9BB0]">3D Wall Field Overlay</span>
            <div className="grid grid-cols-4 gap-1 p-1 rounded bg-[#0A0D14] border border-[#1E2636]">
              {(
                [
                  { id: 'ALLOY', label: 'Off' },
                  { id: 'PRESSURE', label: 'Press' },
                  { id: 'TEMP', label: 'Temp' },
                  { id: 'STRESS', label: 'Stress' },
                ] as { id: FieldColormapMode; label: string }[]
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    setSurfaceField(f.id);
                    if (f.id !== 'ALLOY') setDomainMode('HYBRID_CUTAWAY');
                  }}
                  className={`py-1 text-[10px] font-mono rounded whitespace-nowrap transition-colors ${
                    surfaceField === f.id
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                      : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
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

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="fluid-section-cut" className="text-[#94A3B8]">
                Cavity Section Cutaway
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
        </section>

        {/* Title-Block Operating Conditions */}
        <section className="p-4 flex-1 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#CBD5E1]">
              Operating Conditions
            </h2>
            <span className="text-[11px] font-mono text-[#64748B]">
              {spec.operatingConditions.fluidMedium}
            </span>
          </div>

          <div className="space-y-2 text-xs">
            <div className="space-y-1">
              <div className="flex justify-between">
                <label htmlFor="op-temp" className="text-[#94A3B8]">Inlet Temp</label>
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

      {/* CENTER: 3D Extracted Fluid Cavity & Streamline Viewport */}
      <main className="flex-1 min-w-0 min-h-[380px] flex flex-col">
        <CadViewport3D
          spec={spec}
          envelope={envelope}
          domainMode={domainMode}
          displayMode="SHADED"
          fieldMode={surfaceField}
          showDatums={false}
          sectionCutPercent={sectionCut}
          showMeshOverlay={showMeshOverlay}
          meshDensity={meshConfig.density}
          animateStreamlines={animateStreamlines}
          occtState={occtState}
        />
      </main>

      {/* RIGHT INSPECTOR: 4 Single-Line Tabs [UQ & Mesh] | [FEA & Profile] | [Monte Carlo] | [CFD Files] */}
      <aside className="w-full lg:w-[390px] shrink-0 bg-[#111622] border-t lg:border-t-0 lg:border-l border-[#1E2636] flex flex-col overflow-hidden">
        <div
          className="h-10 shrink-0 px-2 border-b border-[#1E2636] flex items-center gap-1 bg-[#0D111A] overflow-x-auto"
          role="tablist"
          aria-label="Aero-thermal and structural analysis tabs"
        >
          {(
            [
              { id: 'SOLVER', label: 'Solver' },
              { id: 'DOE', label: 'DOE Pareto' },
              { id: 'UQ', label: '1D Sizing' },
              { id: 'FEA', label: '1D Stress' },
              { id: 'MC', label: 'Yield Cpk' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={inspectorTab === t.id}
              data-testid={`fluid-tab-${t.id.toLowerCase()}`}
              onClick={() => setInspectorTab(t.id)}
              className={`px-2 py-1.5 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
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
          {inspectorTab === 'UQ' && (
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

          {/* Track C #4: Coupled Structural-Thermal FEA & Hub-to-Shroud Radial Swirl Profile */}
          {inspectorTab === 'FEA' && (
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
                    <span className="text-[#8E9BB0]">Shroud ΔD (CTE {feaReport.cteUmPerMK} µm/mK)</span>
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

              {/* 11-Station Hub-to-Shroud Radial Velocity Profile SVG Chart */}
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
            </div>
          )}

          {/* Track C #6: 1,000-Sample Monte Carlo Tolerance Yield & Cp/Cpk Simulator */}
          {inspectorTab === 'MC' && (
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

          {inspectorTab === 'DOE' && (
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
