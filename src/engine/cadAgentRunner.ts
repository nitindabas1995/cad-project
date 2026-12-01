import {
  ThinkingLevel,
  Type,
  type FunctionDeclaration,
  type GoogleGenAI,
} from '@google/genai';
import {
  CadAgentSession,
  type CadAgentDesignPlan,
} from './cadAgentSession';
import {
  REPLICAD_SANDBOX_API_DOC,
} from './replicadSandbox';
import {
  formatGeminiApiError,
  isAuthError,
  isPrimaryQuotaCooledDown,
  isQuotaError,
  isRetryableGeminiError,
  markPrimaryQuotaExhausted,
  runWithAbortTimeout,
} from './geminiRetry';
import {
  extractGeometricContract,
  type BrepProofReport,
  type GeometricContract,
} from './brepProofVerifier';
import {
  buildBlueprintPlanPromptBlock,
  buildBrepProofFromVisualCritique,
  critiqueRenderedCadVsBlueprint,
  evaluateVisualCriticGate,
  validateTopologyAgainstBlueprintPlan,
  type BlueprintReconstructionPlan,
  type BlueprintVisualFidelityCritique,
} from './blueprintVisionArchitect';
import {
  buildAssemblyGraphPromptBlock,
  buildBrepProofFromPromptVisualCritique,
  critiqueRenderedCadVsPrompt,
  evaluatePromptVisualCriticGate,
  validateTopologyAgainstPromptGraph,
  type HierarchicalAssemblyGraph,
  type PromptVisualFidelityCritique,
} from './hierarchicalCadArchitect';
import {
  buildMechanismMemoryPromptBlock,
  recordVerifiedMechanism,
  retrieveRelevantMechanisms,
} from './mechanismMemory';

export type CadAgentMode = 'PROMPT_TO_CAD' | 'BLUEPRINT_2D_TO_3D' | 'PAPER_PDF' | 'NEURO_SYMBOLIC_VERIFIED';

export interface CadAgentTraceEntry {
  id: string;
  turn: number;
  kind: 'PLAN' | 'STEP' | 'INSPECT' | 'FIT_CHECK' | 'VISUAL_CHECK' | 'ROLLBACK' | 'FINALIZE' | 'NOTE';
  title: string;
  status: 'OK' | 'WARN' | 'ROLLED_BACK';
  detail: string;
  volumeDeltaMm3?: number;
  faceCount?: number;
  bodyCount?: number;
  previewBase64?: string;
  timestampMs: number;
}

export interface CadAgentSummary {
  mode: CadAgentMode;
  modelUsed: string;
  degradedFallback: boolean;
  turns: number;
  stepsCommitted: number;
  rollbacks: number;
  visualChecks: number;
  fitChecks: number;
  durationMs: number;
}

export interface CadAgentImageInput {
  mimeType: string;
  data: string;
  label?: string;
}

export interface RunCadAgentOptions {
  ai: Pick<GoogleGenAI, 'models'>;
  mode: CadAgentMode;
  userPrompt: string;
  fileName?: string;
  referenceImages?: CadAgentImageInput[];
  primaryModel?: string;
  fallbackModel?: string;
  maxTurns?: number;
  maxDurationMs?: number;
  perTurnTimeoutMs?: number;
  contract?: GeometricContract;
  blueprintPlan?: BlueprintReconstructionPlan;
  assemblyGraph?: HierarchicalAssemblyGraph;
  enableVisualCritic?: boolean;
  onTrace?: (entry: CadAgentTraceEntry, allEntries: CadAgentTraceEntry[]) => void;
}

export interface RunCadAgentResult {
  ok: boolean;
  plan: CadAgentDesignPlan;
  script: string;
  params: Record<string, number>;
  trace: CadAgentTraceEntry[];
  summary: CadAgentSummary;
  finalWarnings: string[];
  lastPreviewBase64: string | null;
  brepProof?: BrepProofReport;
  visualFidelity?: BlueprintVisualFidelityCritique;
  promptVisualFidelity?: PromptVisualFidelityCritique;
}

