import type {
  BrepFaceGeomType,
  OcctBrepFaceInfo,
  SolverBoundaryTag,
} from './occtTypes';

/**
 * Semantic B-Rep DNA (Persistent Topological Naming Engine)
 * Solves the 40-year-old CAD Topological Naming Problem by fingerprinting every
 * OpenCASCADE B-Rep face with geometric invariants (body, surface class, normal cone,
 * normalized bounding-box centroid, relative area & bore polarity) so External CAE
 * Named Selections, GD&T datums, and mates survive slider edits, variant swaps,
 * and manufacturing process morphs even when OCCT face indices completely shift.
 */

export interface SemanticFaceDnaSnapshot {
  dnaHash: string;
  semanticRole: string;
  bodyName: string;
  geomType: BrepFaceGeomType;
  isInternalBore: boolean;
  /** Normalized face centroid in [-1, 1] relative to part bounding box */
  relCenter: [number, number, number];
  /** Unit outward surface normal */
  normal: [number, number, number];
  /** Face area / total part surface area */
  relAreaFrac: number;
  /** Optional diameter / max bounding box span */
  relDiaFrac: number;
}

export interface BoundaryTagRebindDetail {
  tagId: string;
  patchName: string;
  previousFaceId: number;
  newFaceId: number | null;
  previousDnaHash: string;
  newDnaHash: string | null;
  confidence: number;
  status: 'EXACT_DNA' | 'GEOMETRIC_REBOUND' | 'LOST';
}

export interface BoundaryTagRebindReport {
  reboundTags: SolverBoundaryTag[];
  details: BoundaryTagRebindDetail[];
  totalTags: number;
  survivedCount: number;
  lostCount: number;
  survivalPct: number;
  avgConfidence: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function quantizeSigned(v: number, steps = 4): number {
  return Math.round(clamp(v, -1, 1) * steps);
}

function computeCatalogBounds(
  faces: OcctBrepFaceInfo[],
  fallbackSpan?: [number, number, number],
): {
  min: [number, number, number];
  max: [number, number, number];
  span: [number, number, number];
  totalArea: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let totalArea = 0;

  for (const f of faces) {
    totalArea += Math.max(0, f.areaMm2 || 0);
    if (f.boundsMm && f.boundsMm.length === 6) {
      minX = Math.min(minX, f.boundsMm[0]);
      minY = Math.min(minY, f.boundsMm[1]);
      minZ = Math.min(minZ, f.boundsMm[2]);
      maxX = Math.max(maxX, f.boundsMm[3]);
      maxY = Math.max(maxY, f.boundsMm[4]);
      maxZ = Math.max(maxZ, f.boundsMm[5]);
    } else if (f.centerMm) {
      minX = Math.min(minX, f.centerMm[0]);
      minY = Math.min(minY, f.centerMm[1]);
      minZ = Math.min(minZ, f.centerMm[2]);
      maxX = Math.max(maxX, f.centerMm[0]);
      maxY = Math.max(maxY, f.centerMm[1]);
      maxZ = Math.max(maxZ, f.centerMm[2]);
    }
  }

  if (!Number.isFinite(minX)) {
    const sx = fallbackSpan?.[0] ?? 100;
    const sy = fallbackSpan?.[1] ?? 100;
    const sz = fallbackSpan?.[2] ?? 100;
    return {
      min: [-sx / 2, -sy / 2, -sz / 2],
      max: [sx / 2, sy / 2, sz / 2],
      span: [Math.max(1, sx), Math.max(1, sy), Math.max(1, sz)],
      totalArea: Math.max(1, totalArea),
    };
  }

  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    span: [
      Math.max(1, maxX - minX),
      Math.max(1, maxY - minY),
      Math.max(1, maxZ - minZ),
    ],
    totalArea: Math.max(1, totalArea),
  };
}

function normalizeNormal(n: [number, number, number]): [number, number, number] {
  const len = Math.hypot(n[0], n[1], n[2]);
  if (len < 1e-6) return [0, 0, 1];
  return [
    Number((n[0] / len).toFixed(4)),
    Number((n[1] / len).toFixed(4)),
    Number((n[2] / len).toFixed(4)),
  ];
}

