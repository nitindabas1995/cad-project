import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BENCHMARK_SPECS, cloneSpec } from './engine/benchmarks';
import {
  evaluateConstraints,
  resolveAmbiguity,
  updateFeatureNominal,
} from './engine/constraintSolver';
import { applyClosedLoopPatch, computeMetrologyAudit } from './engine/metrology';
import { computeAeroThermalReport } from './engine/aerothermal';
import {
  deleteProjectFromVault,
  loadLastActiveProjectId,
  loadSavedProjects,
  saveProjectToVault,
  type SavedProjectRecord,
} from './engine/projectStore';
import type { OcctClientState } from './engine/occtTypes';
import type { BuildAxis } from './engine/structuralDfm';
import type {
  CadProgramIR,
  DraftingStandard,
  ExtractedBlueprintSpec,
  MeshConfig,
  MetrologyViewMode,
  OperatingConditions,
  PipelineStage,
  ProjectionAngle,
  ToleranceEnvelope,
} from './engine/types';
import { TopPipelineBar } from './components/TopPipelineBar';
import { BlueprintStage } from './components/BlueprintStage';
import { CadStage } from './components/CadStage';
import type { FieldColormapMode } from './components/CadViewport3D';
import { MetrologyStage } from './components/MetrologyStage';
import { FluidMeshStage } from './components/FluidMeshStage';
import { ExportStage } from './components/ExportStage';
import { EngineeringChatDrawer } from './components/EngineeringChatDrawer';

function createInitialSpec(): {
  spec: ExtractedBlueprintSpec;
  initialStage: PipelineStage;
} {
  const params =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search)
      : null;
  const reqBench = params?.get('benchmark');
  if (reqBench) {
    const picked =
      reqBench === 'swirler'
        ? BENCHMARK_SPECS[0]
        : BENCHMARK_SPECS.find((b) => b.id === reqBench) ??
          BENCHMARK_SPECS.find((b) => b.id === 'xometry-lathe-v2') ??
          BENCHMARK_SPECS[0];
    const base = cloneSpec(picked);
    if (params?.get('autostart') === '1') {
      let cleared = base;
      for (const feat of base.features) {
        if (feat.status === 'AMBIGUOUS' || feat.status === 'CONFLICTING') {
          cleared = resolveAmbiguity(
            cleared,
            feat.id,
            feat.nominal,
            'Autostart pre-verified nominal sign-off',
            'Automated Test Harness',
          );
        }
      }
      return { spec: cleared, initialStage: 'cad' };
    }
    return { spec: base, initialStage: 'blueprint' };
  }

  // Restore last saved custom/edited project from persistent vault if available
  const saved = loadSavedProjects();
  const lastId = loadLastActiveProjectId();
  const restored = saved.find((r) => r.id === lastId)?.spec;
  const picked =
    restored ??
    BENCHMARK_SPECS.find((b) => b.id === 'xometry-lathe-v2') ??
    BENCHMARK_SPECS[0];
  const base = cloneSpec(picked);

  if (params?.get('autostart') === '1') {
    let cleared = base;
    for (const feat of base.features) {
      if (feat.status === 'AMBIGUOUS' || feat.status === 'CONFLICTING') {
        cleared = resolveAmbiguity(
          cleared,
          feat.id,
          feat.nominal,
          'Autostart pre-verified nominal sign-off',
          'Automated Test Harness',
        );
      }
    }
    return { spec: cleared, initialStage: 'cad' };
  }
  return { spec: base, initialStage: 'blueprint' };
}

const INITIAL_OCCT_STATE: OcctClientState = {
  status: 'IDLE',
  audit: null,
  solidMesh: null,
  fluidMesh: null,
  solidStep: null,
  fluidStep: null,
  error: null,
};

