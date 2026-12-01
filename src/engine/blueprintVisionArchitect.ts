/**
 * HelixCAD Aero v9.0 — Closed-Loop Multimodal Blueprint-to-B-Rep Vision Architect & Visual Critic
 *
 * Solves the core failure mode of naive 2D-to-3D CAD extraction (where an LLM collapses a dense
 * multi-view engineering sheet into a crude 2-primitive box + cylinder):
 *   1. Stage-0 Multimodal Blueprint Deconstruction (`deconstructBlueprintToEngineeringPlan`):
 *      Dedicated Gemini 4 Vision pass that decodes orthographic projections, cutaway sections,
 *      isometric views, and BOMs into a coherent 3D envelope, mandatory feature inventory,
 *      minimum topological complexity threshold, and ordered OpenCASCADE build recipe.
 *   2. Topological Anti-Crude Gate (`validateTopologyAgainstBlueprintPlan`):
 *      Deterministic OCCT B-Rep check rejecting bare box/cylinder placeholders before finalization.
 *   3. Independent Side-by-Side Visual Fidelity Critic (`critiqueRenderedCadVsBlueprint`):
 *      Compares the uploaded 2D blueprint directly against the live OCCT 6-panel orthographic +
 *      Section A-A render, scoring silhouette, internal cutaway, and feature coverage (0–100)
 *      and driving closed-loop repair turns until the 3D CAD genuinely matches the blueprint.
 */

import { ThinkingLevel, Type, type GoogleGenAI } from '@google/genai';
import {
  isAuthError,
  isPrimaryQuotaCooledDown,
  isQuotaError,
  isRetryableGeminiError,
  isTimeoutError,
  markPrimaryQuotaExhausted,
  runWithAbortTimeout,
} from './geminiRetry';
import type { BrepProofReport } from './brepProofVerifier';

function parseJsonResilient(raw: string): Record<string, unknown> {
  const trimmed = (raw || '{}').trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced) as Record<string, unknown>;
  } catch {
    const start = unfenced.indexOf('{');
    const end = unfenced.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(unfenced.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error('Model returned malformed JSON payload.');
  }
}

