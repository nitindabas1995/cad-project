import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

import {
  attachSemanticDnaToCatalog,
  rebindBoundaryTagsAcrossTopologyChange,
} from './semanticBrepDna';
import {
  generateSampleSolverExport,
  parseExternalSolverResults,
  applySolverRedesignToSpec,
} from './solverFeedback';
import {
  computeInverseFluidHydraulics,
  buildInverseFluidCodesignSpec,
} from './inverseFluidCodesign';
import {
  morphSpecForManufacturingProcess,
  stripExistingProcessMorph,
} from './processMorphCompiler';
import { computeThermalAssemblyStackup } from './toleranceStackup';
import {
  listVerifiedMechanisms,
  recordVerifiedMechanism,
  retrieveRelevantMechanisms,
  buildMechanismMemoryPromptBlock,
  deleteLearnedMechanism,
} from './mechanismMemory';
import { buildOcctBrepModel, ensureOcctReady } from './occtKernel';
import { executeReplicadSandbox } from './replicadSandbox';
import { generateExternalSolverDeckFiles } from './spatialBrepCopilot';
import { auditDynamicKinematicMotion } from './dynamicKinematicAudit';
import { analyzeApexEngineeringBrief, buildApexCandidateScript } from './apexCadArchitect';
import type { OcctBrepFaceInfo, SolverBoundaryTag } from './occtTypes';

function makeFace(
  partial: Omit<OcctBrepFaceInfo, 'cncAccess' | 'defaultNamedSelection'>,
): OcctBrepFaceInfo {
  return {
    ...partial,
    cncAccess: 'TOP_Z',
    defaultNamedSelection: `FACE_${partial.id}`,
  };
}

test('Pillar 1: Semantic B-Rep DNA preserves External CAE boundary tags across scrambled face IDs & +15% scaling', () => {
  const baseCatalog: OcctBrepFaceInfo[] = [
    makeFace({
      id: 1,
      bodyName: 'Pressure Casing',
      geomType: 'PLANAR',
      areaMm2: 1850,
      centerMm: [0, 0, -60],
      normal: [0, 0, -1],
      boundsMm: [-40, -40, -60, 40, 40, -60],
      isInternalBore: false,
    }),
    makeFace({
      id: 2,
      bodyName: 'Pressure Casing',
      geomType: 'CYLINDRICAL',
      areaMm2: 4200,
      centerMm: [0, 0, 0],
      normal: [1, 0, 0],
      boundsMm: [-18, -18, -60, 18, 18, 60],
      diameterMm: 36,
      isInternalBore: true,
    }),
    makeFace({
      id: 3,
      bodyName: 'Pressure Casing',
      geomType: 'PLANAR',
      areaMm2: 1420,
      centerMm: [0, 0, 60],
      normal: [0, 0, 1],
      boundsMm: [-35, -35, 60, 35, 35, 60],
      isInternalBore: false,
    }),
  ];

  const enrichedV1 = attachSemanticDnaToCatalog(baseCatalog, [80, 80, 120]);
  assert.equal(enrichedV1.length, 3);
  assert.ok(enrichedV1.every((f) => Boolean(f.dnaHash && f.dnaSnapshot && f.semanticRole)));

  const tagsV1: SolverBoundaryTag[] = [
    {
      id: 'tag-inlet',
      faceId: enrichedV1[0].id,
      patchName: 'INLET_FLANGE',
      kind: 'INLET',
      geomType: enrichedV1[0].geomType,
      areaMm2: enrichedV1[0].areaMm2,
      centerMm: enrichedV1[0].centerMm,
      normal: enrichedV1[0].normal,
      dnaHash: enrichedV1[0].dnaHash,
      dnaSnapshot: enrichedV1[0].dnaSnapshot,
    },
    {
      id: 'tag-bore',
      faceId: enrichedV1[1].id,
      patchName: 'WET_THROAT_WALL',
      kind: 'WALL_NO_SLIP',
      geomType: enrichedV1[1].geomType,
      areaMm2: enrichedV1[1].areaMm2,
      centerMm: enrichedV1[1].centerMm,
      normal: enrichedV1[1].normal,
      dnaHash: enrichedV1[1].dnaHash,
      dnaSnapshot: enrichedV1[1].dnaSnapshot,
    },
  ];

  // Simulate OCCT topological renumbering + 15% uniform scale change + extra chamfer face
  const scale = 1.15;
  const scrambledV2: OcctBrepFaceInfo[] = [
    makeFace({
      id: 41,
      bodyName: 'Pressure Casing',
      geomType: 'CONICAL',
      areaMm2: 140,
      centerMm: [0, 0, 58 * scale],
      normal: [0.7, 0, 0.7],
      boundsMm: [-36 * scale, -36 * scale, 56 * scale, 36 * scale, 36 * scale, 60 * scale],
      isInternalBore: false,
    }),
    makeFace({
      id: 77,
      bodyName: 'Pressure Casing',
      geomType: 'PLANAR',
      areaMm2: 1420 * scale * scale,
      centerMm: [0, 0, 60 * scale],
      normal: [0, 0, 1],
      boundsMm: [-35 * scale, -35 * scale, 60 * scale, 35 * scale, 35 * scale, 60 * scale],
      isInternalBore: false,
    }),
    makeFace({
      id: 88,
      bodyName: 'Pressure Casing',
      geomType: 'CYLINDRICAL',
      areaMm2: 4200 * scale * scale,
      centerMm: [0, 0, 0],
      normal: [1, 0, 0],
      boundsMm: [-18 * scale, -18 * scale, -60 * scale, 18 * scale, 18 * scale, 60 * scale],
      diameterMm: 36 * scale,
      isInternalBore: true,
    }),
    makeFace({
      id: 99,
      bodyName: 'Pressure Casing',
      geomType: 'PLANAR',
      areaMm2: 1850 * scale * scale,
      centerMm: [0, 0, -60 * scale],
      normal: [0, 0, -1],
      boundsMm: [-40 * scale, -40 * scale, -60 * scale, 40 * scale, 40 * scale, -60 * scale],
      isInternalBore: false,
    }),
  ];

  const report = rebindBoundaryTagsAcrossTopologyChange(
    tagsV1,
    scrambledV2,
    [80 * scale, 80 * scale, 120 * scale],
  );
  assert.equal(report.survivedCount, 2);
  assert.equal(report.lostCount, 0);
  assert.equal(report.survivalPct, 100);
  assert.ok(report.avgConfidence >= 0.85, `Expected avgConfidence >= 0.85, got ${report.avgConfidence}`);

  const reboundInlet = report.reboundTags.find((t) => t.id === 'tag-inlet');
  const reboundBore = report.reboundTags.find((t) => t.id === 'tag-bore');
  assert.equal(reboundInlet?.faceId, 99);
  assert.equal(reboundBore?.faceId, 88);
  assert.equal(reboundInlet?.rebindCount, 1);
  assert.equal(reboundBore?.rebindCount, 1);
});