function classifySemanticRole(
  face: OcctBrepFaceInfo,
  relCenter: [number, number, number],
  unitN: [number, number, number],
): string {
  const [rx, ry, rz] = relCenter;
  const [nx, ny, nz] = unitN;
  const radialRel = Math.hypot(rx, ry);

  if (face.geomType === 'CYLINDRICAL') {
    if (face.isInternalBore) {
      if (radialRel < 0.22) return 'CENTRAL_BORE_WALL';
      if ((face.diameterMm ?? 0) <= 12) return 'FASTENER_BOLT_HOLE';
      return 'PORT_OR_PASSAGE_BORE';
    }
    if (radialRel < 0.25) return 'OUTER_BARREL_SHELL';
    return 'BOSS_OR_NOZZLE_OD';
  }

  if (face.geomType === 'PLANAR') {
    if (nz > 0.85 && rz > 0.42) return 'TOP_DATUM_FACE';
    if (nz < -0.85 && rz < -0.42) return 'BOTTOM_MOUNTING_FACE';
    if (Math.abs(nx) > 0.85 && Math.abs(rx) > 0.45) {
      return nx > 0 ? 'POS_X_PORT_FLANGE' : 'NEG_X_PORT_FLANGE';
    }
    if (Math.abs(ny) > 0.85 && Math.abs(ry) > 0.45) {
      return ny > 0 ? 'POS_Y_PORT_FLANGE' : 'NEG_Y_PORT_FLANGE';
    }
    return 'INTERNAL_STEP_OR_WEB';
  }

  if (face.geomType === 'CONICAL') {
    return face.isInternalBore ? 'INTERNAL_NOZZLE_OR_CONE' : 'CHAMFER_OR_TAPER_SEAT';
  }
  if (face.geomType === 'TOROIDAL') return 'FILLET_OR_SCROLL_BLEND';
  if (face.geomType === 'BSPLINE') return 'SWEPT_AERO_OR_COIL_SURFACE';
  if (face.geomType === 'SPHERICAL') return 'DOME_OR_BLEND_CAP';
  return 'GENERAL_BREP_FACE';
}

function hashDnaString(input: string): string {
  // Deterministic 32-bit FNV-1a encoded in compact uppercase base-36
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 0).toString(36).toUpperCase()).padStart(6, '0').slice(0, 6);
}

/**
 * Computes a scale-invariant Semantic DNA snapshot for a single face given catalog bounds.
 */
export function buildSemanticFaceDna(
  face: OcctBrepFaceInfo,
  bounds: ReturnType<typeof computeCatalogBounds>,
): SemanticFaceDnaSnapshot {
  const cx = (bounds.min[0] + bounds.max[0]) * 0.5;
  const cy = (bounds.min[1] + bounds.max[1]) * 0.5;
  const cz = (bounds.min[2] + bounds.max[2]) * 0.5;
  const relCenter: [number, number, number] = [
    Number(clamp(((face.centerMm[0] - cx) / (bounds.span[0] * 0.5)), -1, 1).toFixed(3)),
    Number(clamp(((face.centerMm[1] - cy) / (bounds.span[1] * 0.5)), -1, 1).toFixed(3)),
    Number(clamp(((face.centerMm[2] - cz) / (bounds.span[2] * 0.5)), -1, 1).toFixed(3)),
  ];
  const unitN = normalizeNormal(face.normal);
  const maxSpan = Math.max(bounds.span[0], bounds.span[1], bounds.span[2]);
  const relAreaFrac = Number((Math.max(0, face.areaMm2) / bounds.totalArea).toFixed(5));
  const relDiaFrac = Number(((face.diameterMm ?? 0) / maxSpan).toFixed(4));
  const bodyName = (face.bodyName || 'Primary Solid').trim();
  const isInternalBore = Boolean(face.isInternalBore);
  const semanticRole = classifySemanticRole(face, relCenter, unitN);

  const geomCode = face.geomType.slice(0, 3);
  const polCode = isInternalBore ? 'IN' : 'EX';
  const sigSeed = [
    bodyName.toLowerCase(),
    face.geomType,
    polCode,
    semanticRole,
    quantizeSigned(relCenter[0], 5),
    quantizeSigned(relCenter[1], 5),
    quantizeSigned(relCenter[2], 5),
    quantizeSigned(unitN[0], 3),
    quantizeSigned(unitN[1], 3),
    quantizeSigned(unitN[2], 3),
    Math.round(Math.log10(Math.max(1e-5, relAreaFrac)) * 4),
  ].join('|');

  const dnaHash = `DNA-${geomCode}-${polCode}-${hashDnaString(sigSeed)}`;

  return {
    dnaHash,
    semanticRole,
    bodyName,
    geomType: face.geomType,
    isInternalBore,
    relCenter,
    normal: unitN,
    relAreaFrac,
    relDiaFrac,
  };
}

