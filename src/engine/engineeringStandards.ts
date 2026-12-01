/**
 * HelixCAD Aero — Pillar 2: Authentic Engineering Standards Library & Sheet-Metal K-Factor Engine
 *
 * Provides zero-guesswork mechanical standards tables:
 * - ASME B16.5 Class 150 & Class 300 Pipe Flanges
 * - DIN 2576 PN10 / ISO 7005-1 Metric Plate Flanges
 * - ISO 15 / ISO 286 Deep-Groove Ball Bearings (6000 / 6200 / 6300 series) + H7 / k6 fits
 * - ISO 4762 Socket Head Cap Screw (SHCS) & ISO 4032 Hex Nut dimensions & counterbores
 * - True Sheet-Metal Bend Allowance, Bend Deduction, K-Factor Neutral Axis & Flat-Pattern Solver
 */

export interface StandardFlangeSpec {
  standard: 'ASME_B16_5' | 'DIN_2576';
  designation: string;
  nominalSize: string;
  pressureClass: string;
  outerDiameterMm: number;
  thicknessMm: number;
  boreMm: number;
  pcdMm: number;
  boltCount: number;
  boltHoleDiaMm: number;
  boltMetric: string;
  raisedFaceOdMm?: number;
  raisedFaceHeightMm?: number;
}

export const ASME_B16_5_CLASS_150: Record<string, StandardFlangeSpec> = {
  '1': {
    standard: 'ASME_B16_5',
    designation: 'ASME B16.5 NPS 1" Class 150',
    nominalSize: 'NPS 1"',
    pressureClass: 'Class 150',
    outerDiameterMm: 108.0,
    thicknessMm: 14.3,
    boreMm: 34.5,
    pcdMm: 79.4,
    boltCount: 4,
    boltHoleDiaMm: 15.9,
    boltMetric: 'M12',
    raisedFaceOdMm: 50.8,
    raisedFaceHeightMm: 1.6,
  },
  '1.5': {
    standard: 'ASME_B16_5',
    designation: 'ASME B16.5 NPS 1-1/2" Class 150',
    nominalSize: 'NPS 1.5"',
    pressureClass: 'Class 150',
    outerDiameterMm: 127.0,
    thicknessMm: 17.5,
    boreMm: 49.5,
    pcdMm: 98.4,
    boltCount: 4,
    boltHoleDiaMm: 15.9,
    boltMetric: 'M12',
    raisedFaceOdMm: 73.0,
    raisedFaceHeightMm: 1.6,
  },
  '2': {
    standard: 'ASME_B16_5',
    designation: 'ASME B16.5 NPS 2" Class 150',
    nominalSize: 'NPS 2"',
    pressureClass: 'Class 150',
    outerDiameterMm: 152.4,
    thicknessMm: 19.1,
    boreMm: 62.0,
    pcdMm: 120.7,
    boltCount: 4,
    boltHoleDiaMm: 19.1,
    boltMetric: 'M16',
    raisedFaceOdMm: 92.1,
    raisedFaceHeightMm: 1.6,
  },
  '3': {
    standard: 'ASME_B16_5',
    designation: 'ASME B16.5 NPS 3" Class 150',
    nominalSize: 'NPS 3"',
    pressureClass: 'Class 150',
    outerDiameterMm: 190.5,
    thicknessMm: 23.8,
    boreMm: 90.7,
    pcdMm: 152.4,
    boltCount: 4,
    boltHoleDiaMm: 19.1,
    boltMetric: 'M16',
    raisedFaceOdMm: 127.0,
    raisedFaceHeightMm: 1.6,
  },
  '4': {
    standard: 'ASME_B16_5',
    designation: 'ASME B16.5 NPS 4" Class 150',
    nominalSize: 'NPS 4"',
    pressureClass: 'Class 150',
    outerDiameterMm: 228.6,
    thicknessMm: 23.8,
    boreMm: 116.1,
    pcdMm: 190.5,
    boltCount: 8,
    boltHoleDiaMm: 19.1,
    boltMetric: 'M16',
    raisedFaceOdMm: 157.2,
    raisedFaceHeightMm: 1.6,
  },
  '6': {
    standard: 'ASME_B16_5',
    designation: 'ASME B16.5 NPS 6" Class 150',
    nominalSize: 'NPS 6"',
    pressureClass: 'Class 150',
    outerDiameterMm: 279.4,
    thicknessMm: 25.4,
    boreMm: 170.7,
    pcdMm: 241.3,
    boltCount: 8,
    boltHoleDiaMm: 22.2,
    boltMetric: 'M20',
    raisedFaceOdMm: 215.9,
    raisedFaceHeightMm: 1.6,
  },
};

