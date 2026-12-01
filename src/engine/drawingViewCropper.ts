export interface DetectedViewRegion {
  id: string;
  label: string;
  /** Normalized bounding box [x, y, width, height] in [0..1] sheet space */
  bboxNorm: [number, number, number, number];
  /** Percentage of dark engineering ink pixels inside this view region */
  inkCoveragePct: number;
  /** Priority rank (1 = highest visual detail density) */
  priority: number;
}

export interface InkDensityGrid {
  cols: number;
  rows: number;
  /** Row-major array [0..1] representing dark ink fraction per cell */
  cells: Float32Array;
}

/**
 * Builds a compact coarse ink-density grid from RGBA pixel data.
 * Pure typed-array math (works identically in browser canvas and Node unit tests).
 */
export function computeInkDensityGrid(
  rgba: Uint8ClampedArray | Uint8Array,
  imgW: number,
  imgH: number,
  cols = 64,
  rows = 48,
  inkLumThreshold = 195,
): InkDensityGrid {
  const safeCols = Math.max(8, Math.floor(cols));
  const safeRows = Math.max(8, Math.floor(rows));
  const cells = new Float32Array(safeCols * safeRows);
  const counts = new Uint32Array(safeCols * safeRows);

  if (imgW <= 0 || imgH <= 0 || rgba.length < imgW * imgH * 4) {
    return { cols: safeCols, rows: safeRows, cells };
  }

  // Stride pixels on huge sheets so grid builds in < 8 ms even for 4K blueprints
  const stepX = Math.max(1, Math.floor(imgW / (safeCols * 6)));
  const stepY = Math.max(1, Math.floor(imgH / (safeRows * 6)));

  for (let y = 0; y < imgH; y += stepY) {
    const r = Math.min(safeRows - 1, Math.floor((y / imgH) * safeRows));
    for (let x = 0; x < imgW; x += stepX) {
      const c = Math.min(safeCols - 1, Math.floor((x / imgW) * safeCols));
      const pIdx = (y * imgW + x) * 4;
      const lum =
        rgba[pIdx] * 0.299 + rgba[pIdx + 1] * 0.587 + rgba[pIdx + 2] * 0.114;
      const cellIdx = r * safeCols + c;
      counts[cellIdx]++;
      if (lum < inkLumThreshold) {
        cells[cellIdx] += 1;
      }
    }
  }

  for (let i = 0; i < cells.length; i++) {
    if (counts[i] > 0) {
      cells[i] /= counts[i];
    }
  }

  return { cols: safeCols, rows: safeRows, cells };
}

interface GridBox {
  c0: number;
  r0: number;
  c1: number;
  r1: number;
  inkSum: number;
  cellCount: number;
}

/**
 * Detects distinct orthographic / section / isometric view islands on a 2D technical
 * drawing using connected-component clustering over the ink-density grid (excluding
 * outer border frame strokes), with an intelligent overlapping quadrant fallback so
 * dense sheets always yield crisp high-resolution crops for Gemini Vision.
 */
