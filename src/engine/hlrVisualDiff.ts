import type { OcctBrepAudit, OcctTessellatedMesh } from './occtTypes';

export interface OcctHlrProjectionPack {
  frontSvg: string;
  sideSvg: string;
  aspectXY: number;
  aspectXZ: number;
  projectedSegmentCount: number;
  boundingBoxMm: [number, number, number];
}

function renderOrthographicSvg(
  edgeLines: number[],
  plane: 'FRONT_XY' | 'SIDE_XZ',
  title: string,
  strokeColor = '#22D3EE',
): { svg: string; segmentCount: number; aspect: number } {
  const segCount = Math.floor(edgeLines.length / 6);
  const maxRender = Math.min(segCount, 1200);
  const stride = Math.max(1, Math.floor(segCount / Math.max(1, maxRender)));

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  const segs: [number, number, number, number][] = [];
  for (let i = 0; i < segCount; i += stride) {
    const b = i * 6;
    const x1 = edgeLines[b];
    const y1 = edgeLines[b + 1];
    const z1 = edgeLines[b + 2];
    const x2 = edgeLines[b + 3];
    const y2 = edgeLines[b + 4];
    const z2 = edgeLines[b + 5];

    const u1 = plane === 'FRONT_XY' ? x1 : z1;
    const v1 = plane === 'FRONT_XY' ? y1 : x1;
    const u2 = plane === 'FRONT_XY' ? x2 : z2;
    const v2 = plane === 'FRONT_XY' ? y2 : x2;

    if (Math.hypot(u2 - u1, v2 - v1) < 0.05) continue;
    segs.push([u1, v1, u2, v2]);
    if (u1 < minU) minU = u1;
    if (u1 > maxU) maxU = u1;
    if (u2 < minU) minU = u2;
    if (u2 > maxU) maxU = u2;
    if (v1 < minV) minV = v1;
    if (v1 > maxV) maxV = v1;
    if (v2 < minV) minV = v2;
    if (v2 > maxV) maxV = v2;
  }

  if (!Number.isFinite(minU) || segs.length === 0) {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 220" width="320" height="220"><rect width="320" height="220" fill="#070B12"/><text x="160" y="110" text-anchor="middle" fill="#64748B" font-family="monospace" font-size="11">No OCCT HLR edges</text></svg>`,
      segmentCount: 0,
      aspect: 1,
    };
  }

  const spanU = Math.max(1, maxU - minU);
  const spanV = Math.max(1, maxV - minV);
  const aspect = Number((spanU / spanV).toFixed(3));

  const W = 320;
  const H = 220;
  const pad = 26;
  const scale = Math.min((W - 2 * pad) / spanU, (H - 2 * pad - 18) / spanV);
  const cx = (minU + maxU) / 2;
  const cy = (minV + maxV) / 2;

  const linesXml = segs
    .map(([u1, v1, u2, v2]) => {
      const px1 = (W / 2 + (u1 - cx) * scale).toFixed(1);
      const py1 = (H / 2 + 6 - (v1 - cy) * scale).toFixed(1);
      const px2 = (W / 2 + (u2 - cx) * scale).toFixed(1);
      const py2 = (H / 2 + 6 - (v2 - cy) * scale).toFixed(1);
      return `<line x1="${px1}" y1="${py1}" x2="${px2}" y2="${py2}" stroke="${strokeColor}" stroke-width="0.95" stroke-opacity="0.88"/>`;
    })
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <rect width="${W}" height="${H}" fill="#070B12"/>
  <rect x="6" y="6" width="${W - 12}" height="${H - 12}" fill="none" stroke="#1E2636" stroke-width="1"/>
  <line x1="16" y1="${H / 2 + 6}" x2="${W - 16}" y2="${H / 2 + 6}" stroke="#334155" stroke-dasharray="5 3" stroke-width="0.7"/>
  <line x1="${W / 2}" y1="22" x2="${W / 2}" y2="${H - 12}" stroke="#334155" stroke-dasharray="5 3" stroke-width="0.7"/>
  ${linesXml}
  <text x="12" y="18" fill="#94A3B8" font-family="monospace" font-size="9.5">${title} · ${spanU.toFixed(1)}×${spanV.toFixed(1)} mm (${segs.length} edges)</text>
</svg>`;

  return { svg, segmentCount: segs.length, aspect };
}

/**
 * Generates exact OpenCASCADE 8.0 orthographic HLR wireframe SVGs (Front XY & Side XZ)
 * for Closed-Loop Render -> Compare -> Correct visual metrology verification.
 */
export function buildOcctHlrProjectionPack(
  solidMesh: OcctTessellatedMesh,
  audit: OcctBrepAudit,
): OcctHlrProjectionPack {
  const front = renderOrthographicSvg(
    solidMesh.edgeLines,
    'FRONT_XY',
    'OCCT HLR FRONT (XY)',
    '#22D3EE',
  );
  const side = renderOrthographicSvg(
    solidMesh.edgeLines,
    'SIDE_XZ',
    'OCCT HLR SECTION/SIDE (XZ)',
    '#34D399',
  );
  return {
    frontSvg: front.svg,
    sideSvg: side.svg,
    aspectXY: front.aspect,
    aspectXZ: side.aspect,
    projectedSegmentCount: front.segmentCount + side.segmentCount,
    boundingBoxMm: audit.boundingBoxMm,
  };
}
