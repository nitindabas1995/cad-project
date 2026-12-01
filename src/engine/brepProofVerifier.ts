import * as replicad from 'replicad';
import {
  lookupIsoBearingFromPrompt,
  lookupStandardFlangeFromPrompt,
  type IsoBearingSpec,
  type StandardFlangeSpec,
} from './engineeringStandards';

export type ContractBaseKind =
  | 'RECT_PLATE'
  | 'CYLINDER_FLANGE'
  | 'STEPPED_SHAFT'
  | 'L_BRACKET'
  | 'HOLLOW_ENCLOSURE'
  | 'HEATSINK'
  | 'PILLOW_BLOCK'
  | 'HEX_PRISM'
  | 'HOLLOW_TUBE'
  | 'TANGENT_LINK'
  | 'SHEET_METAL'
  | 'UNKNOWN';

export interface ContractShaftSection {
  diameterMm: number;
  lengthMm: number;
}

export interface ContractHoleReq {
  id: string;
  label: string;
  count: number;
  diameterMm: number;
  through: boolean;
  depthMm?: number;
  placement: 'CORNER_INSET' | 'BOLT_CIRCLE' | 'CENTER' | 'COORDS' | 'GRID' | 'UNSPECIFIED';
  insetMm?: number;
  bcdMm?: number;
  startAngleDeg?: number;
  gridCols?: number;
  gridRows?: number;
  pitchXMm?: number;
  pitchYMm?: number;
  expectedCentersXY?: Array<[number, number]>;
  counterboreDiaMm?: number;
  counterboreDepthMm?: number;
  countersinkDiaMm?: number;
  countersinkAngleDeg?: number;
}

export interface ContractSlotReq {
  id: string;
  label: string;
  kind: 'RECT_SLOT' | 'STADIUM_SLOT' | 'RECT_POCKET';
  lengthMm: number;
  widthMm: number;
  through: boolean;
  depthMm?: number;
  centerXY: [number, number];
  axisAlong: 'X' | 'Y' | 'AUTO';
  roundedEnds: boolean;
}

export interface ContractBossReq {
  id: string;
  label: string;
  diameterMm: number;
  heightMm: number;
  placement: 'CENTER' | 'CORNER_INSET';
  insetMm?: number;
  holeDiameterMm?: number;
}

export interface ContractFinSpec {
  count: number;
  finHeightMm: number;
  finThicknessMm: number;
  baseThicknessMm: number;
  orientation: 'X' | 'Y';
}

export interface ContractGussetSpec {
  count: number;
  thicknessMm: number;
}

export interface ContractKeywaySpec {
  widthMm: number;
  depthMm: number;
}

export interface GeometricContract {
  rawPrompt: string;
  normalizedPrompt: string;
  baseKind: ContractBaseKind;
  envelope: {
    lengthMm?: number;
    widthMm?: number;
    thicknessMm?: number;
    heightMm?: number;
    outerDiameterMm?: number;
    innerDiameterMm?: number;
    wallThicknessMm?: number;
    floorThicknessMm?: number;
    acrossFlatsMm?: number;
    legAMm?: number;
    legBMm?: number;
    centerHeightMm?: number;
  };
  shaftSections?: ContractShaftSection[];
  fins?: ContractFinSpec;
  gusset?: ContractGussetSpec;
  keyway?: ContractKeywaySpec;
  standardFlange?: StandardFlangeSpec;
  isoBearing?: IsoBearingSpec;
  tangentLink?: {
    hub1OdMm: number;
    hub2OdMm: number;
    centerDistMm: number;
    bore1Mm: number;
    bore2Mm: number;
    thicknessMm: number;
  };
  sheetMetal?: {
    profileKind: 'U_CHANNEL' | 'L_FLANGE' | 'Z_BRACKET';
    webWidthMm: number;
    flangeHeightMm: number;
    extrudeLengthMm: number;
    thicknessMm: number;
    innerRadiusMm: number;
    kFactor: number;
  };
  bosses: ContractBossReq[];
  holes: ContractHoleReq[];
  slots: ContractSlotReq[];
  cornerFilletMm?: number;
  edgeChamferMm?: number;
  forbidUnrequestedCornerChamfers: boolean;
  forbidUnrequestedCenterBore: boolean;
  forbidUnrequestedStep: boolean;
  expectedBodyCount: number;
  expectedVolumeMm3?: number;
  dfmNotes: string[];
  summaryLines: string[];
}

export interface DetectedHoleFeature {
  diameterMm: number;
  radiusMm: number;
  centerMm: [number, number, number];
  axis: 'X' | 'Y' | 'Z' | 'OBLIQUE';
  depthMm: number;
  isThrough: boolean;
  sweepDeg: number;
  isInternal: boolean;
}

export interface DetectedSlotFeature {
  kind: 'RECT_SLOT' | 'STADIUM_SLOT';
  lengthMm: number;
  widthMm: number;
  depthMm: number;
  centerXY: [number, number];
  isThrough: boolean;
  roundedEnds: boolean;
}

export interface DetectedBrepFeatures {
  isValid: boolean;
  solidCount: number;
  faceCount: number;
  volumeMm3: number;
  volumeCm3: number;
  bounds: {
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
    zMin: number;
    zMax: number;
    dx: number;
    dy: number;
    dz: number;
  };
  holes: DetectedHoleFeature[];
  externalCylinders: DetectedHoleFeature[];
  slots: DetectedSlotFeature[];
  cornerChamferFaces: number;
  cornerFilletFaces: number;
}

export interface BrepProofCheck {
  id: string;
  category: 'ENVELOPE' | 'HOLES' | 'SLOTS' | 'CORNERS' | 'VOLUME' | 'TOPOLOGY' | 'DFM';
  label: string;
  expected: string;
  measured: string;
  pass: boolean;
  deltaMm?: number;
  severity: 'CRITICAL' | 'MAJOR' | 'INFO';
}

export interface BrepProofReport {
  passed: boolean;
  score: number;
  passedCount: number;
  totalCount: number;
  summary: string;
  checks: BrepProofCheck[];
  counterexamples: string[];
  detected: {
    boundingBoxMm: [number, number, number];
    volumeCm3: number;
    holeCount: number;
    slotCount: number;
    cornerChamferFaces: number;
    solidCount: number;
    isValid: boolean;
  };
}

const ISO_METRIC_CLEARANCE_MM: Record<number, number> = {
  2: 2.4,
  2.5: 2.9,
  3: 3.4,
  4: 4.5,
  5: 5.5,
  6: 6.6,
  8: 9.0,
  10: 11.0,
  12: 13.5,
  14: 15.5,
  16: 17.5,
  18: 20.0,
  20: 22.0,
  24: 26.0,
};

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  single: 1,
  a: 1,
  an: 1,
  two: 2,
  pair: 2,
  dual: 2,
  twin: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  eighteen: 18,
  twenty: 20,
  twentyfour: 24,
  'twenty-four': 24,
};

const COUNT_WORDS_PATTERN =
  '\\d+|one|single|two|pair|dual|twin|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|fifteen|sixteen|eighteen|twenty-four|twenty';

function parseCountToken(raw?: string): number | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (/^\d+$/.test(cleaned)) return Number(cleaned);
  return WORD_NUMBERS[cleaned];
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

/**
 * Normalizes engineering measurement units (inches, cm, diameter symbols, unicode crosses)
 * into clean canonical millimeter text while preserving original numbers accurately.
 */
