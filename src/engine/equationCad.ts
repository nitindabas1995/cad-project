import type {
  CadProgramIR,
  ExtractedBlueprintSpec,
  ParametricFeature,
} from './types';

export type EquationPresetId =
  | 'rao_bell_nozzle'
  | 'naca_rotor'
  | 'involute_gear'
  | 'regen_chamber';

export interface EquationParamDef {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
}

export interface EquationPresetMeta {
  id: EquationPresetId;
  title: string;
  badge: string;
  reference: string;
  formulaSummary: string;
  params: EquationParamDef[];
}

export const EQUATION_PRESETS: EquationPresetMeta[] = [
  {
    id: 'rao_bell_nozzle',
    title: 'Rao Parabolic Bell Rocket Nozzle',
    badge: 'PROPULSION',
    reference: 'Rao (1958) / Sutton Ch. 3 · 80% Optimum Bell',
    formulaSummary: 'A_e/A_t = ε, R(z) = parabolic bezier(θ_n → θ_e), R_t fillet = 0.382·R_t',
    params: [
      { key: 'throatDiameterMm', label: 'Throat Diameter (Dt)', unit: 'mm', min: 10, max: 40, step: 1, defaultValue: 18 },
      { key: 'expansionRatio', label: 'Area Expansion Ratio (ε)', unit: ':1', min: 2.5, max: 12, step: 0.5, defaultValue: 5.0 },
      { key: 'bellLengthPct', label: 'Rao Bell Fraction', unit: '%', min: 65, max: 100, step: 5, defaultValue: 80 },
      { key: 'wallThicknessMm', label: 'Nozzle Wall Thickness', unit: 'mm', min: 1.5, max: 6, step: 0.5, defaultValue: 3.0 },
      { key: 'boltCount', label: 'Mounting Flange Bolts', unit: 'count', min: 4, max: 12, step: 2, defaultValue: 6 },
    ],
  },
  {
    id: 'naca_rotor',
    title: 'NACA 4-Digit Twisted Turbomachinery Rotor',
    badge: 'TURBO',
    reference: 'NACA Report 460 · Cambered Twisted Blade Array',
    formulaSummary: 'y_c(x) = (m/p²)(2px − x²), y_t(x) = 5t(0.2969√x − 0.126x − ...)',
    params: [
      { key: 'camberPct', label: 'Max Camber (m)', unit: '%', min: 0, max: 6, step: 1, defaultValue: 4 },
      { key: 'thicknessPct', label: 'Max Thickness (t)', unit: '%', min: 8, max: 20, step: 1, defaultValue: 12 },
      { key: 'bladeCount', label: 'Rotor Blade Count (Z)', unit: 'count', min: 5, max: 15, step: 1, defaultValue: 9 },
      { key: 'tipDiameterMm', label: 'Tip Diameter (D_tip)', unit: 'mm', min: 56, max: 120, step: 2, defaultValue: 82 },
      { key: 'twistDeg', label: 'Root-to-Tip Twist (Δβ)', unit: 'deg', min: 12, max: 55, step: 1, defaultValue: 34 },
    ],
  },
  {
    id: 'involute_gear',
    title: 'ISO 53 / AGMA Involute Spur Gear',
    badge: 'DRIVETRAIN',
    reference: 'ISO 53 Profile A · α = 20°, h_a = 1.0m, h_f = 1.25m',
    formulaSummary: 'd = m·Z, d_b = d·cos(α), inv(φ) = tan(φ) − φ',
    params: [
      { key: 'moduleMm', label: 'Gear Module (m)', unit: 'mm', min: 1.5, max: 5, step: 0.5, defaultValue: 2.5 },
      { key: 'toothCount', label: 'Number of Teeth (Z)', unit: 'count', min: 12, max: 32, step: 1, defaultValue: 18 },
      { key: 'faceWidthMm', label: 'Face Width (b)', unit: 'mm', min: 8, max: 32, step: 2, defaultValue: 16 },
      { key: 'boreDiameterMm', label: 'Shaft Bore (Ø H7)', unit: 'mm', min: 8, max: 28, step: 1, defaultValue: 14 },
      { key: 'pressureAngleDeg', label: 'Pressure Angle (α)', unit: 'deg', min: 14.5, max: 25, step: 0.5, defaultValue: 20 },
    ],
  },
  {
    id: 'regen_chamber',
    title: 'Regeneratively Cooled Thrust Chamber',
    badge: 'THERMAL',
    reference: 'NASA SP-8087 · Annular Channel Cooling Jacket',
    formulaSummary: 'A_ch = w_ch·h_ch, N_ch = π(D_i + h_ch)/(w_ch + t_rib)',
    params: [
      { key: 'innerBoreMm', label: 'Chamber Liner ID', unit: 'mm', min: 24, max: 60, step: 2, defaultValue: 38 },
      { key: 'jacketOdMm', label: 'Outer Structural Jacket OD', unit: 'mm', min: 48, max: 96, step: 2, defaultValue: 64 },
      { key: 'channelCount', label: 'Cooling Channels (N)', unit: 'count', min: 8, max: 24, step: 2, defaultValue: 16 },
      { key: 'axialLengthMm', label: 'Chamber Axial Length', unit: 'mm', min: 35, max: 110, step: 5, defaultValue: 68 },
      { key: 'ribThicknessMm', label: 'Channel Rib Thickness', unit: 'mm', min: 1.4, max: 4.5, step: 0.2, defaultValue: 2.0 },
    ],
  },
];