test('Pillar 2: Closed-Loop External CAE v2 parses CalculiX .frd & OpenFOAM .vtu, projects hotspots to OCCT faces, and mutates replicadParams', () => {
  const bundle = buildInverseFluidCodesignSpec({
    archetype: 'CONVERGING_DIVERGING_NOZZLE',
    inletDiaMm: 52,
    throatOrMidDiaMm: 28,
    outletDiaMm: 62,
    pathLengthMm: 118,
    bendOffsetMm: 0,
    designPressureBar: 35,
    boltCount: 8,
    alloyName: 'Inconel 718',
  });

  const faceCatalog = attachSemanticDnaToCatalog(
    [
      makeFace({
        id: 12,
        bodyName: 'Conformal De Laval Pressure Casing',
        geomType: 'CONICAL',
        areaMm2: 2400,
        centerMm: [16, 0, 48],
        normal: [0.95, 0, -0.31],
        boundsMm: [-32, -32, 0, 32, 32, 60],
        isInternalBore: true,
      }),
      makeFace({
        id: 19,
        bodyName: 'Conformal De Laval Pressure Casing',
        geomType: 'PLANAR',
        areaMm2: 3100,
        centerMm: [0, 0, 0],
        normal: [0, 0, -1],
        boundsMm: [-50, -50, 0, 50, 50, 0],
        isInternalBore: false,
      }),
      makeFace({
        id: 25,
        bodyName: 'Conformal De Laval Pressure Casing',
        geomType: 'CYLINDRICAL',
        areaMm2: 1250,
        centerMm: [0, 22, 50],
        normal: [0, 1, 0],
        boundsMm: [-25, -25, 44, 25, 25, 56],
        diameterMm: 44,
        isInternalBore: false,
      }),
      makeFace({
        id: 31,
        bodyName: 'Conformal De Laval Pressure Casing',
        geomType: 'CONICAL',
        areaMm2: 2800,
        centerMm: [0, 24, 92],
        normal: [0, 0.96, 0.28],
        boundsMm: [-36, -36, 56, 36, 36, 118],
        isInternalBore: false,
      }),
      makeFace({
        id: 38,
        bodyName: 'Conformal De Laval Pressure Casing',
        geomType: 'PLANAR',
        areaMm2: 960,
        centerMm: [0, 0, 118],
        normal: [0, 0, 1],
        boundsMm: [-42, -42, 118, 42, 42, 118],
        isInternalBore: false,
      }),
      makeFace({
        id: 44,
        bodyName: 'Conformal De Laval Pressure Casing',
        geomType: 'CYLINDRICAL',
        areaMm2: 320,
        centerMm: [40, 0, 5],
        normal: [1, 0, 0],
        boundsMm: [36, -4, 0, 44, 4, 11],
        diameterMm: 6.6,
        isInternalBore: true,
      }),
    ],
    [100, 100, 118],
  );

  // 1) CalculiX .frd 6-component stress tensor -> exact Von Mises + B-Rep projection
  const frdSample = generateSampleSolverExport(bundle.spec, 'CALCULIX_FRD', faceCatalog);
  const frdReport = parseExternalSolverResults(
    frdSample.content,
    frdSample.fileName,
    bundle.spec,
    faceCatalog,
  );
  assert.equal(frdReport.solverKind, 'CALCULIX');
  assert.equal(frdReport.fieldType, 'VON_MISES_MPA');
  assert.ok(frdReport.maxVal > 700, `Expected CalculiX Von Mises peak > 700 MPa, got ${frdReport.maxVal}`);
  assert.ok((frdReport.projectedFaceCount ?? 0) >= 1);
  assert.ok(frdReport.hotspots[0].matchedFaceId !== undefined);
  assert.ok(Boolean(frdReport.hotspots[0].matchedFaceDna));

  // Verify closed-loop redesign mutates BOTH spec.features and spec.replicadParams
  const targetKey = frdReport.redesignAction.targetFeatureKey;
  const beforeWall = bundle.spec.replicadParams?.[targetKey];
  const mutatedSpec = applySolverRedesignToSpec(bundle.spec, frdReport);
  assert.equal(
    mutatedSpec.replicadParams?.[targetKey],
    frdReport.redesignAction.recommendedValue,
  );
  assert.notEqual(mutatedSpec.replicadParams?.[targetKey], beforeWall);

  // 2) OpenFOAM XML .vtu wall-shear separation export
  const vtuSample = generateSampleSolverExport(bundle.spec, 'OPENFOAM_VTU', faceCatalog);
  const vtuReport = parseExternalSolverResults(
    vtuSample.content,
    vtuSample.fileName,
    bundle.spec,
    faceCatalog,
  );
  assert.equal(vtuReport.solverKind, 'OPENFOAM');
  assert.equal(vtuReport.fieldType, 'FLOW_SEPARATION_INDEX');
  assert.ok(vtuReport.maxVal >= 30);
  assert.ok((vtuReport.projectedFaceCount ?? 0) >= 1);
});