export function normalizeEngineeringUnits(prompt: string): string {
  let text = prompt
    .replace(/\r?\n+/g, '. ')
    .replace(/[Φφ⌀]/g, 'Ø')
    .replace(/×/g, 'x')
    .replace(/(\d+(?:\.\d+)?)\s*(?:inches|inch|in\b|")/gi, (_, n: string) => {
      const mm = Number((Number(n) * 25.4).toFixed(2));
      return `${mm} mm`;
    })
    .replace(/(\d+(?:\.\d+)?)\s*cm\b/gi, (_, n: string) => {
      const mm = Number((Number(n) * 10).toFixed(2));
      return `${mm} mm`;
    })
    .replace(/(\d+(?:\.\d+)?)mm\b/gi, '$1 mm')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

/**
 * Splits a mechanical specification into clean semantic sub-clauses so that base envelope
 * dimensions ("120 mm in outer diameter") and attached features (", with a 50 mm central bore")
 * are parsed independently without cross-contaminating adjacent numbers.
 */
function splitSemanticClauses(normalized: string): string[] {
  // Split on sentence boundaries AND feature-introducing conjunctions ("with a", "featuring", "and cut", "and add", "plus")
  const primarySentences = normalized
    .split(/(?<=[.!?;])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const out: string[] = [];
  for (const sent of primarySentences) {
    const parts = sent
      .split(
        /,\s*(?=(?:with\s+(?:a|an|four|six|eight|two|three|five|\d+)|featuring\s|plus\s|and\s+(?:a\s+)?(?:central|center)\s+(?:bore|hole|slot)|including\s|having\s))|(?:\s+and\s+(?=(?:cut|drill|add|bore|mill|machine|create|include)\s))/i,
      )
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    out.push(...parts);
  }
  return out;
}

/**
 * Extracts a formal, machine-checkable Geometric Verification Contract from a natural-language
 * mechanical engineering prompt. Supports unit conversion, 10+ mechanical base families,
 * composable features (holes, bolt circles, counterbores, countersinks, slots, pockets,
 * raised bosses, fins, gussets, keyways, stepped shafts, fillets, chamfers), DFM checks,
 * and closed-form analytical volume budgets.
 */
export function extractGeometricContract(prompt: string): GeometricContract {
  const raw = prompt.trim();
  const normalized = normalizeEngineeringUnits(raw);
  const lower = normalized.toLowerCase();
  const clauses = splitSemanticClauses(normalized);

  // 0. Check Authentic Engineering Standards Lookup (ASME B16.5 / DIN 2576 Flanges & ISO Bearings)
  const standardFlange = lookupStandardFlangeFromPrompt(raw) ?? undefined;
  const isoBearing = lookupIsoBearingFromPrompt(raw) ?? undefined;

  // 1. Classify base solid family (ordered from most specific to most general)
  let baseKind: ContractBaseKind = 'UNKNOWN';
  if (standardFlange) {
    baseKind = 'CYLINDER_FLANGE';
  } else if (/\bsheet\s*metal\b|\bu[-\s]?channel\b|\bz[-\s]?bracket\b|\bbent\s*(?:flange|bracket|channel)\b|\bk[-\s]?factor\b/i.test(lower)) {
    baseKind = 'SHEET_METAL';
  } else if (/\btangent\b.*\b(?:crank|arm|link(?:age)?|lever|belt|ear)\b|\b(?:crank\s*arm|connecting\s*link|belt\s*arm|teardrop\s*(?:arm|link|flange))\b/i.test(lower)) {
    baseKind = 'TANGENT_LINK';
  } else if (/\bheat\s*sink\b|\bheatsink\b|\bcooling\s*fins?\b|\bfinned\s*(?:plate|block|base)\b/i.test(lower)) {
    baseKind = 'HEATSINK';
  } else if (/\bpillow\s*block\b|\bbearing\s*housing\b|\bpedestal\s*bearing\b/i.test(lower)) {
    baseKind = 'PILLOW_BLOCK';
  } else if (/\bhex(?:agonal)?\s*(?:nut|spacer|standoff|prism|bar|column|block|collar)\b/i.test(lower)) {
    baseKind = 'HEX_PRISM';
  } else if (/\bstepped\s*shaft\b|\bturned\s*shaft\b|\bshaft\s*with\s*(?:\d+|two|three|four)\s*(?:sections?|steps?|diameters?)\b/i.test(lower)) {
    baseKind = 'STEPPED_SHAFT';
  } else if (/\bl[-\s]?bracket\b|\bangle\s*bracket\b|\b90[\s°-]*(?:deg(?:ree)?)?\s*bracket\b/i.test(lower)) {
    baseKind = 'L_BRACKET';
  } else if (
    /\benclosure\b|\bproject\s*box\b|\bhousing\s*box\b|\bhollow\s*(?:rectangular\s*)?box\b|\belectronics\s*box\b|\bopen[-\s]?top\s*(?:box|tray|enclosure)\b|\btray\b/i.test(
      lower,
    )
  ) {
    baseKind = 'HOLLOW_ENCLOSURE';
  } else if (
    /\b(?:hollow\s*)?(?:pipe|tube|sleeve|bushing|spacer\s*tube)\b/i.test(lower) &&
    !/\bflange\b|\bbolt\s*holes?\b|\bpcd\b|\bbcd\b/i.test(lower)
  ) {
    baseKind = 'HOLLOW_TUBE';
  } else if (
    /\bflange\b|\bdisc\b|\bdisk\b|\bwasher\b|\bspacer\s*ring\b|\bround\s*plate\b|\bcircular\s*(?:plate|flange|disc|disk|base)\b|\bcylinder\b|\bcylindrical\b|\bcollar\b|\bring\b|\bwheel\b|\bpulley\b|\bhub\b/i.test(
      lower,
    ) &&
    !/\brectangular\s*(?:base\s*)?plate\b|\bflat\s*base\s*plate\b|\bmm\s*long\b.*\bmm\s*wide\b/i.test(lower)
  ) {
    baseKind = 'CYLINDER_FLANGE';
  } else if (
    /\bbase\s*plate\b|\bbaseplate\b|\bmounting\s*plate\b|\bflat\s*plate\b|\bplate\b|\bblock\b|\bbar\b|\bpanel\b|\bbracket\b|\bspacer\b|\bslab\b|\brectangular\b/i.test(
      lower,
    )
  ) {
    baseKind = 'RECT_PLATE';
  }

  const envelope: GeometricContract['envelope'] = {};
  if (standardFlange) {
    envelope.outerDiameterMm = standardFlange.outerDiameterMm;
    envelope.thicknessMm = standardFlange.thicknessMm;
    envelope.innerDiameterMm = standardFlange.boreMm;
  }

  // Identify primary base clause (first clause mentioning the base solid)
  const baseClause =
    clauses.find((c) =>
      /\b(plate|baseplate|block|flange|disc|disk|cylinder|bracket|enclosure|box|panel|bar|slab|ring|spacer|heatsink|heat\s*sink|housing|shaft|nut|standoff|tube|pipe|sleeve|bushing|collar|washer|tray)\b/i.test(
        c,
      ),
    ) ??
    clauses[0] ??
    normalized;

  // Extract 3-number triple: "120 x 80 x 8 mm" or "120 mm x 80 mm x 8 mm"
  const tripleMatch = baseClause.match(
    /(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:x|by)\s*(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:x|by)\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i,
  );
  if (tripleMatch) {
    envelope.lengthMm = Number(tripleMatch[1]);
    envelope.widthMm = Number(tripleMatch[2]);
    if (baseKind === 'HOLLOW_ENCLOSURE') {
      envelope.heightMm = Number(tripleMatch[3]);
    } else {
      envelope.thicknessMm = Number(tripleMatch[3]);
    }
  } else {
    const lenMatch =
      baseClause.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:in\s+)?(?:long|length)\b/i) ??
      baseClause.match(/\blength\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?\b/i);
    const widMatch =
      baseClause.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:in\s+)?(?:wide|width)\b/i) ??
      baseClause.match(/\bwidth\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?\b/i);
    const thkMatch =
      baseClause.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:in\s+)?(?:thick|thickness|high|height|tall|deep)\b/i) ??
      baseClause.match(/\b(?:thick(?:ness)?|height)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?\b/i);

    if (lenMatch) envelope.lengthMm = Number(lenMatch[1]);
    if (widMatch) envelope.widthMm = Number(widMatch[1]);
    if (thkMatch) {
      if (baseKind === 'HOLLOW_ENCLOSURE') {
        envelope.heightMm = Number(thkMatch[1]);
      } else {
        envelope.thicknessMm = Number(thkMatch[1]);
      }
    }

    // 2-number pair: "100 x 80 mm" / "120 mm by 80 mm"
    if (!envelope.lengthMm || !envelope.widthMm) {
      const pairMatch = baseClause.match(
        /(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:x|by)\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i,
      );
      if (pairMatch) {
        envelope.lengthMm = envelope.lengthMm ?? Number(pairMatch[1]);
        envelope.widthMm = envelope.widthMm ?? Number(pairMatch[2]);
      }
    }
  }

  // Outer diameter for circular/flange/tube parts (handles "120 mm in outer diameter", "120 mm OD", "OD 120 mm", "Ø120 mm", "diameter of 120 mm")
  if (baseKind === 'CYLINDER_FLANGE' || baseKind === 'HOLLOW_TUBE') {
    const odMatch =
      baseClause.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:in\s+)?(?:outer\s*diameter|outside\s*diameter|od\b|diameter|dia\b)/i) ??
      baseClause.match(/(?:outer\s*diameter|outside\s*diameter|\bod\b|diameter|ø)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i) ??
      baseClause.match(/ø\s*(\d+(?:\.\d+)?)/i);
    if (odMatch) {
      envelope.outerDiameterMm = Number(odMatch[1]);
    }
    if (!envelope.thicknessMm) {
      const lenCyl =
        baseClause.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:in\s+)?(?:thick|thickness|long|length|tall|high|height)\b/i) ??
        baseClause.match(/(?:thick(?:ness)?|length|height)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?\b/i);
      if (lenCyl) envelope.thicknessMm = Number(lenCyl[1]);
    }
    const idMatch =
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:in\s+)?(?:inner\s*diameter|inside\s*diameter|\bid\b)/i) ??
      normalized.match(/(?:inner\s*diameter|inside\s*diameter|\bid\b)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i);
    if (idMatch) {
      envelope.innerDiameterMm = Number(idMatch[1]);
    }
  }

  // Wall & floor thickness (enclosures, tubes)
  const wallMatch = normalized.match(
    /(\d+(?:\.\d+)?)\s*mm\s*(?:thick\s*)?(?:wall|walls?)\b|\bwall\s*thickness\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i,
  );
  if (wallMatch) {
    envelope.wallThicknessMm = Number(wallMatch[1] ?? wallMatch[2]);
  }
  const floorMatch = normalized.match(
    /(\d+(?:\.\d+)?)\s*mm\s*(?:thick\s*)?(?:floor|bottom|base)\b|\b(?:floor|bottom)\s*thickness\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i,
  );
  if (floorMatch) {
    envelope.floorThicknessMm = Number(floorMatch[1] ?? floorMatch[2]);
  }

  // Hex across-flats & height
  if (baseKind === 'HEX_PRISM') {
    const afMatch =
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:across\s*flats?|af\b|hex|wrench(?:\s*size)?|flat[-\s]?to[-\s]?flat)/i) ??
      normalized.match(/(?:across\s*flats?|\baf\b|wrench(?:\s*size)?)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i);
    if (afMatch) envelope.acrossFlatsMm = Number(afMatch[1]);
    if (!envelope.thicknessMm) {
      const hMatch =
        normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:tall|high|height|thick|thickness|long|length)\b/i) ??
        normalized.match(/(?:height|thick(?:ness)?|length)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i);
      if (hMatch) envelope.thicknessMm = Number(hMatch[1]);
    }
  }

  // L-bracket legs & optional gusset rib
  let gusset: ContractGussetSpec | undefined;
  if (baseKind === 'L_BRACKET') {
    const legPair = normalized.match(
      /(?:legs?|flanges?|arms?)\s*(?:of|:)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?\s*(?:and|x|by)\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i,
    );
    if (legPair) {
      envelope.legAMm = Number(legPair[1]);
      envelope.legBMm = Number(legPair[2]);
    } else {
      const tallLeg = normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:tall|vertical|high)\b/i);
      const baseLeg = normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:base|horizontal|long)\b/i);
      if (baseLeg) envelope.legAMm = Number(baseLeg[1]);
      if (tallLeg) envelope.legBMm = Number(tallLeg[1]);
    }
    if (!envelope.widthMm) {
      const wMatch = normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*wide\b|\bwidth\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
      if (wMatch) envelope.widthMm = Number(wMatch[1] ?? wMatch[2]);
    }
    if (!envelope.thicknessMm) {
      const tMatch = normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*thick\b|\bthickness\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
      if (tMatch) envelope.thicknessMm = Number(tMatch[1] ?? tMatch[2]);
    }
    if (/\bgusset\b|\btriangular\s*rib\b|\bsupport\s*rib\b|\bstiffener\b/i.test(lower)) {
      const gThk = normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:thick\s*)?(?:central\s*)?(?:gusset|rib|stiffener)/i);
      const gCnt = normalized.match(new RegExp(`\\b(${COUNT_WORDS_PATTERN})\\s*(?:triangular\\s*)?(?:gussets?|ribs?|stiffeners?)\\b`, 'i'));
      gusset = {
        count: Math.max(1, Math.min(3, parseCountToken(gCnt?.[1]) ?? 1)),
        thicknessMm: gThk ? Number(gThk[1]) : Math.max(4, (envelope.thicknessMm ?? 8) * 0.75),
      };
    }
  }

  // Stepped shaft sections: e.g. "30 mm dia x 40 mm, 20 mm dia x 50 mm, 12 mm dia x 25 mm"
  let shaftSections: ContractShaftSection[] | undefined;
  if (baseKind === 'STEPPED_SHAFT') {
    const secMatches = [
      ...normalized.matchAll(
        /(?:ø\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*mm\s*(?:dia(?:meter)?|od)?)\s*(?:mm\s*)?(?:x|by)\s*(\d+(?:\.\d+)?)\s*(?:mm)?(?:\s*(?:long|length))?/gi,
      ),
    ];
    const parsedSecs: ContractShaftSection[] = [];
    for (const m of secMatches) {
      const d = Number(m[1] ?? m[2]);
      const l = Number(m[3]);
      if (d > 1 && l > 1) {
        parsedSecs.push({ diameterMm: d, lengthMm: l });
      }
    }
    if (parsedSecs.length >= 2) {
      shaftSections = parsedSecs;
      envelope.outerDiameterMm = Math.max(...parsedSecs.map((s) => s.diameterMm));
      envelope.lengthMm = round2(parsedSecs.reduce((sum, s) => sum + s.lengthMm, 0));
    }
  }

  // Heatsink fins
  let fins: ContractFinSpec | undefined;
  if (baseKind === 'HEATSINK') {
    const finCntMatch = normalized.match(
      new RegExp(`\\b(${COUNT_WORDS_PATTERN})\\s*(?:parallel\\s*|straight\\s*|vertical\\s*|cooling\\s*|extruded\\s*)?fins?\\b`, 'i'),
    );
    const finHMatch =
      normalized.match(/fins?\s*(?:that\s*are\s*)?(\d+(?:\.\d+)?)\s*mm\s*(?:tall|high|height)/i) ??
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:tall|high)\s*(?:cooling\s*)?fins?/i) ??
      normalized.match(/fin\s*height\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
    const finTMatch =
      normalized.match(/fin\s*thickness\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i) ??
      normalized.match(/(?:x|by|and)\s*(\d+(?:\.\d+)?)\s*mm\s*thick(?:\s*fins?)?/i) ??
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*thick\s*fins?/i);
    const baseTMatch =
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:thick\s*)?base(?:\s*plate)?\b/i) ??
      normalized.match(/base\s*(?:thickness|plate)?\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*mm/i);

    const baseT = baseTMatch ? Number(baseTMatch[1]) : (envelope.thicknessMm ?? 6);
    envelope.thicknessMm = baseT;
    const finH = finHMatch ? Number(finHMatch[1]) : 22;
    const finT = finTMatch ? Number(finTMatch[1]) : 2;
    const count = Math.max(3, Math.min(30, parseCountToken(finCntMatch?.[1]) ?? 10));
    fins = {
      count,
      finHeightMm: finH,
      finThicknessMm: finT,
      baseThicknessMm: baseT,
      orientation: /\balong\s*y\b/i.test(lower) ? 'Y' : 'X',
    };
    envelope.heightMm = round2(baseT + finH);
  }

  // Pillow-block bearing housing
  if (baseKind === 'PILLOW_BLOCK') {
    const chMatch = normalized.match(
      /(?:center|shaft|bore)\s*height\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i,
    );
    if (chMatch) envelope.centerHeightMm = Number(chMatch[1]);
  }

  // Tangent Crank Arm / Linkage (Pillar 1: 2D Geometric Constraint Solver)
  let tangentLink: GeometricContract['tangentLink'];
  if (baseKind === 'TANGENT_LINK') {
    const hubMatches = [
      ...normalized.matchAll(/(?:ø\s*|dia(?:meter)?\s*)?(\d+(?:\.\d+)?)\s*mm\s*(?:drive\s*|large\s*|end\s*|small\s*|outer\s*)?(?:hub|boss|end|circle)/gi),
    ];
    const hub1 = hubMatches[0] ? Number(hubMatches[0][1]) : 40;
    const hub2 = hubMatches[1] ? Number(hubMatches[1][1]) : 24;
    const cdMatch =
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:center[-\s]?to[-\s]?center|centers?|apart|span|length)/i) ??
      normalized.match(/(?:center[-\s]?to[-\s]?center|distance|span)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i);
    const boreMatches = [
      ...normalized.matchAll(/(?:ø\s*)?(\d+(?:\.\d+)?)\s*mm\s*(?:and\s*(?:ø\s*)?(\d+(?:\.\d+)?)\s*mm\s*)?(?:bores?|holes?)/gi),
    ];
    let bore1 = Math.round(hub1 * 0.45);
    let bore2 = Math.round(hub2 * 0.42);
    if (boreMatches.length > 0) {
      bore1 = Number(boreMatches[0][1]);
      if (boreMatches[0][2]) bore2 = Number(boreMatches[0][2]);
      else if (boreMatches[1]) bore2 = Number(boreMatches[1][1]);
    }
    const thk = envelope.thicknessMm ?? 12;
    const cd = cdMatch ? Number(cdMatch[1]) : 75;
    tangentLink = {
      hub1OdMm: hub1,
      hub2OdMm: hub2,
      centerDistMm: cd,
      bore1Mm: bore1,
      bore2Mm: bore2,
      thicknessMm: thk,
    };
    envelope.lengthMm = round2(cd + hub1 / 2 + hub2 / 2);
    envelope.widthMm = Math.max(hub1, hub2);
    envelope.thicknessMm = thk;
  }

  // Sheet-Metal K-Factor Bent Profile (Pillar 2)
  let sheetMetal: GeometricContract['sheetMetal'];
  if (baseKind === 'SHEET_METAL') {
    const profileKind: 'U_CHANNEL' | 'L_FLANGE' | 'Z_BRACKET' = /\bz[-\s]?bracket\b/i.test(lower)
      ? 'Z_BRACKET'
      : /\bl[-\s]?(?:flange|bracket)\b/i.test(lower)
        ? 'L_FLANGE'
        : 'U_CHANNEL';
    const webMatch =
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:wide|width|web)/i) ??
      normalized.match(/\b(?:web|width)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
    const flgMatch =
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:flange(?:\s*height)?|leg|tall|high|height)/i) ??
      normalized.match(/\b(?:flange\s*height|leg)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
    const lenMatch =
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:long|length)/i) ??
      normalized.match(/\blength\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
    const tMatch =
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:thick|thickness|gauge|sheet)/i) ??
      normalized.match(/\bthickness\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
    const rMatch =
      normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:inner\s*)?(?:bend\s*)?radius/i) ??
      normalized.match(/\br(?:adius)?\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
    const kMatch = normalized.match(/\bk[-\s]?factor\s*(?:of|:|=)?\s*(0?\.\d+)/i);

    const t = tMatch ? Number(tMatch[1]) : 2;
    const rIn = rMatch ? Number(rMatch[1]) : Math.max(2, t * 1.5);
    const kFactor = kMatch ? Number(kMatch[1]) : 0.42;
    const web = webMatch ? Number(webMatch[1]) : 100;
    const flg = flgMatch ? Number(flgMatch[1]) : 40;
    const len = lenMatch ? Number(lenMatch[1]) : 80;

    sheetMetal = {
      profileKind,
      webWidthMm: web,
      flangeHeightMm: flg,
      extrudeLengthMm: len,
      thicknessMm: t,
      innerRadiusMm: rIn,
      kFactor,
    };
    envelope.widthMm = web;
    envelope.heightMm = flg;
    envelope.lengthMm = len;
    envelope.thicknessMm = t;
  }

  // 2. Extract Composable Features across all semantic clauses:
  //    Holes, Bolt Circles, Counterbores, Countersinks, Slots, Pockets, Bosses, Keyways
  const holes: ContractHoleReq[] = [];
  const slots: ContractSlotReq[] = [];
  const bosses: ContractBossReq[] = [];
  let keyway: ContractKeywaySpec | undefined;

  for (let idx = 0; idx < clauses.length; idx++) {
    const c = clauses[idx];
    const cl = c.toLowerCase();

    // Keyway extraction ("6 mm wide by 3 mm deep keyway")
    if (/\bkeyway\b|\bkey\s*slot\b/i.test(cl)) {
      const kwPair = c.match(/(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:wide\s*)?(?:x|by)\s*(\d+(?:\.\d+)?)\s*(?:mm)?(?:\s*deep)?/i);
      const kwW = c.match(/(\d+(?:\.\d+)?)\s*mm\s*wide/i);
      const kwD = c.match(/(\d+(?:\.\d+)?)\s*mm\s*deep/i);
      const w = kwW ? Number(kwW[1]) : kwPair ? Number(kwPair[1]) : 6;
      const d = kwD ? Number(kwD[1]) : kwPair ? Number(kwPair[2]) : 3;
      if (w > 1 && d > 0.5) {
        keyway = { widthMm: w, depthMm: d };
      }
    }

    // Raised Boss / Hub / Corner Standoff extraction
    if (/\b(?:raised\s*)?(?:hub|boss|bosses|neck|collar|standoffs?)\b/i.test(cl) && !/\bbase\s*plate\b/i.test(cl)) {
      const bDia =
        c.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:in\s+)?(?:od|outer\s*diameter|dia(?:meter)?|ø)?\s*(?:raised\s*)?(?:hub|boss|bosses|neck|standoffs?)/i) ??
        c.match(/(?:hub|boss|bosses|neck|standoffs?)\s*(?:of|dia(?:meter)?|ø)?\s*(\d+(?:\.\d+)?)\s*mm/i);
      const bH =
        c.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:tall|high|height|raised|protruding)/i) ??
        c.match(/(?:height|tall)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*mm/i);
      if (bDia) {
        const isCorner = /\bcorner\b/i.test(cl);
        bosses.push({
          id: `boss_${bosses.length + 1}`,
          label: isCorner ? `4× Ø${Number(bDia[1])} mm Corner Bosses` : `Ø${Number(bDia[1])} mm Raised Hub`,
          diameterMm: Number(bDia[1]),
          heightMm: bH ? Number(bH[1]) : 10,
          placement: isCorner ? 'CORNER_INSET' : 'CENTER',
        });
      }
    }

    // Rectangular / Rounded / Stadium Slot or Pocket
    if (
      /\bslot\b|\bpocket\b|\bcutout\b|\bwindow\b|\brectangular\s*(?:hole|opening|aperture)\b/i.test(cl) &&
      !/\bkey\s*slot\b/i.test(cl)
    ) {
      const slotLenMatch =
        c.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:long|length)\b/i) ??
        c.match(/\blength\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
      const slotWidMatch =
        c.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:wide|width)\b/i) ??
        c.match(/\bwidth\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
      const slotPairMatch = c.match(
        /(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:long\s*)?(?:by|x)\s*(\d+(?:\.\d+)?)\s*(?:mm)?(?:\s*wide)?/i,
      );

      const slotL = slotLenMatch ? Number(slotLenMatch[1]) : slotPairMatch ? Number(slotPairMatch[1]) : undefined;
      const slotW = slotWidMatch ? Number(slotWidMatch[1]) : slotPairMatch ? Number(slotPairMatch[2]) : undefined;

      if (slotL && slotW && slotL > 0 && slotW > 0) {
        const rounded = /\bround(?:ed)?\b|\bobround\b|\bstadium\b|\bpill\b|\boval\b/i.test(cl);
        const depthMatch = c.match(/(\d+(?:\.\d+)?)\s*mm\s*deep\b|\bdepth\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
        const depthMm = depthMatch ? Number(depthMatch[1] ?? depthMatch[2]) : undefined;
        const isPocket = /\bpocket\b|\brecess\b|\bblind\b/i.test(cl) && depthMm !== undefined;
        const through = !isPocket && (/\bthrough\b|\bthru\b/i.test(cl) || depthMm === undefined);

        let cx = 0;
        let cy = 0;
        const atCoord = c.match(/(?:at|centered\s*at)\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/i);
        if (atCoord) {
          cx = Number(atCoord[1]);
          cy = Number(atCoord[2]);
        }

        const axisAlong: 'X' | 'Y' | 'AUTO' =
          /\balong\s*y\b|\bvertical\s*slot\b/i.test(cl)
            ? 'Y'
            : /\balong\s*x\b|\bhorizontal\s*slot\b/i.test(cl)
              ? 'X'
              : 'AUTO';

        slots.push({
          id: `slot_${slots.length + 1}`,
          label: `${rounded ? 'Stadium' : isPocket ? 'Rectangular Pocket' : 'Rectangular'} Slot (${slotL}×${slotW} mm)`,
          kind: rounded ? 'STADIUM_SLOT' : isPocket ? 'RECT_POCKET' : 'RECT_SLOT',
          lengthMm: slotL,
          widthMm: slotW,
          through,
          depthMm,
          centerXY: [cx, cy],
          axisAlong,
          roundedEnds: rounded,
        });
      }
      continue;
    }

    // Holes / Bores / Bolt Circles / Grids / Counterbores / Countersinks
    if (/\bholes?\b|\bbore\b|\bdrilled\b|\bbolt\s*circle\b|\bpitch\s*circle\b|\bbcd\b|\bpcd\b|\bm\d+\b/i.test(cl)) {
      // Strip any outer-diameter prefix inside the same clause so "120 mm outer diameter" is NEVER read as a hole diameter!
      const holeClause = c.replace(
        /\b\d+(?:\.\d+)?\s*mm\s*(?:in\s+)?(?:outer\s*diameter|outside\s*diameter|od\b)|(?:outer\s*diameter|outside\s*diameter|\bod\b)\s*(?:of|:|=)?\s*\d+(?:\.\d+)?\s*(?:mm)?/gi,
        ' ',
      );
      const hcl = holeClause.toLowerCase();

      // Determine hole diameter cleanly (supports: "8 mm bolt holes", "6.6 mm diameter through-holes", "50 mm central bore", "Ø8 mm holes", "M6 clearance holes")
      const diaMatch =
        holeClause.match(
          /(\d+(?:\.\d+)?)\s*mm\s*(?:in\s+)?(?:dia(?:meter)?|ø)?\s*(?:through[-\s]?|thru[-\s]?|blind\s*|bolt\s*|mounting\s*|clearance\s*|center\s*|central\s*|coaxial\s*|bearing\s*|shaft\s*|pilot\s*|drain\s*|pin\s*)*(?:holes?|bores?)\b/i,
        ) ??
        holeClause.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:in\s+)?(?:dia(?:meter)?|ø)\b/i) ??
        holeClause.match(
          /(?:hole|bore)\s*(?:dia(?:meter)?|ø)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i,
        ) ??
        holeClause.match(/ø\s*(\d+(?:\.\d+)?)\s*(?:mm)?\s*(?:through[-\s]?|bolt\s*|mounting\s*|central\s*|center\s*)?(?:holes?|bores?)/i);

      const metricMatch = holeClause.match(/\bm(\d+(?:\.\d+)?)\b/i);
      let diaMm = diaMatch ? Number(diaMatch[1]) : undefined;
      if (!diaMm && metricMatch) {
        const mNum = Number(metricMatch[1]);
        diaMm = ISO_METRIC_CLEARANCE_MM[mNum] ?? Number((mNum * 1.1).toFixed(1));
      }

      if (!diaMm || !Number.isFinite(diaMm) || diaMm <= 0) continue;

      const depthMatch = holeClause.match(/(\d+(?:\.\d+)?)\s*mm\s*deep\b|\bdepth\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)/i);
      // Avoid confusing counterbore depth with hole depth
      const cbMatch = holeClause.match(
        /counterbor(?:e|ed)\s*(?:to\s*)?(?:ø|dia(?:meter)?)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?\s*(?:x|by|and|,)?\s*(\d+(?:\.\d+)?)?\s*(?:mm)?\s*(?:deep)?/i,
      );
      const csMatch = holeClause.match(
        /counters(?:ink|unk)\s*(?:to\s*)?(?:ø|dia(?:meter)?)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?(?:\s*(?:x|at)?\s*(\d+)\s*(?:deg|°))?/i,
      );
      const counterboreDiaMm = cbMatch ? Number(cbMatch[1]) : undefined;
      const counterboreDepthMm = cbMatch && cbMatch[2] ? Number(cbMatch[2]) : undefined;
      const countersinkDiaMm = csMatch ? Number(csMatch[1]) : undefined;
      const countersinkAngleDeg = csMatch && csMatch[2] ? Number(csMatch[2]) : csMatch ? 90 : undefined;

      // Only treat depthMatch as blind-hole depth if it's NOT the counterbore depth
      let depthMm: number | undefined;
      if (depthMatch) {
        const val = Number(depthMatch[1] ?? depthMatch[2]);
        if (!counterboreDepthMm || Math.abs(val - counterboreDepthMm) > 0.01 || /\bblind\b/i.test(hcl)) {
          depthMm = val;
        }
      }
      const through = /\bthrough\b|\bthru\b/i.test(hcl) || (!/\bblind\b/i.test(hcl) && depthMm === undefined);

      // Placement Case 1: Bolt Circle / Pitch Circle (PCD / BCD)
      const bcdMatch =
        holeClause.match(
          /(\d+(?:\.\d+)?)\s*mm\s*(?:in\s+)?(?:bcd|pcd|bolt\s*circle(?:\s*diameter)?|pitch\s*circle(?:\s*diameter)?)\b/i,
        ) ??
        holeClause.match(
          /(?:bcd|pcd|bolt\s*circle(?:\s*diameter)?|pitch\s*circle(?:\s*diameter)?)\s*(?:of|dia(?:meter)?|ø|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i,
        );
      if (bcdMatch) {
        const bcdMm = Number(bcdMatch[1]);
        const countRe = new RegExp(
          `\\b(${COUNT_WORDS_PATTERN})\\s*(?:x\\s*)?(?:equally\\s*spaced\\s*)?(?:m\\d+|ø?\\d+(?:\\.\\d+)?\\s*mm)?\\s*(?:dia(?:meter)?\\s*)?(?:through[-\\s]?|thru[-\\s]?|bolt\\s*|mounting\\s*|clearance\\s*|counterbored\\s*|countersunk\\s*)*(?:holes?|bolts?)\\b`,
          'i',
        );
        const countMatch = holeClause.match(countRe) ?? holeClause.match(new RegExp(`\\b(${COUNT_WORDS_PATTERN})\\s*(?:x|\\b)`, 'i'));
        const count = Math.max(2, Math.min(36, parseCountToken(countMatch?.[1]) ?? 6));
        const angMatch = holeClause.match(/(?:starting\s*at|offset\s*(?:by)?)\s*(-?\d+(?:\.\d+)?)\s*(?:deg|°)/i);
        const startAngleDeg = angMatch ? Number(angMatch[1]) : 0;
        const r = bcdMm / 2;
        const expectedCentersXY: Array<[number, number]> = [];
        for (let i = 0; i < count; i++) {
          const ang = ((startAngleDeg + (360 * i) / count) * Math.PI) / 180;
          expectedCentersXY.push([round2(r * Math.cos(ang)), round2(r * Math.sin(ang))]);
        }
        holes.push({
          id: `holes_bcd_${holes.length + 1}`,
          label: `${count}× Ø${diaMm} mm Bolt Circle (Ø${bcdMm} PCD)`,
          count,
          diameterMm: diaMm,
          through,
          depthMm,
          placement: 'BOLT_CIRCLE',
          bcdMm,
          startAngleDeg,
          expectedCentersXY,
          counterboreDiaMm,
          counterboreDepthMm,
          countersinkDiaMm,
          countersinkAngleDeg,
        });
        continue;
      }

      // Placement Case 2: Corner-Inset Holes
      if (/\bcorners?\b|\binset\s*from\b|\bfrom\s*(?:each|the\s*four)\s*(?:corner|edge)/i.test(hcl)) {
        const insetMatch =
          holeClause.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:inset|in\s*from|from\s*(?:each|the))\b/i) ??
          holeClause.match(/\binset\s*(?:of|by|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i);
        const insetMm = insetMatch ? Number(insetMatch[1]) : 10;
        const countTok = holeClause.match(/\b(four|4|two|2)\b/i);
        const count = parseCountToken(countTok?.[1]) ?? 4;

        let expectedCentersXY: Array<[number, number]> | undefined;
        if (count === 4 && envelope.lengthMm && envelope.widthMm) {
          const hx = round2(envelope.lengthMm / 2 - insetMm);
          const hy = round2(envelope.widthMm / 2 - insetMm);
          if (hx > 0 && hy > 0) {
            expectedCentersXY = [
              [hx, hy],
              [-hx, hy],
              [-hx, -hy],
              [hx, -hy],
            ];
          }
        }
        holes.push({
          id: `holes_corner_${holes.length + 1}`,
          label: `${count}× Ø${diaMm} mm Corner Holes (${insetMm} mm inset)`,
          count,
          diameterMm: diaMm,
          through,
          depthMm,
          placement: 'CORNER_INSET',
          insetMm,
          expectedCentersXY,
          counterboreDiaMm,
          counterboreDepthMm,
          countersinkDiaMm,
          countersinkAngleDeg,
        });
        continue;
      }

      // Placement Case 3: Rectangular Grid Pattern ("3x2 grid of 5 mm holes at 30 mm spacing" / "pitch 30 x 25 mm")
      const gridMatch = holeClause.match(/(\d+)\s*x\s*(\d+)\s*(?:grid|array|pattern|matrix)/i);
      if (gridMatch) {
        const cols = Math.max(1, Math.min(12, Number(gridMatch[1])));
        const rows = Math.max(1, Math.min(12, Number(gridMatch[2])));
        const pitchPair = holeClause.match(
          /(?:pitch|spacing|spaced)\s*(?:of|at|:)?\s*(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:x|by)\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i,
        );
        const pitchSingle = holeClause.match(
          /(\d+(?:\.\d+)?)\s*mm\s*(?:pitch|spacing|apart|centers?)\b|(?:pitch|spacing)\s*(?:of|at|:)?\s*(\d+(?:\.\d+)?)/i,
        );
        const px = pitchPair ? Number(pitchPair[1]) : Number(pitchSingle?.[1] ?? pitchSingle?.[2] ?? 20);
        const py = pitchPair ? Number(pitchPair[2]) : px;
        const expectedCentersXY: Array<[number, number]> = [];
        for (let ix = 0; ix < cols; ix++) {
          for (let iy = 0; iy < rows; iy++) {
            const x = round2((ix - (cols - 1) / 2) * px);
            const y = round2((iy - (rows - 1) / 2) * py);
            expectedCentersXY.push([x, y]);
          }
        }
        holes.push({
          id: `holes_grid_${holes.length + 1}`,
          label: `${cols}×${rows} Grid of Ø${diaMm} mm Holes`,
          count: cols * rows,
          diameterMm: diaMm,
          through,
          depthMm,
          placement: 'GRID',
          gridCols: cols,
          gridRows: rows,
          pitchXMm: px,
          pitchYMm: py,
          expectedCentersXY,
          counterboreDiaMm,
          counterboreDepthMm,
        });
        continue;
      }

      // Placement Case 4: Central Bore / Center Hole
      if (/\bcenter\b|\bcentral\b|\bcoaxial\b|\bmiddle\b|\bconcentric\b|\bbearing\s*bore\b|\bthrough[-\s]?bore\b/i.test(hcl)) {
        holes.push({
          id: `hole_center_${holes.length + 1}`,
          label: `Ø${diaMm} mm Central ${through ? 'Through-' : ''}Bore`,
          count: 1,
          diameterMm: diaMm,
          through,
          depthMm,
          placement: 'CENTER',
          expectedCentersXY: [[0, 0]],
          counterboreDiaMm,
          counterboreDepthMm,
          countersinkDiaMm,
          countersinkAngleDeg,
        });
        continue;
      }

      // Placement Case 5: Explicit Coordinate Holes
      const coordMatches = [...holeClause.matchAll(/\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/g)];
      if (coordMatches.length > 0) {
        const pts: Array<[number, number]> = coordMatches.map((m) => [Number(m[1]), Number(m[2])]);
        holes.push({
          id: `holes_coords_${holes.length + 1}`,
          label: `${pts.length}× Ø${diaMm} mm Positioned Hole${pts.length > 1 ? 's' : ''}`,
          count: pts.length,
          diameterMm: diaMm,
          through,
          depthMm,
          placement: 'COORDS',
          expectedCentersXY: pts,
          counterboreDiaMm,
          counterboreDepthMm,
          countersinkDiaMm,
          countersinkAngleDeg,
        });
        continue;
      }
    }
  }

  // Hydrate authentic ASME B16.5 / DIN 2576 bolt-circle & bore specs when standard flange matched
  if (standardFlange) {
    if (!holes.some((h) => h.placement === 'CENTER')) {
      holes.push({
        id: 'hole_std_bore',
        label: `Ø${standardFlange.boreMm} mm Standard Bore (${standardFlange.designation})`,
        count: 1,
        diameterMm: standardFlange.boreMm,
        through: true,
        placement: 'CENTER',
        expectedCentersXY: [[0, 0]],
      });
    }
    if (!holes.some((h) => h.placement === 'BOLT_CIRCLE')) {
      const r = standardFlange.pcdMm / 2;
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < standardFlange.boltCount; i++) {
        const ang = ((360 * i) / standardFlange.boltCount) * (Math.PI / 180);
        pts.push([round2(r * Math.cos(ang)), round2(r * Math.sin(ang))]);
      }
      holes.push({
        id: 'holes_std_bcd',
        label: `${standardFlange.boltCount}× Ø${standardFlange.boltHoleDiaMm} mm Standard Bolts (Ø${standardFlange.pcdMm} PCD)`,
        count: standardFlange.boltCount,
        diameterMm: standardFlange.boltHoleDiaMm,
        through: true,
        placement: 'BOLT_CIRCLE',
        bcdMm: standardFlange.pcdMm,
        startAngleDeg: 0,
        expectedCentersXY: pts,
      });
    }
  }

  // Hydrate ISO 15 Deep-Groove Ball Bearing H7 housing bore automatically when bearing code matched
  if (isoBearing && !holes.some((h) => h.placement === 'CENTER')) {
    holes.push({
      id: `hole_iso_bearing_${isoBearing.code}`,
      label: `ISO ${isoBearing.code} Bearing Seat (Ø${isoBearing.outerDiameterMm} H7 +${isoBearing.housingH7UpperMm}/0)`,
      count: 1,
      diameterMm: isoBearing.outerDiameterMm,
      through: true,
      placement: 'CENTER',
      expectedCentersXY: [[0, 0]],
    });
  }

  // Convert innerDiameterMm on a hollow tube or flange into a central through-bore if not already present
  if (
    (baseKind === 'HOLLOW_TUBE' || baseKind === 'CYLINDER_FLANGE') &&
    envelope.innerDiameterMm &&
    !holes.some((h) => h.placement === 'CENTER')
  ) {
    holes.push({
      id: 'hole_center_id',
      label: `Ø${envelope.innerDiameterMm} mm Central Through-Bore`,
      count: 1,
      diameterMm: envelope.innerDiameterMm,
      through: true,
      placement: 'CENTER',
      expectedCentersXY: [[0, 0]],
    });
  }

  // 3. Explicit Fillets & Chamfers (NEVER invented unless requested!)
  let cornerFilletMm: number | undefined;
  let edgeChamferMm: number | undefined;
  const filletMatch =
    normalized.match(/\b(?:corner\s*|edge\s*)?fillets?\s*(?:of|radius|r)?\s*[:=]?\s*r?(\d+(?:\.\d+)?)\s*(?:mm)?/i) ??
    normalized.match(/\br(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:corner\s*|edge\s*)?fillets?\b/i) ??
    normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:corner\s*|edge\s*)?(?:fillets?|rounded\s*corners?)\b/i);
  if (filletMatch) {
    cornerFilletMm = Number(filletMatch[1]);
  }
  const chamferMatch =
    normalized.match(/\b(?:corner\s*|edge\s*)?(?:chamfers?|bevels?)\s*(?:of|size|c)?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i) ??
    normalized.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:x\s*45°?\s*)?(?:corner\s*|edge\s*)?(?:chamfers?|bevels?)\b/i);
  if (chamferMatch) {
    edgeChamferMm = Number(chamferMatch[1]);
  }

  const mentionsChamfer = /\bchamfer|\bbevel|\boctagon/i.test(lower);
  const forbidUnrequestedCornerChamfers =
    baseKind === 'RECT_PLATE' && !mentionsChamfer && edgeChamferMm === undefined;

  const hasCenterSlot = slots.some(
    (s) => Math.abs(s.centerXY[0]) < 1 && Math.abs(s.centerXY[1]) < 1,
  );
  const hasCenterHoleReq = holes.some((h) => h.placement === 'CENTER');
  const forbidUnrequestedCenterBore = hasCenterSlot && !hasCenterHoleReq;

  const mentionsStepOrHub =
    /\bstepped\b|\braised\s*(?:face|hub|boss|neck)\b|\bweld\s*neck\b|\bcollar\s*hub\b|\bshoulder\b/i.test(lower) ||
    bosses.length > 0;
  const forbidUnrequestedStep = baseKind === 'CYLINDER_FLANGE' && !mentionsStepOrHub;

  // Multi-body detection
  const bodyCountMatch = normalized.match(
    new RegExp(`(${COUNT_WORDS_PATTERN})\\s+(?:distinct|separate|non-intersecting)[\\w\\s,-]*bodies`, 'i'),
  );
  const expectedBodyCount = Math.max(1, Math.min(12, parseCountToken(bodyCountMatch?.[1]) ?? 1));

  // 4. DFM Engineering Sanity Audit (ligaments, wall thickness margins)
  const dfmNotes: string[] = [];
  if (baseKind === 'CYLINDER_FLANGE' && envelope.outerDiameterMm) {
    const centerBore = holes.find((h) => h.placement === 'CENTER')?.diameterMm ?? 0;
    for (const h of holes) {
      if (h.placement === 'BOLT_CIRCLE' && h.bcdMm) {
        const outerLig = round2((envelope.outerDiameterMm - h.bcdMm) / 2 - h.diameterMm / 2);
        const innerLig = centerBore > 0 ? round2((h.bcdMm - centerBore) / 2 - h.diameterMm / 2) : null;
        dfmNotes.push(
          `Flange DFM Ligaments: outer rim ${outerLig} mm${innerLig !== null ? `, inner bore wall ${innerLig} mm` : ''}`,
        );
      }
    }
  }

  // 5. Compute Exact Closed-Form Analytical Target Volume when completely specified
  let expectedVolumeMm3: number | undefined;
  const noEdgeMods = !cornerFilletMm && !edgeChamferMm && !keyway;

  const subtractCommonCuts = (grossVol: number, partT: number): number => {
    let vol = grossVol;
    for (const h of holes) {
      const r = h.diameterMm / 2;
      const depth = h.through ? partT : (h.depthMm ?? partT);
      vol -= h.count * Math.PI * r * r * depth;
      if (h.counterboreDiaMm && h.counterboreDepthMm) {
        const rCb = h.counterboreDiaMm / 2;
        vol -= h.count * Math.PI * (rCb * rCb - r * r) * h.counterboreDepthMm;
      }
    }
    for (const s of slots) {
      const depth = s.through ? partT : (s.depthMm ?? partT);
      if (s.roundedEnds) {
        const r = Math.min(s.lengthMm, s.widthMm) / 2;
        const straight = Math.max(0, Math.max(s.lengthMm, s.widthMm) - 2 * r);
        vol -= (straight * (2 * r) + Math.PI * r * r) * depth;
      } else {
        vol -= s.lengthMm * s.widthMm * depth;
      }
    }
    return vol;
  };

  if (
    baseKind === 'RECT_PLATE' &&
    envelope.lengthMm &&
    envelope.widthMm &&
    envelope.thicknessMm &&
    noEdgeMods &&
    bosses.length === 0
  ) {
    const vol = subtractCommonCuts(
      envelope.lengthMm * envelope.widthMm * envelope.thicknessMm,
      envelope.thicknessMm,
    );
    if (vol > 10) expectedVolumeMm3 = round2(vol);
  } else if (
    (baseKind === 'CYLINDER_FLANGE' || baseKind === 'HOLLOW_TUBE') &&
    envelope.outerDiameterMm &&
    envelope.thicknessMm &&
    noEdgeMods &&
    bosses.length === 0
  ) {
    const rOut = envelope.outerDiameterMm / 2;
    const vol = subtractCommonCuts(
      Math.PI * rOut * rOut * envelope.thicknessMm,
      envelope.thicknessMm,
    );
    if (vol > 10) expectedVolumeMm3 = round2(vol);
  } else if (baseKind === 'STEPPED_SHAFT' && shaftSections && shaftSections.length >= 2 && noEdgeMods) {
    let vol = 0;
    for (const sec of shaftSections) {
      const r = sec.diameterMm / 2;
      vol += Math.PI * r * r * sec.lengthMm;
    }
    const totalLen = shaftSections.reduce((s, x) => s + x.lengthMm, 0);
    for (const h of holes) {
      if (h.placement === 'CENTER') {
        const r = h.diameterMm / 2;
        vol -= Math.PI * r * r * (h.through ? totalLen : (h.depthMm ?? totalLen));
      }
    }
    if (vol > 10) expectedVolumeMm3 = round2(vol);
  } else if (
    baseKind === 'HEATSINK' &&
    envelope.lengthMm &&
    envelope.widthMm &&
    fins &&
    noEdgeMods
  ) {
    const finLen = fins.orientation === 'X' ? envelope.lengthMm : envelope.widthMm;
    const gross =
      envelope.lengthMm * envelope.widthMm * fins.baseThicknessMm +
      fins.count * finLen * fins.finThicknessMm * fins.finHeightMm;
    const vol = subtractCommonCuts(gross, fins.baseThicknessMm);
    if (vol > 10) expectedVolumeMm3 = round2(vol);
  } else if (
    baseKind === 'HOLLOW_ENCLOSURE' &&
    envelope.lengthMm &&
    envelope.widthMm &&
    envelope.heightMm &&
    envelope.wallThicknessMm &&
    noEdgeMods &&
    bosses.length === 0 &&
    holes.length === 0 &&
    slots.length === 0
  ) {
    const w = envelope.wallThicknessMm;
    const f = envelope.floorThicknessMm ?? w;
    const inL = Math.max(0, envelope.lengthMm - 2 * w);
    const inW = Math.max(0, envelope.widthMm - 2 * w);
    const inH = Math.max(0, envelope.heightMm - f);
    const vol = envelope.lengthMm * envelope.widthMm * envelope.heightMm - inL * inW * inH;
    if (vol > 10) expectedVolumeMm3 = round2(vol);
  } else if (
    baseKind === 'HEX_PRISM' &&
    envelope.acrossFlatsMm &&
    envelope.thicknessMm &&
    noEdgeMods
  ) {
    const af = envelope.acrossFlatsMm;
    const hexArea = (Math.sqrt(3) / 2) * af * af;
    const vol = subtractCommonCuts(hexArea * envelope.thicknessMm, envelope.thicknessMm);
    if (vol > 10) expectedVolumeMm3 = round2(vol);
  }

  // 6. Build human- & AI-readable formal contract summary
  const summaryLines: string[] = [];
  if (baseKind === 'RECT_PLATE' && envelope.lengthMm && envelope.widthMm && envelope.thicknessMm) {
    summaryLines.push(
      `BASE ENVELOPE: Rectangular plate X=${envelope.lengthMm} mm, Y=${envelope.widthMm} mm, Z=${envelope.thicknessMm} mm.`,
    );
  } else if (
    (baseKind === 'CYLINDER_FLANGE' || baseKind === 'HOLLOW_TUBE') &&
    envelope.outerDiameterMm &&
    envelope.thicknessMm
  ) {
    summaryLines.push(
      `BASE ENVELOPE: ${forbidUnrequestedStep ? 'Flat' : 'Stepped'} circular ${baseKind === 'HOLLOW_TUBE' ? 'tube' : 'flange'} OD=Ø${envelope.outerDiameterMm} mm, thickness Z=${envelope.thicknessMm} mm.`,
    );
  } else if (baseKind === 'STEPPED_SHAFT' && shaftSections) {
    summaryLines.push(
      `BASE ENVELOPE: Stepped shaft (${shaftSections.map((s) => `Ø${s.diameterMm}×${s.lengthMm}`).join(' → ')} mm, total L=${envelope.lengthMm} mm).`,
    );
  } else if (baseKind === 'HOLLOW_ENCLOSURE' && envelope.lengthMm && envelope.widthMm && envelope.heightMm) {
    summaryLines.push(
      `BASE ENVELOPE: Hollow enclosure ${envelope.lengthMm}×${envelope.widthMm}×${envelope.heightMm} mm (wall ${envelope.wallThicknessMm ?? 3} mm).`,
    );
  } else if (baseKind === 'HEATSINK' && envelope.lengthMm && envelope.widthMm && fins) {
    summaryLines.push(
      `BASE ENVELOPE: Finned heatsink ${envelope.lengthMm}×${envelope.widthMm}×${envelope.heightMm} mm (${fins.count} fins × ${fins.finHeightMm} mm tall × ${fins.finThicknessMm} mm thick, base ${fins.baseThicknessMm} mm).`,
    );
  } else if (baseKind === 'HEX_PRISM' && envelope.acrossFlatsMm && envelope.thicknessMm) {
    summaryLines.push(
      `BASE ENVELOPE: Hexagonal prism AF=${envelope.acrossFlatsMm} mm × height ${envelope.thicknessMm} mm.`,
    );
  } else if (baseKind === 'L_BRACKET' && envelope.legAMm && envelope.legBMm && envelope.widthMm) {
    summaryLines.push(
      `BASE ENVELOPE: L-Bracket legs ${envelope.legAMm}×${envelope.legBMm} mm, width ${envelope.widthMm} mm, thickness ${envelope.thicknessMm ?? 8} mm${gusset ? `, ${gusset.count} gusset rib(s) t=${gusset.thicknessMm} mm` : ''}.`,
    );
  }

  for (const h of holes) {
    const coordNote =
      h.placement === 'BOLT_CIRCLE' && h.bcdMm
        ? ` equally spaced on Ø${h.bcdMm} mm PCD`
        : h.expectedCentersXY && h.expectedCentersXY.length <= 6
          ? ` at ${h.expectedCentersXY.map(([x, y]) => `(${x}, ${y})`).join(', ')}`
          : '';
    const cbNote = h.counterboreDiaMm
      ? ` with Ø${h.counterboreDiaMm}×${h.counterboreDepthMm ?? 5} mm counterbore`
      : '';
    summaryLines.push(
      `HOLE REQ: ${h.count}× Ø${h.diameterMm} mm ${h.through ? 'THROUGH' : `BLIND (${h.depthMm} mm)`}${coordNote}${cbNote}.`,
    );
  }
  for (const s of slots) {
    summaryLines.push(
      `SLOT REQ: ${s.roundedEnds ? 'Rounded/stadium' : 'Sharp-corner rectangular'} ${s.through ? 'THROUGH' : `BLIND (${s.depthMm} mm)`} slot ${s.lengthMm}×${s.widthMm} mm centered at (${s.centerXY[0]}, ${s.centerXY[1]}).`,
    );
  }
  if (forbidUnrequestedCornerChamfers) {
    summaryLines.push('CORNERS: Sharp 90° outer corners (DO NOT add unrequested corner chamfers).');
  }
  if (forbidUnrequestedStep) {
    summaryLines.push('PROFILE: Flat single-thickness flange (DO NOT add an unrequested stepped hub or collar).');
  }
  if (expectedVolumeMm3) {
    summaryLines.push(
      `ANALYTICAL TARGET VOLUME: ${(expectedVolumeMm3 / 1000).toFixed(2)} cm³ (${expectedVolumeMm3.toFixed(0)} mm³).`,
    );
  }

  return {
    rawPrompt: raw,
    normalizedPrompt: normalized,
    baseKind,
    envelope,
    shaftSections,
    fins,
    gusset,
    keyway,
    standardFlange,
    isoBearing,
    tangentLink,
    sheetMetal,
    bosses,
    holes,
    slots,
    cornerFilletMm,
    edgeChamferMm,
    forbidUnrequestedCornerChamfers,
    forbidUnrequestedCenterBore,
    forbidUnrequestedStep,
    expectedBodyCount,
    expectedVolumeMm3,
    dfmNotes,
    summaryLines,
  };
}

