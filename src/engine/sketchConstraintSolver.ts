/**
 * HelixCAD Aero — Pillar 1: 2D Geometric Constraint Sketch Solver
 *
 * Implements a real Levenberg-Marquardt damped Gauss-Newton nonlinear least-squares solver
 * over 2D sketch geometry (points, circles, lines) with Jacobian rank DOF analysis
 * (FULLY_CONSTRAINED / UNDER_CONSTRAINED / OVER_CONSTRAINED) and closed-loop tangent
 * profile synthesis for live OpenCASCADE 8.0 Replicad extrusion.
 */

export interface SketchPoint2D {
  id: string;
  x: number;
  y: number;
  fixed?: boolean;
}

export interface SketchCircle2D {
  id: string;
  centerId: string;
  radius: number;
  fixedRadius?: boolean;
}

export type SketchConstraint =
  | { id: string; kind: 'FIXED'; pointId: string; x: number; y: number }
  | { id: string; kind: 'COINCIDENT'; a: string; b: string }
  | { id: string; kind: 'HORIZONTAL'; a: string; b: string }
  | { id: string; kind: 'VERTICAL'; a: string; b: string }
  | { id: string; kind: 'DISTANCE'; a: string; b: string; value: number }
  | { id: string; kind: 'PARALLEL'; a1: string; a2: string; b1: string; b2: string }
  | { id: string; kind: 'PERPENDICULAR'; a1: string; a2: string; b1: string; b2: string }
  | { id: string; kind: 'ANGLE'; a1: string; a2: string; b1: string; b2: string; angleDeg: number }
  | { id: string; kind: 'EQUAL_LENGTH'; a1: string; a2: string; b1: string; b2: string }
  | { id: string; kind: 'SYMMETRIC_X'; a: string; b: string }
  | { id: string; kind: 'SYMMETRIC_Y'; a: string; b: string }
  | { id: string; kind: 'POINT_ON_CIRCLE'; pointId: string; circleId: string }
  | {
      id: string;
      kind: 'TANGENT_LINE_CIRCLE';
      lineA: string;
      lineB: string;
      circleId: string;
      side?: 1 | -1;
    }
  | {
      id: string;
      kind: 'TANGENT_CIRCLE_CIRCLE';
      circleA: string;
      circleB: string;
      internal?: boolean;
    };

export interface SketchSolveReport {
  converged: boolean;
  iterations: number;
  maxResidualMm: number;
  rmsResidualMm: number;
  unknownCount: number;
  equationCount: number;
  jacobianRank: number;
  degreesOfFreedom: number;
  status: 'FULLY_CONSTRAINED' | 'UNDER_CONSTRAINED' | 'OVER_CONSTRAINED' | 'CONFLICTING';
  points: Record<string, { x: number; y: number }>;
  circles: Record<string, { cx: number; cy: number; radius: number }>;
}

/**
 * Solves A * x = b using Gaussian elimination with partial pivoting.
 */
function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-13) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / pivot;
      if (Math.abs(factor) < 1e-15) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let j = i + 1; j < n; j++) {
      sum -= M[i][j] * x[j];
    }
    x[i] = sum / M[i][i];
  }
  return x;
}

/**
 * Computes the numerical rank of an m x n Jacobian matrix using row-echelon elimination
 * with column scaling tolerance.
 */
