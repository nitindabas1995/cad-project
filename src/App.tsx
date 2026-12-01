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
import JSZip from 'jszip';
import type {
  ExternalSolverReport,
  OcctAssemblyClientState,
  OcctBrepAudit,
  OcctBrepFaceInfo,
  OcctClientState,
  OcctDiffClientState,
  OcctNamedBodyMesh,
  OcctTessellatedMesh,
  SolverBoundaryTag,
} from './engine/occtTypes';
import type { FaceAnchoredEditRequest } from './engine/spatialBrepCopilot';
import {
  makeHistoryCacheSuffix,
  setRollbackStep,
  toggleSuppressedStep,
  type NormalizedFeatureHistoryConfig,
} from './engine/featureHistory';
import { applySolverRedesignToSpec } from './engine/solverFeedback';
import {
  rebindBoundaryTagsAcrossTopologyChange,
  type BoundaryTagRebindReport,
} from './engine/semanticBrepDna';
import { apiFetchJson } from './engine/safeFetch';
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
  bodyMeshes: null,
  solidStep: null,
  fluidStep: null,
  error: null,
};

const INITIAL_ASSEMBLY_STATE: OcctAssemblyClientState = {
  status: 'IDLE',
  audit: null,
  components: [],
  assemblyStep: null,
  error: null,
};

const INITIAL_DIFF_STATE: OcctDiffClientState = {
  status: 'IDLE',
  audit: null,
  addedMesh: null,
  removedMesh: null,
  unchangedMesh: null,
  error: null,
};