interface RawCylinderCluster {
  radiusMm: number;
  center: [number, number, number];
  axis: 'X' | 'Y' | 'Z' | 'OBLIQUE';
  zMin: number;
  zMax: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  totalAreaMm2: number;
  isInternal: boolean;
}

interface RawInteriorPlane {
  axis: 'X' | 'Y';
  normalSign: 1 | -1;
  coord: number;
  spanMin: number;
  spanMax: number;
  zMin: number;
  zMax: number;
  areaMm2: number;
}

/**
 * Pure analytical differential-geometry feature recognizer on live OpenCASCADE 8.0 B-Rep faces.
 * Measures exact cylindrical hole diameters/centers/axes/depths, external cylinders,
 * internal rectangular & stadium slots, outer bounding box, corner chamfers/fillets, and BRepCheck validity.
 */
export function inspectOcctBrepFeatures(shape: replicad.Shape3D): DetectedBrepFeatures {
  const oc = replicad.getOC();
  let isValid = true;
  try {
    const chk = new oc.BRepCheck_Analyzer(shape.wrapped, true, false);
    isValid = Boolean(chk.IsValid());
    chk.delete();
  } catch {
    isValid = false;
  }

  const volMm3 = Math.max(0, replicad.measureVolume(shape) || 0);
  const [[ex0, ey0, ez0], [ex1, ey1, ez1]] = shape.boundingBox.bounds;
  const bounds = {
    xMin: round3(ex0),
    xMax: round3(ex1),
    yMin: round3(ey0),
    yMax: round3(ey1),
    zMin: round3(ez0),
    zMax: round3(ez1),
    dx: round3(ex1 - ex0),
    dy: round3(ey1 - ey0),
    dz: round3(ez1 - ez0),
  };

  const faces = shape.faces ?? [];
  const solids = shape.solids ?? [];
  const cylClusters: RawCylinderCluster[] = [];
  const interiorPlanes: RawInteriorPlane[] = [];
  let cornerChamferFaces = 0;
  let cornerFilletFaces = 0;

  for (let i = 0; i < faces.length; i++) {
    const face = faces[i];
    try {
      const fArea = replicad.measureArea(face) || 0;
      if (!Number.isFinite(fArea) || fArea <= 0.05) continue;
      const rawType = String((face as unknown as { geomType?: string }).geomType || 'SURFACE');
      const geomType = rawType === 'CYLINDRE' ? 'CYLINDER' : rawType;
      const [[fx0, fy0, fz0], [fx1, fy1, fz1]] = face.boundingBox.bounds;

      if (geomType === 'PLANE') {
        const n = face.normalAt();
        if (!n || !Number.isFinite(n.x)) continue;
        const len = Math.hypot(n.x, n.y, n.z) || 1;
        const nx = n.x / len;
        const ny = n.y / len;
        const nz = n.z / len;

        // Detect angled vertical corner chamfer planes (e.g. 45° corners on a plate)
        if (Math.abs(nz) < 0.15 && Math.abs(nx) > 0.25 && Math.abs(ny) > 0.25) {
          const nearOuterX = Math.abs(fx0 - ex0) < 0.5 || Math.abs(fx1 - ex1) < 0.5;
          const nearOuterY = Math.abs(fy0 - ey0) < 0.5 || Math.abs(fy1 - ey1) < 0.5;
          if (nearOuterX && nearOuterY) {
            cornerChamferFaces++;
          }
          continue;
        }

        // Detect interior vertical planar walls (strictly inside outer XY boundary)
        if (Math.abs(nz) < 0.12) {
          const strictlyInsideX = fx0 > ex0 + 0.4 && fx1 < ex1 - 0.4;
          const strictlyInsideY = fy0 > ey0 + 0.4 && fy1 < ey1 - 0.4;
          if (strictlyInsideX && strictlyInsideY) {
            if (Math.abs(nx) > 0.95) {
              interiorPlanes.push({
                axis: 'X',
                normalSign: nx > 0 ? 1 : -1,
                coord: (fx0 + fx1) / 2,
                spanMin: fy0,
                spanMax: fy1,
                zMin: fz0,
                zMax: fz1,
                areaMm2: fArea,
              });
            } else if (Math.abs(ny) > 0.95) {
              interiorPlanes.push({
                axis: 'Y',
                normalSign: ny > 0 ? 1 : -1,
                coord: (fy0 + fy1) / 2,
                spanMin: fx0,
                spanMax: fx1,
                zMin: fz0,
                zMax: fz1,
                areaMm2: fArea,
              });
            }
          }
        }
      } else if (geomType === 'CYLINDER') {
        const p1 = face.pointOnSurface(0.25, 0.5);
        const p2 = face.pointOnSurface(0.6, 0.5);
        if (!p1 || !p2) continue;
        const n1 = face.normalAt(p1);
        const n2 = face.normalAt(p2);
        if (!n1 || !n2) continue;

        const l1 = Math.hypot(n1.x, n1.y, n1.z) || 1;
        const l2 = Math.hypot(n2.x, n2.y, n2.z) || 1;
        const u1 = [n1.x / l1, n1.y / l1, n1.z / l1];
        const u2 = [n2.x / l2, n2.y / l2, n2.z / l2];

        let ax = u1[1] * u2[2] - u1[2] * u2[1];
        let ay = u1[2] * u2[0] - u1[0] * u2[2];
        let az = u1[0] * u2[1] - u1[1] * u2[0];
        let aLen = Math.hypot(ax, ay, az);

        let q2 = p2;
        let v2 = u2;
        if (aLen < 0.05) {
          const p3 = face.pointOnSurface(0.4, 0.5);
          const n3 = p3 ? face.normalAt(p3) : null;
          if (p3 && n3) {
            const l3 = Math.hypot(n3.x, n3.y, n3.z) || 1;
            v2 = [n3.x / l3, n3.y / l3, n3.z / l3];
            q2 = p3;
            ax = u1[1] * v2[2] - u1[2] * v2[1];
            ay = u1[2] * v2[0] - u1[0] * v2[2];
            az = u1[0] * v2[1] - u1[1] * v2[0];
            aLen = Math.hypot(ax, ay, az);
          }
        }
        if (aLen < 1e-4) continue;
        ax /= aLen;
        ay /= aLen;
        az /= aLen;

        let axis: 'X' | 'Y' | 'Z' | 'OBLIQUE' = 'OBLIQUE';
        if (Math.abs(az) > 0.96) axis = 'Z';
        else if (Math.abs(ax) > 0.96) axis = 'X';
        else if (Math.abs(ay) > 0.96) axis = 'Y';

        const wx = v2[1] * az - v2[2] * ay;
        const wy = v2[2] * ax - v2[0] * az;
        const wz = v2[0] * ay - v2[1] * ax;
        const denom = u1[0] * wx + u1[1] * wy + u1[2] * wz;
        if (Math.abs(denom) < 1e-5) continue;

        const dxP = p1.x - q2.x;
        const dyP = p1.y - q2.y;
        const dzP = p1.z - q2.z;
        const t = -(dxP * wx + dyP * wy + dzP * wz) / denom;
        const radiusMm = Math.abs(t);
        if (!Number.isFinite(radiusMm) || radiusMm < 0.1 || radiusMm > 5000) continue;

        const isInternal = t > 0;
        const cx = p1.x + t * u1[0];
        const cy = p1.y + t * u1[1];
        const cz = p1.z + t * u1[2];

        const existing = cylClusters.find((cl) => {
          if (cl.axis !== axis || cl.isInternal !== isInternal) return false;
          if (Math.abs(cl.radiusMm - radiusMm) > 0.15) return false;
          if (axis === 'Z') {
            return Math.hypot(cl.center[0] - cx, cl.center[1] - cy) < 0.25;
          }
          if (axis === 'X') {
            return Math.hypot(cl.center[1] - cy, cl.center[2] - cz) < 0.25;
          }
          if (axis === 'Y') {
            return Math.hypot(cl.center[0] - cx, cl.center[2] - cz) < 0.25;
          }
          return Math.hypot(cl.center[0] - cx, cl.center[1] - cy, cl.center[2] - cz) < 0.5;
        });

        if (existing) {
          existing.totalAreaMm2 += fArea;
          existing.xMin = Math.min(existing.xMin, fx0);
          existing.xMax = Math.max(existing.xMax, fx1);
          existing.yMin = Math.min(existing.yMin, fy0);
          existing.yMax = Math.max(existing.yMax, fy1);
          existing.zMin = Math.min(existing.zMin, fz0);
          existing.zMax = Math.max(existing.zMax, fz1);
        } else {
          cylClusters.push({
            radiusMm,
            center: [cx, cy, cz],
            axis,
            xMin: fx0,
            xMax: fx1,
            yMin: fy0,
            yMax: fy1,
            zMin: fz0,
            zMax: fz1,
            totalAreaMm2: fArea,
            isInternal,
          });
        }
      }
    } catch {
      // skip degenerate face
    }
  }

  const holes: DetectedHoleFeature[] = [];
  const externalCylinders: DetectedHoleFeature[] = [];
  const halfConcaveCyls: DetectedHoleFeature[] = [];

  for (const cl of cylClusters) {
    const depthMm =
      cl.axis === 'Z'
        ? cl.zMax - cl.zMin
        : cl.axis === 'X'
          ? cl.xMax - cl.xMin
          : cl.axis === 'Y'
            ? cl.yMax - cl.yMin
            : Math.max(cl.xMax - cl.xMin, cl.yMax - cl.yMin, cl.zMax - cl.zMin);

    if (depthMm <= 0.05) continue;
    const sweepRad = cl.totalAreaMm2 / (cl.radiusMm * depthMm);
    const sweepDeg = Math.min(360, round2((sweepRad * 180) / Math.PI));

    const isThrough =
      cl.axis === 'Z'
        ? cl.zMin <= ez0 + 0.25 && cl.zMax >= ez1 - 0.25
        : cl.axis === 'X'
          ? cl.xMin <= ex0 + 0.25 && cl.xMax >= ex1 - 0.25
          : cl.axis === 'Y'
            ? cl.yMin <= ey0 + 0.25 && cl.yMax >= ey1 - 0.25
            : false;

    const feat: DetectedHoleFeature = {
      diameterMm: round2(cl.radiusMm * 2),
      radiusMm: round3(cl.radiusMm),
      centerMm: [round2(cl.center[0]), round2(cl.center[1]), round2((cl.zMin + cl.zMax) / 2)],
      axis: cl.axis,
      depthMm: round2(depthMm),
      isThrough,
      sweepDeg,
      isInternal: cl.isInternal,
    };

    if (cl.isInternal) {
      if (sweepDeg >= 300) {
        holes.push(feat);
      } else if (sweepDeg >= 150 && sweepDeg <= 215 && cl.axis === 'Z') {
        halfConcaveCyls.push(feat);
      }
    } else {
      if (sweepDeg >= 65 && sweepDeg <= 115 && cl.axis === 'Z') {
        cornerFilletFaces++;
      }
      if (sweepDeg >= 240) {
        externalCylinders.push(feat);
      }
    }
  }

  // Reconstruct internal rectangular slots & pockets
  const slots: DetectedSlotFeature[] = [];
  const xPosWalls = interiorPlanes.filter((p) => p.axis === 'X' && p.normalSign === 1);
  const xNegWalls = interiorPlanes.filter((p) => p.axis === 'X' && p.normalSign === -1);
  const yPosWalls = interiorPlanes.filter((p) => p.axis === 'Y' && p.normalSign === 1);
  const yNegWalls = interiorPlanes.filter((p) => p.axis === 'Y' && p.normalSign === -1);

  const usedRectKeys = new Set<string>();
  for (const wL of xPosWalls) {
    for (const wR of xNegWalls) {
      if (wR.coord <= wL.coord + 0.5) continue;
      if (Math.abs(wL.spanMin - wR.spanMin) > 0.6 || Math.abs(wL.spanMax - wR.spanMax) > 0.6) continue;
      if (Math.abs(wL.zMin - wR.zMin) > 0.6 || Math.abs(wL.zMax - wR.zMax) > 0.6) continue;

      const xL = wL.coord;
      const xR = wR.coord;
      const yB = (wL.spanMin + wR.spanMin) / 2;
      const yT = (wL.spanMax + wR.spanMax) / 2;

      const hasBottom = yPosWalls.some(
        (wB) =>
          Math.abs(wB.coord - yB) < 0.6 &&
          Math.abs(wB.spanMin - xL) < 0.6 &&
          Math.abs(wB.spanMax - xR) < 0.6,
      );
      const hasTop = yNegWalls.some(
        (wT) =>
          Math.abs(wT.coord - yT) < 0.6 &&
          Math.abs(wT.spanMin - xL) < 0.6 &&
          Math.abs(wT.spanMax - xR) < 0.6,
      );
      if (hasBottom && hasTop) {
        const dxSlot = round2(xR - xL);
        const dySlot = round2(yT - yB);
        const cxSlot = round2((xL + xR) / 2);
        const cySlot = round2((yB + yT) / 2);
        const key = `${cxSlot.toFixed(1)}:${cySlot.toFixed(1)}:${dxSlot.toFixed(1)}:${dySlot.toFixed(1)}`;
        if (!usedRectKeys.has(key)) {
          usedRectKeys.add(key);
          const zMin = Math.min(wL.zMin, wR.zMin);
          const zMax = Math.max(wL.zMax, wR.zMax);
          slots.push({
            kind: 'RECT_SLOT',
            lengthMm: Math.max(dxSlot, dySlot),
            widthMm: Math.min(dxSlot, dySlot),
            depthMm: round2(zMax - zMin),
            centerXY: [cxSlot, cySlot],
            isThrough: zMin <= ez0 + 0.25 && zMax >= ez1 - 0.25,
            roundedEnds: false,
          });
        }
      }
    }
  }

  // Reconstruct stadium/rounded slots
  const usedHalfIdx = new Set<number>();
  for (let i = 0; i < halfConcaveCyls.length; i++) {
    if (usedHalfIdx.has(i)) continue;
    for (let j = i + 1; j < halfConcaveCyls.length; j++) {
      if (usedHalfIdx.has(j)) continue;
      const a = halfConcaveCyls[i];
      const b = halfConcaveCyls[j];
      if (Math.abs(a.radiusMm - b.radiusMm) > 0.2) continue;
      if (Math.abs(a.depthMm - b.depthMm) > 0.5) continue;
      const centerDist = Math.hypot(a.centerMm[0] - b.centerMm[0], a.centerMm[1] - b.centerMm[1]);
      if (centerDist < 0.5) continue;
      const alignedX = Math.abs(a.centerMm[1] - b.centerMm[1]) < 0.35;
      const alignedY = Math.abs(a.centerMm[0] - b.centerMm[0]) < 0.35;
      if (!alignedX && !alignedY) continue;
      usedHalfIdx.add(i);
      usedHalfIdx.add(j);
      slots.push({
        kind: 'STADIUM_SLOT',
        lengthMm: round2(centerDist + 2 * a.radiusMm),
        widthMm: round2(2 * a.radiusMm),
        depthMm: round2((a.depthMm + b.depthMm) / 2),
        centerXY: [
          round2((a.centerMm[0] + b.centerMm[0]) / 2),
          round2((a.centerMm[1] + b.centerMm[1]) / 2),
        ],
        isThrough: a.isThrough && b.isThrough,
        roundedEnds: true,
      });
      break;
    }
  }

  return {
    isValid,
    solidCount: solids.length || 1,
    faceCount: faces.length,
    volumeMm3: round2(volMm3),
    volumeCm3: round2(volMm3 / 1000),
    bounds,
    holes,
    externalCylinders,
    slots,
    cornerChamferFaces,
    cornerFilletFaces,
  };
}