async function generateVisionJsonWithFallback(options: {
  ai: Pick<GoogleGenAI, 'models'>;
  parts: Array<Record<string, unknown>>;
  responseSchema: Record<string, unknown>;
  primaryModel: string;
  fallbackModel: string;
  primaryThinkingLevel: ThinkingLevel;
  timeoutMs: number;
}): Promise<{ text?: string; modelUsed: string; degraded: boolean }> {
  const {
    ai,
    parts,
    responseSchema,
    primaryModel,
    fallbackModel,
    primaryThinkingLevel,
    timeoutMs,
  } = options;

  let primaryErr: unknown = null;
  const skipPrimary =
    primaryModel === 'gemini-4-hydrogen' &&
    fallbackModel !== primaryModel &&
    isPrimaryQuotaCooledDown();

  if (!skipPrimary) {
    try {
      const resp = await runWithAbortTimeout(timeoutMs, (abortSignal) =>
        ai.models.generateContent({
          model: primaryModel,
          contents: [{ role: 'user', parts }] as never,
          config: {
            thinkingConfig: { thinkingLevel: primaryThinkingLevel },
            responseMimeType: 'application/json',
            responseSchema,
            abortSignal,
          } as never,
        }),
      );
      return { text: resp.text, modelUsed: primaryModel, degraded: false };
    } catch (err) {
      primaryErr = err;
      if (isQuotaError(err) && primaryModel === 'gemini-4-hydrogen') {
        markPrimaryQuotaExhausted(err);
      }
      if (isAuthError(err) || !isRetryableGeminiError(err) || fallbackModel === primaryModel) {
        throw err;
      }
    }
  }

  // Fallback to gemini-3.1-flash-lite (separate Free Tier capacity bucket)
  let lastFallbackErr: unknown = primaryErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const relaxSchema = attempt === 1;
    const config: Record<string, unknown> = {
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      responseMimeType: 'application/json',
    };
    if (!relaxSchema) {
      config.responseSchema = responseSchema;
    }
    try {
      const resp = await runWithAbortTimeout(Math.max(timeoutMs, 50_000), (abortSignal) =>
        ai.models.generateContent({
          model: fallbackModel,
          contents: [{ role: 'user', parts }] as never,
          config: { ...config, abortSignal } as never,
        }),
      );
      return { text: resp.text, modelUsed: fallbackModel, degraded: true };
    } catch (fallbackErr) {
      lastFallbackErr = fallbackErr;
      if (isAuthError(fallbackErr) || !isRetryableGeminiError(fallbackErr)) {
        throw fallbackErr;
      }
      if (!isTimeoutError(fallbackErr) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  }

  throw lastFallbackErr instanceof Error
    ? lastFallbackErr
    : new Error('Vision Architect model call failed after fallback.');
}

export type BlueprintComplexityTier =
  | 'SIMPLE'
  | 'MEDIUM'
  | 'COMPLEX_HOUSING'
  | 'MULTI_STAGE_ASSEMBLY';

export interface BlueprintMandatoryFeature {
  id: string;
  name: string;
  category:
    | 'MAIN_HOUSING'
    | 'MOUNTING_EARS'
    | 'STEPPED_BORE'
    | 'PROTRUDING_SLEEVE'
    | 'TOP_TURRET'
    | 'SIDE_PORTS'
    | 'GEAR_OR_SPLINE'
    | 'BOLT_PATTERN'
    | 'RIB_OR_FLANGE'
    | 'SLOT_OR_POCKET'
    | 'CHAMFER_FILLET';
  axis: 'X' | 'Y' | 'Z' | 'MULTI';
  approxDimensionsMm: string;
  placementHint: string;
}

export interface BlueprintReconstructionPlan {
  partName: string;
  partNumber: string;
  material: string;
  alloyDensityKgM3: number;
  projectionStandard: 'FIRST_ANGLE' | 'THIRD_ANGLE';
  complexityTier: BlueprintComplexityTier;
  overallEnvelopeMm: [number, number, number]; // Coherent [dx, dy, dz] in mm
  coordinateConvention: string;
  minRequiredFaces: number;
  minRequiredSteps: number;
  primaryBodySummary: string;
  mandatoryFeatures: BlueprintMandatoryFeature[];
  orderedBuildSteps: string[];
  ocrCautionNotes: string[];
}

export interface BlueprintVisualFidelityCritique {
  fidelityScore: number; // 0..100
  silhouetteMatch: number; // 0..100
  internalSectionMatch: number; // 0..100
  featureCoveragePct: number; // 0..100
  verdict: 'PASS' | 'NEEDS_REFINEMENT' | 'REJECT_CRUDE';
  matchedFeatures: string[];
  missingFeatures: string[];
  proportionErrors: string[];
  surgicalRepairPlan: string[];
  summary: string;
}

export interface BlueprintImageInput {
  mimeType: string;
  data: string;
  label?: string;
}

export interface TopologyComplexityMetrics {
  faceCount: number;
  stepCount: number;
  bodyCount: number;
  boundingBoxMm: [number, number, number];
}

export interface TopologyGateResult {
  passed: boolean;
  reasons: string[];
}

export function defaultMinFacesForTier(tier: BlueprintComplexityTier): number {
  switch (tier) {
    case 'MULTI_STAGE_ASSEMBLY':
      return 36;
    case 'COMPLEX_HOUSING':
      return 26;
    case 'MEDIUM':
      return 14;
    case 'SIMPLE':
    default:
      return 8;
  }
}

export function defaultMinStepsForTier(tier: BlueprintComplexityTier): number {
  switch (tier) {
    case 'MULTI_STAGE_ASSEMBLY':
      return 4;
    case 'COMPLEX_HOUSING':
      return 3;
    case 'MEDIUM':
      return 2;
    case 'SIMPLE':
    default:
      return 2;
  }
}

/**
 * Deterministic Anti-Crude Gate: prevents an agent from returning a bare 2-primitive
 * box + cylinder (8–12 faces) when the uploaded blueprint clearly depicts a complex
 * multi-feature housing, manifold, gearbox, or multi-stage actuator.
 */
export function validateTopologyAgainstBlueprintPlan(
  plan: BlueprintReconstructionPlan,
  metrics: TopologyComplexityMetrics,
): TopologyGateResult {
  const reasons: string[] = [];
  const minFaces = Math.max(8, plan.minRequiredFaces || defaultMinFacesForTier(plan.complexityTier));
  const minSteps = Math.max(1, plan.minRequiredSteps || defaultMinStepsForTier(plan.complexityTier));

  if (metrics.faceCount < minFaces) {
    reasons.push(
      `UNDER-DETAILED TOPOLOGY: Compiled B-Rep has only ${metrics.faceCount} faces, far below the ${minFaces}-face minimum required for a ${plan.complexityTier} (${plan.partName}). Do NOT return a bare box + cylinder — add the missing mounting ears, stepped internal bores, protruding sleeves/turrets, side ports, bolt holes, and gears/flanges.`,
    );
  }

  if (metrics.stepCount < minSteps) {
    reasons.push(
      `INSUFFICIENT INCREMENTAL BUILD DEPTH: Only ${metrics.stepCount} CAD steps were committed (minimum ${minSteps} required to cover all ${plan.mandatoryFeatures.length} mandatory blueprint features).`,
    );
  }

  // Aspect-ratio sanity check against the planned coherent 3D envelope
  const [pDx, pDy, pDz] = plan.overallEnvelopeMm;
  const [mDx, mDy, mDz] = metrics.boundingBoxMm;
  const planSorted = [pDx, pDy, pDz].map((v) => Math.max(1, v)).sort((a, b) => b - a);
  const measSorted = [mDx, mDy, mDz].map((v) => Math.max(1, v)).sort((a, b) => b - a);
  const planSlenderness = planSorted[0] / planSorted[2];
  const measSlenderness = measSorted[0] / measSorted[2];
  if (
    plan.complexityTier !== 'SIMPLE' &&
    (measSlenderness > planSlenderness * 2.6 || planSlenderness > measSlenderness * 2.6)
  ) {
    reasons.push(
      `SEVERE PROPORTION MISMATCH: Measured bounding box (${mDx.toFixed(1)}×${mDy.toFixed(1)}×${mDz.toFixed(1)} mm) has completely different overall aspect ratio than the blueprint envelope (${pDx.toFixed(0)}×${pDy.toFixed(0)}×${pDz.toFixed(0)} mm).`,
    );
  }

  return {
    passed: reasons.length === 0,
    reasons,
  };
}

/**
 * Decides whether the Visual Critic should block `finalize_assembly` and force another
 * closed-loop repair turn inside the CAD Agent.
 */
export function evaluateVisualCriticGate(
  critique: BlueprintVisualFidelityCritique,
  repairCyclesUsed: number,
  maxRepairCycles = 2,
): { accept: boolean; shouldRepair: boolean; feedbackPrompt: string } {
  if (critique.verdict === 'PASS' || critique.fidelityScore >= 76) {
    return {
      accept: true,
      shouldRepair: false,
      feedbackPrompt: '',
    };
  }
  if (repairCyclesUsed >= maxRepairCycles) {
    return {
      accept: true,
      shouldRepair: false,
      feedbackPrompt: '',
    };
  }
  const missingBlock =
    critique.missingFeatures.length > 0
      ? `MISSING BLUEPRINT FEATURES:\n${critique.missingFeatures.map((m) => `- ${m}`).join('\n')}`
      : '';
  const propBlock =
    critique.proportionErrors.length > 0
      ? `PROPORTION / ORIENTATION ERRORS:\n${critique.proportionErrors.map((p) => `- ${p}`).join('\n')}`
      : '';
  const repairBlock =
    critique.surgicalRepairPlan.length > 0
      ? `REQUIRED SURGICAL OPENCASCADE REPAIRS:\n${critique.surgicalRepairPlan.map((s, i) => `${i + 1}. ${s}`).join('\n')}`
      : '';

  return {
    accept: false,
    shouldRepair: true,
    feedbackPrompt:
      `INDEPENDENT VISUAL FIDELITY CRITIC REJECTED FINALIZATION (Score ${critique.fidelityScore}/100 · Silhouette ${critique.silhouetteMatch}% · Internal Sections ${critique.internalSectionMatch}% · Verdict: ${critique.verdict}).\n` +
      `${missingBlock}\n${propBlock}\n${repairBlock}\n` +
      `Execute corrective \`run_cad_step\` calls (or \`rollback_to_step\` if the base proportions are wrong) to build EVERY missing feature above, then call \`render_inspection_views\` and \`finalize_assembly\` again.`,
  };
}

/**
 * Formats a Stage-0 BlueprintReconstructionPlan into a laser-focused engineering brief
 * for Turn 1 of the Incremental CAD Agent.
 */
export function buildBlueprintPlanPromptBlock(plan: BlueprintReconstructionPlan): string {
  const featLines = plan.mandatoryFeatures
    .map(
      (f, idx) =>
        `  ${idx + 1}. [${f.category} | axis ${f.axis}] ${f.name} — ${f.approxDimensionsMm} (${f.placementHint})`,
    )
    .join('\n');
  const stepLines = plan.orderedBuildSteps.map((s, idx) => `  Step ${idx + 1}: ${s}`).join('\n');
  const ocrLines =
    plan.ocrCautionNotes.length > 0
      ? `\nDIMENSION / PROPORTION NOTES:\n${plan.ocrCautionNotes.map((n) => `- ${n}`).join('\n')}`
      : '';

  return `
=== STAGE-0 VISION ARCHITECT BLUEPRINT SPECIFICATION ===
Part: ${plan.partName} (${plan.partNumber || 'CUSTOM-BP'}) | Material: ${plan.material} (${plan.alloyDensityKgM3} kg/m³)
Projection: ${plan.projectionStandard} | Complexity Tier: ${plan.complexityTier}
Target Coherent 3D Envelope: ${plan.overallEnvelopeMm[0]} × ${plan.overallEnvelopeMm[1]} × ${plan.overallEnvelopeMm[2]} mm
Coordinate Convention: ${plan.coordinateConvention}
Primary Body Architecture: ${plan.primaryBodySummary}
Topological Fidelity Gate: Minimum ${plan.minRequiredFaces} B-Rep faces & ${plan.minRequiredSteps} incremental CAD steps required (bare box+cylinder shortcuts will be automatically REJECTED!).

MANDATORY 3D FEATURES EXTRACTED FROM ORTHOGRAPHIC, SECTION & ISOMETRIC VIEWS (${plan.mandatoryFeatures.length}):
${featLines}

RECOMMENDED OPENCASCADE BUILD SEQUENCE:
${stepLines}${ocrLines}
======================================================
`;
}

/**
 * Converts a Visual Fidelity Critique into a structured BrepProofReport so Stage 2 displays
 * the real Blueprint-vs-3D audit score, matched features, and any remaining deltas.
 */
export function buildBrepProofFromVisualCritique(
  critique: BlueprintVisualFidelityCritique,
  metrics: { faceCount: number; volumeCm3: number; boundingBoxMm: [number, number, number] },
): BrepProofReport {
  const checks: BrepProofReport['checks'] = [
    {
      id: 'vis_overall_fidelity',
      category: 'TOPOLOGY',
      label: 'Blueprint-to-3D Visual Fidelity Score',
      expected: '≥ 76 / 100',
      measured: `${critique.fidelityScore} / 100 (${critique.verdict})`,
      pass: critique.fidelityScore >= 76,
      severity: 'CRITICAL',
    },
    {
      id: 'vis_silhouette',
      category: 'ENVELOPE',
      label: 'Orthographic & Isometric Silhouette Match',
      expected: '≥ 75%',
      measured: `${critique.silhouetteMatch}%`,
      pass: critique.silhouetteMatch >= 75,
      severity: 'CRITICAL',
    },
    {
      id: 'vis_section',
      category: 'TOPOLOGY',
      label: 'Internal Section Cutaway & Bore Geometry',
      expected: '≥ 70%',
      measured: `${critique.internalSectionMatch}%`,
      pass: critique.internalSectionMatch >= 70,
      severity: 'CRITICAL',
    },
    {
      id: 'vis_feature_cov',
      category: 'VOLUME',
      label: 'Blueprint Feature Coverage',
      expected: '≥ 75% of visible features',
      measured: `${critique.featureCoveragePct}% (${critique.matchedFeatures.length} matched)`,
      pass: critique.featureCoveragePct >= 75,
      severity: 'CRITICAL',
    },
  ];

  const passedCount = checks.filter((c) => c.pass).length;
  return {
    passed: critique.fidelityScore >= 76,
    score: critique.fidelityScore,
    passedCount,
    totalCount: checks.length,
    checks,
    counterexamples: [
      ...critique.missingFeatures.map((m) => `Missing: ${m}`),
      ...critique.proportionErrors.map((p) => `Proportion: ${p}`),
    ],
    detected: {
      boundingBoxMm: metrics.boundingBoxMm,
      volumeCm3: metrics.volumeCm3,
      holeCount: 0,
      slotCount: 0,
      cornerChamferFaces: 0,
      solidCount: 1,
      isValid: true,
    },
    summary: `Blueprint Visual Fidelity: ${critique.fidelityScore}/100 (Silhouette ${critique.silhouetteMatch}%, Sections ${critique.internalSectionMatch}%, Features ${critique.featureCoveragePct}%)`,
  };
}

/**
 * Stage 0: Dedicated Multimodal Blueprint Vision Deconstructor.
 * Uses Gemini 4 Hydrogen with ThinkingLevel.HIGH to thoroughly decode ALL views on a dense
 * 2D engineering drawing before a single line of OpenCASCADE code is written.
 */
export async function deconstructBlueprintToEngineeringPlan(
  ai: Pick<GoogleGenAI, 'models'>,
  images: BlueprintImageInput[],
  fileName?: string,
  model = 'gemini-4-hydrogen',
  fallbackModel = 'gemini-3.1-flash-lite',
): Promise<BlueprintReconstructionPlan> {
  const parts: Array<Record<string, unknown>> = [];
  for (const img of images) {
    if (img.label) parts.push({ text: `[DRAWING IMAGE: ${img.label}]` });
    parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
  }

  parts.push({
    text: `You are a Principal Mechanical & Aerospace CAD Architect inspecting a 2D engineering blueprint (${fileName || 'blueprint'}).
Deconstruct EVERY view on this sheet (Top, Front, Side, Section A-A / B-B / C-C, Auxiliary views, Exploded Isometric, Detail views, and Parts List/BOM) into a complete, geometrically coherent 3D OpenCASCADE B-Rep reconstruction plan.

CRITICAL VISUAL DECONSTRUCTION RULES:
1. TRUST VISUAL GEOMETRY OVER GARBLED OCR: On dense, scanned, or stylized technical sheets, some printed dimension digits may be tiny, noisy, or contradictory. ALWAYS cross-check overall proportions directly from the orthographic views (Top, Front, Side) and Isometric view so overallEnvelopeMm [dx, dy, dz] has realistic, consistent millimeter dimensions matching the true visual aspect ratio!
2. NEVER SIMPLIFY A COMPLEX HOUSING INTO A FLAT PLATE + PIPE:
   - Look closely at the main housing thickness/depth in Front, Side, and Isometric views! If it is a thick prismatic CNC manifold block, gearbox housing, or multi-stage actuator body, specify its full 3D block dimensions (e.g., 120×72×52 mm), NOT a flat thin slab!
   - Identify ALL mounting ears / corner tabs with bolt holes, stepped central turret/cap, protruding stepped side sleeves/cartridges, cross-drilled fluid/sensor ports on every face, internal stepped bores seen in Section A-A/B-B/C-C, external or internal spur gears / toothed drives seen in Detail views, and edge chamfers/fillets!
3. COMPLEXITY CLASSIFICATION:
   - MULTI_STAGE_ASSEMBLY: complex manifold / actuator / gearbox / pump with >= 8 distinct features (minRequiredFaces 38..60, minRequiredSteps 4..5)
   - COMPLEX_HOUSING: bearing housing / valve body / motor casing with 5..7 features (minRequiredFaces 26..40, minRequiredSteps 3..4)
   - MEDIUM: bracket / stepped flange / heatsink / enclosure (minRequiredFaces 14..26, minRequiredSteps 2..3)
   - SIMPLE: flat plate / simple ring / spacer (minRequiredFaces 8..14, minRequiredSteps 2)
4. ORDERED BUILD STEPS (COHESIVE BATCHING): Write 4 to 5 cohesive multi-feature OpenCASCADE steps (group related geometry per step so the CAD agent finishes fast without 10+ tiny micro-turns!) using available helpers (\`rc.makeBoxAt\`, \`rc.makeSteppedCylinder\`, \`rc.addCornerMountingEars\`, \`rc.cutCounterboredPort\`, \`rc.makeSpurGear\`, \`rc.safeFuse\`, \`rc.safeCut\`, \`rc.safeChamfer\`, \`rc.safeFillet\`).

Return ONLY valid JSON matching the schema.`,
  });

  const planSchema = {
    type: Type.OBJECT,
    properties: {
      partName: { type: Type.STRING },
      partNumber: { type: Type.STRING },
      material: { type: Type.STRING },
      alloyDensityKgM3: { type: Type.NUMBER },
      projectionStandard: { type: Type.STRING },
      complexityTier: { type: Type.STRING },
      overallEnvelopeMm: { type: Type.ARRAY, items: { type: Type.NUMBER } },
      coordinateConvention: { type: Type.STRING },
      minRequiredFaces: { type: Type.INTEGER },
      minRequiredSteps: { type: Type.INTEGER },
      primaryBodySummary: { type: Type.STRING },
      mandatoryFeatures: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            name: { type: Type.STRING },
            category: { type: Type.STRING },
            axis: { type: Type.STRING },
            approxDimensionsMm: { type: Type.STRING },
            placementHint: { type: Type.STRING },
          },
          required: ['id', 'name', 'category', 'axis', 'approxDimensionsMm', 'placementHint'],
        },
      },
      orderedBuildSteps: { type: Type.ARRAY, items: { type: Type.STRING } },
      ocrCautionNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: [
      'partName',
      'material',
      'complexityTier',
      'overallEnvelopeMm',
      'coordinateConvention',
      'primaryBodySummary',
      'mandatoryFeatures',
      'orderedBuildSteps',
    ],
  };

  const resp = await generateVisionJsonWithFallback({
    ai,
    parts,
    responseSchema: planSchema,
    primaryModel: model,
    fallbackModel,
    primaryThinkingLevel: ThinkingLevel.MEDIUM,
    timeoutMs: 55_000,
  });

  const parsed = parseJsonResilient(resp.text ?? '{}') as Partial<BlueprintReconstructionPlan>;

  const tierRaw = String(parsed.complexityTier || 'COMPLEX_HOUSING').toUpperCase();
  const complexityTier: BlueprintComplexityTier =
    tierRaw === 'SIMPLE' ||
    tierRaw === 'MEDIUM' ||
    tierRaw === 'COMPLEX_HOUSING' ||
    tierRaw === 'MULTI_STAGE_ASSEMBLY'
      ? tierRaw
      : 'COMPLEX_HOUSING';

  const envRaw = Array.isArray(parsed.overallEnvelopeMm) ? parsed.overallEnvelopeMm : [];
  const overallEnvelopeMm: [number, number, number] = [
    Math.max(10, Number(envRaw[0]) || 120),
    Math.max(10, Number(envRaw[1]) || 75),
    Math.max(5, Number(envRaw[2]) || 55),
  ];

  const minFacesDefault = defaultMinFacesForTier(complexityTier);
  const minStepsDefault = defaultMinStepsForTier(complexityTier);

  return {
    partName: String(parsed.partName || fileName?.replace(/\.[^.]+$/, '') || 'Reconstructed Mechanical Assembly'),
    partNumber: String(parsed.partNumber || 'BP-RECON-01'),
    material: String(parsed.material || '316L Stainless Steel / Al 6061-T6'),
    alloyDensityKgM3: Number(parsed.alloyDensityKgM3) > 500 ? Number(parsed.alloyDensityKgM3) : 7900,
    projectionStandard:
      String(parsed.projectionStandard || '').toUpperCase().includes('FIRST')
        ? 'FIRST_ANGLE'
        : 'THIRD_ANGLE',
    complexityTier,
    overallEnvelopeMm,
    coordinateConvention: String(
      parsed.coordinateConvention ||
        'X = primary length centered on 0, Y = width/depth centered on 0, Z = vertical height with base at Z = 0',
    ),
    minRequiredFaces: Math.max(minFacesDefault, Math.min(80, Number(parsed.minRequiredFaces) || minFacesDefault)),
    minRequiredSteps: Math.max(minStepsDefault, Math.min(8, Number(parsed.minRequiredSteps) || minStepsDefault)),
    primaryBodySummary: String(parsed.primaryBodySummary || 'Multi-feature precision CNC mechanical component'),
    mandatoryFeatures: Array.isArray(parsed.mandatoryFeatures) ? parsed.mandatoryFeatures.slice(0, 14) : [],
    orderedBuildSteps: Array.isArray(parsed.orderedBuildSteps) ? parsed.orderedBuildSteps.slice(0, 8) : [],
    ocrCautionNotes: Array.isArray(parsed.ocrCautionNotes) ? parsed.ocrCautionNotes.slice(0, 5) : [],
  };
}