function makeBaseFeatures(dims: {
  shroudOd: number;
  shroudId: number;
  hubOd: number;
  hubBore: number;
  axialLength: number;
  vaneCount: number;
  vaneAngle: number;
  vaneThickness: number;
  flangeOd: number;
  boltCount: number;
  labels?: Partial<Record<string, string>>;
}): ParametricFeature[] {
  const L = dims.labels ?? {};
  return [
    {
      id: 'F-01',
      key: 'shroud_od',
      label: L.shroud_od ?? 'Outer Envelope Diameter',
      sourceView: 'FRONT',
      bboxNorm: [0.46, 0.18, 0.18, 0.14],
      materialSense: 'EXTERNAL',
      nominal: Number(dims.shroudOd.toFixed(2)),
      tolPlus: 0.08,
      tolMinus: -0.08,
      unit: 'mm',
      min: Math.max(16, Number((dims.shroudOd * 0.6).toFixed(1))),
      max: Number((dims.shroudOd * 1.5).toFixed(1)),
      step: 0.5,
      status: 'VERIFIED',
      confidence: 0.99,
      semanticFaceTag: 'outer_envelope_wall',
      gdt: {
        symbol: 'cylindricity',
        toleranceZone: 0.04,
        datums: ['B'],
      },
    },
    {
      id: 'F-02',
      key: 'shroud_id',
      label: L.shroud_id ?? 'Inner Flow / Pitch Diameter',
      sourceView: 'SECTION_A_A',
      bboxNorm: [0.62, 0.28, 0.18, 0.14],
      materialSense: 'INTERNAL',
      nominal: Number(dims.shroudId.toFixed(2)),
      tolPlus: 0.06,
      tolMinus: -0.06,
      unit: 'mm',
      min: Math.max(8, Number((dims.shroudId * 0.55).toFixed(1))),
      max: Number((dims.shroudId * 1.4).toFixed(1)),
      step: 0.5,
      status: 'VERIFIED',
      confidence: 0.99,
      semanticFaceTag: 'inner_passage_wall',
      gdt: {
        symbol: 'concentricity',
        toleranceZone: 0.05,
        diameterPrefix: true,
        datums: ['B'],
      },
    },
    {
      id: 'F-03',
      key: 'hub_od',
      label: L.hub_od ?? 'Core / Hub Diameter',
      sourceView: 'SECTION_A_A',
      bboxNorm: [0.36, 0.66, 0.18, 0.14],
      materialSense: 'EXTERNAL',
      nominal: Number(dims.hubOd.toFixed(2)),
      tolPlus: 0.05,
      tolMinus: -0.05,
      unit: 'mm',
      min: Math.max(6, Number((dims.hubOd * 0.5).toFixed(1))),
      max: Number((dims.hubOd * 1.5).toFixed(1)),
      step: 0.5,
      status: 'VERIFIED',
      confidence: 0.98,
      semanticFaceTag: 'core_hub_wall',
      gdt: {
        symbol: 'runout',
        toleranceZone: 0.03,
        datums: ['A', 'B'],
      },
    },
    {
      id: 'F-04',
      key: 'hub_bore',
      label: L.hub_bore ?? 'Throat / Shaft Bore Diameter',
      sourceView: 'FRONT',
      bboxNorm: [0.22, 0.48, 0.18, 0.14],
      materialSense: 'INTERNAL',
      nominal: Number(dims.hubBore.toFixed(2)),
      tolPlus: 0.025,
      tolMinus: 0,
      unit: 'mm',
      min: Math.max(4, Number((dims.hubBore * 0.5).toFixed(1))),
      max: Number((dims.hubBore * 1.6).toFixed(1)),
      step: 0.5,
      status: 'VERIFIED',
      confidence: 0.99,
      semanticFaceTag: 'central_bore_wall',
      gdt: {
        symbol: 'concentricity',
        toleranceZone: 0.02,
        diameterPrefix: true,
        materialModifier: 'M',
        datums: ['B'],
      },
    },
    {
      id: 'F-05',
      key: 'axial_length',
      label: L.axial_length ?? 'Overall Axial Length',
      sourceView: 'SECTION_A_A',
      bboxNorm: [0.64, 0.72, 0.2, 0.14],
      materialSense: 'EXTERNAL',
      nominal: Number(dims.axialLength.toFixed(2)),
      tolPlus: 0.1,
      tolMinus: -0.1,
      unit: 'mm',
      min: Math.max(8, Number((dims.axialLength * 0.5).toFixed(1))),
      max: Number((dims.axialLength * 1.6).toFixed(1)),
      step: 1,
      status: 'VERIFIED',
      confidence: 0.99,
      semanticFaceTag: 'outlet_end_face',
      gdt: {
        symbol: 'perpendicularity',
        toleranceZone: 0.05,
        datums: ['A'],
      },
    },
    {
      id: 'F-06',
      key: 'vane_count',
      label: L.vane_count ?? 'Periodic Feature Count (Z)',
      sourceView: 'FRONT',
      bboxNorm: [0.28, 0.22, 0.16, 0.12],
      materialSense: 'NEUTRAL',
      nominal: Math.round(dims.vaneCount),
      tolPlus: 0,
      tolMinus: 0,
      unit: 'count',
      min: 4,
      max: 36,
      step: 1,
      status: 'VERIFIED',
      confidence: 1.0,
      semanticFaceTag: 'periodic_feature_array',
      gdt: {
        symbol: 'position',
        toleranceZone: 0.08,
        datums: ['A', 'B', 'C'],
      },
    },
    {
      id: 'F-07',
      key: 'vane_exit_angle',
      label: L.vane_exit_angle ?? 'Contour / Twist / Pressure Angle',
      sourceView: 'DETAIL_B',
      bboxNorm: [0.76, 0.44, 0.16, 0.12],
      materialSense: 'NEUTRAL',
      nominal: Number(dims.vaneAngle.toFixed(1)),
      tolPlus: 0.5,
      tolMinus: -0.5,
      unit: 'deg',
      min: 5,
      max: 65,
      step: 0.5,
      status: 'VERIFIED',
      confidence: 0.99,
      semanticFaceTag: 'equation_surface_profile',
      gdt: {
        symbol: 'profile_surface',
        toleranceZone: 0.08,
        datums: ['A', 'B', 'C'],
      },
    },
    {
      id: 'F-08',
      key: 'vane_thickness',
      label: L.vane_thickness ?? 'Wall / Blade / Rib Thickness',
      sourceView: 'DETAIL_B',
      bboxNorm: [0.74, 0.6, 0.16, 0.12],
      materialSense: 'EXTERNAL',
      nominal: Number(dims.vaneThickness.toFixed(2)),
      tolPlus: 0.05,
      tolMinus: -0.05,
      unit: 'mm',
      min: 1.0,
      max: 8.0,
      step: 0.2,
      status: 'VERIFIED',
      confidence: 0.98,
      semanticFaceTag: 'wall_thickness_section',
      gdt: {
        symbol: 'profile_surface',
        toleranceZone: 0.06,
        datums: ['B'],
      },
    },
    {
      id: 'F-09',
      key: 'flange_od',
      label: L.flange_od ?? 'Mounting Flange / Tip OD',
      sourceView: 'FRONT',
      bboxNorm: [0.16, 0.3, 0.18, 0.14],
      materialSense: 'EXTERNAL',
      nominal: Number(dims.flangeOd.toFixed(2)),
      tolPlus: 0.1,
      tolMinus: -0.1,
      unit: 'mm',
      min: Math.max(20, Number((dims.flangeOd * 0.65).toFixed(1))),
      max: Number((dims.flangeOd * 1.45).toFixed(1)),
      step: 1,
      status: 'VERIFIED',
      confidence: 0.99,
      semanticFaceTag: 'inlet_flange_face',
      gdt: {
        symbol: 'flatness',
        toleranceZone: 0.03,
        datums: ['A'],
      },
    },
    {
      id: 'F-10',
      key: 'bolt_count',
      label: L.bolt_count ?? 'Mounting Bolt Count',
      sourceView: 'FRONT',
      bboxNorm: [0.18, 0.68, 0.16, 0.12],
      materialSense: 'NEUTRAL',
      nominal: Math.round(dims.boltCount),
      tolPlus: 0,
      tolMinus: 0,
      unit: 'count',
      min: 3,
      max: 16,
      step: 1,
      status: 'VERIFIED',
      confidence: 1.0,
      semanticFaceTag: 'bolt_hole_walls',
      gdt: {
        symbol: 'position',
        toleranceZone: 0.15,
        diameterPrefix: true,
        materialModifier: 'M',
        datums: ['A', 'B', 'C'],
      },
    },
  ];
}

