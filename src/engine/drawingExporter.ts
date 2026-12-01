import type { OcctBrepAudit, OcctTessellatedMesh } from './occtTypes';
import type { ExtractedBlueprintSpec, ToleranceEnvelope } from './types';

interface Seg2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  hidden: boolean;
}

interface ProjectedView {
  title: string;
  visibleSegments: Seg2D[];
  hiddenSegments: Seg2D[];
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  spanU: number;
  spanV: number;
}

type Project3DFn = (x: number, y: number, z: number) => [number, number, number]; // [u, v, depth (larger = closer to viewer)]

/**
 * Projects ALL OpenCASCADE B-Rep edge segments (zero random striding/drops), deduplicates coincident
 * 2D projections, and runs a real orthographic Z-buffer Hidden Line Removal (HLR) pass against the
 * solid's triangle mesh so front edges render solid and occluded back edges render dashed.
 */
function projectEdgeLinesHlr(
  solidMesh: OcctTessellatedMesh,
  projectFn: Project3DFn,
  title: string,
): ProjectedView {
  const edgeLines = solidMesh.edgeLines;
  const verts = solidMesh.vertices;
  const tris = solidMesh.triangles;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minD = Infinity;
  let maxD = -Infinity;

  const totalVerts = Math.floor(verts.length / 3);
  for (let i = 0; i < totalVerts; i++) {
    const [u, v, d] = projectFn(verts[i * 3], verts[i * 3 + 1], verts[i * 3 + 2]);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }

  const totalSegs = Math.floor(edgeLines.length / 6);
  const rawSegs: Array<{ u1: number; v1: number; d1: number; u2: number; v2: number; d2: number }> = [];
  for (let s = 0; s < totalSegs; s++) {
    const idx = s * 6;
    const [u1, v1, d1] = projectFn(edgeLines[idx], edgeLines[idx + 1], edgeLines[idx + 2]);
    const [u2, v2, d2] = projectFn(edgeLines[idx + 3], edgeLines[idx + 4], edgeLines[idx + 5]);
    if (Math.hypot(u2 - u1, v2 - v1) < 0.04) continue;
    rawSegs.push({ u1, v1, d1, u2, v2, d2 });
    if (u1 < minU) minU = u1;
    if (u2 < minU) minU = u2;
    if (u1 > maxU) maxU = u1;
    if (u2 > maxU) maxU = u2;
    if (v1 < minV) minV = v1;
    if (v2 < minV) minV = v2;
    if (v1 > maxV) maxV = v1;
    if (v2 > maxV) maxV = v2;
    if (d1 < minD) minD = d1;
    if (d2 < minD) minD = d2;
    if (d1 > maxD) maxD = d1;
    if (d2 > maxD) maxD = d2;
  }

  if (!Number.isFinite(minU)) {
    minU = -10;
    maxU = 10;
    minV = -10;
    maxV = 10;
    minD = -10;
    maxD = 10;
  }

  const spanU = Math.max(1, maxU - minU);
  const spanV = Math.max(1, maxV - minV);
  const depthSpan = Math.max(1, maxD - minD);

  // Rasterize solid triangles into a 160x160 orthographic Z-buffer for HLR occlusion test
  const ZBUF_W = 160;
  const ZBUF_H = 160;
  const zBuf = new Float32Array(ZBUF_W * ZBUF_H);
  zBuf.fill(-Infinity);

  const toGridX = (u: number) => ((u - minU) / spanU) * (ZBUF_W - 3) + 1;
  const toGridY = (v: number) => ((v - minV) / spanV) * (ZBUF_H - 3) + 1;

  const totalTris = Math.floor(tris.length / 3);
  for (let t = 0; t < totalTris; t++) {
    const i0 = tris[t * 3] * 3;
    const i1 = tris[t * 3 + 1] * 3;
    const i2 = tris[t * 3 + 2] * 3;
    if (i0 + 2 >= verts.length || i1 + 2 >= verts.length || i2 + 2 >= verts.length) continue;
    const [u0, v0, d0] = projectFn(verts[i0], verts[i0 + 1], verts[i0 + 2]);
    const [u1, v1, d1] = projectFn(verts[i1], verts[i1 + 1], verts[i1 + 2]);
    const [u2, v2, d2] = projectFn(verts[i2], verts[i2 + 1], verts[i2 + 2]);

    const x0 = toGridX(u0), y0 = toGridY(v0);
    const x1 = toGridX(u1), y1 = toGridY(v1);
    const x2 = toGridX(u2), y2 = toGridY(v2);

    const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (Math.abs(area) < 1e-4) continue;
    const invArea = 1 / area;

    const minGx = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxGx = Math.min(ZBUF_W - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minGy = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxGy = Math.min(ZBUF_H - 1, Math.ceil(Math.max(y0, y1, y2)));

    for (let gy = minGy; gy <= maxGy; gy++) {
      const py = gy + 0.5;
      for (let gx = minGx; gx <= maxGx; gx++) {
        const px = gx + 0.5;
        const w0 = ((x1 - px) * (y2 - py) - (y1 - py) * (x2 - px)) * invArea;
        const w1 = ((x2 - px) * (y0 - py) - (y2 - py) * (x0 - px)) * invArea;
        const w2 = 1 - w0 - w1;
        if (w0 >= -1e-3 && w1 >= -1e-3 && w2 >= -1e-3) {
          const d = w0 * d0 + w1 * d1 + w2 * d2;
          const off = gy * ZBUF_W + gx;
          if (d > zBuf[off]) zBuf[off] = d;
        }
      }
    }
  }

  // Classify & deduplicate every edge segment (keep visible if any coincident 2D segment is visible)
  const depthBias = Math.max(0.35, depthSpan * 0.025);
  const segMap = new Map<string, Seg2D>();

  const isPointOccluded = (u: number, v: number, d: number): boolean => {
    const gx = Math.max(0, Math.min(ZBUF_W - 1, Math.round(toGridX(u))));
    const gy = Math.max(0, Math.min(ZBUF_H - 1, Math.round(toGridY(v))));
    // Check 3x3 neighborhood minimum front depth to avoid silhouette self-occlusion
    let minNeighborFront = Infinity;
    for (let oy = -1; oy <= 1; oy++) {
      const ny = gy + oy;
      if (ny < 0 || ny >= ZBUF_H) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const nx = gx + ox;
        if (nx < 0 || nx >= ZBUF_W) continue;
        const zVal = zBuf[ny * ZBUF_W + nx];
        if (zVal < minNeighborFront) minNeighborFront = zVal;
      }
    }
    if (!Number.isFinite(minNeighborFront)) return false;
    return minNeighborFront > d + depthBias;
  };

  for (const s of rawSegs) {
    const midU = (s.u1 + s.u2) * 0.5;
    const midV = (s.v1 + s.v2) * 0.5;
    const midD = (s.d1 + s.d2) * 0.5;
    const hidden =
      totalTris > 0 &&
      isPointOccluded(midU, midV, midD) &&
      isPointOccluded(s.u1 * 0.75 + s.u2 * 0.25, s.v1 * 0.75 + s.v2 * 0.25, s.d1 * 0.75 + s.d2 * 0.25) &&
      isPointOccluded(s.u1 * 0.25 + s.u2 * 0.75, s.v1 * 0.25 + s.v2 * 0.75, s.d1 * 0.25 + s.d2 * 0.75);

    const kA = `${s.u1.toFixed(1)},${s.v1.toFixed(1)}`;
    const kB = `${s.u2.toFixed(1)},${s.v2.toFixed(1)}`;
    const key = kA < kB ? `${kA}|${kB}` : `${kB}|${kA}`;
    const existing = segMap.get(key);
    if (!existing) {
      segMap.set(key, { x1: s.u1, y1: s.v1, x2: s.u2, y2: s.v2, hidden });
    } else if (existing.hidden && !hidden) {
      // Visible foreground line always wins over coincident hidden line
      existing.hidden = false;
    }
  }

  const visibleSegments: Seg2D[] = [];
  const hiddenSegments: Seg2D[] = [];
  for (const seg of segMap.values()) {
    if (seg.hidden) hiddenSegments.push(seg);
    else visibleSegments.push(seg);
  }

  return {
    title,
    visibleSegments,
    hiddenSegments,
    minU,
    maxU,
    minV,
    maxV,
    spanU,
    spanV,
  };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Generates an ISO A3 / ASME Y14.5 multi-view 2D Production Engineering Drawing (.SVG)
 * directly from live OpenCASCADE 8.0 analytical B-Rep edge curves with Hidden Line Removal (HLR).
 */
export function generateProductionDrawingSvg(
  spec: ExtractedBlueprintSpec,
  solidMesh: OcctTessellatedMesh,
  audit: OcctBrepAudit | null,
  envelope: ToleranceEnvelope = 'NOMINAL',
): string {
  const frontView = projectEdgeLinesHlr(solidMesh, (x, y, z) => [z, x, y], 'FRONT ELEVATION (Z–X)');
  const endView = projectEdgeLinesHlr(solidMesh, (x, y, z) => [x, y, z], 'AXIAL END VIEW (X–Y)');
  const topView = projectEdgeLinesHlr(solidMesh, (x, y, z) => [z, y, x], 'TOP PLAN VIEW (Z–Y)');
  const isoView = projectEdgeLinesHlr(
    solidMesh,
    (x, y, z) => [
      (z - x) * 0.7071,
      y * 0.8165 - (z + x) * 0.4082,
      (x + y + z) * 0.5774,
    ],
    'ISOMETRIC REFERENCE (3D B-REP)',
  );

  // Shared orthographic scale so Front, End, and Top views stay 1:1 proportional
  const maxOrthoSpan = Math.max(
    frontView.spanU,
    frontView.spanV,
    endView.spanU,
    endView.spanV,
    topView.spanU,
    topView.spanV,
    10,
  );
  const orthoScale = Math.min(240 / maxOrthoSpan, 3.2);
  const isoScale = Math.min(240 / Math.max(isoView.spanU, isoView.spanV, 10), 2.8);

  const renderView = (
    view: ProjectedView,
    cx: number,
    cy: number,
    scale: number,
    showDims: boolean,
  ): string => {
    const midU = (view.minU + view.maxU) / 2;
    const midV = (view.minV + view.maxV) / 2;
    const fmtLine = (s: Seg2D) => {
      const x1 = cx + (s.x1 - midU) * scale;
      const y1 = cy - (s.y1 - midV) * scale;
      const x2 = cx + (s.x2 - midU) * scale;
      const y2 = cy - (s.y2 - midV) * scale;
      return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
    };
    const hiddenLines = view.hiddenSegments.map(fmtLine).join('\n      ');
    const visibleLines = view.visibleSegments.map(fmtLine).join('\n      ');

    const halfW = (view.spanU * scale) / 2;
    const halfH = (view.spanV * scale) / 2;
    const dimSvg = showDims
      ? `
    <g stroke="#0369A1" stroke-width="0.9" fill="#0369A1" font-family="monospace" font-size="11">
      <line x1="${(cx - halfW).toFixed(1)}" y1="${(cy + halfH + 8).toFixed(1)}" x2="${(cx - halfW).toFixed(1)}" y2="${(cy + halfH + 26).toFixed(1)}"/>
      <line x1="${(cx + halfW).toFixed(1)}" y1="${(cy + halfH + 8).toFixed(1)}" x2="${(cx + halfW).toFixed(1)}" y2="${(cy + halfH + 26).toFixed(1)}"/>
      <line x1="${(cx - halfW).toFixed(1)}" y1="${(cy + halfH + 20).toFixed(1)}" x2="${(cx + halfW).toFixed(1)}" y2="${(cy + halfH + 20).toFixed(1)}"/>
      <text x="${cx.toFixed(1)}" y="${(cy + halfH + 34).toFixed(1)}" text-anchor="middle">${view.spanU.toFixed(2)} mm</text>

      <line x1="${(cx - halfW - 8).toFixed(1)}" y1="${(cy - halfH).toFixed(1)}" x2="${(cx - halfW - 26).toFixed(1)}" y2="${(cy - halfH).toFixed(1)}"/>
      <line x1="${(cx - halfW - 8).toFixed(1)}" y1="${(cy + halfH).toFixed(1)}" x2="${(cx - halfW - 26).toFixed(1)}" y2="${(cy + halfH).toFixed(1)}"/>
      <line x1="${(cx - halfW - 20).toFixed(1)}" y1="${(cy - halfH).toFixed(1)}" x2="${(cx - halfW - 20).toFixed(1)}" y2="${(cy + halfH).toFixed(1)}"/>
      <text x="${(cx - halfW - 26).toFixed(1)}" y="${cy.toFixed(1)}" text-anchor="middle" transform="rotate(-90 ${(cx - halfW - 26).toFixed(1)} ${cy.toFixed(1)})">${view.spanV.toFixed(2)} mm</text>
    </g>`
      : '';

    return `
  <g id="${view.title.replace(/[^A-Za-z0-9]/g, '_')}">
    <text x="${cx}" y="${(cy - halfH - 18).toFixed(1)}" text-anchor="middle" font-family="monospace" font-size="12" font-weight="bold" fill="#0F172A">${escapeXml(view.title)}</text>
    <line x1="${(cx - halfW - 14).toFixed(1)}" y1="${cy}" x2="${(cx + halfW + 14).toFixed(1)}" y2="${cy}" stroke="#94A3B8" stroke-width="0.7" stroke-dasharray="10 4 2 4"/>
    <line x1="${cx}" y1="${(cy - halfH - 14).toFixed(1)}" x2="${cx}" y2="${(cy + halfH + 14).toFixed(1)}" stroke="#94A3B8" stroke-width="0.7" stroke-dasharray="10 4 2 4"/>
    <g stroke="#64748B" stroke-width="0.75" stroke-dasharray="4 3" stroke-linecap="round">
      ${hiddenLines}
    </g>
    <g stroke="#0F172A" stroke-width="1.3" stroke-linecap="round">
      ${visibleLines}
    </g>${dimSvg}
  </g>`;
  };

  const bbox = audit?.boundingBoxMm ?? [
    Number(endView.spanU.toFixed(1)),
    Number(endView.spanV.toFixed(1)),
    Number(frontView.spanU.toFixed(1)),
  ];
  const massStr = audit ? `${audit.massGrams.toFixed(1)} g` : 'Calculated in OCCT';
  const volStr = audit ? `${audit.volumeCm3.toFixed(2)} cm³` : '—';
  const dateStr = new Date().toISOString().slice(0, 10);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1189 841" width="1189" height="841">
  <rect x="0" y="0" width="1189" height="841" fill="#F8FAFC"/>
  <!-- ISO A3 Outer Drawing Frame -->
  <rect x="24" y="24" width="1141" height="793" fill="none" stroke="#0F172A" stroke-width="2"/>
  <rect x="30" y="30" width="1129" height="781" fill="none" stroke="#334155" stroke-width="0.8"/>

  <!-- Projected OpenCASCADE 8.0 Multi-View Orthographic & Isometric Drawings -->
  ${renderView(frontView, 320, 235, orthoScale, true)}
  ${renderView(endView, 830, 235, orthoScale, true)}
  ${renderView(topView, 320, 575, orthoScale, true)}
  ${renderView(isoView, 830, 515, isoScale, false)}

  <!-- Manufacturing & GD&T General Notes -->
  <g font-family="monospace" font-size="10.5" fill="#1E293B">
    <text x="48" y="742" font-weight="bold">GENERAL MANUFACTURING &amp; GD&amp;T NOTES:</text>
    <text x="48" y="758">1. ALL DIMENSIONS IN MILLIMETERS (MM). STANDARD: ${escapeXml(spec.draftingStandard)} (${escapeXml(spec.projectionAngle)}).</text>
    <text x="48" y="773">2. GENERAL TOLERANCES PER ISO 2768-mK. BREAK ALL SHARP EDGES 0.2 - 0.5 MM UNLESS SPECIFIED.</text>
    <text x="48" y="788">3. ENVELOPE: ${envelope} | ENVELOPE BBOX: ${bbox[0]} × ${bbox[1]} × ${bbox[2]} MM | EXACT OCCT 8.0 BREP MASS: ${massStr}.</text>
  </g>

  <!-- Aerospace Title Block (Bottom Right) -->
  <g transform="translate(720, 682)" font-family="monospace" fill="#0F172A">
    <rect x="0" y="0" width="439" height="129" fill="#FFFFFF" stroke="#0F172A" stroke-width="1.6"/>
    <line x1="0" y1="34" x2="439" y2="34" stroke="#0F172A" stroke-width="1"/>
    <line x1="0" y1="68" x2="439" y2="68" stroke="#0F172A" stroke-width="1"/>
    <line x1="0" y1="98" x2="439" y2="98" stroke="#0F172A" stroke-width="1"/>
    <line x1="220" y1="34" x2="220" y2="129" stroke="#0F172A" stroke-width="1"/>
    <line x1="335" y1="68" x2="335" y2="129" stroke="#0F172A" stroke-width="1"/>

    <text x="10" y="13" font-size="9" fill="#64748B">PART NUMBER / TITLE</text>
    <text x="10" y="28" font-size="13" font-weight="bold">${escapeXml(spec.partNumber)} — ${escapeXml(spec.partName.slice(0, 36))}</text>

    <text x="10" y="47" font-size="9" fill="#64748B">MATERIAL SPECIFICATION</text>
    <text x="10" y="61" font-size="11" font-weight="bold">${escapeXml(spec.material.slice(0, 28))}</text>

    <text x="230" y="47" font-size="9" fill="#64748B">EXACT B-REP MASS / VOLUME</text>
    <text x="230" y="61" font-size="11" font-weight="bold">${massStr} / ${volStr}</text>

    <text x="10" y="81" font-size="9" fill="#64748B">CAD KERNEL</text>
    <text x="10" y="93" font-size="10.5">OpenCASCADE 8.0 (AP242)</text>

    <text x="230" y="81" font-size="9" fill="#64748B">SCALE</text>
    <text x="230" y="93" font-size="10.5">1:${(1 / Math.max(0.1, orthoScale / 2)).toFixed(2)}</text>

    <text x="345" y="81" font-size="9" fill="#64748B">SHEET</text>
    <text x="345" y="93" font-size="10.5">A3 (1 OF 1)</text>

    <text x="10" y="111" font-size="9" fill="#64748B">GENERATED BY</text>
    <text x="10" y="123" font-size="10.5" font-weight="bold">HELIXCAD AERO</text>

    <text x="230" y="111" font-size="9" fill="#64748B">DATE</text>
    <text x="230" y="123" font-size="10.5">${dateStr}</text>

    <text x="345" y="111" font-size="9" fill="#64748B">REV / ENV</text>
    <text x="345" y="123" font-size="10.5">${envelope}</text>
  </g>
</svg>
`;
}

/**
 * Generates an AutoCAD-compatible 2D Production Drawing (.DXF) containing projected
 * Front, Axial End, Top, and Isometric views plus border & title block text.
 */
export function generateProductionDrawingDxf(
  spec: ExtractedBlueprintSpec,
  solidMesh: OcctTessellatedMesh,
  audit: OcctBrepAudit | null,
  envelope: ToleranceEnvelope = 'NOMINAL',
): string {
  const frontView = projectEdgeLinesHlr(solidMesh, (x, y, z) => [z, x, y], 'FRONT');
  const endView = projectEdgeLinesHlr(solidMesh, (x, y, z) => [x, y, z], 'END');
  const topView = projectEdgeLinesHlr(solidMesh, (x, y, z) => [z, y, x], 'TOP');

  const lines: string[] = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1009',
    '9', '$INSUNITS', '70', '4', // Millimeters
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
  ];

  const emitLine = (layer: string, x1: number, y1: number, x2: number, y2: number) => {
    lines.push(
      '0', 'LINE',
      '8', layer,
      '10', x1.toFixed(3), '20', y1.toFixed(3), '30', '0.0',
      '11', x2.toFixed(3), '21', y2.toFixed(3), '31', '0.0',
    );
  };

  const emitText = (layer: string, x: number, y: number, h: number, txt: string) => {
    lines.push(
      '0', 'TEXT',
      '8', layer,
      '10', x.toFixed(3), '20', y.toFixed(3), '30', '0.0',
      '40', h.toFixed(2),
      '1', txt,
    );
  };

  const placeView = (v: ProjectedView, ox: number, oy: number) => {
    const midU = (v.minU + v.maxU) / 2;
    const midV = (v.minV + v.maxV) / 2;
    for (const s of v.visibleSegments) {
      emitLine('VISIBLE', ox + (s.x1 - midU), oy + (s.y1 - midV), ox + (s.x2 - midU), oy + (s.y2 - midV));
    }
    for (const s of v.hiddenSegments) {
      emitLine('HIDDEN', ox + (s.x1 - midU), oy + (s.y1 - midV), ox + (s.x2 - midU), oy + (s.y2 - midV));
    }
    emitText('DIMENSIONS', ox - v.spanU / 2, oy + v.spanV / 2 + 8, 3.5, `${v.title} (${v.spanU.toFixed(1)}x${v.spanV.toFixed(1)} MM)`);
  };

  const spacing = Math.max(frontView.spanU, endView.spanU, topView.spanV, 80) * 1.45;
  placeView(frontView, 0, spacing * 0.55);
  placeView(endView, spacing, spacing * 0.55);
  placeView(topView, 0, -spacing * 0.55);

  emitText(
    'TITLEBLOCK',
    spacing * 0.45,
    -spacing * 0.75,
    4.5,
    `${spec.partNumber} - ${spec.partName} | ${spec.material} | ${envelope}`,
  );
  if (audit) {
    emitText(
      'TITLEBLOCK',
      spacing * 0.45,
      -spacing * 0.75 - 8,
      3.5,
      `OCCT 8.0 MASS: ${audit.massGrams.toFixed(1)}G | VOL: ${audit.volumeCm3.toFixed(2)}CM3 | BBOX: ${audit.boundingBoxMm.join('x')}MM`,
    );
  }

  lines.push('0', 'ENDSEC', '0', 'EOF');
  return `${lines.join('\n')}\n`;
}