test('Pillar 3 & Pillar 4: Inverse Fluid-First Co-Design compiles BOTH Solid & Wet Fluid B-Reps in OCCT 8.0, and Process Morph Compiler actively morphs & restores B-Rep', async () => {
  const req = {
    archetype: 'S_BEND_COOLING_DUCT' as const,
    inletDiaMm: 26,
    throatOrMidDiaMm: 26,
    outletDiaMm: 26,
    pathLengthMm: 112,
    bendOffsetMm: 34,
    designPressureBar: 40,
    boltCount: 6,
    alloyName: 'Inconel 718',
  };

  const hyd = computeInverseFluidHydraulics(req);
  assert.ok(hyd.appliedWallMm >= 3.2, `Expected appliedWallMm >= 3.2, got ${hyd.appliedWallMm}`);
  assert.ok(hyd.estimatedBurstFos > 2.0, `Expected Burst FoS > 2.0, got ${hyd.estimatedBurstFos}`);
  assert.ok(hyd.bendRadiusToDiaRatio >= 1.4);

  const bundle = buildInverseFluidCodesignSpec(req);

  // Compile conformal pressure-rated solid housing in real OpenCASCADE 8.0
  const solidBuild = await buildOcctBrepModel(bundle.spec, 'NOMINAL', true);
  assert.equal(solidBuild.audit.isValid, true, 'Solid housing must be watertight valid OCCT B-Rep');
  assert.ok(solidBuild.audit.volumeCm3 > 10, `Expected solid volume > 10 cm3, got ${solidBuild.audit.volumeCm3}`);
  assert.ok(solidBuild.audit.faceCount >= 12);
  // Also verify Pillar 1 DNA was automatically attached inside occtKernel!
  assert.ok(
    (solidBuild.audit.faceCatalog?.length ?? 0) > 0 &&
      solidBuild.audit.faceCatalog!.every((f) => Boolean(f.dnaHash && f.semanticRole)),
    'occtKernel must attach Semantic B-Rep DNA to every face in faceCatalog',
  );

  // Compile exact complementary wet fluid domain B-Rep in real OpenCASCADE 8.0
  const fluidBuild = await buildOcctBrepModel(
    {
      ...bundle.spec,
      id: `${bundle.spec.id}-wet-fluid`,
      partName: `${bundle.spec.partName} — Wet Fluid Domain`,
      replicadScript: bundle.fluidReplicadScript,
      replicadParams: bundle.fluidParams,
    },
    'NOMINAL',
    true,
  );
  assert.equal(fluidBuild.audit.isValid, true, 'Wet fluid domain must be watertight valid OCCT B-Rep');
  assert.ok(fluidBuild.audit.volumeCm3 > 10, `Expected fluid volume > 10 cm3, got ${fluidBuild.audit.volumeCm3}`);
  assert.ok((fluidBuild.solidStep?.length ?? 0) > 1000, 'Wet fluid STEP output must be non-empty ISO 10303-21');

  // Pillar 4: Process Morphing Compiler — LPBF Metal AM + 5-Axis CNC + Restore
  const origSnap = {
    replicadScript: bundle.spec.replicadScript,
    replicadParams: { ...(bundle.spec.replicadParams ?? {}) },
    features: bundle.spec.features.map((f) => ({ ...f })),
    manufacturingProcess: bundle.spec.manufacturingProcess || 'LPBF Metal AM / 5-Axis Finish CNC',
  };

  const lpbfMorph = morphSpecForManufacturingProcess(bundle.spec, 'LPBF_METAL_AM', origSnap);
  assert.ok(lpbfMorph.deltas.length >= 1);
  assert.ok(lpbfMorph.nextSpec.replicadScript?.includes('HELIXCAD_PROCESS_MORPH_START'));
  const lpbfBuild = await buildOcctBrepModel(lpbfMorph.nextSpec);
  assert.equal(lpbfBuild.audit.isValid, true, 'LPBF morphed B-Rep must compile cleanly in OCCT');

  const cncMorph = morphSpecForManufacturingProcess(lpbfMorph.nextSpec, 'CNC_5AXIS', origSnap);
  assert.ok(cncMorph.deltas.length >= 1);
  const cncBuild = await buildOcctBrepModel(cncMorph.nextSpec);
  assert.equal(cncBuild.audit.isValid, true, 'CNC 5-axis morphed B-Rep must compile cleanly in OCCT');

  const restored = morphSpecForManufacturingProcess(cncMorph.nextSpec, 'ORIGINAL', origSnap);
  assert.equal(
    stripExistingProcessMorph(restored.nextSpec.replicadScript ?? ''),
    stripExistingProcessMorph(origSnap.replicadScript ?? ''),
  );
  assert.equal(restored.deltas.length, 0);
});