export const ASME_B16_5_CLASS_300: Record<string, StandardFlangeSpec> = {
  '2': {
    standard: 'ASME_B16_5',
    designation: 'ASME B16.5 NPS 2" Class 300',
    nominalSize: 'NPS 2"',
    pressureClass: 'Class 300',
    outerDiameterMm: 165.1,
    thicknessMm: 22.2,
    boreMm: 62.0,
    pcdMm: 127.0,
    boltCount: 8,
    boltHoleDiaMm: 19.1,
    boltMetric: 'M16',
    raisedFaceOdMm: 92.1,
    raisedFaceHeightMm: 1.6,
  },
  '3': {
    standard: 'ASME_B16_5',
    designation: 'ASME B16.5 NPS 3" Class 300',
    nominalSize: 'NPS 3"',
    pressureClass: 'Class 300',
    outerDiameterMm: 209.6,
    thicknessMm: 28.6,
    boreMm: 90.7,
    pcdMm: 168.3,
    boltCount: 8,
    boltHoleDiaMm: 22.2,
    boltMetric: 'M20',
    raisedFaceOdMm: 127.0,
    raisedFaceHeightMm: 1.6,
  },
  '4': {
    standard: 'ASME_B16_5',
    designation: 'ASME B16.5 NPS 4" Class 300',
    nominalSize: 'NPS 4"',
    pressureClass: 'Class 300',
    outerDiameterMm: 254.0,
    thicknessMm: 31.8,
    boreMm: 116.1,
    pcdMm: 200.0,
    boltCount: 8,
    boltHoleDiaMm: 22.2,
    boltMetric: 'M20',
    raisedFaceOdMm: 157.2,
    raisedFaceHeightMm: 1.6,
  },
};

export const DIN_2576_PN10: Record<string, StandardFlangeSpec> = {
  DN25: {
    standard: 'DIN_2576',
    designation: 'DIN 2576 DN25 PN10',
    nominalSize: 'DN25',
    pressureClass: 'PN10',
    outerDiameterMm: 115,
    thicknessMm: 16,
    boreMm: 34.5,
    pcdMm: 85,
    boltCount: 4,
    boltHoleDiaMm: 14,
    boltMetric: 'M12',
  },
  DN40: {
    standard: 'DIN_2576',
    designation: 'DIN 2576 DN40 PN10',
    nominalSize: 'DN40',
    pressureClass: 'PN10',
    outerDiameterMm: 150,
    thicknessMm: 16,
    boreMm: 49.5,
    pcdMm: 110,
    boltCount: 4,
    boltHoleDiaMm: 18,
    boltMetric: 'M16',
  },
  DN50: {
    standard: 'DIN_2576',
    designation: 'DIN 2576 DN50 PN10',
    nominalSize: 'DN50',
    pressureClass: 'PN10',
    outerDiameterMm: 165,
    thicknessMm: 18,
    boreMm: 61.5,
    pcdMm: 125,
    boltCount: 4,
    boltHoleDiaMm: 18,
    boltMetric: 'M16',
  },
  DN65: {
    standard: 'DIN_2576',
    designation: 'DIN 2576 DN65 PN10',
    nominalSize: 'DN65',
    pressureClass: 'PN10',
    outerDiameterMm: 185,
    thicknessMm: 18,
    boreMm: 77.5,
    pcdMm: 145,
    boltCount: 4,
    boltHoleDiaMm: 18,
    boltMetric: 'M16',
  },
  DN80: {
    standard: 'DIN_2576',
    designation: 'DIN 2576 DN80 PN10',
    nominalSize: 'DN80',
    pressureClass: 'PN10',
    outerDiameterMm: 200,
    thicknessMm: 20,
    boreMm: 90.5,
    pcdMm: 160,
    boltCount: 8,
    boltHoleDiaMm: 18,
    boltMetric: 'M16',
  },
  DN100: {
    standard: 'DIN_2576',
    designation: 'DIN 2576 DN100 PN10',
    nominalSize: 'DN100',
    pressureClass: 'PN10',
    outerDiameterMm: 220,
    thicknessMm: 20,
    boreMm: 116.0,
    pcdMm: 180,
    boltCount: 8,
    boltHoleDiaMm: 18,
    boltMetric: 'M16',
  },
  DN150: {
    standard: 'DIN_2576',
    designation: 'DIN 2576 DN150 PN10',
    nominalSize: 'DN150',
    pressureClass: 'PN10',
    outerDiameterMm: 285,
    thicknessMm: 22,
    boreMm: 170.5,
    pcdMm: 240,
    boltCount: 8,
    boltHoleDiaMm: 22,
    boltMetric: 'M20',
  },
};

