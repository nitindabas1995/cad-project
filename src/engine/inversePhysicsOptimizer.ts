import { synthesizeEquationCadSpec, type EquationPresetId } from './equationCad';
import type { ExtractedBlueprintSpec } from './types';

export type InverseArchetype = 'rao_bell_nozzle' | 'regen_chamber' | 'naca_rotor';

export type InverseAlloyId = 'INCONEL_718' | 'TI6AL4V' | 'CU_C18150' | 'AL_6061';

export interface InverseAlloyProps {
  id: InverseAlloyId;
  name: string;
  densityKgM3: number;
  yieldMpa: number;
  materialUsdPerKg: number;
  maxTempK: number;
}

export const INVERSE_ALLOYS: Record<InverseAlloyId, InverseAlloyProps> = {
  INCONEL_718: {
    id: 'INCONEL_718',
    name: 'Inconel 718 (AMS 5662)',
    densityKgM3: 8190,
    yieldMpa: 1035,
    materialUsdPerKg: 98,
    maxTempK: 980,
  },
  TI6AL4V: {
    id: 'TI6AL4V',
    name: 'Ti-6Al-4V Grade 5 (AMS 4928)',
    densityKgM3: 4430,
    yieldMpa: 880,
    materialUsdPerKg: 115,
    maxTempK: 670,
  },
  CU_C18150: {
    id: 'CU_C18150',
    name: 'Copper-Chromium-Zirconium (C18150)',
    densityKgM3: 8890,
    yieldMpa: 410,
    materialUsdPerKg: 42,
    maxTempK: 750,
  },
  AL_6061: {
    id: 'AL_6061',
    name: 'Al 6061-T6 (AMS 4027)',
    densityKgM3: 2700,
    yieldMpa: 276,
    materialUsdPerKg: 12,
    maxTempK: 420,
  },
};

export interface InversePhysicsContract {
  archetype: InverseArchetype;
  alloy: InverseAlloyId;
  designPressureBar: number;
  massFlowKgS: number;
  targetRatio: number; // Expansion ratio (nozzle), channel count target (regen), or blade twist target (rotor)
  minFos: number;
  maxMassGrams: number;
  maxOverhangPct: number;
}

export interface ParetoCandidatePoint {
  id: string;
  genes: number[]; // Normalized [0, 1] design vector
  params: Record<string, number>;
  massGrams: number;
  structuralFos: number;
  overhangPct: number;
  unitCostUsd: number;
  performanceMetric: number;
  performanceLabel: string;
  feasible: boolean;
  constraintViolation: number;
  rank: number;
  crowdingDistance: number;
}

export interface ParetoWinnerDesign {
  role: 'MIN_MASS' | 'MAX_FOS' | 'LOWEST_COST';
  title: string;
  badge: string;
  rationale: string;
  point: ParetoCandidatePoint;
  spec: ExtractedBlueprintSpec;
}

export interface InverseOptimizationResult {
  contract: InversePhysicsContract;
  generations: number;
  populationSize: number;
  evaluatedCount: number;
  feasibleCount: number;
  solveTimeMs: number;
  paretoFront: ParetoCandidatePoint[];
  allSamples: ParetoCandidatePoint[];
  winners: ParetoWinnerDesign[];
}

interface GeneBounds {
  key: string;
  min: number;
  max: number;
  step: number;
}

function getGeneBounds(archetype: InverseArchetype): GeneBounds[] {
  if (archetype === 'rao_bell_nozzle') {
    return [
      { key: 'throatDiameterMm', min: 12, max: 32, step: 1 },
      { key: 'expansionRatio', min: 3.0, max: 10.5, step: 0.5 },
      { key: 'bellLengthPct', min: 70, max: 95, step: 5 },
      { key: 'wallThicknessMm', min: 1.5, max: 5.5, step: 0.25 },
      { key: 'boltCount', min: 4, max: 12, step: 2 },
    ];
  }
  if (archetype === 'regen_chamber') {
    return [
      { key: 'innerBoreMm', min: 26, max: 52, step: 2 },
      { key: 'jacketOdMm', min: 52, max: 88, step: 2 },
      { key: 'channelCount', min: 10, max: 24, step: 2 },
      { key: 'axialLengthMm', min: 45, max: 95, step: 5 },
      { key: 'ribThicknessMm', min: 1.4, max: 3.8, step: 0.2 },
    ];
  }
  return [
    { key: 'camberPct', min: 1, max: 6, step: 1 },
    { key: 'thicknessPct', min: 9, max: 18, step: 1 },
    { key: 'bladeCount', min: 6, max: 14, step: 1 },
    { key: 'tipDiameterMm', min: 60, max: 108, step: 2 },
    { key: 'twistDeg', min: 18, max: 48, step: 2 },
  ];
}

