import test from 'node:test';
import assert from 'node:assert/strict';
import { BENCHMARK_SPECS, cloneSpec } from './benchmarks';
import { evaluateConstraints } from './constraintSolver';
import { computeMetrologyAudit } from './metrology';
import { computeAeroThermalReport } from './aerothermal';
import { ensureOcctReady } from './occtKernel';
import { parseExternalSolverResults } from './solverFeedback';
import {
  computeAssemblyToleranceStackup,
  computeThermalAssemblyStackup,
} from './toleranceStackup';
import { evaluateMeshingSpurGearKinematics } from './kinematicAssemblySolver';
import { generateExternalSolverDeckFiles } from './spatialBrepCopilot';
import {
  buildAllEngineeringArtifacts,
  generateComsolImportScript,
  generateGmshGeo,
  generateLsDynaKeywordDeck,
  generateOpenFoamPressureBC,
  generateOpenFoamVelocityBC,
  generateSu2Config,
} from './exporters';
import {
  computePrismStackThicknessMm,
  runExternalSolverPreflightAudit,
} from './externalSolverPreflight';
import {
  computeAsmeGciVerification,
  generateGciThreeMeshStudyScript,
} from './gciMeshConvergence';
import type { OcctBrepAudit, SolverBoundaryTag } from './occtTypes';
import type { MeshConfig } from './types';

const DEFAULT_MESH: MeshConfig = {
  density: 'MEDIUM',
  targetYPlus: 30,
  boundaryLayers: 5,
  growthRate: 1.2,
  solverFormat: 'OPENFOAM',
};

const SYNTHETIC_AUDIT: OcctBrepAudit = {
  kernel: 'OpenCASCADE Technology 8.0',
  schema: 'ISO 10303-21 AP242',
  isValid: true,
  solidCount: 1,
  shellCount: 1,
  faceCount: 28,
  edgeCount: 72,
  vertexCount: 48,
  volumeCm3: 24.5,
  surfaceAreaCm2: 140,
  fluidVolumeCm3: 18.2,
  massGrams: 192,
  boundingBoxMm: [76, 76, 48],
  minEdgeLengthMm: 0.6,
  sliverFaceCount: 0,
  meshabilityGrade: 'SOLVER_READY',
  namedSelections: ['INLET_FACE', 'OUTLET_FACE', 'DATUM_A_FIXED_SUPPORT'],
  buildTimeMs: 42,
  solidStepBytes: 12000,
  fluidStepBytes: 9800,
};

test('CalculiX .frd parser handles Fortran fixed-width negative coordinates without spaces', () => {
  const spec = cloneSpec(BENCHMARK_SPECS[0]);
  // Real ccx .frd lines have NO space between positive and negative 12-char floats!
  const frd = [
    '    1C',
    '    2C                  3                                     1',
    ' -1         1-1.23456E+01-2.34567E+01 5.00000E+00',
    ' -1         2-5.00000E+00 1.00000E+01-3.50000E+00',
    ' -1         3 2.00000E+01-1.50000E+01-8.00000E+00',
    ' -3',
    '  100CL  101 1.00000E+00           3                     0    1',
    ' -4  STRESS      6    1',
    ' -1         1 4.20000E+02-1.10000E+02 5.00000E+01 1.00000E+01 0.00000E+00 0.00000E+00',
    ' -1         2 1.80000E+02 2.00000E+01 1.00000E+01 0.00000E+00 0.00000E+00 0.00000E+00',
    ' -1         3 9.50000E+01-1.50000E+01 5.00000E+00 0.00000E+00 0.00000E+00 0.00000E+00',
    ' -3',
    '9999',
  ].join('\n');

  const report = parseExternalSolverResults(frd, 'bracket_ccx.frd', spec);
  assert.equal(report.nodeCount, 3, 'All 3 Fortran space-free negative-coord nodes must parse');
  assert.ok(report.maxVal > 450, `Expected Von Mises > 450 MPa, got ${report.maxVal}`);
  assert.ok(Math.abs(report.hotspots[0].xMm - -12.35) < 0.05);
  assert.ok(Math.abs(report.hotspots[0].yMm - -23.46) < 0.05);
});