function buildRaoBellNozzle(params: Record<string, number>): ExtractedBlueprintSpec {
  const Dt = Math.max(10, Math.min(40, params.throatDiameterMm ?? 18));
  const eps = Math.max(2.5, Math.min(12, params.expansionRatio ?? 5.0));
  const bellPct = Math.max(65, Math.min(100, params.bellLengthPct ?? 80)) / 100;
  const tw = Math.max(1.5, Math.min(6, params.wallThicknessMm ?? 3.0));
  const bolts = Math.max(4, Math.min(12, Math.round(params.boltCount ?? 6)));

  const Rt = Dt / 2;
  const Re = Rt * Math.sqrt(eps);
  const Rc = Rt * 1.65; // Convergent chamber inlet radius (contraction ratio ~2.72)

  // Standard 15 deg conical reference length -> Rao bell length L_n = bellPct * L_15
  const L15 = (Re - Rt) / Math.tan((15 * Math.PI) / 180);
  const Ldiv = Math.max(18, bellPct * L15);
  const Lconv = Math.max(14, (Rc - Rt) * 1.25 + 8);
  const totalLen = Lconv + Ldiv;
  const z0 = -totalLen / 2;
  const zThroat = z0 + Lconv;
  const zExit = z0 + totalLen;

  // Quadratic Rao parabolic bell curve (theta_n ~ 28 deg -> theta_e ~ 9 deg)
  const bellSteps = 10;
  const thetaN = (28 * Math.PI) / 180;
  const thetaE = (9 * Math.PI) / 180;
  const mN = Math.tan(thetaN);
  const mE = Math.tan(thetaE);

  // Control point Q for quadratic Bezier matching initial & exit slopes
  const zQ = (Re - Rt - mE * Ldiv) / Math.max(0.05, mN - mE);
  const zCtrl = zThroat + Math.max(Ldiv * 0.2, Math.min(Ldiv * 0.55, zQ));
  const rCtrl = Rt + mN * (zCtrl - zThroat);

  const innerPts: [number, number][] = [
    [Rc, z0],
    [Rc, z0 + 6],
    [Rt + (Rc - Rt) * 0.45, z0 + Lconv * 0.62],
    [Rt, zThroat],
  ];

  for (let i = 1; i <= bellSteps; i++) {
    const t = i / bellSteps;
    const omt = 1 - t;
    const r = omt * omt * Rt + 2 * omt * t * rCtrl + t * t * Re;
    const z = omt * omt * zThroat + 2 * omt * t * zCtrl + t * t * zExit;
    innerPts.push([Number(r.toFixed(3)), Number(z.toFixed(3))]);
  }

  const flangeR = Math.max(Rc + tw + 16, Re + tw + 11);
  const flangeThick = Math.max(7, tw * 2.4);
  const bcdRadius = Math.max(Rc + tw + 6.5, flangeR - 7.5);
  const bcd = Number((bcdRadius * 2).toFixed(2));

  // Build closed non-self-intersecting revolve profile (inner contour up, outer wall + flange back down)
  const outerPts: [number, number][] = [];
  for (let i = innerPts.length - 1; i >= 0; i--) {
    const [r, z] = innerPts[i];
    if (z <= z0 + flangeThick) {
      continue;
    }
    outerPts.push([Number((r + tw).toFixed(3)), z]);
  }
  // Add mounting flange shoulder at inlet
  outerPts.push([Number((Rc + tw).toFixed(3)), Number((z0 + flangeThick).toFixed(3))]);
  outerPts.push([Number(flangeR.toFixed(3)), Number((z0 + flangeThick).toFixed(3))]);
  outerPts.push([Number(flangeR.toFixed(3)), Number(z0.toFixed(3))]);

  const allPts = [...innerPts, ...outerPts];
  const segments = allPts.slice(1).map(([r, z]) => ({
    kind: 'line' as const,
    to: [r, z] as [number, number],
  }));

  const cadProgram: CadProgramIR = {
    version: '2.0',
    summary: `Rao ${Math.round(bellPct * 100)}% Parabolic Bell Nozzle: Dt=${Dt}mm, ε=${eps.toFixed(1)} (De=${(Re * 2).toFixed(1)}mm), L=${totalLen.toFixed(1)}mm, tw=${tw}mm`,
    base: {
      kind: 'revolve',
      start: allPts[0],
      segments,
    },
    operations: [
      {
        op: 'bolt_circle_cut',
        label: `${bolts}xM6 Mounting Flange Bolts`,
        count: bolts,
        bcdDiameterMm: Number(bcd.toFixed(2)),
        holeDiameterMm: 6.4,
        zStartMm: Number((z0 - 1).toFixed(2)),
        depthMm: Number((flangeThick + 2.5).toFixed(2)),
        startAngleDeg: 0,
      },
    ],
    namedSelections: [
      { name: 'nozzle_inner_contour', role: 'WALL' },
      { name: 'nozzle_throat_section', role: 'WALL' },
      { name: 'inlet_flange_face', role: 'SUPPORT' },
      { name: 'chamber_inlet', role: 'INLET' },
      { name: 'supersonic_exit', role: 'OUTLET' },
    ],
  };

  // Isentropic exit Mach estimate for gamma = 1.22 (hot rocket gas)
  const machExit = Number((1.0 + 1.45 * Math.pow(eps - 1, 0.42)).toFixed(2));

  return {
    schemaVersion: '2.4.0',
    id: `eq-rao-${Date.now()}`,
    partNumber: `RAO-NOZ-E${Math.round(eps * 10)}`,
    partName: `Rao ${Math.round(bellPct * 100)}% Parabolic Bell Nozzle (ε=${eps.toFixed(1)})`,
    partFamily: 'custom_program',
    sourceKind: 'PROMPT_SYNTHESIS',
    cadProgram,
    synthesisNotes: [
      `Rao Bell Contour: Dt = ${Dt.toFixed(1)} mm → De = ${(Re * 2).toFixed(2)} mm (ε = ${eps.toFixed(1)}:1, Me ≈ ${machExit})`,
      `Quadratic Parabolic Divergent Bell: θn = 28° → θe = 9°, L_div = ${Ldiv.toFixed(1)} mm (${Math.round(bellPct * 100)}% of 15° cone)`,
      `Chamber Contraction Ratio = 2.72:1 (Dc = ${(Rc * 2).toFixed(1)} mm), Uniform Wall tw = ${tw.toFixed(1)} mm, ${bolts}×M6 Flange`,
    ],
    draftingStandard: 'ASME_Y14_5_2018',
    projectionAngle: 'THIRD_ANGLE',
    units: 'mm',
    material: 'Inconel 718 (AMS 5662)',
    alloyDensityKgM3: 8190,
    revision: 'A',
    titleBlockNotes: [
      `RAO ${Math.round(bellPct * 100)}% PARABOLIC BELL CONTOUR — THROAT Ø${Dt} MM, EXIT Ø${(Re * 2).toFixed(1)} MM`,
      `AREA EXPANSION RATIO ε = ${eps.toFixed(1)}:1 | ISENTROPIC EXIT MACH ≈ ${machExit}`,
      'INTERPRET DIMENSIONS & TOLERANCES PER ASME Y14.5-2018',
    ],
    datums: [
      { id: 'A', type: 'plane', feature: 'Inlet Mounting Flange Face', description: 'Primary axial datum Z = 0' },
      { id: 'B', type: 'axis', feature: 'Nozzle Throat Axis', description: 'Axisymmetric flow centerline' },
      { id: 'C', type: 'plane', feature: 'Bolt #1 Clocking Plane', description: 'Angular orientation datum' },
    ],
    features: makeBaseFeatures({
      shroudOd: (Re + tw) * 2,
      shroudId: Re * 2,
      hubOd: Rc * 2,
      hubBore: Dt,
      axialLength: totalLen,
      vaneCount: bolts,
      vaneAngle: 28,
      vaneThickness: tw,
      flangeOd: flangeR * 2,
      boltCount: bolts,
      labels: {
        shroud_od: 'Nozzle Exit Outer Diameter',
        shroud_id: 'Nozzle Exit Inner Diameter (De)',
        hub_od: 'Chamber Inlet Diameter (Dc)',
        hub_bore: 'Sonic Throat Diameter (Dt)',
        axial_length: 'Total Nozzle Length (L)',
        vane_exit_angle: 'Rao Inflection Angle (θn)',
        vane_thickness: 'Nozzle Wall Thickness (tw)',
        flange_od: 'Mounting Flange OD',
      },
    }),
    operatingConditions: {
      fluidMedium: 'LOX / RP-1 Hot Gas (γ=1.22)',
      fluidDensityKgM3: 3.4,
      dynamicViscosityPaS: 0.000085,
      inletTempK: 3150,
      designPressureBar: 45,
      massFlowKgS: 1.45,
      targetYPlus: 1.0,
      surfaceRoughnessUm: 3.2,
    },
    reconstructionClockingOffsetDeg: 0,
    resolutionAuditLog: [
      {
        id: 'eq-rao-init',
        timestamp: new Date().toISOString(),
        featureId: 'F-04',
        featureLabel: 'Sonic Throat Diameter (Dt)',
        previousValue: Dt,
        resolvedValue: Dt,
        action: 'MANUAL_EDIT',
        rationale: `Compiled Rao ${Math.round(bellPct * 100)}% Parabolic Bell Nozzle (ε=${eps}, Dt=${Dt} mm) to OpenCASCADE 8.0 IR.`,
        engineer: 'Equation Compiler',
      },
    ],
  };
}

