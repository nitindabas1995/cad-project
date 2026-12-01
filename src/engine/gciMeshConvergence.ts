/**
 * HelixCAD Aero v17.0 — ASME V&V 20-2009 Grid Convergence Index (GCI) &
 * 3-Mesh External Solver Study Compiler
 *
 * Implements the exact Celik et al. (2008) / Roache (1994) / ASME V&V 20-2009
 * Richardson Extrapolation and Grid Convergence Index algorithm so engineers
 * running external 3D CFD/FEM (OpenFOAM, CalculiX, ANSYS, SU2, COMSOL) can:
 *   1. Generate a synchronized 3-mesh (Coarse / Medium / Fine, ratio r >= 1.3)
 *      external solver study kit anchored to their OpenCASCADE AP242 STEP.
 *   2. Verify mesh independence from their 3 external solver outputs (phi3, phi2, phi1)
 *      with exact observed order of accuracy p, continuum value phi_ext, GCI_fine %,
 *      and asymptotic convergence range ratio.
 */

import type { OcctBrepAudit } from './occtTypes';
import type {
  AeroThermalReport,
  ExtractedBlueprintSpec,
  MeshConfig,
} from './types';

export type ConvergenceRegime =
  | 'MONOTONIC_CONVERGENCE'
  | 'OSCILLATORY_CONVERGENCE'
  | 'MONOTONIC_DIVERGENCE'
  | 'OSCILLATORY_DIVERGENCE'
  | 'EXACT_PLATEAU';

export type GciVerdict =
  | 'MESH_INDEPENDENT'
  | 'ACCEPTABLE_UNCERTAINTY'
  | 'REFINE_FURTHER'
  | 'DIVERGENT';

export interface GciVerificationInput {
  quantityLabel: string;
  unit: string;
  /** Coarse mesh result (h3) */
  phiCoarse: number;
  /** Medium mesh result (h2) */
  phiMedium: number;
  /** Fine mesh result (h1) */
  phiFine: number;
  /** Grid refinement ratio r21 = h2 / h1 (ASME V&V 20 recommends >= 1.3; default sqrt(2) = 1.414) */
  r21?: number;
  /** Grid refinement ratio r32 = h3 / h2 (default = r21) */
  r32?: number;
  /** Roache safety factor Fs (1.25 for 3+ systematically refined grids) */
  safetyFactor?: number;
}

export interface GciVerificationReport {
  quantityLabel: string;
  unit: string;
  phiCoarse: number;
  phiMedium: number;
  phiFine: number;
  r21: number;
  r32: number;
  convergenceRatioR: number;
  regime: ConvergenceRegime;
  observedOrderP: number;
  extrapolatedContinuumPhi: number;
  approxRelativeErrorPct: number;
  extrapolatedRelativeErrorPct: number;
  gciFinePct: number;
  gciMediumPct: number;
  asymptoticRangeRatio: number;
  inAsymptoticRange: boolean;
  verdict: GciVerdict;
  summary: string;
}

/**
 * Computes exact ASME V&V 20-2009 / Celik (2008) Grid Convergence Index (GCI)
 * and Richardson Extrapolation from 3 external solver mesh solutions.
 */