// Deterministic Mulberry32 PRNG for reproducible engineering optimization
function createPrng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function decodeGenes(genes: number[], bounds: GeneBounds[]): Record<string, number> {
  const params: Record<string, number> = {};
  for (let i = 0; i < bounds.length; i++) {
    const b = bounds[i];
    const g = Math.max(0, Math.min(1, genes[i] ?? 0.5));
    const raw = b.min + g * (b.max - b.min);
    const snapped = Math.round(raw / b.step) * b.step;
    params[b.key] = Number(Math.max(b.min, Math.min(b.max, snapped)).toFixed(3));
  }
  if (params.jacketOdMm !== undefined && params.innerBoreMm !== undefined) {
    params.jacketOdMm = Math.max(params.innerBoreMm + 18, params.jacketOdMm);
  }
  return params;
}

function evaluateCandidate(
  id: string,
  genes: number[],
  bounds: GeneBounds[],
  contract: InversePhysicsContract,
): ParetoCandidatePoint {
  const params = decodeGenes(genes, bounds);
  const alloy = INVERSE_ALLOYS[contract.alloy];
  const pMpa = contract.designPressureBar * 0.1;

  let volumeCm3 = 30;
  let structuralFos = 2.0;
  let overhangPct = 8.0;
  let perfVal = 0;
  let perfLabel = '';

  if (contract.archetype === 'rao_bell_nozzle') {
    const Dt = params.throatDiameterMm;
    const eps = params.expansionRatio;
    const bellPct = params.bellLengthPct / 100;
    const tw = params.wallThicknessMm;
    const Rt = Dt / 2;
    const Re = Rt * Math.sqrt(eps);
    const Rc = Rt * 1.65;
    const Ldiv = Math.max(18, bellPct * ((Re - Rt) / Math.tan((15 * Math.PI) / 180)));
    const Lconv = Math.max(14, (Rc - Rt) * 1.25 + 8);
    const Ltot = Lconv + Ldiv;

    const rMean = (Rc + Rt + Re) / 3;
    const shellVolMm3 = Math.PI * ((rMean + tw) ** 2 - rMean ** 2) * Ltot;
    const flangeR = Math.max(Rc + tw + 11, Re + tw + 6);
    const flangeT = Math.max(7, tw * 2.4);
    const flangeVolMm3 = Math.PI * (flangeR ** 2 - Rc ** 2) * flangeT;
    volumeCm3 = (shellVolMm3 + flangeVolMm3) / 1000;

    // Realistic thin-wall rocket nozzle combined stress:
    // Pressure hoop + axial thrust/flange bending (with Kt=2.35 junction SCF) + mild thermal gradient
    const sigmaHoop = (pMpa * Rc * 2.35) / Math.max(0.8, tw);
    const sigmaBend = (pMpa * 18.5 * Math.sqrt(eps)) / Math.max(1.0, tw * tw * 0.42);
    const sigmaThermal = 48 * Math.pow(tw / 2.5, 0.35) * (contract.designPressureBar / 45);
    const sigmaVm = Math.sqrt(
      (sigmaHoop + sigmaBend) ** 2 + sigmaThermal ** 2 + 0.35 * sigmaHoop * sigmaThermal,
    );
    structuralFos = alloy.yieldMpa / Math.max(25, sigmaVm);

    // LPBF overhang increases with rapid divergence (shorter bellPct & larger eps)
    const wallSlopeDeg = Math.atan2(Re - Rt, Ldiv) * (180 / Math.PI);
    overhangPct = Math.max(1.2, Math.min(34, (wallSlopeDeg - 16) * 1.25 + (flangeR - Rc - tw) * 0.32));

    const machExit = 1.0 + 1.45 * Math.pow(Math.max(0.5, eps - 1), 0.42);
    perfVal = Number(machExit.toFixed(2));
    perfLabel = `Mach ${perfVal}`;
  } else if (contract.archetype === 'regen_chamber') {
    const Di = params.innerBoreMm;
    const Do = params.jacketOdMm;
    const N = params.channelCount;
    const L = params.axialLengthMm;
    const rib = params.ribThicknessMm;
    const rIn = Di / 2;
    const rOut = Do / 2;
    const wallT = Math.max(2.2, (rOut - rIn) * 0.24);
    const chanH = Math.max(1.5, rOut - rIn - 2 * wallT);
    const meanCirc = Math.PI * (rIn + wallT + rOut - wallT);
    const chanW = Math.max(1.4, meanCirc / N - rib);

    const grossVolMm3 = Math.PI * (rOut ** 2 - rIn ** 2) * L;
    const chanCutMm3 = N * chanW * chanH * Math.max(10, L - 11);
    const flangeVolMm3 = Math.PI * ((rOut + 11) ** 2 - rIn ** 2) * 9;
    volumeCm3 = Math.max(12, (grossVolMm3 - chanCutMm3 + flangeVolMm3) / 1000);

    // Channel rib hoop + liner bending stress
    const sigmaHoop = (pMpa * rOut) / Math.max(1.2, wallT * 1.45);
    const sigmaRib = (pMpa * chanW) / Math.max(0.8, rib);
    const sigmaVm = Math.sqrt(sigmaHoop ** 2 + sigmaRib ** 2 + 75 ** 2);
    structuralFos = alloy.yieldMpa / Math.max(15, sigmaVm);

    // Internal horizontal channel roof overhang scales with channel width
    overhangPct = Math.max(1.5, Math.min(32, (chanW - 1.8) * 3.8 + 2.5));
    const coolantAreaMm2 = N * chanW * chanH;
    perfVal = Number(coolantAreaMm2.toFixed(0));
    perfLabel = `${perfVal} mm² flow`;
  } else {
    // NACA 4-Digit Twisted Rotor
    const tPct = params.thicknessPct;
    const Z = params.bladeCount;
    const tipOd = params.tipDiameterMm;
    const twist = params.twistDeg;
    const hubOd = tipOd * 0.44;
    const bore = hubOd * 0.45;
    const axialLen = tipOd * 0.34;
    const chord = axialLen * 0.84;
    const maxT = Math.max(1.8, (tPct / 100) * chord);

    const hubVolMm3 = Math.PI * ((hubOd / 2) ** 2 - (bore / 2) ** 2) * axialLen;
    const bladesVolMm3 = Z * ((tipOd - hubOd) / 2) * chord * maxT * 0.72;
    volumeCm3 = (hubVolMm3 + bladesVolMm3) / 1000;

    // Centrifugal + aerodynamic root bending stress at 24,000 RPM
    const omega = (24000 * 2 * Math.PI) / 60;
    const rTipM = tipOd / 2000;
    const sigmaCentrifugalMpa = (alloy.densityKgM3 * omega ** 2 * rTipM ** 2 * 0.36) / 1e6;
    const sigmaAeroMpa = (pMpa * 18 * chord) / Math.max(1.2, maxT ** 2);
    const sigmaVm = sigmaCentrifugalMpa + sigmaAeroMpa;
    structuralFos = alloy.yieldMpa / Math.max(18, sigmaVm);

    overhangPct = Math.max(2.0, Math.min(35, (twist - 16) * 0.62 + 3.5));
    const solidity = (Z * chord) / (Math.PI * ((hubOd + tipOd) / 2));
    perfVal = Number(solidity.toFixed(2));
    perfLabel = `σ = ${perfVal}`;
  }

  const massGrams = Number((volumeCm3 * (alloy.densityKgM3 / 1000)).toFixed(1));
  const unitCostUsd = Number(
    (
      65 +
      (massGrams / 1000) * alloy.materialUsdPerKg * 2.4 +
      volumeCm3 * 1.85 +
      overhangPct * 4.2
    ).toFixed(2),
  );

  // Constraint violation penalty
  let violation = 0;
  if (structuralFos < contract.minFos) {
    violation += (contract.minFos - structuralFos) * 4.0;
  }
  if (massGrams > contract.maxMassGrams) {
    violation += (massGrams - contract.maxMassGrams) / Math.max(50, contract.maxMassGrams);
  }
  if (overhangPct > contract.maxOverhangPct) {
    violation += (overhangPct - contract.maxOverhangPct) * 0.2;
  }
  // Soft adherence to user target ratio for nozzle expansion
  if (contract.archetype === 'rao_bell_nozzle') {
    const ratioDiff = Math.abs(params.expansionRatio - contract.targetRatio);
    if (ratioDiff > 1.5) violation += (ratioDiff - 1.5) * 0.35;
  }

  return {
    id,
    genes: [...genes],
    params,
    massGrams,
    structuralFos: Number(structuralFos.toFixed(2)),
    overhangPct: Number(overhangPct.toFixed(1)),
    unitCostUsd,
    performanceMetric: perfVal,
    performanceLabel: perfLabel,
    feasible: violation <= 1e-6,
    constraintViolation: Number(violation.toFixed(4)),
    rank: 0,
    crowdingDistance: 0,
  };
}

