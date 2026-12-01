import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Boxes,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Cpu,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FileJson,
  Gauge,
  GitCompareArrows,
  History,
  Layers,
  Loader2,
  Package,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ClosedLoopOptimizationResult,
  PhysicsLoadMode,
} from '../engine/closedLoopPhysicsOptimizer';
import type {
  DfmAutoHealResult,
  OcctDfmAuditReport,
} from '../engine/dfmManufacturabilityEngine';
import type { GenerativeParetoReport } from '../engine/generativeDesignExplorer';
import {
  generateProductionDrawingDxf,
  generateProductionDrawingSvg,
} from '../engine/drawingExporter';
import {
  generateCadQueryScript,
  generateOcct3mfBlob,
  generateOcctAsciiStl,
} from '../engine/exporters';
import {
  isHistoryActive,
  summarizeFeatureTimeline,
  type NormalizedFeatureHistoryConfig,
} from '../engine/featureHistory';
import { generateIges53 } from '../engine/igesExporter';
import { buildParametricTriangleMesh } from '../engine/meshBuilder';
import type {
  ExternalBoundaryKind,
  ExternalSolverHotspot,
  OcctAssemblyClientState,
  OcctBrepAudit,
  OcctBrepFaceInfo,
  OcctClientState,
  OcctDiffClientState,
  OcctNamedBodyMesh,
  OcctTessellatedMesh,
  SolverBoundaryTag,
} from '../engine/occtTypes';
import type { BoundaryTagRebindReport } from '../engine/semanticBrepDna';
import type {
  ManufacturingMorphTarget,
  ProcessMorphResult,
} from '../engine/processMorphCompiler';
import type { FaceAnchoredEditRequest } from '../engine/spatialBrepCopilot';
import {
  applyCertifiedSafeEnvelope,
  type ParametricChaosCertificate,
} from '../engine/parametricChaosCertifier';
import { apiFetchJson } from '../engine/safeFetch';
import {
  computeDfmAudit,
  computeStructuralThermalFea,
  type BuildAxis,
} from '../engine/structuralDfm';
import {
  buildTpmsLatticeMesh,
  generateTpmsAsciiStl,
  type TpmsSurfaceType,
} from '../engine/tpmsLattice';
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
  assemblyMode: boolean;
  explodePercent: number;
  matingGapMm: number;
  assemblyState: OcctAssemblyClientState;
  diffMode: boolean;
  diffState: OcctDiffClientState;
  solverHotspots?: ExternalSolverHotspot[];
  solverBoundaryTags?: SolverBoundaryTag[];
  dnaRebindReport?: BoundaryTagRebindReport | null;
  exportingSolverDeck?: boolean;
  canUndoCadEdit: boolean;
  historyConfig: NormalizedFeatureHistoryConfig;
  onChangeEnvelope: (env: ToleranceEnvelope) => void;
  onChangeFieldMode: (mode: FieldColormapMode) => void;
  onChangeBuildAxis: (axis: BuildAxis) => void;
  onToggleAssemblyMode: () => void;
  onToggleDiffMode: () => void;
  onPinBaselineRevA: () => void;
  onChangeExplodePercent: (pct: number) => void;
  onChangeMatingGapMm: (gapMm: number) => void;
  onDownloadAssemblyStep: () => void;
  onUpdateFeature: (key: string, value: number) => void;
  onUpdateCadProgram: (program: CadProgramIR) => void;
  onUpdateReplicadScript: (script: string) => void;
  onSelectApexCandidate?: (
    candidateId: 'BASELINE' | 'LIGHTWEIGHT' | 'HIGH_STIFFNESS',
  ) => void;
  onApplyConversationalEdit: (
    nextSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
    } | null,
  ) => void;
  onApplySpatialFaceEdit?: (
    face: OcctBrepFaceInfo,
    editRequest: FaceAnchoredEditRequest,
  ) => Promise<{ summary: string; operationLabel: string }>;
  onApplyProcessMorph?: (
    nextSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
      bodyMeshes?: OcctNamedBodyMesh[] | null;
    } | null,
  ) => void;
  onAddSolverBoundaryTag?: (tag: SolverBoundaryTag) => void;
  onRemoveSolverBoundaryTag?: (id: string) => void;
  onExportSolverDeckZip?: () => Promise<void> | void;
  onUndoCadEdit: () => void;
  onSetRollbackStep: (stepIndex: number | null, totalSteps?: number) => void;
  onToggleSuppressStep: (stepIndex: number) => void;
  onResetFeatureHistory: () => void;
  onJumpToBlueprintFeature: (featureId: string) => void;
  onDownloadRealStep: (target: 'solid' | 'fluid') => void;
  onRetryOcctBuild?: () => void;
  onProceedToMetrology: () => void;
}