export function computeAsmeGciVerification(
  input: GciVerificationInput,
): GciVerificationReport {
  const phi3 = Number.isFinite(input.phiCoarse) ? input.phiCoarse : 0;
  const phi2 = Number.isFinite(input.phiMedium) ? input.phiMedium : 0;
  const phi1 = Number.isFinite(input.phiFine) ? input.phiFine : 0;
  const r21 = Number.isFinite(input.r21) ? Math.max(1.05, Math.min(8.0, input.r21!)) : 1.4142;
  const r32 = Number.isFinite(input.r32) ? Math.max(1.05, Math.min(8.0, input.r32!)) : r21;
  const fs = Number.isFinite(input.safetyFactor) ? Math.max(1.0, input.safetyFactor!) : 1.25;

  const e32 = phi3 - phi2;
  const e21 = phi2 - phi1;
  const scaleRef = Math.max(1e-9, Math.abs(phi1), Math.abs(phi2), Math.abs(phi3));

  // Exact plateau (meshes already agree to numerical precision)
  if (Math.abs(e21) < scaleRef * 1e-9 && Math.abs(e32) < scaleRef * 1e-9) {
    return {
      quantityLabel: input.quantityLabel || 'Quantity of Interest',
      unit: input.unit || '',
      phiCoarse: Number(phi3.toFixed(4)),
      phiMedium: Number(phi2.toFixed(4)),
      phiFine: Number(phi1.toFixed(4)),
      r21: Number(r21.toFixed(4)),
      r32: Number(r32.toFixed(4)),
      convergenceRatioR: 0,
      regime: 'EXACT_PLATEAU',
      observedOrderP: 2.0,
      extrapolatedContinuumPhi: Number(phi1.toFixed(4)),
      approxRelativeErrorPct: 0,
      extrapolatedRelativeErrorPct: 0,
      gciFinePct: 0,
      gciMediumPct: 0,
      asymptoticRangeRatio: 1.0,
      inAsymptoticRange: true,
      verdict: 'MESH_INDEPENDENT',
      summary: `Exact grid-independent plateau achieved at ${phi1.toFixed(4)} ${input.unit} (GCI_fine = 0.00%).`,
    };
  }

  const convergenceRatioR = Math.abs(e32) > 1e-15 ? e21 / e32 : e21 === 0 ? 0 : 99;
  const regime: ConvergenceRegime =
    convergenceRatioR > 0 && convergenceRatioR < 1
      ? 'MONOTONIC_CONVERGENCE'
      : convergenceRatioR < 0 && convergenceRatioR > -1
        ? 'OSCILLATORY_CONVERGENCE'
        : convergenceRatioR >= 1
          ? 'MONOTONIC_DIVERGENCE'
          : 'OSCILLATORY_DIVERGENCE';

  // Fixed-point solution of ASME V&V 20 eq. (3)-(5) for observed order p
  const s = Math.sign(e32 / (Math.abs(e21) > 1e-15 ? e21 : 1e-15)) || 1;
  const ratioAbs = Math.max(1e-6, Math.abs(e32) / Math.max(1e-12, Math.abs(e21)));
  let p = Math.abs(Math.log(ratioAbs)) / Math.log(r21);
  if (!Number.isFinite(p) || p < 0.05) p = 1.0;

  if (Math.abs(r21 - r32) > 1e-4) {
    for (let iter = 0; iter < 60; iter++) {
      const num = Math.pow(r21, p) - s;
      const den = Math.pow(r32, p) - s;
      if (num <= 1e-9 || den <= 1e-9) break;
      const q = Math.log(num / den);
      const pNext = Math.abs(Math.log(ratioAbs) + q) / Math.log(r21);
      if (!Number.isFinite(pNext)) break;
      const clampedNext = Math.max(0.1, Math.min(8.0, pNext));
      if (Math.abs(clampedNext - p) < 1e-7) {
        p = clampedNext;
        break;
      }
      p = 0.65 * clampedNext + 0.35 * p;
    }
  }
  const observedOrderP = Math.max(0.1, Math.min(8.0, Number.isFinite(p) ? p : 1.0));

  const r21PowP = Math.pow(r21, observedOrderP);
  const r32PowP = Math.pow(r32, observedOrderP);
  const denom21 = Math.max(1e-6, r21PowP - 1);
  const denom32 = Math.max(1e-6, r32PowP - 1);

  const isConverging =
    regime === 'MONOTONIC_CONVERGENCE' || regime === 'OSCILLATORY_CONVERGENCE';

  const extrapolatedContinuumPhi = isConverging
    ? (r21PowP * phi1 - phi2) / denom21
    : phi1;

  const ea21 = Math.abs(phi1 - phi2) / Math.max(1e-9, Math.abs(phi1));
  const ea32 = Math.abs(phi2 - phi3) / Math.max(1e-9, Math.abs(phi2));
  const eExt21 = Math.abs(extrapolatedContinuumPhi - phi1) / Math.max(1e-9, Math.abs(extrapolatedContinuumPhi));

  const gciFinePct = isConverging ? ((fs * ea21) / denom21) * 100 : Math.min(999, ea21 * 100 * fs);
  const gciMediumPct = isConverging ? ((fs * ea32) / denom32) * 100 : Math.min(999, ea32 * 100 * fs);

  const asymptoticRangeRatio =
    isConverging && gciFinePct > 1e-9 ? gciMediumPct / (r21PowP * gciFinePct) : 0;
  const inAsymptoticRange =
    isConverging && asymptoticRangeRatio >= 0.85 && asymptoticRangeRatio <= 1.15;

  let verdict: GciVerdict;
  if (!isConverging) {
    verdict = 'DIVERGENT';
  } else if (gciFinePct <= 3.0 && inAsymptoticRange) {
    verdict = 'MESH_INDEPENDENT';
  } else if (gciFinePct <= 8.0) {
    verdict = 'ACCEPTABLE_UNCERTAINTY';
  } else {
    verdict = 'REFINE_FURTHER';
  }

  const label = input.quantityLabel || 'Quantity of Interest';
  const unitStr = input.unit ? ` ${input.unit}` : '';
  const summary =
    verdict === 'MESH_INDEPENDENT'
      ? `ASME V&V 20 PASS: ${label} is mesh-independent (p=${observedOrderP.toFixed(2)}, GCI_fine=${gciFinePct.toFixed(2)}%, continuum=${extrapolatedContinuumPhi.toFixed(3)}${unitStr}, AR=${asymptoticRangeRatio.toFixed(3)}).`
      : verdict === 'ACCEPTABLE_UNCERTAINTY'
        ? `Converging (${regime.replace(/_/g, ' ')}): GCI_fine=${gciFinePct.toFixed(2)}%, continuum=${extrapolatedContinuumPhi.toFixed(3)}${unitStr}, p=${observedOrderP.toFixed(2)}.`
        : verdict === 'REFINE_FURTHER'
          ? `Fine-grid discretization uncertainty is high (GCI_fine=${gciFinePct.toFixed(2)}%). Run a finer external mesh (h0 = h1/${r21.toFixed(2)}) before certifying.`
          : `Solution is ${regime.replace(/_/g, ' ')} (R=${convergenceRatioR.toFixed(3)}). Check external solver residuals, boundary conditions, or sliver faces before trusting results.`;

  return {
    quantityLabel: label,
    unit: input.unit || '',
    phiCoarse: Number(phi3.toFixed(4)),
    phiMedium: Number(phi2.toFixed(4)),
    phiFine: Number(phi1.toFixed(4)),
    r21: Number(r21.toFixed(4)),
    r32: Number(r32.toFixed(4)),
    convergenceRatioR: Number(convergenceRatioR.toFixed(4)),
    regime,
    observedOrderP: Number(observedOrderP.toFixed(3)),
    extrapolatedContinuumPhi: Number(extrapolatedContinuumPhi.toFixed(4)),
    approxRelativeErrorPct: Number((ea21 * 100).toFixed(3)),
    extrapolatedRelativeErrorPct: Number((eExt21 * 100).toFixed(3)),
    gciFinePct: Number(gciFinePct.toFixed(3)),
    gciMediumPct: Number(gciMediumPct.toFixed(3)),
    asymptoticRangeRatio: Number(asymptoticRangeRatio.toFixed(3)),
    inAsymptoticRange,
    verdict,
    summary,
  };
}