/**
 * Enriches every face in an OpenCASCADE B-Rep face catalog with persistent
 * `dnaHash`, `semanticRole`, and `dnaSignature` metadata.
 */
export function attachSemanticDnaToCatalog(
  faceCatalog: OcctBrepFaceInfo[],
  boundingBoxMm?: [number, number, number],
): OcctBrepFaceInfo[] {
  if (!faceCatalog || faceCatalog.length === 0) return [];
  const bounds = computeCatalogBounds(faceCatalog, boundingBoxMm);
  const seenCount = new Map<string, number>();

  return faceCatalog.map((face) => {
    const dna = buildSemanticFaceDna(face, bounds);
    const prevCount = seenCount.get(dna.dnaHash) ?? 0;
    seenCount.set(dna.dnaHash, prevCount + 1);
    const uniqueHash = prevCount === 0 ? dna.dnaHash : `${dna.dnaHash}-${prevCount + 1}`;
    return {
      ...face,
      dnaHash: uniqueHash,
      semanticRole: dna.semanticRole,
      dnaSnapshot: {
        ...dna,
        dnaHash: uniqueHash,
      },
    };
  });
}

function scoreFaceSimilarity(
  ref: SemanticFaceDnaSnapshot,
  cand: SemanticFaceDnaSnapshot,
): number {
  let score = 0;

  // 1. Surface geometry class (hard engineering invariant: plane stays plane, cylinder stays cylinder)
  if (ref.geomType === cand.geomType) {
    score += 0.28;
  } else if (
    (ref.geomType === 'CYLINDRICAL' && cand.geomType === 'CONICAL') ||
    (ref.geomType === 'CONICAL' && cand.geomType === 'CYLINDRICAL') ||
    (ref.geomType === 'BSPLINE' && cand.geomType === 'TOROIDAL')
  ) {
    score += 0.12;
  }

  // 2. Bore polarity (internal bore vs outer wall)
  if (ref.isInternalBore === cand.isInternalBore) {
    score += 0.12;
  }

  // 3. Body name & semantic role match
  if (ref.bodyName.toLowerCase() === cand.bodyName.toLowerCase()) {
    score += 0.12;
  }
  if (ref.semanticRole === cand.semanticRole) {
    score += 0.08;
  }

  // 4. Relative bounding-box centroid proximity (scale-invariant across slider/parameter edits!)
  const dist = Math.hypot(
    ref.relCenter[0] - cand.relCenter[0],
    ref.relCenter[1] - cand.relCenter[1],
    ref.relCenter[2] - cand.relCenter[2],
  );
  const posScore = Math.exp(-dist * dist * 3.0);
  score += 0.22 * posScore;

  // 5. Outward normal alignment
  const dot =
    ref.normal[0] * cand.normal[0] +
    ref.normal[1] * cand.normal[1] +
    ref.normal[2] * cand.normal[2];
  const normalScore = clamp((dot + 1) * 0.5, 0, 1);
  score += 0.10 * normalScore;

  // 6. Relative area & diameter ratio similarity
  const areaRatio =
    Math.min(ref.relAreaFrac, cand.relAreaFrac) /
    Math.max(1e-6, Math.max(ref.relAreaFrac, cand.relAreaFrac));
  score += 0.05 * clamp(areaRatio, 0, 1);

  if (ref.relDiaFrac > 0 && cand.relDiaFrac > 0) {
    const diaRatio =
      Math.min(ref.relDiaFrac, cand.relDiaFrac) /
      Math.max(ref.relDiaFrac, cand.relDiaFrac);
    score += 0.03 * clamp(diaRatio, 0, 1);
  } else if (ref.relDiaFrac === 0 && cand.relDiaFrac === 0) {
    score += 0.03;
  }

  return Number(clamp(score, 0, 1).toFixed(4));
}