test('OpenFOAM XML .vtu parser honors NumberOfComponents="3" vector magnitudes and quoted CSV headers', () => {
  const spec = cloneSpec(BENCHMARK_SPECS[0]);
  const vtu = `<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1">
  <UnstructuredGrid>
    <Piece NumberOfPoints="2" NumberOfCells="0">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="ascii">
          10 0 5  20 0 15
        </DataArray>
      </Points>
      <PointData Vectors="U">
        <DataArray type="Float32" Name="U" NumberOfComponents="3" format="ascii">
          3 4 0  6 8 0
        </DataArray>
      </PointData>
    </Piece>
  </UnstructuredGrid>
</VTKFile>`;

  const vtuReport = parseExternalSolverResults(vtu, 'openfoam_U.vtu', spec);
  assert.equal(vtuReport.nodeCount, 2);
  // Node 1 has |U| = sqrt(3^2+4^2) = 5, Node 2 has |U| = sqrt(6^2+8^2) = 10
  assert.equal(vtuReport.maxVal, 10);
  assert.equal(vtuReport.minVal, 5);

  const quotedCsv = [
    '"X (mm)","Y (mm)","Z (mm)","Equivalent Stress (MPa)"',
    '10.0,0.0,12.0,320.5',
    '20.0,5.0,18.0,612.8',
  ].join('\n');
  const csvReport = parseExternalSolverResults(quotedCsv, 'ansys_quoted.csv', spec);
  assert.equal(csvReport.nodeCount, 2);
  assert.equal(csvReport.maxVal, 612.8);
});

test('External solver decks sanitize patches, convert OpenFOAM p/rho, avoid blind (0 0 0) locationInMesh, and decompose CalculiX CLOAD/DFLUX', () => {
  const spec = cloneSpec(BENCHMARK_SPECS[0]);
  spec.operatingConditions.fluidDensityKgM3 = 2.5;
  const tags: SolverBoundaryTag[] = [
    {
      id: 't1',
      faceId: 1,
      patchName: '123 Inlet (Primary)',
      kind: 'INLET',
      geomType: 'PLANAR',
      areaMm2: 450,
      magnitude: 45,
      unit: 'm/s',
      normal: [0, 0, -1],
      centerMm: [0, 0, 0],
    },
    {
      id: 't2',
      faceId: 2,
      patchName: '123 Inlet (Primary)',
      kind: 'OUTLET',
      geomType: 'PLANAR',
      areaMm2: 450,
      magnitude: 2.0, // 2.0 bar = 200,000 Pa => p/rho = 80,000 m^2/s^2
      unit: 'bar',
      normal: [0, 0, 1],
      centerMm: [0, 0, 48],
    },
    {
      id: 't3',
      faceId: 3,
      patchName: 'Fixed Base',
      kind: 'FIXED_SUPPORT',
      geomType: 'PLANAR',
      areaMm2: 900,
      magnitude: 0,
      unit: 'mm',
      normal: [0, 0, -1],
      centerMm: [0, 0, 0],
    },
    {
      id: 't4',
      faceId: 4,
      patchName: 'Side Load Wall',
      kind: 'FORCE_LOAD',
      geomType: 'PLANAR',
      areaMm2: 320,
      magnitude: 1000,
      unit: 'N',
      normal: [1, 0, 0],
      centerMm: [38, 0, 24],
    },
    {
      id: 't5',
      faceId: 5,
      patchName: 'Hot Shroud',
      kind: 'THERMAL_FLUX',
      geomType: 'CYLINDRICAL',
      areaMm2: 1200,
      magnitude: 25000,
      unit: 'W/m2',
      normal: [0, 1, 0],
      centerMm: [0, 38, 24],
    },
  ];

  const files = generateExternalSolverDeckFiles(spec, SYNTHETIC_AUDIT, tags);
  const foamP = files['openfoam/0/p'];
  const snappy = files['openfoam/system/snappyHexMeshDict'];
  const ccxInp = Object.entries(files).find(([k]) => k.endsWith('.inp'))?.[1] ?? '';

  // Deduplicated & sanitized patch names (no leading digit, no spaces/parens, unique _2 suffix)
  assert.ok(foamP.includes('P_123_Inlet_Primary_2'), 'Duplicate patch must be uniquely deduplicated');
  // Kinematic pressure p/rho = 200000 / 2.5 = 80000.000 m^2/s^2
  assert.ok(foamP.includes('uniform 80000.000'), `Expected kinematic pressure 80000.000 in 0/p, got:\n${foamP}`);
  // locationInMesh must NOT be blind (0 0 0)
  assert.ok(!snappy.includes('locationInMesh (0 0 0);'), 'locationInMesh must not blindly sit at (0 0 0)');
  // Directional *CLOAD along X (DOF 1 = -1000 N, NOT hardcoded DOF 3)
  assert.ok(ccxInp.includes('Side_Load_Wall, 1, -1000.00'), 'Force normal [1,0,0] must decompose to DOF 1');
  // THERMAL_FLUX must emit *DFLUX (not mechanical *CLOAD)
  assert.ok(ccxInp.includes('*DFLUX'), 'THERMAL_FLUX must emit CalculiX *DFLUX card');
  assert.ok(ccxInp.includes('Hot_Shroud, S, 25.0000'), '25000 W/m2 must convert to 25.0000 mW/mm2');
});