/**
 * Compiles a ready-to-run ASME V&V 20 3-Mesh Grid Convergence Study Shell/Gmsh Runner
 * for external HPC execution (Gmsh + OpenFOAM / CalculiX) with systematic ratio r = 1.414.
 */
export function generateGciThreeMeshStudyScript(
  spec: ExtractedBlueprintSpec,
  meshConfig: MeshConfig,
  aero: AeroThermalReport,
  occtAudit?: OcctBrepAudit | null,
  refinementRatio = 1.4142,
): string {
  const safePart = spec.partNumber.replace(/[^A-Za-z0-9_-]/g, '_') || 'HELIXCAD_PART';
  const r = Math.max(1.3, Math.min(2.5, Number.isFinite(refinementRatio) ? refinementRatio : 1.4142));
  const hFine =
    occtAudit?.mesherReadiness?.recommendedGmshMinMm
      ? Math.max(0.25, occtAudit.mesherReadiness.recommendedGmshMinMm)
      : meshConfig.density === 'FINE'
        ? 0.55
        : meshConfig.density === 'MEDIUM'
          ? 0.8
          : 1.1;
  const hMedium = Number((hFine * r).toFixed(3));
  const hCoarse = Number((hFine * r * r).toFixed(3));
  const stepFile = aero.isFlowPart
    ? `outputs/${safePart}_fluid_cavity.step`
    : `outputs/${safePart}.step`;

  return `#!/usr/bin/env bash
# ==============================================================================
# HelixCAD Aero — ASME V&V 20-2009 3-Mesh Grid Convergence Study (GCI) Runner
# Part: ${spec.partNumber} (${spec.partName})
# Systematic Refinement Ratio: r21 = r32 = ${r.toFixed(4)} (>= 1.30 per ASME V&V 20)
#   - Coarse (h3): ${hCoarse.toFixed(3)} mm
#   - Medium (h2): ${hMedium.toFixed(3)} mm
#   - Fine   (h1): ${hFine.toFixed(3)} mm
# External Solvers Supported: Gmsh 4.x + OpenFOAM / CalculiX / SU2
# ==============================================================================
set -euo pipefail

STEP_IN="${stepFile}"
mkdir -p gci_study/coarse gci_study/medium gci_study/fine

run_level() {
  local NAME="$1"
  local HMAX="$2"
  local HMIN="$3"
  echo "[GCI] Generating $NAME mesh (h_min=$HMIN mm, h_max=$HMAX mm)..."
  gmsh "$STEP_IN" -3 -format msh2 \\
    -setnumber Mesh.CharacteristicLengthMin "$HMIN" \\
    -setnumber Mesh.CharacteristicLengthMax "$HMAX" \\
    -setnumber Mesh.Algorithm 6 \\
    -setnumber Mesh.Algorithm3D 10 \\
    -setnumber Mesh.Optimize 1 \\
    -o "gci_study/$NAME/${safePart}_$NAME.msh"
}

run_level "coarse" "${hCoarse.toFixed(3)}" "${(hCoarse * 0.4).toFixed(3)}"
run_level "medium" "${hMedium.toFixed(3)}" "${(hMedium * 0.4).toFixed(3)}"
run_level "fine"   "${hFine.toFixed(3)}"   "${(hFine * 0.4).toFixed(3)}"

echo ""
echo "[GCI] 3 systematically refined meshes ready (r = ${r.toFixed(4)})."
echo "[GCI] Next: Run your external solver (OpenFOAM simpleFoam / CalculiX ccx / SU2_CFD) on coarse, medium, and fine,"
echo "[GCI] then paste (phi_coarse, phi_medium, phi_fine) into HelixCAD Stage 4 -> Solver Feedback -> ASME V&V 20 GCI."
`;
}