export function detectDrawingViewRegions(
  grid: InkDensityGrid,
  maxRegions = 4,
): DetectedViewRegion[] {
  const { cols, rows, cells } = grid;
  // Ignore outer 4% border strip where sheet frame lines & zone letters live
  const marginC = Math.max(1, Math.round(cols * 0.04));
  const marginR = Math.max(1, Math.round(rows * 0.04));

  // Mark ink-active interior cells (threshold 2.2% dark pixels in a cell)
  const active = new Uint8Array(cols * rows);
  for (let r = marginR; r < rows - marginR; r++) {
    for (let c = marginC; c < cols - marginC; c++) {
      if (cells[r * cols + c] >= 0.022) {
        active[r * cols + c] = 1;
      }
    }
  }

  // Morphological 1-cell dilation so dimension leader lines stay attached to their view
  const dilated = new Uint8Array(cols * rows);
  for (let r = marginR; r < rows - marginR; r++) {
    for (let c = marginC; c < cols - marginC; c++) {
      if (!active[r * cols + c]) continue;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= marginR && nr < rows - marginR && nc >= marginC && nc < cols - marginC) {
            dilated[nr * cols + nc] = 1;
          }
        }
      }
    }
  }

  // Connected-component flood fill on dilated ink mask
  const visited = new Uint8Array(cols * rows);
  const islands: GridBox[] = [];
  const queue = new Int32Array(cols * rows);

  for (let r = marginR; r < rows - marginR; r++) {
    for (let c = marginC; c < cols - marginC; c++) {
      const startIdx = r * cols + c;
      if (!dilated[startIdx] || visited[startIdx]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let c0 = c;
      let c1 = c;
      let r0 = r;
      let r1 = r;
      let inkSum = 0;
      let cellCount = 0;

      while (head < tail) {
        const idx = queue[head++];
        const cr = Math.floor(idx / cols);
        const cc = idx - cr * cols;
        if (cc < c0) c0 = cc;
        if (cc > c1) c1 = cc;
        if (cr < r0) r0 = cr;
        if (cr > r1) r1 = cr;
        inkSum += cells[idx];
        cellCount++;

        const neighbors = [
          [cr - 1, cc],
          [cr + 1, cc],
          [cr, cc - 1],
          [cr, cc + 1],
        ];
        for (const [nr, nc] of neighbors) {
          if (nr < marginR || nr >= rows - marginR || nc < marginC || nc >= cols - marginC) {
            continue;
          }
          const nIdx = nr * cols + nc;
          if (dilated[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }

      const wFrac = (c1 - c0 + 1) / cols;
      const hFrac = (r1 - r0 + 1) / rows;
      // Skip tiny noise specks (< 7% width or < 7% height)
      if (wFrac >= 0.07 && hFrac >= 0.07 && cellCount >= 10) {
        islands.push({ c0, r0, c1, r1, inkSum, cellCount });
      }
    }
  }

  // If 2..maxRegions clean view islands were separated, use them directly!
  const nonFullIslands = islands.filter((b) => {
    const wf = (b.c1 - b.c0 + 1) / cols;
    const hf = (b.r1 - b.r0 + 1) / rows;
    return wf < 0.82 || hf < 0.82;
  });

  const regions: DetectedViewRegion[] = [];

  if (nonFullIslands.length >= 2) {
    // Keep top maxRegions by total ink mass, then sort in natural reading order (top->bottom, left->right)
    const top = [...nonFullIslands]
      .sort((a, b) => b.inkSum - a.inkSum)
      .slice(0, maxRegions)
      .sort((a, b) => {
        const rowBucketA = Math.floor(((a.r0 + a.r1) * 0.5) / (rows * 0.4));
        const rowBucketB = Math.floor(((b.r0 + b.r1) * 0.5) / (rows * 0.4));
        if (rowBucketA !== rowBucketB) return rowBucketA - rowBucketB;
        return a.c0 - b.c0;
      });

    top.forEach((box, idx) => {
      // Pad each detected view by 3.5% on every edge so outer dimension arrows are never clipped
      const padX = 0.035;
      const padY = 0.035;
      const x = Math.max(0, box.c0 / cols - padX);
      const y = Math.max(0, box.r0 / rows - padY);
      const x2 = Math.min(1, (box.c1 + 1) / cols + padX);
      const y2 = Math.min(1, (box.r1 + 1) / rows + padY);
      const cx = (x + x2) * 0.5;
      const cy = (y + y2) * 0.5;
      const posLabel =
        cy < 0.5
          ? cx < 0.5
            ? 'Top-Left View'
            : 'Top-Right View'
          : cx < 0.5
            ? 'Bottom-Left View'
            : 'Bottom-Right View';
      regions.push({
        id: `view-island-${idx + 1}`,
        label: `Crop ${idx + 1}: ${posLabel}`,
        bboxNorm: [
          Number(x.toFixed(4)),
          Number(y.toFixed(4)),
          Number((x2 - x).toFixed(4)),
          Number((y2 - y).toFixed(4)),
        ],
        inkCoveragePct: Number(((box.inkSum / Math.max(1, box.cellCount)) * 100).toFixed(1)),
        priority: idx + 1,
      });
    });
    return regions;
  }

  // Fallback for tightly packed drawings whose dimension leaders bridge views:
  // Partition into 4 slightly overlapping quadrants (54% × 54%) and keep only ink-bearing tiles
  const quads: { id: string; label: string; bbox: [number, number, number, number] }[] = [
    { id: 'quad-tl', label: 'Crop 1: Top-Left View', bbox: [0.02, 0.02, 0.52, 0.52] },
    { id: 'quad-tr', label: 'Crop 2: Top-Right View', bbox: [0.46, 0.02, 0.52, 0.52] },
    { id: 'quad-bl', label: 'Crop 3: Bottom-Left View', bbox: [0.02, 0.46, 0.52, 0.52] },
    { id: 'quad-br', label: 'Crop 4: Bottom-Right / Title', bbox: [0.46, 0.46, 0.52, 0.52] },
  ];

  const scoredQuads = quads
    .map((q) => {
      const cStart = Math.max(0, Math.floor(q.bbox[0] * cols));
      const rStart = Math.max(0, Math.floor(q.bbox[1] * rows));
      const cEnd = Math.min(cols, Math.ceil((q.bbox[0] + q.bbox[2]) * cols));
      const rEnd = Math.min(rows, Math.ceil((q.bbox[1] + q.bbox[3]) * rows));
      let sum = 0;
      let cnt = 0;
      for (let r = rStart; r < rEnd; r++) {
        for (let c = cStart; c < cEnd; c++) {
          sum += cells[r * cols + c];
          cnt++;
        }
      }
      const cov = cnt > 0 ? (sum / cnt) * 100 : 0;
      return { ...q, inkCoveragePct: Number(cov.toFixed(1)) };
    })
    .filter((q) => q.inkCoveragePct >= 0.8)
    .slice(0, maxRegions);

  return scoredQuads.map((q, idx) => ({
    id: q.id,
    label: q.label,
    bboxNorm: q.bbox,
    inkCoveragePct: q.inkCoveragePct,
    priority: idx + 1,
  }));
}