// NSGA-II constraint-dominated comparison (Deb 2002):
// Objectives to MINIMIZE: [massGrams, -structuralFos, unitCostUsd]
function dominates(a: ParetoCandidatePoint, b: ParetoCandidatePoint): boolean {
  if (a.feasible && !b.feasible) return true;
  if (!a.feasible && b.feasible) return false;
  if (!a.feasible && !b.feasible) {
    return a.constraintViolation < b.constraintViolation;
  }
  const aObj = [a.massGrams, -a.structuralFos, a.unitCostUsd];
  const bObj = [b.massGrams, -b.structuralFos, b.unitCostUsd];
  let strictlyBetter = false;
  for (let i = 0; i < 3; i++) {
    if (aObj[i] > bObj[i]) return false;
    if (aObj[i] < bObj[i]) strictlyBetter = true;
  }
  return strictlyBetter;
}

function fastNonDominatedSort(pop: ParetoCandidatePoint[]): ParetoCandidatePoint[][] {
  const fronts: ParetoCandidatePoint[][] = [[]];
  const domCount = new Array<number>(pop.length).fill(0);
  const domSets: number[][] = pop.map(() => []);

  for (let i = 0; i < pop.length; i++) {
    for (let j = 0; j < pop.length; j++) {
      if (i === j) continue;
      if (dominates(pop[i], pop[j])) {
        domSets[i].push(j);
      } else if (dominates(pop[j], pop[i])) {
        domCount[i]++;
      }
    }
    if (domCount[i] === 0) {
      pop[i].rank = 1;
      fronts[0].push(pop[i]);
    }
  }

  let fIdx = 0;
  while (fronts[fIdx] && fronts[fIdx].length > 0) {
    const nextFront: ParetoCandidatePoint[] = [];
    for (const p of fronts[fIdx]) {
      const pIdx = pop.indexOf(p);
      for (const qIdx of domSets[pIdx]) {
        domCount[qIdx]--;
        if (domCount[qIdx] === 0) {
          pop[qIdx].rank = fIdx + 2;
          nextFront.push(pop[qIdx]);
        }
      }
    }
    fIdx++;
    if (nextFront.length > 0) fronts.push(nextFront);
  }
  return fronts;
}

