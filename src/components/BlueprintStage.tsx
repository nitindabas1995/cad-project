import { useEffect, useRef, useState } from 'react';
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
  Sigma,
  Cpu,
  Database,
  Droplets,
} from 'lucide-react';
import { BENCHMARK_SPECS } from '../engine/benchmarks';
import {
  computeInkDensityGrid,
  detectDrawingViewRegions,
  type DetectedViewRegion,
} from '../engine/drawingViewCropper';
import {
  EQUATION_PRESETS,
  synthesizeEquationCadSpec,
  type EquationPresetId,
} from '../engine/equationCad';
import {
  INVERSE_ALLOYS,
  runInversePhysicsOptimization,
  type InverseAlloyId,
  type InverseArchetype,
  type InverseOptimizationResult,
} from '../engine/inversePhysicsOptimizer';
import {
  computeInverseFluidHydraulics,
  type FluidCodesignArchetype,
  type InverseFluidCodesignRequest,
} from '../engine/inverseFluidCodesign';
import type { MechanismMemorySummary } from '../engine/mechanismMemory';
import { apiFetchJson } from '../engine/safeFetch';
import type {
  OcctBrepAudit,
  OcctClientState,
  OcctNamedBodyMesh,
  OcctTessellatedMesh,
} from '../engine/occtTypes';
import type { SavedProjectRecord } from '../engine/projectStore';
import type {
  CadAgentTraceItem,
  ConstraintSolverReport,
  DraftingStandard,
  ExtractedBlueprintSpec,
  ParametricFeature,
  ProjectionAngle,
} from '../engine/types';
import { BlueprintSheetCanvas } from './BlueprintSheetCanvas';
import { ConstraintSketchLab } from './ConstraintSketchLab';
import { GdtFeatureFrame } from './GdtFeatureFrame';