export default function App() {
  const initial = useMemo(() => createInitialSpec(), []);
  const [spec, setSpec] = useState<ExtractedBlueprintSpec>(initial.spec);
  const [activeStage, setActiveStage] = useState<PipelineStage>(initial.initialStage);
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(
    initial.spec.features.find((f) => f.status === 'AMBIGUOUS')?.id ??
      initial.spec.features[0]?.id ??
      null,
  );
  const [envelope, setEnvelope] = useState<ToleranceEnvelope>('NOMINAL');
  const [fieldMode, setFieldMode] = useState<FieldColormapMode>('ALLOY');
  const [buildAxis, setBuildAxis] = useState<BuildAxis>('Z_POS');
  const [metrologyView, setMetrologyView] = useState<MetrologyViewMode>('SECTION_A_A');
  const [iouThreshold, setIouThreshold] = useState(0.96);
  const [meshConfig, setMeshConfig] = useState<MeshConfig>({
    density: 'MEDIUM',
    boundaryLayers: 6,
    growthRate: 1.2,
    targetYPlus: 30,
    solverFormat: 'ANSYS',
  });
  const [occtState, setOcctState] = useState<OcctClientState>(INITIAL_OCCT_STATE);
  const [savedProjects, setSavedProjects] = useState<SavedProjectRecord[]>(() =>
    loadSavedProjects(),
  );
  const [cadEditHistory, setCadEditHistory] = useState<ExtractedBlueprintSpec[]>([]);
  const [chatOpen, setChatOpen] = useState(false);
  const occtAbortRef = useRef<AbortController | null>(null);
  const lastOcctKeyRef = useRef<string>('');

  // Auto-persist active blueprint, custom CAD programs, and audit log across reloads
  useEffect(() => {
    setSavedProjects(saveProjectToVault(spec));
  }, [spec]);

  // Deterministic derived engineering reports
  const constraints = useMemo(() => evaluateConstraints(spec), [spec]);
  const metrologyReport = useMemo(
    () => computeMetrologyAudit(spec, metrologyView, iouThreshold, envelope),
    [spec, metrologyView, iouThreshold, envelope],
  );
  const aeroReport = useMemo(
    () => computeAeroThermalReport(spec, meshConfig),
    [spec, meshConfig],
  );

  // Geometric signature for OpenCASCADE 8.0 B-Rep compilation cache
  const occtGeoSignature = useMemo(() => {
    return JSON.stringify({
      fam: spec.partFamily,
      env: envelope,
      clk: Number(spec.reconstructionClockingOffsetDeg.toFixed(2)),
      rho: spec.alloyDensityKgM3,
      feats: spec.features.map((f) => [f.key, f.nominal, f.tolPlus, f.tolMinus]),
      prog: spec.cadProgram ?? null,
    });
  }, [spec, envelope]);

  const fetchOcctBuild = useCallback(
    async (includeStep: boolean, signal?: AbortSignal) => {
      setOcctState((prev) => ({
        ...prev,
        status: 'COMPILING',
        error: null,
      }));
      try {
        const res = await fetch('/api/occt/build', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ spec, envelope, includeStep }),
          signal,
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'OpenCASCADE B-Rep build failed.');
        }
        lastOcctKeyRef.current = `${occtGeoSignature}|step:${includeStep ? '1' : '0'}`;
        setOcctState((prev) => ({
          status: 'READY',
          audit: data.audit,
          solidMesh: data.solidMesh,
          fluidMesh: data.fluidMesh,
          solidStep: includeStep ? data.solidStep ?? null : prev.solidStep,
          fluidStep: includeStep ? data.fluidStep ?? null : prev.fluidStep,
          error: null,
        }));
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setOcctState((prev) => ({
          ...prev,
          status: 'ERROR',
          error:
            err instanceof Error
              ? err.message
              : 'OpenCASCADE B-Rep compilation error.',
        }));
      }
    },
    [spec, envelope, occtGeoSignature],
  );

  // Live debounced OpenCASCADE 8.0 B-Rep compilation (also runs on Stage 1 for custom_program parts so the 2D blueprint projects live OCCT HLR)
  useEffect(() => {
    if (activeStage === 'blueprint' && spec.partFamily !== 'custom_program') return;
    const wantStep = activeStage === 'export';
    const targetKey = `${occtGeoSignature}|step:${wantStep ? '1' : '0'}`;
    // Skip re-fetch if we already built this exact geometry (with STEP if needed)
    if (
      lastOcctKeyRef.current === targetKey ||
      (!wantStep && lastOcctKeyRef.current === `${occtGeoSignature}|step:1`)
    ) {
      return;
    }

    // Clear stale STEP text whenever geometry signature changes
    const prevBaseKey = lastOcctKeyRef.current.split('|step:')[0];
    if (prevBaseKey !== occtGeoSignature) {
      setOcctState((prev) => ({ ...prev, solidStep: null, fluidStep: null }));
    }

    const timer = window.setTimeout(() => {
      occtAbortRef.current?.abort();
      const ctrl = new AbortController();
      occtAbortRef.current = ctrl;
      void fetchOcctBuild(wantStep, ctrl.signal);
    }, prevBaseKey === '' ? 50 : 320);

    return () => {
      window.clearTimeout(timer);
    };
  }, [activeStage, spec.partFamily, occtGeoSignature, fetchOcctBuild]);

  const handleEnsureOcctStep = useCallback(() => {
    occtAbortRef.current?.abort();
    const ctrl = new AbortController();
    occtAbortRef.current = ctrl;
    void fetchOcctBuild(true, ctrl.signal);
  }, [fetchOcctBuild]);

  const handleDownloadRealStep = useCallback(
    async (target: 'solid' | 'fluid') => {
      try {
        let stepText = target === 'fluid' ? occtState.fluidStep : occtState.solidStep;
        let fileName =
          target === 'fluid'
            ? `${spec.partNumber}_${envelope}_fluid_cavity.step`
            : `${spec.partNumber}_${envelope}_brep.step`;

        if (!stepText) {
          const res = await fetch('/api/occt/export-step', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ spec, envelope, target }),
          });
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data.error || 'STEP export failed.');
          }
          stepText = data.stepText as string;
          fileName = (data.fileName as string) || fileName;
        }

        const blob = new Blob([stepText], { type: 'application/step;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } catch (err) {
        setOcctState((prev) => ({
          ...prev,
          error: err instanceof Error ? err.message : 'STEP download failed.',
        }));
      }
    },
    [spec, envelope, occtState.solidStep, occtState.fluidStep],
  );

  function handleSelectBenchmark(id: string) {
    const found = BENCHMARK_SPECS.find((b) => b.id === id);
    if (!found) return;
    const fresh = cloneSpec(found);
    setSpec(fresh);
    setEnvelope('NOMINAL');
    const firstAmbig = fresh.features.find((f) => f.status === 'AMBIGUOUS');
    setSelectedFeatureId(firstAmbig ? firstAmbig.id : fresh.features[0]?.id ?? null);
    setActiveStage('blueprint');
  }

  function handleLoadUploadedSpec(newSpec: ExtractedBlueprintSpec) {
    setCadEditHistory([]);
    setSpec(newSpec);
    setEnvelope('NOMINAL');
    const firstAmbig = newSpec.features.find((f) => f.status === 'AMBIGUOUS');
    setSelectedFeatureId(firstAmbig ? firstAmbig.id : newSpec.features[0]?.id ?? null);
    setActiveStage('blueprint');
  }

  function handleLoadSynthesizedSpec(newSpec: ExtractedBlueprintSpec) {
    setCadEditHistory([]);
    setSpec(newSpec);
    setEnvelope('NOMINAL');
    setSelectedFeatureId(newSpec.features[0]?.id ?? null);
    setActiveStage('cad');
  }

  function handleApplyConversationalEdit(nextSpec: ExtractedBlueprintSpec) {
    setCadEditHistory((prev) => [cloneSpec(spec), ...prev].slice(0, 10));
    setSpec(nextSpec);
  }

  function handleUndoCadEdit() {
    setCadEditHistory((prev) => {
      if (prev.length === 0) return prev;
      const [latest, ...rest] = prev;
      setSpec(latest);
      return rest;
    });
  }

  function handleResolveAmbiguity(
    featureId: string,
    chosenValue: number,
    rationale: string,
  ) {
    setSpec((prev) => resolveAmbiguity(prev, featureId, chosenValue, rationale));
  }

  function handleUpdateStandard(std: DraftingStandard, proj: ProjectionAngle) {
    setSpec((prev) => ({
      ...prev,
      draftingStandard: std,
      projectionAngle: proj,
    }));
  }

  function handleLoadSavedProject(record: SavedProjectRecord) {
    const fresh = cloneSpec(record.spec);
    setCadEditHistory([]);
    setSpec(fresh);
    setEnvelope('NOMINAL');
    const firstAmbig = fresh.features.find((f) => f.status === 'AMBIGUOUS');
    setSelectedFeatureId(firstAmbig ? firstAmbig.id : fresh.features[0]?.id ?? null);
    setActiveStage('blueprint');
  }

  function handleDeleteSavedProject(id: string) {
    setSavedProjects(deleteProjectFromVault(id));
  }

  function handleUpdateFeature(key: string, value: number) {
    setSpec((prev) => updateFeatureNominal(prev, key, value));
  }

  function handleUpdateCadProgram(program: CadProgramIR) {
    setCadEditHistory((prev) => [cloneSpec(spec), ...prev].slice(0, 10));
    setSpec((prev) => ({
      ...prev,
      partFamily: 'custom_program',
      cadProgram: program,
    }));
  }

  function handleApplyAutoPatch() {
    setSpec((prev) => applyClosedLoopPatch(prev));
  }

  function handleUpdateOperatingConditions(patch: Partial<OperatingConditions>) {
    setSpec((prev) => ({
      ...prev,
      operatingConditions: {
        ...prev.operatingConditions,
        ...patch,
      },
    }));
  }

  function handleJumpToBlueprintFeature(featureId: string) {
    setSelectedFeatureId(featureId);
    setActiveStage('blueprint');
  }

  return (
    <div
      className="h-screen w-screen overflow-hidden flex flex-col bg-[#0A0D14] text-[#E8EDF5]"
      data-stage={activeStage}
      data-cad-unlocked={constraints.canUnlockCad ? 'true' : 'false'}
      data-metrology-pass={metrologyReport.overallPass ? 'true' : 'false'}
      data-occt-status={occtState.status}
    >
      <TopPipelineBar
        activeStage={activeStage}
        onSelectStage={setActiveStage}
        canUnlockCad={constraints.canUnlockCad}
        unresolvedCount={constraints.unresolvedAmbiguities + constraints.unresolvedConflicts}
        metrologyPassed={metrologyReport.overallPass}
        isChatOpen={chatOpen}
        onToggleChat={() => setChatOpen((prev) => !prev)}
        onQuickExport={() => setActiveStage('export')}
      />

      {activeStage === 'blueprint' && (
        <BlueprintStage
          spec={spec}
          constraints={constraints}
          selectedFeatureId={selectedFeatureId}
          savedProjects={savedProjects}
          occtState={occtState}
          onSelectFeatureId={setSelectedFeatureId}
          onSelectBenchmark={handleSelectBenchmark}
          onLoadSavedProject={handleLoadSavedProject}
          onDeleteSavedProject={handleDeleteSavedProject}
          onResolveAmbiguity={handleResolveAmbiguity}
          onUpdateStandard={handleUpdateStandard}
          onLoadUploadedSpec={handleLoadUploadedSpec}
          onLoadSynthesizedSpec={handleLoadSynthesizedSpec}
          onProceedToCad={() => constraints.canUnlockCad && setActiveStage('cad')}
        />
      )}

      {activeStage === 'cad' && (
        <CadStage
          spec={spec}
          envelope={envelope}
          fieldMode={fieldMode}
          buildAxis={buildAxis}
          occtState={occtState}
          canUndoCadEdit={cadEditHistory.length > 0}
          onChangeEnvelope={setEnvelope}
          onChangeFieldMode={setFieldMode}
          onChangeBuildAxis={setBuildAxis}
          onUpdateFeature={handleUpdateFeature}
          onUpdateCadProgram={handleUpdateCadProgram}
          onApplyConversationalEdit={handleApplyConversationalEdit}
          onUndoCadEdit={handleUndoCadEdit}
          onJumpToBlueprintFeature={handleJumpToBlueprintFeature}
          onDownloadRealStep={handleDownloadRealStep}
          onProceedToMetrology={() => setActiveStage('metrology')}
        />
      )}

      {activeStage === 'metrology' && (
        <MetrologyStage
          spec={spec}
          report={metrologyReport}
          viewMode={metrologyView}
          iouThreshold={iouThreshold}
          envelope={envelope}
          buildAxis={buildAxis}
          occtState={occtState}
          onChangeViewMode={setMetrologyView}
          onChangeIouThreshold={setIouThreshold}
          onChangeBuildAxis={setBuildAxis}
          onApplyAutoPatch={handleApplyAutoPatch}
          onProceedToFluid={() => setActiveStage('fluid')}
        />
      )}

      {activeStage === 'fluid' && (
        <FluidMeshStage
          spec={spec}
          envelope={envelope}
          meshConfig={meshConfig}
          aeroReport={aeroReport}
          occtState={occtState}
          onChangeMeshConfig={setMeshConfig}
          onUpdateOperatingConditions={handleUpdateOperatingConditions}
          onApplyFeatureValue={handleUpdateFeature}
          onProceedToExport={() => setActiveStage('export')}
        />
      )}

      {activeStage === 'export' && (
        <ExportStage
          spec={spec}
          constraints={constraints}
          metrology={metrologyReport}
          aero={aeroReport}
          meshConfig={meshConfig}
          envelope={envelope}
          occtState={occtState}
          onRequestOcctStep={handleEnsureOcctStep}
        />
      )}

      <EngineeringChatDrawer
        isOpen={chatOpen}
        onClose={() => setChatOpen(false)}
        spec={spec}
        envelope={envelope}
        activeStage={activeStage}
        occtState={occtState}
        aeroReport={aeroReport}
        onApplyConversationalEdit={handleApplyConversationalEdit}
      />
    </div>
  );
}