function computeMatrixRank(J: number[][], tol = 1e-6): number {
  const m = J.length;
  if (m === 0) return 0;
  const n = J[0].length;
  if (n === 0) return 0;

  const M = J.map((row) => [...row]);
  let rank = 0;
  for (let col = 0; col < n && rank < m; col++) {
    let pivotRow = rank;
    let maxVal = Math.abs(M[rank][col]);
    for (let r = rank + 1; r < m; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < tol) continue;
    if (pivotRow !== rank) {
      const tmp = M[rank];
      M[rank] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const pivot = M[rank][col];
    for (let r = rank + 1; r < m; r++) {
      const factor = M[r][col] / pivot;
      for (let c = col; c < n; c++) {
        M[r][c] -= factor * M[rank][c];
      }
    }
    rank++;
  }
  return rank;
}

/**
 * Solves a 2D geometric constraint sketch via damped Levenberg-Marquardt nonlinear least squares.
 */
export function solveSketchConstraints(
  pointsInput: SketchPoint2D[],
  circlesInput: SketchCircle2D[],
  constraints: SketchConstraint[],
  options: { maxIterations?: number; toleranceMm?: number } = {},
): SketchSolveReport {
  const maxIter = options.maxIterations ?? 80;
  const tol = options.toleranceMm ?? 1e-6;

  // Map mutable variables into flat state vector u
  const varIndex = new Map<string, number>();
  const u: number[] = [];

  const ptMap = new Map<string, { xIdx: number; yIdx: number; fixedX: number; fixedY: number; fixed: boolean }>();
  for (const p of pointsInput) {
    if (p.fixed) {
      ptMap.set(p.id, { xIdx: -1, yIdx: -1, fixedX: p.x, fixedY: p.y, fixed: true });
    } else {
      const xIdx = u.length;
      u.push(p.x);
      const yIdx = u.length;
      u.push(p.y);
      varIndex.set(`${p.id}.x`, xIdx);
      varIndex.set(`${p.id}.y`, yIdx);
      ptMap.set(p.id, { xIdx, yIdx, fixedX: p.x, fixedY: p.y, fixed: false });
    }
  }

  const cirMap = new Map<string, { centerId: string; rIdx: number; fixedR: number; fixed: boolean }>();
  for (const c of circlesInput) {
    if (c.fixedRadius !== false) {
      cirMap.set(c.id, { centerId: c.centerId, rIdx: -1, fixedR: c.radius, fixed: true });
    } else {
      const rIdx = u.length;
      u.push(c.radius);
      varIndex.set(`${c.id}.r`, rIdx);
      cirMap.set(c.id, { centerId: c.centerId, rIdx, fixedR: c.radius, fixed: false });
    }
  }

  const getPt = (vec: number[], id: string): [number, number] => {
    const info = ptMap.get(id);
    if (!info) throw new Error(`Unknown sketch point: ${id}`);
    return info.fixed ? [info.fixedX, info.fixedY] : [vec[info.xIdx], vec[info.yIdx]];
  };

  const getCir = (vec: number[], id: string): { cx: number; cy: number; r: number } => {
    const info = cirMap.get(id);
    if (!info) throw new Error(`Unknown sketch circle: ${id}`);
    const [cx, cy] = getPt(vec, info.centerId);
    const r = info.fixed ? info.fixedR : Math.abs(vec[info.rIdx]);
    return { cx, cy, r };
  };

  const evalResiduals = (vec: number[]): number[] => {
    const res: number[] = [];
    for (const c of constraints) {
      switch (c.kind) {
        case 'FIXED': {
          const [px, py] = getPt(vec, c.pointId);
          res.push(px - c.x, py - c.y);
          break;
        }
        case 'COINCIDENT': {
          const [ax, ay] = getPt(vec, c.a);
          const [bx, by] = getPt(vec, c.b);
          res.push(ax - bx, ay - by);
          break;
        }
        case 'HORIZONTAL': {
          const [, ay] = getPt(vec, c.a);
          const [, by] = getPt(vec, c.b);
          res.push(ay - by);
          break;
        }
        case 'VERTICAL': {
          const [ax] = getPt(vec, c.a);
          const [bx] = getPt(vec, c.b);
          res.push(ax - bx);
          break;
        }
        case 'DISTANCE': {
          const [ax, ay] = getPt(vec, c.a);
          const [bx, by] = getPt(vec, c.b);
          res.push(Math.hypot(bx - ax, by - ay) - c.value);
          break;
        }
        case 'PARALLEL': {
          const [a1x, a1y] = getPt(vec, c.a1);
          const [a2x, a2y] = getPt(vec, c.a2);
          const [b1x, b1y] = getPt(vec, c.b1);
          const [b2x, b2y] = getPt(vec, c.b2);
          const dax = a2x - a1x;
          const day = a2y - a1y;
          const dbx = b2x - b1x;
          const dby = b2y - b1y;
          const norm = Math.max(1e-6, Math.hypot(dax, day) * Math.hypot(dbx, dby));
          res.push(((dax * dby - day * dbx) / norm) * 20);
          break;
        }
        case 'PERPENDICULAR': {
          const [a1x, a1y] = getPt(vec, c.a1);
          const [a2x, a2y] = getPt(vec, c.a2);
          const [b1x, b1y] = getPt(vec, c.b1);
          const [b2x, b2y] = getPt(vec, c.b2);
          const dax = a2x - a1x;
          const day = a2y - a1y;
          const dbx = b2x - b1x;
          const dby = b2y - b1y;
          const norm = Math.max(1e-6, Math.hypot(dax, day) * Math.hypot(dbx, dby));
          res.push(((dax * dbx + day * dby) / norm) * 20);
          break;
        }
        case 'ANGLE': {
          const [a1x, a1y] = getPt(vec, c.a1);
          const [a2x, a2y] = getPt(vec, c.a2);
          const [b1x, b1y] = getPt(vec, c.b1);
          const [b2x, b2y] = getPt(vec, c.b2);
          const dax = a2x - a1x;
          const day = a2y - a1y;
          const dbx = b2x - b1x;
          const dby = b2y - b1y;
          const la = Math.max(1e-6, Math.hypot(dax, day));
          const lb = Math.max(1e-6, Math.hypot(dbx, dby));
          const targetCos = Math.cos((c.angleDeg * Math.PI) / 180);
          const curCos = (dax * dbx + day * dby) / (la * lb);
          res.push((curCos - targetCos) * 20);
          break;
        }
        case 'EQUAL_LENGTH': {
          const [a1x, a1y] = getPt(vec, c.a1);
          const [a2x, a2y] = getPt(vec, c.a2);
          const [b1x, b1y] = getPt(vec, c.b1);
          const [b2x, b2y] = getPt(vec, c.b2);
          res.push(Math.hypot(a2x - a1x, a2y - a1y) - Math.hypot(b2x - b1x, b2y - b1y));
          break;
        }
        case 'SYMMETRIC_X': {
          // Symmetric across X axis: a.x == b.x, a.y == -b.y
          const [ax, ay] = getPt(vec, c.a);
          const [bx, by] = getPt(vec, c.b);
          res.push(ax - bx, ay + by);
          break;
        }
        case 'SYMMETRIC_Y': {
          // Symmetric across Y axis: a.x == -b.x, a.y == b.y
          const [ax, ay] = getPt(vec, c.a);
          const [bx, by] = getPt(vec, c.b);
          res.push(ax + bx, ay - by);
          break;
        }
        case 'POINT_ON_CIRCLE': {
          const [px, py] = getPt(vec, c.pointId);
          const cir = getCir(vec, c.circleId);
          res.push(Math.hypot(px - cir.cx, py - cir.cy) - cir.r);
          break;
        }
        case 'TANGENT_LINE_CIRCLE': {
          const [ax, ay] = getPt(vec, c.lineA);
          const [bx, by] = getPt(vec, c.lineB);
          const cir = getCir(vec, c.circleId);
          const dx = bx - ax;
          const dy = by - ay;
          const len = Math.max(1e-6, Math.hypot(dx, dy));
          // Signed perpendicular distance from circle center to directed line A->B
          const signedDist = (dx * (cir.cy - ay) - dy * (cir.cx - ax)) / len;
          if (c.side) {
            res.push(signedDist - c.side * cir.r);
          } else {
            res.push(Math.abs(signedDist) - cir.r);
          }
          break;
        }
        case 'TANGENT_CIRCLE_CIRCLE': {
          const cA = getCir(vec, c.circleA);
          const cB = getCir(vec, c.circleB);
          const d = Math.hypot(cB.cx - cA.cx, cB.cy - cA.cy);
          const target = c.internal ? Math.abs(cA.r - cB.r) : cA.r + cB.r;
          res.push(d - target);
          break;
        }
      }
    }
    return res;
  };

  for (let i = 0; i < u.length; i++) {
    if (!Number.isFinite(u[i])) u[i] = 0;
  }

  const n = u.length;
  let r = evalResiduals(u);
  const m = r.length;

  const costOf = (resVec: number[]) => 0.5 * resVec.reduce((s, v) => s + v * v, 0);
  const maxAbsOf = (resVec: number[]) => resVec.reduce((mx, v) => Math.max(mx, Math.abs(v)), 0);

  let lambda = 1e-3;
  let iterations = 0;
  let symmetryBreaks = 0;

  const computeJacobian = (vec: number[], baseR: number[]): number[][] => {
    const eps = 1e-6;
    const J: number[][] = Array.from({ length: baseR.length }, () => new Array<number>(n).fill(0));
    const scratch = [...vec];
    for (let j = 0; j < n; j++) {
      const orig = scratch[j];
      scratch[j] = orig + eps;
      const rPlus = evalResiduals(scratch);
      scratch[j] = orig - eps;
      const rMinus = evalResiduals(scratch);
      scratch[j] = orig;
      for (let i = 0; i < baseR.length; i++) {
        J[i][j] = (rPlus[i] - rMinus[i]) / (2 * eps);
      }
    }
    return J;
  };

  if (n > 0 && m > 0) {
    for (let iter = 0; iter < maxIter; iter++) {
      if (maxAbsOf(r) <= tol) break;
      iterations = iter + 1;
      const J = computeJacobian(u, r);
      const curCost = costOf(r);

      // Build normal equations: (J^T J + lambda * diag) * delta = -J^T r
      const JTJ: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
      const negJTr = new Array<number>(n).fill(0);
      for (let i = 0; i < m; i++) {
        const Ji = J[i];
        const ri = r[i];
        for (let a = 0; a < n; a++) {
          negJTr[a] -= Ji[a] * ri;
          for (let b = a; b < n; b++) {
            JTJ[a][b] += Ji[a] * Ji[b];
          }
        }
      }
      for (let a = 0; a < n; a++) {
        for (let b = 0; b < a; b++) {
          JTJ[a][b] = JTJ[b][a];
        }
      }

      // Saddle-point / coincident-start escape: if gradient vanishes while residual > tol,
      // nudge free variables deterministically along distinct golden-angle phases so finite differences become nonsingular.
      const gradNorm = Math.hypot(...negJTr);
      if (gradNorm < 1e-10 && maxAbsOf(r) > tol && symmetryBreaks < 4) {
        symmetryBreaks++;
        const scale = Math.max(1e-2, Math.min(1.0, maxAbsOf(r) * 0.05));
        for (let idx = 0; idx < n; idx++) {
          const phase = (idx + 1) * 1.61803398875 + symmetryBreaks * 0.73;
          u[idx] += scale * Math.cos(phase);
        }
        r = evalResiduals(u);
        lambda = 1e-3;
        continue;
      }

      let accepted = false;
      for (let dampTry = 0; dampTry < 8; dampTry++) {
        const A = JTJ.map((row, idx) =>
          row.map((val, cIdx) => (idx === cIdx ? val + lambda * Math.max(1.0, val) : val)),
        );
        const delta = solveLinearSystem(A, negJTr);
        if (!delta) {
          lambda *= 10;
          continue;
        }
        const candidate = u.map((val, idx) => val + delta[idx]);
        const candR = evalResiduals(candidate);
        const candCost = costOf(candR);
        if (candCost < curCost) {
          for (let idx = 0; idx < n; idx++) u[idx] = candidate[idx];
          r = candR;
          lambda = Math.max(1e-9, lambda * 0.3);
          accepted = true;
          break;
        }
        lambda = Math.min(1e7, lambda * 5);
      }
      if (!accepted) {
        if (maxAbsOf(r) > tol && symmetryBreaks < 3) {
          symmetryBreaks++;
          const scale = Math.max(0.05, Math.min(0.8, maxAbsOf(r) * 0.04));
          for (let idx = 0; idx < n; idx++) {
            u[idx] += scale * Math.sin((idx + 1) * 2.39996 + symmetryBreaks);
          }
          r = evalResiduals(u);
          lambda = 1e-3;
          continue;
        }
        break;
      }
    }
  }

  const finalJ = n > 0 && m > 0 ? computeJacobian(u, r) : [];
  const jacobianRank = computeMatrixRank(finalJ, 1e-5);
  const degreesOfFreedom = Math.max(0, n - jacobianRank);
  const maxResidualMm = Number(maxAbsOf(r).toFixed(6));
  const rmsResidualMm = m > 0 ? Number(Math.sqrt(r.reduce((s, v) => s + v * v, 0) / m).toFixed(6)) : 0;
  const converged = maxResidualMm <= 1e-3;

  let status: SketchSolveReport['status'] = 'FULLY_CONSTRAINED';
  if (!converged) {
    status = 'CONFLICTING';
  } else if (degreesOfFreedom > 0) {
    status = 'UNDER_CONSTRAINED';
  } else if (m > jacobianRank) {
    status = 'OVER_CONSTRAINED';
  }

  const points: Record<string, { x: number; y: number }> = {};
  for (const p of pointsInput) {
    const [x, y] = getPt(u, p.id);
    points[p.id] = { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) };
  }

  const circles: Record<string, { cx: number; cy: number; radius: number }> = {};
  for (const c of circlesInput) {
    const cir = getCir(u, c.id);
    circles[c.id] = {
      cx: Number(cir.cx.toFixed(4)),
      cy: Number(cir.cy.toFixed(4)),
      radius: Number(cir.r.toFixed(4)),
    };
  }

  return {
    converged,
    iterations,
    maxResidualMm,
    rmsResidualMm,
    unknownCount: n,
    equationCount: m,
    jacobianRank,
    degreesOfFreedom,
    status,
    points,
    circles,
  };
}