export interface IsoBearingSpec {
  code: string;
  boreMm: number;
  outerDiameterMm: number;
  widthMm: number;
  housingH7UpperMm: number;
  shaftK6LowerMm: number;
  shaftK6UpperMm: number;
  dynamicLoadKn: number;
}

export const ISO_BALL_BEARINGS: Record<string, IsoBearingSpec> = {
  '608': { code: '608', boreMm: 8, outerDiameterMm: 22, widthMm: 7, housingH7UpperMm: 0.021, shaftK6LowerMm: 0.001, shaftK6UpperMm: 0.01, dynamicLoadKn: 3.45 },
  '6000': { code: '6000', boreMm: 10, outerDiameterMm: 26, widthMm: 8, housingH7UpperMm: 0.021, shaftK6LowerMm: 0.001, shaftK6UpperMm: 0.01, dynamicLoadKn: 4.75 },
  '6002': { code: '6002', boreMm: 15, outerDiameterMm: 32, widthMm: 9, housingH7UpperMm: 0.025, shaftK6LowerMm: 0.001, shaftK6UpperMm: 0.012, dynamicLoadKn: 5.85 },
  '6004': { code: '6004', boreMm: 20, outerDiameterMm: 42, widthMm: 12, housingH7UpperMm: 0.025, shaftK6LowerMm: 0.002, shaftK6UpperMm: 0.015, dynamicLoadKn: 9.95 },
  '6200': { code: '6200', boreMm: 10, outerDiameterMm: 30, widthMm: 9, housingH7UpperMm: 0.021, shaftK6LowerMm: 0.001, shaftK6UpperMm: 0.01, dynamicLoadKn: 5.4 },
  '6201': { code: '6201', boreMm: 12, outerDiameterMm: 32, widthMm: 10, housingH7UpperMm: 0.025, shaftK6LowerMm: 0.001, shaftK6UpperMm: 0.012, dynamicLoadKn: 7.28 },
  '6202': { code: '6202', boreMm: 15, outerDiameterMm: 35, widthMm: 11, housingH7UpperMm: 0.025, shaftK6LowerMm: 0.001, shaftK6UpperMm: 0.012, dynamicLoadKn: 8.06 },
  '6203': { code: '6203', boreMm: 17, outerDiameterMm: 40, widthMm: 12, housingH7UpperMm: 0.025, shaftK6LowerMm: 0.001, shaftK6UpperMm: 0.012, dynamicLoadKn: 9.95 },
  '6204': { code: '6204', boreMm: 20, outerDiameterMm: 47, widthMm: 14, housingH7UpperMm: 0.025, shaftK6LowerMm: 0.002, shaftK6UpperMm: 0.015, dynamicLoadKn: 13.5 },
  '6205': { code: '6205', boreMm: 25, outerDiameterMm: 52, widthMm: 15, housingH7UpperMm: 0.03, shaftK6LowerMm: 0.002, shaftK6UpperMm: 0.015, dynamicLoadKn: 14.8 },
  '6206': { code: '6206', boreMm: 30, outerDiameterMm: 62, widthMm: 16, housingH7UpperMm: 0.03, shaftK6LowerMm: 0.002, shaftK6UpperMm: 0.015, dynamicLoadKn: 20.3 },
  '6208': { code: '6208', boreMm: 40, outerDiameterMm: 80, widthMm: 18, housingH7UpperMm: 0.03, shaftK6LowerMm: 0.002, shaftK6UpperMm: 0.018, dynamicLoadKn: 30.7 },
  '6304': { code: '6304', boreMm: 20, outerDiameterMm: 52, widthMm: 15, housingH7UpperMm: 0.03, shaftK6LowerMm: 0.002, shaftK6UpperMm: 0.015, dynamicLoadKn: 16.8 },
  '6305': { code: '6305', boreMm: 25, outerDiameterMm: 62, widthMm: 17, housingH7UpperMm: 0.03, shaftK6LowerMm: 0.002, shaftK6UpperMm: 0.015, dynamicLoadKn: 23.4 },
};