test('Exporters guard zero/NaN physics, digit-leading COMSOL Java classes, and Aluminum LS-DYNA 70-col cards', () => {
  const spec = cloneSpec(BENCHMARK_SPECS[0]);
  spec.partNumber = '7075-BRACKET-01';
  spec.material = 'Aluminum 6061-T6';
  spec.operatingConditions.designPressureBar = 0;
  spec.operatingConditions.inletTempK = Number.NaN;
  spec.operatingConditions.massFlowKgS = 0;
  spec.operatingConditions.fluidDensityKgM3 = 0;

  const aero = computeAeroThermalReport(spec, DEFAULT_MESH);
  const gmsh = generateGmshGeo(spec, { ...DEFAULT_MESH, growthRate: 0, boundaryLayers: 0 }, aero);
  const foamU = generateOpenFoamVelocityBC(spec, aero);
  const foamP = generateOpenFoamPressureBC(spec);
  const su2 = generateSu2Config(spec, aero);
  const dyna = generateLsDynaKeywordDeck(spec, aero);
  const comsol = generateComsolImportScript(spec, aero);

  for (const [name, text] of [
    ['gmsh', gmsh],
    ['foamU', foamU],
    ['foamP', foamP],
    ['su2', su2],
    ['dyna', dyna],
    ['comsol', comsol],
  ] as const) {
    assert.ok(!/\b(?:NaN|Infinity|undefined)\b/.test(text), `${name} must never contain NaN/Infinity`);
  }

  assert.ok(/public class Part_7075_BRACKET_01_Setup\s*\{/.test(comsol), 'Digit-leading COMSOL class must be prefixed with Part_');
  const matIdx = dyna.indexOf('*MAT_PLASTIC_KINEMATIC');
  const matCardLine = dyna.slice(matIdx).split('\n')[2] ?? '';
  assert.equal(matCardLine.length, 70, 'LS-DYNA *MAT_PLASTIC_KINEMATIC card must be exact 70-column Fortran 7x10');
  assert.ok(matCardLine.includes('71700'), 'Aluminum 6061-T6 must use ~71.7 GPa modulus, not steel 193 GPa');
});

test('Tolerance stackup & spur gear kinematics remain finite under NaN, inverted temps, and extreme backlash', async () => {
  await ensureOcctReady();
  const spec = cloneSpec(BENCHMARK_SPECS[0]);
  spec.operatingConditions.designPressureBar = Number.NaN;
  const stackup = computeAssemblyToleranceStackup(spec, 'NOMINAL', {
    seal_free_height: Number.NaN,
    groove_depth: -5,
  });
  assert.ok(Number.isFinite(stackup.gasketCompression.cpk));
  assert.ok(Number.isFinite(stackup.vdi2230Joint.totalBoltClampForceKN) && stackup.vdi2230Joint.totalBoltClampForceKN > 0);

  const thermal = computeThermalAssemblyStackup(spec, SYNTHETIC_AUDIT, {
    housingAlloyId: 'AL_6061_T6',
    rotorAlloyId: 'INCONEL_718',
    fitClass: 'H7/f7',
    minTempC: 250, // intentionally inverted!
    maxTempC: -40,
    nominalMatingDiaMm: Number.NaN,
    clearanceOffsetMm: Number.NaN,
  });
  assert.equal(thermal.cold.tempC, -40);
  assert.equal(thermal.hot.tempC, 250);
  assert.ok(Number.isFinite(thermal.overallCpk));

  const gear = evaluateMeshingSpurGearKinematics({
    moduleMm: 2.0,
    z1: 16,
    z2: 24,
    faceWidthMm: -5,
    driverAngleDeg: Number.NaN,
    backlashMm: 50, // extreme backlash that would invert tooth flanks without clamping
  });
  assert.equal(gear.centerDistanceMm, 40);
  assert.ok(gear.backlashClearanceMm <= 2.0 * 0.28 + 1e-4);
  assert.equal(gear.meshStatus, 'CLEAR');
});

test('v17.0 Multi-Solver Pre-Flight Gatekeeper detects prism collision and heals to FLIGHT_READY via Auto-Tune', () => {
  const spec = cloneSpec(BENCHMARK_SPECS[0]);
  // Force aggressive inflation stack that collides across narrow annular passage
  const badMesh: MeshConfig = {
    density: 'COARSE',
    targetYPlus: 120,
    boundaryLayers: 16,
    growthRate: 1.45,
    solverFormat: 'OPENFOAM',
  };
  const aeroBad = computeAeroThermalReport(spec, badMesh);
  const reportBad = runExternalSolverPreflightAudit({
    spec,
    meshConfig: badMesh,
    aero: aeroBad,
    occtAudit: SYNTHETIC_AUDIT,
    envelope: 'NOMINAL',
  });

  assert.equal(reportBad.prismCheck.status, 'FAIL', 'Aggressive 16-layer r=1.45 inflation must trigger prism collision FAIL');
  assert.equal(reportBad.verdict, 'BLOCKED');
  assert.ok(reportBad.recommendedMeshPatch, 'Must propose a 1-click Auto-Tune mesh patch');

  const healedMesh: MeshConfig = { ...badMesh, ...reportBad.recommendedMeshPatch };
  const aeroHealed = computeAeroThermalReport(spec, healedMesh);
  const reportHealed = runExternalSolverPreflightAudit({
    spec,
    meshConfig: healedMesh,
    aero: aeroHealed,
    occtAudit: SYNTHETIC_AUDIT,
    envelope: 'NOMINAL',
  });

  assert.equal(reportHealed.prismCheck.status, 'PASS', `Healed mesh must clear opposite-wall prism collision: ${reportHealed.prismCheck.note}`);
  assert.equal(reportHealed.verdict, 'FLIGHT_READY', `Expected FLIGHT_READY, got ${reportHealed.verdict}: ${JSON.stringify(reportHealed.solverChecks)}`);
  assert.equal(reportHealed.overallScore, 100);
  assert.equal(reportHealed.solverChecks.length, 6);
  assert.ok(computePrismStackThicknessMm(0.05, 1.2, 5) > 0.35);
});

test('v17.0 ASME V&V 20-2009 GCI Verifier recovers exact O(h^2) convergence order, continuum phi_ext, and emits 3-mesh script + Stage 5 artifacts', () => {
  // Exact 2nd-order analytical test: phi(h) = 100 + 8 * h^2, with h1 = 0.25, h2 = 0.5, h3 = 1.0 (r = 2.0)
  // phi1 = 100.5, phi2 = 102.0, phi3 = 108.0 => p = 2.000, phi_ext = 100.000
  const exact = computeAsmeGciVerification({
    quantityLabel: 'Nozzle Exit Thrust',
    unit: 'N',
    phiCoarse: 108.0,
    phiMedium: 102.0,
    phiFine: 100.5,
    r21: 2.0,
    r32: 2.0,
  });

  assert.equal(exact.regime, 'MONOTONIC_CONVERGENCE');
  assert.ok(Math.abs(exact.observedOrderP - 2.0) < 0.01, `Expected p=2.0, got ${exact.observedOrderP}`);
  assert.ok(
    Math.abs(exact.extrapolatedContinuumPhi - 100.0) < 0.01,
    `Expected phi_ext=100.0, got ${exact.extrapolatedContinuumPhi}`,
  );
  assert.ok(exact.inAsymptoticRange, 'Exact O(h^2) sequence must lie in asymptotic range');
  assert.equal(exact.verdict, 'MESH_INDEPENDENT');

  // Divergent sequence must be flagged DIVERGENT
  const div = computeAsmeGciVerification({
    quantityLabel: 'Divergent Pressure',
    unit: 'bar',
    phiCoarse: 10.0,
    phiMedium: 12.0,
    phiFine: 17.5,
    r21: 1.414,
  });
  assert.equal(div.regime, 'MONOTONIC_DIVERGENCE');
  assert.equal(div.verdict, 'DIVERGENT');

  // Stage 5 export bundle includes both new v17.0 external-CAE artifacts
  const spec = cloneSpec(BENCHMARK_SPECS[0]);
  const constraints = evaluateConstraints(spec);
  const metrology = computeMetrologyAudit(spec);
  const aero = computeAeroThermalReport(spec, DEFAULT_MESH);
  const preflight = runExternalSolverPreflightAudit({
    spec,
    meshConfig: DEFAULT_MESH,
    aero,
    occtAudit: SYNTHETIC_AUDIT,
  });
  const script = generateGciThreeMeshStudyScript(spec, DEFAULT_MESH, aero, SYNTHETIC_AUDIT, 1.4142);
  assert.ok(script.includes('run_level "coarse"') && script.includes('run_level "fine"'));

  const artifacts = buildAllEngineeringArtifacts(
    spec,
    constraints,
    metrology,
    aero,
    DEFAULT_MESH,
    'NOMINAL',
    { audit: SYNTHETIC_AUDIT, preflightReport: preflight },
  );
  assert.ok(
    artifacts.some((a) => a.path === 'cae/gci_3mesh_study_runner.sh'),
    'Stage 5 export must include cae/gci_3mesh_study_runner.sh',
  );
  assert.ok(
    artifacts.some((a) => a.path === 'cae/external_solver_preflight_report.json'),
    'Stage 5 export must include cae/external_solver_preflight_report.json',
  );
});