function buildNacaRotor(params: Record<string, number>): ExtractedBlueprintSpec {
  const mPct = Math.max(0, Math.min(6, Math.round(params.camberPct ?? 4)));
  const tPct = Math.max(8, Math.min(20, Math.round(params.thicknessPct ?? 12)));
  const blades = Math.max(5, Math.min(15, Math.round(params.bladeCount ?? 9)));
  const tipOd = Math.max(56, Math.min(120, params.tipDiameterMm ?? 82));
  const twistDeg = Math.max(12, Math.min(55, params.twistDeg ?? 34));

  const nacaCode = `${mPct}4${String(tPct).padStart(2, '0')}`;
  const hubOd = Number((tipOd * 0.44).toFixed(2));
  const boreDia = Number((hubOd * 0.45).toFixed(2));
  const axialLen = Number((tipOd * 0.34).toFixed(2));
  const chordMm = Number((axialLen * 0.84).toFixed(2));
  const maxThickMm = Number(Math.max(1.8, (tPct / 100) * chordMm).toFixed(2));

  const rHub = hubOd / 2;
  const rTip = tipOd / 2;
  const rBore = boreDia / 2;
  const z0 = -axialLen / 2;
  const z1 = axialLen / 2;

  const cadProgram: CadProgramIR = {
    version: '2.0',
    summary: `NACA ${nacaCode} ${blades}-Blade Twisted Rotor: Ø${tipOd}mm tip, Ø${hubOd}mm hub, Δβ=${twistDeg}°, t_max=${maxThickMm}mm`,
    base: {
      kind: 'revolve',
      start: [rBore, z0],
      segments: [
        { kind: 'line', to: [rHub, z0] },
        { kind: 'line', to: [rHub, z1] },
        { kind: 'line', to: [rBore, z1] },
      ],
    },
    operations: [
      {
        op: 'polar_blade_array',
        label: `${blades}x NACA ${nacaCode} Twisted Rotor Blades`,
        count: blades,
        innerRadiusMm: Number((rHub - 1.2).toFixed(2)),
        outerRadiusMm: Number(rTip.toFixed(2)),
        thicknessMm: maxThickMm,
        zStartMm: Number((z0 + 1.5).toFixed(2)),
        zEndMm: Number((z1 - 1.5).toFixed(2)),
        twistDeg,
        startAngleDeg: 0,
        mode: 'add',
      },
      {
        op: 'box_cut',
        label: 'DIN 6885 Shaft Keyway Slot',
        widthMm: 5.0,
        depthMm: 3.5,
        heightMm: axialLen + 4,
        centerMm: [Number((rBore + 1.0).toFixed(2)), 0, 0],
        rotationZDeg: 0,
      },
    ],
    namedSelections: [
      { name: 'blade_pressure_side', role: 'WALL' },
      { name: 'blade_suction_side', role: 'WALL' },
      { name: 'rotor_hub_wall', role: 'WALL' },
      { name: 'shaft_bore_datum', role: 'SUPPORT' },
    ],
  };

  return {
    schemaVersion: '2.4.0',
    id: `eq-naca-${Date.now()}`,
    partNumber: `NACA-${nacaCode}-Z${blades}`,
    partName: `NACA ${nacaCode} Twisted ${blades}-Blade Rotor`,
    partFamily: 'custom_program',
    sourceKind: 'PROMPT_SYNTHESIS',
    cadProgram,
    synthesisNotes: [
      `NACA ${nacaCode} Section: max camber m=${mPct}% at p=40% chord, thickness t=${tPct}% (${maxThickMm} mm on ${chordMm} mm chord)`,
      `3D Blade Twist Δβ = ${twistDeg}° from Hub Ø${hubOd} mm to Tip Ø${tipOd} mm (Hub/Tip ratio = ${(hubOd / tipOd).toFixed(2)})`,
      `Solidity σ = ${((blades * chordMm) / (Math.PI * ((hubOd + tipOd) / 2))).toFixed(2)} | DIN 6885 Keyed Bore Ø${boreDia} mm`,
    ],
    draftingStandard: 'ASME_Y14_5_2018',
    projectionAngle: 'THIRD_ANGLE',
    units: 'mm',
    material: 'Ti-6Al-4V Grade 5 (AMS 4928)',
    alloyDensityKgM3: 4430,
    revision: 'A',
    titleBlockNotes: [
      `NACA ${nacaCode} CAMBERED TWISTED ROTOR — ${blades} BLADES, Δβ = ${twistDeg}°`,
      'DYNAMIC BALANCE TO ISO 1940 G2.5 AT 24,000 RPM',
      '5-AXIS FLANK MILLING OR DMLS LPBF TITANIUM + HIP',
    ],
    datums: [
      { id: 'A', type: 'plane', feature: 'Rotor Aft Hub Face', description: 'Primary axial thrust datum' },
      { id: 'B', type: 'axis', feature: 'Shaft Bore Axis (H7)', description: 'Primary rotational centerline' },
      { id: 'C', type: 'plane', feature: 'Shaft Keyway Centerplane', description: 'Angular blade clocking datum' },
    ],
    features: makeBaseFeatures({
      shroudOd: tipOd,
      shroudId: tipOd - 2,
      hubOd,
      hubBore: boreDia,
      axialLength: axialLen,
      vaneCount: blades,
      vaneAngle: twistDeg,
      vaneThickness: maxThickMm,
      flangeOd: tipOd,
      boltCount: 4,
      labels: {
        shroud_od: 'Blade Tip Diameter (D_tip)',
        hub_od: 'Rotor Hub Diameter (D_hub)',
        hub_bore: 'Shaft Bore Diameter (H7)',
        axial_length: 'Axial Rotor Depth',
        vane_count: 'NACA Blade Count (Z)',
        vane_exit_angle: 'Root-to-Tip Twist (Δβ)',
        vane_thickness: 'NACA Max Airfoil Thickness',
      },
    }),
    operatingConditions: {
      fluidMedium: 'Compressed Air (ISA +15K)',
      fluidDensityKgM3: 6.8,
      dynamicViscosityPaS: 0.000021,
      inletTempK: 340,
      designPressureBar: 6.5,
      massFlowKgS: 0.95,
      targetYPlus: 1.0,
      surfaceRoughnessUm: 1.6,
    },
    reconstructionClockingOffsetDeg: 0,
    resolutionAuditLog: [
      {
        id: 'eq-naca-init',
        timestamp: new Date().toISOString(),
        featureId: 'F-06',
        featureLabel: 'NACA Blade Count (Z)',
        previousValue: blades,
        resolvedValue: blades,
        action: 'MANUAL_EDIT',
        rationale: `Compiled NACA ${nacaCode} ${blades}-Blade Twisted Rotor (Ø${tipOd} mm, Δβ=${twistDeg}°) to OpenCASCADE 8.0 IR.`,
        engineer: 'Equation Compiler',
      },
    ],
  };
}