export interface IsoFastenerSpec {
  size: string;
  nominalDiaMm: number;
  pitchMm: number;
  clearanceNormalMm: number;
  shcsHeadDiaMm: number;
  shcsHeadHeightMm: number;
  counterboreDiaMm: number;
  counterboreDepthMm: number;
  hexNutAfMm: number;
  hexNutHeightMm: number;
}

export const ISO_FASTENERS: IsoFastenerSpec[] = [
  { size: 'M3', nominalDiaMm: 3, pitchMm: 0.5, clearanceNormalMm: 3.4, shcsHeadDiaMm: 5.5, shcsHeadHeightMm: 3.0, counterboreDiaMm: 6.5, counterboreDepthMm: 3.4, hexNutAfMm: 5.5, hexNutHeightMm: 2.4 },
  { size: 'M4', nominalDiaMm: 4, pitchMm: 0.7, clearanceNormalMm: 4.5, shcsHeadDiaMm: 7.0, shcsHeadHeightMm: 4.0, counterboreDiaMm: 8.0, counterboreDepthMm: 4.4, hexNutAfMm: 7.0, hexNutHeightMm: 3.2 },
  { size: 'M5', nominalDiaMm: 5, pitchMm: 0.8, clearanceNormalMm: 5.5, shcsHeadDiaMm: 8.5, shcsHeadHeightMm: 5.0, counterboreDiaMm: 10.0, counterboreDepthMm: 5.4, hexNutAfMm: 8.0, hexNutHeightMm: 4.7 },
  { size: 'M6', nominalDiaMm: 6, pitchMm: 1.0, clearanceNormalMm: 6.6, shcsHeadDiaMm: 10.0, shcsHeadHeightMm: 6.0, counterboreDiaMm: 11.0, counterboreDepthMm: 6.4, hexNutAfMm: 10.0, hexNutHeightMm: 5.2 },
  { size: 'M8', nominalDiaMm: 8, pitchMm: 1.25, clearanceNormalMm: 9.0, shcsHeadDiaMm: 13.0, shcsHeadHeightMm: 8.0, counterboreDiaMm: 14.5, counterboreDepthMm: 8.6, hexNutAfMm: 13.0, hexNutHeightMm: 6.8 },
  { size: 'M10', nominalDiaMm: 10, pitchMm: 1.5, clearanceNormalMm: 11.0, shcsHeadDiaMm: 16.0, shcsHeadHeightMm: 10.0, counterboreDiaMm: 17.5, counterboreDepthMm: 10.6, hexNutAfMm: 16.0, hexNutHeightMm: 8.4 },
  { size: 'M12', nominalDiaMm: 12, pitchMm: 1.75, clearanceNormalMm: 13.5, shcsHeadDiaMm: 18.0, shcsHeadHeightMm: 12.0, counterboreDiaMm: 20.0, counterboreDepthMm: 12.6, hexNutAfMm: 18.0, hexNutHeightMm: 10.8 },
  { size: 'M16', nominalDiaMm: 16, pitchMm: 2.0, clearanceNormalMm: 17.5, shcsHeadDiaMm: 24.0, shcsHeadHeightMm: 16.0, counterboreDiaMm: 26.0, counterboreDepthMm: 16.6, hexNutAfMm: 24.0, hexNutHeightMm: 14.8 },
  { size: 'M20', nominalDiaMm: 20, pitchMm: 2.5, clearanceNormalMm: 22.0, shcsHeadDiaMm: 30.0, shcsHeadHeightMm: 20.0, counterboreDiaMm: 33.0, counterboreDepthMm: 20.6, hexNutAfMm: 30.0, hexNutHeightMm: 18.0 },
];

/**
 * Matches the best-fit ISO 4762 SHCS / ISO 4032 Hex Nut for any drilled hole diameter in mm.
 */
export function matchIsoFastenerForHoleDia(holeDiaMm: number): IsoFastenerSpec {
  // Choose the largest metric screw whose nominal diameter fits cleanly inside the hole
  let best = ISO_FASTENERS[0];
  for (const f of ISO_FASTENERS) {
    if (f.nominalDiaMm <= holeDiaMm + 0.15) {
      best = f;
    }
  }
  return best;
}