export const CAD_AGENT_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'define_design_plan',
    description:
      'Declare the engineering design plan, material, coordinate convention, live parametric slider variables, expected bodies, and complete feature checklist BEFORE building geometry.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        partNumber: { type: Type.STRING, description: 'Clean engineering part number (e.g. GBX-100-A)' },
        partName: { type: Type.STRING, description: 'Descriptive mechanical part or assembly name' },
        material: { type: Type.STRING, description: 'Engineering material (e.g. Al 6061-T6, PETG-CF, 316L Stainless)' },
        alloyDensityKgM3: { type: Type.NUMBER, description: 'Material density in kg/m³ (e.g. 2710 for Al 6061, 1320 for PETG-CF, 7900 for steel)' },
        geometryClass: { type: Type.STRING, description: 'Short class tag (e.g. MULTI_BODY_ASSEMBLY, HOUSING, GEARBOX, BRACKET, MANIFOLD, ENCLOSURE)' },
        isFluidComponent: { type: Type.BOOLEAN, description: 'True only if internal pressurized fluid flow / CFD cavity is primary function' },
        coordinateConvention: { type: Type.STRING, description: 'Exact axis convention locked across all bodies (e.g. X=length [0..L], Y=width [-W/2..+W/2], Z=height [0..H])' },
        expectedBodies: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Names of all distinct solid bodies to produce',
        },
        arrangeFlatOnBuildPlate: {
          type: Type.BOOLEAN,
          description: 'True if user requested separate bodies laid flat on XY build plate for 3D printing; false to keep assembled 3D positions',
        },
        buildPlateSpacingMm: { type: Type.NUMBER, description: 'Spacing in mm when arrangeFlatOnBuildPlate is true (default 15)' },
        parameters: {
          type: Type.ARRAY,
          description: '4 to 8 key numeric parameters exposed as live parametric sliders in `params.*`',
          items: {
            type: Type.OBJECT,
            properties: {
              key: { type: Type.STRING, description: 'snake_case parameter key used as params.<key>' },
              label: { type: Type.STRING, description: 'Human-readable slider label' },
              nominal: { type: Type.NUMBER, description: 'Nominal positive numeric value' },
              unit: { type: Type.STRING, description: 'Unit: mm | deg | count | um' },
            },
            required: ['key', 'label', 'nominal', 'unit'],
          },
        },
        featureChecklist: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Exhaustive list of geometric features, tolerances, joints, and clearances to implement and verify',
        },
        equationsSolved: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Key engineering calculations verified (slopes, clearances, gear pitch diameters, wall margins)',
        },
      },
      required: ['partName', 'coordinateConvention', 'expectedBodies', 'parameters', 'featureChecklist'],
    },
  },
  {
    name: 'run_cad_step',
    description:
      'Execute ONE focused incremental OpenCASCADE 8.0 Replicad JavaScript step inside the live workspace. Mutate/assign named shapes on `bodies.<key>` (and optional construction references on `scratch.<key>`). Automatically rolls back cleanly if any error or invalid B-Rep occurs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Short engineering title for this feature step (e.g. "Create tapered base hull", "Cut central bearing bore & bolt circle")',
        },
        code: {
          type: Type.STRING,
          description:
            'JavaScript step body using `rc`, `bodies`, `scratch`, and `params`. Do NOT wrap in function build(...). Example: `const L = params.length || 120; bodies.housing = rc.makeBoxAt(0, L, -30, 30, 0, 40);`',
        },
        displayNames: {
          type: Type.OBJECT,
          description: 'Optional map of body keys to clean display names (e.g. { "left_wedge": "Left Wedge" })',
          properties: {
            primary: { type: Type.STRING },
          },
        },
      },
      required: ['title', 'code'],
    },
  },
  {
    name: 'inspect_body',
    description:
      'Inspect live OpenCASCADE B-Rep topology of a named body in `bodies` or `scratch`: exact bounding box, volume, validity, top faces (with surface type, center [x,y,z], outward normal [nx,ny,nz], and area), plus optional cross-section slice bounds or surface Z probe. Use BEFORE placing pockets, bores, louvers, or mating joints!',
    parameters: {
      type: Type.OBJECT,
      properties: {
        bodyKey: { type: Type.STRING, description: 'Key in `bodies` or `scratch` to inspect' },
        sliceAxis: { type: Type.STRING, description: 'Optional axis for cross-section slice: X | Y | Z' },
        sliceAt: { type: Type.NUMBER, description: 'Coordinate in mm along sliceAxis' },
        probeX: { type: Type.NUMBER, description: 'Optional X coordinate (mm) to probe exact surface Z top/bottom' },
        probeY: { type: Type.NUMBER, description: 'Optional Y coordinate (mm) to probe exact surface Z top/bottom' },
      },
      required: ['bodyKey'],
    },
  },
  {
    name: 'check_assembly_fit',
    description:
      'Check pairwise bounding-box clearance gaps and exact OpenCASCADE Boolean interference volume (mm³) across all bodies currently in `bodies`. Use on multi-body assemblies to verify clearances and zero unwanted clash.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        note: { type: Type.STRING, description: 'Optional note describing what interface is being checked' },
      },
    },
  },
  {
    name: 'render_inspection_views',
    description:
      'Render a 6-Panel Verification Sheet (TOP XY, FRONT XZ, ISO A, SIDE YZ, SECTION A-A CUTAWAY, ISO B) of either a single body or the full assembly so you can visually inspect your geometry before finalizing.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        bodyKey: {
          type: Type.STRING,
          description: 'Optional specific body key to inspect in isolation; omit to render all bodies together',
        },
      },
    },
  },
  {
    name: 'rollback_to_step',
    description:
      'Cleanly revert the CAD workspace back to an earlier committed step number (e.g., if visual inspection showed the latest step cut the wrong region or had bad proportions) without losing earlier good work.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        stepNumber: {
          type: Type.INTEGER,
          description: 'Committed step number to keep (0 resets workspace; N-1 undoes the last step)',
        },
        reason: { type: Type.STRING, description: 'Brief engineering reason for rolling back' },
      },
      required: ['stepNumber'],
    },
  },
  {
    name: 'finalize_assembly',
    description:
      'Compile all committed steps into a verified, standalone, live-parametric Replicad `build(rc, params)` script and finish the engineering session. Call ONLY after visual inspection confirms the geometry meets every requirement.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        arrangeFlatOnBuildPlate: {
          type: Type.BOOLEAN,
          description: 'True to arrange multi-body parts flat on Z=0 XY build plate with spacingMm; false to preserve assembled 3D coordinates',
        },
        spacingMm: { type: Type.NUMBER, description: 'Gap between bodies in mm if arrangeFlatOnBuildPlate is true' },
        layoutAxis: { type: Type.STRING, description: 'Build-plate layout axis: X or Y (default Y)' },
        summaryNote: { type: Type.STRING, description: 'Concise engineering sign-off note' },
      },
      required: ['summaryNote'],
    },
  },
];

function buildAgentSystemInstruction(mode: CadAgentMode): string {
  const modeGuidance =
    mode === 'BLUEPRINT_2D_TO_3D'
      ? `MODE: 2D ENGINEERING DRAWING -> 3D B-REP RECONSTRUCTION (CLOSED-LOOP VISUAL CRITIC ENABLED)
- You are given a 2D technical blueprint sheet, high-resolution zoomed view crops, AND a Stage-0 Vision Architect Blueprint Specification listing EVERY mandatory 3D feature and build step.
- NEVER collapse a complex manifold, actuator, gearbox, or housing into a bare flat plate + single pipe! Every mandatory feature (thick prismatic housing block, 4 corner mounting ears with bolt holes, stepped central turret & coaxial internal bores from Section A-A/B-B/C-C, protruding stepped side sleeves, side sensor/fluid counterbored ports, external/internal spur gears, chamfers/fillets) MUST be built incrementally using \`rc.makeBoxAt\`, \`rc.makeSteppedCylinder\`, \`rc.addCornerMountingEars\`, \`rc.cutCounterboredPort\`, \`rc.makeSpurGear\`, \`rc.safeFuse\`, and \`rc.safeCut\`.
- Batch cohesive feature groups into 4 to 5 rich, fast \`run_cad_step\` calls (e.g., Step 1: main thick housing + corner mounting ears; Step 2: central stepped turret/bore + protruding stepped side sleeve; Step 3: side sensor/fluid counterbored ports, bolt circles & recesses; Step 4: internal precision gear/collar/spindle bodies + edge chamfers). Do NOT waste 10+ turns on single tiny holes, and NEVER stop after 2 bare primitives!
- ALWAYS call \`render_inspection_views\` right after Step 4–5, then call \`finalize_assembly\`. An independent Multimodal Visual Critic will compare your 6-panel orthographic + Section A-A render side-by-side against the original uploaded blueprint and REJECT finalization if visual fidelity is below 76/100 or features are missing!`
      : `MODE: COMPLEX PARAMETRIC 3D CAD & ASSEMBLY SYNTHESIS
- Build real, manufacturing-grade mechanical/industrial/aerospace 3D geometry — NEVER substitute crude rectangular blocks for lofted, revolved, curved, or multi-feature parts.
- Break the work into 3 to 7 clean incremental \`run_cad_step\` calls:
  1. First call \`define_design_plan\` to lock axes, parameters (\`params.*\`), expected bodies, and feature checklist.
  2. Build primary base body/hull cleanly in Step 1 (keep an untouched copy in \`scratch.<name>_hull\` if later conformal cuts/louvers/trusses need to probe the original envelope!).
  3. Apply perimeter chamfers/fillets on clean base geometry BEFORE dense cutouts.
  4. Use \`inspect_body\` (faces, normals, slices, surfaceZ) whenever placing features onto curved, sloped, or stepped surfaces so cuts NEVER miss or puncture walls.
  5. Build secondary bodies and verify mating clearances with \`check_assembly_fit\`.
  6. ALWAYS call \`render_inspection_views\` BEFORE \`finalize_assembly\` to inspect all 6 views (including Section A-A cutaway) with your own eyes! If anything looks wrong, use \`rollback_to_step\` or a surgical corrective \`run_cad_step\` and re-verify.`;

  return `You are HelixCAD Principal Autonomous CAD Engineer operating a live, stateful OpenCASCADE 8.0 B-Rep kernel via tool calls.

${modeGuidance}

${REPLICAD_SANDBOX_API_DOC}

ENGINEERING DISCIPLINE RULES:
- Use \`params.<key>\` with safe numeric fallbacks (e.g. \`const L = params.overall_length || 120;\`) in every \`run_cad_step\` so the user's live Stage 2 sliders dynamically regenerate the 3D CAD!
- Keep every \`run_cad_step\` focused, clean, and fast (avoid huge nested boolean loops; use 4–6 stations for lofts and <= 16 ops per step so OCCT runs in < 3 seconds per step).
- NEVER ignore a warning like \`negligible intersection\` or \`FLOATING_FRAGMENT\` — inspect the body bounds/slices and fix the coordinate immediately!
- NEVER finish without calling \`render_inspection_views\` at least once and \`finalize_assembly\` as your final tool call.`;
}