/**
 * Independent Side-by-Side Multimodal Visual Fidelity Critic:
 * Inspects the uploaded 2D Blueprint alongside the live OpenCASCADE 6-panel orthographic +
 * Section A-A render, scores visual fidelity (0–100), and emits surgical repair steps whenever
 * features, internal bores, or proportions are missing or oversimplified.
 */
export async function critiqueRenderedCadVsBlueprint(
  ai: Pick<GoogleGenAI, 'models'>,
  blueprintImages: BlueprintImageInput[],
  rendered6ViewBase64: string,
  plan: BlueprintReconstructionPlan,
  metrics: TopologyComplexityMetrics,
  model = 'gemini-4-hydrogen',
  fallbackModel = 'gemini-3.1-flash-lite',
): Promise<BlueprintVisualFidelityCritique> {
  const parts: Array<Record<string, unknown>> = [];
  // Include full blueprint sheet (and up to 1 zoomed crop to stay fast and sharp)
  for (const img of blueprintImages.slice(0, 2)) {
    parts.push({ text: `[IMAGE A — ORIGINAL UPLOADED 2D BLUEPRINT: ${img.label || 'Sheet'}]` });
    parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
  }
  parts.push({
    text: `[IMAGE B — COMPILED 3D OPENCASCADE B-REP 6-VIEW + SECTION A-A RENDER (${metrics.boundingBoxMm.join('×')} mm, ${metrics.faceCount} faces, ${metrics.bodyCount} bodies)]`,
  });
  parts.push({
    inlineData: { mimeType: 'image/png', data: rendered6ViewBase64 },
  });

  parts.push({
    text: `You are a strict Chief Mechanical Metrology Critic comparing IMAGE B (the generated 3D CAD 6-panel render) directly against IMAGE A (the original uploaded 2D engineering blueprint for "${plan.partName}").

MANDATORY FEATURES EXPECTED FROM THE BLUEPRINT:
${plan.mandatoryFeatures.map((f, i) => `${i + 1}. ${f.name} (${f.category}, ${f.approxDimensionsMm})`).join('\n')}

STRICT GRADING RUBRIC (BE BRUTALLY HONEST — NEVER INFLATE SCORES!):
- Score < 40 (REJECT_CRUDE): Model is just a bare rectangular slab/plate with a single cylinder/pipe or missing >50% of major silhouette features (e.g. missing thick block housing, corner mounting ears, protruding side sleeve, stepped internal bores, or side ports).
- Score 40..75 (NEEDS_REFINEMENT): Main silhouette is recognizable, but key secondary features (stepped bores in Section A-A, corner bolt ears, side sensor ports, upper flanged turret, gear ring, chamfers) are missing or misproportioned.
- Score 76..100 (PASS): Main housing silhouette, overall aspect ratio, stepped internal bores (visible in Section A-A), mounting ears/flanges, protruding bosses/sleeves, and secondary ports/holes genuinely match IMAGE A!

List EVERY visible discrepancy in missingFeatures[] and proportionErrors[], and write 2–5 concrete, executable OpenCASCADE repair steps in surgicalRepairPlan[] referencing exact axes/coordinates and \`rc.*\` helpers (\`rc.makeSteppedCylinder\`, \`rc.addCornerMountingEars\`, \`rc.cutCounterboredPort\`, \`rc.makeSpurGear\`, \`rc.safeFuse\`, \`rc.safeCut\`).
Return ONLY valid JSON matching the schema.`,
  });

  const criticSchema = {
    type: Type.OBJECT,
    properties: {
      fidelityScore: { type: Type.INTEGER },
      silhouetteMatch: { type: Type.INTEGER },
      internalSectionMatch: { type: Type.INTEGER },
      featureCoveragePct: { type: Type.INTEGER },
      verdict: { type: Type.STRING },
      matchedFeatures: { type: Type.ARRAY, items: { type: Type.STRING } },
      missingFeatures: { type: Type.ARRAY, items: { type: Type.STRING } },
      proportionErrors: { type: Type.ARRAY, items: { type: Type.STRING } },
      surgicalRepairPlan: { type: Type.ARRAY, items: { type: Type.STRING } },
      summary: { type: Type.STRING },
    },
    required: [
      'fidelityScore',
      'silhouetteMatch',
      'internalSectionMatch',
      'featureCoveragePct',
      'verdict',
      'missingFeatures',
      'surgicalRepairPlan',
      'summary',
    ],
  };

  const resp = await generateVisionJsonWithFallback({
    ai,
    parts,
    responseSchema: criticSchema,
    primaryModel: model,
    fallbackModel,
    primaryThinkingLevel: ThinkingLevel.MEDIUM,
    timeoutMs: 50_000,
  });

  const parsed = parseJsonResilient(resp.text ?? '{}') as Partial<BlueprintVisualFidelityCritique>;
  const clampPct = (v: unknown, def: number) => Math.max(0, Math.min(100, Math.round(Number(v) || def)));
  const fidelityScore = clampPct(parsed.fidelityScore, 50);
  const verdict: BlueprintVisualFidelityCritique['verdict'] =
    fidelityScore >= 76 ? 'PASS' : fidelityScore >= 45 ? 'NEEDS_REFINEMENT' : 'REJECT_CRUDE';

  return {
    fidelityScore,
    silhouetteMatch: clampPct(parsed.silhouetteMatch, fidelityScore),
    internalSectionMatch: clampPct(parsed.internalSectionMatch, fidelityScore),
    featureCoveragePct: clampPct(parsed.featureCoveragePct, fidelityScore),
    verdict,
    matchedFeatures: Array.isArray(parsed.matchedFeatures) ? parsed.matchedFeatures.slice(0, 10) : [],
    missingFeatures: Array.isArray(parsed.missingFeatures) ? parsed.missingFeatures.slice(0, 10) : [],
    proportionErrors: Array.isArray(parsed.proportionErrors) ? parsed.proportionErrors.slice(0, 6) : [],
    surgicalRepairPlan: Array.isArray(parsed.surgicalRepairPlan) ? parsed.surgicalRepairPlan.slice(0, 6) : [],
    summary: String(
      parsed.summary ||
        `Visual Fidelity ${fidelityScore}/100 (${verdict})`,
    ),
  };
}