/**
 * Formally verifies a compiled OpenCASCADE 8.0 Shape3D against every geometric requirement
 * in a `GeometricContract`, returning millimeter-precision pass/fail checks & counterexamples.
 */
export function verifyShapeAgainstContract(
  shape: replicad.Shape3D,
  contract: GeometricContract,
): BrepProofReport {
  const det = inspectOcctBrepFeatures(shape);
  const checks: BrepProofCheck[] = [];
  const counterexamples: string[] = [];

  // 1. Topology & Manifold Check
  const topoOk = det.isValid && det.solidCount >= contract.expectedBodyCount && det.volumeMm3 > 1;
  checks.push({
    id: 'topo_valid',
    category: 'TOPOLOGY',
    label: 'OCCT BRepCheck Manifold Validity',
    expected: `Valid B-Rep, ${contract.expectedBodyCount} solid${contract.expectedBodyCount > 1 ? 's' : ''}`,
    measured: `${det.isValid ? 'VALID' : 'INVALID'}, ${det.solidCount} solid${det.solidCount > 1 ? 's' : ''}, ${det.faceCount} faces`,
    pass: topoOk,
    severity: 'CRITICAL',
  });
  if (!topoOk) {
    counterexamples.push(
      `TOPOLOGY FAIL: Expected valid B-Rep with ${contract.expectedBodyCount} solid(s), got isValid=${det.isValid}, solidCount=${det.solidCount}.`,
    );
  }

  // 2. Outer Envelope Bounding Box Check
  if (
    (contract.baseKind === 'RECT_PLATE' || contract.baseKind === 'HOLLOW_ENCLOSURE' || contract.baseKind === 'HEATSINK') &&
    contract.envelope.lengthMm &&
    contract.envelope.widthMm &&
    (contract.envelope.heightMm ?? contract.envelope.thicknessMm)
  ) {
    const expZ = (contract.envelope.heightMm ?? contract.envelope.thicknessMm)!;
    const expSorted = [contract.envelope.lengthMm, contract.envelope.widthMm, expZ].sort((a, b) => b - a);
    const measSorted = [det.bounds.dx, det.bounds.dy, det.bounds.dz].sort((a, b) => b - a);
    const maxDelta = Math.max(
      Math.abs(expSorted[0] - measSorted[0]),
      Math.abs(expSorted[1] - measSorted[1]),
      Math.abs(expSorted[2] - measSorted[2]),
    );
    const envOk = maxDelta <= 0.4;
    checks.push({
      id: 'envelope_dims',
      category: 'ENVELOPE',
      label: 'Outer Envelope Dimensions',
      expected: `${contract.envelope.lengthMm} × ${contract.envelope.widthMm} × ${expZ} mm`,
      measured: `${det.bounds.dx.toFixed(2)} × ${det.bounds.dy.toFixed(2)} × ${det.bounds.dz.toFixed(2)} mm`,
      pass: envOk,
      deltaMm: round2(maxDelta),
      severity: 'CRITICAL',
    });
    if (!envOk) {
      counterexamples.push(
        `ENVELOPE FAIL: Expected ${contract.envelope.lengthMm}×${contract.envelope.widthMm}×${expZ} mm, measured ${det.bounds.dx.toFixed(1)}×${det.bounds.dy.toFixed(1)}×${det.bounds.dz.toFixed(1)} mm.`,
      );
    }
  } else if (
    (contract.baseKind === 'CYLINDER_FLANGE' || contract.baseKind === 'HOLLOW_TUBE') &&
    contract.envelope.outerDiameterMm &&
    contract.envelope.thicknessMm
  ) {
    const expOd = contract.envelope.outerDiameterMm;
    const expH = contract.envelope.thicknessMm;
    const expSorted = [expOd, expOd, expH].sort((a, b) => b - a);
    const measSorted = [det.bounds.dx, det.bounds.dy, det.bounds.dz].sort((a, b) => b - a);
    const maxDelta = Math.max(
      Math.abs(expSorted[0] - measSorted[0]),
      Math.abs(expSorted[1] - measSorted[1]),
      Math.abs(expSorted[2] - measSorted[2]),
    );
    const envOk = maxDelta <= 0.4;
    checks.push({
      id: 'envelope_cyl',
      category: 'ENVELOPE',
      label: 'Flange / Disc Envelope',
      expected: `Ø${expOd} × ${expH} mm`,
      measured: `${det.bounds.dx.toFixed(2)} × ${det.bounds.dy.toFixed(2)} × ${det.bounds.dz.toFixed(2)} mm`,
      pass: envOk,
      deltaMm: round2(maxDelta),
      severity: 'CRITICAL',
    });
    if (!envOk) {
      counterexamples.push(
        `ENVELOPE FAIL: Expected Ø${expOd}×${expH} mm, measured ${det.bounds.dx.toFixed(1)}×${det.bounds.dy.toFixed(1)}×${det.bounds.dz.toFixed(1)} mm.`,
      );
    }
  } else if (
    contract.baseKind === 'STEPPED_SHAFT' &&
    contract.envelope.outerDiameterMm &&
    contract.envelope.lengthMm
  ) {
    const expOd = contract.envelope.outerDiameterMm;
    const expL = contract.envelope.lengthMm;
    const expSorted = [expOd, expOd, expL].sort((a, b) => b - a);
    const measSorted = [det.bounds.dx, det.bounds.dy, det.bounds.dz].sort((a, b) => b - a);
    const maxDelta = Math.max(
      Math.abs(expSorted[0] - measSorted[0]),
      Math.abs(expSorted[1] - measSorted[1]),
      Math.abs(expSorted[2] - measSorted[2]),
    );
    const envOk = maxDelta <= 0.45;
    checks.push({
      id: 'envelope_shaft',
      category: 'ENVELOPE',
      label: 'Stepped Shaft Envelope',
      expected: `Max Ø${expOd} × L=${expL} mm (${contract.shaftSections?.length ?? 0} steps)`,
      measured: `${det.bounds.dx.toFixed(2)} × ${det.bounds.dy.toFixed(2)} × ${det.bounds.dz.toFixed(2)} mm (${det.externalCylinders.length} cylindrical steps)`,
      pass: envOk,
      deltaMm: round2(maxDelta),
      severity: 'CRITICAL',
    });
    if (!envOk) {
      counterexamples.push(
        `ENVELOPE FAIL: Expected stepped shaft max Ø${expOd}×L=${expL} mm, measured ${det.bounds.dx.toFixed(1)}×${det.bounds.dy.toFixed(1)}×${det.bounds.dz.toFixed(1)} mm.`,
      );
    }
  } else if (contract.baseKind === 'HEX_PRISM' && contract.envelope.acrossFlatsMm && contract.envelope.thicknessMm) {
    const af = contract.envelope.acrossFlatsMm;
    const ac = round2((2 * af) / Math.sqrt(3));
    const h = contract.envelope.thicknessMm;
    const expSorted = [ac, af, h].sort((a, b) => b - a);
    const measSorted = [det.bounds.dx, det.bounds.dy, det.bounds.dz].sort((a, b) => b - a);
    const maxDelta = Math.max(
      Math.abs(expSorted[0] - measSorted[0]),
      Math.abs(expSorted[1] - measSorted[1]),
      Math.abs(expSorted[2] - measSorted[2]),
    );
    const envOk = maxDelta <= 0.5;
    checks.push({
      id: 'envelope_hex',
      category: 'ENVELOPE',
      label: 'Hexagon Across-Flats & Height',
      expected: `AF ${af} mm (AC ${ac} mm) × H ${h} mm`,
      measured: `${det.bounds.dx.toFixed(2)} × ${det.bounds.dy.toFixed(2)} × ${det.bounds.dz.toFixed(2)} mm`,
      pass: envOk,
      deltaMm: round2(maxDelta),
      severity: 'CRITICAL',
    });
    if (!envOk) {
      counterexamples.push(`ENVELOPE FAIL: Hex AF ${af}×H ${h} mm mismatch.`);
    }
  }

  // 3A. Flat Flange Guard (Catches unrequested stepped hubs/collars!)
  if (contract.forbidUnrequestedStep && contract.envelope.outerDiameterMm) {
    const straySteps = det.externalCylinders.filter(
      (c) => Math.abs(c.diameterMm - contract.envelope.outerDiameterMm!) > 0.6,
    );
    const flatOk = straySteps.length === 0;
    checks.push({
      id: 'flat_flange_guard',
      category: 'CORNERS',
      label: 'Flat Flange Profile (No Unrequested Hub Step)',
      expected: `Single flat Ø${contract.envelope.outerDiameterMm} mm cylinder (0 raised steps)`,
      measured: flatOk
        ? `Flat Ø${contract.envelope.outerDiameterMm} mm profile (0 unrequested steps)`
        : `${straySteps.length} unrequested stepped cylinder(s): ${straySteps.map((s) => `Ø${s.diameterMm}`).join(', ')}`,
      pass: flatOk,
      severity: 'CRITICAL',
    });
    if (!flatOk) {
      counterexamples.push(
        `FLAT FLANGE FAIL: User requested a flat circular flange Ø${contract.envelope.outerDiameterMm}×${contract.envelope.thicknessMm} mm, but compiled B-Rep contains unrequested stepped cylinder(s) (${straySteps.map((s) => `Ø${s.diameterMm}`).join(', ')})!`,
      );
    }
  }

  // 3B. Corner Treatment Check (Catches unrequested chamfers on sharp rectangular plates!)
  if (contract.forbidUnrequestedCornerChamfers) {
    const sharpOk = det.cornerChamferFaces === 0;
    checks.push({
      id: 'corners_sharp',
      category: 'CORNERS',
      label: 'Corner Geometry (Unrequested Chamfer Guard)',
      expected: 'Sharp 90° corners (0 chamfer planes)',
      measured:
        det.cornerChamferFaces === 0
          ? 'Sharp 90° corners (0 chamfers)'
          : `${det.cornerChamferFaces} unrequested corner chamfer face(s)`,
      pass: sharpOk,
      severity: 'CRITICAL',
    });
    if (!sharpOk) {
      counterexamples.push(
        `CORNER FAIL: User requested a sharp rectangular plate with NO chamfers, but compiled B-Rep contains ${det.cornerChamferFaces} unrequested corner chamfer faces!`,
      );
    }
  } else if (contract.cornerFilletMm) {
    const filletOk = det.cornerFilletFaces >= 4;
    checks.push({
      id: 'corners_fillet',
      category: 'CORNERS',
      label: `Corner Fillets (R${contract.cornerFilletMm} mm)`,
      expected: `4× R${contract.cornerFilletMm} mm corner fillets`,
      measured: `${det.cornerFilletFaces} cylindrical corner fillet face(s)`,
      pass: filletOk,
      severity: 'MAJOR',
    });
    if (!filletOk) {
      counterexamples.push(
        `FILLET FAIL: Expected 4 corner fillets of R${contract.cornerFilletMm} mm, detected ${det.cornerFilletFaces}.`,
      );
    }
  }

  // 4. Cylindrical Hole Requirements (Exact count, diameter, through/blind, coordinates OR rotation-invariant PCD!)
  const matchedHoleIndices = new Set<number>();
  const envCx = (det.bounds.xMin + det.bounds.xMax) / 2;
  const envCy = (det.bounds.yMin + det.bounds.yMax) / 2;

  for (const hReq of contract.holes) {
    const matchingDia = det.holes
      .map((h, idx) => ({ h, idx }))
      .filter(({ h, idx }) => {
        if (matchedHoleIndices.has(idx)) return false;
        if (Math.abs(h.diameterMm - hReq.diameterMm) > 0.35) return false;
        // When counterbored, the thru bore is slightly shorter than full plate thickness (it starts at counterbore bottom)
        const requiresFullThru = hReq.through && !hReq.counterboreDiaMm && !hReq.countersinkDiaMm;
        return !requiresFullThru || h.isThrough;
      });

    let coordPassed = true;
    let maxPosErr = 0;
    let matchedCount = 0;
    let extraNote = '';

    if (hReq.placement === 'BOLT_CIRCLE' && hReq.bcdMm) {
      // Rotation-invariant PCD proof: verify exact radius r = PCD/2 AND uniform angular spacing 360/N!
      const targetR = hReq.bcdMm / 2;
      const onPcd = matchingDia.filter(({ h }) => {
        const rx = h.centerMm[0] - envCx;
        const ry = h.centerMm[1] - envCy;
        const rErr = Math.abs(Math.hypot(rx, ry) - targetR);
        return rErr <= 0.55;
      });

      if (onPcd.length === hReq.count) {
        const angles = onPcd
          .map(({ h }) => {
            const a = (Math.atan2(h.centerMm[1] - envCy, h.centerMm[0] - envCx) * 180) / Math.PI;
            return a < 0 ? a + 360 : a;
          })
          .sort((a, b) => a - b);

        const expectedStep = 360 / hReq.count;
        let maxAngErr = 0;
        for (let i = 0; i < angles.length; i++) {
          const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + 360;
          maxAngErr = Math.max(maxAngErr, Math.abs(next - angles[i] - expectedStep));
        }

        for (const { h, idx } of onPcd) {
          matchedHoleIndices.add(idx);
          const rErr = Math.abs(Math.hypot(h.centerMm[0] - envCx, h.centerMm[1] - envCy) - targetR);
          maxPosErr = Math.max(maxPosErr, rErr);
        }
        matchedCount = onPcd.length;
        coordPassed = maxAngErr <= 1.2;
        extraNote = ` on Ø${hReq.bcdMm.toFixed(1)} PCD (Δr ${maxPosErr.toFixed(2)} mm, Δθ ${maxAngErr.toFixed(1)}°)`;
      } else {
        matchedCount = onPcd.length;
        coordPassed = false;
      }
    } else if (hReq.expectedCentersXY && hReq.expectedCentersXY.length > 0) {
      for (const [ex, ey] of hReq.expectedCentersXY) {
        let bestIdx = -1;
        let bestDist = Infinity;
        for (const { h, idx } of matchingDia) {
          if (matchedHoleIndices.has(idx)) continue;
          const rx = h.centerMm[0] - envCx;
          const ry = h.centerMm[1] - envCy;
          const dDirect = Math.hypot(rx - ex, ry - ey);
          const dSwapped = Math.hypot(rx - ey, ry - ex);
          const d = Math.min(dDirect, dSwapped);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = idx;
          }
        }
        if (bestIdx >= 0 && bestDist <= 0.65) {
          matchedHoleIndices.add(bestIdx);
          matchedCount++;
          maxPosErr = Math.max(maxPosErr, bestDist);
        } else {
          coordPassed = false;
          if (Number.isFinite(bestDist)) maxPosErr = Math.max(maxPosErr, bestDist);
        }
      }
    } else {
      for (const { idx } of matchingDia.slice(0, hReq.count)) {
        matchedHoleIndices.add(idx);
        matchedCount++;
      }
      coordPassed = matchedCount >= hReq.count;
    }

    // Verify counterbore cylinders if requested
    let cbPass = true;
    let cbNote = '';
    if (hReq.counterboreDiaMm) {
      const cbHoles = det.holes.filter(
        (h) => Math.abs(h.diameterMm - hReq.counterboreDiaMm!) <= 0.4 && !h.isThrough,
      );
      cbPass = cbHoles.length >= hReq.count;
      cbNote = cbPass
        ? ` + ${cbHoles.length}× Ø${hReq.counterboreDiaMm} counterbores`
        : ` (missing Ø${hReq.counterboreDiaMm} counterbores: found ${cbHoles.length}/${hReq.count})`;
    }

    const holeOk = matchedCount === hReq.count && coordPassed && cbPass;
    const sampleHolesDesc =
      matchingDia.length > 0
        ? `${matchingDia.length}× Ø${matchingDia[0].h.diameterMm.toFixed(2)} mm detected (matched ${matchedCount}/${hReq.count})${cbNote}`
        : `${det.holes.length} total hole(s) detected (${det.holes.map((h) => `Ø${h.diameterMm}`).join(', ') || 'none'})`;

    checks.push({
      id: hReq.id,
      category: 'HOLES',
      label: hReq.label,
      expected: `${hReq.count}× Ø${hReq.diameterMm} mm ${hReq.through ? 'through' : 'blind'}${hReq.insetMm ? `, ${hReq.insetMm} mm corner inset` : hReq.bcdMm ? `, Ø${hReq.bcdMm} PCD` : ''}`,
      measured: holeOk
        ? `${matchedCount}× Ø${hReq.diameterMm.toFixed(2)} mm exact${extraNote || ` (pos err ${maxPosErr.toFixed(2)} mm)`}${cbNote}`
        : sampleHolesDesc,
      pass: holeOk,
      deltaMm: Number.isFinite(maxPosErr) ? round2(maxPosErr) : undefined,
      severity: 'CRITICAL',
    });

    if (!holeOk) {
      counterexamples.push(
        `HOLE FAIL (${hReq.label}): Expected ${hReq.count}× Ø${hReq.diameterMm} mm ${hReq.through ? 'through-' : ''}holes${
          hReq.bcdMm
            ? ` equally spaced on Ø${hReq.bcdMm} mm PCD`
            : hReq.expectedCentersXY
              ? ` at ${hReq.expectedCentersXY.map(([x, y]) => `(${x}, ${y})`).join(', ')}`
              : ''
        }, but verified only ${matchedCount}/${hReq.count} matching holes (detected: ${det.holes
          .map((h) => `Ø${h.diameterMm}@(${round2(h.centerMm[0] - envCx)},${round2(h.centerMm[1] - envCy)})`)
          .join(', ') || 'NONE'}).`,
      );
    }
  }

  // 5. Slot & Pocket Requirements
  for (const sReq of contract.slots) {
    const expL = Math.max(sReq.lengthMm, sReq.widthMm);
    const expW = Math.min(sReq.lengthMm, sReq.widthMm);
    const match = det.slots.find((s) => {
      const dimOk = Math.abs(s.lengthMm - expL) <= 0.5 && Math.abs(s.widthMm - expW) <= 0.5;
      const rx = s.centerXY[0] - envCx;
      const ry = s.centerXY[1] - envCy;
      const posOk =
        Math.hypot(rx - sReq.centerXY[0], ry - sReq.centerXY[1]) <= 0.8 ||
        Math.hypot(rx - sReq.centerXY[1], ry - sReq.centerXY[0]) <= 0.8;
      const thruOk = !sReq.through || s.isThrough;
      const shapeOk = sReq.roundedEnds ? s.roundedEnds : !s.roundedEnds;
      return dimOk && posOk && thruOk && shapeOk;
    });

    const slotOk = Boolean(match);
    checks.push({
      id: sReq.id,
      category: 'SLOTS',
      label: sReq.label,
      expected: `${sReq.lengthMm} × ${sReq.widthMm} mm ${sReq.roundedEnds ? 'rounded' : 'rectangular'} ${sReq.through ? 'through-slot' : 'pocket'} at (${sReq.centerXY[0]}, ${sReq.centerXY[1]})`,
      measured: match
        ? `${match.lengthMm.toFixed(2)} × ${match.widthMm.toFixed(2)} mm ${match.roundedEnds ? 'rounded' : 'rectangular'} ${match.isThrough ? 'through' : `depth ${match.depthMm} mm`} at (${round2(match.centerXY[0] - envCx)}, ${round2(match.centerXY[1] - envCy)})`
        : det.slots.length > 0
          ? `Found slot ${det.slots[0].lengthMm}×${det.slots[0].widthMm} mm (${det.slots[0].kind})`
          : 'NOT FOUND in compiled B-Rep',
      pass: slotOk,
      severity: 'CRITICAL',
    });

    if (!slotOk) {
      counterexamples.push(
        `SLOT FAIL (${sReq.label}): Expected ${sReq.lengthMm}×${sReq.widthMm} mm ${sReq.roundedEnds ? 'rounded/stadium' : 'rectangular'} ${sReq.through ? 'through-slot' : 'pocket'} at (${sReq.centerXY[0]}, ${sReq.centerXY[1]}), NOT FOUND in OCCT B-Rep!`,
      );
    }
  }

  // 6. Unrequested Center Circular Bore Guard
  if (contract.forbidUnrequestedCenterBore) {
    const strayCenterBore = det.holes.find(
      (h, idx) =>
        !matchedHoleIndices.has(idx) &&
        Math.hypot(h.centerMm[0] - envCx, h.centerMm[1] - envCy) < 1.5,
    );
    const noStrayBore = !strayCenterBore;
    checks.push({
      id: 'no_stray_center_bore',
      category: 'HOLES',
      label: 'Center Feature Shape Guard (No Circular Bore)',
      expected: '0 unrequested circular bores at center',
      measured: noStrayBore
        ? '0 unrequested center bores'
        : `Unrequested Ø${strayCenterBore.diameterMm.toFixed(1)} mm circular bore at center`,
      pass: noStrayBore,
      severity: 'CRITICAL',
    });
    if (!noStrayBore) {
      counterexamples.push(
        `UNREQUESTED FEATURE FAIL: Detected an unrequested Ø${strayCenterBore.diameterMm.toFixed(1)} mm circular bore at center (0, 0) instead of the requested rectangular slot!`,
      );
    }
  }

  // 7. Exact Closed-Form Analytical Volume Proof
  if (contract.expectedVolumeMm3 && contract.expectedVolumeMm3 > 10) {
    const expCm3 = contract.expectedVolumeMm3 / 1000;
    const pctErr = Math.abs(det.volumeMm3 - contract.expectedVolumeMm3) / contract.expectedVolumeMm3;
    const volOk = pctErr <= 0.015;
    checks.push({
      id: 'analytical_volume',
      category: 'VOLUME',
      label: 'Analytical Solid Volume Conservation',
      expected: `${expCm3.toFixed(2)} cm³ (${contract.expectedVolumeMm3.toFixed(0)} mm³)`,
      measured: `${det.volumeCm3.toFixed(2)} cm³ (Δ ${(pctErr * 100).toFixed(2)}%)`,
      pass: volOk,
      severity: 'MAJOR',
    });
    if (!volOk) {
      counterexamples.push(
        `VOLUME FAIL: Analytical volume is ${expCm3.toFixed(2)} cm³, but compiled B-Rep measures ${det.volumeCm3.toFixed(2)} cm³ (${(pctErr * 100).toFixed(1)}% error).`,
      );
    }
  }

  const totalCount = checks.length;
  const passedCount = checks.filter((c) => c.pass).length;
  const hasCriticalFail = checks.some((c) => !c.pass && c.severity === 'CRITICAL');
  const score = totalCount > 0 ? Math.round((passedCount / totalCount) * 100) : 100;
  const passed = !hasCriticalFail && passedCount === totalCount;

  const summary = passed
    ? `OCCT B-Rep Proof PASSED (${passedCount}/${totalCount} checks · 100%): ${det.bounds.dx.toFixed(1)}×${det.bounds.dy.toFixed(1)}×${det.bounds.dz.toFixed(1)} mm, ${det.holes.length} holes, ${det.slots.length} slots, ${det.volumeCm3.toFixed(2)} cm³.`
    : `OCCT B-Rep Proof FAILED (${passedCount}/${totalCount} checks · ${score}%): ${counterexamples[0] || 'Geometric discrepancy detected.'}`;

  return {
    passed,
    score,
    passedCount,
    totalCount,
    summary,
    checks,
    counterexamples,
    detected: {
      boundingBoxMm: [round2(det.bounds.dx), round2(det.bounds.dy), round2(det.bounds.dz)],
      volumeCm3: det.volumeCm3,
      holeCount: det.holes.length,
      slotCount: det.slots.length,
      cornerChamferFaces: det.cornerChamferFaces,
      solidCount: det.solidCount,
      isValid: det.isValid,
    },
  };
}