/**
 * Resolves ASME B16.5 or DIN 2576 standard flange specs directly from a user prompt.
 */
export function lookupStandardFlangeFromPrompt(prompt: string): StandardFlangeSpec | null {
  const lower = prompt.toLowerCase();

  // DIN 2576 / EN 1092-1 DNxx PN10
  const dinMatch = lower.match(/\bdn\s*(25|40|50|65|80|100|150)\b/i);
  if (dinMatch && /\b(din\s*2576|pn\s*10|en\s*1092|iso\s*7005|flange)\b/i.test(lower)) {
    const key = `DN${dinMatch[1]}`;
    if (DIN_2576_PN10[key]) return DIN_2576_PN10[key];
  }

  // ASME / ANSI B16.5 NPS Class 150 / 300
  if (/\b(asme|ansi)\s*b?16\.5\b|\bclass\s*(150|300)\b|\b150\s*#|\b300\s*#/i.test(lower)) {
    const is300 = /\bclass\s*300\b|\b300\s*#/i.test(lower);
    const sizeMatch =
      lower.match(/\bnps\s*(1\.5|1-1\/2|1|2|3|4|6)\b/i) ??
      lower.match(/\b(1\.5|1-1\/2|1|2|3|4|6)\s*(?:-|\s)?(?:inch|in\b|")/i);
    if (sizeMatch) {
      const key = sizeMatch[1] === '1-1/2' ? '1.5' : sizeMatch[1];
      const table = is300 ? ASME_B16_5_CLASS_300 : ASME_B16_5_CLASS_150;
      if (table[key]) return table[key];
      if (ASME_B16_5_CLASS_150[key]) return ASME_B16_5_CLASS_150[key];
    }
  }

  return null;
}

/**
 * Resolves an ISO 15 Deep-Groove Ball Bearing designation (e.g., 608, 6204, 6205, 6304) from prompt.
 */
export function lookupIsoBearingFromPrompt(prompt: string): IsoBearingSpec | null {
  const match = prompt.match(/\b(608|6000|6002|6004|6200|6201|6202|6203|6204|6205|6206|6208|6304|6305)\b/);
  if (!match) return null;
  if (!/\bbearing\b|\bhousing\b|\bpillow\b|\bseat\b|\bjournal\b|\bh7\b/i.test(prompt)) return null;
  return ISO_BALL_BEARINGS[match[1]] ?? null;
}

export interface SheetMetalBendMetrics {
  thicknessMm: number;
  innerRadiusMm: number;
  kFactor: number;
  bendAngleDeg: number;
  bendCount: number;
  outsideSetbackMm: number;
  bendAllowanceMm: number;
  bendDeductionMm: number;
  neutralAxisRadiusMm: number;
  developedFlatWidthMm: number;
  developedFlatLengthMm: number;
  minRecommendedRadiusMm: number;
  bendRuleStatus: 'OK' | 'TIGHT_RADIUS_WARNING';
}

/**
 * True sheet-metal K-factor bend allowance, bend deduction, and flat-pattern blank calculator.
 * BA = (pi / 180) * theta * (R_in + K * t)
 * OSSB = tan(theta / 2) * (R_in + t)
 * BD = 2 * OSSB - BA
 */
export function computeSheetMetalFlatPattern(params: {
  profileKind: 'U_CHANNEL' | 'L_FLANGE' | 'Z_BRACKET';
  webWidthMm: number;
  flangeHeightMm: number;
  extrudeLengthMm: number;
  thicknessMm: number;
  innerRadiusMm: number;
  kFactor?: number;
  bendAngleDeg?: number;
}): SheetMetalBendMetrics {
  const t = Math.max(0.4, params.thicknessMm);
  const rIn = Math.max(0.2, params.innerRadiusMm);
  const k = params.kFactor ?? (rIn < 2 * t ? 0.38 : 0.44);
  const angle = params.bendAngleDeg ?? 90;
  const rad = (angle * Math.PI) / 180;
  const bendCount = params.profileKind === 'L_FLANGE' ? 1 : 2;

  const neutralAxisRadiusMm = Number((rIn + k * t).toFixed(3));
  const bendAllowanceMm = Number((rad * neutralAxisRadiusMm).toFixed(3));
  const outsideSetbackMm = Number((Math.tan(rad / 2) * (rIn + t)).toFixed(3));
  const bendDeductionMm = Number((2 * outsideSetbackMm - bendAllowanceMm).toFixed(3));

  const sumOutsideLegs =
    params.profileKind === 'L_FLANGE'
      ? params.webWidthMm + params.flangeHeightMm
      : params.webWidthMm + 2 * params.flangeHeightMm;

  const developedFlatWidthMm = Number((sumOutsideLegs - bendCount * bendDeductionMm).toFixed(2));
  const minRecommendedRadiusMm = Number((t * 1.0).toFixed(2));

  return {
    thicknessMm: t,
    innerRadiusMm: rIn,
    kFactor: Number(k.toFixed(3)),
    bendAngleDeg: angle,
    bendCount,
    outsideSetbackMm,
    bendAllowanceMm,
    bendDeductionMm,
    neutralAxisRadiusMm,
    developedFlatWidthMm,
    developedFlatLengthMm: Number(params.extrudeLengthMm.toFixed(2)),
    minRecommendedRadiusMm,
    bendRuleStatus: rIn >= minRecommendedRadiusMm - 0.05 ? 'OK' : 'TIGHT_RADIUS_WARNING',
  };
}

export interface NemaMotorMountSpec {
  frame: 'NEMA 14' | 'NEMA 17' | 'NEMA 23' | 'NEMA 34';
  faceplateMm: number;
  pilotDiameterMm: number;
  pilotDepthMm: number;
  boltSquareMm: number;
  boltHoleDiaMm: number;
  fastenerSize: string;
  shaftDiaMm: number;
}

export const NEMA_MOTOR_MOUNTS: Record<string, NemaMotorMountSpec> = {
  '14': {
    frame: 'NEMA 14',
    faceplateMm: 35.3,
    pilotDiameterMm: 22.0,
    pilotDepthMm: 2.0,
    boltSquareMm: 26.0,
    boltHoleDiaMm: 3.4,
    fastenerSize: 'M3',
    shaftDiaMm: 5.0,
  },
  '17': {
    frame: 'NEMA 17',
    faceplateMm: 42.3,
    pilotDiameterMm: 22.2,
    pilotDepthMm: 2.2,
    boltSquareMm: 31.0,
    boltHoleDiaMm: 3.4,
    fastenerSize: 'M3',
    shaftDiaMm: 5.0,
  },
  '23': {
    frame: 'NEMA 23',
    faceplateMm: 57.2,
    pilotDiameterMm: 38.1,
    pilotDepthMm: 2.0,
    boltSquareMm: 47.14,
    boltHoleDiaMm: 5.5,
    fastenerSize: 'M5',
    shaftDiaMm: 6.35,
  },
  '34': {
    frame: 'NEMA 34',
    faceplateMm: 86.0,
    pilotDiameterMm: 73.05,
    pilotDepthMm: 2.5,
    boltSquareMm: 69.6,
    boltHoleDiaMm: 6.6,
    fastenerSize: 'M6',
    shaftDiaMm: 14.0,
  },
};

export function lookupNemaMountFromPrompt(prompt: string): NemaMotorMountSpec | null {
  const m = prompt.match(/\bnema[\s-]*(14|17|23|34)\b/i);
  if (!m) return null;
  return NEMA_MOTOR_MOUNTS[m[1]] ?? null;
}

export function lookupIsoFastenerFromPrompt(prompt: string): IsoFastenerSpec | null {
  const m = prompt.match(/\bM(3|4|5|6|8|10|12|16|20)\b/i);
  if (!m) return null;
  const key = `M${m[1]}`;
  return ISO_FASTENERS.find((f) => f.size === key) ?? null;
}

export interface As568OringGlandSpec {
  series: string;
  crossSectionMm: number;
  grooveWidthMm: number;
  grooveDepthMm: number;
  squeezePercent: number;
}

/**
 * AS568 Static Axial Face-Seal O-Ring Gland Sizing (Parker O-Ring Handbook 22% squeeze target).
 */
export function lookupOringGlandForDiameter(meanDiaMm: number): As568OringGlandSpec {
  if (meanDiaMm < 35) {
    return { series: 'AS568-0xx', crossSectionMm: 1.78, grooveWidthMm: 2.4, grooveDepthMm: 1.35, squeezePercent: 24 };
  }
  if (meanDiaMm < 75) {
    return { series: 'AS568-1xx', crossSectionMm: 2.62, grooveWidthMm: 3.6, grooveDepthMm: 2.0, squeezePercent: 23.7 };
  }
  if (meanDiaMm < 160) {
    return { series: 'AS568-2xx', crossSectionMm: 3.53, grooveWidthMm: 4.8, grooveDepthMm: 2.75, squeezePercent: 22.1 };
  }
  return { series: 'AS568-3xx', crossSectionMm: 5.33, grooveWidthMm: 7.1, grooveDepthMm: 4.15, squeezePercent: 22.1 };
}

export interface AlloyMechanicalProps {
  id: string;
  name: string;
  densityKgM3: number;
  yieldMpa: number;
  ultimateMpa: number;
  elasticModulusGpa: number;
  machinabilityIndex: number;
}

export const ALLOY_MECHANICAL_DB: Record<string, AlloyMechanicalProps> = {
  AL_6061_T6: {
    id: 'AL_6061_T6',
    name: 'Al 6061-T6 (AMS 4027)',
    densityKgM3: 2700,
    yieldMpa: 276,
    ultimateMpa: 310,
    elasticModulusGpa: 68.9,
    machinabilityIndex: 0.92,
  },
  AL_7075_T6: {
    id: 'AL_7075_T6',
    name: 'Al 7075-T6 (AMS 4045)',
    densityKgM3: 2810,
    yieldMpa: 503,
    ultimateMpa: 572,
    elasticModulusGpa: 71.7,
    machinabilityIndex: 0.85,
  },
  TI_6AL_4V: {
    id: 'TI_6AL_4V',
    name: 'Ti-6Al-4V Grade 5 (AMS 4928)',
    densityKgM3: 4430,
    yieldMpa: 880,
    ultimateMpa: 950,
    elasticModulusGpa: 113.8,
    machinabilityIndex: 0.48,
  },
  SS_316L: {
    id: 'SS_316L',
    name: '316L Stainless Steel (AMS 5653)',
    densityKgM3: 8000,
    yieldMpa: 290,
    ultimateMpa: 580,
    elasticModulusGpa: 193,
    machinabilityIndex: 0.58,
  },
  INCONEL_718: {
    id: 'INCONEL_718',
    name: 'Inconel 718 (AMS 5662)',
    densityKgM3: 8190,
    yieldMpa: 1035,
    ultimateMpa: 1240,
    elasticModulusGpa: 205,
    machinabilityIndex: 0.35,
  },
  STEEL_4140: {
    id: 'STEEL_4140',
    name: 'AISI 4140 Chromoly Steel',
    densityKgM3: 7850,
    yieldMpa: 655,
    ultimateMpa: 850,
    elasticModulusGpa: 205,
    machinabilityIndex: 0.65,
  },
  BRASS_C360: {
    id: 'BRASS_C360',
    name: 'C36000 Free-Machining Brass',
    densityKgM3: 8500,
    yieldMpa: 310,
    ultimateMpa: 400,
    elasticModulusGpa: 97,
    machinabilityIndex: 1.0,
  },
  DELRIN_POM: {
    id: 'DELRIN_POM',
    name: 'Acetal Copolymer (Delrin POM)',
    densityKgM3: 1410,
    yieldMpa: 68,
    ultimateMpa: 72,
    elasticModulusGpa: 2.9,
    machinabilityIndex: 0.98,
  },
};

export function lookupAlloyFromPrompt(prompt: string): AlloyMechanicalProps {
  const l = prompt.toLowerCase();
  if (/inconel|in718|in-?718/.test(l)) return ALLOY_MECHANICAL_DB.INCONEL_718;
  if (/ti[- ]?6|titanium/.test(l)) return ALLOY_MECHANICAL_DB.TI_6AL_4V;
  if (/7075/.test(l)) return ALLOY_MECHANICAL_DB.AL_7075_T6;
  if (/316l|304|stainless|ss316/.test(l)) return ALLOY_MECHANICAL_DB.SS_316L;
  if (/4140|chromoly|alloy\s*steel|hardened\s*steel|gear\s*steel|\bsteel\b/.test(l)) {
    return ALLOY_MECHANICAL_DB.STEEL_4140;
  }
  if (/brass|c360/.test(l)) return ALLOY_MECHANICAL_DB.BRASS_C360;
  if (/delrin|acetal|pom|nylon|petg|pla/.test(l)) return ALLOY_MECHANICAL_DB.DELRIN_POM;
  return ALLOY_MECHANICAL_DB.AL_6061_T6;
}