interface ContentTurn {
  role: 'user' | 'model';
  parts: Array<Record<string, unknown>>;
}

async function generateAgentTurn(
  ai: Pick<GoogleGenAI, 'models'>,
  contents: ContentTurn[],
  systemInstruction: string,
  primaryModel: string,
  fallbackModel: string,
  thinkingLevel: ThinkingLevel,
  timeoutMs: number,
  alreadyDegraded: boolean,
): Promise<{
  response: {
    text?: string;
    functionCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>;
    candidates?: Array<{ content?: ContentTurn }>;
  };
  modelUsed: string;
  degraded: boolean;
  quotaHit: boolean;
}> {
  // Generous primary timeout (never abort Gemini 4 Hydrogen while analyzing dense multi-view blueprints!)
  // Skip straight to fallbackModel if primary is already in quota cooldown or degraded.
  const primaryCooledDown =
    primaryModel === 'gemini-4-hydrogen' &&
    fallbackModel !== primaryModel &&
    isPrimaryQuotaCooledDown();
  const modelsToTry: Array<{ model: string; level: ThinkingLevel; degraded: boolean; tMs: number }> =
    alreadyDegraded || primaryCooledDown
      ? [{ model: fallbackModel, level: ThinkingLevel.MINIMAL, degraded: true, tMs: Math.max(timeoutMs, 40_000) }]
      : [
          { model: primaryModel, level: thinkingLevel, degraded: false, tMs: Math.max(timeoutMs, 55_000) },
          { model: fallbackModel, level: ThinkingLevel.MINIMAL, degraded: true, tMs: Math.max(timeoutMs, 40_000) },
        ];

  let lastErr: unknown = null;
  let quotaHit = primaryCooledDown;
  for (let i = 0; i < modelsToTry.length; i++) {
    const attempt = modelsToTry[i];
    if (i > 0) {
      await new Promise((r) => setTimeout(r, 400));
    }
    try {
      const resp = await runWithAbortTimeout(attempt.tMs, (abortSignal) =>
        ai.models.generateContent({
          model: attempt.model,
          contents: contents as never,
          config: {
            systemInstruction,
            tools: [{ functionDeclarations: CAD_AGENT_TOOL_DECLARATIONS }],
            thinkingConfig: { thinkingLevel: attempt.level },
            abortSignal,
          } as never,
        }),
      );
      return {
        response: resp as unknown as {
          text?: string;
          functionCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>;
          candidates?: Array<{ content?: ContentTurn }>;
        },
        modelUsed: attempt.model,
        degraded: attempt.degraded,
        quotaHit,
      };
    } catch (err) {
      lastErr = err;
      if (!attempt.degraded && isQuotaError(err)) {
        quotaHit = true;
        if (attempt.model === 'gemini-4-hydrogen') {
          markPrimaryQuotaExhausted(err);
        }
      }
      if (isAuthError(err) || !isRetryableGeminiError(err)) {
        throw err;
      }
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error('CAD Agent model call failed after retries.');
}

/**
 * Runs the Stateful Multi-Turn Tool-Calling CAD Agent loop against live OpenCASCADE 8.0.
 * Powers BOTH complex Prompt-to-CAD / Paper synthesis AND 2D-to-3D Blueprint reconstruction.
 */
export async function runCadAgent(options: RunCadAgentOptions): Promise<RunCadAgentResult> {
  const startMs = Date.now();
  const primaryModel = options.primaryModel ?? 'gemini-4-hydrogen';
  const fallbackModel = options.fallbackModel ?? 'gemini-3.1-flash-lite';
  const maxTurns = Math.max(4, Math.min(20, options.maxTurns ?? 14));
  const maxDurationMs = Math.max(30_000, options.maxDurationMs ?? 210_000);
  const perTurnTimeoutMs = Math.max(15_000, options.perTurnTimeoutMs ?? 60_000);

  const session = new CadAgentSession();
  const contract = options.contract ?? extractGeometricContract(options.userPrompt);
  const trace: CadAgentTraceEntry[] = [];
  let traceSeq = 0;
  let fitCheckCount = 0;
  let modelUsed = primaryModel;
  let degradedFallback = false;
  let consecutivePrimaryFailures = 0;
  let finalWarnings: string[] = [];
  let finalBrepProof: BrepProofReport | undefined;
  let lastVisualCritique: BlueprintVisualFidelityCritique | undefined;
  let lastPromptVisualCritique: PromptVisualFidelityCritique | undefined;
  let proofRejections = 0;
  let topoRejections = 0;
  let clashRejections = 0;
  let monolithicRejections = 0;
  let warningRejections = 0;
  let visualRepairCycles = 0;
  let visualCheckRequiredNudges = 0;
  let needsDeepThinking = true;
  let finalized = false;
  const requiresSingleBody =
    /\b(single[-\s]?body|monolithic|one[-\s]?piece|single\s+solid|unitary)\b/i.test(
      options.userPrompt,
    );
  const isComplexPromptBuild = Boolean(
    options.assemblyGraph && options.assemblyGraph.complexityTier !== 'SIMPLE_PART',
  );

  const pushTrace = (
    turn: number,
    kind: CadAgentTraceEntry['kind'],
    title: string,
    status: CadAgentTraceEntry['status'],
    detail: string,
    extra?: Partial<CadAgentTraceEntry>,
  ) => {
    const entry: CadAgentTraceEntry = {
      id: `AGT-${++traceSeq}`,
      turn,
      kind,
      title,
      status,
      detail,
      timestampMs: Date.now() - startMs,
      ...extra,
    };
    trace.push(entry);
    options.onTrace?.(entry, trace);
  };

  const systemInstruction = buildAgentSystemInstruction(options.mode);
  const initialUserParts: Array<Record<string, unknown>> = [];

  for (const img of options.referenceImages ?? []) {
    if (img.label) {
      initialUserParts.push({ text: `[REFERENCE IMAGE: ${img.label}]` });
    }
    initialUserParts.push({
      inlineData: { mimeType: img.mimeType, data: img.data },
    });
  }

  const contractBlock =
    contract.summaryLines.length > 0
      ? `\nMATHEMATICAL VERIFICATION CONTRACT (your final OCCT B-Rep will be formally proven against EVERY line below!):\n${contract.summaryLines.map((l) => `- ${l}`).join('\n')}\n`
      : '';

  const blueprintPlanBlock = options.blueprintPlan
    ? buildBlueprintPlanPromptBlock(options.blueprintPlan)
    : '';

  const assemblyGraphBlock = options.assemblyGraph
    ? buildAssemblyGraphPromptBlock(options.assemblyGraph)
    : '';

  // Pillar 6: Recall relevant proven zero-clash mechanisms from Self-Growing Mechanism Memory
  const recalledMechanisms = retrieveRelevantMechanisms(options.userPrompt, 2);
  const mechanismMemoryBlock =
    recalledMechanisms.length > 0
      ? `\n${buildMechanismMemoryPromptBlock(recalledMechanisms)}\n`
      : '';
  if (recalledMechanisms.length > 0) {
    pushTrace(
      0,
      'NOTE',
      `Recalled ${recalledMechanisms.length} verified mechanism(s) from memory`,
      'OK',
      recalledMechanisms.map((m) => `${m.name} (${m.bodyCount}B/${m.faceCount}F, 0.0 mm³ clash)`).join(' · '),
    );
  }

  initialUserParts.push({
    text: `${options.fileName ? `Attached file: ${options.fileName}\n` : ''}ENGINEERING BRIEF:
${options.userPrompt}
${blueprintPlanBlock}${assemblyGraphBlock}${mechanismMemoryBlock}${contractBlock}
Start by calling \`define_design_plan\`, then build the 3D B-Rep incrementally with \`run_cad_step\` (using high-level \`rc\` v3.0 primitives & covering ALL mandatory subsystems/features), inspect topology/fit as needed, visually verify with \`render_inspection_views\`, and conclude with \`finalize_assembly\`.`,
  });

  const contents: ContentTurn[] = [{ role: 'user', parts: initialUserParts }];
  let turnsExecuted = 0;

  try {
    for (let turn = 1; turn <= maxTurns; turn++) {
      if (Date.now() - startMs > maxDurationMs) {
        pushTrace(turn, 'NOTE', 'Wall-clock budget reached', 'WARN', 'Finalizing best verified workspace state.');
        break;
      }

      turnsExecuted = turn;
      // v13.0 Reasoning Budget:
      // - Turn 1 on novel complex Prompt-to-CAD uses HIGH thinking
      // - Complex assembly build & Visual-Critic repair turns sustain MEDIUM thinking (never starved to LOW!)
      // - Simple routine inspection/finalization turns use LOW thinking for speed
      const thinkingLevel =
        turn === 1
          ? options.blueprintPlan
            ? ThinkingLevel.MEDIUM
            : ThinkingLevel.HIGH
          : needsDeepThinking || isComplexPromptBuild
            ? ThinkingLevel.MEDIUM
            : ThinkingLevel.LOW;
      needsDeepThinking = false;

      const turnOut = await generateAgentTurn(
        options.ai,
        contents,
        systemInstruction,
        primaryModel,
        fallbackModel,
        thinkingLevel,
        perTurnTimeoutMs,
        degradedFallback,
      );

      modelUsed = turnOut.modelUsed;
      if (turnOut.degraded) {
        consecutivePrimaryFailures++;
        // Immediately lock fallback on hard 429 quota exhaustion; otherwise require 2 consecutive failures so a single slow vision turn never cripples the build
        if ((turnOut.quotaHit || consecutivePrimaryFailures >= 2) && !degradedFallback) {
          degradedFallback = true;
          pushTrace(
            turn,
            'NOTE',
            'Switched to fallback model',
            'WARN',
            turnOut.quotaHit
              ? `Primary ${primaryModel} daily quota reached; continuing seamlessly on ${fallbackModel}.`
              : `Primary ${primaryModel} unavailable across 2 turns; continuing transparently on ${fallbackModel}.`,
          );
        }
      } else {
        consecutivePrimaryFailures = 0;
      }

      const modelContent = turnOut.response.candidates?.[0]?.content;
      if (modelContent) {
        contents.push(modelContent);
      }

      const calls = turnOut.response.functionCalls ?? [];
      if (calls.length === 0) {
        // Model answered with text without calling a tool — nudge it to build or finalize
        if (finalized) break;
        if (session.committedSteps.length > 0 && session.visualCheckCount === 0) {
          contents.push({
            role: 'user',
            parts: [
              {
                text: 'Call `render_inspection_views` to visually verify your geometry, then call `finalize_assembly`.',
              },
            ],
          });
          continue;
        }
        if (session.committedSteps.length > 0) {
          contents.push({
            role: 'user',
            parts: [{ text: 'Call `finalize_assembly` now to compile and verify the final parametric CAD script.' }],
          });
          continue;
        }
        contents.push({
          role: 'user',
          parts: [
            {
              text: 'Use the CAD tool functions (`define_design_plan` and `run_cad_step`) to build the 3D geometry in OpenCASCADE.',
            },
          ],
        });
        continue;
      }

      const responseParts: Array<Record<string, unknown>> = [];
      const injectedVisualParts: Array<Record<string, unknown>> = [];

      for (const fc of calls) {
        const name = fc.name || '';
        const args = (fc.args ?? {}) as Record<string, unknown>;
        let toolResult: Record<string, unknown> = { ok: false, error: `Unknown tool: ${name}` };

        if (name === 'define_design_plan') {
          const plan = session.defineDesignPlan(args as Partial<CadAgentDesignPlan>);
          toolResult = {
            ok: true,
            plan: {
              partNumber: plan.partNumber,
              partName: plan.partName,
              expectedBodies: plan.expectedBodies,
              paramKeys: plan.parameters.map((p) => `${p.key}=${p.nominal}${p.unit}`),
              checklistCount: plan.featureChecklist.length,
            },
          };
          pushTrace(
            turn,
            'PLAN',
            `Planned ${plan.partName}`,
            'OK',
            `${plan.expectedBodies.length} body target · ${plan.parameters.length} live params · ${plan.featureChecklist.length} checklist items`,
            { bodyCount: plan.expectedBodies.length },
          );
        } else if (name === 'run_cad_step') {
          const title = String(args.title || `Step ${session.committedSteps.length + 1}`);
          const code = String(args.code || '');
          const displayNames =
            args.displayNames && typeof args.displayNames === 'object'
              ? (args.displayNames as Record<string, string>)
              : undefined;
          const res = session.runCadStep(title, code, displayNames);
          toolResult = res as unknown as Record<string, unknown>;

          if (res.ok) {
            const totalDelta = res.bodies.reduce((s, b) => s + b.volumeDeltaMm3, 0);
            const totalFaces = res.bodies.reduce((s, b) => s + b.faceCount, 0);
            const hasWarn = res.warnings.length > 0;
            pushTrace(
              turn,
              'STEP',
              `Step #${res.stepNumber}: ${title}`,
              hasWarn ? 'WARN' : 'OK',
              `${res.bodies.length} ${res.bodies.length === 1 ? 'body' : 'bodies'} · ${totalFaces} faces · ΔV ${totalDelta >= 0 ? '+' : ''}${totalDelta.toFixed(0)} mm³${hasWarn ? ` · ${res.warnings[0].slice(0, 70)}` : ''}`,
              {
                volumeDeltaMm3: Number(totalDelta.toFixed(1)),
                faceCount: totalFaces,
                bodyCount: res.bodies.length,
              },
            );
          } else {
            pushTrace(
              turn,
              'ROLLBACK',
              `Auto-rolled back: ${title}`,
              'ROLLED_BACK',
              String(res.error || 'Step failed validation').slice(0, 140),
            );
          }
        } else if (name === 'inspect_body') {
          const bodyKey = String(args.bodyKey || session.getBodyKeys()[0] || '');
          const sliceAxis =
            args.sliceAxis === 'X' || args.sliceAxis === 'Y' || args.sliceAxis === 'Z'
              ? args.sliceAxis
              : undefined;
          const sliceAt = typeof args.sliceAt === 'number' ? args.sliceAt : undefined;
          const probeXY: [number, number] | undefined =
            typeof args.probeX === 'number' && typeof args.probeY === 'number'
              ? [args.probeX, args.probeY]
              : undefined;
          const insp = session.inspectBody(bodyKey, { sliceAxis, sliceAt, probeXY, maxFaces: 10 });
          toolResult = insp as unknown as Record<string, unknown>;
          pushTrace(
            turn,
            'INSPECT',
            `Inspected ${bodyKey}`,
            insp.found ? 'OK' : 'WARN',
            insp.found && insp.topology
              ? `${insp.topology.bounds.dx}×${insp.topology.bounds.dy}×${insp.topology.bounds.dz} mm · ${insp.topology.faceCount} faces${sliceAxis ? ` · slice ${sliceAxis}=${sliceAt}` : ''}`
              : `Body not found (available: ${insp.availableBodies.join(', ')})`,
            { faceCount: insp.topology?.faceCount },
          );
        } else if (name === 'check_assembly_fit') {
          fitCheckCount++;
          const fit = session.checkAssemblyFit();
          toolResult = fit as unknown as Record<string, unknown>;
          pushTrace(
            turn,
            'FIT_CHECK',
            'Assembly clearance & clash check',
            fit.allClear ? 'OK' : 'WARN',
            fit.allClear
              ? `${fit.bodyCount} bodies verified · 0 mm³ interference`
              : `Detected ${fit.totalInterferenceMm3} mm³ interference across ${fit.pairs.filter((p) => p.status === 'INTERFERENCE').length} pair(s)`,
            { bodyCount: fit.bodyCount },
          );
        } else if (name === 'render_inspection_views') {
          const bodyKey = typeof args.bodyKey === 'string' && args.bodyKey ? args.bodyKey : undefined;
          try {
            const snap = session.renderInspectionViews(bodyKey);
            toolResult = {
              ok: true,
              targetLabel: snap.targetLabel,
              bodyCount: snap.bodyCount,
              boundingBoxMm: snap.boundingBoxMm,
              faceCount: snap.faceCount,
              volumeCm3: snap.volumeCm3,
              note: 'The 6-panel orthographic + Section A-A verification PNG is attached right below. Inspect all 6 views critically against every checklist item.',
            };
            injectedVisualParts.push(
              {
                text: `[6-VIEW + SECTION A-A CHECKPOINT: ${snap.targetLabel} | ${snap.boundingBoxMm.join('×')} mm | ${snap.faceCount} faces | ${snap.volumeCm3} cm³]`,
              },
              {
                inlineData: { mimeType: 'image/png', data: snap.base64 },
              },
            );
            pushTrace(
              turn,
              'VISUAL_CHECK',
              `6-View Visual Inspection (${snap.targetLabel})`,
              'OK',
              `${snap.boundingBoxMm.join('×')} mm · ${snap.faceCount} faces · ${snap.volumeCm3} cm³`,
              {
                faceCount: snap.faceCount,
                bodyCount: snap.bodyCount,
                previewBase64: snap.base64,
              },
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Render failed';
            toolResult = { ok: false, error: msg };
            pushTrace(turn, 'VISUAL_CHECK', 'Render skipped', 'WARN', msg);
          }
        } else if (name === 'rollback_to_step') {
          const targetStep = Number(args.stepNumber ?? Math.max(0, session.committedSteps.length - 1));
          const reason = String(args.reason || 'Reverting step for refinement');
          const rb = session.rollbackToStep(targetStep);
          toolResult = rb as unknown as Record<string, unknown>;
          pushTrace(
            turn,
            'ROLLBACK',
            `Rolled back to Step #${rb.currentStepCount}`,
            'ROLLED_BACK',
            reason.slice(0, 120),
          );
        } else if (name === 'finalize_assembly') {
          // GATE 1: Mandatory 6-View Visual Inspection before finalizing blueprints OR complex prompt assemblies
          if (
            (options.mode === 'BLUEPRINT_2D_TO_3D' || isComplexPromptBuild) &&
            session.visualCheckCount === 0 &&
            visualCheckRequiredNudges < 1 &&
            turn < maxTurns - 1
          ) {
            visualCheckRequiredNudges++;
            needsDeepThinking = true;
            toolResult = {
              ok: false,
              visualInspectionRequired: true,
              instruction:
                'FINALIZATION BLOCKED: You have not called `render_inspection_views` yet! Call `render_inspection_views` now to inspect your 6-panel orthographic + Section A-A render before CADSmith Visual Judge auditing and finalization.',
            };
            pushTrace(
              turn,
              'FINALIZE',
              'Blocked finalize — 6-view visual render required',
              'WARN',
              'Requiring live 6-panel + Section A-A render before Visual Critic audit.',
            );
          } else {
            const fin = session.finalizeAssembly({
              arrangeFlatOnBuildPlate:
                typeof args.arrangeFlatOnBuildPlate === 'boolean'
                  ? args.arrangeFlatOnBuildPlate
                  : undefined,
              spacingMm: typeof args.spacingMm === 'number' ? args.spacingMm : undefined,
              layoutAxis: args.layoutAxis === 'X' ? 'X' : 'Y',
              contract: contract.summaryLines.length > 0 ? contract : undefined,
            });
            finalWarnings = fin.warnings;
            if (fin.brepProof) finalBrepProof = fin.brepProof;

            // Measure active bounding box for topological & visual fidelity gates
            let combinedBbox: [number, number, number] = [0, 0, 0];
            try {
              const firstKey = session.getBodyKeys()[0];
              if (firstKey) {
                const insp = session.inspectBody(firstKey, { maxFaces: 1 });
                if (insp.found && insp.topology) {
                  combinedBbox = [
                    insp.topology.bounds.dx,
                    insp.topology.bounds.dy,
                    insp.topology.bounds.dz,
                  ];
                }
              }
            } catch {
              // ignore
            }

            // GATE 2: Deterministic Anti-Crude Topological Complexity Gate (Blueprint OR Hierarchical Prompt Graph!)
            const topoGate =
              fin.ok && options.blueprintPlan
                ? validateTopologyAgainstBlueprintPlan(options.blueprintPlan, {
                    faceCount: fin.faceCount,
                    stepCount: session.committedSteps.length,
                    bodyCount: fin.bodyCount,
                    boundingBoxMm: combinedBbox,
                  })
                : fin.ok && options.assemblyGraph && isComplexPromptBuild
                  ? validateTopologyAgainstPromptGraph(options.assemblyGraph, {
                      faceCount: fin.faceCount,
                      bodyCount: fin.bodyCount,
                      stepCount: session.committedSteps.length,
                    })
                  : { passed: true, reasons: [] };

            const proofFailed = Boolean(fin.brepProof && !fin.brepProof.passed);
            const hasMultiBodyClash = fin.bodyCount > 1 && fin.pairwiseInterferenceMm3 > 0.5;
            const floatingFuseWarnings = fin.warnings.filter((w) => /FLOATING_FUSE|FLOATING_FRAGMENT/i.test(w));
            const missedCutWarnings = fin.warnings.filter((w) => /negligible intersection/i.test(w));
            const violatedMonolithic = requiresSingleBody && fin.bodyCount > 1;
            const hasCriticalKernelWarnings =
              floatingFuseWarnings.length > 0 || missedCutWarnings.length >= 2;

            if (fin.ok && violatedMonolithic && monolithicRejections < 2 && turn < maxTurns - 1) {
              monolithicRejections++;
              needsDeepThinking = true;
              toolResult = {
                ok: false,
                monolithicGateRejected: true,
                bodyCount: fin.bodyCount,
                instruction: `MONOLITHIC SINGLE-BODY GATE REJECTED FINALIZATION! The prompt explicitly requires a SINGLE-BODY / MONOLITHIC watertight solid, but workspace currently has ${fin.bodyCount} separate bodies. Run a corrective \`run_cad_step\` that merges all parts into ONE single solid using \`bodies.monolithic = rc.fuseMonolithic([...allParts], 'monolithic_body')\` and removes the extra separate keys from \`bodies\` (delete bodies.<oldKey>), then call \`render_inspection_views\` and \`finalize_assembly\` again.`,
              };
              pushTrace(
                turn,
                'FINALIZE',
                `Monolithic Gate rejected (${fin.bodyCount} bodies vs 1 required)`,
                'WARN',
                'Requiring single-body contact-graph fusion via rc.fuseMonolithic.',
                { bodyCount: fin.bodyCount, faceCount: fin.faceCount },
              );
            } else if (
              fin.ok &&
              hasCriticalKernelWarnings &&
              warningRejections < 1 &&
              turn < maxTurns - 1
            ) {
              warningRejections++;
              needsDeepThinking = true;
              const sampleWarns = [...floatingFuseWarnings, ...missedCutWarnings].slice(0, 6);
              toolResult = {
                ok: false,
                kernelWarningGateRejected: true,
                floatingFuseCount: floatingFuseWarnings.length,
                missedCutCount: missedCutWarnings.length,
                warnings: sampleWarns,
                instruction: `OPENCASCADE KERNEL WARNING GATE REJECTED FINALIZATION! Detected ${floatingFuseWarnings.length} FLOATING_FUSE rejection(s) and ${missedCutWarnings.length} missed safeCut(s): ${sampleWarns.join(' | ')}. Fix BOTH root causes in a corrective step: (1) NEVER safeFuse disconnected polar-array items (like flexure blades/spokes) to each other before attaching to the frame — pass [frame, platform, ...blades] into rc.fuseMonolithic(...)! (2) For polygonal frames/corner holes, compute exact wall-band radii via rc.polygonGeometry(acrossFlatsMm, sides, { wallThicknessMm }) so holes never fall in empty air!`,
              };
              pushTrace(
                turn,
                'FINALIZE',
                `Kernel Warning Gate rejected (${floatingFuseWarnings.length} floating · ${missedCutWarnings.length} missed cuts)`,
                'WARN',
                sampleWarns[0]?.slice(0, 140) || 'Rejected boolean ops must be repaired before finalization',
                { bodyCount: fin.bodyCount, faceCount: fin.faceCount },
              );
            } else if (fin.ok && hasMultiBodyClash && clashRejections < 1 && turn < maxTurns - 1) {
              clashRejections++;
              needsDeepThinking = true;
              const clashWarnings = fin.warnings.filter((w) => /INTERFERENCE/i.test(w));
              toolResult = {
                ok: false,
                clashGateRejected: true,
                pairwiseInterferenceMm3: fin.pairwiseInterferenceMm3,
                clashWarnings,
                instruction: `MULTI-BODY CLASH GATE REJECTED FINALIZATION! Bodies intersect by ${fin.pairwiseInterferenceMm3} mm³ (${clashWarnings.join('; ') || 'overlapping volumes'}). If these parts should be one unified body, merge them with \`rc.fuseMonolithic([...])\`; otherwise run a corrective \`run_cad_step\` calling \`housing = rc.autoClearInterference(housing, internalBody, 0.3, 'clearance_cavity')\` so pairwise interference drops to 0.0 mm³, then call \`finalize_assembly\` again.`,
              };
              pushTrace(
                turn,
                'FINALIZE',
                `Multi-Body Clash Gate rejected (${fin.pairwiseInterferenceMm3.toFixed(1)} mm³)`,
                'WARN',
                clashWarnings[0]?.slice(0, 140) || 'Requiring clearance pocket before finalization',
                { bodyCount: fin.bodyCount, faceCount: fin.faceCount },
              );
            } else if (fin.ok && !topoGate.passed && topoRejections < 2 && turn < maxTurns - 1) {
              topoRejections++;
              needsDeepThinking = true;
              const missingHint = options.blueprintPlan
                ? options.blueprintPlan.mandatoryFeatures
                    .map((f) => `${f.name} (${f.approxDimensionsMm})`)
                    .join('; ')
                : options.assemblyGraph
                  ? options.assemblyGraph.subsystems
                      .map((s) => `${s.displayName}: ${s.keyFeatures.slice(0, 2).join(', ')}`)
                      .join('; ')
                  : '';
              toolResult = {
                ok: false,
                antiCrudeGateRejected: true,
                faceCount: fin.faceCount,
                bodyCount: fin.bodyCount,
                stepsCommitted: session.committedSteps.length,
                reasons: topoGate.reasons,
                mandatoryFeaturesChecklist: missingHint,
                instruction:
                  'ANTI-CRUDE TOPOLOGICAL GATE REJECTED FINALIZATION! Your B-Rep is too primitive compared to the design plan. Add the missing subsystems and high-detail features using `run_cad_step` with `rc` v3.0 primitives (`rc.makeImpellerWheel`, `rc.makeSpiralVolute`, `rc.makeHelixSpring`, `rc.makeCurvedPipe`, `rc.makeHelicalGear`, `rc.makeBallBearing`, `rc.makeFlangeRing`, `rc.makeCoolingFinArray`, `rc.makeSocketBolt`, `rc.mateToPort`), then call `render_inspection_views` and `finalize_assembly` again.',
              };
              pushTrace(
                turn,
                'FINALIZE',
                `Anti-Crude Gate rejected (${fin.faceCount} faces · ${fin.bodyCount} bodies)`,
                'WARN',
                topoGate.reasons[0]?.slice(0, 140) || 'Under-detailed geometry',
                { bodyCount: fin.bodyCount, faceCount: fin.faceCount },
              );
            } else if (fin.ok && proofFailed && proofRejections < 2 && turn < maxTurns - 1) {
              // Formal B-Rep Proof Gate (text prompt mathematical contract)
              proofRejections++;
              needsDeepThinking = true;
              toolResult = {
                ok: false,
                proofPassed: false,
                proofScore: fin.brepProof!.score,
                counterexamples: fin.brepProof!.counterexamples,
                detected: fin.brepProof!.detected,
                instruction:
                  'B-Rep Proof Gate REJECTED finalization because your OCCT geometry violated the mathematical specification above. Use `rollback_to_step` or a corrective `run_cad_step` to fix EVERY counterexample, then call `render_inspection_views` and `finalize_assembly` again.',
              };
              pushTrace(
                turn,
                'FINALIZE',
                `B-Rep Proof Gate rejected (${fin.brepProof!.score}%)`,
                'WARN',
                fin.brepProof!.counterexamples[0]?.slice(0, 140) || 'Geometric requirement mismatch',
                { bodyCount: fin.bodyCount, faceCount: fin.faceCount },
              );
            } else {
              // GATE 3: Independent Multimodal Visual Judge (Blueprint mode OR CADSmith Prompt-to-CAD mode!)
              let visualRejected = false;
              if (
                fin.ok &&
                options.mode === 'BLUEPRINT_2D_TO_3D' &&
                options.enableVisualCritic !== false &&
                options.blueprintPlan &&
                options.referenceImages &&
                options.referenceImages.length > 0 &&
                Date.now() - startMs < maxDurationMs - 20_000
              ) {
                try {
                  let renderB64 = session.lastRenderedBase64;
                  if (!renderB64) {
                    const freshSnap = session.renderInspectionViews();
                    renderB64 = freshSnap.base64;
                  }
                  const critique = await critiqueRenderedCadVsBlueprint(
                    options.ai,
                    options.referenceImages,
                    renderB64,
                    options.blueprintPlan,
                    {
                      faceCount: fin.faceCount,
                      stepCount: session.committedSteps.length,
                      bodyCount: fin.bodyCount,
                      boundingBoxMm: combinedBbox,
                    },
                    degradedFallback ? fallbackModel : primaryModel,
                    fallbackModel,
                  );
                  lastVisualCritique = critique;
                  if (!fin.brepProof) {
                    finalBrepProof = buildBrepProofFromVisualCritique(critique, {
                      faceCount: fin.faceCount,
                      volumeCm3: fin.volumeCm3,
                      boundingBoxMm: combinedBbox,
                    });
                  }
                  const gate = evaluateVisualCriticGate(critique, visualRepairCycles, 2);
                  pushTrace(
                    turn,
                    'VISUAL_CHECK',
                    `Visual Fidelity Critic: ${critique.fidelityScore}/100 (${critique.verdict})`,
                    critique.fidelityScore >= 76 ? 'OK' : 'WARN',
                    `Silhouette ${critique.silhouetteMatch}% · Sections ${critique.internalSectionMatch}% · Features ${critique.featureCoveragePct}%${critique.missingFeatures.length > 0 ? ` · Missing: ${critique.missingFeatures.slice(0, 2).join(', ')}` : ''}`,
                    {
                      bodyCount: fin.bodyCount,
                      faceCount: fin.faceCount,
                      previewBase64: renderB64,
                    },
                  );

                  if (gate.shouldRepair && turn < maxTurns - 1) {
                    visualRepairCycles++;
                    visualRejected = true;
                    needsDeepThinking = true;
                    toolResult = {
                      ok: false,
                      visualCriticRejected: true,
                      fidelityScore: critique.fidelityScore,
                      silhouetteMatch: critique.silhouetteMatch,
                      internalSectionMatch: critique.internalSectionMatch,
                      missingFeatures: critique.missingFeatures,
                      proportionErrors: critique.proportionErrors,
                      surgicalRepairPlan: critique.surgicalRepairPlan,
                      instruction: gate.feedbackPrompt,
                    };
                  }
                } catch (criticErr) {
                  pushTrace(
                    turn,
                    'NOTE',
                    'Visual Critic audit skipped',
                    'WARN',
                    formatGeminiApiError(criticErr, 'Visual Critic temporarily unavailable').slice(0, 140),
                  );
                }
              } else if (
                fin.ok &&
                options.mode !== 'BLUEPRINT_2D_TO_3D' &&
                isComplexPromptBuild &&
                options.assemblyGraph &&
                options.enableVisualCritic !== false &&
                Date.now() - startMs < maxDurationMs - 22_000
              ) {
                // CADSmith Multimodal Visual Judge for complex Prompt-to-CAD assemblies!
                try {
                  let renderB64 = session.lastRenderedBase64;
                  if (!renderB64) {
                    const freshSnap = session.renderInspectionViews();
                    renderB64 = freshSnap.base64;
                  }
                  const critique = await critiqueRenderedCadVsPrompt(
                    options.ai,
                    renderB64,
                    options.userPrompt,
                    options.assemblyGraph,
                    {
                      faceCount: fin.faceCount,
                      bodyCount: fin.bodyCount,
                      stepCount: session.committedSteps.length,
                      boundingBoxMm: combinedBbox,
                    },
                    degradedFallback ? fallbackModel : primaryModel,
                    fallbackModel,
                  );
                  lastPromptVisualCritique = critique;
                  if (!fin.brepProof) {
                    finalBrepProof = buildBrepProofFromPromptVisualCritique(critique, {
                      faceCount: fin.faceCount,
                      bodyCount: fin.bodyCount,
                      volumeCm3: fin.volumeCm3,
                      boundingBoxMm: combinedBbox,
                    });
                  }
                  const gate = evaluatePromptVisualCriticGate(critique, visualRepairCycles, 2);
                  pushTrace(
                    turn,
                    'VISUAL_CHECK',
                    `CADSmith Visual Judge: ${critique.overallScore}/100 (${critique.verdict})`,
                    critique.overallScore >= 74 ? 'OK' : 'WARN',
                    `Detail ${critique.mechanicalDetailScore}% · Silhouette ${critique.silhouetteMatch}% · Coherence ${critique.assemblyCoherenceScore}%${critique.missingFeatures.length > 0 ? ` · Missing: ${critique.missingFeatures.slice(0, 2).join(', ')}` : ''}`,
                    {
                      bodyCount: fin.bodyCount,
                      faceCount: fin.faceCount,
                      previewBase64: renderB64,
                    },
                  );

                  if (gate.shouldRepair && turn < maxTurns - 1) {
                    visualRepairCycles++;
                    visualRejected = true;
                    needsDeepThinking = true;
                    toolResult = {
                      ok: false,
                      cadSmithVisualCriticRejected: true,
                      overallScore: critique.overallScore,
                      mechanicalDetailScore: critique.mechanicalDetailScore,
                      silhouetteMatch: critique.silhouetteMatch,
                      assemblyCoherenceScore: critique.assemblyCoherenceScore,
                      missingFeatures: critique.missingFeatures,
                      surgicalRepairPlan: critique.surgicalRepairPlan,
                      instruction: gate.feedbackPrompt,
                    };
                  }
                } catch (criticErr) {
                  pushTrace(
                    turn,
                    'NOTE',
                    'CADSmith Visual Judge skipped',
                    'WARN',
                    formatGeminiApiError(criticErr, 'Visual Judge temporarily unavailable').slice(0, 140),
                  );
                }
              }

              if (!visualRejected) {
                toolResult = {
                  ok: fin.ok,
                  bodyCount: fin.bodyCount,
                  faceCount: fin.faceCount,
                  volumeCm3: fin.volumeCm3,
                  pairwiseInterferenceMm3: fin.pairwiseInterferenceMm3,
                  warnings: fin.warnings.slice(0, 6),
                  ...(fin.brepProof ? { proofPassed: fin.brepProof.passed, proofScore: fin.brepProof.score } : {}),
                  ...(lastVisualCritique ? { visualFidelityScore: lastVisualCritique.fidelityScore } : {}),
                  ...(lastPromptVisualCritique ? { cadSmithVisualScore: lastPromptVisualCritique.overallScore } : {}),
                  ...(fin.error ? { error: fin.error } : {}),
                };
                if (fin.ok) {
                  finalized = true;
                  pushTrace(
                    turn,
                    'FINALIZE',
                    lastVisualCritique
                      ? `Finalized · Visual Fidelity ${lastVisualCritique.fidelityScore}/100`
                      : lastPromptVisualCritique
                        ? `Finalized · CADSmith Visual Judge ${lastPromptVisualCritique.overallScore}/100`
                        : fin.brepProof?.passed
                          ? `Finalized & Proven (${fin.brepProof.passedCount}/${fin.brepProof.totalCount} checks)`
                          : 'Finalized verified parametric B-Rep',
                    fin.warnings.length > 0 || proofFailed ? 'WARN' : 'OK',
                    `${fin.bodyCount} ${fin.bodyCount === 1 ? 'body' : 'bodies'} · ${fin.faceCount} faces · ${fin.volumeCm3} cm³ · clash ${fin.pairwiseInterferenceMm3} mm³`,
                    { bodyCount: fin.bodyCount, faceCount: fin.faceCount },
                  );
                } else {
                  pushTrace(turn, 'FINALIZE', 'Finalize check failed', 'WARN', fin.error || 'Verification failed');
                }
              }
            }
          }
        }

        responseParts.push({
          functionResponse: {
            ...(fc.id ? { id: fc.id } : {}),
            name,
            response: toolResult,
          },
        });
      }

      contents.push({
        role: 'user',
        parts: [...responseParts, ...injectedVisualParts],
      });

      if (finalized) {
        break;
      }
    }

    // Safety net: if agent built valid committed steps but reached turn/time budget before calling finalize_assembly
    let script = session.getFinalizedScript() ?? '';
    if (!script && session.committedSteps.length > 0) {
      const fin = session.finalizeAssembly({
        contract: contract.summaryLines.length > 0 ? contract : undefined,
      });
      if (fin.ok) {
        script = fin.script;
        finalWarnings = fin.warnings;
        if (fin.brepProof) finalBrepProof = fin.brepProof;
        pushTrace(
          turnsExecuted,
          'FINALIZE',
          'Auto-finalized committed workspace',
          'OK',
          `${fin.bodyCount} ${fin.bodyCount === 1 ? 'body' : 'bodies'} · ${fin.faceCount} faces · ${fin.volumeCm3} cm³`,
          { bodyCount: fin.bodyCount, faceCount: fin.faceCount },
        );
      }
    }

    const plan: CadAgentDesignPlan =
      session.plan ??
      session.defineDesignPlan({
        partName: options.userPrompt.slice(0, 64) || 'Synthesized OpenCASCADE Assembly',
      });

    // Pillar 6: Auto-learn into Verified Mechanism Memory if strict quality gate passes
    if (script && session.committedSteps.length > 0) {
      try {
        const fit = session.checkAssemblyFit();
        const bodyKeys = session.getBodyKeys();
        const bodyCount = bodyKeys.length;
        let faceCount = 0;
        let maxSpan: [number, number, number] = [100, 100, 100];
        let allValid = bodyCount > 0;
        for (const key of bodyKeys) {
          const insp = session.inspectBody(key, { maxFaces: 1 });
          if (insp.found && insp.topology) {
            faceCount += insp.topology.faceCount;
            if (!insp.topology.isValid) allValid = false;
            maxSpan = [
              Math.max(maxSpan[0], insp.topology.bounds.dx),
              Math.max(maxSpan[1], insp.topology.bounds.dy),
              Math.max(maxSpan[2], insp.topology.bounds.dz),
            ];
          }
        }
        const visualScore =
          lastPromptVisualCritique?.overallScore ??
          lastVisualCritique?.fidelityScore ??
          finalBrepProof?.score ??
          0;
        if (allValid && faceCount >= 24 && visualScore >= 74) {
          const learned = recordVerifiedMechanism({
            name: plan.partName,
            summary: options.userPrompt.slice(0, 220),
            replicadScript: script,
            defaultParams: { ...session.params },
            bodyCount,
            faceCount,
            boundingBoxMm: maxSpan,
            isValid: allValid,
            clashMm3: fit.totalInterferenceMm3,
            visualScore,
            source: 'AUTO_LEARNED',
          });
          if (learned.recorded) {
            pushTrace(
              turnsExecuted,
              'NOTE',
              'Promoted to Verified Mechanism Memory',
              'OK',
              learned.reason,
            );
          }
        }
      } catch {
        // Non-fatal auto-learning safeguard
      }
    }

    return {
      ok: Boolean(script),
      plan,
      script,
      params: { ...session.params },
      trace,
      summary: {
        mode: options.mode,
        modelUsed,
        degradedFallback,
        turns: turnsExecuted,
        stepsCommitted: session.committedSteps.length,
        rollbacks: session.rollbackCount,
        visualChecks: session.visualCheckCount,
        fitChecks: fitCheckCount,
        durationMs: Date.now() - startMs,
      },
      finalWarnings,
      lastPreviewBase64: session.lastRenderedBase64,
      brepProof: finalBrepProof,
      ...(lastVisualCritique ? { visualFidelity: lastVisualCritique } : {}),
      ...(lastPromptVisualCritique ? { promptVisualFidelity: lastPromptVisualCritique } : {}),
    };
  } finally {
    session.dispose();
  }
}