/**
 * Rebinds existing External CAE Solver Boundary Condition tags onto a newly
 * rebuilt OpenCASCADE B-Rep face catalog after parametric edits, variant swaps,
 * or manufacturing process morphing — eliminating broken face-ID references.
 */
export function rebindBoundaryTagsAcrossTopologyChange(
  existingTags: SolverBoundaryTag[],
  newFaceCatalog: OcctBrepFaceInfo[],
  newBoundingBoxMm?: [number, number, number],
  minConfidence = 0.58,
): BoundaryTagRebindReport {
  if (existingTags.length === 0) {
    return {
      reboundTags: [],
      details: [],
      totalTags: 0,
      survivedCount: 0,
      lostCount: 0,
      survivalPct: 100,
      avgConfidence: 1,
    };
  }

  const enrichedCatalog = attachSemanticDnaToCatalog(newFaceCatalog, newBoundingBoxMm);
  const newBounds = computeCatalogBounds(enrichedCatalog, newBoundingBoxMm);

  // Build reference DNA snapshot for every existing tag
  const refDnas: SemanticFaceDnaSnapshot[] = existingTags.map((tag) =>
    tag.dnaSnapshot ?? {
      dnaHash: tag.dnaHash || `DNA-${tag.geomType.slice(0, 3)}-LEGACY`,
      semanticRole: 'GENERAL_BREP_FACE',
      bodyName: 'Primary Solid',
      geomType: tag.geomType,
      isInternalBore: false,
      relCenter: [
        clamp(tag.centerMm[0] / Math.max(1, newBounds.span[0] * 0.5), -1, 1),
        clamp(tag.centerMm[1] / Math.max(1, newBounds.span[1] * 0.5), -1, 1),
        clamp(tag.centerMm[2] / Math.max(1, newBounds.span[2] * 0.5), -1, 1),
      ],
      normal: normalizeNormal(tag.normal),
      relAreaFrac: Math.max(1e-5, tag.areaMm2 / newBounds.totalArea),
      relDiaFrac: 0,
    },
  );

  // Build full global similarity matrix (order-independent!)
  interface PairCandidate {
    tagIdx: number;
    candIdx: number;
    score: number;
    exactHit: boolean;
  }
  const scoreMatrix: number[][] = existingTags.map(() =>
    new Array(enrichedCatalog.length).fill(-1),
  );
  const exactMatrix: boolean[][] = existingTags.map(() =>
    new Array(enrichedCatalog.length).fill(false),
  );
  const allPairs: PairCandidate[] = [];

  for (let ti = 0; ti < existingTags.length; ti++) {
    const refDna = refDnas[ti];
    const exactBase = refDna.dnaHash.replace(/-\d+$/, '');
    for (let ci = 0; ci < enrichedCatalog.length; ci++) {
      const cand = enrichedCatalog[ci];
      if (!cand.dnaSnapshot) continue;
      const candBase = (cand.dnaHash || '').replace(/-\d+$/, '');
      const sim = scoreFaceSimilarity(refDna, cand.dnaSnapshot);
      const isExact = cand.dnaHash === refDna.dnaHash || (candBase === exactBase && sim >= 0.85);
      const boosted = isExact ? Math.min(1, sim + 0.12) : sim;
      scoreMatrix[ti][ci] = boosted;
      exactMatrix[ti][ci] = isExact;
      if (boosted >= minConfidence) {
        allPairs.push({ tagIdx: ti, candIdx: ci, score: boosted, exactHit: isExact });
      }
    }
  }

  // Global Best-Score-First bipartite assignment (highest confidence pairs lock in first)
  allPairs.sort((a, b) => b.score - a.score || (b.exactHit ? 1 : 0) - (a.exactHit ? 1 : 0));
  const assignedCand = new Array<number>(existingTags.length).fill(-1);
  const usedCands = new Set<number>();
  for (const pair of allPairs) {
    if (assignedCand[pair.tagIdx] >= 0 || usedCands.has(pair.candIdx)) continue;
    assignedCand[pair.tagIdx] = pair.candIdx;
    usedCands.add(pair.candIdx);
  }

  // 2-Opt pairwise swap refinement to strictly maximize global assignment similarity
  let improved = true;
  let guard = 0;
  while (improved && guard < 24) {
    improved = false;
    guard += 1;
    for (let i = 0; i < existingTags.length; i++) {
      const ci = assignedCand[i];
      if (ci < 0) continue;
      for (let j = i + 1; j < existingTags.length; j++) {
        const cj = assignedCand[j];
        if (cj < 0) continue;
        const curTotal = scoreMatrix[i][ci] + scoreMatrix[j][cj];
        const swapA = scoreMatrix[i][cj];
        const swapB = scoreMatrix[j][ci];
        if (swapA >= minConfidence && swapB >= minConfidence && swapA + swapB > curTotal + 1e-4) {
          assignedCand[i] = cj;
          assignedCand[j] = ci;
          improved = true;
        }
      }
    }
  }

  const reboundTags: SolverBoundaryTag[] = [];
  const details: BoundaryTagRebindDetail[] = [];

  for (let ti = 0; ti < existingTags.length; ti++) {
    const tag = existingTags[ti];
    const refDna = refDnas[ti];
    const ci = assignedCand[ti];

    if (ci >= 0) {
      const bestFace = enrichedCatalog[ci];
      const bestScore = scoreMatrix[ti][ci];
      const exactHit = exactMatrix[ti][ci];
      const shifted = bestFace.id !== tag.faceId;
      const rebound: SolverBoundaryTag = {
        ...tag,
        faceId: bestFace.id,
        geomType: bestFace.geomType,
        areaMm2: bestFace.areaMm2,
        centerMm: bestFace.centerMm,
        normal: bestFace.normal,
        dnaHash: bestFace.dnaHash,
        dnaSnapshot: bestFace.dnaSnapshot,
        dnaConfidence: Number(bestScore.toFixed(3)),
        rebindCount: (tag.rebindCount ?? 0) + (shifted ? 1 : 0),
      };
      reboundTags.push(rebound);
      details.push({
        tagId: tag.id,
        patchName: tag.patchName,
        previousFaceId: tag.faceId,
        newFaceId: bestFace.id,
        previousDnaHash: refDna.dnaHash,
        newDnaHash: bestFace.dnaHash ?? null,
        confidence: Number(bestScore.toFixed(3)),
        status: exactHit ? 'EXACT_DNA' : 'GEOMETRIC_REBOUND',
      });
    } else {
      const bestFallback = Math.max(0, ...scoreMatrix[ti]);
      details.push({
        tagId: tag.id,
        patchName: tag.patchName,
        previousFaceId: tag.faceId,
        newFaceId: null,
        previousDnaHash: refDna.dnaHash,
        newDnaHash: null,
        confidence: Number(bestFallback.toFixed(3)),
        status: 'LOST',
      });
    }
  }

  const survivedCount = reboundTags.length;
  const lostCount = existingTags.length - survivedCount;
  const avgConfidence =
    survivedCount > 0
      ? Number(
          (
            details
              .filter((d) => d.status !== 'LOST')
              .reduce((acc, d) => acc + d.confidence, 0) / survivedCount
          ).toFixed(3),
        )
      : 0;

  return {
    reboundTags,
    details,
    totalTags: existingTags.length,
    survivedCount,
    lostCount,
    survivalPct: Number(((survivedCount / existingTags.length) * 100).toFixed(1)),
    avgConfidence,
  };
}