function assignCrowdingDistance(front: ParetoCandidatePoint[]): void {
  const n = front.length;
  if (n === 0) return;
  for (const p of front) p.crowdingDistance = 0;
  if (n <= 2) {
    for (const p of front) p.crowdingDistance = 1e6;
    return;
  }
  const getters: Array<(p: ParetoCandidatePoint) => number> = [
    (p) => p.massGrams,
    (p) => -p.structuralFos,
    (p) => p.unitCostUsd,
  ];
  for (const get of getters) {
    const sorted = [...front].sort((a, b) => get(a) - get(b));
    sorted[0].crowdingDistance = 1e6;
    sorted[n - 1].crowdingDistance = 1e6;
    const span = Math.max(1e-6, get(sorted[n - 1]) - get(sorted[0]));
    for (let i = 1; i < n - 1; i++) {
      sorted[i].crowdingDistance += (get(sorted[i + 1]) - get(sorted[i - 1])) / span;
    }
  }
}

function buildWinnerSpec(
  archetype: InverseArchetype,
  alloyId: InverseAlloyId,
  contract: InversePhysicsContract,
  point: ParetoCandidatePoint,
  roleTag: string,
): ExtractedBlueprintSpec {
  const alloy = INVERSE_ALLOYS[alloyId];
  const spec = synthesizeEquationCadSpec(archetype as EquationPresetId, point.params);
  spec.id = `nsga2-${archetype}-${roleTag.toLowerCase()}-${Date.now()}`;
  spec.partNumber = `${spec.partNumber}-${roleTag}`;
  spec.material = alloy.name;
  spec.alloyDensityKgM3 = alloy.densityKgM3;
  spec.operatingConditions.designPressureBar = contract.designPressureBar;
  spec.operatingConditions.massFlowKgS = contract.massFlowKgS;
  spec.synthesisNotes = [
    `NSGA-II Inverse Physics Winner (${roleTag}): Mass ${point.massGrams} g | FoS ${point.structuralFos}× | Overhang ${point.overhangPct}% | Est. $${point.unitCostUsd}`,
    `Contract: P=${contract.designPressureBar} bar, ṁ=${contract.massFlowKgS} kg/s, Alloy=${alloy.name}, Min FoS ≥ ${contract.minFos}×`,
    ...(spec.synthesisNotes ?? []).slice(0, 2),
  ];
  return spec;
}

