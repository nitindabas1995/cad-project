export type FramingPreset = 'ISO' | 'FRONT' | 'SIDE' | 'TOP';

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface BoundingBox3 {
  min: Vec3Tuple;
  max: Vec3Tuple;
}

export interface OptimalCameraFrame {
  center: Vec3Tuple;
  size: Vec3Tuple;
  radius: number;
  maxDim: number;
  distance: number;
  cameraPosition: Vec3Tuple;
  near: number;
  far: number;
  minDistance: number;
  maxDistance: number;
  floorY: number;
  gridScale: number;
  contactDiscScale: number;
  fogDensity: number;
  shadowExtent: number;
  scaleBarMm: number;
  scaleBarLabel: string;
}

function normalize3(v: Vec3Tuple): Vec3Tuple {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function cross3(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function dot3(a: Vec3Tuple, b: Vec3Tuple): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/**
 * Selects a clean engineering 1-2-5 scale bar length in millimeters
 * proportional to the part's largest physical dimension.
 */
export function pickNiceScaleBarMm(maxDimMm: number): {
  valueMm: number;
  label: string;
} {
  const target = Math.max(0.1, maxDimMm * 0.25);
  const exp = Math.floor(Math.log10(target));
  const pow10 = Math.pow(10, exp);
  const frac = target / pow10;
  let nice: number;
  if (frac < 1.5) nice = 1 * pow10;
  else if (frac < 3.5) nice = 2 * pow10;
  else if (frac < 7.5) nice = 5 * pow10;
  else nice = 10 * pow10;

  const valueMm = Number(nice.toPrecision(4));
  let label: string;
  if (valueMm >= 1000) {
    const meters = valueMm / 1000;
    label = `${Number(meters.toPrecision(3))} m`;
  } else if (valueMm >= 1) {
    label = `${Math.round(valueMm * 10) / 10} mm`;
  } else {
    label = `${Math.round(valueMm * 1000)} µm`;
  }
  return { valueMm, label };
}

/**
 * Computes exact scale-invariant 3D camera framing by projecting all 8 corners
 * of the model's Axis-Aligned Bounding Box onto the camera's right, up, and
 * view-depth basis vectors. Works seamlessly from 1 mm micro-gears up to
 * 50,000 mm aerospace assemblies and arbitrary off-origin STEP coordinates.
 */
export function computeOptimalCameraFrame(
  box: BoundingBox3,
  preset: FramingPreset,
  fovDeg: number,
  aspect: number,
  worldUnitsPerMm = 0.1,
  fillFactor = 0.78,
): OptimalCameraFrame {
  const cx = (box.min.x + box.max.x) * 0.5;
  const cy = (box.min.y + box.max.y) * 0.5;
  const cz = (box.min.z + box.max.z) * 0.5;

  const sx = Math.max(1e-4, box.max.x - box.min.x);
  const sy = Math.max(1e-4, box.max.y - box.min.y);
  const sz = Math.max(1e-4, box.max.z - box.min.z);

  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;

  const radius = Math.max(0.05, Math.hypot(hx, hy, hz));
  const maxDim = Math.max(0.05, sx, sy, sz);

  // Camera view direction (pointing FROM target TO camera)
  let viewDir: Vec3Tuple;
  let worldUp: Vec3Tuple = { x: 0, y: 1, z: 0 };
  if (preset === 'ISO') {
    viewDir = normalize3({ x: 0.62, y: 0.44, z: 0.65 });
  } else if (preset === 'FRONT') {
    viewDir = { x: 0, y: 0, z: 1 };
  } else if (preset === 'SIDE') {
    viewDir = normalize3({ x: 1, y: 0.03, z: 0 });
  } else {
    // TOP
    viewDir = normalize3({ x: 0, y: 1, z: 0.02 });
    worldUp = { x: 0, y: 0, z: -1 };
  }

  // Right-handed camera basis: right = normalize(worldUp × viewDir), camUp = viewDir × right
  const right = normalize3(cross3(worldUp, viewDir));
  const camUp = normalize3(cross3(viewDir, right));

  const safeAspect = Math.max(0.45, Number.isFinite(aspect) ? aspect : 1.5);
  const vFovRad = (Math.max(15, Math.min(85, fovDeg)) * Math.PI) / 180;
  const tanHalfV = Math.tan(vFovRad * 0.5);
  const tanHalfH = tanHalfV * safeAspect;
  const safeFill = Math.max(0.45, Math.min(0.92, fillFactor));

  // Project all 8 AABB corners relative to center to guarantee every corner stays inside frustum
  let requiredDist = radius * 1.4;
  for (const dx of [-hx, hx]) {
    for (const dy of [-hy, hy]) {
      for (const dz of [-hz, hz]) {
        const rel: Vec3Tuple = { x: dx, y: dy, z: dz };
        const projX = Math.abs(dot3(rel, right));
        const projY = Math.abs(dot3(rel, camUp));
        const projZ = dot3(rel, viewDir); // positive = closer to camera

        const distForX = projX / (tanHalfH * safeFill) + projZ;
        const distForY = projY / (tanHalfV * safeFill) + projZ;
        if (distForX > requiredDist) requiredDist = distForX;
        if (distForY > requiredDist) requiredDist = distForY;
      }
    }
  }

  // Ensure camera sits cleanly outside the bounding sphere with a comfortable margin
  const distance = Math.max(requiredDist, radius * 1.35);

  const cameraPosition: Vec3Tuple = {
    x: cx + viewDir.x * distance,
    y: cy + viewDir.y * distance,
    z: cz + viewDir.z * distance,
  };

  // Scale-invariant frustum clipping planes (keep near/far ratio <= 50,000 for crisp depth buffer precision)
  const near = Math.max(0.005, Math.min(distance * 0.015, radius * 0.01));
  const far = Math.max(distance + radius * 16, radius * 60, 120);

  const minDistance = Math.max(near * 4, radius * 0.35);
  const maxDistance = Math.max(distance * 8, radius * 18, 40);

  // Floor grid & contact shadow hug the model cleanly at any scale
  const floorY = box.min.y - Math.max(0.02, radius * 0.045);
  const gridScale = Math.max(0.08, (radius * 5.5) / 36);
  const contactDiscScale = Math.max(0.06, (radius * 1.15) / 7.5);
  const fogDensity = Math.min(0.0085, 0.045 / Math.max(distance * 0.85, 6.0));
  const shadowExtent = Math.max(2.0, radius * 2.1);

  const maxDimMm = maxDim / Math.max(1e-6, worldUnitsPerMm);
  const scaleBar = pickNiceScaleBarMm(maxDimMm);

  return {
    center: { x: cx, y: cy, z: cz },
    size: { x: sx, y: sy, z: sz },
    radius,
    maxDim,
    distance,
    cameraPosition,
    near,
    far,
    minDistance,
    maxDistance,
    floorY,
    gridScale,
    contactDiscScale,
    fogDensity,
    shadowExtent,
    scaleBarMm: scaleBar.valueMm,
    scaleBarLabel: scaleBar.label,
  };
}

/**
 * Computes a world-space section plane offset centered around the TRUE model bounds
 * (never around origin 0,0,0), so off-origin STEP files and huge assemblies slice cleanly.
 */
export function computeCenteredSectionConstant(
  box: BoundingBox3,
  axis: 'X' | 'Y' | 'Z',
  sectionCutPercent: number,
): number {
  const minVal = axis === 'X' ? box.min.x : axis === 'Y' ? box.min.y : box.min.z;
  const maxVal = axis === 'X' ? box.max.x : axis === 'Y' ? box.max.y : box.max.z;
  const span = Math.max(0.05, maxVal - minVal);
  const t = Math.max(0, Math.min(1, sectionCutPercent / 100));
  const margin = Math.max(0.04, span * 0.04);
  // Clip plane normal is (-1, 0, 0) / (0, -1, 0) / (0, 0, -1), so constant = planeCoord keeps coord <= constant
  return maxVal + margin - t * (span + margin * 1.15);
}