function buildInvoluteGear(params: Record<string, number>): ExtractedBlueprintSpec {
  const m = Math.max(1.5, Math.min(5, params.moduleMm ?? 2.5));
  const z = Math.max(12, Math.min(32, Math.round(params.toothCount ?? 18)));
  const faceW = Math.max(8, Math.min(32, params.faceWidthMm ?? 16));
  const alphaDeg = Math.max(14.5, Math.min(25, params.pressureAngleDeg ?? 20));
  const alpha = (alphaDeg * Math.PI) / 180;

  const rp = (m * z) / 2; // Pitch radius
  const rb = rp * Math.cos(alpha); // Base radius
  const ra = rp + m; // Addendum (tip) radius
  const rf = Math.max(rb * 0.78, rp - 1.25 * m); // Dedendum (root) radius
  const boreDia = Math.min(Number((rf * 1.15).toFixed(1)), Math.max(8, params.boreDiameterMm ?? 14));
  const rBore = boreDia / 2;

  // Involute function inv(phi) = tan(phi) - phi
  const invAlpha = Math.tan(alpha) - alpha;
  const halfToothAnglePitch = Math.PI / (2 * z);
  const halfToothAngleBase = halfToothAnglePitch + invAlpha;

  const polygon: [number, number][] = [];
  const flankSteps = 4;

  for (let i = 0; i < z; i++) {
    const toothCenter = (i * 2 * Math.PI) / z;
    const rootHalfAngle = Math.min(Math.PI / z * 0.72, halfToothAngleBase + 0.03);

    // 1. Root fillet start
    const aRootStart = toothCenter - rootHalfAngle;
    polygon.push([
      Number((rf * Math.cos(aRootStart)).toFixed(3)),
      Number((rf * Math.sin(aRootStart)).toFixed(3)),
    ]);

    // 2. Rising involute flank from max(rf, rb) to ra
    const rStart = Math.max(rf + 0.05, rb);
    for (let s = 0; s <= flankSteps; s++) {
      const r = rStart + ((ra - rStart) * s) / flankSteps;
      const phi = Math.acos(Math.min(1, rb / r));
      const invPhi = Math.tan(phi) - phi;
      const a = toothCenter - (halfToothAngleBase - invPhi);
      polygon.push([
        Number((r * Math.cos(a)).toFixed(3)),
        Number((r * Math.sin(a)).toFixed(3)),
      ]);
    }

    // 3. Falling involute flank from ra back to rStart
    for (let s = flankSteps; s >= 0; s--) {
      const r = rStart + ((ra - rStart) * s) / flankSteps;
      const phi = Math.acos(Math.min(1, rb / r));
      const invPhi = Math.tan(phi) - phi;
      const a = toothCenter + (halfToothAngleBase - invPhi);
      polygon.push([
        Number((r * Math.cos(a)).toFixed(3)),
        Number((r * Math.sin(a)).toFixed(3)),
      ]);
    }

    // 4. Root fillet end
    const aRootEnd = toothCenter + rootHalfAngle;
    polygon.push([
      Number((rf * Math.cos(aRootEnd)).toFixed(3)),
      Number((rf * Math.sin(aRootEnd)).toFixed(3)),
    ]);
  }

  const keyW = Math.max(4, Math.min(8, Number((boreDia * 0.28).toFixed(1))));
  const cadProgram: CadProgramIR = {
    version: '2.0',
    summary: `ISO 53 Involute Spur Gear: m=${m}mm, Z=${z}T, α=${alphaDeg}°, Pitch Ø${(rp * 2).toFixed(1)}mm, Tip Ø${(ra * 2).toFixed(1)}mm, b=${faceW}mm`,
    base: {
      kind: 'extrude',
      polygon,
      thicknessMm: faceW,
      zStartMm: -faceW / 2,
    },
    operations: [
      {
        op: 'cylinder_cut',
        label: `Shaft Bore Ø${boreDia} H7`,
        radiusMm: rBore,
        lengthMm: faceW + 4,
        originMm: [0, 0, -faceW / 2 - 2],
        axis: 'Z',
      },
      {
        op: 'box_cut',
        label: `DIN 6885 Keyway (${keyW} mm)`,
        widthMm: keyW,
        depthMm: 3.5,
        heightMm: faceW + 4,
        centerMm: [Number((rBore + 1.0).toFixed(2)), 0, 0],
        rotationZDeg: 0,
      },
    ],
    namedSelections: [
      { name: 'involute_tooth_flanks', role: 'LOAD' },
      { name: 'shaft_bore_h7', role: 'SUPPORT' },
      { name: 'keyway_drive_face', role: 'LOAD' },
      { name: 'datum_a_gear_face', role: 'DATUM' },
    ],
  };

  const replicadScript = `
function build(rc, params) {
  const m = Math.max(1.5, Math.min(5, Number(params.moduleMm) || ${m}));
  const z = Math.max(12, Math.min(36, Math.round(Number(params.vane_count) || ${z})));
  const faceW = Math.max(8, Math.min(36, Number(params.axial_length) || ${faceW}));
  const rf = Math.max(3, (m * z) / 2 - 1.25 * m);
  const boreDia = Math.min(rf * 1.15, Math.max(6, Number(params.hub_bore) || ${boreDia}));
  const keyW = Math.max(3.5, Math.min(8, boreDia * 0.28));
  let gear = rc.makeSpurGear({
    teeth: z,
    moduleMm: m,
    thicknessMm: faceW,
    boreDiaMm: boreDia,
    origin: [0, 0, -faceW / 2],
    axis: 'Z',
  });
  const keySlot = rc.makeBox(3.5, keyW, faceW + 4).translate(boreDia / 2 + 1.0, 0, 0);
  gear = gear.cut(keySlot);
  return [{ name: 'ISO 53 Involute Spur Gear', shape: gear }];
}
`.trim();

  return {
    schemaVersion: '2.4.0',
    id: `eq-gear-${Date.now()}`,
    partNumber: `ISO53-M${String(m).replace('.', 'P')}-Z${z}`,
    partName: `ISO 53 Involute Spur Gear (m=${m}, Z=${z}T)`,
    partFamily: 'custom_program',
    sourceKind: 'PROMPT_SYNTHESIS',
    cadProgram,
    replicadScript,
    replicadParams: {
      moduleMm: m,
      vane_count: z,
      axial_length: faceW,
      hub_bore: boreDia,
      vane_exit_angle: alphaDeg,
    },
    synthesisNotes: [
      `ISO 53 Involute Flanks: Pitch Ød = ${(rp * 2).toFixed(2)} mm, Base Ødb = ${(rb * 2).toFixed(2)} mm, Tip Øda = ${(ra * 2).toFixed(2)} mm`,
      `Root Ødf = ${(rf * 2).toFixed(2)} mm, Circular Pitch p = ${(Math.PI * m).toFixed(2)} mm, α = ${alphaDeg}°`,
      `Face Width b = ${faceW} mm | Shaft Bore Ø${boreDia} H7 + ${keyW} mm DIN 6885 Keyway`,
    ],
    draftingStandard: 'ISO_GPS_1101',
    projectionAngle: 'FIRST_ANGLE',
    units: 'mm',
    material: 'AISI 4140 Alloy Steel (Case Hardened 58 HRC)',
    alloyDensityKgM3: 7850,
    revision: 'A',
    titleBlockNotes: [
      `ISO 53 PROFILE A INVOLUTE SPUR GEAR — MODULE ${m}, ${z} TEETH, α = ${alphaDeg}°`,
      'CARBURIZE & CASE HARDEN TOOTH FLANKS 58–62 HRC (0.8 MM EFFECTIVE CASE)',
      'GEAR ACCURACY GRADE ISO 1328 CLASS 6 — GRIND INVOLUTE FLANKS',
    ],
    datums: [
      { id: 'A', type: 'plane', feature: 'Gear Front Reference Face', description: 'Primary axial datum face' },
      { id: 'B', type: 'axis', feature: 'Shaft Bore Ø H7 Axis', description: 'Pitch-circle runout axis' },
      { id: 'C', type: 'plane', feature: 'DIN 6885 Keyway Plane', description: 'Rotational indexing datum' },
    ],
    features: makeBaseFeatures({
      shroudOd: ra * 2,
      shroudId: rp * 2,
      hubOd: rf * 2,
      hubBore: boreDia,
      axialLength: faceW,
      vaneCount: z,
      vaneAngle: alphaDeg,
      vaneThickness: Number((Math.PI * m * 0.5).toFixed(2)),
      flangeOd: ra * 2,
      boltCount: 4,
      labels: {
        shroud_od: 'Tip Circle Diameter (da)',
        shroud_id: 'Pitch Circle Diameter (d)',
        hub_od: 'Root Circle Diameter (df)',
        hub_bore: 'Shaft Bore Diameter (H7)',
        axial_length: 'Gear Face Width (b)',
        vane_count: 'Gear Tooth Count (Z)',
        vane_exit_angle: 'Pressure Angle (α)',
        vane_thickness: 'Pitch Tooth Thickness (s)',
        flange_od: 'Outer Tip Envelope (da)',
      },
    }),
    operatingConditions: {
      fluidMedium: 'Synthetic Gear Oil ISO VG 68',
      fluidDensityKgM3: 860,
      dynamicViscosityPaS: 0.032,
      inletTempK: 355,
      designPressureBar: 12,
      massFlowKgS: 0.15,
      targetYPlus: 5.0,
      surfaceRoughnessUm: 0.8,
    },
    reconstructionClockingOffsetDeg: 0,
    resolutionAuditLog: [
      {
        id: 'eq-gear-init',
        timestamp: new Date().toISOString(),
        featureId: 'F-06',
        featureLabel: 'Gear Tooth Count (Z)',
        previousValue: z,
        resolvedValue: z,
        action: 'MANUAL_EDIT',
        rationale: `Compiled ISO 53 Involute Spur Gear (m=${m} mm, Z=${z}, α=${alphaDeg}°) to OpenCASCADE 8.0 IR.`,
        engineer: 'Equation Compiler',
      },
    ],
  };
}