/**
 * Runs a genuine NSGA-II Multi-Objective Evolutionary Optimizer to synthesize
 * 3 Pareto-optimal OpenCASCADE B-Rep candidates directly from a Physics & DFM Contract.
 */
export function runInversePhysicsOptimization(
  contract: InversePhysicsContract,
  populationSize = 32,
  generations = 18,
): InverseOptimizationResult {
  const t0 = performance.now();
  const bounds = getGeneBounds(contract.archetype);
  const dim = bounds.length;
  const seed =
    Math.round(contract.designPressureBar * 17) +
    Math.round(contract.targetRatio * 131) +
    Math.round(contract.maxMassGrams * 7) +
    contract.archetype.length * 997;
  const rand = createPrng(seed);

  let evalId = 0;
  let pop: ParetoCandidatePoint[] = [];
  const archive = new Map<string, ParetoCandidatePoint>();
  const register = (pt: ParetoCandidatePoint) => {
    const key = Object.values(pt.params).join('|');
    if (!archive.has(key)) archive.set(key, pt);
  };

  // Latin-Hypercube-style stratified initialization with independent per-dimension permutations
  const perms = bounds.map(() => {
    const arr = Array.from({ length: populationSize }, (_, i) => i);
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  });

  for (let i = 0; i < populationSize; i++) {
    const genes = bounds.map((_, d) =>
      Math.max(0, Math.min(1, (perms[d][i] + rand()) / populationSize)),
    );
    const cand = evaluateCandidate(`cand-${++evalId}`, genes, bounds, contract);
    pop.push(cand);
    register(cand);
  }

  for (let gen = 0; gen < generations; gen++) {
    const fronts = fastNonDominatedSort(pop);
    fronts.forEach(assignCrowdingDistance);

    const pickParent = (): ParetoCandidatePoint => {
      const a = pop[Math.floor(rand() * pop.length)];
      const b = pop[Math.floor(rand() * pop.length)];
      if (a.rank !== b.rank) return a.rank < b.rank ? a : b;
      return a.crowdingDistance >= b.crowdingDistance ? a : b;
    };

    const offspring: ParetoCandidatePoint[] = [];
    while (offspring.length < populationSize) {
      const p1 = pickParent();
      const p2 = pickParent();
      const childGenes: number[] = [];
      for (let d = 0; d < dim; d++) {
        // Simulated Binary Crossover (SBX)
        const alpha = rand();
        let val = alpha * p1.genes[d] + (1 - alpha) * p2.genes[d];
        // Polynomial-like mutation
        if (rand() < 0.30) {
          val += (rand() - 0.5) * 0.32;
        }
        childGenes.push(Math.max(0, Math.min(1, val)));
      }
      const child = evaluateCandidate(`cand-${++evalId}`, childGenes, bounds, contract);
      offspring.push(child);
      register(child);
    }

    const combined = [...pop, ...offspring];
    const nextFronts = fastNonDominatedSort(combined);
    const nextPop: ParetoCandidatePoint[] = [];
    for (const front of nextFronts) {
      assignCrowdingDistance(front);
      if (nextPop.length + front.length <= populationSize) {
        nextPop.push(...front);
      } else {
        const sorted = [...front].sort((a, b) => b.crowdingDistance - a.crowdingDistance);
        nextPop.push(...sorted.slice(0, populationSize - nextPop.length));
        break;
      }
    }
    pop = nextPop;
  }

  const archivedList = Array.from(archive.values());
  const archiveFronts = fastNonDominatedSort(archivedList);
  archiveFronts.forEach(assignCrowdingDistance);
  const paretoFront = [...(archiveFronts[0] ?? pop)].sort((a, b) => a.massGrams - b.massGrams);

  // Deduplicate near-identical Pareto points
  const uniqueFront: ParetoCandidatePoint[] = [];
  for (const pt of paretoFront) {
    const dup = uniqueFront.some(
      (u) =>
        Math.abs(u.massGrams - pt.massGrams) < 1.0 &&
        Math.abs(u.structuralFos - pt.structuralFos) < 0.05,
    );
    if (!dup) uniqueFront.push(pt);
  }
  const pool = uniqueFront.length >= 3 ? uniqueFront : archivedList;
  const feasiblePool = pool.filter((p) => p.feasible);
  const activePool = feasiblePool.length >= 2 ? feasiblePool : pool;

  const minMassPt = [...activePool].sort((a, b) => a.massGrams - b.massGrams)[0];
  const maxFosPt = [...activePool].sort((a, b) => b.structuralFos - a.structuralFos)[0];
  const lowestCostPt = [...activePool].sort(
    (a, b) => a.unitCostUsd + a.overhangPct * 8 - (b.unitCostUsd + b.overhangPct * 8),
  )[0];

  const winners: ParetoWinnerDesign[] = [
    {
      role: 'MIN_MASS',
      title: 'Flight-Weight Minimum Mass',
      badge: 'LIGHTEST',
      rationale: `Minimizes alloy mass to ${minMassPt.massGrams} g while maintaining FoS ${minMassPt.structuralFos}× (${minMassPt.performanceLabel}).`,
      point: minMassPt,
      spec: buildWinnerSpec(contract.archetype, contract.alloy, contract, minMassPt, 'MINMASS'),
    },
    {
      role: 'MAX_FOS',
      title: 'Burst-Proof Max Structural FoS',
      badge: 'MAX SAFETY',
      rationale: `Maximizes structural margin to FoS ${maxFosPt.structuralFos}× at ${contract.designPressureBar} bar (${maxFosPt.massGrams} g).`,
      point: maxFosPt,
      spec: buildWinnerSpec(contract.archetype, contract.alloy, contract, maxFosPt, 'MAXFOS'),
    },
    {
      role: 'LOWEST_COST',
      title: 'Zero-Support / Lowest Cost DFM',
      badge: 'BEST DFM',
      rationale: `Lowest LPBF overhang (${lowestCostPt.overhangPct}%) & unit cost ($${lowestCostPt.unitCostUsd}) with FoS ${lowestCostPt.structuralFos}×.`,
      point: lowestCostPt,
      spec: buildWinnerSpec(contract.archetype, contract.alloy, contract, lowestCostPt, 'DFMOPT'),
    },
  ];

  const solveTimeMs = Number((performance.now() - t0).toFixed(1));

  return {
    contract,
    generations,
    populationSize,
    evaluatedCount: evalId,
    feasibleCount: archivedList.filter((p) => p.feasible).length,
    solveTimeMs,
    paretoFront: uniqueFront,
    allSamples: archivedList.slice(0, 120),
    winners,
  };
}