const QUICK_SYNTHESIS_PROMPTS = [
  {
    label: 'Turbocharger Impeller & Spiral Volute (5-Body)',
    apex: true,
    prompt:
      'Design a 5-body centrifugal turbocharger compressor assembly in Ti-6Al-4V / Al 7075-T6 with a shrouded 6+6 twisted splitter-blade impeller wheel, 345° logarithmic spiral volute scroll housing with tangential 4-bolt discharge flange, 8-bolt diffuser backplate with AS568 O-ring gland, ceramic ball bearing, and coaxial stepped drive shaft.',
  },
  {
    label: 'Robotic Parallel Gripper (8-Body Helical)',
    apex: true,
    prompt:
      'Design an 8-body articulated dual-jaw robotic parallel gripper in Al 7075-T6 with a ribbed CNC chassis and ISO 9409-1 robot wrist flange, twin hardened linear guide rods, central 20° twisted helical drive pinion, opposing sliding rack carriages, and serrated ergonomic finger jaws for 180 N grip force.',
  },
  {
    label: 'Helical Coil Heat Exchanger (5-Body ASME)',
    apex: true,
    prompt:
      'Design a 5-body aerospace helical coil heat exchanger and ASME Section VIII pressure vessel in 316L Stainless Steel rated for 45 bar with a true 3D swept helical cooling coil, curved inlet/outlet standpipes, 12-bolt flanged shell with radial flanged nozzles, bolted top header bonnet, visible ISO 4762 socket head cap screws, and bottom drain cap.',
  },
  {
    label: 'NEMA 23 Actuator Drivetrain (6-Body)',
    apex: true,
    prompt:
      'Design a complete NEMA 23 actuator drivetrain with an SKF 6204 output bearing, flexible jaw shaft coupling, stepped drive shaft, custom CNC bridged housing, and bolted retainer cap for 12 Nm torque in Al 7075-T6.',
  },
  {
    label: '16T:28T Meshing Gear Train',
    apex: true,
    prompt:
      'Design a meshing spur gear train in 4140 Alloy Steel: 16-tooth driver pinion meshing with a 28-tooth driven gear, module 2.5 mm, transmitting 18 Nm torque at FoS 2.2 on a precision bearing carrier base.',
  },
  {
    label: '5-Body Planetary Gearbox',
    apex: true,
    prompt:
      'Design a 5-body epicyclic planetary gearbox assembly in 4140 Alloy Steel with a 15-tooth sun gear, 3 planet gears, and an internal ring gear at module 2 mm transmitting 25 Nm torque.',
  },
  {
    label: '5000 N Al 7075 Bracket',
    apex: true,
    prompt:
      'Design an aerospace cantilever L-bracket in Al 7075-T6 supporting a 5000 N vertical load at 90 mm cantilever reach with 4× M6 mounting bolts and FoS 2.5 (auto-size wall thickness and fasteners from beam bending).',
  },
  {
    label: 'NEMA 23 + SKF 6204 Mount',
    apex: true,
    prompt:
      'Design a precision NEMA 23 stepper motor mount with an SKF 6204 ball bearing seat and M5 ISO 4762 counterbored socket head cap screws in Al 6061-T6.',
  },
  {
    label: 'AS568 O-Ring Sealed Flange',
    apex: true,
    prompt:
      'Design a 120 mm OD pressure flange in 316L Stainless Steel rated for 80 bar with a 50 mm central bore, six M8 bolts on 90 mm PCD, and an AS568 static axial face-seal O-ring groove.',
  },
  {
    label: 'Bolted Hydraulic Manifold',
    apex: true,
    prompt:
      'Design a 2-body bolted hydraulic manifold assembly with removable seal cover and AS568 O-ring gland in Al 7075-T6 rated for 140 bar.',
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
  onLoadUploadedSpec: (
    newSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
      bodyMeshes?: OcctNamedBodyMesh[] | null;
    } | null,
  ) => void;
  onLoadSynthesizedSpec: (
    newSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
      bodyMeshes?: OcctNamedBodyMesh[] | null;
    } | null,
  ) => void;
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
  const [intakeMode, setIntakeMode] = useState<'DRAWING' | 'PROMPT_PAPER' | 'FLUID_CODESIGN' | 'EQUATIONS'>('DRAWING');
  const [fluidArch, setFluidArch] = useState<FluidCodesignArchetype>('CONVERGING_DIVERGING_NOZZLE');
  const [fluidInletDia, setFluidInletDia] = useState(54);
  const [fluidThroatDia, setFluidThroatDia] = useState(28);
  const [fluidOutletDia, setFluidOutletDia] = useState(64);
  const [fluidLength, setFluidLength] = useState(120);
  const [fluidBendOffset, setFluidBendOffset] = useState(38);
  const [fluidPressureBar, setFluidPressureBar] = useState(45);
  const [fluidAlloy, setFluidAlloy] = useState('Inconel 718');
  const [fluidLoading, setFluidLoading] = useState(false);
  const [mechMemory, setMechMemory] = useState<MechanismMemorySummary | null>(null);
  const [mechLoadingId, setMechLoadingId] = useState<string | null>(null);
  const [eqPresetId, setEqPresetId] = useState<EquationPresetId>('rao_bell_nozzle');
  const [eqParamMap, setEqParamMap] = useState<Record<string, number>>(() => {
    const init: Record<string, number> = {};
    for (const p of EQUATION_PRESETS) {
      for (const def of p.params) {
        init[`${p.id}:${def.key}`] = def.defaultValue;
      }
    }
    return init;
  });
  const [promptDraft, setPromptDraft] = useState('');
  const [attachedPaper, setAttachedPaper] = useState<{
    name: string;
    mimeType: string;
    base64: string;
  } | null>(null);
  const [uploadLoading, setUploadLoading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pendingUploadPreview, setPendingUploadPreview] = useState<{
    url: string;
    name: string;
  } | null>(null);
  const [use2dCadAgent, setUse2dCadAgent] = useState(true);
  const [liveAgentTrace, setLiveAgentTrace] = useState<CadAgentTraceItem[]>([]);
  const [liveAgentPreviewB64, setLiveAgentPreviewB64] = useState<string | null>(null);
  const [rationaleDrafts, setRationaleDrafts] = useState<Record<string, string>>({});
  const [candidateDrafts, setCandidateDrafts] = useState<Record<string, number>>({});

  useEffect(() => {
    let active = true;
    fetch('/api/mechanisms')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: MechanismMemorySummary | null) => {
        if (active && data && Array.isArray(data.entries)) setMechMemory(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [intakeMode]);

  const fluidReqPreview: InverseFluidCodesignRequest = {
    archetype: fluidArch,
    inletDiaMm: fluidInletDia,
    throatOrMidDiaMm: fluidThroatDia,
    outletDiaMm: fluidOutletDia,
    pathLengthMm: fluidLength,
    bendOffsetMm: fluidBendOffset,
    designPressureBar: fluidPressureBar,
    boltCount: 8,
    alloyName: fluidAlloy,
  };
  const fluidHydraulics = computeInverseFluidHydraulics(fluidReqPreview);

  async function handleCompileFluidCodesign() {
    if (fluidLoading) return;
    setFluidLoading(true);
    setUploadError(null);
    setUploadStatus('Compiling Coupled Wet Fluid Core + ASME Pressure Housing in OCCT 8.0...');
    try {
      const data = await apiFetchJson<{
        spec: ExtractedBlueprintSpec;
        occt?: {
          audit: OcctBrepAudit;
          solidMesh: OcctTessellatedMesh;
          fluidMesh: OcctTessellatedMesh;
          bodyMeshes?: OcctNamedBodyMesh[] | null;
        } | null;
      }>(
        '/api/inverse-fluid-codesign',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(fluidReqPreview),
        },
        { fallbackError: 'Inverse Fluid-First Co-Design failed.' },
      );
      onLoadSynthesizedSpec(data.spec, data.occt ?? null);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Inverse Fluid-First Co-Design failed.');
    } finally {
      setFluidLoading(false);
      setUploadStatus(null);
    }
  }

  async function handleLoadMechanismFromMemory(id: string) {
    if (mechLoadingId) return;
    setMechLoadingId(id);
    setUploadError(null);
    try {
      const data = await apiFetchJson<{
        spec: ExtractedBlueprintSpec;
        occt?: {
          audit: OcctBrepAudit;
          solidMesh: OcctTessellatedMesh;
          fluidMesh: OcctTessellatedMesh;
          bodyMeshes?: OcctNamedBodyMesh[] | null;
        } | null;
      }>(
        `/api/mechanisms/${encodeURIComponent(id)}/load`,
        { method: 'POST' },
        { fallbackError: 'Failed to compile verified mechanism.' },
      );
      onLoadSynthesizedSpec(data.spec, data.occt ?? null);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to load mechanism.');
    } finally {
      setMechLoadingId(null);
    }
  }

  function startAgentStatusPolling(jobId: string): () => void {
    let active = true;
    const pollTimer = window.setInterval(async () => {
      if (!active) return;
      try {
        const res = await fetch(`/api/synthesize-cad/status/${encodeURIComponent(jobId)}`);
        if (!res.ok) return;
        const statusData = (await res.json()) as {
          active?: boolean;
          found?: boolean;
          label?: string;
          trace?: CadAgentTraceItem[];
          lastPreviewBase64?: string | null;
        };
        if (!active || (!statusData.active && !statusData.found)) return;
        if (statusData.label) setUploadStatus(statusData.label);
        if (Array.isArray(statusData.trace)) setLiveAgentTrace(statusData.trace);
        if (statusData.lastPreviewBase64) setLiveAgentPreviewB64(statusData.lastPreviewBase64);
      } catch {
        // Ignore transient polling errors while synthesis is active
      }
    }, 850);
    return () => {
      active = false;
      window.clearInterval(pollTimer);
    };
  }

  const [eqSubMode, setEqSubMode] = useState<'PRESETS' | 'INVERSE_NSGA2' | 'SKETCH_LM'>('PRESETS');
  const [invArchetype, setInvArchetype] = useState<InverseArchetype>('rao_bell_nozzle');
  const [invAlloy, setInvAlloy] = useState<InverseAlloyId>('INCONEL_718');
  const [invPressureBar, setInvPressureBar] = useState(45);
  const [invMinFos, setInvMinFos] = useState(2.0);
  const [invMaxMassG, setInvMaxMassG] = useState(450);
  const [invMaxOverhangPct, setInvMaxOverhangPct] = useState(15);
  const [invResult, setInvResult] = useState<InverseOptimizationResult | null>(null);

  const activeEqPreset =
    EQUATION_PRESETS.find((p) => p.id === eqPresetId) ?? EQUATION_PRESETS[0];

  function handleCompileEquationPreset() {
    setUploadError(null);
    const params: Record<string, number> = {};
    for (const def of activeEqPreset.params) {
      params[def.key] = eqParamMap[`${activeEqPreset.id}:${def.key}`] ?? def.defaultValue;
    }
    const eqSpec = synthesizeEquationCadSpec(activeEqPreset.id, params);
    onLoadSynthesizedSpec(eqSpec);
  }

  function handleRunInverseNsga2() {
    setUploadError(null);
    const result = runInversePhysicsOptimization({
      archetype: invArchetype,
      alloy: invAlloy,
      designPressureBar: invPressureBar,
      massFlowKgS: 1.4,
      targetRatio: invArchetype === 'rao_bell_nozzle' ? 5.5 : 16,
      minFos: invMinFos,
      maxMassGrams: invMaxMassG,
      maxOverhangPct: invMaxOverhangPct,
    });
    setInvResult(result);
  }

  const selectedFeature: ParametricFeature =
    spec.features.find((f) => f.id === selectedFeatureId) ??
    spec.features.find((f) => f.status === 'AMBIGUOUS') ??
    spec.features[0];

  const ambiguities = spec.features.filter(
    (f) => f.status === 'AMBIGUOUS' || f.status === 'CONFLICTING',
  );

  async function prepareImageForVision(
    file: File,
    dataUrl: string,
    resolvedMime: string,
  ): Promise<{
    base64: string;
    mimeType: string;
    viewCrops: Array<{
      id: string;
      label: string;
      bboxNorm: [number, number, number, number];
      inkCoveragePct: number;
      priority: number;
      base64: string;
      mimeType: string;
    }>;
    detectedViewRegions: DetectedViewRegion[];
  }> {
    const rawBase64 = dataUrl.split(',')[1] ?? '';
    if (!resolvedMime.startsWith('image/')) {
      return { base64: rawBase64, mimeType: resolvedMime, viewCrops: [], detectedViewRegions: [] };
    }
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = dataUrl;
      });

      // 1. Detect multi-scale orthographic view islands on a fast 640px working canvas
      const probeScale = Math.min(1, 640 / Math.max(img.width, img.height));
      const probeW = Math.max(64, Math.round(img.width * probeScale));
      const probeH = Math.max(64, Math.round(img.height * probeScale));
      const probeCanvas = document.createElement('canvas');
      probeCanvas.width = probeW;
      probeCanvas.height = probeH;
      const probeCtx = probeCanvas.getContext('2d');
      let detectedViewRegions: DetectedViewRegion[] = [];
      if (probeCtx) {
        probeCtx.fillStyle = '#FFFFFF';
        probeCtx.fillRect(0, 0, probeW, probeH);
        probeCtx.drawImage(img, 0, 0, probeW, probeH);
        const probeImg = probeCtx.getImageData(0, 0, probeW, probeH);
        const grid = computeInkDensityGrid(probeImg.data, probeW, probeH, 64, 48);
        detectedViewRegions = detectDrawingViewRegions(grid, 4);
      }

      // 2. Slice crisp high-resolution cropped tiles from the native image for each detected view
      const viewCrops: Array<{
        id: string;
        label: string;
        bboxNorm: [number, number, number, number];
        inkCoveragePct: number;
        priority: number;
        base64: string;
        mimeType: string;
      }> = [];
      for (const region of detectedViewRegions) {
        const [bx, by, bw, bh] = region.bboxNorm;
        const sx = Math.max(0, Math.floor(bx * img.width));
        const sy = Math.max(0, Math.floor(by * img.height));
        const sw = Math.max(32, Math.min(img.width - sx, Math.ceil(bw * img.width)));
        const sh = Math.max(32, Math.min(img.height - sy, Math.ceil(bh * img.height)));
        const tileScale = Math.min(1, 1280 / Math.max(sw, sh));
        const tw = Math.max(64, Math.round(sw * tileScale));
        const th = Math.max(64, Math.round(sh * tileScale));
        const tileCanvas = document.createElement('canvas');
        tileCanvas.width = tw;
        tileCanvas.height = th;
        const tCtx = tileCanvas.getContext('2d');
        if (!tCtx) continue;
        tCtx.fillStyle = '#FFFFFF';
        tCtx.fillRect(0, 0, tw, th);
        tCtx.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th);
        const tileUrl = tileCanvas.toDataURL('image/jpeg', 0.88);
        const tileBase64 = tileUrl.split(',')[1] ?? '';
        if (tileBase64.length > 100) {
          viewCrops.push({
            ...region,
            base64: tileBase64,
            mimeType: 'image/jpeg',
          });
        }
      }

      // 3. Downscale full-sheet overview if oversized (> 2048px or > 1.4 MB) to keep uploads fast and proxy-safe
      const maxDim = 2048;
      const needsResize = img.width > maxDim || img.height > maxDim || file.size > 1.4 * 1024 * 1024;
      if (!needsResize) {
        return { base64: rawBase64, mimeType: resolvedMime, viewCrops, detectedViewRegions };
      }
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const targetW = Math.max(1, Math.round(img.width * scale));
      const targetH = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return { base64: rawBase64, mimeType: resolvedMime, viewCrops, detectedViewRegions };
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);
      const encoded = canvas.toDataURL('image/jpeg', 0.88);
      const compactBase64 = encoded.split(',')[1] ?? rawBase64;
      return {
        base64: compactBase64,
        mimeType: 'image/jpeg',
        viewCrops,
        detectedViewRegions,
      };
    } catch {
      return { base64: rawBase64, mimeType: resolvedMime, viewCrops: [], detectedViewRegions: [] };
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadLoading(true);
    setUploadError(null);
    setUploadStatus(`Reading ${file.name}...`);

    try {
      if (file.size > 18 * 1024 * 1024) {
        throw new Error('File exceeds 18 MB limit. Please compress or export a lighter sheet.');
      }
      const ext = file.name.toLowerCase().split('.').pop() ?? '';
      if (ext === 'step' || ext === 'stp') {
        setUploadStatus('Decompiling AP242 STEP in OpenCASCADE 8.0...');
        const stepContent = await file.text();
        const data = await apiFetchJson<Record<string, unknown>>(
          '/api/occt/import-step',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stepContent, fileName: file.name }),
          },
          {
            fallbackError: 'STEP decompilation failed.',
            onRetry: (_attempt, _max, msg) => setUploadStatus(msg),
          },
        );
        const prebuilt =
          data.occtAudit && data.solidMesh && data.fluidMesh
            ? {
                audit: data.occtAudit as OcctBrepAudit,
                solidMesh: data.solidMesh as OcctTessellatedMesh,
                fluidMesh: data.fluidMesh as OcctTessellatedMesh,
              }
            : null;
        onLoadSynthesizedSpec(data.spec as ExtractedBlueprintSpec, prebuilt);
      } else if (ext === 'dxf') {
        setUploadStatus('Parsing DXF vector contours...');
        const dxfContent = await file.text();
        const data = await apiFetchJson<Record<string, unknown>>(
          '/api/parse-dxf',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dxfContent, fileName: file.name }),
          },
          {
            fallbackError: 'DXF parsing failed.',
            onRetry: (_attempt, _max, msg) => setUploadStatus(msg),
          },
        );
        onLoadUploadedSpec(data.spec as ExtractedBlueprintSpec);
      } else {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('Failed to read blueprint file.'));
          reader.readAsDataURL(file);
        });
        const resolvedMime =
          file.type ||
          (ext === 'pdf'
            ? 'application/pdf'
            : ext === 'jpg' || ext === 'jpeg'
              ? 'image/jpeg'
              : ext === 'webp'
                ? 'image/webp'
                : 'image/png');

        const jobId = `bp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        if (resolvedMime.startsWith('image/')) {
          setPendingUploadPreview({ url: dataUrl, name: file.name });
        }
        setLiveAgentTrace([]);
        setLiveAgentPreviewB64(null);
        setUploadStatus('Detecting orthographic views & slicing high-res crops...');
        const prepared = await prepareImageForVision(file, dataUrl, resolvedMime);
        if (prepared.viewCrops.length > 0) {
          setUploadStatus(
            use2dCadAgent
              ? `2D CAD Agent: ${prepared.viewCrops.length} cropped view tiles → planning incremental 3D B-Rep...`
              : `Cropped ${prepared.viewCrops.length} high-res orthographic views → extracting 3D B-Rep...`,
          );
        } else {
          setUploadStatus(
            use2dCadAgent
              ? '2D CAD Agent: Inspecting uploaded drawing & planning 3D B-Rep...'
              : 'Extracting 3D B-Rep from uploaded drawing sheet...',
          );
        }

        const stopPolling = use2dCadAgent ? startAgentStatusPolling(jobId) : () => {};
        let data: Record<string, unknown>;
        try {
          data = await apiFetchJson<Record<string, unknown>>(
            '/api/extract-blueprint',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                jobId,
                useCadAgent: use2dCadAgent,
                imageBase64: prepared.base64,
                mimeType: prepared.mimeType,
                fileName: file.name,
                viewCrops: prepared.viewCrops,
              }),
            },
            {
              fallbackError: 'Vision blueprint extraction failed.',
              onRetry: (_attempt, _max, msg) => setUploadStatus(msg),
            },
          );
        } finally {
          stopPolling();
        }
        const extractedSpec: ExtractedBlueprintSpec = {
          ...(data.spec as ExtractedBlueprintSpec),
          uploadedImageUrl: resolvedMime.startsWith('image/') ? dataUrl : undefined,
          detectedViewRegions:
            prepared.detectedViewRegions.length > 0
              ? prepared.detectedViewRegions
              : (data.spec as ExtractedBlueprintSpec).detectedViewRegions,
        };
        const prebuilt =
          data.occtAudit && data.solidMesh && data.fluidMesh
            ? {
                audit: data.occtAudit as OcctBrepAudit,
                solidMesh: data.solidMesh as OcctTessellatedMesh,
                fluidMesh: data.fluidMesh as OcctTessellatedMesh,
              }
            : null;
        onLoadUploadedSpec(extractedSpec, prebuilt);
      }
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Unable to ingest blueprint file.',
      );
    } finally {
      setUploadLoading(false);
      setUploadStatus(null);
      setPendingUploadPreview(null);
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
      const resolvedMime =
        file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/png');
      const prepared = await prepareImageForVision(file, dataUrl, resolvedMime);
      setAttachedPaper({
        name: file.name,
        mimeType: prepared.mimeType,
        base64: prepared.base64,
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to attach paper.');
    } finally {
      if (paperInputRef.current) paperInputRef.current.value = '';
    }
  }

  async function handleSynthesizeCad(overridePrompt?: string) {
    const effectivePrompt = (typeof overridePrompt === 'string' ? overridePrompt : promptDraft).trim();
    if (!effectivePrompt && !attachedPaper) {
      setUploadError('Enter an engineering prompt or attach a research paper PDF.');
      return;
    }
    const jobId = `syn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setUploadLoading(true);
    setUploadError(null);
    setLiveAgentTrace([]);
    setLiveAgentPreviewB64(null);
    setUploadStatus('CAD Agent: Planning design, coordinates & live parameters...');

    const stopPolling = startAgentStatusPolling(jobId);

    try {
      const data = await apiFetchJson<Record<string, unknown>>(
        '/api/synthesize-cad',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId,
            promptText: effectivePrompt,
            fileBase64: typeof overridePrompt === 'string' ? undefined : attachedPaper?.base64,
            mimeType: typeof overridePrompt === 'string' ? undefined : attachedPaper?.mimeType,
            fileName: typeof overridePrompt === 'string' ? undefined : attachedPaper?.name,
          }),
        },
        {
          fallbackError: 'AI CAD synthesis failed.',
          onRetry: (_attempt, _max, msg) => setUploadStatus(msg),
        },
      );
      const prebuilt =
        data.occtAudit && data.solidMesh && data.fluidMesh
          ? {
              audit: data.occtAudit as OcctBrepAudit,
              solidMesh: data.solidMesh as OcctTessellatedMesh,
              fluidMesh: data.fluidMesh as OcctTessellatedMesh,
              bodyMeshes: Array.isArray(data.bodyMeshes)
                ? (data.bodyMeshes as OcctNamedBodyMesh[])
                : null,
            }
          : null;
      onLoadSynthesizedSpec(data.spec as ExtractedBlueprintSpec, prebuilt);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'AI CAD synthesis failed.');
    } finally {
      stopPolling();
      setUploadLoading(false);
      setUploadStatus(null);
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
            className="grid grid-cols-4 gap-1 p-1 rounded-md bg-[#0A0D14] border border-[#1E2636]"
            role="tablist"
            aria-label="CAD synthesis input mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={intakeMode === 'DRAWING'}
              data-testid="intake-tab-drawing"
              onClick={() => setIntakeMode('DRAWING')}
              className={`py-1.5 px-1 rounded text-[10px] font-medium whitespace-nowrap transition-colors ${
                intakeMode === 'DRAWING'
                  ? 'bg-[#1A2233] text-cyan-300 border border-cyan-500/40'
                  : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
              }`}
            >
              Sheet
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={intakeMode === 'PROMPT_PAPER'}
              data-testid="intake-tab-prompt-paper"
              onClick={() => setIntakeMode('PROMPT_PAPER')}
              className={`py-1.5 px-1 rounded text-[10px] font-medium inline-flex items-center justify-center gap-0.5 whitespace-nowrap transition-colors ${
                intakeMode === 'PROMPT_PAPER'
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/50'
                  : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
              }`}
            >
              <Sparkles className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
              <span>Prompt</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={intakeMode === 'FLUID_CODESIGN'}
              data-testid="intake-tab-fluid-codesign"
              onClick={() => setIntakeMode('FLUID_CODESIGN')}
              className={`py-1.5 px-1 rounded text-[10px] font-medium inline-flex items-center justify-center gap-0.5 whitespace-nowrap transition-colors ${
                intakeMode === 'FLUID_CODESIGN'
                  ? 'bg-sky-500/20 text-sky-200 border border-sky-500/50'
                  : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
              }`}
            >
              <Droplets className="w-2.5 h-2.5 text-sky-400 shrink-0" />
              <span>Fluid</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={intakeMode === 'EQUATIONS'}
              data-testid="intake-tab-equations"
              onClick={() => setIntakeMode('EQUATIONS')}
              className={`py-1.5 px-1 rounded text-[10px] font-medium inline-flex items-center justify-center gap-0.5 whitespace-nowrap transition-colors ${
                intakeMode === 'EQUATIONS'
                  ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/50'
                  : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
              }`}
            >
              <Sigma className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
              <span>Math</span>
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
                accept=".png,.jpg,.jpeg,.webp,.pdf,.dxf,.step,.stp"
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
                <span>{uploadLoading ? (uploadStatus || 'Decompiling / Extracting...') : 'Upload Drawing / PDF / DXF / .STEP'}</span>
              </button>

              <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#0A0D14] border border-[#1E2636] cursor-pointer">
                <div className="min-w-0">
                  <div className="text-[10.5px] font-medium text-[#CBD5E1] inline-flex items-center gap-1">
                    <Cpu className="w-3 h-3 text-cyan-400 shrink-0" />
                    <span>Incremental CAD Agent (2D→3D)</span>
                  </div>
                  <div className="text-[9.5px] text-[#64748B] truncate">
                    Multi-step OCCT B-Rep + 6-view visual self-check
                  </div>
                </div>
                <input
                  type="checkbox"
                  data-testid="toggle-2d-cad-agent"
                  checked={use2dCadAgent}
                  onChange={(e) => setUse2dCadAgent(e.target.checked)}
                  className="accent-cyan-500 w-3.5 h-3.5 shrink-0"
                />
              </label>
            </>
          ) : intakeMode === 'PROMPT_PAPER' ? (
            <div className="space-y-2.5" data-testid="prompt-paper-panel">
              <textarea
                value={promptDraft}
                onChange={(e) => setPromptDraft(e.target.value)}
                rows={4}
                data-testid="cad-prompt-input"
                placeholder="Describe any 3D mechanical part or equations from a paper (e.g. De Laval nozzle with Ø18 throat, 4:1 expansion, 12 cooling fins, 6-bolt flange)..."
                className="w-full bg-[#0A0D14] border border-[#243047] rounded-md p-2.5 text-xs text-[#E8EDF5] placeholder:text-[#64748B] focus:outline-none focus:border-cyan-500 resize-none leading-relaxed"
              />

              <div className="space-y-1">
                <div className="text-[10px] font-mono text-[#8E9BB0] uppercase tracking-wider">
                  Helix Apex Physics &amp; Standards Presets (3-Variant OCCT)
                </div>
                <div className="flex flex-wrap gap-1">
                  {QUICK_SYNTHESIS_PROMPTS.map((qp) => (
                    <button
                      key={qp.label}
                      type="button"
                      data-testid={`apex-preset-${qp.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                      onClick={() => setPromptDraft(qp.prompt)}
                      className="px-2 py-1 rounded bg-[#141C2B] hover:bg-[#1C273D] border border-[#25324B] text-[10.5px] font-mono text-cyan-300 transition-colors"
                    >
                      + {qp.label}
                    </button>
                  ))}
                </div>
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
                onClick={() => void handleSynthesizeCad()}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors disabled:opacity-60"
              >
                {uploadLoading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Evolving &amp; Proving OCCT 8.0 B-Rep...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Architect &amp; Prove 3D CAD (OCCT 8.0)</span>
                  </>
                )}
              </button>

              {/* Pillar 6: Self-Growing Verified Mechanism Memory */}
              {mechMemory && mechMemory.entries.length > 0 && (
                <div
                  data-testid="mechanism-memory-panel"
                  className="pt-2 border-t border-[#1E2636] space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                    <span className="text-emerald-300 inline-flex items-center gap-1 uppercase tracking-wider truncate">
                      <Database className="w-3 h-3 shrink-0" />
                      <span className="truncate">Verified Mechanism Memory</span>
                    </span>
                    <span className="text-[#8E9BB0] tabular-nums shrink-0 whitespace-nowrap">
                      {mechMemory.totalCount} proven
                    </span>
                  </div>
                  <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
                    {mechMemory.entries.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#0A0D14] border border-[#1E2636] text-[10.5px]"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-[#E8EDF5] truncate">{m.name}</div>
                          <div className="text-[9.5px] font-mono text-[#8E9BB0]">
                            {m.bodyCount}B · {m.faceCount}F · 0.0 mm³ · {m.source === 'SEEDED_CORE' ? 'CORE' : 'LEARNED'}
                          </div>
                        </div>
                        <button
                          type="button"
                          data-testid={`load-mechanism-${m.id}`}
                          disabled={mechLoadingId !== null}
                          onClick={() => void handleLoadMechanismFromMemory(m.id)}
                          className="px-2 py-1 rounded bg-[#141E30] hover:bg-[#1E2E4A] border border-emerald-500/40 text-emerald-300 text-[10px] font-mono shrink-0 disabled:opacity-50"
                        >
                          {mechLoadingId === m.id ? '...' : 'Load'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : intakeMode === 'FLUID_CODESIGN' ? (
            <div className="space-y-2.5" data-testid="fluid-codesign-panel">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-mono text-sky-300 uppercase tracking-wider">
                  Inverse Fluid-First Co-Design
                </span>
                <span className="text-[9.5px] font-mono text-emerald-400">
                  Wet CFD + Solid STEP
                </span>
              </div>
              <p className="text-[10.5px] text-[#94A3B8] leading-snug">
                Specify the internal wet flow passage first — OCCT 8.0 compiles both the watertight negative CFD fluid domain and the ASME UG-27 bolted pressure housing.
              </p>

              <div className="grid grid-cols-2 gap-1">
                {(
                  [
                    { id: 'CONVERGING_DIVERGING_NOZZLE', label: 'De Laval Nozzle' },
                    { id: 'S_BEND_COOLING_DUCT', label: '3D S-Bend Duct' },
                    { id: 'SWIRL_PLENUM_MANIFOLD', label: 'Swirl Plenum' },
                    { id: 'HELICAL_COOLING_JACKET', label: 'Helical Jacket' },
                  ] as const
                ).map((arch) => (
                  <button
                    key={arch.id}
                    type="button"
                    data-testid={`fluid-arch-${arch.id.toLowerCase()}`}
                    onClick={() => setFluidArch(arch.id)}
                    className={`py-1.5 px-2 rounded text-[10px] font-mono text-left transition-colors border ${
                      fluidArch === arch.id
                        ? 'bg-sky-500/20 text-sky-200 border-sky-500/50'
                        : 'bg-[#0A0D14] text-[#8E9BB0] border-[#1E2636] hover:text-[#E8EDF5]'
                    }`}
                  >
                    {arch.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-1.5 text-[10.5px] font-mono">
                <label className="space-y-0.5">
                  <span className="text-[#8E9BB0]">Inlet Ø (mm)</span>
                  <input
                    type="number"
                    value={fluidInletDia}
                    onChange={(e) => setFluidInletDia(Number(e.target.value) || 24)}
                    className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[#E8EDF5]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[#8E9BB0]">Throat / Duct Ø</span>
                  <input
                    type="number"
                    value={fluidThroatDia}
                    onChange={(e) => setFluidThroatDia(Number(e.target.value) || 20)}
                    className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[#E8EDF5]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[#8E9BB0]">Outlet Ø (mm)</span>
                  <input
                    type="number"
                    value={fluidOutletDia}
                    onChange={(e) => setFluidOutletDia(Number(e.target.value) || 36)}
                    className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[#E8EDF5]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[#8E9BB0]">Pressure (bar)</span>
                  <input
                    type="number"
                    value={fluidPressureBar}
                    onChange={(e) => setFluidPressureBar(Number(e.target.value) || 20)}
                    className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[#E8EDF5]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[#8E9BB0]">Path Length (mm)</span>
                  <input
                    type="number"
                    value={fluidLength}
                    onChange={(e) => setFluidLength(Number(e.target.value) || 100)}
                    className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[#E8EDF5]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[#8E9BB0]">
                    {fluidArch === 'S_BEND_COOLING_DUCT' ? 'S-Bend Offset' : 'Shell Alloy'}
                  </span>
                  {fluidArch === 'S_BEND_COOLING_DUCT' ? (
                    <input
                      type="number"
                      value={fluidBendOffset}
                      onChange={(e) => setFluidBendOffset(Number(e.target.value) || 32)}
                      className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[#E8EDF5]"
                    />
                  ) : (
                    <select
                      value={fluidAlloy}
                      onChange={(e) => setFluidAlloy(e.target.value)}
                      className="w-full bg-[#0A0D14] border border-[#243047] rounded px-1.5 py-1 text-[#E8EDF5]"
                    >
                      <option value="Inconel 718">Inconel 718</option>
                      <option value="Ti-6Al-4V">Ti-6Al-4V</option>
                      <option value="316L Stainless Steel">316L SS</option>
                      <option value="Al 7075-T6">Al 7075-T6</option>
                    </select>
                  )}
                </label>
              </div>

              <div className="p-2 rounded bg-[#0A0D14] border border-[#1E2636] font-mono text-[10px] space-y-1 tabular-nums">
                <div className="flex justify-between">
                  <span className="text-[#8E9BB0]">ASME UG-27 Wall</span>
                  <span className="text-sky-300 font-semibold">
                    {fluidHydraulics.appliedWallMm} mm (FoS {fluidHydraulics.estimatedBurstFos}×)
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#8E9BB0]">Area Ratio (Out/Min)</span>
                  <span className="text-emerald-300">
                    {fluidHydraulics.areaRatioOutletToMin}:1 · R/D {fluidHydraulics.bendRadiusToDiaRatio}
                  </span>
                </div>
              </div>

              <button
                type="button"
                disabled={fluidLoading}
                data-testid="btn-compile-fluid-codesign"
                onClick={() => void handleCompileFluidCodesign()}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-sky-500 hover:bg-sky-400 text-[#070B12] text-xs font-semibold transition-colors disabled:opacity-60"
              >
                {fluidLoading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Compiling Wet Fluid + Pressure Shell...</span>
                  </>
                ) : (
                  <>
                    <Droplets className="w-3.5 h-3.5" />
                    <span>Compile Dual Fluid + Housing B-Rep</span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="space-y-2.5" data-testid="equation-cad-panel">
              {/* Sub-mode switch: Equation Presets vs. NSGA-II Inverse vs. 2D Constraint Sketch Solver */}
              <div className="grid grid-cols-3 gap-1 p-0.5 rounded bg-[#0A0D14] border border-[#1E2636]">
                <button
                  type="button"
                  data-testid="subtab-equation-presets"
                  onClick={() => setEqSubMode('PRESETS')}
                  className={`py-1 rounded text-[10px] font-medium transition-colors ${
                    eqSubMode === 'PRESETS'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                  }`}
                >
                  Presets
                </button>
                <button
                  type="button"
                  data-testid="subtab-inverse-nsga2"
                  onClick={() => setEqSubMode('INVERSE_NSGA2')}
                  className={`py-1 rounded text-[10px] font-medium transition-colors ${
                    eqSubMode === 'INVERSE_NSGA2'
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                      : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                  }`}
                >
                  NSGA-II
                </button>
                <button
                  type="button"
                  data-testid="subtab-sketch-solver"
                  onClick={() => setEqSubMode('SKETCH_LM')}
                  className={`py-1 rounded text-[10px] font-medium transition-colors ${
                    eqSubMode === 'SKETCH_LM'
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                      : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                  }`}
                >
                  2D Sketch LM
                </button>
              </div>

              {eqSubMode === 'SKETCH_LM' ? (
                <ConstraintSketchLab
                  loading={uploadLoading}
                  onExtrudePrompt={(sketchPrompt) => {
                    setPromptDraft(sketchPrompt);
                    void handleSynthesizeCad(sketchPrompt);
                  }}
                />
              ) : eqSubMode === 'PRESETS' ? (
                <>
                  <div className="grid grid-cols-2 gap-1.5">
                    {EQUATION_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`eq-preset-${preset.id}`}
                        onClick={() => setEqPresetId(preset.id)}
                        className={`p-2 rounded border text-left transition-colors ${
                          eqPresetId === preset.id
                            ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-200'
                            : 'bg-[#0C101A] border-[#1E2636] text-[#94A3B8] hover:text-[#E8EDF5]'
                        }`}
                      >
                        <div className="text-[9.5px] font-mono text-emerald-400">
                          {preset.badge}
                        </div>
                        <div className="text-[11px] font-medium leading-tight mt-0.5 line-clamp-2">
                          {preset.title}
                        </div>
                      </button>
                    ))}
                  </div>

                  <div className="p-2 rounded bg-[#0A0D14] border border-[#1E2636] space-y-1">
                    <div className="text-[10px] font-mono text-cyan-300">
                      {activeEqPreset.reference}
                    </div>
                    <div className="text-[10px] font-mono text-[#8E9BB0] leading-snug">
                      {activeEqPreset.formulaSummary}
                    </div>
                  </div>

                  <div className="space-y-2">
                    {activeEqPreset.params.map((def) => {
                      const val =
                        eqParamMap[`${activeEqPreset.id}:${def.key}`] ?? def.defaultValue;
                      return (
                        <label key={def.key} className="block space-y-0.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-[#CBD5E1]">{def.label}</span>
                            <span className="font-mono text-emerald-300 tabular-nums">
                              {val} {def.unit}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={def.min}
                            max={def.max}
                            step={def.step}
                            value={val}
                            onChange={(e) =>
                              setEqParamMap((prev) => ({
                                ...prev,
                                [`${activeEqPreset.id}:${def.key}`]: Number(e.target.value),
                              }))
                            }
                            className="w-full accent-emerald-400"
                          />
                        </label>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    data-testid="btn-compile-equation-cad"
                    onClick={handleCompileEquationPreset}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 text-[#070B12] text-xs font-semibold transition-colors"
                  >
                    <Sigma className="w-3.5 h-3.5" />
                    <span>Compile Equation B-Rep (OCCT 8.0)</span>
                  </button>
                </>
              ) : (
                <div className="space-y-2.5" data-testid="inverse-nsga2-panel">
                  <div className="p-2 rounded bg-[#0A0D14] border border-cyan-500/30 text-[10.5px] text-[#94A3B8] leading-snug">
                    Declare your <span className="text-cyan-300 font-medium">Physics &amp; DFM Contract</span> — NSGA-II searches 576 candidates and synthesizes 3 Pareto-optimal OpenCASCADE B-Rep solids.
                  </div>

                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'rao_bell_nozzle', label: 'Rao Nozzle' },
                        { id: 'regen_chamber', label: 'Regen Chamber' },
                        { id: 'naca_rotor', label: 'NACA Rotor' },
                      ] as { id: InverseArchetype; label: string }[]
                    ).map((arch) => (
                      <button
                        key={arch.id}
                        type="button"
                        onClick={() => {
                          setInvArchetype(arch.id);
                          setInvResult(null);
                        }}
                        className={`py-1.5 px-1 rounded text-[10px] font-mono border transition-colors ${
                          invArchetype === arch.id
                            ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200 font-semibold'
                            : 'bg-[#0C101A] border-[#1E2636] text-[#94A3B8] hover:text-[#E8EDF5]'
                        }`}
                      >
                        {arch.label}
                      </button>
                    ))}
                  </div>

                  <label className="block space-y-1">
                    <span className="text-[10.5px] text-[#8E9BB0]">Structural Alloy</span>
                    <select
                      value={invAlloy}
                      onChange={(e) => setInvAlloy(e.target.value as InverseAlloyId)}
                      className="w-full bg-[#0A0D14] border border-[#243047] rounded px-2 py-1 text-[11px] font-mono text-[#E8EDF5]"
                    >
                      {Object.values(INVERSE_ALLOYS).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} (σy {a.yieldMpa} MPa)
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="space-y-1.5 text-[11px]">
                    <label className="block space-y-0.5">
                      <div className="flex justify-between">
                        <span className="text-[#CBD5E1]">Chamber / Design Pressure</span>
                        <span className="font-mono text-cyan-300">{invPressureBar} bar</span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={120}
                        step={5}
                        value={invPressureBar}
                        onChange={(e) => setInvPressureBar(Number(e.target.value))}
                        className="w-full accent-cyan-400"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <div className="flex justify-between">
                        <span className="text-[#CBD5E1]">Min Structural FoS</span>
                        <span className="font-mono text-emerald-300">≥ {invMinFos.toFixed(1)}×</span>
                      </div>
                      <input
                        type="range"
                        min={1.4}
                        max={3.5}
                        step={0.1}
                        value={invMinFos}
                        onChange={(e) => setInvMinFos(Number(e.target.value))}
                        className="w-full accent-emerald-400"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <div className="flex justify-between">
                        <span className="text-[#CBD5E1]">Max Mass Budget</span>
                        <span className="font-mono text-amber-300">≤ {invMaxMassG} g</span>
                      </div>
                      <input
                        type="range"
                        min={150}
                        max={1400}
                        step={25}
                        value={invMaxMassG}
                        onChange={(e) => setInvMaxMassG(Number(e.target.value))}
                        className="w-full accent-amber-400"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <div className="flex justify-between">
                        <span className="text-[#CBD5E1]">Max LPBF Overhang</span>
                        <span className="font-mono text-cyan-300">≤ {invMaxOverhangPct}%</span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={28}
                        step={1}
                        value={invMaxOverhangPct}
                        onChange={(e) => setInvMaxOverhangPct(Number(e.target.value))}
                        className="w-full accent-cyan-400"
                      />
                    </label>
                  </div>

                  <button
                    type="button"
                    data-testid="btn-run-nsga2"
                    onClick={handleRunInverseNsga2}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Run NSGA-II Pareto Synthesis</span>
                  </button>

                  {invResult && (
                    <div className="space-y-2 pt-1" data-testid="nsga2-results-panel">
                      <div className="flex items-center justify-between text-[10px] font-mono text-[#8E9BB0]">
                        <span>
                          {invResult.evaluatedCount} evals · {invResult.feasibleCount} feasible
                        </span>
                        <span className="text-emerald-400">{invResult.solveTimeMs} ms</span>
                      </div>

                      {/* Mini Pareto Frontier SVG (Mass g vs Structural FoS) */}
                      {(() => {
                        const pts = invResult.allSamples;
                        const minM = Math.min(...pts.map((p) => p.massGrams));
                        const maxM = Math.max(minM + 10, ...pts.map((p) => p.massGrams));
                        const minF = Math.min(...pts.map((p) => p.structuralFos));
                        const maxF = Math.max(minF + 0.3, ...pts.map((p) => p.structuralFos));
                        const sx = (m: number) => 22 + ((m - minM) / (maxM - minM)) * 212;
                        const sy = (fos: number) => 78 - ((fos - minF) / (maxF - minF)) * 62;
                        const frontPoly = invResult.paretoFront
                          .map((p) => `${sx(p.massGrams).toFixed(1)},${sy(p.structuralFos).toFixed(1)}`)
                          .join(' ');
                        return (
                          <div className="rounded bg-[#080C14] border border-[#1E2636] p-1.5">
                            <div className="text-[9.5px] font-mono text-[#8E9BB0] flex justify-between px-1 mb-0.5">
                              <span>Pareto Front: Mass (g) vs FoS</span>
                              <span className="text-cyan-300">{invResult.paretoFront.length} Pareto pts</span>
                            </div>
                            <svg viewBox="0 0 250 92" className="w-full h-24">
                              <line x1="22" y1="78" x2="238" y2="78" stroke="#1E2636" strokeWidth="1" />
                              <line x1="22" y1="12" x2="22" y2="78" stroke="#1E2636" strokeWidth="1" />
                              {pts.map((p) => (
                                <circle
                                  key={p.id}
                                  cx={sx(p.massGrams)}
                                  cy={sy(p.structuralFos)}
                                  r={2.2}
                                  fill={p.feasible ? '#334155' : '#7F1D1D'}
                                />
                              ))}
                              {invResult.paretoFront.length > 1 && (
                                <polyline
                                  points={frontPoly}
                                  fill="none"
                                  stroke="#22D3EE"
                                  strokeWidth="1.5"
                                />
                              )}
                              {invResult.winners.map((w, idx) => (
                                <circle
                                  key={w.role}
                                  cx={sx(w.point.massGrams)}
                                  cy={sy(w.point.structuralFos)}
                                  r={4.2}
                                  fill={idx === 0 ? '#34D399' : idx === 1 ? '#F59E0B' : '#22D3EE'}
                                  stroke="#070B12"
                                  strokeWidth="1.2"
                                />
                              ))}
                              <text x="128" y="90" textAnchor="middle" fill="#64748B" fontSize="8" fontFamily="monospace">
                                Mass ({minM.toFixed(0)} → {maxM.toFixed(0)} g)
                              </text>
                              <text x="6" y="48" fill="#64748B" fontSize="8" fontFamily="monospace">
                                FoS
                              </text>
                            </svg>
                          </div>
                        );
                      })()}

                      {/* 3 Clickable Pareto Winner B-Rep Cards */}
                      <div className="space-y-1.5">
                        {invResult.winners.map((w) => (
                          <button
                            key={w.role}
                            type="button"
                            data-testid={`nsga2-winner-${w.role.toLowerCase()}`}
                            onClick={() => onLoadSynthesizedSpec(w.spec)}
                            className="w-full p-2 rounded bg-[#0C1220] hover:bg-[#142038] border border-[#243047] hover:border-cyan-500/50 text-left transition-colors space-y-1"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[11px] font-semibold text-[#E8EDF5]">
                                {w.title}
                              </span>
                              <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                                {w.badge}
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#CBD5E1]">
                              <span>{w.point.massGrams} g</span>
                              <span className="text-emerald-400">FoS {w.point.structuralFos}×</span>
                              <span className="text-amber-300">${w.point.unitCostUsd}</span>
                              <span className="text-cyan-300">{w.point.overhangPct}% OH</span>
                            </div>
                            <div className="text-[10px] text-[#8E9BB0] leading-snug">
                              Click to compile watertight B-Rep in OCCT 8.0 →
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {uploadLoading && (liveAgentTrace.length > 0 || uploadStatus) && (
            <div
              data-testid="cad-agent-live-trace"
              className="p-2.5 rounded bg-[#0A0E18] border border-cyan-500/40 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono font-semibold text-cyan-300 inline-flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin text-cyan-400 shrink-0" />
                  <span>Live CAD Agent Trace</span>
                </span>
                <span className="text-[9.5px] font-mono text-[#8E9BB0] tabular-nums">
                  {liveAgentTrace.length} ops
                </span>
              </div>
              {uploadStatus && (
                <div className="text-[10.5px] font-mono text-[#CBD5E1] leading-snug">
                  {uploadStatus}
                </div>
              )}
              {liveAgentTrace.length > 0 && (
                <div className="max-h-36 overflow-y-auto space-y-1 pr-0.5">
                  {liveAgentTrace.slice(-10).map((item) => (
                    <div
                      key={item.id}
                      className="px-2 py-1 rounded bg-[#0F1524] border border-[#1E2636] text-[9.5px] font-mono space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-[#E8EDF5]">
                          <span
                            className={`mr-1 px-1 py-0.2 rounded text-[8.5px] ${
                              item.status === 'ROLLED_BACK'
                                ? 'bg-rose-500/20 text-rose-300'
                                : item.status === 'WARN'
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : item.kind === 'VISUAL_CHECK'
                                    ? 'bg-indigo-500/20 text-indigo-300'
                                    : item.kind === 'FIT_CHECK'
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : 'bg-cyan-500/15 text-cyan-300'
                            }`}
                          >
                            {item.kind}
                          </span>
                          {item.title}
                        </span>
                        {typeof item.volumeDeltaMm3 === 'number' && (
                          <span className="text-[9px] text-[#8E9BB0] shrink-0 tabular-nums">
                            {item.volumeDeltaMm3 >= 0 ? '+' : ''}
                            {Math.abs(item.volumeDeltaMm3) >= 1000
                              ? `${(item.volumeDeltaMm3 / 1000).toFixed(1)}cm³`
                              : `${item.volumeDeltaMm3.toFixed(0)}mm³`}
                          </span>
                        )}
                      </div>
                      <div className="text-[9px] text-[#7D8CA3] truncate">{item.detail}</div>
                    </div>
                  ))}
                </div>
              )}
              {liveAgentPreviewB64 && (
                <div className="space-y-1 pt-1 border-t border-[#1A2233]">
                  <div className="text-[9px] font-mono text-indigo-300">
                    Mid-Build 6-View + Section A-A Checkpoint
                  </div>
                  <img
                    src={`data:image/png;base64,${liveAgentPreviewB64}`}
                    alt="Live CAD agent 6-view visual checkpoint"
                    className="w-full rounded border border-[#243047] bg-[#080B12]"
                  />
                </div>
              )}
            </div>
          )}

          {uploadError && (
            <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2.5 py-2">
              {uploadError}
            </p>
          )}

          {!uploadLoading && spec.agentSummary && (
            <div
              data-testid="cad-agent-summary"
              className={`p-2.5 rounded border space-y-1 text-[10px] font-mono ${
                spec.agentSummary.degradedFallback
                  ? 'bg-amber-500/10 border-amber-500/40'
                  : 'bg-[#0C101A] border-emerald-500/35'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-emerald-300 font-semibold">
                  {spec.agentSummary.mode === 'NEURO_SYMBOLIC_VERIFIED'
                    ? 'Neuro-Symbolic v5.0 (OCCT B-Rep Proven)'
                    : `CAD Agent v5.0 (${spec.agentSummary.mode.replace(/_/g, ' ')})`}
                </span>
                <span className="text-[#8E9BB0] tabular-nums">
                  {(spec.agentSummary.durationMs / 1000).toFixed(1)}s
                </span>
              </div>
              <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[#CBD5E1] tabular-nums">
                <span>{spec.agentSummary.stepsCommitted} features</span>
                <span>{spec.agentSummary.rollbacks} rollbacks</span>
                {spec.brepProof && (
                  <span className={spec.brepProof.passed ? 'text-emerald-300' : 'text-amber-300'}>
                    Proof {spec.brepProof.passedCount}/{spec.brepProof.totalCount} ({spec.brepProof.score}%)
                  </span>
                )}
              </div>
              <div
                className={
                  spec.agentSummary.degradedFallback ? 'text-amber-300' : 'text-[#7D8CA3]'
                }
              >
                Engine: {spec.agentSummary.modelUsed}
                {spec.agentSummary.degradedFallback ? ' (fallback used)' : ''}
              </div>
            </div>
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
                disabled={uploadLoading}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-45 disabled:cursor-not-allowed text-[#070B12] text-xs font-semibold transition-colors"
              >
                <span>{uploadLoading ? 'Reconstructing Uploaded Blueprint...' : 'Build Parametric 3D CAD'}</span>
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

      {/* CENTER VIEWPORT: Interactive 2D Blueprint Sheet (or live uploaded blueprint preview while extracting) */}
      <main className="flex-1 min-w-0 flex flex-col">
        {uploadLoading && pendingUploadPreview ? (
          <div className="flex-1 flex flex-col bg-[#080B12] min-h-0">
            <div className="px-4 py-2.5 border-b border-[#1E2636] bg-[#0D121D] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 text-cyan-400 animate-spin shrink-0" />
                <span className="text-xs font-mono text-cyan-300 truncate">
                  {pendingUploadPreview.name}
                </span>
              </div>
              <span className="text-[11px] font-mono text-[#94A3B8] truncate">
                {uploadStatus || 'Reconstructing 3D B-Rep from uploaded blueprint...'}
              </span>
            </div>
            <div className="flex-1 p-6 flex items-center justify-center overflow-hidden">
              <img
                src={pendingUploadPreview.url}
                alt={`Uploaded blueprint ${pendingUploadPreview.name}`}
                className="max-w-full max-h-full object-contain rounded border border-[#243047] bg-white shadow-2xl"
              />
            </div>
          </div>
        ) : (
          <BlueprintSheetCanvas
            spec={spec}
            selectedFeatureId={selectedFeatureId}
            occtState={occtState}
            onSelectFeature={(feat) => onSelectFeatureId(feat.id)}
          />
        )}
      </main>

      {/* RIGHT INSPECTOR: Live Extraction Feed (during upload) OR Selected Feature GD&T, Constraint DAG & Audit Trail */}
      <aside className="w-full lg:w-[340px] shrink-0 bg-[#111622] border-t lg:border-t-0 lg:border-l border-[#1E2636] flex flex-col overflow-y-auto divide-y divide-[#1E2636]">
        {uploadLoading && pendingUploadPreview ? (
          <>
            <section className="p-4 space-y-3" data-testid="live-upload-inspector">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-[#CBD5E1]">
                  Live Blueprint Reconstruction
                </h2>
                <span className="inline-flex items-center gap-1 text-[11px] font-mono text-cyan-400">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>ACTIVE</span>
                </span>
              </div>
              <div className="p-2.5 rounded bg-[#0C101A] border border-[#1E2636] space-y-1.5 text-[11px]">
                <div className="font-mono text-cyan-300 truncate">
                  {pendingUploadPreview.name}
                </div>
                <div className="text-[#94A3B8] leading-snug">
                  {uploadStatus || 'Deconstructing orthographic views and compiling OpenCASCADE 8.0 B-Rep...'}
                </div>
              </div>
              {liveAgentPreviewB64 && (
                <div className="space-y-1.5">
                  <div className="text-[10.5px] font-mono text-[#8E9BB0]">
                    Live 6-View OCCT Checkpoint
                  </div>
                  <img
                    src={`data:image/png;base64,${liveAgentPreviewB64}`}
                    alt="Live 6-view OCCT B-Rep checkpoint"
                    className="w-full rounded border border-[#243047] bg-[#080B12]"
                  />
                </div>
              )}
            </section>
            <section className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-[#CBD5E1]">
                  CAD Kernel Trace
                </h2>
                <span className="text-[11px] font-mono text-[#64748B] tabular-nums">
                  {liveAgentTrace.length} steps
                </span>
              </div>
              {liveAgentTrace.length === 0 ? (
                <p className="text-[11px] text-[#64748B] leading-snug">
                  Detecting drawing views, extracting dimensional constraints, and initializing the OpenCASCADE 8.0 workspace...
                </p>
              ) : (
                <div className="space-y-1.5">
                  {liveAgentTrace.slice(-10).map((item) => (
                    <div
                      key={item.id}
                      className="p-2 rounded bg-[#0C101A] border border-[#1E2636] space-y-0.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono">
                        <span className="text-cyan-300 truncate">{item.title}</span>
                        <span
                          className={
                            item.status === 'OK'
                              ? 'text-emerald-400 shrink-0'
                              : item.status === 'WARN'
                                ? 'text-amber-400 shrink-0'
                                : 'text-rose-400 shrink-0'
                          }
                        >
                          {item.status}
                        </span>
                      </div>
                      <p className="text-[10.5px] text-[#94A3B8] leading-snug break-words">
                        {item.detail}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : (
          <>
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
          </>
        )}
      </aside>
    </div>
  );
}