const EMPTY_FEATURE_HISTORY: NormalizedFeatureHistoryConfig = {
  rollbackStepIndex: null,
  suppressedSteps: [],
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
  const [assemblyMode, setAssemblyMode] = useState(false);
  const [explodePercent, setExplodePercent] = useState(45);
  const [matingGapMm, setMatingGapMm] = useState(0.5);
  const [assemblyState, setAssemblyState] = useState<OcctAssemblyClientState>(
    INITIAL_ASSEMBLY_STATE,
  );
  const [baselineSpec, setBaselineSpec] = useState<ExtractedBlueprintSpec>(() =>
    cloneSpec(initial.spec),
  );
  const [diffMode, setDiffMode] = useState(false);
  const [diffState, setDiffState] = useState<OcctDiffClientState>(INITIAL_DIFF_STATE);
  const [externalSolverReport, setExternalSolverReport] =
    useState<ExternalSolverReport | null>(null);
  const [savedProjects, setSavedProjects] = useState<SavedProjectRecord[]>(() =>
    loadSavedProjects(),
  );
  const [cadEditHistory, setCadEditHistory] = useState<ExtractedBlueprintSpec[]>([]);
  const [historyConfig, setHistoryConfig] = useState<NormalizedFeatureHistoryConfig>(
    EMPTY_FEATURE_HISTORY,
  );
  const [solverBoundaryTags, setSolverBoundaryTags] = useState<SolverBoundaryTag[]>([]);
  const [dnaRebindReport, setDnaRebindReport] = useState<BoundaryTagRebindReport | null>(null);
  const [exportingSolverDeck, setExportingSolverDeck] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const lastDnaCatalogKeyRef = useRef<string>('');
  const occtAbortRef = useRef<AbortController | null>(null);
  const lastOcctKeyRef = useRef<string>('');
  const assemblyAbortRef = useRef<AbortController | null>(null);
  const lastAssemblyKeyRef = useRef<string>('');
  const diffAbortRef = useRef<AbortController | null>(null);
  const lastDiffKeyRef = useRef<string>('');

  // Auto-persist active blueprint, custom CAD programs, and audit log across reloads
  useEffect(() => {
    setSavedProjects(saveProjectToVault(spec));
  }, [spec]);

  // Pillar 1: Semantic B-Rep DNA — automatically rebind External Solver Boundary Tags across topology changes
  useEffect(() => {
    const catalog = occtState.audit?.faceCatalog;
    if (!catalog || catalog.length === 0 || occtState.status !== 'READY') return;
    const catKey = `${spec.id}|${catalog.length}|${occtState.audit?.volumeCm3}|${catalog[0]?.dnaHash ?? ''}`;
    if (catKey === lastDnaCatalogKeyRef.current) return;
    lastDnaCatalogKeyRef.current = catKey;

    setSolverBoundaryTags((prev) => {
      if (prev.length === 0) return prev;
      const report = rebindBoundaryTagsAcrossTopologyChange(
        prev,
        catalog,
        occtState.audit?.boundingBoxMm,
      );
      setDnaRebindReport(report);
      return report.reboundTags;
    });
  }, [occtState.status, occtState.audit, spec.id]);

  // Deterministic derived engineering reports
  const constraints = useMemo(() => evaluateConstraints(spec), [spec]);
  const metrologyReport = useMemo(
    () =>
      computeMetrologyAudit(
        spec,
        metrologyView,
        iouThreshold,
        envelope,
        occtState.audit,
        occtState.solidMesh,
      ),
    [spec, metrologyView, iouThreshold, envelope, occtState.audit, occtState.solidMesh],
  );
  const aeroReport = useMemo(
    () => computeAeroThermalReport(spec, meshConfig),
    [spec, meshConfig],
  );

  // Geometric signature for OpenCASCADE 8.0 B-Rep compilation cache (includes spec.id and feature history state)
  const occtGeoSignature = useMemo(() => {
    return JSON.stringify({
      id: spec.id,
      fam: spec.partFamily,
      env: envelope,
      clk: Number(spec.reconstructionClockingOffsetDeg.toFixed(2)),
      rho: spec.alloyDensityKgM3,
      feats: spec.features.map((f) => [f.key, f.nominal, f.tolPlus, f.tolMinus]),
      prog: spec.cadProgram ?? null,
      script: spec.replicadScript ?? null,
      hist: makeHistoryCacheSuffix(historyConfig),
    });
  }, [spec, envelope, historyConfig]);

  const fetchOcctBuild = useCallback(
    async (includeStep: boolean, signal?: AbortSignal) => {
      setOcctState((prev) => ({
        ...prev,
        status: 'COMPILING',
        error: null,
      }));
      try {
        const data = await apiFetchJson<{
          audit: OcctBrepAudit;
          solidMesh: OcctTessellatedMesh;
          fluidMesh: OcctTessellatedMesh;
          bodyMeshes?: OcctNamedBodyMesh[] | null;
          solidStep?: string | null;
          fluidStep?: string | null;
        }>(
          '/api/occt/build',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ spec, envelope, includeStep, historyConfig }),
            signal,
          },
          { fallbackError: 'OpenCASCADE B-Rep build failed.' },
        );
        lastOcctKeyRef.current = `${occtGeoSignature}|step:${includeStep ? '1' : '0'}`;
        setOcctState((prev) => ({
          status: 'READY',
          audit: data.audit,
          solidMesh: data.solidMesh,
          fluidMesh: data.fluidMesh,
          bodyMeshes: data.bodyMeshes ?? null,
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
    [spec, envelope, historyConfig, occtGeoSignature],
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

  // Live debounced OpenCASCADE 8.0 Multi-Body Assembly & Clash Compilation
  useEffect(() => {
    if (!assemblyMode) return;
    const asmKey = `${occtGeoSignature}|gap:${matingGapMm.toFixed(2)}`;
    if (lastAssemblyKeyRef.current === asmKey) {
      return;
    }

    const timer = window.setTimeout(async () => {
      assemblyAbortRef.current?.abort();
      const ctrl = new AbortController();
      assemblyAbortRef.current = ctrl;
      setAssemblyState((prev) => ({
        ...prev,
        status: 'COMPILING',
        error: null,
      }));
      try {
        const data = await apiFetchJson<{
          audit: OcctAssemblyClientState['audit'];
          components?: OcctAssemblyClientState['components'];
          assemblyStep?: string | null;
        }>(
          '/api/occt/assembly',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              spec,
              envelope,
              matingGapMm,
              includeStep: true,
            }),
            signal: ctrl.signal,
          },
          { fallbackError: 'OpenCASCADE multi-body assembly build failed.' },
        );
        lastAssemblyKeyRef.current = asmKey;
        setAssemblyState({
          status: 'READY',
          audit: data.audit,
          components: data.components ?? [],
          assemblyStep: data.assemblyStep ?? null,
          error: null,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setAssemblyState((prev) => ({
          ...prev,
          status: 'ERROR',
          error:
            err instanceof Error
              ? err.message
              : 'OpenCASCADE assembly compilation error.',
        }));
      }
    }, lastAssemblyKeyRef.current === '' ? 40 : 280);

    return () => {
      window.clearTimeout(timer);
    };
  }, [assemblyMode, occtGeoSignature, matingGapMm, spec, envelope]);

  // Geometric signature for Rev A baseline
  const baselineGeoSignature = useMemo(() => {
    return JSON.stringify({
      fam: baselineSpec.partFamily,
      env: envelope,
      clk: Number(baselineSpec.reconstructionClockingOffsetDeg.toFixed(2)),
      feats: baselineSpec.features.map((f) => [f.key, f.nominal]),
      prog: baselineSpec.cadProgram ?? null,
      script: baselineSpec.replicadScript ?? null,
    });
  }, [baselineSpec, envelope]);

  // Live debounced OpenCASCADE 8.0 3D Boolean Revision Diff (Rev A vs Rev B)
  useEffect(() => {
    if (!diffMode) return;
    const diffKey = `${baselineGeoSignature}::${occtGeoSignature}`;
    if (lastDiffKeyRef.current === diffKey) {
      return;
    }

    const timer = window.setTimeout(async () => {
      diffAbortRef.current?.abort();
      const ctrl = new AbortController();
      diffAbortRef.current = ctrl;
      setDiffState((prev) => ({
        ...prev,
        status: 'COMPILING',
        error: null,
      }));
      try {
        const data = await apiFetchJson<{
          audit: OcctDiffClientState['audit'];
          addedMesh?: OcctTessellatedMesh | null;
          removedMesh?: OcctTessellatedMesh | null;
          unchangedMesh?: OcctTessellatedMesh | null;
        }>(
          '/api/occt/diff',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              specA: baselineSpec,
              specB: spec,
              envelope,
            }),
            signal: ctrl.signal,
          },
          { fallbackError: 'OpenCASCADE 3D Boolean diff failed.' },
        );
        lastDiffKeyRef.current = diffKey;
        setDiffState({
          status: 'READY',
          audit: data.audit,
          addedMesh: data.addedMesh ?? null,
          removedMesh: data.removedMesh ?? null,
          unchangedMesh: data.unchangedMesh ?? null,
          error: null,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setDiffState((prev) => ({
          ...prev,
          status: 'ERROR',
          error:
            err instanceof Error
              ? err.message
              : 'OpenCASCADE 3D revision diff error.',
        }));
      }
    }, lastDiffKeyRef.current === '' ? 40 : 280);

    return () => {
      window.clearTimeout(timer);
    };
  }, [diffMode, baselineGeoSignature, occtGeoSignature, baselineSpec, spec, envelope]);

  const handleDownloadAssemblyStep = useCallback(() => {
    if (!assemblyState.assemblyStep) return;
    const blob = new Blob([assemblyState.assemblyStep], {
      type: 'application/step;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${spec.partNumber}_${envelope}_assembly.step`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [assemblyState.assemblyStep, spec.partNumber, envelope]);

  const handleEnsureOcctStep = useCallback(() => {
    const targetStepKey = `${occtGeoSignature}|step:1`;
    if (
      lastOcctKeyRef.current === targetStepKey ||
      occtState.status === 'COMPILING' ||
      Boolean(occtState.solidStep)
    ) {
      return;
    }
    occtAbortRef.current?.abort();
    const ctrl = new AbortController();
    occtAbortRef.current = ctrl;
    void fetchOcctBuild(true, ctrl.signal);
  }, [fetchOcctBuild, occtGeoSignature, occtState.status, occtState.solidStep]);

  const handleRetryOcctBuild = useCallback(() => {
    lastOcctKeyRef.current = '';
    occtAbortRef.current?.abort();
    const ctrl = new AbortController();
    occtAbortRef.current = ctrl;
    void fetchOcctBuild(activeStage === 'export', ctrl.signal);
  }, [fetchOcctBuild, activeStage]);

  const handleDownloadRealStep = useCallback(
    async (target: 'solid' | 'fluid') => {
      try {
        let stepText = target === 'fluid' ? occtState.fluidStep : occtState.solidStep;
        let fileName =
          target === 'fluid'
            ? `${spec.partNumber}_${envelope}_fluid_cavity.step`
            : `${spec.partNumber}_${envelope}_brep.step`;

        if (!stepText) {
          const data = await apiFetchJson<{
            stepText?: string;
            fileName?: string;
          }>(
            '/api/occt/export-step',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ spec, envelope, target, historyConfig }),
            },
            { fallbackError: 'STEP export failed.' },
          );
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
    [spec, envelope, historyConfig, occtState.solidStep, occtState.fluidStep],
  );

  function resetTransientGeometryState(
    nextSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
      bodyMeshes?: OcctNamedBodyMesh[] | null;
    } | null,
  ) {
    occtAbortRef.current?.abort();
    assemblyAbortRef.current?.abort();
    diffAbortRef.current?.abort();
    setAssemblyMode(false);
    setAssemblyState(INITIAL_ASSEMBLY_STATE);
    lastAssemblyKeyRef.current = '';
    setDiffMode(false);
    setDiffState(INITIAL_DIFF_STATE);
    lastDiffKeyRef.current = '';
    setExternalSolverReport(null);
    setSolverBoundaryTags([]);
    setEnvelope('NOMINAL');
    setHistoryConfig(EMPTY_FEATURE_HISTORY);

    if (prebuiltOcct?.audit && prebuiltOcct.solidMesh) {
      const preSig = JSON.stringify({
        id: nextSpec.id,
        fam: nextSpec.partFamily,
        env: 'NOMINAL',
        clk: Number(nextSpec.reconstructionClockingOffsetDeg.toFixed(2)),
        rho: nextSpec.alloyDensityKgM3,
        feats: nextSpec.features.map((f) => [f.key, f.nominal, f.tolPlus, f.tolMinus]),
        prog: nextSpec.cadProgram ?? null,
        script: nextSpec.replicadScript ?? null,
        hist: makeHistoryCacheSuffix(EMPTY_FEATURE_HISTORY),
      });
      lastOcctKeyRef.current = `${preSig}|step:0`;
      setOcctState({
        status: 'READY',
        audit: prebuiltOcct.audit,
        solidMesh: prebuiltOcct.solidMesh,
        fluidMesh: prebuiltOcct.fluidMesh,
        bodyMeshes: prebuiltOcct.bodyMeshes ?? null,
        solidStep: null,
        fluidStep: null,
        error: null,
      });
    } else {
      lastOcctKeyRef.current = '';
      setOcctState(INITIAL_OCCT_STATE);
    }
  }

  function handleSelectBenchmark(id: string) {
    const found = BENCHMARK_SPECS.find((b) => b.id === id);
    if (!found) return;
    const fresh = cloneSpec(found);
    setCadEditHistory([]);
    resetTransientGeometryState(fresh);
    setSpec(fresh);
    setBaselineSpec(cloneSpec(fresh));
    const firstAmbig = fresh.features.find((f) => f.status === 'AMBIGUOUS');
    setSelectedFeatureId(firstAmbig ? firstAmbig.id : fresh.features[0]?.id ?? null);
    setActiveStage('blueprint');
  }

  function handleLoadUploadedSpec(
    newSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
      bodyMeshes?: OcctNamedBodyMesh[] | null;
    } | null,
  ) {
    setCadEditHistory([]);
    resetTransientGeometryState(newSpec, prebuiltOcct);
    setSpec(newSpec);
    setBaselineSpec(cloneSpec(newSpec));
    const firstAmbig = newSpec.features.find((f) => f.status === 'AMBIGUOUS');
    setSelectedFeatureId(firstAmbig ? firstAmbig.id : newSpec.features[0]?.id ?? null);
    // Jump directly to 3D CAD if no unresolved ambiguities exist and B-Rep is compiled
    setActiveStage(firstAmbig ? 'blueprint' : prebuiltOcct ? 'cad' : 'blueprint');
  }

  function handleLoadSynthesizedSpec(
    newSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
      bodyMeshes?: OcctNamedBodyMesh[] | null;
    } | null,
  ) {
    setCadEditHistory([]);
    resetTransientGeometryState(newSpec, prebuiltOcct);
    setSpec(newSpec);
    setBaselineSpec(cloneSpec(newSpec));
    setSelectedFeatureId(newSpec.features[0]?.id ?? null);
    setActiveStage('cad');
  }

  function handleApplyConversationalEdit(
    nextSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
      bodyMeshes?: OcctNamedBodyMesh[] | null;
    } | null,
  ) {
    setCadEditHistory((prev) => [cloneSpec(spec), ...prev].slice(0, 10));
    setHistoryConfig(EMPTY_FEATURE_HISTORY);
    if (prebuiltOcct?.audit && prebuiltOcct.solidMesh) {
      const preSig = JSON.stringify({
        id: nextSpec.id,
        fam: nextSpec.partFamily,
        env: envelope,
        clk: Number(nextSpec.reconstructionClockingOffsetDeg.toFixed(2)),
        rho: nextSpec.alloyDensityKgM3,
        feats: nextSpec.features.map((f) => [f.key, f.nominal, f.tolPlus, f.tolMinus]),
        prog: nextSpec.cadProgram ?? null,
        script: nextSpec.replicadScript ?? null,
        hist: makeHistoryCacheSuffix(EMPTY_FEATURE_HISTORY),
      });
      lastOcctKeyRef.current = `${preSig}|step:0`;
      setOcctState({
        status: 'READY',
        audit: prebuiltOcct.audit,
        solidMesh: prebuiltOcct.solidMesh,
        fluidMesh: prebuiltOcct.fluidMesh,
        bodyMeshes: prebuiltOcct.bodyMeshes ?? null,
        solidStep: null,
        fluidStep: null,
        error: null,
      });
    }
    setSpec(nextSpec);
  }

  const handleApplySpatialFaceEdit = useCallback(
    async (
      face: OcctBrepFaceInfo,
      editRequest: FaceAnchoredEditRequest,
    ): Promise<{ summary: string; operationLabel: string }> => {
      const data = await apiFetchJson<{
        spec: ExtractedBlueprintSpec;
        summary: string;
        operationLabel: string;
        occtBuild?: {
          audit: OcctBrepAudit;
          solidMesh: OcctTessellatedMesh;
          fluidMesh: OcctTessellatedMesh;
          bodyMeshes?: OcctNamedBodyMesh[] | null;
        };
        occtAudit?: OcctBrepAudit;
        solidMesh?: OcctTessellatedMesh;
        fluidMesh?: OcctTessellatedMesh;
        bodyMeshes?: OcctNamedBodyMesh[] | null;
      }>(
        '/api/spatial-face-edit',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ spec, envelope, face, editRequest }),
        },
        { fallbackError: 'Spatial B-Rep face edit failed.' },
      );

      setCadEditHistory((prev) => [cloneSpec(spec), ...prev].slice(0, 10));
      setHistoryConfig(EMPTY_FEATURE_HISTORY);

      const builtAudit = data.occtBuild?.audit ?? data.occtAudit ?? null;
      const builtSolid = data.occtBuild?.solidMesh ?? data.solidMesh ?? null;
      const builtFluid = data.occtBuild?.fluidMesh ?? data.fluidMesh ?? null;
      const builtBodies = data.occtBuild?.bodyMeshes ?? data.bodyMeshes ?? null;

      if (builtAudit && builtSolid) {
        const preSig = JSON.stringify({
          id: data.spec.id,
          fam: data.spec.partFamily,
          env: envelope,
          clk: Number(data.spec.reconstructionClockingOffsetDeg.toFixed(2)),
          rho: data.spec.alloyDensityKgM3,
          feats: data.spec.features.map((f) => [f.key, f.nominal, f.tolPlus, f.tolMinus]),
          prog: data.spec.cadProgram ?? null,
          script: data.spec.replicadScript ?? null,
          hist: makeHistoryCacheSuffix(EMPTY_FEATURE_HISTORY),
        });
        lastOcctKeyRef.current = `${preSig}|step:0`;
        setOcctState({
          status: 'READY',
          audit: builtAudit,
          solidMesh: builtSolid,
          fluidMesh: builtFluid,
          bodyMeshes: builtBodies,
          solidStep: null,
          fluidStep: null,
          error: null,
        });
      }
      setSpec(data.spec);
      return {
        summary: data.summary,
        operationLabel: data.operationLabel,
      };
    },
    [spec, envelope],
  );

  const handleAddSolverBoundaryTag = useCallback((tag: SolverBoundaryTag) => {
    setSolverBoundaryTags((prev) => {
      const filtered = prev.filter((t) => t.faceId !== tag.faceId);
      return [...filtered, tag];
    });
  }, []);

  const handleRemoveSolverBoundaryTag = useCallback((id: string) => {
    setSolverBoundaryTags((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleExportSolverDeckZip = useCallback(async () => {
    if (exportingSolverDeck) return;
    setExportingSolverDeck(true);
    try {
      const data = await apiFetchJson<{
        bundleName?: string;
        partNumber?: string;
        files: Record<string, string> | Array<{ path: string; content: string }>;
      }>(
        '/api/export-solver-deck',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            spec,
            envelope,
            boundaryTags: solverBoundaryTags,
          }),
        },
        { fallbackError: 'External solver deck generation failed.' },
      );

      const zip = new JSZip();
      if (Array.isArray(data.files)) {
        for (const f of data.files) {
          zip.file(f.path, f.content);
        }
      } else if (data.files && typeof data.files === 'object') {
        for (const [filePath, content] of Object.entries(data.files)) {
          zip.file(filePath, content);
        }
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName = (
        data.bundleName || `${data.partNumber || spec.partNumber}_External_Solver_Deck`
      ).replace(/[^a-zA-Z0-9_-]/g, '_');
      a.download = `${safeName}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      setExportingSolverDeck(false);
    }
  }, [spec, envelope, solverBoundaryTags, exportingSolverDeck]);

  function handleSelectApexCandidate(
    candidateId: 'BASELINE' | 'LIGHTWEIGHT' | 'HIGH_STIFFNESS',
  ) {
    const brain = spec.apexBrain;
    if (!brain) return;
    const chosen = brain.candidates.find((c) => c.id === candidateId);
    if (!chosen) return;
    setCadEditHistory((prev) => [cloneSpec(spec), ...prev].slice(0, 10));
    setHistoryConfig(EMPTY_FEATURE_HISTORY);
    setSpec((prev) => {
      const updatedFeatures = prev.features.map((feat) => {
        const nextVal = chosen.params[feat.key];
        return typeof nextVal === 'number' && Number.isFinite(nextVal)
          ? { ...feat, nominal: nextVal }
          : feat;
      });
      return {
        ...prev,
        replicadScript: chosen.replicadScript,
        features: updatedFeatures,
        kinematicJoints: chosen.kinematicJoints ?? prev.kinematicJoints,
        apexBrain: prev.apexBrain
          ? { ...prev.apexBrain, activeCandidateId: chosen.id }
          : undefined,
      };
    });
  }

  function handleApplySolverRedesign(report: ExternalSolverReport) {
    const revASnapshot = cloneSpec(spec);
    setCadEditHistory((prev) => [revASnapshot, ...prev].slice(0, 10));
    setBaselineSpec(revASnapshot);
    const redesigned = applySolverRedesignToSpec(spec, report);
    setSpec(redesigned);
    setAssemblyMode(false);
    lastDiffKeyRef.current = '';
    setDiffMode(true);
    setActiveStage('cad');
  }

  function handleApplyProcessMorph(
    nextSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
      bodyMeshes?: OcctNamedBodyMesh[] | null;
    } | null,
  ) {
    setCadEditHistory((prev) => [cloneSpec(spec), ...prev].slice(0, 10));
    setHistoryConfig(EMPTY_FEATURE_HISTORY);
    setSpec(nextSpec);
    if (prebuiltOcct) {
      setOcctState({
        status: 'READY',
        audit: prebuiltOcct.audit,
        solidMesh: prebuiltOcct.solidMesh,
        fluidMesh: prebuiltOcct.fluidMesh,
        bodyMeshes: prebuiltOcct.bodyMeshes ?? null,
        solidStep: null,
        fluidStep: null,
        error: null,
      });
    }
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
    resetTransientGeometryState(fresh);
    setSpec(fresh);
    setBaselineSpec(cloneSpec(fresh));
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
    setHistoryConfig(EMPTY_FEATURE_HISTORY);
    setSpec((prev) => ({
      ...prev,
      partFamily: 'custom_program',
      cadProgram: program,
      replicadScript: undefined,
    }));
  }

  function handleUpdateReplicadScript(script: string) {
    setCadEditHistory((prev) => [cloneSpec(spec), ...prev].slice(0, 10));
    setHistoryConfig(EMPTY_FEATURE_HISTORY);
    setSpec((prev) => ({
      ...prev,
      partFamily: 'custom_program',
      replicadScript: script,
    }));
  }

  function handleSetRollbackStep(stepIndex: number | null, totalSteps?: number) {
    setHistoryConfig((prev) => setRollbackStep(prev, stepIndex, totalSteps));
  }

  function handleToggleSuppressStep(stepIndex: number) {
    setHistoryConfig((prev) => toggleSuppressedStep(prev, stepIndex));
  }

  function handleResetFeatureHistory() {
    setHistoryConfig(EMPTY_FEATURE_HISTORY);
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

  // Global workbench keyboard shortcuts: 1-5 stage navigation, Cmd/Ctrl+Z CAD undo, Esc close drawer
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const isEditingText =
        Boolean(target) &&
        (target!.tagName === 'INPUT' ||
          target!.tagName === 'TEXTAREA' ||
          target!.tagName === 'SELECT' ||
          target!.isContentEditable);

      if (ev.key === 'Escape' && chatOpen) {
        setChatOpen(false);
        return;
      }
      if (isEditingText) return;

      if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'z') {
        if (activeStage === 'cad' && cadEditHistory.length > 0) {
          ev.preventDefault();
          handleUndoCadEdit();
        }
        return;
      }

      if (!ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        const stageMap: Record<string, PipelineStage> = {
          '1': 'blueprint',
          '2': 'cad',
          '3': 'metrology',
          '4': 'fluid',
          '5': 'export',
        };
        const targetStage = stageMap[ev.key];
        if (targetStage) {
          if (targetStage === 'blueprint' || constraints.canUnlockCad) {
            setActiveStage(targetStage);
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeStage, cadEditHistory.length, chatOpen, constraints.canUnlockCad]);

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
          assemblyMode={assemblyMode}
          explodePercent={explodePercent}
          matingGapMm={matingGapMm}
          assemblyState={assemblyState}
          diffMode={diffMode}
          diffState={diffState}
          solverHotspots={externalSolverReport?.hotspots}
          solverBoundaryTags={solverBoundaryTags}
          dnaRebindReport={dnaRebindReport}
          exportingSolverDeck={exportingSolverDeck}
          canUndoCadEdit={cadEditHistory.length > 0}
          historyConfig={historyConfig}
          onChangeEnvelope={setEnvelope}
          onChangeFieldMode={setFieldMode}
          onChangeBuildAxis={setBuildAxis}
          onToggleAssemblyMode={() =>
            setAssemblyMode((prev) => {
              const next = !prev;
              if (next) setDiffMode(false);
              return next;
            })
          }
          onToggleDiffMode={() =>
            setDiffMode((prev) => {
              const next = !prev;
              if (next) setAssemblyMode(false);
              return next;
            })
          }
          onPinBaselineRevA={() => {
            setBaselineSpec(cloneSpec(spec));
            lastDiffKeyRef.current = '';
          }}
          onChangeExplodePercent={setExplodePercent}
          onChangeMatingGapMm={setMatingGapMm}
          onDownloadAssemblyStep={handleDownloadAssemblyStep}
          onUpdateFeature={handleUpdateFeature}
          onUpdateCadProgram={handleUpdateCadProgram}
          onUpdateReplicadScript={handleUpdateReplicadScript}
          onSelectApexCandidate={handleSelectApexCandidate}
          onApplyConversationalEdit={handleApplyConversationalEdit}
          onApplySpatialFaceEdit={handleApplySpatialFaceEdit}
          onApplyProcessMorph={handleApplyProcessMorph}
          onAddSolverBoundaryTag={handleAddSolverBoundaryTag}
          onRemoveSolverBoundaryTag={handleRemoveSolverBoundaryTag}
          onExportSolverDeckZip={handleExportSolverDeckZip}
          onUndoCadEdit={handleUndoCadEdit}
          onSetRollbackStep={handleSetRollbackStep}
          onToggleSuppressStep={handleToggleSuppressStep}
          onResetFeatureHistory={handleResetFeatureHistory}
          onJumpToBlueprintFeature={handleJumpToBlueprintFeature}
          onDownloadRealStep={handleDownloadRealStep}
          onRetryOcctBuild={handleRetryOcctBuild}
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
          onApplyVisualCorrection={(nextSpec, prebuiltOcct) => {
            setSpec(nextSpec);
            setBaselineSpec(cloneSpec(nextSpec));
            resetTransientGeometryState(nextSpec, prebuiltOcct);
          }}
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
          externalSolverReport={externalSolverReport}
          onChangeMeshConfig={setMeshConfig}
          onUpdateOperatingConditions={handleUpdateOperatingConditions}
          onApplyFeatureValue={handleUpdateFeature}
          onLoadExternalSolverReport={setExternalSolverReport}
          onApplySolverRedesign={handleApplySolverRedesign}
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
          assemblyStep={assemblyState.assemblyStep}
          externalSolverReport={externalSolverReport}
          onRequestOcctStep={handleEnsureOcctStep}
          onRetryOcctBuild={handleRetryOcctBuild}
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