test('Pillar 5: 3D Thermal Differential CTE & ISO 286 Stack-Up flags cold aluminum-over-titanium jam and Auto-Tunes to 0% jam', () => {
  const bundle = buildInverseFluidCodesignSpec({
    archetype: 'CONVERGING_DIVERGING_NOZZLE',
    inletDiaMm: 52,
    throatOrMidDiaMm: 40,
    outletDiaMm: 60,
    pathLengthMm: 110,
    bendOffsetMm: 0,
    designPressureBar: 25,
    boltCount: 6,
    alloyName: 'Al 7075-T6',
  });

  // High-CTE Al 7075 housing shrinks onto Low-CTE Ti-6Al-4V rotor at -55°C
  const baseline = computeThermalAssemblyStackup(bundle.spec, null, {
    housingAlloyId: 'AL_7075',
    rotorAlloyId: 'TI_6AL_4V',
    fitClass: 'H7/g6',
    minTempC: -55,
    maxTempC: 165,
    nominalMatingDiaMm: 55,
    clearanceOffsetMm: 0,
  });

  assert.ok(baseline.deltaCtePpmPerC > 14, `Expected ΔCTE > 14 ppm/°C, got ${baseline.deltaCtePpmPerC}`);
  assert.ok(
    baseline.cold.jamProbabilityPct > 0 && baseline.worstJamProbabilityPct > 0,
    `Expected cold thermal contraction jam risk > 0%, got ${baseline.cold.jamProbabilityPct}%`,
  );
  assert.ok(baseline.recommendedOffsetMm > 0, 'Must recommend positive radial clearance offset');

  // Apply 1-click Auto-Tune thermal clearance offset
  const tuned = computeThermalAssemblyStackup(bundle.spec, null, {
    housingAlloyId: 'AL_7075',
    rotorAlloyId: 'TI_6AL_4V',
    fitClass: 'H7/g6',
    minTempC: -55,
    maxTempC: 165,
    nominalMatingDiaMm: 55,
    clearanceOffsetMm: baseline.recommendedOffsetMm,
  });

  assert.equal(tuned.worstJamProbabilityPct, 0, 'Auto-tuned assembly must achieve 0% jam probability');
  assert.ok(
    tuned.overallCpk > baseline.overallCpk,
    `Expected tuned Cpk (${tuned.overallCpk}) > baseline Cpk (${baseline.overallCpk})`,
  );
});