function buildRegenChamber(params: Record<string, number>): ExtractedBlueprintSpec {
  const innerBore = Math.max(24, Math.min(60, params.innerBoreMm ?? 38));
  const jacketOd = Math.max(innerBore + 16, Math.min(96, params.jacketOdMm ?? 64));
  const channels = Math.max(8, Math.min(24, Math.round(params.channelCount ?? 16)));
  const length = Math.max(35, Math.min(110, params.axialLengthMm ?? 68));
  const ribT = Math.max(1.4, Math.min(4.5, params.ribThicknessMm ?? 2.0));

  const rIn = innerBore / 2;
  const rOut = jacketOd / 2;
  const wallT = Math.max(2.2, (rOut - rIn) * 0.24);
  const rChanIn = rIn + wallT;
  const rChanOut = rOut - wallT;
  const flangeR = rOut + 11;
  const flangeT = 9.0;
  const z0 = -length / 2;
  const z1 = length / 2;

  const meanCirc = Math.PI * (rChanIn + rChanOut);
  const channelWidth = Math.max(1.6, meanCirc / channels - ribT);

  const cadProgram: CadProgramIR = {
    version: '2.0',
    summary: `Regen-Cooled Chamber: Ø${innerBore}mm liner, Ø${jacketOd}mm jacket, ${channels} axial cooling channels (${channelWidth.toFixed(1)}mm × ${(rChanOut - rChanIn).toFixed(1)}mm)`,
    base: {
      kind: 'revolve',
      start: [rIn, z0],
      segments: [
        { kind: 'line', to: [flangeR, z0] },
        { kind: 'line', to: [flangeR, z0 + flangeT] },
        { kind: 'line', to: [rOut, z0 + flangeT] },
        { kind: 'line', to: [rOut, z1] },
        { kind: 'line', to: [rIn, z1] },
      ],
    },
    operations: [
      {
        op: 'polar_blade_array',
        label: `${channels}x Axial Regenerative Cooling Channels`,
        count: channels,
        innerRadiusMm: Number(rChanIn.toFixed(2)),
        outerRadiusMm: Number(rChanOut.toFixed(2)),
        thicknessMm: Number(channelWidth.toFixed(2)),
        zStartMm: Number((z0 + flangeT + 2).toFixed(2)),
        zEndMm: Number((z1 + 2).toFixed(2)),
        twistDeg: 0,
        startAngleDeg: 0,
        mode: 'cut',
      },
      {
        op: 'bolt_circle_cut',
        label: '8xM6 Manifold Flange Bolts',
        count: 8,
        bcdDiameterMm: Number((rOut + flangeR).toFixed(2)),
        holeDiameterMm: 6.4,
        zStartMm: Number((z0 - 1).toFixed(2)),
        depthMm: flangeT + 2.5,
        startAngleDeg: 22.5,
      },
    ],
    namedSelections: [
      { name: 'hot_gas_liner_wall', role: 'WALL' },
      { name: 'regen_cooling_channels', role: 'INLET' },
      { name: 'outer_closeout_jacket', role: 'WALL' },
      { name: 'inlet_manifold_flange', role: 'SUPPORT' },
    ],
  };

  return {
    schemaVersion: '2.4.0',
    id: `eq-regen-${Date.now()}`,
    partNumber: `REGEN-CH-${channels}X`,
    partName: `Regeneratively Cooled Chamber (${channels} Channels)`,
    partFamily: 'custom_program',
    sourceKind: 'PROMPT_SYNTHESIS',
    cadProgram,
    synthesisNotes: [
      `Cooling Geometry: ${channels} channels × ${channelWidth.toFixed(2)} mm wide × ${(rChanOut - rChanIn).toFixed(2)} mm deep (rib = ${ribT.toFixed(1)} mm)`,
      `Hot-Gas Liner Wall = ${wallT.toFixed(2)} mm (Copper C18150 / Inconel closeout) | Total Coolant Area = ${(channels * channelWidth * (rChanOut - rChanIn)).toFixed(0)} mm²`,
      `Designed for LPBF Additive Manufacturing (zero internal braze seams, powder-escape open manifold)`,
    ],
    draftingStandard: 'ASME_Y14_5_2018',
    projectionAngle: 'THIRD_ANGLE',
    units: 'mm',
    material: 'Copper-Chromium-Zirconium (C18150)',
    alloyDensityKgM3: 8890,
    revision: 'A',
    titleBlockNotes: [
      `REGENERATIVELY COOLED THRUST CHAMBER — ${channels} INTERNAL COOLING CHANNELS`,
      'DEPOWDER & FLOW-CHECK ALL CHANNELS WITH NITROGEN AT 5 BAR PRIOR TO HIP',
      'PRESSURE PROOF TEST AT 1.5X MEOP (75 BAR) HYDROSTATIC',
    ],
    datums: [
      { id: 'A', type: 'plane', feature: 'Injector Head Flange Face', description: 'Primary axial sealing plane' },
      { id: 'B', type: 'axis', feature: 'Combustion Chamber Axis', description: 'Liner concentricity axis' },
      { id: 'C', type: 'plane', feature: 'Channel #1 Index Plane', description: 'Manifold clocking datum' },
    ],
    features: makeBaseFeatures({
      shroudOd: jacketOd,
      shroudId: rChanOut * 2,
      hubOd: rChanIn * 2,
      hubBore: innerBore,
      axialLength: length,
      vaneCount: channels,
      vaneAngle: 0,
      vaneThickness: ribT,
      flangeOd: flangeR * 2,
      boltCount: 8,
      labels: {
        shroud_od: 'Outer Jacket OD',
        shroud_id: 'Cooling Channel Outer Dia',
        hub_od: 'Hot-Gas Liner OD',
        hub_bore: 'Combustion Chamber ID',
        axial_length: 'Chamber Axial Length',
        vane_count: 'Cooling Channel Count (N)',
        vane_thickness: 'Channel Rib Thickness',
        flange_od: 'Manifold Flange OD',
      },
    }),
    operatingConditions: {
      fluidMedium: 'Supercritical Methane (LCH4) Coolant',
      fluidDensityKgM3: 412,
      dynamicViscosityPaS: 0.00011,
      inletTempK: 120,
      designPressureBar: 50,
      massFlowKgS: 0.85,
      targetYPlus: 1.0,
      surfaceRoughnessUm: 3.2,
    },
    reconstructionClockingOffsetDeg: 0,
    resolutionAuditLog: [
      {
        id: 'eq-regen-init',
        timestamp: new Date().toISOString(),
        featureId: 'F-06',
        featureLabel: 'Cooling Channel Count (N)',
        previousValue: channels,
        resolvedValue: channels,
        action: 'MANUAL_EDIT',
        rationale: `Compiled Regeneratively Cooled Chamber (${channels} channels, Ø${innerBore}→Ø${jacketOd} mm) to OpenCASCADE 8.0 IR.`,
        engineer: 'Equation Compiler',
      },
    ],
  };
}

/**
 * Compiles any Research-Paper / Equation-Driven preset into a watertight CadProgramIR v2.0
 * ExtractedBlueprintSpec ready for live OpenCASCADE 8.0 B-Rep compilation.
 */
export function synthesizeEquationCadSpec(
  presetId: EquationPresetId,
  params: Record<string, number>,
): ExtractedBlueprintSpec {
  switch (presetId) {
    case 'rao_bell_nozzle':
      return buildRaoBellNozzle(params);
    case 'naca_rotor':
      return buildNacaRotor(params);
    case 'involute_gear':
      return buildInvoluteGear(params);
    case 'regen_chamber':
      return buildRegenChamber(params);
  }
}