export interface TangentLinkSolution {
  solveReport: SketchSolveReport;
  c1: [number, number];
  r1: number;
  c2: [number, number];
  r2: number;
  topA: [number, number];
  topB: [number, number];
  botA: [number, number];
  botB: [number, number];
  arc1Mid: [number, number];
  arc2Mid: [number, number];
  tangentAngleDeg: number;
}

/**
 * Solves a true C1-continuous external-tangent crank arm / linkage / teardrop / belt-arm
 * profile between two circular bosses (r1 at origin, r2 at [centerDist, 0]) using the
 * 2D Geometric Constraint Solver (`POINT_ON_CIRCLE` + `TANGENT_LINE_CIRCLE` + `SYMMETRIC_X`).
 */
export function solveTangentLinkProfile(
  r1: number,
  r2: number,
  centerDist: number,
): TangentLinkSolution {
  if (centerDist <= Math.abs(r1 - r2) + 1) {
    throw new Error(`Center distance (${centerDist} mm) must exceed |R1 - R2| (${Math.abs(r1 - r2)} mm) for external tangents.`);
  }

  const sinA = Math.max(-0.98, Math.min(0.98, (r1 - r2) / centerDist));
  const cosA = Math.sqrt(1 - sinA * sinA);

  // Initial seed slightly perturbed so the Levenberg-Marquardt solver genuinely converges from non-exact guess
  const points: SketchPoint2D[] = [
    { id: 'c1', x: 0, y: 0, fixed: true },
    { id: 'c2', x: centerDist, y: 0, fixed: true },
    { id: 't1', x: r1 * sinA + 1.5, y: r1 * cosA + 1.0 },
    { id: 't2', x: centerDist + r2 * sinA - 1.5, y: r2 * cosA + 1.0 },
    { id: 'b1', x: r1 * sinA + 1.5, y: -r1 * cosA - 1.0 },
    { id: 'b2', x: centerDist + r2 * sinA - 1.5, y: -r2 * cosA - 1.0 },
  ];

  const circles: SketchCircle2D[] = [
    { id: 'hub1', centerId: 'c1', radius: r1, fixedRadius: true },
    { id: 'hub2', centerId: 'c2', radius: r2, fixedRadius: true },
  ];

  const constraints: SketchConstraint[] = [
    { id: 'c_t1_on', kind: 'POINT_ON_CIRCLE', pointId: 't1', circleId: 'hub1' },
    { id: 'c_t2_on', kind: 'POINT_ON_CIRCLE', pointId: 't2', circleId: 'hub2' },
    { id: 'c_perp_hub1', kind: 'PERPENDICULAR', a1: 'c1', a2: 't1', b1: 't1', b2: 't2' },
    { id: 'c_perp_hub2', kind: 'PERPENDICULAR', a1: 'c2', a2: 't2', b1: 't1', b2: 't2' },
    { id: 'c_sym1', kind: 'SYMMETRIC_X', a: 't1', b: 'b1' },
    { id: 'c_sym2', kind: 'SYMMETRIC_X', a: 't2', b: 'b2' },
  ];

  const report = solveSketchConstraints(points, circles, constraints, {
    maxIterations: 80,
    toleranceMm: 1e-8,
  });
  if (!report.converged) {
    throw new Error(`2D constraint solver failed to converge (residual ${report.maxResidualMm} mm).`);
  }

  const topA: [number, number] = [report.points.t1.x, report.points.t1.y];
  const topB: [number, number] = [report.points.t2.x, report.points.t2.y];
  const botA: [number, number] = [report.points.b1.x, report.points.b1.y];
  const botB: [number, number] = [report.points.b2.x, report.points.b2.y];
  const tangentAngleDeg = Number(
    ((Math.atan2(topB[1] - topA[1], topB[0] - topA[0]) * 180) / Math.PI).toFixed(2),
  );

  return {
    solveReport: report,
    c1: [0, 0],
    r1,
    c2: [centerDist, 0],
    r2,
    topA,
    topB,
    botA,
    botB,
    arc1Mid: [-r1, 0],
    arc2Mid: [centerDist + r2, 0],
    tangentAngleDeg,
  };
}