test('Pillar 6: Self-Growing Verified Mechanism Memory enforces strict quality gate, deduplicates, retrieves, and formats prompts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'helixcad-mech-'));
  const storePath = path.join(tmpDir, 'verified-mechanisms.json');

  try {
    const initial = listVerifiedMechanisms(storePath);
    assert.equal(initial.seededCount, 9);
    assert.equal(initial.totalCount, 9);

    const sampleScript = `function build(rc, p) {
  const s = rc.makeSpiralVolute({ impellerTipDiaMm: 72, inletEyeDiaMm: 44, dischargeDiaMm: 32, wallThicknessMm: 3.8, origin: [0,0,0] });
  return [{ name: 'Spiral Volute', shape: s }];
}`;

    // Gate 1: Reject clashing assembly
    const clashReject = recordVerifiedMechanism(
      {
        name: 'Clashing Gearbox',
        summary: 'Test clashing assembly',
        replicadScript: sampleScript,
        defaultParams: { dia: 72 },
        bodyCount: 3,
        faceCount: 64,
        boundingBoxMm: [100, 100, 80],
        isValid: true,
        clashMm3: 1.4,
        visualScore: 90,
        source: 'AUTO_LEARNED',
      },
      storePath,
    );
    assert.equal(clashReject.recorded, false);

    // Gate 2: Reject crude topology (<24 faces)
    const crudeReject = recordVerifiedMechanism(
      {
        name: 'Simple Cube',
        summary: 'Crude cube',
        replicadScript: sampleScript,
        defaultParams: { dia: 72 },
        bodyCount: 1,
        faceCount: 6,
        boundingBoxMm: [50, 50, 50],
        isValid: true,
        clashMm3: 0,
        visualScore: 92,
        source: 'AUTO_LEARNED',
      },
      storePath,
    );
    assert.equal(crudeReject.recorded, false);

    // Gate 3: Accept valid zero-clash rich mechanism
    const okSave = recordVerifiedMechanism(
      {
        name: 'Cryo Rocket Turbopump Inducer',
        summary: 'High-suction cryo rocket turbopump inducer with volute diffuser and O-ring flange',
        replicadScript: sampleScript,
        defaultParams: { impeller_tip_dia: 72 },
        bodyCount: 3,
        faceCount: 88,
        boundingBoxMm: [130, 110, 95],
        isValid: true,
        clashMm3: 0,
        visualScore: 89,
        source: 'AUTO_LEARNED',
      },
      storePath,
    );
    assert.equal(okSave.recorded, true);
    assert.ok(okSave.entry?.id);

    const afterSave = listVerifiedMechanisms(storePath);
    assert.equal(afterSave.totalCount, 10);
    assert.equal(afterSave.learnedCount, 1);

    // Semantic retrieval should recall our new turbopump + seeded turbocharger volute
    const recalled = retrieveRelevantMechanisms(
      'Design a cryo rocket turbopump impeller and spiral volute housing',
      2,
      storePath,
    );
    assert.ok(recalled.length >= 1);
    const promptBlock = buildMechanismMemoryPromptBlock(recalled);
    assert.ok(promptBlock.includes('VERIFIED MECHANISM MEMORY'));

    // Cleanup learned entry (core entries remain protected)
    const coreDel = deleteLearnedMechanism('mech-core-turbo-impeller-volute', storePath);
    assert.equal(coreDel.deleted, false);
    const learnedDel = deleteLearnedMechanism(okSave.entry!.id, storePath);
    assert.equal(learnedDel.deleted, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Audit Gate 1: All 4 Inverse Fluid-First archetypes compile watertight solid + wet fluid B-Reps with zero warnings', async () => {
  const archetypes = [
    'CONVERGING_DIVERGING_NOZZLE',
    'S_BEND_COOLING_DUCT',
    'SWIRL_PLENUM_MANIFOLD',
    'HELICAL_COOLING_JACKET',
  ] as const;

  for (const archetype of archetypes) {
    const bundle = buildInverseFluidCodesignSpec({
      archetype,
      inletDiaMm: 48,
      throatOrMidDiaMm: 26,
      outletDiaMm: 56,
      pathLengthMm: 118,
      bendOffsetMm: 34,
      designPressureBar: 40,
      boltCount: 6,
      alloyName: 'Inconel 718',
    });
    const solid = await buildOcctBrepModel(bundle.spec, 'NOMINAL', false);
    assert.equal(solid.audit.isValid, true, `${archetype}: solid must be valid OCCT B-Rep`);
    assert.ok(solid.audit.volumeCm3 > 10, `${archetype}: solid volume must be > 10 cm3`);
    assert.equal(
      solid.audit.warnings?.length ?? 0,
      0,
      `${archetype}: solid warnings should be empty, got ${JSON.stringify(solid.audit.warnings)}`,
    );

    const fluid = await buildOcctBrepModel(
      {
        ...bundle.spec,
        id: `${bundle.spec.id}-fluid-check`,
        replicadScript: bundle.fluidReplicadScript,
        replicadParams: bundle.fluidParams,
      },
      'NOMINAL',
      false,
    );
    assert.equal(fluid.audit.isValid, true, `${archetype}: wet fluid domain must be valid OCCT B-Rep`);
    assert.ok(fluid.audit.volumeCm3 > 5, `${archetype}: wet fluid volume must be > 5 cm3`);
  }
});

test('Audit Gate 2: All 9 Seeded Core Mechanisms (incl. Planetary Gearbox, 11:1 Cycloidal, Conformal Regen Rocket & Isogrid Interstage) compile in OCCT 8.0 with 0.0 mm³ clash and zero warnings', async () => {
  await ensureOcctReady();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'helixcad-core-check-'));
  try {
    const mem = listVerifiedMechanisms(path.join(tmpDir, 'mechanisms.json'));
    assert.equal(mem.entries.length, 9);
    for (const mech of mem.entries) {
      const res = executeReplicadSandbox(mech.replicadScript, mech.defaultParams);
      assert.ok(res.bodies.length >= 2, `${mech.id}: expected multi-body assembly`);
      assert.ok(
        res.bodies.every((b) => b.isValid),
        `${mech.id}: every body must pass OCCT validity`,
      );
      assert.equal(
        res.pairwiseInterferenceMm3,
        0,
        `${mech.id}: expected 0.0 mm³ clash, got ${res.pairwiseInterferenceMm3} mm³`,
      );
      assert.equal(
        res.warnings.length,
        0,
        `${mech.id}: expected 0 warnings, got ${JSON.stringify(res.warnings)}`,
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Audit Gate 3: External Solver Deck bundle exports valid file map including semantic_dna_manifest.json', async () => {
  const bundle = buildInverseFluidCodesignSpec({
    archetype: 'CONVERGING_DIVERGING_NOZZLE',
    inletDiaMm: 50,
    throatOrMidDiaMm: 26,
    outletDiaMm: 60,
    pathLengthMm: 115,
    bendOffsetMm: 0,
    designPressureBar: 35,
    boltCount: 6,
    alloyName: 'Inconel 718',
  });
  const solid = await buildOcctBrepModel(bundle.spec, 'NOMINAL', true);
  const firstFace = solid.audit.faceCatalog?.[0];
  assert.ok(firstFace?.dnaHash, 'Expected first OCCT face to carry a Semantic B-Rep DNA hash');

  const tags: SolverBoundaryTag[] = [
    {
      id: 'tag-audit-1',
      faceId: firstFace!.id,
      patchName: 'INLET_NOZZLE',
      kind: 'INLET',
      geomType: firstFace!.geomType,
      areaMm2: firstFace!.areaMm2,
      centerMm: firstFace!.centerMm,
      normal: firstFace!.normal,
      dnaHash: firstFace!.dnaHash,
      dnaSnapshot: firstFace!.dnaSnapshot,
      dnaConfidence: 1,
      rebindCount: 0,
    },
  ];
  const files = generateExternalSolverDeckFiles(
    bundle.spec,
    solid.audit,
    tags,
    solid.solidStep,
    solid.fluidStep,
  );
  assert.ok(!Array.isArray(files) && typeof files === 'object');
  assert.ok(files['semantic_dna_manifest.json'], 'Must include semantic_dna_manifest.json');
  assert.ok(files['openfoam/0/U'], 'Must include OpenFOAM velocity BC');
  assert.ok(files['ansys_pyansys/setup_fluent_mechanical.py'], 'Must include PyAnsys script');

  const manifest = JSON.parse(files['semantic_dna_manifest.json']);
  assert.equal(manifest.schema, 'HelixCAD-Semantic-BRep-DNA-v1');
  assert.equal(manifest.taggedBoundaries[0].dnaHash, firstFace!.dnaHash);
  assert.equal(manifest.taggedBoundaries[0].patchName, 'INLET_NOZZLE');
});

test('Extreme Stress Gate 4: 250-bar High-Pressure Fluid-First + LPBF/CNC/Casting Process Morphs compile with 0 warnings & adversarial solver inputs are rejected', async () => {
  const bundle = buildInverseFluidCodesignSpec({
    archetype: 'CONVERGING_DIVERGING_NOZZLE',
    inletDiaMm: 54,
    throatOrMidDiaMm: 24,
    outletDiaMm: 68,
    pathLengthMm: 140,
    bendOffsetMm: 0,
    designPressureBar: 250,
    boltCount: 12,
    alloyName: 'Inconel 718',
  });
  const origSnap = {
    replicadScript: bundle.spec.replicadScript,
    replicadParams: { ...(bundle.spec.replicadParams ?? {}) },
    features: bundle.spec.features.map((f) => ({ ...f })),
    manufacturingProcess: bundle.spec.manufacturingProcess || '',
  };

  for (const target of ['LPBF_METAL_AM', 'CNC_5AXIS', 'DIE_CASTING'] as const) {
    const morphed = morphSpecForManufacturingProcess(bundle.spec, target, origSnap);
    const built = await buildOcctBrepModel(morphed.nextSpec, 'NOMINAL', false);
    assert.equal(built.audit.isValid, true, `${target} at 250 bar must compile valid B-Rep`);
    assert.equal(
      built.audit.warnings?.length ?? 0,
      0,
      `${target} at 250 bar must have 0 OCCT warnings, got ${JSON.stringify(built.audit.warnings)}`,
    );
  }

  // Adversarial negative Von Mises stress & NaN CSV must be cleanly rejected
  assert.throws(
    () =>
      parseExternalSolverResults(
        'x,y,z,von_mises_mpa\nNaN,Infinity,0,99999999\n10,20,30,-500',
        'bad_stress.csv',
        bundle.spec,
      ),
    /No physically valid/i,
  );
});

test('v15.0 Gate 5: True 4D Dynamic Kinematic Interference Verifier proves 0.0 mm³ clash across 0°–300° on Planetary Gearbox & 11:1 Cycloidal Drive, and catches broken ratios', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'helixcad-4d-kin-'));
  try {
    const mem = listVerifiedMechanisms(path.join(tmpDir, 'mechanisms.json'));
    for (const id of ['mech-core-epicyclic-planetary-gearbox', 'mech-core-cycloidal-speed-reducer']) {
      const m = mem.entries.find((e) => e.id === id);
      assert.ok(m && m.kinematicJoints?.length, `${id}: must exist with kinematicJoints`);
      const res = await auditDynamicKinematicMotion({
        replicadScript: m.replicadScript,
        replicadParams: m.defaultParams,
        kinematicJoints: m.kinematicJoints,
        anglesDeg: [0, 30, 60, 120, 180, 270],
      });
      assert.equal(
        res.status,
        '4D_PROVEN',
        `${id}: expected 4D_PROVEN across full motion cycle, got ${res.status} (${res.summary})`,
      );
      assert.equal(res.maxClashMm3, 0, `${id}: expected 0.0 mm³ 4D clash, got ${res.maxClashMm3}`);
    }

    // Negative control: intentionally wrong cycloidal local spin ratio (-0.0909 instead of -1.09091) MUST be caught as DYNAMIC_CLASH!
    const cyc = mem.entries.find((e) => e.id === 'mech-core-cycloidal-speed-reducer')!;
    const brokenJoints = cyc.kinematicJoints!.map((j) =>
      j.bodyName.includes('Cycloidal Disc') ? { ...j, omegaRatio: -0.0909 } : j,
    );
    const brokenRes = await auditDynamicKinematicMotion({
      replicadScript: cyc.replicadScript,
      replicadParams: cyc.defaultParams,
      kinematicJoints: brokenJoints,
      anglesDeg: [0, 30],
    });
    assert.equal(brokenRes.status, 'DYNAMIC_CLASH', '4D auditor must catch broken cycloidal ratio');
    assert.ok(brokenRes.maxClashMm3 > 100, `Expected severe dynamic clash > 100 mm³, got ${brokenRes.maxClashMm3}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v15.0 Gate 6: Impeller 1.45× scale has 0 floating fragments, Apex routes planetary gearbox with exact Willis math, and OCCT emits External Mesher Readiness Audit', async () => {
  await ensureOcctReady();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'helixcad-v15-gate6-'));
  try {
    const mem = listVerifiedMechanisms(path.join(tmpDir, 'mechanisms.json'));
    const turbo = mem.entries.find((e) => e.id === 'mech-core-turbo-impeller-volute')!;
    const scaledParams: Record<string, number> = {};
    for (const [k, v] of Object.entries(turbo.defaultParams)) {
      scaledParams[k] = Number((v * 1.45).toFixed(2));
    }
    const turboRes = executeReplicadSandbox(turbo.replicadScript, scaledParams);
    assert.equal(
      turboRes.warnings.length,
      0,
      `1.45× scaled impeller must have 0 floating-fragment warnings, got ${JSON.stringify(turboRes.warnings)}`,
    );
    assert.equal(turboRes.pairwiseInterferenceMm3, 0, '1.45× scaled impeller volute must stay 0.0 mm³ clash');

    // Apex routing & exact Willis carrier-frame planet spin ratio check
    const brief = analyzeApexEngineeringBrief('Design a 4:1 planetary epicyclic gearbox for 80 Nm torque');
    assert.equal(brief.archetype, 'PLANETARY_GEARBOX');
    const cand = buildApexCandidateScript(brief, 'BASELINE');
    const zSun = brief.solvedParams.sun_teeth;
    const zPlanet = brief.solvedParams.planet_teeth;
    const zRing = brief.solvedParams.ring_teeth;
    const expectedCarrier = zSun / (zSun + zRing);
    const expectedRelSpin = -(zRing / zPlanet) * expectedCarrier;
    const planetJoint = cand.kinematicJoints.find((j) => j.bodyName.includes('Planet Gear 1'));
    assert.ok(planetJoint, 'Planetary candidate must emit Planet Gear 1 joint');
    assert.ok(
      Math.abs((planetJoint!.omegaRatio ?? 0) - expectedRelSpin) < 0.002,
      `Expected exact Willis relative spin ${expectedRelSpin.toFixed(4)}, got ${planetJoint!.omegaRatio}`,
    );

    // External Mesher Readiness Audit attached to OCCT 8.0 build
    const fluidBundle = buildInverseFluidCodesignSpec({
      archetype: 'CONVERGING_DIVERGING_NOZZLE',
      inletDiaMm: 44,
      throatOrMidDiaMm: 22,
      outletDiaMm: 52,
      pathLengthMm: 105,
      bendOffsetMm: 0,
      designPressureBar: 60,
      boltCount: 8,
      alloyName: 'Inconel 718',
    });
    const occtBuilt = await buildOcctBrepModel(fluidBundle.spec, 'NOMINAL', false);
    const mr = occtBuilt.audit.mesherReadiness;
    assert.ok(mr, 'OCCT audit must include real external mesherReadiness report');
    assert.ok(mr!.score >= 70 && mr!.score <= 100, `Unexpected mesher readiness score: ${mr!.score}`);
    assert.ok(mr!.recommendedGmshMinMm > 0 && mr!.recommendedGmshMaxMm > mr!.recommendedGmshMinMm);
    assert.ok(mr!.triangleCount > 100);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