export function CadStage({
  spec,
  envelope,
  fieldMode,
  buildAxis,
  occtState,
  assemblyMode,
  explodePercent,
  matingGapMm,
  assemblyState,
  diffMode,
  diffState,
  solverHotspots,
  solverBoundaryTags = [],
  dnaRebindReport = null,
  exportingSolverDeck = false,
  canUndoCadEdit,
  historyConfig,
  onChangeEnvelope,
  onChangeFieldMode,
  onChangeBuildAxis,
  onToggleAssemblyMode,
  onToggleDiffMode,
  onPinBaselineRevA,
  onChangeExplodePercent,
  onChangeMatingGapMm,
  onDownloadAssemblyStep,
  onUpdateFeature,
  onUpdateCadProgram,
  onUpdateReplicadScript,
  onSelectApexCandidate,
  onApplyConversationalEdit,
  onApplySpatialFaceEdit,
  onApplyProcessMorph,
  onAddSolverBoundaryTag,
  onRemoveSolverBoundaryTag,
  onExportSolverDeckZip,
  onUndoCadEdit,
  onSetRollbackStep,
  onToggleSuppressStep,
  onResetFeatureHistory,
  onJumpToBlueprintFeature,
  onDownloadRealStep,
  onRetryOcctBuild,
  onProceedToMetrology,
}: CadStageProps) {
  const [leftTab, setLeftTab] = useState<'FEATURES' | 'TOOLS'>('FEATURES');
  const [displayMode, setDisplayMode] = useState<ViewportDisplayMode>('SHADED');
  const [showDatums, setShowDatums] = useState(true);
  const [sectionCut, setSectionCut] = useState(0);
  const [sectionAxis, setSectionAxis] = useState<'X' | 'Y' | 'Z'>('X');
  const [rightTab, setRightTab] = useState<
    'APEX' | 'CADQUERY' | 'REPLICAD' | 'DATUMS' | 'IR' | 'JSON'
  >(spec.apexBrain ? 'APEX' : spec.replicadScript ? 'REPLICAD' : 'CADQUERY');
  const [pickedPart, setPickedPart] = useState<PickedPartInfo | null>(null);
  const [irDraft, setIrDraft] = useState<string>(
    spec.cadProgram ? JSON.stringify(spec.cadProgram, null, 2) : '',
  );
  const [irError, setIrError] = useState<string | null>(null);
  const [replicadDraft, setReplicadDraft] = useState<string>(spec.replicadScript ?? '');
  const [replicadError, setReplicadError] = useState<string | null>(null);
  const [exporting3mf, setExporting3mf] = useState(false);
  const [copilotPrompt, setCopilotPrompt] = useState('');
  const [copilotLoading, setCopilotLoading] = useState(false);
  const [copilotStatus, setCopilotStatus] = useState<string | null>(null);
  const [copilotError, setCopilotError] = useState<string | null>(null);
  const [tpmsEnabled, setTpmsEnabled] = useState(false);
  const [tpmsSurface, setTpmsSurface] = useState<TpmsSurfaceType>('GYROID');
  const [tpmsCellMm, setTpmsCellMm] = useState(11);
  const [tpmsWallMm, setTpmsWallMm] = useState(1.4);
  const [agentJournalOpen, setAgentJournalOpen] = useState(false);
  const [brepProofOpen, setBrepProofOpen] = useState(true);
  const [optMode, setOptMode] = useState<PhysicsLoadMode>('PRESSURE_BAR');
  const [morphLoading, setMorphLoading] = useState(false);
  const [morphResult, setMorphResult] = useState<ProcessMorphResult | null>(null);
  const [morphError, setMorphError] = useState<string | null>(null);
  const [morphBaseline, setMorphBaseline] = useState<{
    specId: string;
    replicadScript?: string;
    replicadParams?: Record<string, number>;
    features: ExtractedBlueprintSpec['features'];
    manufacturingProcess: string;
  } | null>(null);
  const [memorySaveStatus, setMemorySaveStatus] = useState<string | null>(null);
  const [memorySaving, setMemorySaving] = useState(false);
  const [optMagnitude, setOptMagnitude] = useState<number>(35);
  const [optTargetFos, setOptTargetFos] = useState<number>(2.0);
  const [optLoading, setOptLoading] = useState(false);
  const [optError, setOptError] = useState<string | null>(null);
  const [optResponse, setOptResponse] = useState<{
    result: ClosedLoopOptimizationResult;
    occtAudit: OcctBrepAudit;
    solidMesh: OcctTessellatedMesh;
    fluidMesh: OcctTessellatedMesh;
  } | null>(null);
  const [dfmLoading, setDfmLoading] = useState(false);
  const [dfmHealLoading, setDfmHealLoading] = useState(false);
  const [dfmError, setDfmError] = useState<string | null>(null);
  const [dfmReport, setDfmReport] = useState<OcctDfmAuditReport | null>(null);
  const [dfmHealNotes, setDfmHealNotes] = useState<string[] | null>(null);
  const [paretoLoading, setParetoLoading] = useState(false);
  const [paretoError, setParetoError] = useState<string | null>(null);
  const [paretoReport, setParetoReport] = useState<GenerativeParetoReport | null>(null);
  const [spatialCmdText, setSpatialCmdText] = useState('');
  const [spatialBusy, setSpatialBusy] = useState(false);
  const [spatialStatus, setSpatialStatus] = useState<string | null>(null);
  const [spatialError, setSpatialError] = useState<string | null>(null);
  const [bcKind, setBcKind] = useState<ExternalBoundaryKind>('FIXED_SUPPORT');
  const [bcMagnitude, setBcMagnitude] = useState<string>('5000');
  const [cncFixBusy, setCncFixBusy] = useState(false);
  const [cncFixStatus, setCncFixStatus] = useState<string | null>(null);
  const [kin4dLoading, setKin4dLoading] = useState(false);
  const [kin4dError, setKin4dError] = useState<string | null>(null);
  const [kin4dResult, setKin4dResult] = useState<{
    status: '4D_PROVEN' | 'DYNAMIC_CLASH' | 'STATIC_ONLY';
    bodyCount: number;
    jointCount: number;
    samplesTested: number;
    maxClashMm3: number;
    worstAngleDeg: number;
    worstPair: string | null;
    perAngle: Array<{ angleDeg: number; clashMm3: number; collidingPairs: string[] }>;
    durationMs: number;
    summary: string;
  } | null>(null);
  const [chaosLoading, setChaosLoading] = useState(false);
  const [chaosError, setChaosError] = useState<string | null>(null);
  const [chaosCert, setChaosCert] = useState<ParametricChaosCertificate | null>(null);
  const [chaosClampedNote, setChaosClampedNote] = useState<string | null>(null);

  const baseSpecId = spec.id.replace(/-face-[a-z0-9]+$/i, '');

  useEffect(() => {
    setOptResponse(null);
    setOptError(null);
    setDfmReport(null);
    setDfmError(null);
    setDfmHealNotes(null);
    setParetoReport(null);
    setParetoError(null);
    setPickedPart(null);
    setSpatialStatus(null);
    setSpatialError(null);
    setCncFixStatus(null);
    setKin4dResult(null);
    setKin4dError(null);
    setChaosCert(null);
    setChaosError(null);
    setChaosClampedNote(null);
  }, [baseSpecId]);

  const handleRunChaosCertifier = async () => {
    if (chaosLoading) return;
    setChaosLoading(true);
    setChaosError(null);
    setChaosClampedNote(null);
    try {
      const data = await apiFetchJson<{ certificate: ParametricChaosCertificate }>(
        '/api/certify-parametric-envelope',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ spec, maxParams: 6, bisectionSteps: 4 }),
        },
      );
      setChaosCert(data.certificate);
    } catch (err) {
      setChaosError(
        err instanceof Error ? err.message : 'Parametric chaos certification failed.',
      );
    } finally {
      setChaosLoading(false);
    }
  };

  const handleApplySafeEnvelopeClamp = () => {
    if (!chaosCert || chaosCert.recommendedClamps.length === 0) return;
    const clampedSpec = applyCertifiedSafeEnvelope(spec, chaosCert);
    onApplyConversationalEdit(clampedSpec, null);
    setChaosClampedNote(
      `Clamped ${chaosCert.recommendedClamps.length} slider range(s) to OCCT-certified safe bounds.`,
    );
  };

  const handleRunKinematic4dSweep = async () => {
    if (!spec.replicadScript || !spec.kinematicJoints?.length || kin4dLoading) return;
    setKin4dLoading(true);
    setKin4dError(null);
    try {
      const liveParams: Record<string, number> = { ...(spec.replicadParams ?? {}) };
      for (const f of spec.features) {
        if (typeof f.nominal === 'number' && Number.isFinite(f.nominal)) {
          liveParams[f.key] = f.nominal;
        }
      }
      const res = await fetch('/api/verify-kinematics-4d', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          replicadScript: spec.replicadScript,
          replicadParams: liveParams,
          kinematicJoints: spec.kinematicJoints,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '4D kinematic verification failed.');
      setKin4dResult(data);
    } catch (err) {
      setKin4dError(err instanceof Error ? err.message : '4D kinematic verification failed.');
    } finally {
      setKin4dLoading(false);
    }
  };

  const executeFaceEdit = async (
    face: OcctBrepFaceInfo,
    editRequest: FaceAnchoredEditRequest,
  ) => {
    if (!onApplySpatialFaceEdit || spatialBusy) return;
    setSpatialBusy(true);
    setSpatialError(null);
    setSpatialStatus(null);
    try {
      const res = await onApplySpatialFaceEdit(face, editRequest);
      setSpatialStatus(res.summary || res.operationLabel);
      if (editRequest.kind === 'NATURAL_LANGUAGE') {
        setSpatialCmdText('');
      }
    } catch (err) {
      setSpatialError(err instanceof Error ? err.message : 'Spatial face edit failed.');
    } finally {
      setSpatialBusy(false);
    }
  };

  const handleAutoCncConvert = async () => {
    if (!onApplySpatialFaceEdit || cncFixBusy) return;
    const targetFace =
      occtState.audit?.faceCatalog?.find((f) => f.cncAccess === 'TOP_Z') ??
      occtState.audit?.faceCatalog?.[0];
    if (!targetFace) return;
    setCncFixBusy(true);
    setCncFixStatus(null);
    try {
      const res = await onApplySpatialFaceEdit(targetFace, { kind: 'AUTO_CNC_MACHINABLE' });
      setCncFixStatus(res.summary);
    } catch (err) {
      setCncFixStatus(err instanceof Error ? err.message : '3-Axis CNC pass failed.');
    } finally {
      setCncFixBusy(false);
    }
  };

  const handleTagPickedFace = (face: OcctBrepFaceInfo) => {
    if (!onAddSolverBoundaryTag) return;
    const defaultUnitMap: Record<ExternalBoundaryKind, string> = {
      INLET: 'm/s',
      OUTLET: 'bar',
      WALL_NO_SLIP: '',
      FIXED_SUPPORT: '',
      FORCE_LOAD: 'N',
      PRESSURE_LOAD: 'MPa',
      THERMAL_FLUX: 'W/m2',
      SYMMETRY: '',
      CONTACT_PAIR: '',
    };
    const unit = defaultUnitMap[bcKind];
    const parsedMag = Number(bcMagnitude);
    const hasMag = Boolean(unit) && Number.isFinite(parsedMag) && parsedMag !== 0;
    const cleanName = `${bcKind}_FACE_${face.id}`;
    onAddSolverBoundaryTag({
      id: `bc-${face.id}-${Date.now()}`,
      faceId: face.id,
      patchName: cleanName,
      kind: bcKind,
      geomType: face.geomType,
      magnitude: hasMag ? parsedMag : undefined,
      unit: hasMag ? unit : undefined,
      centerMm: face.centerMm,
      normal: face.normal,
      areaMm2: face.areaMm2,
      dnaHash: face.dnaHash,
      dnaSnapshot: face.dnaSnapshot,
      dnaConfidence: 1,
      rebindCount: 0,
    });
    setSpatialStatus(
      `Tagged Face #${face.id} as ${cleanName}${face.dnaHash ? ` (${face.dnaHash})` : ''} for AP242 STEP + External Solvers.`,
    );
  };

  const handleRunProcessMorph = async (targetProcess: ManufacturingMorphTarget) => {
    if (morphLoading || !onApplyProcessMorph) return;
    setMorphLoading(true);
    setMorphError(null);
    const snapshot =
      morphBaseline && morphBaseline.specId === spec.id
        ? morphBaseline
        : {
            specId: spec.id,
            replicadScript: spec.replicadScript,
            replicadParams: spec.replicadParams ? { ...spec.replicadParams } : undefined,
            features: spec.features.map((f) => ({ ...f })),
            manufacturingProcess: spec.manufacturingProcess || '5-Axis CNC / LPBF Metal AM',
          };
    if (!morphBaseline || morphBaseline.specId !== spec.id) {
      setMorphBaseline(snapshot);
    }
    try {
      const payload = await apiFetchJson<{
        morph: ProcessMorphResult;
        occt: {
          audit: OcctBrepAudit;
          solidMesh: OcctTessellatedMesh;
          fluidMesh: OcctTessellatedMesh;
          bodyMeshes?: OcctNamedBodyMesh[] | null;
        };
      }>(
        '/api/morph-process',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            spec,
            targetProcess,
            envelope,
            originalSnapshot: snapshot,
          }),
        },
        { fallbackError: 'Manufacturing Process Morphing failed.' },
      );
      setMorphResult(payload.morph);
      onApplyProcessMorph(payload.morph.nextSpec, payload.occt);
    } catch (err) {
      setMorphError(err instanceof Error ? err.message : 'Process morph failed.');
    } finally {
      setMorphLoading(false);
    }
  };

  const handleSaveToMechanismMemory = async () => {
    if (memorySaving || !spec.replicadScript || !occtState.audit) return;
    setMemorySaving(true);
    setMemorySaveStatus(null);
    try {
      const out = await apiFetchJson<{ reason?: string }>(
        '/api/mechanisms',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: spec.partName,
            summary: spec.extractionNotes?.[0] || spec.partName,
            replicadScript: spec.replicadScript,
            defaultParams: Object.fromEntries(spec.features.map((f) => [f.key, f.nominal])),
            bodyCount: occtState.audit.bodies?.length ?? occtState.audit.solidCount,
            faceCount: occtState.audit.faceCount,
            boundingBoxMm: occtState.audit.boundingBoxMm,
            isValid: occtState.audit.isValid,
            clashMm3: occtState.audit.pairwiseInterferenceMm3 ?? 0,
            visualScore: spec.brepProof?.score ?? 92,
          }),
        },
        { fallbackError: 'Mechanism did not pass memory quality gate.' },
      );
      setMemorySaveStatus(out.reason || 'Saved to Verified Mechanism Memory.');
    } catch (err) {
      setMemorySaveStatus(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setMemorySaving(false);
    }
  };

  const handleRunPhysicsOptimize = async () => {
    setOptLoading(true);
    setOptError(null);
    try {
      const payload = await apiFetchJson<{
        result: ClosedLoopOptimizationResult;
        occtAudit: OcctBrepAudit;
        solidMesh: OcctTessellatedMesh;
        fluidMesh: OcctTessellatedMesh;
      }>('/api/optimize-physics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spec,
          loadCase: {
            mode: optMode,
            magnitude: optMagnitude,
            targetFos: optTargetFos,
            maxJunctionTempC: 85,
            ambientTempC: 25,
          },
        }),
      });
      setOptResponse(payload);
    } catch (err) {
      setOptError(err instanceof Error ? err.message : 'Physics optimization failed.');
    } finally {
      setOptLoading(false);
    }
  };

  const handleRunDfmAudit = async () => {
    setDfmLoading(true);
    setDfmError(null);
    setDfmHealNotes(null);
    try {
      const payload = await apiFetchJson<{ report: OcctDfmAuditReport }>('/api/dfm-audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec, envelope }),
      });
      setDfmReport(payload.report);
    } catch (err) {
      setDfmError(err instanceof Error ? err.message : 'Live OCCT DFM audit failed.');
    } finally {
      setDfmLoading(false);
    }
  };

  const handleRunDfmAutoHeal = async () => {
    setDfmHealLoading(true);
    setDfmError(null);
    try {
      const payload = await apiFetchJson<{
        result: DfmAutoHealResult;
        occtAudit: OcctBrepAudit;
        solidMesh: OcctTessellatedMesh;
        fluidMesh: OcctTessellatedMesh;
      }>('/api/dfm-heal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec }),
      });
      setDfmReport(payload.result.afterReport);
      setDfmHealNotes(payload.result.fixesApplied);
      if (payload.result.healed) {
        onApplyConversationalEdit(payload.result.nextSpec, {
          audit: payload.occtAudit,
          solidMesh: payload.solidMesh,
          fluidMesh: payload.fluidMesh,
        });
      }
    } catch (err) {
      setDfmError(err instanceof Error ? err.message : 'DFM auto-heal failed.');
    } finally {
      setDfmHealLoading(false);
    }
  };

  const handleRunGenerativePareto = async () => {
    setParetoLoading(true);
    setParetoError(null);
    try {
      const payload = await apiFetchJson<{ report: GenerativeParetoReport }>(
        '/api/generative-explore',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            spec,
            loadCase: {
              mode: optMode,
              magnitude: optMagnitude,
              targetFos: optTargetFos,
              maxJunctionTempC: 85,
              ambientTempC: 25,
            },
          }),
        },
      );
      setParetoReport(payload.report);
    } catch (err) {
      setParetoError(err instanceof Error ? err.message : 'Generative Pareto exploration failed.');
    } finally {
      setParetoLoading(false);
    }
  };

  useEffect(() => {
    setIrDraft(spec.cadProgram ? JSON.stringify(spec.cadProgram, null, 2) : '');
    setIrError(null);
  }, [spec.id, spec.cadProgram]);

  useEffect(() => {
    setReplicadDraft(spec.replicadScript ?? '');
    setReplicadError(null);
    if (spec.apexBrain) {
      setRightTab((prev) => (prev === 'REPLICAD' || prev === 'DATUMS' || prev === 'JSON' ? prev : 'APEX'));
    } else if (spec.replicadScript) {
      setRightTab('REPLICAD');
    } else if (rightTab === 'REPLICAD' || rightTab === 'APEX') {
      setRightTab('CADQUERY');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec.id, spec.replicadScript, Boolean(spec.apexBrain)]);

  async function handleDownload3mf() {
    if (!occtState.solidMesh || exporting3mf) return;
    setExporting3mf(true);
    try {
      const blob = await generateOcct3mfBlob(occtState.solidMesh, spec);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${spec.partNumber}_${envelope}.3mf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      setExporting3mf(false);
    }
  }

  // Switch automatically to Tools tab if Assembly or Revision Diff is activated externally (e.g. Solver Redesign)
  useEffect(() => {
    if (assemblyMode || diffMode) {
      setLeftTab('TOOLS');
    }
  }, [assemblyMode, diffMode]);

  async function handleRunCopilotEdit() {
    if (!copilotPrompt.trim() || copilotLoading) return;
    setCopilotLoading(true);
    setCopilotError(null);
    setCopilotStatus(null);
    try {
      const data = await apiFetchJson<{
        spec: ExtractedBlueprintSpec;
        changeSummary?: string;
        occtAudit?: OcctBrepAudit;
        solidMesh?: OcctTessellatedMesh;
        fluidMesh?: OcctTessellatedMesh;
      }>(
        '/api/edit-cad',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ spec, instruction: copilotPrompt.trim() }),
        },
        { fallbackError: 'Conversational B-Rep edit failed.' },
      );
      const prebuilt =
        data.occtAudit && data.solidMesh && data.fluidMesh
          ? {
              audit: data.occtAudit,
              solidMesh: data.solidMesh,
              fluidMesh: data.fluidMesh,
            }
          : null;
      onApplyConversationalEdit(data.spec, prebuilt);
      setCopilotStatus(
        `${data.changeSummary ?? 'Updated B-Rep'} (${data.occtAudit?.faceCount ?? '?'} faces · ${data.occtAudit?.volumeCm3 ?? '?'} cm³)`,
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
  const dfmSummary = useMemo(
    () => computeDfmAudit(spec, buildAxis, envelope, occtState.solidMesh),
    [spec, buildAxis, envelope, occtState.solidMesh],
  );
  const fea = useMemo(
    () => computeStructuralThermalFea(spec, envelope),
    [spec, envelope],
  );
  const meshProps = useMemo(() => {
    const base = buildParametricTriangleMesh(spec, envelope).properties;
    if (occtState.audit && occtState.solidMesh) {
      return {
        ...base,
        triangleCount: Math.floor(occtState.solidMesh.triangles.length / 3),
        signedVolumeCm3: occtState.audit.volumeCm3,
        surfaceAreaCm2: occtState.audit.surfaceAreaCm2,
        massGrams: occtState.audit.massGrams,
      };
    }
    return base;
  }, [spec, envelope, occtState.audit, occtState.solidMesh]);
  const tpmsLattice = useMemo(() => {
    if (!tpmsEnabled) return null;
    return buildTpmsLatticeMesh(
      spec,
      envelope,
      {
        surfaceType: tpmsSurface,
        cellSizeMm: tpmsCellMm,
        wallThicknessMm: tpmsWallMm,
        resolution: 18,
      },
      occtState.audit?.boundingBoxMm ?? null,
      occtState.solidMesh ?? null,
    );
  }, [
    tpmsEnabled,
    spec,
    envelope,
    tpmsSurface,
    tpmsCellMm,
    tpmsWallMm,
    occtState.audit?.boundingBoxMm,
    occtState.solidMesh,
  ]);

  function handleDownloadTpmsStl() {
    if (!tpmsLattice) return;
    const stlText = generateTpmsAsciiStl(tpmsLattice, spec.partNumber);
    const blob = new Blob([stlText], { type: 'model/stl;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${spec.partNumber}_${tpmsSurface.toLowerCase()}_tpms.stl`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const pickedFeature = pickedPart
    ? spec.features.find((f) => f.key === pickedPart.featureKey) ??
      spec.features.find((f) => f.semanticFaceTag === pickedPart.partTag) ??
      spec.features[0]
    : null;

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
      {/* LEFT RAIL: Clean 2-Tab Rail [Features] (above-the-fold sliders) | [Tools] (Assembly, Diff, TPMS, AI Copilot) */}
      <aside className="w-full lg:w-[310px] shrink-0 bg-[#111622] border-b lg:border-b-0 lg:border-r border-[#1E2636] flex flex-col overflow-hidden">
        <div
          className="h-10 shrink-0 px-2 border-b border-[#1E2636] flex items-center gap-1 bg-[#0D111A]"
          role="tablist"
          aria-label="CAD workbench controls"
        >
          <button
            type="button"
            role="tab"
            aria-selected={leftTab === 'FEATURES'}
            data-testid="cad-left-tab-features"
            onClick={() => setLeftTab('FEATURES')}
            className={`flex-1 py-1.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
              leftTab === 'FEATURES'
                ? 'bg-[#1A2233] text-cyan-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            Features &amp; View
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={leftTab === 'TOOLS'}
            data-testid="cad-left-tab-tools"
            onClick={() => setLeftTab('TOOLS')}
            className={`flex-1 py-1.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
              leftTab === 'TOOLS'
                ? 'bg-[#1A2233] text-cyan-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            Assembly &amp; Tools
          </button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#1E2636]">
          {occtState.audit?.warnings && occtState.audit.warnings.length > 0 && (
            <section
              data-testid="occt-warning-banner"
              className="p-3 bg-amber-500/10 border-b border-amber-500/35 space-y-1"
            >
              <div className="text-[10.5px] font-mono font-semibold text-amber-300">
                OpenCASCADE Kernel Warnings ({occtState.audit.warnings.length})
              </div>
              {occtState.audit.warnings.map((w, idx) => (
                <p key={idx} className="text-[10.5px] text-amber-200/90 leading-snug">
                  • {w}
                </p>
              ))}
            </section>
          )}

          {leftTab === 'FEATURES' ? (
            <>
              {/* Tolerance Envelope Switcher */}
              <section className="p-3.5 space-y-2">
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
                      className={`py-1 text-[11px] font-mono font-medium rounded whitespace-nowrap transition-colors ${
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

              {/* Live Parametric Feature Controls (Above the Fold!) */}
              <section className="p-3.5 space-y-2.5" data-testid="parametric-feature-tree">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-[#CBD5E1]">
                    Parametric Feature Tree
                  </h2>
                  <span className="text-[10.5px] font-mono text-[#64748B]">
                    Click 3D to Pick
                  </span>
                </div>

                <div className="space-y-2.5">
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
              </section>

              {/* Honest Geometric Surface Inspection: Alloy PBR | LPBF Overhang | 3-Axis/5-Axis CNC Access */}
              <section className="p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-[#CBD5E1]">
                    3D Geometry Inspection
                  </h2>
                  <span className="text-[10.5px] font-mono text-cyan-400">
                    {fieldMode === 'OVERHANG'
                      ? 'LPBF <45°'
                      : fieldMode === 'CNC_ACCESS'
                        ? 'CNC REACH'
                        : 'ALLOY'}
                  </span>
                </div>

                <div
                  className="grid grid-cols-3 gap-1"
                  role="group"
                  aria-label="3D surface shading mode"
                >
                  {(
                    [
                      { id: 'ALLOY', label: 'Alloy PBR' },
                      { id: 'OVERHANG', label: 'LPBF <45°' },
                      { id: 'CNC_ACCESS', label: 'CNC Access' },
                    ] as { id: FieldColormapMode; label: string }[]
                  ).map((m) => {
                    const isActive =
                      m.id === 'ALLOY'
                        ? fieldMode !== 'OVERHANG' && fieldMode !== 'CNC_ACCESS'
                        : fieldMode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        data-testid={`field-mode-${m.id.toLowerCase()}`}
                        onClick={() => onChangeFieldMode(m.id)}
                        className={`py-1.5 px-1.5 rounded text-[10.5px] font-mono whitespace-nowrap border transition-colors ${
                          isActive
                            ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300 font-semibold'
                            : 'bg-[#0A0D14] border-[#1E2636] text-[#94A3B8] hover:text-[#E8EDF5]'
                        }`}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>

                {fieldMode === 'OVERHANG' && (
                  <div className="pt-1 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[#8E9BB0]">LPBF Build Axis</span>
                      <span className="font-mono text-amber-300 tabular-nums">
                        {dfmSummary.overhangAreaPercent}% &lt;45°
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

                {fieldMode === 'CNC_ACCESS' && occtState.audit?.cncReachability && (
                  <div
                    data-testid="cnc-reachability-card"
                    className="pt-1 space-y-2 rounded bg-[#0A0D14] border border-emerald-500/35 p-2.5 text-[10.5px] font-mono tabular-nums"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-emerald-300 font-semibold">
                        {occtState.audit.cncReachability.recommendedProcess.replace(/_/g, ' ')}
                      </span>
                      <span className="text-cyan-300">
                        {occtState.audit.cncReachability.setupCount}{' '}
                        {occtState.audit.cncReachability.setupCount === 1 ? 'setup' : 'setups'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-y-0.5 text-[10px] text-[#CBD5E1]">
                      <span className="text-[#8E9BB0]">+Z Top Reach</span>
                      <span className="text-right text-emerald-300">
                        {occtState.audit.cncReachability.topAccessiblePct}%
                      </span>
                      <span className="text-[#8E9BB0]">Undercuts / Deep L/D</span>
                      <span className="text-right text-amber-300">
                        {occtState.audit.cncReachability.undercutFaceCount} /{' '}
                        {occtState.audit.cncReachability.deepLdRiskCount}
                      </span>
                      <span className="text-[#8E9BB0]">Should-Cost (CNC vs LPBF)</span>
                      <span className="text-right text-cyan-200">
                        ${occtState.audit.cncReachability.estimatedCncCostUsd} vs $
                        {occtState.audit.cncReachability.estimatedLpbfCostUsd}
                      </span>
                    </div>
                    {occtState.audit.cncReachability.findings[0] && (
                      <p className="text-[10px] font-sans text-[#94A3B8] leading-snug pt-1 border-t border-[#1A2233]">
                        {occtState.audit.cncReachability.findings[0]}
                      </p>
                    )}
                    {onApplySpatialFaceEdit && (
                      <button
                        type="button"
                        data-testid="btn-auto-cnc-pass"
                        disabled={cncFixBusy}
                        onClick={() => void handleAutoCncConvert()}
                        className="w-full py-1.5 px-2 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-200 text-[10.5px] font-mono inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                      >
                        {cncFixBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Wrench className="w-3 h-3" />
                        )}
                        <span>Auto-Convert for 3-Axis CNC</span>
                      </button>
                    )}
                    {cncFixStatus && (
                      <p className="text-[10px] font-sans text-emerald-300 leading-snug">
                        {cncFixStatus}
                      </p>
                    )}
                  </div>
                )}
              </section>

              {/* Inspection Aids: Datums & Section Plane */}
              <section className="p-3.5 space-y-2.5">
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
                      {sectionAxis}-Plane Section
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

              {/* External CFD / FEM Solver Handoff (OpenFOAM, CalculiX/Abaqus, PyANSYS + AP242 STEP) */}
              <section
                className="p-3.5 space-y-2"
                data-testid="external-solver-handoff-panel"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                    <Package className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span>External Solver Handoff</span>
                  </h2>
                  <span className="text-[10px] font-mono text-emerald-300 tabular-nums">
                    {solverBoundaryTags.length} BCs
                  </span>
                </div>
                <div className="text-[10px] font-mono text-[#8E9BB0] flex items-center justify-between">
                  <span>OpenFOAM · CalculiX · PyANSYS</span>
                  <span className="text-cyan-300">
                    {occtState.audit?.meshabilityGrade ?? 'AP242 STEP'}
                  </span>
                </div>

                {/* Pillar 1: Semantic B-Rep DNA Survival Readout */}
                <div
                  data-testid="semantic-dna-status"
                  className="px-2 py-1 rounded bg-[#0A0F1A] border border-emerald-500/30 flex items-center justify-between text-[9.5px] font-mono"
                >
                  <span className="text-emerald-300">Semantic B-Rep DNA</span>
                  <span className="text-[#CBD5E1] tabular-nums">
                    {dnaRebindReport && dnaRebindReport.totalTags > 0
                      ? `${dnaRebindReport.survivalPct}% survived (${dnaRebindReport.survivedCount}/${dnaRebindReport.totalTags})`
                      : `${occtState.audit?.faceCatalog?.length ?? 0} faces fingerprinted`}
                  </span>
                </div>

                {solverBoundaryTags.length === 0 ? (
                  <p className="text-[10.5px] text-[#8E9BB0] leading-snug">
                    Click any 3D B-Rep face to tag Inlet, Outlet, Fixed Support, or Load. Tags stay locked via Semantic DNA across edits.
                  </p>
                ) : (
                  <div
                    data-testid="solver-bc-tag-list"
                    className="space-y-1 max-h-28 overflow-y-auto"
                  >
                    {solverBoundaryTags.map((tag) => (
                      <div
                        key={tag.id}
                        className="flex items-center justify-between gap-1.5 px-2 py-1 rounded bg-[#0A0D14] border border-[#1E2636] text-[10px] font-mono"
                      >
                        <div className="min-w-0 truncate">
                          <span className="text-cyan-300 font-semibold">{tag.patchName}</span>
                          {tag.dnaHash && (
                            <span className="text-emerald-400/90 ml-1 text-[9px]">
                              {tag.dnaHash.slice(0, 14)}
                            </span>
                          )}
                          {typeof tag.magnitude === 'number' && tag.unit && (
                            <span className="text-[#94A3B8] ml-1.5">
                              {tag.magnitude} {tag.unit}
                            </span>
                          )}
                        </div>
                        {onRemoveSolverBoundaryTag && (
                          <button
                            type="button"
                            aria-label={`Remove boundary tag ${tag.patchName}`}
                            onClick={() => onRemoveSolverBoundaryTag(tag.id)}
                            className="text-[#64748B] hover:text-rose-400 shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {onExportSolverDeckZip && (
                  <button
                    type="button"
                    data-testid="btn-export-solver-deck"
                    disabled={exportingSolverDeck || occtState.status === 'COMPILING'}
                    onClick={() => void onExportSolverDeckZip()}
                    className="w-full py-1.5 px-2.5 rounded-md bg-[#162033] hover:bg-[#1E2C45] border border-cyan-500/45 text-cyan-200 text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    {exportingSolverDeck ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
                    ) : (
                      <Download className="w-3.5 h-3.5 text-cyan-400" />
                    )}
                    <span>
                      {exportingSolverDeck
                        ? 'Packing Solver Bundle...'
                        : 'Export Solver Bundle (.zip)'}
                    </span>
                  </button>
                )}

                {spec.replicadScript && occtState.audit?.isValid && (occtState.audit.pairwiseInterferenceMm3 ?? 0) <= 0.05 && (
                  <div className="space-y-1">
                    <button
                      type="button"
                      data-testid="btn-save-mechanism-memory"
                      disabled={memorySaving}
                      onClick={() => void handleSaveToMechanismMemory()}
                      className="w-full py-1.5 px-2.5 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 text-[10.5px] font-mono inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                    >
                      <span>{memorySaving ? 'Saving...' : 'Save Zero-Clash Mechanism to Memory'}</span>
                    </button>
                    {memorySaveStatus && (
                      <p className="text-[9.5px] font-mono text-emerald-300 leading-snug">
                        {memorySaveStatus}
                      </p>
                    )}
                  </div>
                )}
              </section>

              {/* Primary Stage Actions */}
              <section className="p-3.5 space-y-2">
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    data-testid="cad-download-step"
                    disabled={occtState.status === 'COMPILING'}
                    onClick={() => onDownloadRealStep('solid')}
                    className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-md bg-[#162033] hover:bg-[#1E2C45] border border-cyan-500/40 text-cyan-200 text-[11px] font-medium transition-colors disabled:opacity-60 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span>
                      {occtState.status === 'COMPILING' ? 'Compiling...' : 'STEP (.step)'}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="cad-download-3mf-primary"
                    disabled={!occtState.solidMesh || exporting3mf}
                    onClick={() => void handleDownload3mf()}
                    className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-md bg-[#162033] hover:bg-[#1E2C45] border border-emerald-500/40 text-emerald-200 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>{exporting3mf ? 'Packing...' : '3MF (.3mf)'}</span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={onProceedToMetrology}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors"
                >
                  <span>Run Metrology &amp; Visual Diff</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </section>
            </>
          ) : (
            <>
              {/* Multi-Body OpenCASCADE 8.0 Assembly, Exploded View & Live Clash Check */}
              <section className="p-4 space-y-2.5" data-testid="assembly-control-panel">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                    <Boxes className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Multi-Body Assembly</span>
                  </h2>
                  <button
                    type="button"
                    data-testid="toggle-assembly-mode"
                    onClick={onToggleAssemblyMode}
                    className={`px-2 py-1 rounded text-[10.5px] font-mono border transition-colors ${
                      assemblyMode
                        ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300 font-semibold'
                        : 'bg-[#0A0D14] border-[#243047] text-[#94A3B8] hover:text-[#E8EDF5]'
                    }`}
                  >
                    {assemblyMode ? 'Active' : 'Enable'}
                  </button>
                </div>

                {!assemblyMode ? (
                  <p className="text-[11px] text-[#8E9BB0] leading-snug">
                    Compile a part-aware OpenCASCADE 8.0 assembly (bolted flange, bearing housing, or fixture plate) with real BRepAlgo clash &amp; BRepExtrema clearance checks.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <label htmlFor="assembly-explode" className="text-[#94A3B8]">
                          Exploded View
                        </label>
                        <span className="font-mono tabular-nums text-cyan-300">
                          {explodePercent}%
                        </span>
                      </div>
                      <input
                        id="assembly-explode"
                        data-testid="assembly-explode-slider"
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={explodePercent}
                        onChange={(e) => onChangeExplodePercent(Number(e.target.value))}
                        className="w-full accent-cyan-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <label htmlFor="assembly-gap" className="text-[#94A3B8]">
                          Mating Axial Gap
                        </label>
                        <span
                          className={`font-mono tabular-nums ${
                            matingGapMm < -0.05 ? 'text-rose-400 font-semibold' : 'text-emerald-300'
                          }`}
                        >
                          {matingGapMm >= 0 ? `+${matingGapMm.toFixed(1)}` : matingGapMm.toFixed(1)} mm
                        </span>
                      </div>
                      <input
                        id="assembly-gap"
                        data-testid="assembly-gap-slider"
                        type="range"
                        min={-2.0}
                        max={4.0}
                        step={0.5}
                        value={matingGapMm}
                        onChange={(e) => onChangeMatingGapMm(Number(e.target.value))}
                        className="w-full accent-cyan-500"
                      />
                    </div>

                    {assemblyState.status === 'COMPILING' ? (
                      <div className="p-2 rounded bg-[#0A0D14] border border-[#1E2636] flex items-center gap-2 text-[11px] font-mono text-amber-300">
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        <span>Solving OCCT BRepExtrema &amp; clash...</span>
                      </div>
                    ) : assemblyState.error ? (
                      <p className="text-[10.5px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                        {assemblyState.error}
                      </p>
                    ) : assemblyState.audit ? (
                      <div
                        data-testid="assembly-audit-card"
                        className="p-2.5 rounded bg-[#0A0D14] border border-[#1E2636] space-y-2 text-[10.5px] font-mono tabular-nums"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[#8E9BB0]">Clash Gate</span>
                          <span
                            className={
                              assemblyState.audit.clashStatus === 'INTERFERENCE_DETECTED'
                                ? 'text-rose-400 font-semibold'
                                : 'text-emerald-400 font-semibold'
                            }
                          >
                            {assemblyState.audit.clashStatus}
                          </span>
                        </div>
                        {assemblyState.audit.matingMode && (
                          <div className="text-[10px] text-cyan-300">
                            Mate Mode: {assemblyState.audit.matingMode.replace(/_/g, ' ')}
                          </div>
                        )}
                        <div className="grid grid-cols-2 gap-y-0.5 text-[#CBD5E1]">
                          <span className="text-[#8E9BB0]">Min Clearance</span>
                          <span className="text-right">
                            {assemblyState.audit.minClearanceMm.toFixed(2)} mm
                          </span>
                          <span className="text-[#8E9BB0]">Interference Vol</span>
                          <span
                            className={`text-right ${
                              assemblyState.audit.interferenceVolumeMm3 > 0
                                ? 'text-rose-400 font-semibold'
                                : 'text-emerald-400'
                            }`}
                          >
                            {assemblyState.audit.interferenceVolumeMm3.toFixed(1)} mm³
                          </span>
                          <span className="text-[#8E9BB0]">Total Assembly</span>
                          <span className="text-right text-cyan-300">
                            {assemblyState.audit.bodyCount} bodies ·{' '}
                            {assemblyState.audit.totalMassGrams.toFixed(0)} g
                          </span>
                        </div>
                        {assemblyState.audit.note && (
                          <p className="text-[10px] font-sans text-[#94A3B8] leading-snug pt-1 border-t border-[#1A2233]">
                            {assemblyState.audit.note}
                          </p>
                        )}
                        {assemblyState.audit.mates && assemblyState.audit.mates.length > 0 && (
                          <div
                            data-testid="assembly-mates-list"
                            className="pt-1.5 border-t border-[#1A2233] space-y-1 text-[10px]"
                          >
                            <div className="text-[#8E9BB0] uppercase tracking-wider text-[9px]">
                              Solved Kinematic Mates ({assemblyState.audit.mates.length})
                            </div>
                            {assemblyState.audit.mates.map((mate) => (
                              <div
                                key={mate.id}
                                className="flex items-start justify-between gap-1.5 bg-[#0C121D] border border-[#1E293B] rounded px-1.5 py-1"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-cyan-300 font-semibold">
                                      {mate.kind.replace(/_/g, ' ')}
                                    </span>
                                    <span className="text-[#64748B]">−{mate.dofRemoved} DOF</span>
                                  </div>
                                  <div className="text-[#94A3B8] text-[9.5px] truncate">
                                    {mate.datumDesc}
                                  </div>
                                </div>
                                <span
                                  className={`shrink-0 font-semibold ${
                                    mate.satisfied ? 'text-emerald-400' : 'text-rose-400'
                                  }`}
                                >
                                  {mate.residualMm.toFixed(3)} mm
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="pt-1.5 border-t border-[#1A2233] space-y-0.5 text-[10px]">
                          {assemblyState.audit.bom.map((row) => (
                            <div key={row.id} className="flex items-center justify-between gap-2">
                              <span className="text-[#CBD5E1] truncate">
                                {row.qty}× {row.name}
                              </span>
                              <span className="text-[#8E9BB0] shrink-0">
                                {row.massGrams.toFixed(0)} g
                              </span>
                            </div>
                          ))}
                        </div>
                        <button
                          type="button"
                          data-testid="cad-download-assembly-step"
                          disabled={!assemblyState.assemblyStep}
                          onClick={onDownloadAssemblyStep}
                          className="w-full py-1.5 px-2 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 text-[10.5px] font-mono inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                        >
                          <Download className="w-3 h-3 shrink-0" />
                          <span>Download Assembly .STEP</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                )}
              </section>

              {/* Pillar 4: General-Purpose Closed-Loop Physics-Driven Auto-Optimizer */}
              <section className="p-4 space-y-2.5" data-testid="physics-optimizer-panel">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                    <Gauge className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Physics Auto-Optimizer</span>
                  </h2>
                  <span className="text-[9.5px] font-mono text-cyan-300/90">
                    Closed-Loop OCCT
                  </span>
                </div>
                <p className="text-[11px] text-[#8E9BB0] leading-snug">
                  Iteratively optimizes live B-Rep thickness, gussets, or fins for minimum mass at target safety factor.
                </p>

                <div className="grid grid-cols-3 gap-1.5 text-[10.5px] font-mono">
                  <label className="space-y-0.5">
                    <span className="text-[9.5px] text-[#8E9BB0] block">Load Mode</span>
                    <select
                      aria-label="Physics load mode"
                      value={optMode}
                      onChange={(e) => {
                        const next = e.target.value as PhysicsLoadMode;
                        setOptMode(next);
                        setOptMagnitude(
                          next === 'PRESSURE_BAR' ? 35 : next === 'AXIAL_FORCE_N' ? 12000 : 45,
                        );
                      }}
                      className="w-full rounded bg-[#0A0D14] border border-[#243047] px-1.5 py-1 text-[10px] text-[#E8EDF5] focus:outline-none focus:border-cyan-400"
                    >
                      <option value="PRESSURE_BAR">Pressure (bar)</option>
                      <option value="AXIAL_FORCE_N">Axial (N)</option>
                      <option value="THERMAL_WATTS">Thermal (W)</option>
                    </select>
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[9.5px] text-[#8E9BB0] block">Magnitude</span>
                    <input
                      aria-label="Load magnitude"
                      type="number"
                      min={1}
                      step={optMode === 'AXIAL_FORCE_N' ? 500 : 5}
                      value={optMagnitude}
                      onChange={(e) => setOptMagnitude(Math.max(1, Number(e.target.value) || 1))}
                      className="w-full rounded bg-[#0A0D14] border border-[#243047] px-1.5 py-1 text-[10.5px] text-[#E8EDF5] tabular-nums focus:outline-none focus:border-cyan-400"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[9.5px] text-[#8E9BB0] block">Target FoS</span>
                    <select
                      aria-label="Target safety factor"
                      value={optTargetFos}
                      onChange={(e) => setOptTargetFos(Number(e.target.value))}
                      className="w-full rounded bg-[#0A0D14] border border-[#243047] px-1.5 py-1 text-[10.5px] text-[#E8EDF5] tabular-nums focus:outline-none focus:border-cyan-400"
                    >
                      <option value={1.5}>1.5×</option>
                      <option value={2.0}>2.0×</option>
                      <option value={2.5}>2.5×</option>
                      <option value={3.0}>3.0×</option>
                    </select>
                  </label>
                </div>

                <button
                  type="button"
                  data-testid="btn-run-physics-optimizer"
                  disabled={optLoading}
                  onClick={handleRunPhysicsOptimize}
                  className="w-full py-1.5 px-2.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/45 text-cyan-200 text-[11px] font-mono font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {optLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>Optimizing &amp; Certifying B-Rep...</span>
                    </>
                  ) : (
                    <>
                      <Gauge className="w-3.5 h-3.5 shrink-0" />
                      <span>Auto-Optimize B-Rep</span>
                    </>
                  )}
                </button>

                {optError && (
                  <p className="text-[10.5px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                    {optError}
                  </p>
                )}

                {optResponse && (
                  <div
                    data-testid="physics-optimizer-result"
                    className="p-2.5 rounded bg-[#0A0D14] border border-cyan-500/35 space-y-2 text-[10.5px] font-mono tabular-nums"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[#8E9BB0]">Solver Status</span>
                      <span
                        className={
                          optResponse.result.feasible
                            ? 'text-emerald-400 font-semibold'
                            : 'text-amber-300 font-semibold'
                        }
                      >
                        {optResponse.result.feasible ? 'OPTIMIZED · VALID' : 'BOUNDARY LIMIT'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-y-0.5 text-[#CBD5E1]">
                      <span className="text-[#8E9BB0]">Safety Factor</span>
                      <span className="text-right text-emerald-300 font-semibold">
                        {optResponse.result.baseline.factorOfSafety.toFixed(2)}× →{' '}
                        {optResponse.result.optimized.factorOfSafety.toFixed(2)}×
                      </span>
                      <span className="text-[#8E9BB0]">Peak Stress</span>
                      <span className="text-right">
                        {optResponse.result.baseline.peakStressMpa.toFixed(0)} →{' '}
                        {optResponse.result.optimized.peakStressMpa.toFixed(0)} MPa
                      </span>
                      <span className="text-[#8E9BB0]">Part Mass</span>
                      <span className="text-right text-cyan-300">
                        {optResponse.result.baseline.estimatedMassGrams.toFixed(0)} →{' '}
                        {optResponse.result.optimized.estimatedMassGrams.toFixed(0)} g
                      </span>
                      {optResponse.result.optimized.junctionTempC !== undefined && (
                        <>
                          <span className="text-[#8E9BB0]">Junction T_j</span>
                          <span className="text-right text-amber-300">
                            {optResponse.result.baseline.junctionTempC?.toFixed(1)} →{' '}
                            {optResponse.result.optimized.junctionTempC.toFixed(1)} °C
                          </span>
                        </>
                      )}
                    </div>

                    {optResponse.result.parameterDeltas.length > 0 && (
                      <div className="pt-1.5 border-t border-[#1A2233] space-y-0.5 text-[10px]">
                        {optResponse.result.parameterDeltas.map((d) => (
                          <div key={d.key} className="flex items-center justify-between gap-2">
                            <span className="text-[#94A3B8] truncate">{d.label}</span>
                            <span className="text-cyan-300 shrink-0">
                              {d.before} → {d.after} {d.unit}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    <button
                      type="button"
                      data-testid="btn-apply-physics-opt"
                      onClick={() => {
                        onApplyConversationalEdit(optResponse.result.nextSpec, {
                          audit: optResponse.occtAudit,
                          solidMesh: optResponse.solidMesh,
                          fluidMesh: optResponse.fluidMesh,
                        });
                      }}
                      className="w-full py-1.5 px-2 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-200 text-[10.5px] font-mono font-semibold transition-colors"
                    >
                      Apply Optimized B-Rep ({optResponse.occtAudit.volumeCm3.toFixed(1)} cm³)
                    </button>
                  </div>
                )}
              </section>

              {/* v15.0: True 4D Dynamic Kinematic Interference Verifier */}
              {spec.kinematicJoints && spec.kinematicJoints.length > 0 && spec.replicadScript && (
                <section
                  className="p-4 border-b border-[#1E2636] space-y-2.5"
                  data-testid="kinematic-4d-audit-panel"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400" />
                      <span>4D Kinematic Clash Proof</span>
                    </h2>
                    <span className="text-[9.5px] font-mono text-cyan-300">
                      {spec.kinematicJoints.length} joints
                    </span>
                  </div>
                  <p className="text-[10.5px] text-[#8E9BB0] leading-snug">
                    Sweeps actual OCCT 8.0 B-Rep bodies through 0°–300° of motion to verify 0.0 mm³
                    dynamic interference across the full kinematic cycle.
                  </p>
                  <button
                    type="button"
                    data-testid="btn-run-4d-kinematics"
                    disabled={kin4dLoading}
                    onClick={() => void handleRunKinematic4dSweep()}
                    className="w-full py-1.5 px-2.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/45 text-cyan-200 text-[11px] font-mono font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    {kin4dLoading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        <span>Sweeping 4D B-Rep Motion...</span>
                      </>
                    ) : (
                      <span>Run 4D OCCT Motion Clash Sweep</span>
                    )}
                  </button>
                  {kin4dError && (
                    <p className="text-[10.5px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                      {kin4dError}
                    </p>
                  )}
                  {kin4dResult && (
                    <div
                      data-testid="kinematic-4d-result"
                      className={`p-2.5 rounded bg-[#0A0D14] border space-y-1.5 text-[10.5px] font-mono tabular-nums ${
                        kin4dResult.status === '4D_PROVEN'
                          ? 'border-emerald-500/40'
                          : 'border-rose-500/45'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`font-semibold ${
                            kin4dResult.status === '4D_PROVEN'
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {kin4dResult.status === '4D_PROVEN' ? '4D MOTION PROVEN' : 'DYNAMIC CLASH'}
                        </span>
                        <span className="text-[#E8EDF5]">
                          {kin4dResult.maxClashMm3.toFixed(3)} mm³
                        </span>
                      </div>
                      <p className="text-[10px] font-sans text-[#94A3B8] leading-snug">
                        {kin4dResult.summary}
                      </p>
                      <div className="grid grid-cols-4 gap-1 pt-1 border-t border-[#1A2233] text-[9.5px]">
                        {kin4dResult.perAngle.map((pt) => (
                          <div
                            key={pt.angleDeg}
                            className={`px-1.5 py-0.5 rounded text-center ${
                              pt.clashMm3 <= 0.25
                                ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/25'
                                : 'bg-rose-500/15 text-rose-300 border border-rose-500/35'
                            }`}
                          >
                            {pt.angleDeg}°: {pt.clashMm3 === 0 ? '0' : pt.clashMm3.toFixed(1)}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* v16.0 Breakthrough 1: Autonomous Parametric Destruction-Frontier Certifier & Bisection Safe-Envelope */}
              <section
                className="p-4 border-b border-[#1E2636] space-y-2.5"
                data-testid="parametric-chaos-certifier-panel"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                    <span>Parametric Break-Test &amp; Safe Envelope</span>
                  </h2>
                  <span className="text-[9.5px] font-mono text-amber-300">OCCT Bisection</span>
                </div>
                <p className="text-[10.5px] text-[#8E9BB0] leading-snug">
                  Stress-tests every slider min/max &amp; simultaneous worst-case corners in live
                  OCCT 8.0, bisects exact breaking thresholds, and clamps unsafe ranges.
                </p>

                <button
                  type="button"
                  data-testid="btn-run-chaos-certifier"
                  disabled={chaosLoading}
                  onClick={() => void handleRunChaosCertifier()}
                  className="w-full py-1.5 px-2.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/45 text-amber-200 text-[11px] font-mono font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {chaosLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>Fuzzing OCCT B-Rep Extremes...</span>
                    </>
                  ) : (
                    <span>Certify Parametric Envelope</span>
                  )}
                </button>

                {chaosError && (
                  <p className="text-[10.5px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                    {chaosError}
                  </p>
                )}

                {chaosCert && (
                  <div
                    data-testid="parametric-chaos-result"
                    className={`p-2.5 rounded bg-[#0A0D14] border space-y-2 text-[10px] font-mono tabular-nums ${
                      chaosCert.verdict === 'BULLETPROOF_ENVELOPE'
                        ? 'border-emerald-500/40'
                        : chaosCert.verdict === 'PARTIAL_BREAKING_POINTS'
                          ? 'border-amber-500/45'
                          : 'border-rose-500/45'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-semibold ${
                          chaosCert.verdict === 'BULLETPROOF_ENVELOPE'
                            ? 'text-emerald-400'
                            : chaosCert.verdict === 'PARTIAL_BREAKING_POINTS'
                              ? 'text-amber-300'
                              : 'text-rose-400'
                        }`}
                      >
                        {chaosCert.verdict === 'BULLETPROOF_ENVELOPE'
                          ? 'BULLETPROOF ENVELOPE'
                          : chaosCert.verdict === 'PARTIAL_BREAKING_POINTS'
                            ? 'BREAKING POINTS FOUND'
                            : 'FRAGILE TOPOLOGY'}
                      </span>
                      <span className="text-[#E8EDF5]">
                        {chaosCert.survivalScorePct}% ({chaosCert.passedProbes}/{chaosCert.totalProbesRun})
                      </span>
                    </div>

                    <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                      {chaosCert.parameters.map((p) => (
                        <div
                          key={p.key}
                          className="flex items-center justify-between gap-1.5 px-1.5 py-1 rounded bg-[#0E131F] border border-[#1A2233]"
                        >
                          <span className="text-[#CBD5E1] truncate" title={p.label}>
                            {p.key}
                          </span>
                          <span className="shrink-0 flex items-center gap-1.5">
                            <span
                              className={p.minPassed ? 'text-emerald-400' : 'text-rose-400'}
                              title={p.minFailureReason || 'Min passed'}
                            >
                              min:{p.minPassed ? 'OK' : `→${p.certifiedMin}`}
                            </span>
                            <span className="text-[#475569]">|</span>
                            <span
                              className={p.maxPassed ? 'text-emerald-400' : 'text-rose-400'}
                              title={p.maxFailureReason || 'Max passed'}
                            >
                              max:{p.maxPassed ? 'OK' : `→${p.certifiedMax}`}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>

                    {chaosCert.cornerProbes.length > 0 && (
                      <div className="grid grid-cols-2 gap-1 pt-1 border-t border-[#1A2233] text-[9.5px]">
                        {chaosCert.cornerProbes.map((cp) => (
                          <div
                            key={cp.name}
                            className={`px-1.5 py-1 rounded text-center ${
                              cp.passed
                                ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/25'
                                : 'bg-rose-500/15 text-rose-300 border border-rose-500/35'
                            }`}
                            title={cp.reason || cp.description}
                          >
                            {cp.name.includes('SHRINK') ? 'All-Min Corner' : 'All-Max Corner'}:{' '}
                            {cp.passed ? `PASS (${cp.mesherGrade})` : 'FAIL'}
                          </div>
                        ))}
                      </div>
                    )}

                    {chaosCert.recommendedClamps.length > 0 && (
                      <button
                        type="button"
                        data-testid="btn-clamp-safe-envelope"
                        onClick={handleApplySafeEnvelopeClamp}
                        className="w-full py-1.5 px-2 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-200 text-[10.5px] font-semibold transition-colors"
                      >
                        Auto-Clamp {chaosCert.recommendedClamps.length} Slider(s) to Certified Safe Bounds
                      </button>
                    )}

                    {chaosClampedNote && (
                      <p className="text-[10px] font-sans text-emerald-300">{chaosClampedNote}</p>
                    )}
                  </div>
                )}
              </section>

              {/* v8.0 Breakthrough 1: Live OCCT 8.0 Topological DFM, Buy-to-Fly & CNC Cost Inspector */}
              <section
                className="p-4 border-b border-[#1E2636] space-y-2.5"
                data-testid="dfm-inspector-panel"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5 text-emerald-400" />
                    <span>OCCT DFM &amp; CNC Cost</span>
                  </h2>
                  <span className="text-[9.5px] font-mono text-emerald-400">Live B-Rep</span>
                </div>
                <p className="text-[10.5px] text-[#8E9BB0] leading-snug">
                  Inspects real B-Rep hole ligaments, drill L/D, wall thickness, Buy-to-Fly billet
                  waste, and multi-quantity CNC/LPBF unit cost.
                </p>

                <button
                  type="button"
                  data-testid="btn-run-dfm-audit"
                  disabled={dfmLoading}
                  onClick={handleRunDfmAudit}
                  className="w-full py-1.5 px-2.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-200 text-[11px] font-mono font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {dfmLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>Auditing B-Rep Topology...</span>
                    </>
                  ) : (
                    <>
                      <Cpu className="w-3.5 h-3.5 shrink-0" />
                      <span>Run Live OCCT DFM &amp; Cost</span>
                    </>
                  )}
                </button>

                {dfmError && (
                  <p className="text-[10.5px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                    {dfmError}
                  </p>
                )}

                {dfmReport && (
                  <div
                    data-testid="dfm-audit-result"
                    className="p-2.5 rounded bg-[#0A0D14] border border-emerald-500/35 space-y-2 text-[10.5px] font-mono tabular-nums"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-semibold ${
                          dfmReport.overallScore >= 90
                            ? 'text-emerald-400'
                            : dfmReport.overallScore >= 75
                              ? 'text-cyan-300'
                              : 'text-amber-300'
                        }`}
                      >
                        {dfmReport.grade}
                      </span>
                      <span className="text-[#E8EDF5] font-semibold">
                        {dfmReport.overallScore}/100
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-y-0.5 text-[#CBD5E1] pt-1 border-t border-[#1A2233]">
                      <span className="text-[#8E9BB0]">Process</span>
                      <span className="text-right text-cyan-300">
                        {dfmReport.cost.recommendedProcess}
                      </span>
                      <span className="text-[#8E9BB0]">Buy-to-Fly</span>
                      <span className="text-right">
                        {dfmReport.cost.buyToFlyRatio.toFixed(2)}:1 ({dfmReport.cost.partMassGrams.toFixed(0)}g)
                      </span>
                      <span className="text-[#8E9BB0]">CNC Cycle</span>
                      <span className="text-right">
                        {dfmReport.cost.cncCycleTimeMin.toFixed(1)} min
                      </span>
                      <span className="text-[#8E9BB0]">Qty 1 / 10 / 100</span>
                      <span className="text-right text-emerald-300 font-semibold">
                        ${dfmReport.cost.unitCostQty1Usd.toFixed(0)} / $
                        {dfmReport.cost.unitCostQty10Usd.toFixed(0)} / $
                        {dfmReport.cost.unitCostQty100Usd.toFixed(0)}
                      </span>
                      <span className="text-[#8E9BB0]">LPBF Metal AM</span>
                      <span className="text-right text-amber-300">
                        ${dfmReport.cost.lpbfUnitCostUsd.toFixed(0)} ({dfmReport.cost.lpbfPrintTimeHrs.toFixed(1)}h)
                      </span>
                    </div>

                    <div className="pt-1.5 border-t border-[#1A2233] space-y-1.5 text-[10px]">
                      {dfmReport.checks.map((chk) => (
                        <div key={chk.id} className="space-y-0.5">
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-[#CBD5E1] leading-snug break-words min-w-0">
                              {chk.label}
                            </span>
                            <span
                              className={`shrink-0 font-semibold ${
                                chk.status === 'PASS'
                                  ? 'text-emerald-400'
                                  : chk.status === 'WARN'
                                    ? 'text-amber-300'
                                    : 'text-rose-400'
                              }`}
                            >
                              {chk.status}
                            </span>
                          </div>
                          <div className="text-[9.5px] text-[#94A3B8] leading-snug break-words">
                            {chk.measured}
                          </div>
                          <div className="text-[9px] text-[#64748B] leading-snug break-words">
                            Target: {chk.target}
                          </div>
                        </div>
                      ))}
                    </div>

                    {dfmHealNotes && dfmHealNotes.length > 0 && (
                      <div className="p-1.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-[9.5px] text-emerald-200 space-y-0.5">
                        {dfmHealNotes.map((note, idx) => (
                          <div key={idx}>• {note}</div>
                        ))}
                      </div>
                    )}

                    {dfmReport.autoHealableCount > 0 && (
                      <button
                        type="button"
                        data-testid="btn-dfm-auto-heal"
                        disabled={dfmHealLoading}
                        onClick={handleRunDfmAutoHeal}
                        className="w-full py-1.5 px-2 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-200 text-[10.5px] font-mono font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                      >
                        {dfmHealLoading ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            <span>Auto-Healing B-Rep...</span>
                          </>
                        ) : (
                          <span>
                            1-Click Auto-Heal DFM ({dfmReport.autoHealableCount} fix
                            {dfmReport.autoHealableCount > 1 ? 'es' : ''})
                          </span>
                        )}
                      </button>
                    )}
                  </div>
                )}
              </section>

              {/* v8.0 Breakthrough 2: Live OCCT 8.0 Multi-Candidate Generative Pareto Explorer */}
              <section
                className="p-4 border-b border-[#1E2636] space-y-2.5"
                data-testid="generative-pareto-panel"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Generative Pareto Explorer</span>
                  </h2>
                  <span className="text-[9.5px] font-mono text-cyan-400">4 Live B-Reps</span>
                </div>
                <p className="text-[10.5px] text-[#8E9BB0] leading-snug">
                  Compiles 4 trade-off variants (Ultra-Light, Pareto Knee, Heavy-Duty, Low-Cost DFM)
                  in live OCCT 8.0 under your active load case.
                </p>

                <button
                  type="button"
                  data-testid="btn-run-generative-pareto"
                  disabled={paretoLoading}
                  onClick={handleRunGenerativePareto}
                  className="w-full py-1.5 px-2.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/45 text-cyan-200 text-[11px] font-mono font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {paretoLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>Compiling 4 OCCT Variants...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5 shrink-0" />
                      <span>Explore 4 Pareto Variants</span>
                    </>
                  )}
                </button>

                {paretoError && (
                  <p className="text-[10.5px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                    {paretoError}
                  </p>
                )}

                {paretoReport && (
                  <div
                    data-testid="generative-pareto-results"
                    className="space-y-1.5 text-[10px] font-mono tabular-nums"
                  >
                    <div className="flex items-center justify-between text-[#8E9BB0] text-[9.5px]">
                      <span>{paretoReport.paretoCount} Pareto-optimal variants</span>
                      <span className="text-emerald-400">{paretoReport.durationMs} ms</span>
                    </div>
                    {paretoReport.candidates.map((cand) => (
                      <div
                        key={cand.id}
                        className="p-2 rounded bg-[#0A0D14] border border-[#243047] space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-[10.5px] font-semibold text-[#E8EDF5] truncate">
                            {cand.title}
                          </span>
                          {cand.paretoOptimal && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[9px] shrink-0">
                              PARETO
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-4 gap-1 text-[9.5px] text-[#CBD5E1]">
                          <span>{cand.massGrams.toFixed(0)}g</span>
                          <span className="text-emerald-300">FoS {cand.factorOfSafety.toFixed(1)}×</span>
                          <span className="text-cyan-300">DFM {cand.dfmScore}</span>
                          <span className="text-right text-amber-300">
                            ${cand.unitCostQty100Usd.toFixed(0)}
                          </span>
                        </div>
                        <button
                          type="button"
                          data-testid={`btn-load-pareto-${cand.id}`}
                          onClick={() => onApplyConversationalEdit(cand.nextSpec, null)}
                          className="w-full py-1 px-2 rounded bg-[#141C2B] hover:bg-cyan-500/20 border border-[#2A3752] hover:border-cyan-500/45 text-[#E8EDF5] hover:text-cyan-200 text-[10px] font-semibold transition-colors"
                        >
                          Load Variant into Live 3D ({cand.volumeCm3.toFixed(1)} cm³)
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* True 3D OpenCASCADE 8.0 Boolean Revision Diff (Rev A vs Rev B ECN) */}
              <section className="p-4 space-y-2.5" data-testid="diff-control-panel">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                    <GitCompareArrows className="w-3.5 h-3.5 text-emerald-400" />
                    <span>3D Revision Diff (ECN)</span>
                  </h2>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="btn-pin-rev-a"
                      onClick={onPinBaselineRevA}
                      title="Snapshot current geometry as Rev A baseline"
                      className="px-1.5 py-1 rounded text-[10px] font-mono bg-[#0A0D14] border border-[#243047] text-[#94A3B8] hover:text-[#E8EDF5] transition-colors"
                    >
                      Pin Rev A
                    </button>
                    <button
                      type="button"
                      data-testid="toggle-diff-mode"
                      onClick={onToggleDiffMode}
                      className={`px-2 py-1 rounded text-[10.5px] font-mono border transition-colors ${
                        diffMode
                          ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300 font-semibold'
                          : 'bg-[#0A0D14] border-[#243047] text-[#94A3B8] hover:text-[#E8EDF5]'
                      }`}
                    >
                      {diffMode ? 'Diff On' : 'Compare'}
                    </button>
                  </div>
                </div>

                {!diffMode ? (
                  <p className="text-[11px] text-[#8E9BB0] leading-snug">
                    Computes exact OpenCASCADE 3D Boolean delta (<span className="text-emerald-400">Added Green</span> / <span className="text-rose-400">Removed Red</span>) between Rev A baseline and active Rev B.
                  </p>
                ) : diffState.status === 'COMPILING' ? (
                  <div className="p-2 rounded bg-[#0A0D14] border border-[#1E2636] flex items-center gap-2 text-[11px] font-mono text-amber-300">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>Computing OCCT 3D Boolean Diff...</span>
                  </div>
                ) : diffState.error ? (
                  <p className="text-[10.5px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                    {diffState.error}
                  </p>
                ) : diffState.audit ? (
                  <div
                    data-testid="diff-audit-card"
                    className="p-2.5 rounded bg-[#0A0D14] border border-emerald-500/35 space-y-1.5 text-[10.5px] font-mono tabular-nums"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[#8E9BB0]">ECN Status</span>
                      <span
                        className={
                          diffState.audit.hasGeometryChange
                            ? 'text-emerald-400 font-semibold'
                            : 'text-cyan-300 font-semibold'
                        }
                      >
                        {diffState.audit.hasGeometryChange ? 'MODIFIED' : 'IDENTICAL'} (
                        {diffState.audit.percentChanged.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-y-0.5 text-[#CBD5E1]">
                      <span className="text-emerald-400">+ Added (B \ A)</span>
                      <span className="text-right text-emerald-300 font-semibold">
                        +{diffState.audit.addedVolumeCm3.toFixed(2)} cm³
                      </span>
                      <span className="text-rose-400">− Removed (A \ B)</span>
                      <span className="text-right text-rose-300 font-semibold">
                        −{diffState.audit.removedVolumeCm3.toFixed(2)} cm³
                      </span>
                      <span className="text-[#8E9BB0]">Δ Mass (Rev A → B)</span>
                      <span className="text-right text-cyan-300 font-semibold">
                        {diffState.audit.deltaMassGrams >= 0 ? '+' : ''}
                        {diffState.audit.deltaMassGrams.toFixed(1)} g
                      </span>
                      <span className="text-[#8E9BB0]">Vol A → Vol B</span>
                      <span className="text-right">
                        {diffState.audit.volACm3.toFixed(1)} → {diffState.audit.volBCm3.toFixed(1)} cm³
                      </span>
                    </div>
                  </div>
                ) : null}
              </section>

              {/* Implicit SDF TPMS Lattice Infill Preview (STL Export) */}
              <section className="p-4 space-y-2.5" data-testid="tpms-lattice-card">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-amber-400" />
                    <span>TPMS Lattice Preview (STL)</span>
                  </h2>
                  <button
                    type="button"
                    data-testid="btn-toggle-tpms"
                    onClick={() => setTpmsEnabled((prev) => !prev)}
                    className={`px-2 py-1 rounded text-[10.5px] font-mono border transition-colors ${
                      tpmsEnabled
                        ? 'bg-amber-500/20 border-amber-500/50 text-amber-300 font-semibold'
                        : 'bg-[#0A0D14] border-[#243047] text-[#94A3B8] hover:text-[#E8EDF5]'
                    }`}
                  >
                    {tpmsEnabled ? 'Active' : 'Enable'}
                  </button>
                </div>

                {!tpmsEnabled ? (
                  <p className="text-[11px] text-[#8E9BB0] leading-snug">
                    Generates a Marching-Tetrahedra TPMS infill preview (Gyroid / Schwarz-D / Schwarz-P) centered on the live OCCT bounding box for standalone STL export (not boolean-merged into AP242 STEP).
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: 'GYROID', label: 'Gyroid' },
                          { id: 'SCHWARZ_D', label: 'Schwarz-D' },
                          { id: 'SCHWARZ_P', label: 'Schwarz-P' },
                        ] as { id: TpmsSurfaceType; label: string }[]
                      ).map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setTpmsSurface(s.id)}
                          className={`py-1 rounded text-[10px] font-mono border transition-colors ${
                            tpmsSurface === s.id
                              ? 'bg-amber-500/20 border-amber-500/50 text-amber-200 font-semibold'
                              : 'bg-[#0A0D14] border-[#1E2636] text-[#94A3B8] hover:text-[#E8EDF5]'
                          }`}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>

                    <div className="space-y-1.5 text-[11px]">
                      <label className="block space-y-0.5">
                        <div className="flex justify-between">
                          <span className="text-[#94A3B8]">Unit Cell Size (L)</span>
                          <span className="font-mono text-amber-300">{tpmsCellMm} mm</span>
                        </div>
                        <input
                          type="range"
                          min={6}
                          max={18}
                          step={1}
                          value={tpmsCellMm}
                          onChange={(e) => setTpmsCellMm(Number(e.target.value))}
                          className="w-full accent-amber-400"
                        />
                      </label>
                      <label className="block space-y-0.5">
                        <div className="flex justify-between">
                          <span className="text-[#94A3B8]">Sheet Wall Thickness</span>
                          <span className="font-mono text-amber-300">{tpmsWallMm.toFixed(1)} mm</span>
                        </div>
                        <input
                          type="range"
                          min={0.8}
                          max={2.6}
                          step={0.2}
                          value={tpmsWallMm}
                          onChange={(e) => setTpmsWallMm(Number(e.target.value))}
                          className="w-full accent-amber-400"
                        />
                      </label>
                    </div>

                    {tpmsLattice && (
                      <div
                        data-testid="tpms-metrics-readout"
                        className="p-2 rounded bg-[#0A0D14] border border-amber-500/35 space-y-1 text-[10.5px] font-mono tabular-nums"
                      >
                        <div className="flex justify-between">
                          <span className="text-[#8E9BB0]">Mass Savings</span>
                          <span className="text-emerald-400 font-semibold">
                            −{tpmsLattice.metrics.massSavingsPct}% ({tpmsLattice.metrics.latticeMassGrams} g)
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#8E9BB0]">Relative Density</span>
                          <span className="text-[#E8EDF5]">
                            {tpmsLattice.metrics.relativeDensityPct}% (Porosity {tpmsLattice.metrics.porosityPct}%)
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#8E9BB0]">Heat-Transfer Area</span>
                          <span className="text-cyan-300">
                            {tpmsLattice.metrics.heatTransferMultiplier}× ({tpmsLattice.metrics.latticeSurfaceAreaCm2} cm²)
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#8E9BB0]">Marching Tets Mesh</span>
                          <span className="text-amber-300">
                            {tpmsLattice.metrics.triangleCount.toLocaleString()} tris
                          </span>
                        </div>
                        <button
                          type="button"
                          data-testid="btn-download-tpms-stl"
                          onClick={handleDownloadTpmsStl}
                          className="mt-1.5 w-full py-1.5 px-2 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-[10.5px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
                        >
                          <Download className="w-3 h-3" />
                          <span>Download TPMS Lattice (.stl)</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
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

              {/* Pillar 4: One-Click Manufacturing Process Morphing Compiler (Active OCCT B-Rep Rewriting) */}
              {onApplyProcessMorph && (
                <section className="p-4 space-y-2.5" data-testid="process-morph-panel">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-semibold text-[#CBD5E1] inline-flex items-center gap-1.5">
                      <Wrench className="w-3.5 h-3.5 text-amber-400" />
                      <span>Process Morph Compiler</span>
                    </h2>
                    <span className="text-[9.5px] font-mono text-amber-300">
                      Live B-Rep Rewrite
                    </span>
                  </div>
                  <p className="text-[10.5px] text-[#8E9BB0] leading-snug">
                    Actively re-synthesizes OCCT B-Rep walls, powder drain ports, cutter corner radii, and draft collars for your target production process.
                  </p>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'LPBF_METAL_AM', label: 'LPBF AM' },
                        { id: 'CNC_5AXIS', label: '5-Axis CNC' },
                        { id: 'DIE_CASTING', label: 'Casting' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        disabled={morphLoading}
                        data-testid={`btn-morph-${m.id.toLowerCase()}`}
                        onClick={() => void handleRunProcessMorph(m.id)}
                        className={`py-1.5 px-1.5 rounded text-[10px] font-mono font-medium transition-colors border disabled:opacity-50 ${
                          morphResult?.targetProcess === m.id
                            ? 'bg-amber-500/20 text-amber-200 border-amber-500/50'
                            : 'bg-[#0A0D14] text-[#CBD5E1] border-[#243047] hover:bg-[#172136]'
                        }`}
                      >
                        {morphLoading ? '...' : m.label}
                      </button>
                    ))}
                  </div>
                  {morphResult && morphResult.targetProcess !== 'ORIGINAL' && (
                    <div
                      data-testid="process-morph-result"
                      className="p-2 rounded bg-[#0A0D14] border border-amber-500/35 space-y-1.5 text-[10px] font-mono"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-amber-300 font-semibold truncate">
                          {morphResult.processLabel}
                        </span>
                        <span className="text-emerald-400 shrink-0">
                          {morphResult.estimatedUnitCostChangePct}% cost
                        </span>
                      </div>
                      <div className="space-y-1">
                        {morphResult.deltas.map((d, i) => (
                          <div key={i} className="text-[#CBD5E1] leading-snug">
                            <span className="text-cyan-300">{d.rule}:</span> {d.after}
                          </div>
                        ))}
                      </div>
                      <button
                        type="button"
                        data-testid="btn-morph-restore"
                        disabled={morphLoading}
                        onClick={() => void handleRunProcessMorph('ORIGINAL')}
                        className="w-full py-1 rounded bg-[#141C2B] hover:bg-[#1D273B] border border-[#28354E] text-[#CBD5E1] text-[10px]"
                      >
                        Restore Original Engineering B-Rep
                      </button>
                    </div>
                  )}
                  {morphError && (
                    <p className="text-[10px] font-mono text-rose-400">{morphError}</p>
                  )}
                </section>
              )}
            </>
          )}
        </div>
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
          assemblyMode={assemblyMode}
          assemblyState={assemblyState}
          explodePercent={explodePercent}
          diffMode={diffMode}
          diffState={diffState}
          solverHotspots={solverHotspots}
          tpmsLattice={tpmsLattice}
          pickedFace={pickedPart?.pickedFace ?? null}
          solverBoundaryTags={solverBoundaryTags}
          onChangeDisplayMode={setDisplayMode}
          onPickPart={setPickedPart}
        />

        {/* OCCT Kernel Error Recovery Banner */}
        {occtState.status === 'ERROR' && (
          <div
            data-testid="viewport-occt-error-banner"
            className="absolute top-12 right-3 z-20 max-w-[340px] flex items-center gap-2.5 px-3 py-2 rounded bg-[#1A0D12] border border-rose-500/60 text-[11px] text-rose-100 shadow-lg"
          >
            <span className="truncate flex-1" title={occtState.error ?? undefined}>
              {occtState.error || 'OpenCASCADE B-Rep build failed.'}
            </span>
            {onRetryOcctBuild && (
              <button
                type="button"
                data-testid="viewport-retry-occt-btn"
                onClick={onRetryOcctBuild}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-500/25 hover:bg-rose-500/40 border border-rose-400/50 text-rose-50 text-[10.5px] font-semibold shrink-0 transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}

        {/* Active Feature History Rollback / Suppression Banner */}
        {isHistoryActive(historyConfig) && (
          <div
            data-testid="viewport-history-banner"
            className="absolute top-12 left-3 z-20 flex items-center gap-2 px-2.5 py-1.5 rounded bg-[#0E1524] border border-cyan-500/60 text-[10.5px] font-mono text-cyan-200 shadow-lg"
          >
            <History className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>
              {historyConfig.rollbackStepIndex !== null
                ? `ROLLBACK: Step ${historyConfig.rollbackStepIndex}/${occtState.audit?.featureLedger?.length ?? '?'}`
                : 'HISTORY FILTER'}
              {historyConfig.suppressedSteps.length > 0
                ? ` · ${historyConfig.suppressedSteps.length} SUPPRESSED`
                : ''}
            </span>
            <button
              type="button"
              data-testid="viewport-restore-history-btn"
              onClick={onResetFeatureHistory}
              className="ml-1 px-1.5 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/50 text-cyan-100 text-[10px] font-semibold transition-colors"
            >
              Restore Full Model
            </button>
          </div>
        )}

        {/* Spatial B-Rep Face Copilot & Bidirectional 3D Raycast Inspector (solid opaque surface, zero backdrop-filter) */}
        {pickedPart && (pickedPart.pickedFace || pickedFeature) && (
          <div
            data-testid={pickedPart.pickedFace ? 'spatial-brep-copilot' : 'picked-3d-part-card'}
            className="absolute bottom-20 left-3 z-20 w-[310px] rounded-md bg-[#0E1524] border border-cyan-500/55 p-2.5 space-y-2 text-xs shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-1.5 text-cyan-300 font-semibold truncate">
                  <Crosshair className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    {pickedPart.pickedFace
                      ? `Face #${pickedPart.pickedFace.id} · ${pickedPart.pickedFace.geomType}${
                          pickedPart.pickedFace.diameterMm
                            ? ` Ø${pickedPart.pickedFace.diameterMm.toFixed(1)} mm`
                            : ''
                        }`
                      : pickedPart.label}
                  </span>
                </div>
                <div className="font-mono text-[10px] text-[#8E9BB0] truncate">
                  {pickedPart.pickedFace
                    ? `${pickedPart.pickedFace.bodyName ?? pickedPart.label} · ${pickedPart.pickedFace.cncAccess.replace(/_/g, ' ')}`
                    : `Tag: ${pickedPart.partTag}${pickedFeature ? ` · ${pickedFeature.id}` : ''}`}
                </div>
              </div>
              <button
                type="button"
                aria-label="Clear 3D selection"
                onClick={() => {
                  setPickedPart(null);
                  setSpatialStatus(null);
                  setSpatialError(null);
                }}
                className="p-0.5 text-[#8E9BB0] hover:text-[#E8EDF5]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {pickedPart.pickedFace ? (
              <>
                {/* Analytical OCCT Face Telemetry */}
                <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px] tabular-nums bg-[#090D16] border border-[#1E2636] rounded p-2">
                  <div>
                    <div className="text-[#64748B]">Area</div>
                    <div className="text-[#E8EDF5]">
                      {pickedPart.pickedFace.areaMm2.toFixed(0)} mm²
                    </div>
                  </div>
                  <div>
                    <div className="text-[#64748B]">Normal</div>
                    <div className="text-cyan-300">
                      ({pickedPart.pickedFace.normal[0].toFixed(1)},
                      {pickedPart.pickedFace.normal[1].toFixed(1)},
                      {pickedPart.pickedFace.normal[2].toFixed(1)})
                    </div>
                  </div>
                  <div>
                    <div className="text-[#64748B]">Center (mm)</div>
                    <div className="text-[#CBD5E1] truncate">
                      {pickedPart.pickedFace.centerMm.map((v) => v.toFixed(0)).join(',')}
                    </div>
                  </div>
                </div>

                {/* Direct Face-Anchored B-Rep Operations */}
                {onApplySpatialFaceEdit && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#8E9BB0]">
                      Direct Face Modeling (OCCT 8.0)
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { label: 'Cut Ø10 Bore', req: { kind: 'CUT_BORE', diameterMm: 10 } },
                          { label: 'Add Ø18 Boss', req: { kind: 'ADD_BOSS', diameterMm: 18, depthMm: 8 } },
                          { label: 'ISO M6 C-Bore', req: { kind: 'COUNTERBORE_SHCS', boltSize: 'M6' } },
                          { label: 'Fillet R1.5', req: { kind: 'FILLET_EDGES', radiusMm: 1.5 } },
                          { label: 'Chamfer C1', req: { kind: 'CHAMFER_EDGES', radiusMm: 1.0 } },
                          { label: 'Mount NEMA 23', req: { kind: 'MOUNT_NEMA', nemaFrame: 'NEMA 23' } },
                        ] as { label: string; req: FaceAnchoredEditRequest }[]
                      ).map((op) => (
                        <button
                          key={op.label}
                          type="button"
                          disabled={spatialBusy}
                          onClick={() =>
                            pickedPart.pickedFace && void executeFaceEdit(pickedPart.pickedFace, op.req)
                          }
                          className="py-1 px-1.5 rounded bg-[#141D2F] hover:bg-[#1C2A44] border border-[#263552] text-[10px] font-mono text-[#E2E8F0] whitespace-nowrap transition-colors disabled:opacity-50"
                        >
                          {op.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        data-testid="spatial-face-cmd-input"
                        value={spatialCmdText}
                        onChange={(e) => setSpatialCmdText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && spatialCmdText.trim() && pickedPart.pickedFace) {
                            void executeFaceEdit(pickedPart.pickedFace, {
                              kind: 'NATURAL_LANGUAGE',
                              commandText: spatialCmdText.trim(),
                            });
                          }
                        }}
                        placeholder="e.g. add 14 mm boss 8 mm tall..."
                        className="flex-1 min-w-0 bg-[#090D16] border border-[#243047] rounded px-2 py-1 text-[10.5px] text-[#E8EDF5] placeholder:text-[#64748B] focus:outline-none focus:border-cyan-400"
                      />
                      <button
                        type="button"
                        data-testid="spatial-face-cmd-run"
                        disabled={spatialBusy || !spatialCmdText.trim()}
                        onClick={() =>
                          pickedPart.pickedFace &&
                          spatialCmdText.trim() &&
                          void executeFaceEdit(pickedPart.pickedFace, {
                            kind: 'NATURAL_LANGUAGE',
                            commandText: spatialCmdText.trim(),
                          })
                        }
                        className="px-2.5 py-1 rounded bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-[10.5px] font-semibold shrink-0 disabled:opacity-50"
                      >
                        {spatialBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Run'}
                      </button>
                    </div>
                  </div>
                )}

                {/* External Solver Boundary Condition Tagger (OpenFOAM / CalculiX / PyANSYS) */}
                {onAddSolverBoundaryTag && (
                  <div className="pt-1.5 border-t border-[#1D2840] space-y-1.5">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#8E9BB0] inline-flex items-center gap-1">
                      <Tag className="w-3 h-3 text-emerald-400" />
                      <span>External Solver Boundary Tag</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label="Boundary condition type"
                        data-testid="solver-bc-kind-select"
                        value={bcKind}
                        onChange={(e) => {
                          const nextKind = e.target.value as ExternalBoundaryKind;
                          setBcKind(nextKind);
                          const defaultMagMap: Partial<Record<ExternalBoundaryKind, string>> = {
                            FORCE_LOAD: '5000',
                            PRESSURE_LOAD: '10',
                            INLET: '15',
                            OUTLET: '1',
                            THERMAL_FLUX: '25000',
                          };
                          if (defaultMagMap[nextKind]) {
                            setBcMagnitude(defaultMagMap[nextKind]);
                          }
                        }}
                        className="flex-1 min-w-0 bg-[#090D16] border border-[#243047] rounded px-1.5 py-1 text-[10px] font-mono text-[#E8EDF5] focus:outline-none focus:border-emerald-400"
                      >
                        <option value="FIXED_SUPPORT">FIXED_SUPPORT</option>
                        <option value="FORCE_LOAD">FORCE_LOAD (N)</option>
                        <option value="PRESSURE_LOAD">PRESSURE_LOAD (MPa)</option>
                        <option value="INLET">INLET (m/s)</option>
                        <option value="OUTLET">OUTLET (bar)</option>
                        <option value="WALL_NO_SLIP">WALL_NO_SLIP</option>
                        <option value="THERMAL_FLUX">THERMAL_FLUX (W/m²)</option>
                        <option value="SYMMETRY">SYMMETRY</option>
                      </select>
                      {(bcKind === 'FORCE_LOAD' ||
                        bcKind === 'PRESSURE_LOAD' ||
                        bcKind === 'INLET' ||
                        bcKind === 'OUTLET' ||
                        bcKind === 'THERMAL_FLUX') && (
                        <input
                          type="number"
                          aria-label="Boundary magnitude"
                          data-testid="solver-bc-magnitude-input"
                          value={bcMagnitude}
                          onChange={(e) => setBcMagnitude(e.target.value)}
                          className="w-16 bg-[#090D16] border border-[#243047] rounded px-1.5 py-1 text-[10px] font-mono text-[#E8EDF5] tabular-nums focus:outline-none focus:border-emerald-400"
                        />
                      )}
                      <button
                        type="button"
                        data-testid="tag-solver-bc-btn"
                        onClick={() =>
                          pickedPart.pickedFace && handleTagPickedFace(pickedPart.pickedFace)
                        }
                        className="px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/50 text-emerald-200 text-[10px] font-mono font-semibold shrink-0 transition-colors"
                      >
                        Tag Face
                      </button>
                    </div>
                  </div>
                )}

                {spatialStatus && (
                  <p
                    data-testid="spatial-face-status"
                    className="text-[10px] font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded px-2 py-1 leading-snug"
                  >
                    {spatialStatus}
                  </p>
                )}
                {spatialError && (
                  <p className="text-[10px] font-mono text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1 leading-snug">
                    {spatialError}
                  </p>
                )}
              </>
            ) : (
              pickedFeature && (
                <>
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
                </>
              )
            )}

            {pickedFeature && spec.partFamily !== 'custom_program' && (
              <button
                type="button"
                onClick={() => onJumpToBlueprintFeature(pickedFeature.id)}
                className="w-full py-1.5 px-2.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 text-[10.5px] font-medium transition-colors"
              >
                Inspect {pickedFeature.id} on 2D Blueprint →
              </button>
            )}
          </div>
        )}
      </main>

      {/* RIGHT INSPECTOR: Live CadQuery 2.x Code, Mesh Inertia & Semantic Face Tags */}
      <aside className="w-full lg:w-[360px] shrink-0 bg-[#111622] border-t lg:border-t-0 lg:border-l border-[#1E2636] flex flex-col overflow-hidden">
        <div
          className="h-10 shrink-0 px-1 border-b border-[#1E2636] flex items-center justify-between gap-0.5 bg-[#0D111A] overflow-x-auto"
          role="tablist"
          aria-label="CAD code and specification inspector"
        >
          {spec.apexBrain && (
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'APEX'}
              data-testid="tab-apex-brain"
              onClick={() => setRightTab('APEX')}
              className={`px-1.5 py-1.5 rounded text-[10px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                rightTab === 'APEX'
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                  : 'text-cyan-300/80 hover:text-cyan-200'
              }`}
            >
              <Sparkles className="w-3 h-3 shrink-0" />
              <span>Apex</span>
            </button>
          )}
          {spec.replicadScript && (
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'REPLICAD'}
              data-testid="tab-replicad-js"
              onClick={() => setRightTab('REPLICAD')}
              className={`px-1.5 py-1.5 rounded text-[10px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                rightTab === 'REPLICAD'
                  ? 'bg-[#1A2233] text-cyan-300'
                  : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
              }`}
            >
              <Cpu className="w-3 h-3 shrink-0" />
              <span>Replicad</span>
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'CADQUERY'}
            onClick={() => setRightTab('CADQUERY')}
            className={`px-1.5 py-1.5 rounded text-[10px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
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
            data-testid="tab-brep-mass"
            title="B-Rep Topology & Mass Properties"
            onClick={() => setRightTab('DATUMS')}
            className={`px-1.5 py-1.5 rounded text-[10px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              rightTab === 'DATUMS'
                ? 'bg-[#1A2233] text-cyan-300'
                : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
            }`}
          >
            <Layers className="w-3 h-3 shrink-0" />
            <span>B-Rep</span>
          </button>
          {spec.cadProgram && (
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'IR'}
              data-testid="tab-cad-program-ir"
              onClick={() => setRightTab('IR')}
              className={`px-1.5 py-1.5 rounded text-[10px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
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
            className={`px-1.5 py-1.5 rounded text-[10px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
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
          {rightTab === 'APEX' && spec.apexBrain && (
            <div className="space-y-4" data-testid="apex-brain-panel">
              {/* Executive Architecture Brief */}
              <div className="p-3 rounded bg-[#0C1220] border border-cyan-500/40 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-cyan-300">
                    {spec.apexBrain.archetypeLabel}
                  </span>
                  <span className="text-[10px] font-mono text-emerald-300 tabular-nums">
                    {(spec.apexBrain.totalCompileTimeMs / 1000).toFixed(1)}s · 3 OCCT Builds
                  </span>
                </div>
                <p className="text-[11px] text-[#CBD5E1] leading-snug">
                  {spec.apexBrain.targetLoadDesc}
                </p>
                <div className="flex items-center justify-between text-[10px] font-mono text-[#8E9BB0] pt-1 border-t border-[#1C2840]">
                  <span>{spec.apexBrain.alloyName}</span>
                  <span>σy {spec.apexBrain.yieldMpa} MPa · FoS ≥ {spec.apexBrain.targetFos}</span>
                </div>
              </div>

              {/* 3-Candidate Competitive OpenCASCADE 8.0 Tournament */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-semibold text-[#E8EDF5] uppercase tracking-wider">
                    3-Variant OCCT Tournament
                  </h3>
                  <span className="text-[10px] font-mono text-[#8E9BB0]">
                    Click to swap 3D solid
                  </span>
                </div>
                <div className="space-y-2">
                  {spec.apexBrain.candidates.map((cand) => {
                    const isActive = spec.apexBrain?.activeCandidateId === cand.id;
                    return (
                      <button
                        key={cand.id}
                        type="button"
                        data-testid={`apex-candidate-${cand.id.toLowerCase()}`}
                        onClick={() => onSelectApexCandidate?.(cand.id)}
                        className={`w-full text-left p-2.5 rounded border transition-colors space-y-1.5 ${
                          isActive
                            ? 'bg-cyan-500/15 border-cyan-400/70'
                            : 'bg-[#0C101A] border-[#1E2636] hover:border-[#334463]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[11.5px] font-semibold text-[#E8EDF5] truncate">
                              {cand.label}
                            </div>
                            <div className="text-[10px] text-[#8E9BB0] truncate">
                              {cand.tagline}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-[11px] font-mono font-bold text-cyan-300 tabular-nums">
                              {cand.engineeringScore}/100
                            </div>
                            <div className="text-[9.5px] font-mono text-emerald-300">
                              {isActive ? 'ACTIVE' : cand.isWinner ? 'TOP PICK' : 'SWITCH'}
                            </div>
                          </div>
                        </div>
                        <div className="grid grid-cols-4 gap-1 text-[10px] font-mono tabular-nums pt-1 border-t border-[#1B2436]">
                          <div>
                            <div className="text-[#64748B]">Mass</div>
                            <div className="text-[#E8EDF5]">{cand.massGrams.toFixed(0)} g</div>
                          </div>
                          <div>
                            <div className="text-[#64748B]">ΔMass</div>
                            <div
                              className={
                                cand.massDeltaPct < 0
                                  ? 'text-emerald-300'
                                  : cand.massDeltaPct > 0
                                    ? 'text-amber-300'
                                    : 'text-[#CBD5E1]'
                              }
                            >
                              {cand.massDeltaPct > 0 ? '+' : ''}
                              {cand.massDeltaPct}%
                            </div>
                          </div>
                          <div>
                            <div className="text-[#64748B]">Est. FoS</div>
                            <div className="text-cyan-300">{cand.estimatedFos.toFixed(2)}×</div>
                          </div>
                          <div>
                            <div className="text-[#64748B]">Clash</div>
                            <div
                              className={
                                cand.pairwiseInterferenceMm3 <= 0.1
                                  ? 'text-emerald-300'
                                  : 'text-rose-300'
                              }
                            >
                              {cand.pairwiseInterferenceMm3.toFixed(1)} mm³
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Kinematic Joint Laws */}
              {spec.kinematicJoints && spec.kinematicJoints.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[11px] font-semibold text-[#E8EDF5] uppercase tracking-wider">
                      Live Kinematic Mechanism ({spec.kinematicJoints.length} joints)
                    </h3>
                    <span className="text-[10px] font-mono text-cyan-300">
                      Press Simulate ↓
                    </span>
                  </div>
                  <div className="border border-[#1E2636] rounded divide-y divide-[#1A2233] bg-[#0C101A]">
                    {spec.kinematicJoints.map((j, idx) => (
                      <div key={idx} className="px-2.5 py-1.5 text-[10.5px] space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[#E8EDF5]">{j.bodyName}</span>
                          <span className="font-mono text-[9.5px] text-cyan-300">{j.kind}</span>
                        </div>
                        <div className="font-mono text-[10px] text-[#8E9BB0]">{j.lawLabel}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Causal Conflict Auto-Repairs */}
              {spec.apexBrain.autoRepairs.length > 0 && (
                <div className="space-y-1.5" data-testid="apex-auto-repairs">
                  <h3 className="text-[11px] font-semibold text-amber-300 uppercase tracking-wider">
                    Causal Auto-Repairs ({spec.apexBrain.autoRepairs.length})
                  </h3>
                  <div className="space-y-1.5">
                    {spec.apexBrain.autoRepairs.map((rep, idx) => (
                      <div
                        key={idx}
                        className="p-2.5 rounded bg-amber-500/8 border border-amber-500/35 space-y-1 text-[10.5px]"
                      >
                        <div className="font-medium text-amber-200">{rep.issue}</div>
                        <div className="font-mono text-[10px] text-[#CBD5E1]">
                          <span className="text-rose-300 line-through mr-1.5">{rep.before}</span>
                          <span className="text-emerald-300">→ {rep.after}</span>
                        </div>
                        <div className="text-[10px] text-[#8E9BB0]">{rep.physicsBasis}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Hydrated Engineering Standards */}
              {spec.apexBrain.standardsApplied.length > 0 && (
                <div className="space-y-1.5" data-testid="apex-standards-list">
                  <h3 className="text-[11px] font-semibold text-[#E8EDF5] uppercase tracking-wider">
                    Hydrated Engineering Standards ({spec.apexBrain.standardsApplied.length})
                  </h3>
                  <div className="border border-[#1E2636] rounded divide-y divide-[#1A2233] bg-[#0C101A]">
                    {spec.apexBrain.standardsApplied.map((std, idx) => (
                      <div key={idx} className="px-2.5 py-2 space-y-0.5 text-[10.5px]">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                          <span className="font-mono font-semibold text-cyan-300 shrink-0">
                            {std.standard}
                          </span>
                          <span className="text-[#E8EDF5] font-medium">
                            {std.designation}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-[#8E9BB0] leading-relaxed">
                          {std.appliedRule}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* First-Principles Physics Equations Solved */}
              {spec.apexBrain.physicsEquations.length > 0 && (
                <div className="space-y-1.5">
                  <h3 className="text-[11px] font-semibold text-[#E8EDF5] uppercase tracking-wider">
                    Physics Equations Solved
                  </h3>
                  <div className="p-2.5 rounded bg-[#0A0F1A] border border-[#1E2636] space-y-1 text-[10px] font-mono text-[#CBD5E1]">
                    {spec.apexBrain.physicsEquations.map((eq, idx) => (
                      <div key={idx} className="leading-snug">
                        • {eq}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {rightTab === 'REPLICAD' && spec.replicadScript && (
            <div className="space-y-3 h-full flex flex-col">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#E8EDF5]">
                    Sandboxed Replicad / OCCT 8.0 Script
                  </h3>
                  {spec.replicadEngineMeta?.bodyNames &&
                    spec.replicadEngineMeta.bodyNames.length > 0 && (
                      <span className="text-[10px] font-mono text-cyan-300">
                        {spec.replicadEngineMeta.bodyNames.length}{' '}
                        {spec.replicadEngineMeta.bodyNames.length === 1 ? 'body' : 'bodies'}
                      </span>
                    )}
                </div>
                <p className="text-[11px] text-[#8E9BB0]">
                  Executable NURBS &amp; multi-body B-Rep builder compiled in an isolated OpenCASCADE sandbox. Edit parameters or geometry and recompile live.
                </p>
              </div>
              {spec.brepProof && spec.brepProof.checks.length > 0 && (
                <div
                  data-testid="brep-proof-scorecard"
                  className={`rounded border overflow-hidden ${
                    spec.brepProof.passed
                      ? 'bg-[#081512] border-emerald-500/40'
                      : 'bg-[#190F12] border-amber-500/45'
                  }`}
                >
                  <button
                    type="button"
                    data-testid="toggle-brep-proof"
                    onClick={() => setBrepProofOpen((prev) => !prev)}
                    className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#10201B] transition-colors"
                  >
                    <div className="min-w-0">
                      <div
                        className={`text-[10.5px] font-mono font-semibold ${
                          spec.brepProof.passed ? 'text-emerald-300' : 'text-amber-300'
                        }`}
                      >
                        OCCT B-Rep Proof: {spec.brepProof.passedCount}/{spec.brepProof.totalCount}{' '}
                        {spec.brepProof.passed ? 'VERIFIED' : 'CHECK'} ({spec.brepProof.score}%)
                      </div>
                      <div className="text-[9.5px] font-mono text-[#94A3B8] tabular-nums truncate">
                        {spec.brepProof.detected.boundingBoxMm.join('×')} mm ·{' '}
                        {spec.brepProof.detected.holeCount} holes ·{' '}
                        {spec.brepProof.detected.slotCount} slots ·{' '}
                        {spec.brepProof.detected.volumeCm3.toFixed(2)} cm³
                      </div>
                    </div>
                    <span className="text-[10px] font-mono text-emerald-400 shrink-0">
                      {brepProofOpen ? 'Hide' : 'Show'}
                    </span>
                  </button>
                  {brepProofOpen && (
                    <div className="border-t border-[#1A2925] max-h-52 overflow-y-auto p-2 space-y-1">
                      {spec.brepProof.checks.map((chk) => (
                        <div
                          key={chk.id}
                          className="px-2 py-1 rounded bg-[#0A1118] border border-[#1E2A38] text-[9.5px] font-mono space-y-0.5"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[#E8EDF5] truncate">{chk.label}</span>
                            <span
                              className={`px-1 rounded text-[8.5px] font-semibold shrink-0 ${
                                chk.pass
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-rose-500/20 text-rose-300'
                              }`}
                            >
                              {chk.pass ? 'PASS' : 'FAIL'}
                            </span>
                          </div>
                          <div className="text-[9px] text-[#8E9BB0] leading-snug tabular-nums">
                            {chk.measured}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {spec.agentTrace && spec.agentTrace.length > 0 && (
                <div
                  data-testid="cad-agent-journal"
                  className="rounded bg-[#0A0E18] border border-cyan-500/30 overflow-hidden"
                >
                  <button
                    type="button"
                    data-testid="toggle-cad-agent-journal"
                    onClick={() => setAgentJournalOpen((prev) => !prev)}
                    className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#11192A] transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-[10.5px] font-mono font-semibold text-cyan-300">
                        CAD Agent Build Journal ({spec.agentTrace.length} ops)
                      </div>
                      {spec.agentSummary && (
                        <div className="text-[9.5px] font-mono text-[#8E9BB0] tabular-nums truncate">
                          {spec.agentSummary.stepsCommitted} steps · {spec.agentSummary.rollbacks} rollbacks ·{' '}
                          {spec.agentSummary.visualChecks} visual · {spec.agentSummary.modelUsed}
                        </div>
                      )}
                    </div>
                    <span className="text-[10px] font-mono text-cyan-400 shrink-0">
                      {agentJournalOpen ? 'Hide' : 'Show'}
                    </span>
                  </button>
                  {agentJournalOpen && (
                    <div className="border-t border-[#1A2233] max-h-48 overflow-y-auto p-2 space-y-1">
                      {spec.agentTrace.map((entry) => (
                        <div
                          key={entry.id}
                          className="px-2 py-1 rounded bg-[#0E1422] border border-[#1E2636] text-[9.5px] font-mono space-y-0.5"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[#E8EDF5] truncate">
                              <span
                                className={`mr-1 px-1 rounded text-[8.5px] ${
                                  entry.status === 'ROLLED_BACK'
                                    ? 'bg-rose-500/20 text-rose-300'
                                    : entry.status === 'WARN'
                                      ? 'bg-amber-500/20 text-amber-300'
                                      : 'bg-cyan-500/15 text-cyan-300'
                                }`}
                              >
                                T{entry.turn} {entry.kind}
                              </span>
                              {entry.title}
                            </span>
                            {typeof entry.faceCount === 'number' && (
                              <span className="text-[#8E9BB0] shrink-0 tabular-nums">
                                {entry.faceCount}f
                              </span>
                            )}
                          </div>
                          <div className="text-[9px] text-[#7D8CA3] leading-snug">
                            {entry.detail}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <textarea
                value={replicadDraft}
                onChange={(e) => {
                  setReplicadDraft(e.target.value);
                  setReplicadError(null);
                }}
                spellCheck={false}
                data-testid="replicad-script-editor"
                className="flex-1 min-h-[300px] w-full bg-[#090D16] border border-[#243047] rounded p-2.5 text-[11px] font-mono text-[#E2E8F0] leading-relaxed focus:outline-none focus:border-cyan-500 resize-none"
              />
              {replicadError && (
                <p className="text-[11px] font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2.5 py-1.5">
                  {replicadError}
                </p>
              )}
              <button
                type="button"
                data-testid="recompile-replicad-btn"
                onClick={() => {
                  const trimmed = replicadDraft.trim();
                  if (!trimmed || !/function\s+build\s*\(/.test(trimmed)) {
                    setReplicadError('Script must define function build(rc, params) { ... }.');
                    return;
                  }
                  setReplicadError(null);
                  onUpdateReplicadScript(trimmed);
                }}
                className="w-full py-2 px-3 rounded bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors"
              >
                Recompile Replicad B-Rep Live
              </button>
            </div>
          )}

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
                        {occtState.audit.solidStepBytes > 0
                          ? `${(occtState.audit.solidStepBytes / 1024).toFixed(0)} KB`
                          : 'On-demand'}{' '}
                        · {occtState.audit.buildTimeMs} ms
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
                    {occtState.audit.warnings && occtState.audit.warnings.length > 0 && (
                      <div className="p-2 rounded bg-amber-500/10 border border-amber-500/35 space-y-0.5 text-[10px] font-mono text-amber-200">
                        <div className="font-semibold text-amber-300">Kernel Warnings:</div>
                        {occtState.audit.warnings.map((w, idx) => (
                          <div key={idx}>• {w}</div>
                        ))}
                      </div>
                    )}
                    {occtState.audit.bodies && occtState.audit.bodies.length > 1 && (
                      <div
                        data-testid="multibody-breakdown"
                        className="pt-1.5 border-t border-[#1A2233] space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-[10px] font-mono">
                          <span className="text-[#8E9BB0]">
                            Multi-Body Assembly ({occtState.audit.bodies.length} solids)
                          </span>
                          <span
                            className={
                              (occtState.audit.pairwiseInterferenceMm3 ?? 0) <= 0.1
                                ? 'text-emerald-400'
                                : 'text-amber-300'
                            }
                          >
                            {(occtState.audit.pairwiseInterferenceMm3 ?? 0) <= 0.1
                              ? '0.00 mm³ CLASH-FREE'
                              : `${(occtState.audit.pairwiseInterferenceMm3 ?? 0).toFixed(2)} mm³ OVERLAP`}
                          </span>
                        </div>
                        <div className="space-y-1">
                          {occtState.audit.bodies.map((body, bIdx) => (
                            <div
                              key={`${body.name}-${bIdx}`}
                              className="px-2 py-1.5 rounded bg-[#090D16] border border-[#1E2636] text-[10px] font-mono space-y-0.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[#E8EDF5] font-semibold truncate">
                                  {bIdx + 1}. {body.name}
                                </span>
                                <span
                                  className={
                                    body.isValid ? 'text-emerald-400' : 'text-amber-300'
                                  }
                                >
                                  {body.volumeCm3.toFixed(1)} cm³ · {body.faceCount}f
                                </span>
                              </div>
                              <div className="text-[#8E9BB0] tabular-nums">
                                {body.boundingBoxMm[0].toFixed(1)} × {body.boundingBoxMm[1].toFixed(1)} ×{' '}
                                {body.boundingBoxMm[2].toFixed(1)} mm
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {occtState.audit.featureLedger &&
                      occtState.audit.featureLedger.length > 0 &&
                      (() => {
                        const ledger = occtState.audit.featureLedger;
                        const totalSteps = ledger.length;
                        const summary = summarizeFeatureTimeline(ledger);
                        const historyActive = isHistoryActive(historyConfig);
                        const effectiveRollback =
                          historyConfig.rollbackStepIndex === null
                            ? totalSteps
                            : Math.min(historyConfig.rollbackStepIndex, totalSteps);
                        const isCompiling = occtState.status === 'COMPILING';

                        return (
                          <div
                            data-testid="feature-ledger"
                            className="pt-1.5 border-t border-[#1A2233] space-y-2"
                          >
                            <div className="flex items-center justify-between gap-1.5 text-[10px] font-mono">
                              <span className="text-[#CBD5E1] font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                                <History className="w-3 h-3 text-cyan-400 shrink-0" />
                                <span>Feature History</span>
                              </span>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  className={`whitespace-nowrap ${
                                    summary.skipped > 0
                                      ? 'text-amber-300'
                                      : historyActive
                                        ? 'text-cyan-300'
                                        : 'text-emerald-400'
                                  }`}
                                >
                                  {summary.applied}/{summary.total} applied
                                </span>
                                {historyActive && (
                                  <button
                                    type="button"
                                    data-testid="btn-reset-history"
                                    disabled={isCompiling}
                                    onClick={onResetFeatureHistory}
                                    className="px-1.5 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-500/45 text-cyan-200 text-[9px] font-semibold whitespace-nowrap transition-colors disabled:opacity-50"
                                  >
                                    Reset
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Compact Rollback Timeline Stepper & Slider */}
                            <div className="p-2 rounded bg-[#090D16] border border-[#1E2636] space-y-1.5">
                              <div className="flex items-center justify-between text-[9.5px] font-mono">
                                <span className="text-[#8E9BB0]">
                                  Rollback Bar:{' '}
                                  <strong className="text-cyan-300">
                                    {effectiveRollback === 0
                                      ? 'Base Hull Only (0)'
                                      : effectiveRollback === totalSteps
                                        ? `Full Model (${totalSteps}/${totalSteps})`
                                        : `Step #${effectiveRollback}/${totalSteps}`}
                                  </strong>
                                </span>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    data-testid="rollback-prev-btn"
                                    aria-label="Step rollback bar backward"
                                    disabled={isCompiling || effectiveRollback <= 0}
                                    onClick={() =>
                                      onSetRollbackStep(effectiveRollback - 1, totalSteps)
                                    }
                                    className="p-0.5 rounded bg-[#141D2F] hover:bg-[#1E2B45] border border-[#25334F] text-[#CBD5E1] disabled:opacity-40"
                                  >
                                    <ChevronLeft className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    data-testid="rollback-next-btn"
                                    aria-label="Step rollback bar forward"
                                    disabled={isCompiling || effectiveRollback >= totalSteps}
                                    onClick={() =>
                                      onSetRollbackStep(effectiveRollback + 1, totalSteps)
                                    }
                                    className="p-0.5 rounded bg-[#141D2F] hover:bg-[#1E2B45] border border-[#25334F] text-[#CBD5E1] disabled:opacity-40"
                                  >
                                    <ChevronRight className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                              <input
                                type="range"
                                data-testid="rollback-slider"
                                aria-label="Feature history rollback step"
                                min={0}
                                max={totalSteps}
                                step={1}
                                value={effectiveRollback}
                                disabled={isCompiling}
                                onChange={(e) =>
                                  onSetRollbackStep(Number(e.target.value), totalSteps)
                                }
                                className="w-full h-1.5 accent-cyan-400 cursor-pointer"
                              />
                              {(summary.suppressed > 0 || summary.rolledBack > 0) && (
                                <div className="flex items-center gap-2 text-[9px] font-mono text-[#8E9BB0]">
                                  {summary.rolledBack > 0 && (
                                    <span className="text-cyan-300">
                                      {summary.rolledBack} rolled back
                                    </span>
                                  )}
                                  {summary.suppressed > 0 && (
                                    <span className="text-amber-300">
                                      {summary.suppressed} suppressed
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>

                            <div className="max-h-56 overflow-y-auto pr-0.5 space-y-1">
                              {effectiveRollback === 0 && (
                                <div
                                  data-testid="rollback-bar-divider"
                                  className="flex items-center gap-1.5 py-0.5"
                                >
                                  <div className="h-[2px] flex-1 bg-cyan-400" />
                                  <span className="text-[8.5px] font-mono font-semibold text-cyan-300 uppercase tracking-wider">
                                    Rollback Bar · Base Hull
                                  </span>
                                  <div className="h-[2px] flex-1 bg-cyan-400" />
                                </div>
                              )}
                              {ledger.map((entry, fIdx) => {
                                const stepNum = entry.stepIndex ?? fIdx + 1;
                                const status =
                                  entry.status ?? (entry.applied ? 'APPLIED' : 'SKIPPED');
                                const isRolledBack = status === 'ROLLED_BACK';
                                const isSuppressed =
                                  status === 'SUPPRESSED' ||
                                  historyConfig.suppressedSteps.includes(stepNum);
                                const isRollbackAnchor =
                                  historyConfig.rollbackStepIndex !== null &&
                                  effectiveRollback === stepNum;

                                return (
                                  <div key={`${entry.op}-${entry.label}-${stepNum}`} className="space-y-1">
                                    <div
                                      data-testid={`feature-step-${stepNum}`}
                                      data-step-status={status}
                                      className={`px-2 py-1 rounded border text-[9.5px] font-mono flex items-center justify-between gap-1.5 transition-colors ${
                                        isRolledBack
                                          ? 'bg-[#070A11] border-[#151C2B] opacity-55'
                                          : isSuppressed
                                            ? 'bg-[#12101A] border-amber-500/35 opacity-75'
                                            : 'bg-[#090D16] border-[#1E2636]'
                                      }`}
                                      title={entry.note || `#${stepNum} ${entry.op} ${entry.label}`}
                                    >
                                      <button
                                        type="button"
                                        data-testid={`rollback-to-step-${stepNum}`}
                                        aria-label={`Roll back feature history to step ${stepNum}: ${entry.label}`}
                                        disabled={isCompiling}
                                        onClick={() => onSetRollbackStep(stepNum, totalSteps)}
                                        className="flex items-center gap-1.5 min-w-0 flex-1 text-left hover:text-cyan-200 transition-colors disabled:cursor-wait"
                                      >
                                        <span className="text-[8.5px] text-[#64748B] w-4 shrink-0 tabular-nums">
                                          #{stepNum}
                                        </span>
                                        <span
                                          className={
                                            status === 'APPLIED'
                                              ? 'text-emerald-400 shrink-0'
                                              : status === 'ROLLED_BACK'
                                                ? 'text-cyan-400/70 shrink-0'
                                                : status === 'SUPPRESSED'
                                                  ? 'text-amber-300 shrink-0'
                                                  : 'text-rose-400 shrink-0'
                                          }
                                        >
                                          {status === 'APPLIED'
                                            ? '✓'
                                            : status === 'ROLLED_BACK'
                                              ? '◌'
                                              : status === 'SUPPRESSED'
                                                ? '⊘'
                                                : '⚠'}
                                        </span>
                                        <span className="px-1 py-0.2 rounded bg-[#141D2F] text-cyan-300 text-[8px] shrink-0">
                                          {entry.op}
                                        </span>
                                        <span
                                          className={`truncate ${
                                            isSuppressed || isRolledBack
                                              ? 'line-through text-[#7B889E]'
                                              : 'text-[#D6E0EE]'
                                          }`}
                                        >
                                          {entry.label}
                                        </span>
                                      </button>

                                      <div className="flex items-center gap-1.5 shrink-0">
                                        <span
                                          className={`tabular-nums text-[9px] ${
                                            status === 'APPLIED'
                                              ? 'text-[#8E9BB0]'
                                              : status === 'ROLLED_BACK'
                                                ? 'text-cyan-400/80'
                                                : 'text-amber-300'
                                          }`}
                                        >
                                          {status === 'ROLLED_BACK'
                                            ? 'ROLLED'
                                            : status === 'SUPPRESSED'
                                              ? 'MUTED'
                                              : `${entry.volumeDeltaMm3 > 0 ? '+' : ''}${
                                                  Math.abs(entry.volumeDeltaMm3) >= 1000
                                                    ? `${(entry.volumeDeltaMm3 / 1000).toFixed(2)} cm³`
                                                    : `${entry.volumeDeltaMm3.toFixed(0)} mm³`
                                                }`}
                                        </span>
                                        <button
                                          type="button"
                                          data-testid={`toggle-suppress-step-${stepNum}`}
                                          aria-label={
                                            isSuppressed
                                              ? `Enable step ${stepNum}: ${entry.label}`
                                              : `Suppress step ${stepNum}: ${entry.label}`
                                          }
                                          disabled={isCompiling}
                                          onClick={() => onToggleSuppressStep(stepNum)}
                                          className={`p-0.5 rounded border transition-colors ${
                                            isSuppressed
                                              ? 'bg-amber-500/20 border-amber-500/50 text-amber-300 hover:bg-amber-500/30'
                                              : 'bg-[#121A2B] border-[#25334F] text-[#8E9BB0] hover:text-[#E8EDF5] hover:border-cyan-500/40'
                                          }`}
                                          title={
                                            isSuppressed
                                              ? 'Unsuppress feature'
                                              : 'Suppress feature in B-Rep rebuild'
                                          }
                                        >
                                          {isSuppressed ? (
                                            <EyeOff className="w-3 h-3" />
                                          ) : (
                                            <Eye className="w-3 h-3" />
                                          )}
                                        </button>
                                      </div>
                                    </div>
                                    {isRollbackAnchor && (
                                      <div
                                        data-testid="rollback-bar-divider"
                                        className="flex items-center gap-1.5 py-0.5"
                                      >
                                        <div className="h-[2px] flex-1 bg-cyan-400" />
                                        <span className="text-[8.5px] font-mono font-semibold text-cyan-300 uppercase tracking-wider">
                                          Rollback Bar · Step #{stepNum}
                                        </span>
                                        <div className="h-[2px] flex-1 bg-cyan-400" />
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })()}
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
                    <div className="grid grid-cols-2 gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => onDownloadRealStep('solid')}
                        className="py-1.5 px-2 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 text-[10.5px] font-mono inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
                      >
                        <Download className="w-3 h-3 shrink-0" />
                        <span>Solid .STEP</span>
                      </button>
                      <button
                        type="button"
                        data-testid="cad-download-3mf"
                        disabled={!occtState.solidMesh || exporting3mf}
                        onClick={() => void handleDownload3mf()}
                        className="py-1.5 px-2 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 text-[10.5px] font-mono inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors disabled:opacity-50"
                      >
                        <Download className="w-3 h-3 shrink-0 text-emerald-400" />
                        <span>3D Print .3MF</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDownloadRealStep('fluid')}
                        className="py-1.5 px-2 rounded bg-[#141D2F] hover:bg-[#1C2840] border border-[#2B3B59] text-[#CBD5E1] text-[10.5px] font-mono inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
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
                        className="py-1.5 px-2 rounded bg-[#141D2F] hover:bg-[#1C2840] border border-[#2B3B59] text-[#CBD5E1] text-[10.5px] font-mono inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors disabled:opacity-50"
                      >
                        <Download className="w-3 h-3 shrink-0 text-emerald-400" />
                        <span>Solid .STL</span>
                      </button>
                      <button
                        type="button"
                        data-testid="cad-download-igs"
                        disabled={!occtState.solidMesh}
                        onClick={() => {
                          if (!occtState.solidMesh) return;
                          const igs = generateIges53(
                            occtState.solidMesh,
                            spec.partNumber,
                            spec.material,
                          );
                          const blob = new Blob([igs], { type: 'model/iges;charset=utf-8' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `${spec.partNumber}_${envelope}.igs`;
                          document.body.appendChild(a);
                          a.click();
                          document.body.removeChild(a);
                          URL.revokeObjectURL(url);
                        }}
                        className="py-1.5 px-2 rounded bg-[#141D2F] hover:bg-[#1C2840] border border-[#2B3B59] text-[#CBD5E1] text-[10.5px] font-mono inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors disabled:opacity-50"
                      >
                        <Download className="w-3 h-3 shrink-0 text-amber-300" />
                        <span>Solid .IGS</span>
                      </button>
                      <button
                        type="button"
                        data-testid="cad-download-drawing-svg"
                        disabled={!occtState.solidMesh}
                        onClick={() => {
                          if (!occtState.solidMesh) return;
                          const svg = generateProductionDrawingSvg(
                            spec,
                            occtState.solidMesh,
                            occtState.audit,
                            envelope,
                          );
                          const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `${spec.partNumber}_${envelope}_drawing.svg`;
                          document.body.appendChild(a);
                          a.click();
                          document.body.removeChild(a);
                          URL.revokeObjectURL(url);
                        }}
                        className="py-1.5 px-2 rounded bg-[#141D2F] hover:bg-[#1C2840] border border-[#2B3B59] text-[#CBD5E1] text-[10.5px] font-mono inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors disabled:opacity-50"
                      >
                        <Download className="w-3 h-3 shrink-0 text-cyan-300" />
                        <span>2D Print .SVG</span>
                      </button>
                      <button
                        type="button"
                        data-testid="cad-download-drawing-dxf"
                        disabled={!occtState.solidMesh}
                        onClick={() => {
                          if (!occtState.solidMesh) return;
                          const dxf = generateProductionDrawingDxf(
                            spec,
                            occtState.solidMesh,
                            occtState.audit,
                            envelope,
                          );
                          const blob = new Blob([dxf], { type: 'application/dxf;charset=utf-8' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `${spec.partNumber}_${envelope}_drawing.dxf`;
                          document.body.appendChild(a);
                          a.click();
                          document.body.removeChild(a);
                          URL.revokeObjectURL(url);
                        }}
                        className="py-1.5 px-2 rounded bg-[#141D2F] hover:bg-[#1C2840] border border-[#2B3B59] text-[#CBD5E1] text-[10.5px] font-mono inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors disabled:opacity-50"
                      >
                        <Download className="w-3 h-3 shrink-0 text-indigo-300" />
                        <span>2D Print .DXF</span>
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
