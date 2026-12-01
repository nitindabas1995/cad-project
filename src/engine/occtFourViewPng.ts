import { deflateSync } from 'node:zlib';
import type { OcctBrepAudit, OcctTessellatedMesh } from './occtTypes';

/**
 * Minimal 5x7 uppercase bitmap font for crisp view headers on the 4-view verification sheet.
 */
const FONT_5X7: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crcBuf]);
}

function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Buffer {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // Filter type: None
    const srcOff = y * width * 3;
    raw.set(rgb.subarray(srcOff, srcOff + width * 3), y * stride + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

interface ViewBasis {
  label: string;
  /** Right vector in world coordinates */
  u: [number, number, number];
  /** Up vector in world coordinates */
  v: [number, number, number];
  /** View direction (toward viewer) in world coordinates */
  w: [number, number, number];
  x0: number;
  y0: number;
  wPx: number;
  hPx: number;
  /** Optional half-space cutaway for Section A-A inspection (discards triangles with dot(p - c, clipNormal) > 0) */
  clipNormal?: [number, number, number];
}

function dot3(a: [number, number, number], x: number, y: number, z: number): number {
  return a[0] * x + a[1] * y + a[2] * z;
}

function norm3(x: number, y: number, z: number): [number, number, number] {
  const m = Math.hypot(x, y, z) || 1;
  return [x / m, y / m, z / m];
}

function cross3(
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/**
 * Pure-TypeScript software Z-buffer + B-Rep edge rasterizer that produces a genuine
 * 1020x640 6-Panel Engineering Verification Sheet (TOP XY, FRONT XZ, ISO FRONT-RIGHT,
 * RIGHT SIDE YZ, SECTION A-A CUTAWAY, ISO REAR-LEFT) directly from OpenCASCADE 8.0
 * tessellated geometry for Closed-Loop Vision verification.
 */
export function renderOcctFourViewPng(
  solidMesh: OcctTessellatedMesh,
  audit: OcctBrepAudit,
  partLabel = 'OCCT 3D',
): { pngBuffer: Buffer; base64: string; width: number; height: number } {
  const W = 1020;
  const H = 640;
  const rgb = new Uint8Array(W * H * 3);
  rgb.fill(250);

  const setPixel = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || x >= W || y < 0 || y >= H) return;
    const idx = (y * W + x) * 3;
    rgb[idx] = r;
    rgb[idx + 1] = g;
    rgb[idx + 2] = b;
  };

  const drawText = (text: string, x0: number, y0: number, scale = 1) => {
    const upper = text.toUpperCase();
    let cx = x0;
    for (let i = 0; i < upper.length; i++) {
      const glyph = FONT_5X7[upper[i]] ?? FONT_5X7[' '];
      for (let gy = 0; gy < 7; gy++) {
        for (let gx = 0; gx < 5; gx++) {
          if (glyph[gy][gx] === '1') {
            for (let sy = 0; sy < scale; sy++) {
              for (let sx = 0; sx < scale; sx++) {
                setPixel(cx + gx * scale + sx, y0 + gy * scale + sy, 20, 32, 54);
              }
            }
          }
        }
      }
      cx += 6 * scale;
    }
  };

  const drawRectOutline = (x0: number, y0: number, w: number, h: number, r: number, g: number, b: number) => {
    for (let x = x0; x < x0 + w; x++) {
      setPixel(x, y0, r, g, b);
      setPixel(x, y0 + h - 1, r, g, b);
    }
    for (let y = y0; y < y0 + h; y++) {
      setPixel(x0, y, r, g, b);
      setPixel(x0 + w - 1, y, r, g, b);
    }
  };

  const verts = solidMesh.vertices;
  const tris = solidMesh.triangles;
  const edges = solidMesh.edgeLines;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < verts.length; i += 3) {
    const x = verts[i];
    const y = verts[i + 1];
    const z = verts[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  if (!Number.isFinite(minX)) {
    drawText('EMPTY SOLID MESH', 20, 20, 2);
    const pngBuffer = encodeRgbPng(W, H, rgb);
    return { pngBuffer, base64: pngBuffer.toString('base64'), width: W, height: H };
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const spanX = Math.max(0.5, maxX - minX);
  const spanY = Math.max(0.5, maxY - minY);
  const spanZ = Math.max(0.5, maxZ - minZ);

  // Front-Right Isometric & Rear-Left Isometric (both with +Y and +Z visible clearly)
  const iso1W = norm3(0.76, 0.52, 0.72);
  const iso1U = norm3(...cross3([0, 1, 0], iso1W));
  const iso1V = norm3(...cross3(iso1W, iso1U));

  const iso2W = norm3(-0.74, 0.50, -0.72);
  const iso2U = norm3(...cross3([0, 1, 0], iso2W));
  const iso2V = norm3(...cross3(iso2W, iso2U));

  const pW = 330;
  const pH = 308;
  const views: ViewBasis[] = [
    {
      label: `XY FACE (Z+) ${spanX.toFixed(0)}X${spanY.toFixed(0)}MM`,
      u: [1, 0, 0],
      v: [0, 1, 0],
      w: [0, 0, 1],
      x0: 8,
      y0: 8,
      wPx: pW,
      hPx: pH,
    },
    {
      label: `XZ VIEW (Y-) ${spanX.toFixed(0)}X${spanZ.toFixed(0)}MM`,
      u: [1, 0, 0],
      v: [0, 0, 1],
      w: [0, -1, 0],
      x0: 345,
      y0: 8,
      wPx: pW,
      hPx: pH,
    },
    {
      label: `ISO A ${partLabel.slice(0, 12)} ${audit.solidCount}S ${audit.volumeCm3.toFixed(0)}CM3`,
      u: iso1U,
      v: iso1V,
      w: iso1W,
      x0: 682,
      y0: 8,
      wPx: pW,
      hPx: pH,
    },
    {
      label: `YZ SIDE (X+) ${spanZ.toFixed(0)}X${spanY.toFixed(0)}MM`,
      u: [0, 0, 1],
      v: [0, 1, 0],
      w: [1, 0, 0],
      x0: 8,
      y0: 324,
      wPx: pW,
      hPx: pH,
    },
    {
      label: `SECTION A-A CUTAWAY (X=0)`,
      u: [0, 0, 1],
      v: [0, 1, 0],
      w: [1, 0, 0],
      x0: 345,
      y0: 324,
      wPx: pW,
      hPx: pH,
      clipNormal: [1, 0, 0],
    },
    {
      label: `ISO B REAR ${audit.faceCount}F ${spanX.toFixed(0)}X${spanY.toFixed(0)}X${spanZ.toFixed(0)}`,
      u: iso2U,
      v: iso2V,
      w: iso2W,
      x0: 682,
      y0: 324,
      wPx: pW,
      hPx: pH,
    },
  ];

  const lightDir = norm3(0.35, 0.55, 0.76);

  for (const view of views) {
    drawRectOutline(view.x0, view.y0, view.wPx, view.hPx, 190, 200, 214);
    drawText(view.label, view.x0 + 8, view.y0 + 7, 1);

    const padX = 22;
    const padTop = 24;
    const padBot = 14;
    const drawW = view.wPx - padX * 2;
    const drawH = view.hPx - padTop - padBot;

    const vCount = Math.floor(verts.length / 3);
    const projU = new Float32Array(vCount);
    const projV = new Float32Array(vCount);
    const projW = new Float32Array(vCount);

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;

    for (let i = 0; i < vCount; i++) {
      const rx = verts[i * 3] - cx;
      const ry = verts[i * 3 + 1] - cy;
      const rz = verts[i * 3 + 2] - cz;
      const pu = dot3(view.u, rx, ry, rz);
      const pv = dot3(view.v, rx, ry, rz);
      const pw = dot3(view.w, rx, ry, rz);
      projU[i] = pu;
      projV[i] = pv;
      projW[i] = pw;
      if (pu < minU) minU = pu;
      if (pu > maxU) maxU = pu;
      if (pv < minV) minV = pv;
      if (pv > maxV) maxV = pv;
    }

    const spanU = Math.max(0.5, maxU - minU);
    const spanV = Math.max(0.5, maxV - minV);
    const scale = Math.min(drawW / spanU, drawH / spanV);
    const midU = (minU + maxU) / 2;
    const midV = (minV + maxV) / 2;
    const originPxX = view.x0 + padX + drawW / 2;
    const originPxY = view.y0 + padTop + drawH / 2;

    const toPxX = (u: number) => originPxX + (u - midU) * scale;
    const toPxY = (v: number) => originPxY - (v - midV) * scale;

    const zBuf = new Float32Array(view.wPx * view.hPx);
    zBuf.fill(-1e9);

    for (let t = 0; t < tris.length; t += 3) {
      const i0 = tris[t];
      const i1 = tris[t + 1];
      const i2 = tris[t + 2];

      // Section A-A cutaway half-space clip
      let isNearCut = false;
      if (view.clipNormal) {
        const d0 = dot3(view.clipNormal, verts[i0 * 3] - cx, verts[i0 * 3 + 1] - cy, verts[i0 * 3 + 2] - cz);
        const d1 = dot3(view.clipNormal, verts[i1 * 3] - cx, verts[i1 * 3 + 1] - cy, verts[i1 * 3 + 2] - cz);
        const d2 = dot3(view.clipNormal, verts[i2 * 3] - cx, verts[i2 * 3 + 1] - cy, verts[i2 * 3 + 2] - cz);
        if ((d0 + d1 + d2) / 3 > 0.25) continue;
        if (Math.max(d0, d1, d2) > -1.0 && Math.min(d0, d1, d2) <= 0.25) {
          isNearCut = true;
        }
      }

      const x0 = toPxX(projU[i0]);
      const y0 = toPxY(projV[i0]);
      const z0 = projW[i0];
      const x1 = toPxX(projU[i1]);
      const y1 = toPxY(projV[i1]);
      const z1 = projW[i1];
      const x2 = toPxX(projU[i2]);
      const y2 = toPxY(projV[i2]);
      const z2 = projW[i2];

      const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
      if (Math.abs(area) < 0.05) continue;

      const ax = verts[i1 * 3] - verts[i0 * 3];
      const ay = verts[i1 * 3 + 1] - verts[i0 * 3 + 1];
      const az = verts[i1 * 3 + 2] - verts[i0 * 3 + 2];
      const bx = verts[i2 * 3] - verts[i0 * 3];
      const by = verts[i2 * 3 + 1] - verts[i0 * 3 + 1];
      const bz = verts[i2 * 3 + 2] - verts[i0 * 3 + 2];
      const [nx, ny, nz] = norm3(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);

      const ndotl = Math.abs(nx * lightDir[0] + ny * lightDir[1] + nz * lightDir[2]);
      const ndotv = Math.abs(dot3(view.w, nx, ny, nz));
      const shade = 0.50 + 0.32 * ndotl + 0.16 * ndotv;
      const cr = isNearCut
        ? Math.min(242, Math.round(215 * shade + 35))
        : Math.min(238, Math.round(168 * shade + 48));
      const cg = isNearCut
        ? Math.min(210, Math.round(145 * shade + 30))
        : Math.min(244, Math.round(186 * shade + 46));
      const cb = isNearCut
        ? Math.min(175, Math.round(95 * shade + 24))
        : Math.min(252, Math.round(212 * shade + 38));

      const minBx = Math.max(view.x0 + 1, Math.floor(Math.min(x0, x1, x2)));
      const maxBx = Math.min(view.x0 + view.wPx - 2, Math.ceil(Math.max(x0, x1, x2)));
      const minBy = Math.max(view.y0 + 18, Math.floor(Math.min(y0, y1, y2)));
      const maxBy = Math.min(view.y0 + view.hPx - 2, Math.ceil(Math.max(y0, y1, y2)));

      const invArea = 1 / area;
      for (let py = minBy; py <= maxBy; py++) {
        for (let px = minBx; px <= maxBx; px++) {
          const w0 = ((x1 - px) * (y2 - py) - (y1 - py) * (x2 - px)) * invArea;
          const w1 = ((x2 - px) * (y0 - py) - (y2 - py) * (x0 - px)) * invArea;
          const w2 = 1 - w0 - w1;
          if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
            const pz = w0 * z0 + w1 * z1 + w2 * z2;
            const zIdx = (py - view.y0) * view.wPx + (px - view.x0);
            if (pz > zBuf[zIdx]) {
              zBuf[zIdx] = pz;
              setPixel(px, py, cr, cg, cb);
            }
          }
        }
      }
    }

    const segCount = Math.floor(edges.length / 6);
    const depthEps = Math.max(0.35, Math.max(spanX, spanY, spanZ) * 0.015);
    for (let s = 0; s < segCount; s++) {
      const b = s * 6;
      const rx1 = edges[b] - cx;
      const ry1 = edges[b + 1] - cy;
      const rz1 = edges[b + 2] - cz;
      const rx2 = edges[b + 3] - cx;
      const ry2 = edges[b + 4] - cy;
      const rz2 = edges[b + 5] - cz;

      if (view.clipNormal) {
        const d1 = dot3(view.clipNormal, rx1, ry1, rz1);
        const d2 = dot3(view.clipNormal, rx2, ry2, rz2);
        if (d1 > 0.25 && d2 > 0.25) continue;
      }

      const sx1 = toPxX(dot3(view.u, rx1, ry1, rz1));
      const sy1 = toPxY(dot3(view.v, rx1, ry1, rz1));
      const sz1 = dot3(view.w, rx1, ry1, rz1);
      const sx2 = toPxX(dot3(view.u, rx2, ry2, rz2));
      const sy2 = toPxY(dot3(view.v, rx2, ry2, rz2));
      const sz2 = dot3(view.w, rx2, ry2, rz2);

      const steps = Math.max(1, Math.ceil(Math.hypot(sx2 - sx1, sy2 - sy1)));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const px = Math.round(sx1 + (sx2 - sx1) * t);
        const py = Math.round(sy1 + (sy2 - sy1) * t);
        if (px <= view.x0 || px >= view.x0 + view.wPx - 1 || py <= view.y0 + 17 || py >= view.y0 + view.hPx - 1) {
          continue;
        }
        const pz = sz1 + (sz2 - sz1) * t;
        const zIdx = (py - view.y0) * view.wPx + (px - view.x0);
        if (pz >= zBuf[zIdx] - depthEps) {
          setPixel(px, py, 12, 22, 42);
        } else if (k % 6 < 3) {
          setPixel(px, py, 118, 134, 158);
        }
      }
    }
  }

  const pngBuffer = encodeRgbPng(W, H, rgb);
  return {
    pngBuffer,
    base64: pngBuffer.toString('base64'),
    width: W,
    height: H,
  };
}
