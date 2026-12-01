import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ChevronDown, ChevronUp, Maximize2, Pause, Play, Ruler, X } from 'lucide-react';
import { isInternalFlowPart } from '../engine/aerothermal';
import { getFeatureMap } from '../engine/constraintSolver';
import { computeStructuralThermalFea, type BuildAxis } from '../engine/structuralDfm';
import type { TpmsLatticeResult } from '../engine/tpmsLattice';
import {
  computeCenteredSectionConstant,
  computeOptimalCameraFrame,
  type BoundingBox3,
} from '../engine/viewportFraming';
import type {
  ExternalSolverHotspot,
  OcctAssemblyClientState,
  OcctBrepFaceInfo,
  OcctClientState,
  OcctDiffClientState,
  OcctTessellatedMesh,
  SolverBoundaryTag,
} from '../engine/occtTypes';
import { matchClickedPointToBrepFace } from '../engine/spatialBrepCopilot';
import type {
  ExtractedBlueprintSpec,
  KinematicJointSpec,
  MeshDensity,
  ToleranceEnvelope,
} from '../engine/types';

export type ViewportDisplayMode = 'SHADED' | 'WIREFRAME' | 'TECHNICAL' | 'SEMANTIC';
export type ViewportDomainMode = 'SOLID' | 'FLUID_CAVITY' | 'HYBRID_CUTAWAY';
export type FieldColormapMode =
  | 'ALLOY'
  | 'STRESS'
  | 'TEMP'
  | 'PRESSURE'
  | 'OVERHANG'
  | 'CNC_ACCESS';

export interface PickedPartInfo {
  partTag: string;
  featureKey: string;
  label: string;
  pickedFace?: OcctBrepFaceInfo | null;
  hitPointMm?: [number, number, number];
}

export interface CaliperMeasurement {
  p1Mm: [number, number, number];
  p2Mm: [number, number, number] | null;
  distanceMm: number | null;
  deltaMm: [number, number, number] | null;
}

interface CadViewport3DProps {
  spec: ExtractedBlueprintSpec;
  envelope: ToleranceEnvelope;
  domainMode: ViewportDomainMode;
  displayMode: ViewportDisplayMode;
  fieldMode?: FieldColormapMode;
  buildAxis?: BuildAxis;
  showDatums: boolean;
  sectionCutPercent: number; // 0 = no cut, 1..100 = cut depth
  sectionAxis?: 'X' | 'Y' | 'Z';
  showMeshOverlay?: boolean;
  meshDensity?: MeshDensity;
  animateStreamlines?: boolean;
  selectedPartTag?: string | null;
  occtState?: OcctClientState;
  assemblyMode?: boolean;
  assemblyState?: OcctAssemblyClientState;
  explodePercent?: number;
  diffMode?: boolean;
  diffState?: OcctDiffClientState;
  solverHotspots?: ExternalSolverHotspot[];
  tpmsLattice?: TpmsLatticeResult | null;
  pickedFace?: OcctBrepFaceInfo | null;
  solverBoundaryTags?: SolverBoundaryTag[];
  onChangeDisplayMode?: (mode: ViewportDisplayMode) => void;
  onPickPart?: (info: PickedPartInfo | null) => void;
}

type CameraPreset = 'ISO' | 'FRONT' | 'SIDE' | 'TOP';

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createBrushedMetalTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y++) {
      const shade = 112 + Math.floor(((Math.sin(y * 1.7) + Math.cos(y * 0.43)) * 0.5 + 0.5) * 32);
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      ctx.fillRect(0, y, 256, 1);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 128, 12, 128, 128, 124);
    grad.addColorStop(0, 'rgba(0,0,0,0.62)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.22)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates a custom lofted 3D NACA-cambered helical swirl vane BufferGeometry
 * spanning hub to shroud with axial twist controlled directly by vane_exit_angle.
 */
function buildHelicalVaneGeometry(
  rInner: number,
  rOuter: number,
  zStart: number,
  zEnd: number,
  thickness: number,
  exitAngleDeg: number,
): THREE.BufferGeometry {
  const stepsZ = 12;
  const twistRad = ((exitAngleDeg * Math.PI) / 180) * 0.68;
  const positions: number[] = [];
  const indices: number[] = [];

  const rIn = rInner - 0.04;
  const rOut = rOuter + 0.04;

  for (let i = 0; i <= stepsZ; i++) {
    const u = i / stepsZ;
    const z = zStart + (zEnd - zStart) * u;
    const theta = twistRad * (u * u * 0.65 + u * 0.35);
    // Airfoil chord thickness taper (thicker mid-chord, sharper leading & trailing edges)
    const chordProfile = 0.45 + 0.72 * Math.sin(u * Math.PI);
    const halfT = (thickness * chordProfile) / 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const nx = -sin;
    const ny = cos;

    positions.push(
      rIn * cos - nx * halfT, rIn * sin - ny * halfT, z,
      rOut * cos - nx * halfT, rOut * sin - ny * halfT, z,
      rOut * cos + nx * halfT, rOut * sin + ny * halfT, z,
      rIn * cos + nx * halfT, rIn * sin + ny * halfT, z,
    );
  }

  for (let i = 0; i < stepsZ; i++) {
    const base = i * 4;
    const next = (i + 1) * 4;
    for (let s = 0; s < 4; s++) {
      const sNext = (s + 1) % 4;
      const a = base + s;
      const b = base + sNext;
      const c = next + sNext;
      const d = next + s;
      indices.push(a, b, c, a, c, d);
    }
  }
  indices.push(0, 2, 1, 0, 3, 2);
  const last = stepsZ * 4;
  indices.push(last, last + 1, last + 2, last, last + 2, last + 3);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Maps normalized scalar t in [0, 1] to scientific RGB palette.
 */
function sampleScientificRamp(
  t: number,
  palette: 'STRESS' | 'TEMP' | 'PRESSURE',
): [number, number, number] {
  const u = Math.max(0, Math.min(1, t));
  if (palette === 'STRESS') {
    // Deep blue -> cyan -> emerald -> amber -> rose
    const stops: [number, number, number][] = [
      [0.10, 0.25, 0.68],
      [0.05, 0.70, 0.85],
      [0.12, 0.78, 0.45],
      [0.96, 0.65, 0.10],
      [0.95, 0.20, 0.34],
    ];
    const scaled = u * (stops.length - 1);
    const idx = Math.min(stops.length - 2, Math.floor(scaled));
    const frac = scaled - idx;
    const a = stops[idx];
    const b = stops[idx + 1];
    return [
      a[0] + (b[0] - a[0]) * frac,
      a[1] + (b[1] - a[1]) * frac,
      a[2] + (b[2] - a[2]) * frac,
    ];
  }
  if (palette === 'TEMP') {
    // Indigo -> teal -> gold -> orange -> crimson
    const stops: [number, number, number][] = [
      [0.14, 0.22, 0.62],
      [0.08, 0.64, 0.80],
      [0.95, 0.84, 0.22],
      [0.96, 0.45, 0.12],
      [0.88, 0.12, 0.22],
    ];
    const scaled = u * (stops.length - 1);
    const idx = Math.min(stops.length - 2, Math.floor(scaled));
    const frac = scaled - idx;
    const a = stops[idx];
    const b = stops[idx + 1];
    return [
      a[0] + (b[0] - a[0]) * frac,
      a[1] + (b[1] - a[1]) * frac,
      a[2] + (b[2] - a[2]) * frac,
    ];
  }
  // PRESSURE: Slate-blue -> violet -> cyan -> bright sky
  const stops: [number, number, number][] = [
    [0.18, 0.16, 0.52],
    [0.48, 0.22, 0.78],
    [0.06, 0.62, 0.84],
    [0.24, 0.90, 0.86],
  ];
  const scaled = u * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return [
    a[0] + (b[0] - a[0]) * frac,
    a[1] + (b[1] - a[1]) * frac,
    a[2] + (b[2] - a[2]) * frac,
  ];
}

/**
 * Computes physically grounded per-vertex RGB colormap attributes on a geometry
 * for Von Mises Stress, Wall Temp, Static Pressure, or LPBF Overhang Angle.
 */
function applyFieldVertexColors(
  geo: THREE.BufferGeometry,
  fieldMode: FieldColormapMode,
  opts: {
    rMin: number;
    rMax: number;
    zMin: number;
    zMax: number;
    buildAxis: BuildAxis;
    rotationZ?: number;
  },
) {
  if (fieldMode === 'ALLOY') return;
  geo.computeVertexNormals();
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  if (!pos || !norm) return;

  const colors = new Float32Array(pos.count * 3);
  const cosR = Math.cos(opts.rotationZ ?? 0);
  const sinR = Math.sin(opts.rotationZ ?? 0);
  const buildVec: [number, number, number] =
    opts.buildAxis === 'Z_POS'
      ? [0, 0, 1]
      : opts.buildAxis === 'Z_NEG'
        ? [0, 0, -1]
        : [1, 0, 0];

  const rSpan = Math.max(0.2, opts.rMax - opts.rMin);
  const zSpan = Math.max(0.2, opts.zMax - opts.zMin);

  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i);
    const ly = pos.getY(i);
    const lz = pos.getZ(i);
    const x = lx * cosR - ly * sinR;
    const y = lx * sinR + ly * cosR;
    const r = Math.hypot(x, y);
    const rNorm = Math.max(0, Math.min(1, (r - opts.rMin) / rSpan));
    const zNorm = Math.max(0, Math.min(1, (lz - opts.zMin) / zSpan));

    let rgb: [number, number, number];
    if (fieldMode === 'CNC_ACCESS') {
      const lnx = norm.getX(i);
      const lny = norm.getY(i);
      const lnz = norm.getZ(i);
      const nx = lnx * cosR - lny * sinR;
      const ny = lnx * sinR + lny * cosR;
      const nz = lnz;
      const absX = Math.abs(nx);
      const absY = Math.abs(ny);
      if (!geo.boundingBox) geo.computeBoundingBox();
      const gMinZ = geo.boundingBox ? geo.boundingBox.min.z : opts.zMin;
      const gMaxZ = geo.boundingBox ? geo.boundingBox.max.z : opts.zMax;
      const gSpanZ = Math.max(0.2, gMaxZ - gMinZ);
      if (nz >= 0.72) {
        // Direct +Z 3-axis vertical milling access -> Emerald
        rgb = [0.06, 0.74, 0.51];
      } else if (nz <= -0.72) {
        // Internal downward ceiling vs bottom datum flip face
        if (lz > gMinZ + Math.min(0.28, gSpanZ * 0.14)) {
          // Undercut / 5-axis required -> Rose
          rgb = [0.95, 0.24, 0.37];
        } else {
          // Bottom flip setup (-Z) -> Cyan
          rgb = [0.13, 0.76, 0.90];
        }
      } else if (absX >= 0.72 || absY >= 0.72) {
        // Side setup / 3+2 rotary indexing -> Cyan-Sky
        rgb = [0.14, 0.68, 0.88];
      } else if (nz < -0.25) {
        // Downward overhanging compound face -> Rose
        rgb = [0.95, 0.24, 0.37];
      } else {
        // Sloped / ball-endmill 3-axis contouring -> Amber
        rgb = [0.96, 0.62, 0.08];
      }
    } else if (fieldMode === 'OVERHANG') {
      const lnx = norm.getX(i);
      const lny = norm.getY(i);
      const lnz = norm.getZ(i);
      const nx = lnx * cosR - lny * sinR;
      const ny = lnx * sinR + lny * cosR;
      const nz = lnz;
      const dot = nx * buildVec[0] + ny * buildVec[1] + nz * buildVec[2];
      // Down-facing beyond 45 deg (dot < -0.7071) -> Rose critical overhang
      if (dot < -0.7071) {
        rgb = [0.96, 0.24, 0.37];
      } else if (dot < -0.45) {
        // Marginal 45..63 deg -> Amber caution
        rgb = [0.96, 0.62, 0.08];
      } else {
        // Self-supporting -> Cool emerald/slate
        rgb = [0.16, 0.62, 0.50];
      }
    } else if (fieldMode === 'STRESS') {
      // Lamé hoop peak at inner bore (rNorm -> 0) + fillet root concentration near flange junction (zNorm ~ 0.25)
      const rootStress = Math.exp(-Math.pow((zNorm - 0.24) / 0.18, 2)) * 0.34;
      const lamePeak = Math.pow(1 - rNorm, 1.85) * 0.88;
      rgb = sampleScientificRamp(Math.min(1, lamePeak + rootStress), 'STRESS');
    } else if (fieldMode === 'TEMP') {
      // Hotter toward downstream exit (+Z) and inner wetted bore
      const thermalField = zNorm * 0.78 + (1 - rNorm) * 0.26;
      rgb = sampleScientificRamp(Math.min(1, thermalField), 'TEMP');
    } else {
      // Static pressure drops axially along Z and rises radially due to swirl centrifugal gradient
      const pressureField = (1 - zNorm) * 0.82 + rNorm * 0.22;
      rgb = sampleScientificRamp(Math.min(1, pressureField), 'PRESSURE');
    }

    colors[i * 3] = rgb[0];
    colors[i * 3 + 1] = rgb[1];
    colors[i * 3 + 2] = rgb[2];
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function disposeGroup(group: THREE.Group) {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments || obj instanceof THREE.Line) {
      obj.geometry?.dispose();
      const mat = obj.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    }
  });
  group.clear();
}

export function CadViewport3D({
  spec,
  envelope,
  domainMode,
  displayMode,
  fieldMode = 'ALLOY',
  buildAxis = 'Z_POS',
  showDatums,
  sectionCutPercent,
  sectionAxis = 'X',
  showMeshOverlay = false,
  meshDensity = 'MEDIUM',
  animateStreamlines = false,
  selectedPartTag = null,
  occtState,
  assemblyMode = false,
  assemblyState,
  explodePercent = 45,
  diffMode = false,
  diffState,
  solverHotspots,
  tpmsLattice = null,
  pickedFace = null,
  solverBoundaryTags = [],
  onChangeDisplayMode,
  onPickPart,
}: CadViewport3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [viewportResetKey, setViewportResetKey] = useState(0);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [activePreset, setActivePreset] = useState<CameraPreset>('ISO');
  const [measureMode, setMeasureMode] = useState(false);
  const [measurement, setMeasurement] = useState<CaliperMeasurement | null>(null);
  const [kinematicsPlaying, setKinematicsPlaying] = useState(false);
  const [viewportMetrics, setViewportMetrics] = useState<{
    spanMm: [number, number, number];
    scaleBarLabel: string;
    isOffOrigin: boolean;
  } | null>(null);
  const measureModeRef = useRef(false);
  const measurePtsRef = useRef<THREE.Vector3[]>([]);
  const kinematicsPlayingRef = useRef(false);

  const feaSummary = useMemo(
    () => computeStructuralThermalFea(spec, envelope),
    [spec, envelope],
  );

  // Refs to interact cleanly with stable mounted WebGL scene
  const apiRef = useRef<{
    rebuildModel: () => void;
    setPreset: (preset: CameraPreset) => void;
    fitView: () => void;
    requestRender: () => void;
    clearMeasure: () => void;
    setAnimateStreamlines: (active: boolean) => void;
    setKinematicsPlaying: (active: boolean) => void;
  } | null>(null);

  useEffect(() => {
    apiRef.current?.clearMeasure();
    kinematicsPlayingRef.current = false;
    setKinematicsPlaying(false);
    apiRef.current?.setKinematicsPlaying(false);
  }, [spec.id]);

  const propsRef = useRef({
    spec,
    envelope,
    domainMode,
    displayMode,
    fieldMode,
    buildAxis,
    showDatums,
    sectionCutPercent,
    sectionAxis,
    showMeshOverlay,
    meshDensity,
    animateStreamlines,
    selectedPartTag,
    occtState,
    assemblyMode,
    assemblyState,
    explodePercent,
    diffMode,
    diffState,
    solverHotspots,
    tpmsLattice,
    pickedFace,
    solverBoundaryTags,
    onPickPart,
  });
  propsRef.current = {
    spec,
    envelope,
    domainMode,
    displayMode,
    fieldMode,
    buildAxis,
    showDatums,
    sectionCutPercent,
    sectionAxis,
    showMeshOverlay,
    meshDensity,
    animateStreamlines,
    selectedPartTag,
    occtState,
    assemblyMode,
    assemblyState,
    explodePercent,
    diffMode,
    diffState,
    solverHotspots,
    tpmsLattice,
    pickedFace,
    solverBoundaryTags,
    onPickPart,
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareWebGL();
    const width = Math.max(320, container.clientWidth);
    const height = Math.max(240, container.clientHeight);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#090D16');
    scene.fog = new THREE.FogExp2('#090D16', 0.0085);

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 200);
    camera.position.set(11.5, 8.2, 13.5);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.localClippingEnabled = true;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const onContextLost = (ev: Event) => {
      ev.preventDefault();
      setContextLost(true);
    };
    const onContextRestored = () => {
      setContextLost(false);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const hemi = new THREE.HemisphereLight('#C7DCF8', '#151B28', 0.9);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight('#FFF3E0', 2.2);
    keyLight.position.set(14, 18, 12);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.left = -12;
      keyLight.shadow.camera.right = 12;
      keyLight.shadow.camera.top = 12;
      keyLight.shadow.camera.bottom = -12;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#38BDF8', 0.95);
    rimLight.position.set(-14, 8, -12);
    scene.add(rimLight);

    const floorY = -6.2;
    const grid = new THREE.GridHelper(36, 24, '#24354F', '#141D2E');
    grid.position.y = floorY;
    const gridMat = grid.material as THREE.Material;
    gridMat.polygonOffset = true;
    gridMat.polygonOffsetFactor = 1;
    gridMat.polygonOffsetUnits = 1;
    scene.add(grid);

    const contactTex = createContactShadowTexture();
    const contactMat = new THREE.MeshBasicMaterial({
      map: contactTex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const contactDisc = new THREE.Mesh(new THREE.CircleGeometry(7.5, 32), contactMat);
    contactDisc.rotation.x = -Math.PI / 2;
    contactDisc.position.y = floorY + 0.02;
    scene.add(contactDisc);

    const metalBumpTex = createBrushedMetalTexture();
    metalBumpTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

    const partGroup = new THREE.Group();
    const datumGroup = new THREE.Group();
    const streamlineGroup = new THREE.Group();
    const measureGroup = new THREE.Group();
    const hotspotGroup = new THREE.Group();
    const faceOverlayGroup = new THREE.Group();
    scene.add(partGroup);
    scene.add(datumGroup);
    scene.add(streamlineGroup);
    scene.add(measureGroup);
    scene.add(hotspotGroup);
    scene.add(faceOverlayGroup);

    const clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 100);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 2;
    controls.maxDistance = 120;
    controls.target.set(0, 0, 0);

    // Track actual rendered model bounding box & center for scale-invariant multi-scale framing
    let currentFitRadius = 6.0;
    let currentFitDistance = 18.0;
    let currentScaleBarLabel = '20 mm';
    let currentModelBox: BoundingBox3 = {
      min: { x: -4, y: -4, z: -4 },
      max: { x: 4, y: 4, z: 4 },
    };
    const currentFitCenter = new THREE.Vector3(0, 0, 0);
    let currentPresetMode: CameraPreset = 'ISO';
    let lastAutoFramedSpecId = '';
    let lastAutoFramedRadius = 0;
    const lastAutoFramedCenter = new THREE.Vector3(0, 0, 0);

    function applyCameraPresetPosition(preset: CameraPreset, immediate = false) {
      currentPresetMode = preset;
      setActivePreset(preset);
      const frame = computeOptimalCameraFrame(
        currentModelBox,
        preset,
        camera.fov,
        camera.aspect,
        0.1,
        0.78,
      );
      currentFitRadius = frame.radius;
      currentFitDistance = frame.distance;
      currentScaleBarLabel = frame.scaleBarLabel;
      currentFitCenter.set(frame.center.x, frame.center.y, frame.center.z);

      camera.near = frame.near;
      camera.far = frame.far;
      camera.updateProjectionMatrix();
      controls.minDistance = frame.minDistance;
      controls.maxDistance = frame.maxDistance;

      _scratchVec.set(frame.cameraPosition.x, frame.cameraPosition.y, frame.cameraPosition.z);
      if (immediate) {
        controls.target.copy(currentFitCenter);
        camera.position.copy(_scratchVec);
        targetCamPos = null;
        targetOrbitCenter = null;
      } else {
        targetCamPos = _scratchVec.clone();
        targetOrbitCenter = currentFitCenter.clone();
      }
      requestRender();
    }

    // 3D Raycast Component Picking (click vs drag detection)
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const onPointerDown = (ev: PointerEvent) => {
      downX = ev.clientX;
      downY = ev.clientY;
    };

    const onPointerUp = (ev: PointerEvent) => {
      const dist = Math.hypot(ev.clientX - downX, ev.clientY - downY);
      if (dist > 5) return;

      const rect = renderer.domElement.getBoundingClientRect();
      ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(partGroup.children, true);
      const hit = hits.find((h) => h.object.userData?.pickable);

      // 3D Point-to-Point Caliper Mode (direct millimeter probe on live OpenCASCADE B-Rep)
      if (measureModeRef.current) {
        if (!hit) return;
        const pt = hit.point.clone();
        const ptMm: [number, number, number] = [
          Number((pt.x * 10).toFixed(2)),
          Number((pt.y * 10).toFixed(2)),
          Number((pt.z * 10).toFixed(2)),
        ];
        const pts = measurePtsRef.current;
        if (pts.length >= 2 || pts.length === 0) {
          measurePtsRef.current = [pt];
          setMeasurement({ p1Mm: ptMm, p2Mm: null, distanceMm: null, deltaMm: null });
        } else {
          const p0 = pts[0];
          measurePtsRef.current = [p0, pt];
          const p0Mm: [number, number, number] = [
            Number((p0.x * 10).toFixed(2)),
            Number((p0.y * 10).toFixed(2)),
            Number((p0.z * 10).toFixed(2)),
          ];
          const dx = Number((ptMm[0] - p0Mm[0]).toFixed(2));
          const dy = Number((ptMm[1] - p0Mm[1]).toFixed(2));
          const dz = Number((ptMm[2] - p0Mm[2]).toFixed(2));
          const dMm = Number(Math.hypot(dx, dy, dz).toFixed(2));
          setMeasurement({
            p1Mm: p0Mm,
            p2Mm: ptMm,
            distanceMm: dMm,
            deltaMm: [dx, dy, dz],
          });
        }
        rebuildMeasureGizmo();
        return;
      }

      if (!propsRef.current.onPickPart) return;
      if (hit) {
        const p = propsRef.current;
        const ud = hit.object.userData;
        // Convert world hit point back into OCCT local CAD millimeter coordinates for exact B-Rep face matching
        const localPt = hit.object.worldToLocal(hit.point.clone());
        const hitPointMm: [number, number, number] = [
          Number((localPt.x * 10).toFixed(2)),
          Number((localPt.y * 10).toFixed(2)),
          Number((localPt.z * 10).toFixed(2)),
        ];
        const rawN = hit.face?.normal;
        const hitNormal: [number, number, number] = rawN
          ? [rawN.x, rawN.y, rawN.z]
          : [0, 0, 1];
        const matchedFace = matchClickedPointToBrepFace(
          hitPointMm,
          hitNormal,
          p.occtState?.audit?.faceCatalog,
        );

        if (ud.isUnifiedOcct) {
          // Classify spatial zone on unified OpenCASCADE B-Rep solid
          const fm = getFeatureMap(p.spec, p.envelope);
          const pt = hit.point;
          const rMm = Math.hypot(pt.x, pt.y) * 10;
          const zMm = pt.z * 10;
          const flangeEndZ = -fm.axial_length / 2 + Math.max(5, fm.axial_length * 0.22);
          if (p.spec.partFamily === 'precision_lathe_spool') {
            const zFlL = -fm.axial_length / 2 + 8 * (fm.axial_length / 76);
            const zFlR = fm.axial_length / 2 - 19 * (fm.axial_length / 76);
            if (zMm < zFlL) {
              p.onPickPart?.({
                partTag: 'hub_outer_wall',
                featureKey: 'hub_od',
                label: 'Left Ø10 H7 Bearing Journal & M4 Bore (OCCT B-Rep)',
                pickedFace: matchedFace,
                hitPointMm,
              });
            } else if (zMm > zFlR) {
              p.onPickPart?.({
                partTag: 'vane_suction_side',
                featureKey: 'vane_count',
                label: 'Right Ø10 H7 / Ø8 Tip & DIN 509 Undercut (OCCT B-Rep)',
                pickedFace: matchedFace,
                hitPointMm,
              });
            } else if (rMm > fm.shroud_id / 2 + 2.0) {
              p.onPickPart?.({
                partTag: 'inlet_flange_face',
                featureKey: 'flange_od',
                label: 'Ø40 Concave R19 Spool Flange & 4×Ø3 BCD (OCCT B-Rep)',
                pickedFace: matchedFace,
                hitPointMm,
              });
            } else {
              p.onPickPart?.({
                partTag: 'shroud_outer_wall',
                featureKey: 'shroud_id',
                label: 'Ø15 Central Spool Barrel & R3 Fillets (OCCT B-Rep)',
                pickedFace: matchedFace,
                hitPointMm,
              });
            }
          } else if (p.spec.partFamily === 'custom_program') {
            p.onPickPart?.({
              partTag: p.spec.features[0]?.semanticFaceTag ?? 'custom_brep_solid',
              featureKey: p.spec.features[0]?.key ?? 'flange_od',
              label: `${p.spec.partName} (OCCT 8.0 B-Rep)`,
              pickedFace: matchedFace,
              hitPointMm,
            });
          } else if (rMm > fm.shroud_od / 2 + 1.5 && zMm <= flangeEndZ + 1.5) {
            p.onPickPart?.({
              partTag: 'inlet_flange_face',
              featureKey: 'flange_od',
              label: 'Mounting Flange (OCCT B-Rep Datum A)',
              pickedFace: matchedFace,
              hitPointMm,
            });
          } else if (rMm <= fm.hub_od / 2 + 1.0) {
            p.onPickPart?.({
              partTag: 'hub_outer_wall',
              featureKey: 'hub_od',
              label:
                p.spec.partFamily === 'coaxial_injector'
                  ? 'Recessed LOX Post (OCCT B-Rep)'
                  : 'Central Hub & Pilot Bore (OCCT B-Rep)',
              pickedFace: matchedFace,
              hitPointMm,
            });
          } else if (rMm < fm.shroud_id / 2 - 0.5) {
            p.onPickPart?.({
              partTag: 'vane_pressure_side',
              featureKey: 'vane_exit_angle',
              label:
                p.spec.partFamily === 'cryogenic_flange'
                  ? 'Cryo Cooling Ribs (OCCT B-Rep)'
                  : 'Helical Swirl Vanes (OCCT B-Rep)',
              pickedFace: matchedFace,
              hitPointMm,
            });
          } else {
            p.onPickPart?.({
              partTag: 'shroud_outer_wall',
              featureKey: 'shroud_od',
              label: 'Outer Shroud Barrel (OCCT B-Rep)',
              pickedFace: matchedFace,
              hitPointMm,
            });
          }
        } else {
          p.onPickPart?.({
            partTag: String(ud.partTag),
            featureKey: String(ud.featureKey),
            label: String(ud.label),
            pickedFace: matchedFace,
            hitPointMm,
          });
        }
      } else {
        propsRef.current.onPickPart(null);
      }
    };

    function rebuildMeasureGizmo() {
      disposeGroup(measureGroup);
      const pts = measurePtsRef.current;
      if (pts.length === 0) {
        requestRender();
        return;
      }
      pts.forEach((pt, idx) => {
        const sphere = new THREE.Mesh(
          new THREE.SphereGeometry(0.14, 16, 16),
          new THREE.MeshBasicMaterial({
            color: idx === 0 ? '#22D3EE' : '#FACC15',
            depthTest: false,
          }),
        );
        sphere.position.copy(pt);
        sphere.renderOrder = 999;
        measureGroup.add(sphere);
      });
      if (pts.length === 2) {
        const lineGeo = new THREE.BufferGeometry().setFromPoints([pts[0], pts[1]]);
        const line = new THREE.Line(
          lineGeo,
          new THREE.LineBasicMaterial({ color: '#FACC15', depthTest: false }),
        );
        line.renderOrder = 998;
        measureGroup.add(line);
      }
      controls.update();
      renderer.render(scene, camera);
      requestRender();
    }

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    let targetCamPos: THREE.Vector3 | null = null;
    let targetOrbitCenter: THREE.Vector3 | null = null;
    const _scratchVec = new THREE.Vector3();

    let tracerMesh: THREE.InstancedMesh | null = null;
    const tracerData: { angle0: number; radius: number; phase: number; speed: number; zLen: number; twist: number }[] = [];
    const _dummy = new THREE.Object3D();

    interface KinematicHandle {
      joint: KinematicJointSpec;
      pivotGroup: THREE.Group;
      orbitGroup: THREE.Group | null;
      basePos: THREE.Vector3;
      axisVec: THREE.Vector3;
    }
    const kinematicHandles: KinematicHandle[] = [];
    let kinematicPhaseRad = 0;
    let kinematicsActive = false;

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let continuousStream = false;
    let lastTime = performance.now();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function updateStreamlineTracers(dt: number) {
      if (!tracerMesh || tracerData.length === 0) return;
      for (let i = 0; i < tracerData.length; i++) {
        const t = tracerData[i];
        t.phase = (t.phase + dt * t.speed) % 1;
        const u = t.phase;
        const z = -t.zLen / 2 + u * t.zLen;
        const theta = t.angle0 + t.twist * (u * u * 0.7 + u * 0.3);
        _dummy.position.set(Math.cos(theta) * t.radius, Math.sin(theta) * t.radius, z);
        const s = 0.75 + Math.sin(u * Math.PI) * 0.45;
        _dummy.scale.setScalar(s);
        _dummy.updateMatrix();
        tracerMesh.setMatrixAt(i, _dummy.matrix);
      }
      tracerMesh.instanceMatrix.needsUpdate = true;
    }

    function stepFrame() {
      const now = performance.now();
      const dt = Math.min(0.08, (now - lastTime) / 1000);
      lastTime = now;

      let keepGoing = continuousStream || (kinematicsActive && kinematicHandles.length > 0);

      if (targetCamPos || targetOrbitCenter) {
        const alpha = isSoftwareGl ? 1 : 1 - Math.exp(-8 * dt);
        const snapEps = Math.max(0.02, currentFitRadius * 0.004);
        if (targetCamPos) {
          camera.position.lerp(targetCamPos, alpha);
          if (camera.position.distanceTo(targetCamPos) < snapEps) {
            camera.position.copy(targetCamPos);
            targetCamPos = null;
          } else {
            keepGoing = true;
          }
        }
        if (targetOrbitCenter) {
          controls.target.lerp(targetOrbitCenter, alpha);
          if (controls.target.distanceTo(targetOrbitCenter) < snapEps) {
            controls.target.copy(targetOrbitCenter);
            targetOrbitCenter = null;
          } else {
            keepGoing = true;
          }
        }
      }

      if (continuousStream) {
        updateStreamlineTracers(dt);
      }

      if (kinematicsActive && kinematicHandles.length > 0) {
        kinematicPhaseRad += dt * 1.45;
        for (let i = 0; i < kinematicHandles.length; i++) {
          const h = kinematicHandles[i];
          const j = h.joint;
          if (j.kind === 'REVOLUTE') {
            const spinAngle = kinematicPhaseRad * (j.omegaRatio ?? 1);
            h.pivotGroup.setRotationFromAxisAngle(h.axisVec, spinAngle);
            if (h.orbitGroup && typeof j.orbitOmegaRatio === 'number') {
              h.orbitGroup.setRotationFromAxisAngle(
                h.axisVec,
                kinematicPhaseRad * j.orbitOmegaRatio,
              );
            }
          } else if (j.kind === 'PRISMATIC') {
            const stroke = (j.strokeMm ?? 18) * 0.1;
            const travel = (0.5 - 0.5 * Math.cos(kinematicPhaseRad * 1.35)) * stroke;
            h.pivotGroup.position.set(
              h.basePos.x + h.axisVec.x * travel,
              h.basePos.y + h.axisVec.y * travel,
              h.basePos.z + h.axisVec.z * travel,
            );
          }
        }
      }

      controls.update();
      renderer.render(scene, camera);

      const done = () => {
        renderBusy = false;
        if (keepGoing || renderDirty) {
          renderDirty = false;
          requestRender();
        }
      };

      if (isSoftwareGl) afterDraw(done);
      else done();
    }

    function requestRender() {
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(stepFrame);
    }

    controls.addEventListener('start', () => {
      targetCamPos = null;
      targetOrbitCenter = null;
    });
    controls.addEventListener('change', () => {
      requestRender();
    });

    function rebuildModel() {
      const p = propsRef.current;
      disposeGroup(partGroup);
      disposeGroup(datumGroup);
      disposeGroup(streamlineGroup);
      disposeGroup(hotspotGroup);
      disposeGroup(faceOverlayGroup);
      tracerMesh = null;
      tracerData.length = 0;
      kinematicHandles.length = 0;

      const f = getFeatureMap(p.spec, p.envelope);
      const S = 0.1;
      const rFlange = (f.flange_od / 2) * S;
      const rShroudO = (f.shroud_od / 2) * S;
      const rShroudI = (f.shroud_id / 2) * S;
      const rHubO = (f.hub_od / 2) * S;
      const rHubI = (f.hub_bore / 2) * S;
      const L = f.axial_length * S;
      const flangeT = Math.max(0.5, L * 0.22);
      const boltPcdR = (rFlange + rShroudO) / 2;
      const vaneCount = Math.max(4, Math.round(f.vane_count));
      const boltCount = Math.max(4, Math.round(f.bolt_count));
      const clockingRad = (p.spec.reconstructionClockingOffsetDeg * Math.PI) / 180;

      if (p.sectionCutPercent > 0) {
        const axis = p.sectionAxis ?? 'X';
        const spanHalf = axis === 'Z' ? Math.max(L * 0.52, rFlange) : Math.max(rFlange, L * 0.45);
        const cutPos = THREE.MathUtils.lerp(spanHalf + 0.4, -spanHalf * 0.65, p.sectionCutPercent / 100);
        if (axis === 'Y') {
          clipPlane.set(new THREE.Vector3(0, -1, 0), cutPos);
        } else if (axis === 'Z') {
          clipPlane.set(new THREE.Vector3(0, 0, -1), cutPos);
        } else {
          clipPlane.set(new THREE.Vector3(-1, 0, 0), cutPos);
        }
      } else {
        clipPlane.set(new THREE.Vector3(-1, 0, 0), 100);
      }
      const activePlanes = p.sectionCutPercent > 0 ? [clipPlane] : [];

      const alloyColor =
        p.spec.partFamily === 'coaxial_injector'
          ? '#C88D6B'
          : p.spec.partFamily === 'precision_lathe_spool'
            ? '#C4CDD8'
            : p.spec.partFamily === 'cryogenic_flange'
              ? '#9CAAB8'
              : '#8E99A8';

      const isWire = p.displayMode === 'WIREFRAME';
      const isSemantic = p.displayMode === 'SEMANTIC';
      const useVertexField = p.fieldMode !== 'ALLOY';

      const makeMetalMat = (
        hex: string,
        roughness: number,
        metalness: number,
        opacity: number,
        partTag: string,
      ) => {
        const isPicked = p.selectedPartTag === partTag;
        return new THREE.MeshPhysicalMaterial({
          color: useVertexField ? '#B8C4D4' : hex,
          vertexColors: useVertexField,
          emissive: isPicked ? new THREE.Color('#0E7490') : new THREE.Color('#000000'),
          emissiveIntensity: isPicked ? 0.55 : 0,
          roughness: useVertexField ? 0.78 : roughness,
          metalness: useVertexField ? 0.04 : metalness,
          envMapIntensity: useVertexField ? 0.18 : 1.0,
          bumpMap: useVertexField ? null : metalBumpTex,
          bumpScale: 0.015,
          wireframe: isWire,
          transparent: opacity < 1,
          opacity,
          side: p.sectionCutPercent > 0 ? THREE.DoubleSide : THREE.FrontSide,
          clippingPlanes: activePlanes,
          clipShadows: true,
        });
      };

      const solidOpacity =
        p.domainMode === 'FLUID_CAVITY'
          ? 0.14
          : p.domainMode === 'HYBRID_CUTAWAY'
            ? 0.42
            : 1.0;

      const fieldOpts = {
        rMin: rHubI,
        rMax: rFlange,
        zMin: -L / 2,
        zMax: L / 2,
        buildAxis: p.buildAxis,
      };

      const registerSolidMesh = (
        geo: THREE.BufferGeometry,
        mat: THREE.Material,
        pickInfo: PickedPartInfo,
        rotZ = 0,
      ) => {
        if (useVertexField) {
          applyFieldVertexColors(geo, p.fieldMode, { ...fieldOpts, rotationZ: rotZ });
        }
        const mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.z = rotZ;
        mesh.castShadow = !isSoftwareGl && solidOpacity === 1;
        mesh.receiveShadow = !isSoftwareGl;
        mesh.userData = { pickable: true, ...pickInfo };
        return mesh;
      };

      const shroudMat = makeMetalMat(
        isSemantic ? '#64748B' : alloyColor,
        0.34,
        0.86,
        solidOpacity,
        'shroud_outer_wall',
      );
      const flangeMat = makeMetalMat(
        isSemantic ? '#F59E0B' : alloyColor,
        0.18,
        0.92,
        solidOpacity,
        'inlet_flange_face',
      );
      const hubMat = makeMetalMat(
        isSemantic ? '#94A3B8' : '#738091',
        0.48,
        0.78,
        solidOpacity,
        'hub_outer_wall',
      );
      const vaneMat = makeMetalMat(
        isSemantic ? '#10B981' : '#B4C2D4',
        0.22,
        0.88,
        p.domainMode === 'FLUID_CAVITY' ? 0.22 : solidOpacity,
        'vane_pressure_side',
      );

      const assembly = new THREE.Group();
      let rawWorldCenterOffsetMm = 0;
      const isZUpBuildPlate =
        p.spec.partFamily === 'custom_program' &&
        (p.spec.cadProgram?.base.kind === 'extrude' || Boolean(p.spec.replicadScript));

      const liveDiffReady = Boolean(
        p.diffMode && p.diffState?.status === 'READY' && p.diffState.audit,
      );

      const liveAssemblyComponents =
        !liveDiffReady &&
        p.assemblyMode &&
        p.assemblyState?.status === 'READY' &&
        p.assemblyState.components.length > 0
          ? p.assemblyState.components
          : null;

      const liveOcctSolid =
        p.occtState?.status === 'READY' && p.occtState.solidMesh && p.occtState.solidMesh.triangles.length > 0
          ? p.occtState.solidMesh
          : null;

      if (liveDiffReady && p.diffState) {
        // Render genuine OpenCASCADE 8.0 3D Boolean Revision Diff (Rev A vs Rev B)
        const addDiffLayer = (
          meshData: OcctTessellatedMesh | null,
          colorHex: string,
          edgeHex: string,
          opacity: number,
          emissiveHex: string,
          emissiveIntensity: number,
          tag: string,
          label: string,
        ) => {
          if (!meshData || meshData.triangles.length === 0) return;
          const scaledVerts = new Float32Array(meshData.vertices.length);
          for (let i = 0; i < meshData.vertices.length; i++) {
            scaledVerts[i] = meshData.vertices[i] * S;
          }
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(scaledVerts, 3));
          geo.setAttribute(
            'normal',
            new THREE.BufferAttribute(new Float32Array(meshData.normals), 3),
          );
          geo.setIndex(meshData.triangles);

          const mat = new THREE.MeshPhysicalMaterial({
            color: colorHex,
            emissive: new THREE.Color(emissiveHex),
            emissiveIntensity,
            roughness: 0.34,
            metalness: opacity > 0.7 ? 0.35 : 0.15,
            transparent: opacity < 1,
            opacity,
            depthWrite: opacity > 0.65,
            side: THREE.DoubleSide,
            clippingPlanes: activePlanes,
          });
          const m = new THREE.Mesh(geo, mat);
          m.userData = {
            pickable: true,
            partTag: tag,
            featureKey: p.spec.features[0]?.key ?? 'flange_od',
            label,
          };
          assembly.add(m);

          if (meshData.edgeLines.length > 0) {
            const scaledEdges = new Float32Array(meshData.edgeLines.length);
            for (let i = 0; i < meshData.edgeLines.length; i++) {
              scaledEdges[i] = meshData.edgeLines[i] * S;
            }
            const edgeGeo = new THREE.BufferGeometry();
            edgeGeo.setAttribute('position', new THREE.BufferAttribute(scaledEdges, 3));
            const edgeMat = new THREE.LineBasicMaterial({
              color: edgeHex,
              transparent: true,
              opacity: opacity > 0.65 ? 0.72 : 0.32,
              clippingPlanes: activePlanes,
            });
            assembly.add(new THREE.LineSegments(edgeGeo, edgeMat));
          }
        };

        addDiffLayer(
          p.diffState.unchangedMesh,
          '#64748B',
          '#334155',
          0.32,
          '#000000',
          0,
          'diff_unchanged',
          'Unchanged Core (Rev A ∩ Rev B)',
        );
        addDiffLayer(
          p.diffState.addedMesh,
          '#10B981',
          '#064E3B',
          0.95,
          '#059669',
          0.32,
          'diff_added',
          'Added Material (Rev B \\ Rev A)',
        );
        addDiffLayer(
          p.diffState.removedMesh,
          '#F43F5E',
          '#FDA4AF',
          0.88,
          '#BE123C',
          0.35,
          'diff_removed',
          'Removed Material (Rev A \\ Rev B)',
        );

        partGroup.add(assembly);
      } else if (liveAssemblyComponents) {
        // Render genuine OpenCASCADE 8.0 Multi-Body Assembly with live exploded view & clash tinting
        const explodeFrac = Math.max(0, Math.min(1, (p.explodePercent ?? 0) / 100));
        const hasClash = p.assemblyState?.audit?.clashStatus === 'INTERFERENCE_DETECTED';

        for (const comp of liveAssemblyComponents) {
          if (!comp.mesh || comp.mesh.triangles.length === 0) continue;
          const compGroup = new THREE.Group();
          const scaledVerts = new Float32Array(comp.mesh.vertices.length);
          for (let i = 0; i < comp.mesh.vertices.length; i++) {
            scaledVerts[i] = comp.mesh.vertices[i] * S;
          }
          const compGeo = new THREE.BufferGeometry();
          compGeo.setAttribute('position', new THREE.BufferAttribute(scaledVerts, 3));
          compGeo.setAttribute(
            'normal',
            new THREE.BufferAttribute(new Float32Array(comp.mesh.normals), 3),
          );
          compGeo.setIndex(comp.mesh.triangles);
          if (useVertexField && comp.role === 'PRIMARY') {
            applyFieldVertexColors(compGeo, p.fieldMode, { ...fieldOpts, rotationZ: 0 });
          }

          const tintHex =
            hasClash && comp.role === 'MATING_FLANGE'
              ? '#F43F5E'
              : isSemantic
                ? comp.role === 'PRIMARY'
                  ? '#38BDF8'
                  : comp.role === 'MATING_FLANGE'
                    ? '#818CF8'
                    : comp.role === 'GASKET'
                      ? '#F59E0B'
                      : '#10B981'
                : comp.colorHex;

          const compMat = new THREE.MeshPhysicalMaterial({
            color: useVertexField && comp.role === 'PRIMARY' ? '#B8C4D4' : tintHex,
            vertexColors: useVertexField && comp.role === 'PRIMARY',
            emissive:
              hasClash && comp.role === 'MATING_FLANGE'
                ? new THREE.Color('#9F1239')
                : new THREE.Color('#000000'),
            emissiveIntensity: hasClash && comp.role === 'MATING_FLANGE' ? 0.35 : 0,
            roughness: comp.role === 'GASKET' ? 0.32 : comp.role === 'FASTENERS' ? 0.22 : 0.28,
            metalness: comp.role === 'GASKET' ? 0.72 : 0.88,
            wireframe: isWire,
            transparent: solidOpacity < 1,
            opacity: solidOpacity,
            side: THREE.DoubleSide,
            clippingPlanes: activePlanes,
            clipShadows: true,
          });

          const compMesh = new THREE.Mesh(compGeo, compMat);
          compMesh.castShadow = !isSoftwareGl && solidOpacity === 1;
          compMesh.receiveShadow = !isSoftwareGl;
          compMesh.userData = {
            pickable: true,
            isUnifiedOcct: comp.role === 'PRIMARY',
            partTag: comp.role.toLowerCase(),
            featureKey: comp.role === 'FASTENERS' ? 'bolt_count' : 'flange_od',
            label: `${comp.name} (${comp.qty}× · ${comp.material})`,
          };
          compGroup.add(compMesh);

          if (
            (p.displayMode === 'TECHNICAL' || p.displayMode === 'SHADED') &&
            comp.mesh.edgeLines.length > 0
          ) {
            const scaledEdges = new Float32Array(comp.mesh.edgeLines.length);
            for (let i = 0; i < comp.mesh.edgeLines.length; i++) {
              scaledEdges[i] = comp.mesh.edgeLines[i] * S;
            }
            const edgeGeo = new THREE.BufferGeometry();
            edgeGeo.setAttribute('position', new THREE.BufferAttribute(scaledEdges, 3));
            const edgeMat = new THREE.LineBasicMaterial({
              color:
                hasClash && comp.role === 'MATING_FLANGE'
                  ? '#FDA4AF'
                  : p.displayMode === 'TECHNICAL'
                    ? '#38BDF8'
                    : '#0F172A',
              transparent: true,
              opacity: p.displayMode === 'TECHNICAL' ? 0.88 : 0.45,
              clippingPlanes: activePlanes,
            });
            compGroup.add(new THREE.LineSegments(edgeGeo, edgeMat));
          }

          compGroup.position.set(
            comp.explodeOffsetMm[0] * explodeFrac * S,
            comp.explodeOffsetMm[1] * explodeFrac * S,
            comp.explodeOffsetMm[2] * explodeFrac * S,
          );
          assembly.add(compGroup);
        }

        partGroup.add(assembly);
      } else if (liveOcctSolid) {
        const hasTpmsOverlay = Boolean(p.tpmsLattice && p.tpmsLattice.metrics.triangleCount > 0);
        const namedBodies =
          p.occtState?.bodyMeshes &&
          p.occtState.bodyMeshes.length > 1 &&
          p.domainMode === 'SOLID' &&
          !hasTpmsOverlay
            ? p.occtState.bodyMeshes
            : null;

        if (namedBodies) {
          const joints = p.spec.kinematicJoints ?? [];
          for (let bIdx = 0; bIdx < namedBodies.length; bIdx++) {
            const body = namedBodies[bIdx];
            if (!body.mesh || body.mesh.triangles.length === 0) continue;

            const scaledVerts = new Float32Array(body.mesh.vertices.length);
            for (let i = 0; i < body.mesh.vertices.length; i++) {
              scaledVerts[i] = body.mesh.vertices[i] * S;
            }
            const bodyGeo = new THREE.BufferGeometry();
            bodyGeo.setAttribute('position', new THREE.BufferAttribute(scaledVerts, 3));
            bodyGeo.setAttribute(
              'normal',
              new THREE.BufferAttribute(new Float32Array(body.mesh.normals), 3),
            );
            bodyGeo.setIndex(body.mesh.triangles);
            if (useVertexField) {
              applyFieldVertexColors(bodyGeo, p.fieldMode, { ...fieldOpts, rotationZ: 0 });
            }

            const bodyMat = makeMetalMat(
              isSemantic ? body.colorHex : body.colorHex,
              bIdx % 2 === 0 ? 0.24 : 0.3,
              0.88,
              solidOpacity,
              `body_${bIdx}`,
            );
            bodyMat.side = THREE.DoubleSide;
            const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
            bodyMesh.castShadow = !isSoftwareGl && solidOpacity === 1;
            bodyMesh.receiveShadow = !isSoftwareGl;
            bodyMesh.userData = {
              pickable: true,
              partTag: `body_${bIdx}`,
              featureKey: p.spec.features[0]?.key ?? 'outer_dia_mm',
              label: `${body.name} (OCCT 8.0 Multi-Body)`,
            };

            const bodyContent = new THREE.Group();
            bodyContent.add(bodyMesh);

            if (
              (p.displayMode === 'TECHNICAL' || p.displayMode === 'SHADED') &&
              body.mesh.edgeLines.length > 0
            ) {
              const scaledEdges = new Float32Array(body.mesh.edgeLines.length);
              for (let i = 0; i < body.mesh.edgeLines.length; i++) {
                scaledEdges[i] = body.mesh.edgeLines[i] * S;
              }
              const edgeGeo = new THREE.BufferGeometry();
              edgeGeo.setAttribute('position', new THREE.BufferAttribute(scaledEdges, 3));
              const edgeMat = new THREE.LineBasicMaterial({
                color: p.displayMode === 'TECHNICAL' ? '#38BDF8' : '#0F172A',
                transparent: true,
                opacity: p.displayMode === 'TECHNICAL' ? 0.88 : 0.44,
                clippingPlanes: activePlanes,
              });
              bodyContent.add(new THREE.LineSegments(edgeGeo, edgeMat));
            }

            const matchedJoint = joints.find(
              (j) =>
                j.bodyName.toLowerCase() === body.name.toLowerCase() ||
                body.name.toLowerCase().includes(j.bodyName.toLowerCase()) ||
                j.bodyName.toLowerCase().includes(body.name.toLowerCase()),
            );

            if (matchedJoint) {
              const px = matchedJoint.pivotMm[0] * S;
              const py = matchedJoint.pivotMm[1] * S;
              const pz = matchedJoint.pivotMm[2] * S;
              const axisVec = new THREE.Vector3(
                matchedJoint.axis[0],
                matchedJoint.axis[1],
                matchedJoint.axis[2],
              ).normalize();

              const pivotGroup = new THREE.Group();
              bodyContent.position.set(-px, -py, -pz);
              pivotGroup.add(bodyContent);

              if (matchedJoint.kind === 'REVOLUTE' && matchedJoint.orbitPivotMm) {
                const ox = matchedJoint.orbitPivotMm[0] * S;
                const oy = matchedJoint.orbitPivotMm[1] * S;
                const oz = matchedJoint.orbitPivotMm[2] * S;
                const orbitGroup = new THREE.Group();
                orbitGroup.position.set(ox, oy, oz);
                pivotGroup.position.set(px - ox, py - oy, pz - oz);
                orbitGroup.add(pivotGroup);
                assembly.add(orbitGroup);
                kinematicHandles.push({
                  joint: matchedJoint,
                  pivotGroup,
                  orbitGroup,
                  basePos: pivotGroup.position.clone(),
                  axisVec,
                });
              } else {
                pivotGroup.position.set(px, py, pz);
                assembly.add(pivotGroup);
                kinematicHandles.push({
                  joint: matchedJoint,
                  pivotGroup,
                  orbitGroup: null,
                  basePos: pivotGroup.position.clone(),
                  axisVec,
                });
              }
            } else {
              assembly.add(bodyContent);
            }
          }
        } else {
          // Render genuine OpenCASCADE 8.0 B-Rep Tessellation (exact Boolean solid!)
          const scaledVerts = new Float32Array(liveOcctSolid.vertices.length);
          for (let i = 0; i < liveOcctSolid.vertices.length; i++) {
            scaledVerts[i] = liveOcctSolid.vertices[i] * S;
          }
          const occtGeo = new THREE.BufferGeometry();
          occtGeo.setAttribute('position', new THREE.BufferAttribute(scaledVerts, 3));
          occtGeo.setAttribute(
            'normal',
            new THREE.BufferAttribute(new Float32Array(liveOcctSolid.normals), 3),
          );
          occtGeo.setIndex(liveOcctSolid.triangles);
          if (useVertexField) {
            applyFieldVertexColors(occtGeo, p.fieldMode, { ...fieldOpts, rotationZ: 0 });
          }
          const occtMat = makeMetalMat(
            isSemantic ? '#38BDF8' : alloyColor,
            0.26,
            0.88,
            hasTpmsOverlay ? Math.min(solidOpacity, 0.34) : solidOpacity,
            'shroud_outer_wall',
          );
          if (hasTpmsOverlay) {
            occtMat.transparent = true;
            occtMat.depthWrite = false;
          }
          occtMat.side = THREE.DoubleSide;
          const occtMesh = new THREE.Mesh(occtGeo, occtMat);
          occtMesh.castShadow = !isSoftwareGl && solidOpacity === 1 && !hasTpmsOverlay;
          occtMesh.receiveShadow = !isSoftwareGl;
          occtMesh.userData = { pickable: true, isUnifiedOcct: true };
          assembly.add(occtMesh);

          // Exact OpenCASCADE Analytical B-Rep Edge Curves (from BRepMesh edge discretization!)
          if (
            (p.displayMode === 'TECHNICAL' || p.displayMode === 'SHADED') &&
            liveOcctSolid.edgeLines.length > 0
          ) {
            const scaledEdges = new Float32Array(liveOcctSolid.edgeLines.length);
            for (let i = 0; i < liveOcctSolid.edgeLines.length; i++) {
              scaledEdges[i] = liveOcctSolid.edgeLines[i] * S;
            }
            const edgeGeo = new THREE.BufferGeometry();
            edgeGeo.setAttribute('position', new THREE.BufferAttribute(scaledEdges, 3));
            const edgeMat = new THREE.LineBasicMaterial({
              color: p.displayMode === 'TECHNICAL' ? '#38BDF8' : hasTpmsOverlay ? '#38BDF8' : '#1E293B',
              transparent: true,
              opacity: p.displayMode === 'TECHNICAL' ? 0.88 : hasTpmsOverlay ? 0.52 : 0.42,
              clippingPlanes: activePlanes,
            });
            assembly.add(new THREE.LineSegments(edgeGeo, edgeMat));
          }
        }

        // Hybrid B-Rep + Implicit SDF TPMS Gyroid / Diamond / Primitive Lattice Infill
        if (hasTpmsOverlay && p.tpmsLattice) {
          const rawV = p.tpmsLattice.vertices;
          const scaledTpms = new Float32Array(rawV.length);
          for (let i = 0; i < rawV.length; i++) {
            scaledTpms[i] = rawV[i] * S;
          }
          const tpmsGeo = new THREE.BufferGeometry();
          tpmsGeo.setAttribute('position', new THREE.BufferAttribute(scaledTpms, 3));
          tpmsGeo.setAttribute(
            'normal',
            new THREE.BufferAttribute(new Float32Array(p.tpmsLattice.normals), 3),
          );
          const tpmsMat = new THREE.MeshPhysicalMaterial({
            color: '#F59E0B',
            emissive: new THREE.Color('#78350F'),
            emissiveIntensity: 0.22,
            roughness: 0.3,
            metalness: 0.72,
            side: THREE.DoubleSide,
            clippingPlanes: activePlanes,
          });
          const tpmsMesh = new THREE.Mesh(tpmsGeo, tpmsMat);
          tpmsMesh.userData = {
            pickable: false,
            partTag: 'tpms_gyroid_infill',
          };
          assembly.add(tpmsMesh);
        }

        // Center EVERY custom OCCT B-Rep solid at origin; rotate Z-up extrusions & Replicad build-plate assemblies upright into Three.js Y-up
        if (p.spec.partFamily === 'custom_program') {
          if (isZUpBuildPlate) {
            assembly.rotation.x = -Math.PI / 2;
          }
          assembly.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(assembly);
          if (!box.isEmpty()) {
            const center = box.getCenter(new THREE.Vector3());
            rawWorldCenterOffsetMm = Math.hypot(center.x, center.y, center.z) / S;
            assembly.position.set(-center.x, -center.y, -center.z);
          }
        }

        partGroup.add(assembly);
      } else if (p.spec.partFamily === 'precision_lathe_spool') {
        // Precision CNC Lathe Spool fallback silhouette while OpenCASCADE 8.0 compiles (~1s)
        const z0 = -L / 2;
        const z1 = L / 2;
        const sLen = L / 7.6;
        const zFlL = z0 + 0.8 * sLen;
        const zFlR = z1 - 1.9 * sLen;
        const zTipStart = z1 - 0.7 * sLen;
        const rJ = rHubO;
        const rTip = Math.max(rHubI + 0.12, rJ * 0.8);
        const rBar = rShroudI;
        const rimW = Math.max(0.18, f.vane_thickness * S);
        const zWebL1 = zFlL + rimW;
        const zWebR1 = zFlR - rimW;
        const webSpan = Math.max(0.8, (zWebR1 - zWebL1) * 0.28);

        const lathePts: THREE.Vector2[] = [
          new THREE.Vector2(rHubI, z0),
          new THREE.Vector2(rJ - 0.1, z0),
          new THREE.Vector2(rJ, z0 + 0.1),
          new THREE.Vector2(rJ, zFlL),
          new THREE.Vector2(rFlange, zFlL),
          new THREE.Vector2(rFlange, zWebL1),
        ];
        for (let k = 1; k <= 10; k++) {
          const t = k / 10;
          const z = zWebL1 + t * webSpan;
          const r = rBar + (rFlange - rBar) * Math.pow(1 - t, 1.85);
          lathePts.push(new THREE.Vector2(r, z));
        }
        lathePts.push(new THREE.Vector2(rBar, zWebR1 - webSpan));
        for (let k = 1; k <= 10; k++) {
          const t = k / 10;
          const z = zWebR1 - webSpan + t * webSpan;
          const r = rBar + (rFlange - rBar) * Math.pow(t, 1.85);
          lathePts.push(new THREE.Vector2(r, z));
        }
        lathePts.push(
          new THREE.Vector2(rFlange, zFlR),
          new THREE.Vector2(rJ, zFlR),
          new THREE.Vector2(rJ, zTipStart),
          new THREE.Vector2(rTip, zTipStart),
          new THREE.Vector2(rTip, z1 - 0.1),
          new THREE.Vector2(rTip - 0.1, z1),
          new THREE.Vector2(rHubI, z1),
        );

        const spoolGeo = new THREE.LatheGeometry(lathePts, 48);
        spoolGeo.rotateX(Math.PI / 2);
        assembly.add(
          registerSolidMesh(spoolGeo, shroudMat, {
            partTag: 'shroud_outer_wall',
            featureKey: 'flange_od',
            label: 'Precision CNC Lathe Spool (Preview)',
          }),
        );
        partGroup.add(assembly);
      } else if (p.spec.partFamily === 'custom_program') {
        // Never draw legacy vault swirler geometry while a custom uploaded/synthesized part compiles in OCCT 8.0
        const boxW = Math.max(2.0, rFlange * 2);
        const boxH = Math.max(2.0, rShroudO * 2);
        const boxD = Math.max(1.2, L);
        const wireBox = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.BoxGeometry(boxW, boxH, boxD)),
          new THREE.LineBasicMaterial({
            color: '#38BDF8',
            transparent: true,
            opacity: 0.45,
          }),
        );
        assembly.add(wireBox);
        partGroup.add(assembly);
      } else {
        assembly.rotation.z = clockingRad;

      // 1. Mounting Flange with bolt circle (shared across families, tailored thickness)
      const flangeShape = new THREE.Shape();
      flangeShape.absarc(0, 0, rFlange, 0, Math.PI * 2, false);
      const centerHole = new THREE.Path();
      centerHole.absarc(0, 0, rShroudI, 0, Math.PI * 2, true);
      flangeShape.holes.push(centerHole);

      for (let i = 0; i < boltCount; i++) {
        const a = (i / boltCount) * Math.PI * 2 + Math.PI / boltCount;
        const bx = Math.cos(a) * boltPcdR;
        const by = Math.sin(a) * boltPcdR;
        const bh = new THREE.Path();
        bh.absarc(bx, by, 0.34, 0, Math.PI * 2, true);
        flangeShape.holes.push(bh);
      }

      const flangeGeo = new THREE.ExtrudeGeometry(flangeShape, {
        depth: flangeT,
        bevelEnabled: true,
        bevelThickness: 0.06,
        bevelSize: 0.06,
        bevelSegments: 2,
        curveSegments: 36,
      });
      flangeGeo.translate(0, 0, -L / 2);
      assembly.add(
        registerSolidMesh(flangeGeo, flangeMat, {
          partTag: 'inlet_flange_face',
          featureKey: 'flange_od',
          label: 'Mounting Flange (Datum A)',
        }),
      );

      // 2. Family-specific Outer Shroud, Hub & Internal Flow Features
      let shroudGeoForEdges: THREE.BufferGeometry;

      if (p.spec.partFamily === 'coaxial_injector') {
        // Coaxial Rocket Injector: converging outer CH4 sleeve + recessed tapered LOX post + tangential fuel struts
        const sleevePts = [
          new THREE.Vector2(rShroudI, -L / 2),
          new THREE.Vector2(rShroudO, -L / 2),
          new THREE.Vector2(rShroudO, L / 2 - 0.65),
          new THREE.Vector2(rShroudO - 0.35, L / 2),
          new THREE.Vector2(rShroudI - 0.14, L / 2),
          new THREE.Vector2(rShroudI, L / 2 - 0.55),
          new THREE.Vector2(rShroudI, -L / 2),
        ];
        const sleeveGeo = new THREE.LatheGeometry(sleevePts, 48);
        sleeveGeo.rotateX(Math.PI / 2);
        shroudGeoForEdges = sleeveGeo;
        assembly.add(
          registerSolidMesh(sleeveGeo, shroudMat, {
            partTag: 'shroud_outer_wall',
            featureKey: 'shroud_od',
            label: 'CH4 Outer Annular Sleeve',
          }),
        );

        // Recessed tapered LOX post (recessed by 0.45 units inside exit face)
        const loxPts = [
          new THREE.Vector2(rHubI, -L / 2),
          new THREE.Vector2(rHubO, -L / 2),
          new THREE.Vector2(rHubO, L / 2 - 1.05),
          new THREE.Vector2(rHubI + (rHubO - rHubI) * 0.35, L / 2 - 0.45),
          new THREE.Vector2(rHubI, L / 2 - 0.45),
          new THREE.Vector2(rHubI, -L / 2),
        ];
        const loxGeo = new THREE.LatheGeometry(loxPts, 40);
        loxGeo.rotateX(Math.PI / 2);
        assembly.add(
          registerSolidMesh(loxGeo, hubMat, {
            partTag: 'hub_outer_wall',
            featureKey: 'hub_od',
            label: 'Recessed Tapered LOX Post',
          }),
        );

        // Tangential CH4 Swirl Struts & Impingement Ring
        const strutLen = rShroudI - rHubO + 0.12;
        const strutT = Math.max(0.14, f.vane_thickness * S);
        const tiltRad = ((f.vane_exit_angle * Math.PI) / 180) * 0.45;
        for (let i = 0; i < vaneCount; i++) {
          const a = (i / vaneCount) * Math.PI * 2;
          const strutGeo = new THREE.BoxGeometry(strutLen, strutT, L * 0.42);
          strutGeo.rotateX(tiltRad);
          strutGeo.translate((rHubO + rShroudI) / 2, 0, -L * 0.08);
          assembly.add(
            registerSolidMesh(
              strutGeo,
              vaneMat,
              {
                partTag: 'vane_pressure_side',
                featureKey: 'vane_exit_angle',
                label: 'Tangential CH4 Fuel Struts',
              },
              a,
            ),
          );
        }
      } else if (p.spec.partFamily === 'cryogenic_flange') {
        // Cryogenic Flange: Stepped cryo barrel + metallic C-seal ring on Datum A + enclosed radial cooling gallery ribs
        const cryoOuterPts = [
          new THREE.Vector2(rShroudI, -L / 2),
          new THREE.Vector2(rShroudO + 0.25, -L / 2),
          new THREE.Vector2(rShroudO + 0.25, -L / 2 + flangeT * 1.45),
          new THREE.Vector2(rShroudO, -L / 2 + flangeT * 1.65),
          new THREE.Vector2(rShroudO, L / 2 - 0.15),
          new THREE.Vector2(rShroudO - 0.12, L / 2),
          new THREE.Vector2(rShroudI, L / 2),
          new THREE.Vector2(rShroudI, -L / 2),
        ];
        const cryoOuterGeo = new THREE.LatheGeometry(cryoOuterPts, 48);
        cryoOuterGeo.rotateX(Math.PI / 2);
        shroudGeoForEdges = cryoOuterGeo;
        assembly.add(
          registerSolidMesh(cryoOuterGeo, shroudMat, {
            partTag: 'shroud_outer_wall',
            featureKey: 'shroud_od',
            label: 'Stepped Cryogenic Shroud',
          }),
        );

        // Stepped inner cryo liner
        const linerPts = [
          new THREE.Vector2(rHubI, -L / 2),
          new THREE.Vector2(rHubO, -L / 2),
          new THREE.Vector2(rHubO, L / 2 - 0.2),
          new THREE.Vector2(rHubO - 0.15, L / 2),
          new THREE.Vector2(rHubI, L / 2),
          new THREE.Vector2(rHubI, -L / 2),
        ];
        const linerGeo = new THREE.LatheGeometry(linerPts, 40);
        linerGeo.rotateX(Math.PI / 2);
        assembly.add(
          registerSolidMesh(linerGeo, hubMat, {
            partTag: 'hub_outer_wall',
            featureKey: 'hub_od',
            label: 'Cryogenic Thermal Liner',
          }),
        );

        // Raised metallic C-seal retention bead on Datum A face (Z = -L/2)
        const sealR = (rShroudO + boltPcdR) * 0.48;
        const sealGeo = new THREE.TorusGeometry(sealR, 0.14, 12, 48);
        sealGeo.translate(0, 0, -L / 2 - 0.08);
        const sealMat = makeMetalMat('#F59E0B', 0.2, 0.9, solidOpacity, 'inlet_flange_face');
        assembly.add(
          registerSolidMesh(sealGeo, sealMat, {
            partTag: 'inlet_flange_face',
            featureKey: 'flange_od',
            label: 'Metallic C-Seal Groove (Datum A)',
          }),
        );

        // Radial Cryogenic Cooling Gallery Ribs
        const ribLen = rShroudI - rHubO + 0.12;
        const ribT = Math.max(0.16, f.vane_thickness * S);
        for (let i = 0; i < vaneCount; i++) {
          const a = (i / vaneCount) * Math.PI * 2;
          const ribGeo = new THREE.BoxGeometry(ribLen, ribT, L * 0.72);
          ribGeo.translate((rHubO + rShroudI) / 2, 0, 0.06);
          assembly.add(
            registerSolidMesh(
              ribGeo,
              vaneMat,
              {
                partTag: 'vane_pressure_side',
                featureKey: 'vane_thickness',
                label: 'Radial Cooling Gallery Ribs',
              },
              a,
            ),
          );
        }
      } else {
        // Axial Swirler (Inconel 718): Shroud + aerodynamic nose hub + NACA-cambered twisted helical swirl vanes
        const shroudPts = [
          new THREE.Vector2(rShroudI, -L / 2),
          new THREE.Vector2(rShroudO, -L / 2),
          new THREE.Vector2(rShroudO, L / 2 - 0.14),
          new THREE.Vector2(rShroudO - 0.12, L / 2),
          new THREE.Vector2(rShroudI + 0.08, L / 2),
          new THREE.Vector2(rShroudI, L / 2 - 0.08),
          new THREE.Vector2(rShroudI, -L / 2),
        ];
        const shroudGeo = new THREE.LatheGeometry(shroudPts, 48);
        shroudGeo.rotateX(Math.PI / 2);
        shroudGeoForEdges = shroudGeo;
        assembly.add(
          registerSolidMesh(shroudGeo, shroudMat, {
            partTag: 'shroud_outer_wall',
            featureKey: 'shroud_od',
            label: 'Outer Shroud Barrel',
          }),
        );

        const hubPts = [
          new THREE.Vector2(rHubI, -L / 2),
          new THREE.Vector2(rHubO, -L / 2),
          new THREE.Vector2(rHubO, L / 2 - 0.35),
          new THREE.Vector2((rHubO + rHubI) * 0.54, L / 2 + 0.25),
          new THREE.Vector2(rHubI, L / 2 + 0.25),
          new THREE.Vector2(rHubI, -L / 2),
        ];
        const hubGeo = new THREE.LatheGeometry(hubPts, 40);
        hubGeo.rotateX(Math.PI / 2);
        assembly.add(
          registerSolidMesh(hubGeo, hubMat, {
            partTag: 'hub_outer_wall',
            featureKey: 'hub_od',
            label: 'Central Hub & Pilot Bore',
          }),
        );

        for (let i = 0; i < vaneCount; i++) {
          const a = (i / vaneCount) * Math.PI * 2;
          const vaneGeo = buildHelicalVaneGeometry(
            rHubO,
            rShroudI,
            -L / 2 + flangeT * 0.55,
            L / 2 - 0.18,
            Math.max(0.12, f.vane_thickness * S),
            f.vane_exit_angle,
          );
          assembly.add(
            registerSolidMesh(
              vaneGeo,
              vaneMat,
              {
                partTag: 'vane_pressure_side',
                featureKey: 'vane_exit_angle',
                label: 'Helical Swirl Vane Array',
              },
              a,
            ),
          );
        }
      }

      // 3. Datum C Keyway Accent Boss (high-contrast machined index key)
      const keyMat = makeMetalMat(
        '#F59E0B',
        0.28,
        0.75,
        Math.min(1, solidOpacity + 0.3),
        'datum_c_keyway',
      );
      const keyGeo = new THREE.BoxGeometry(0.55, 0.38, flangeT + 0.16);
      keyGeo.translate(rFlange - 0.22, 0, -L / 2 + flangeT / 2);
      assembly.add(
        registerSolidMesh(keyGeo, keyMat, {
          partTag: 'datum_c_keyway',
          featureKey: 'bolt_count',
          label: 'Datum C Keyway Index',
        }),
      );

      // Technical hard-edge lines overlay
      if (p.displayMode === 'TECHNICAL' || p.displayMode === 'SHADED') {
        const edgeMat = new THREE.LineBasicMaterial({
          color: p.displayMode === 'TECHNICAL' ? '#38BDF8' : '#1E293B',
          transparent: true,
          opacity: p.displayMode === 'TECHNICAL' ? 0.85 : 0.32,
          clippingPlanes: activePlanes,
        });
        assembly.add(new THREE.LineSegments(new THREE.EdgesGeometry(shroudGeoForEdges, 28), edgeMat));
        assembly.add(new THREE.LineSegments(new THREE.EdgesGeometry(flangeGeo, 28), edgeMat));
      }

      partGroup.add(assembly);
      } // end fallback procedural assembly when OCCT is compiling

      // ================= NEGATIVE FLUID CAVITY & MESH OVERLAY (STAGE 4) =================
      const partHasInternalFlow = isInternalFlowPart(p.spec);
      if (
        (p.domainMode === 'FLUID_CAVITY' || p.domainMode === 'HYBRID_CUTAWAY') &&
        partHasInternalFlow
      ) {
        const liveOcctFluid =
          p.occtState?.status === 'READY' &&
          p.occtState.fluidMesh &&
          p.occtState.fluidMesh.triangles.length > 0
            ? p.occtState.fluidMesh
            : null;

        if (liveOcctFluid) {
          const fluidVerts = new Float32Array(liveOcctFluid.vertices.length);
          for (let i = 0; i < liveOcctFluid.vertices.length; i++) {
            fluidVerts[i] = liveOcctFluid.vertices[i] * S;
          }
          const occtFluidGeo = new THREE.BufferGeometry();
          occtFluidGeo.setAttribute('position', new THREE.BufferAttribute(fluidVerts, 3));
          occtFluidGeo.setAttribute(
            'normal',
            new THREE.BufferAttribute(new Float32Array(liveOcctFluid.normals), 3),
          );
          occtFluidGeo.setIndex(liveOcctFluid.triangles);
          const occtFluidMat = new THREE.MeshPhysicalMaterial({
            color: '#06B6D4',
            roughness: 0.25,
            metalness: 0.1,
            transparent: true,
            opacity: 0.34,
            depthWrite: false,
            side: THREE.DoubleSide,
            clippingPlanes: activePlanes,
          });
          // Match exact coordinate transform (Z-up -> Y-up rotation + bounding-box centering) of the solid B-Rep assembly
          const fluidGroup = new THREE.Group();
          fluidGroup.position.copy(assembly.position);
          fluidGroup.rotation.copy(assembly.rotation);
          fluidGroup.scale.copy(assembly.scale);
          fluidGroup.add(new THREE.Mesh(occtFluidGeo, occtFluidMat));
          if (p.showMeshOverlay) {
            const meshWireMat = new THREE.LineBasicMaterial({
              color: p.meshDensity === 'COARSE' ? '#F59E0B' : '#10B981',
              transparent: true,
              opacity: 0.45,
              clippingPlanes: activePlanes,
            });
            fluidGroup.add(
              new THREE.LineSegments(new THREE.WireframeGeometry(occtFluidGeo), meshWireMat),
            );
          }
          partGroup.add(fluidGroup);
        } else {
          const radialSegs =
            p.meshDensity === 'FINE' ? 44 : p.meshDensity === 'MEDIUM' ? 28 : 16;
          const heightSegs =
            p.meshDensity === 'FINE' ? 14 : p.meshDensity === 'MEDIUM' ? 9 : 5;

          const fluidOuterGeo = new THREE.CylinderGeometry(
            rShroudI - 0.03,
            rShroudI - 0.03,
            L - 0.06,
            radialSegs,
            heightSegs,
            true,
          );
          fluidOuterGeo.rotateX(Math.PI / 2);
          const fluidOuterMat = new THREE.MeshPhysicalMaterial({
            color: '#06B6D4',
            roughness: 0.25,
            metalness: 0.1,
            transparent: true,
            opacity: 0.26,
            depthWrite: false,
            side: THREE.DoubleSide,
            clippingPlanes: activePlanes,
          });
          partGroup.add(new THREE.Mesh(fluidOuterGeo, fluidOuterMat));

          const capGeo = new THREE.RingGeometry(rHubO + 0.03, rShroudI - 0.03, radialSegs, 3);
          const inletMat = new THREE.MeshBasicMaterial({
            color: '#06B6D4',
            transparent: true,
            opacity: 0.42,
            side: THREE.DoubleSide,
            depthWrite: false,
            clippingPlanes: activePlanes,
          });
          const inletCap = new THREE.Mesh(capGeo, inletMat);
          inletCap.position.z = -L / 2 + 0.02;
          partGroup.add(inletCap);

          const outletMat = new THREE.MeshBasicMaterial({
            color: '#F59E0B',
            transparent: true,
            opacity: 0.36,
            side: THREE.DoubleSide,
            depthWrite: false,
            clippingPlanes: activePlanes,
          });
          const outletCap = new THREE.Mesh(capGeo.clone(), outletMat);
          outletCap.position.z = L / 2 - 0.02;
          partGroup.add(outletCap);

          if (p.showMeshOverlay) {
            const meshWireMat = new THREE.LineBasicMaterial({
              color: p.meshDensity === 'COARSE' ? '#F59E0B' : '#10B981',
              transparent: true,
              opacity: 0.55,
              clippingPlanes: activePlanes,
            });
            partGroup.add(
              new THREE.LineSegments(new THREE.WireframeGeometry(fluidOuterGeo), meshWireMat),
            );
            partGroup.add(
              new THREE.LineSegments(new THREE.WireframeGeometry(capGeo), meshWireMat),
            );
          }
        }

        if (!liveOcctFluid || p.spec.partFamily !== 'custom_program') {
          const streamCount = Math.min(12, vaneCount);
          const midR = (rHubO + rShroudI) / 2;
          const twistRad = ((f.vane_exit_angle * Math.PI) / 180) * 0.95;

          for (let i = 0; i < streamCount; i++) {
            const baseAngle = clockingRad + ((i + 0.5) / streamCount) * Math.PI * 2;
            const pts: THREE.Vector3[] = [];
            const steps = 18;
            for (let k = 0; k <= steps; k++) {
              const u = k / steps;
              const z = -L / 2 - 1.1 + u * (L + 2.6);
              const swirlU = Math.max(0, (u - 0.12) / 0.88);
              const theta = baseAngle + twistRad * (swirlU * swirlU * 0.7 + swirlU * 0.3);
              pts.push(new THREE.Vector3(Math.cos(theta) * midR, Math.sin(theta) * midR, z));
            }
            const curve = new THREE.CatmullRomCurve3(pts);
            const tubeGeo = new THREE.TubeGeometry(curve, 24, 0.042, 6, false);
            const tubeMat = new THREE.MeshBasicMaterial({
              color: i % 2 === 0 ? '#22D3EE' : '#F59E0B',
              transparent: true,
              opacity: 0.78,
            });
            streamlineGroup.add(new THREE.Mesh(tubeGeo, tubeMat));

            for (let b = 0; b < 2; b++) {
              tracerData.push({
                angle0: baseAngle,
                radius: midR,
                phase: (i * 0.13 + b * 0.5) % 1,
                speed: 0.38 + f.vane_exit_angle / 120,
                zLen: L + 2.4,
                twist: twistRad,
              });
            }
          }

          const sphereGeo = new THREE.SphereGeometry(0.075, 8, 8);
          const sphereMat = new THREE.MeshBasicMaterial({ color: '#E0F2FE' });
          tracerMesh = new THREE.InstancedMesh(sphereGeo, sphereMat, tracerData.length);
          tracerMesh.frustumCulled = false;
          streamlineGroup.add(tracerMesh);
          updateStreamlineTracers(0);
        }
      }

      // ================= DATUM REFERENCE FRAME (A / B / C) =================
      if (p.showDatums) {
        const datumAGeo = new THREE.PlaneGeometry(rFlange * 2.5, rFlange * 2.5);
        const datumAMat = new THREE.MeshBasicMaterial({
          color: '#06B6D4',
          transparent: true,
          opacity: 0.1,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const datumAMesh = new THREE.Mesh(datumAGeo, datumAMat);
        datumAMesh.position.z = -L / 2;
        datumGroup.add(datumAMesh);
        datumGroup.add(
          new THREE.LineSegments(
            new THREE.EdgesGeometry(datumAGeo),
            new THREE.LineBasicMaterial({ color: '#06B6D4', transparent: true, opacity: 0.65 }),
          ).translateZ(-L / 2),
        );

        const axisGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, 0, -L * 1.15),
          new THREE.Vector3(0, 0, L * 1.15),
        ]);
        datumGroup.add(
          new THREE.Line(axisGeo, new THREE.LineBasicMaterial({ color: '#F59E0B' })),
        );

        const datumCGeo = new THREE.PlaneGeometry(rFlange * 1.4, L * 1.35);
        const datumCMat = new THREE.MeshBasicMaterial({
          color: '#F59E0B',
          transparent: true,
          opacity: 0.08,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const datumCMesh = new THREE.Mesh(datumCGeo, datumCMat);
        datumCMesh.rotation.x = Math.PI / 2;
        datumCMesh.position.set(rFlange * 0.7, 0, 0);
        datumGroup.add(datumCMesh);
      }

      // ================= EXTERNAL SOLVER 3D HOTSPOT MARKERS (ANSYS / FLUENT / LS-DYNA / VTK) =================
      hotspotGroup.position.copy(assembly.position);
      hotspotGroup.rotation.copy(assembly.rotation);
      hotspotGroup.scale.copy(assembly.scale);
      if (p.solverHotspots && p.solverHotspots.length > 0) {
        for (const hs of p.solverHotspots) {
          const hex =
            hs.severity === 'CRITICAL'
              ? '#F43F5E'
              : hs.severity === 'WARNING'
                ? '#F59E0B'
                : '#22D3EE';
          const coreR = hs.severity === 'CRITICAL' ? 0.28 : hs.severity === 'WARNING' ? 0.22 : 0.16;
          const pos = new THREE.Vector3(hs.xMm * S, hs.yMm * S, hs.zMm * S);

          const core = new THREE.Mesh(
            new THREE.SphereGeometry(coreR, 16, 16),
            new THREE.MeshBasicMaterial({ color: hex, depthTest: false }),
          );
          core.position.copy(pos);
          core.renderOrder = 996;
          hotspotGroup.add(core);

          const halo = new THREE.Mesh(
            new THREE.SphereGeometry(coreR * 1.75, 16, 16),
            new THREE.MeshBasicMaterial({
              color: hex,
              transparent: true,
              opacity: 0.28,
              depthTest: false,
            }),
          );
          halo.position.copy(pos);
          halo.renderOrder = 995;
          hotspotGroup.add(halo);
        }
      }

      // ================= SPATIAL B-REP PICKED FACE GIZMO & EXTERNAL SOLVER BC MARKERS =================
      faceOverlayGroup.position.copy(assembly.position);
      faceOverlayGroup.rotation.copy(assembly.rotation);
      faceOverlayGroup.scale.copy(assembly.scale);

      const upZ = new THREE.Vector3(0, 0, 1);

      if (p.pickedFace) {
        const pf = p.pickedFace;
        const cVec = new THREE.Vector3(
          pf.centerMm[0] * S,
          pf.centerMm[1] * S,
          pf.centerMm[2] * S,
        );
        const nVec = new THREE.Vector3(pf.normal[0], pf.normal[1], pf.normal[2]);
        if (nVec.lengthSq() < 1e-6) nVec.set(0, 0, 1);
        else nVec.normalize();
        const quat = new THREE.Quaternion().setFromUnitVectors(upZ, nVec);

        const faceSpanScene = Math.max(
          0.35,
          Math.min(
            1.4,
            Math.sqrt(Math.max(10, pf.areaMm2)) * 0.25 * S,
          ),
        );
        const ringGeo = new THREE.TorusGeometry(faceSpanScene, Math.max(0.035, faceSpanScene * 0.08), 10, 32);
        const ringMesh = new THREE.Mesh(
          ringGeo,
          new THREE.MeshBasicMaterial({ color: '#22D3EE', depthTest: false }),
        );
        ringMesh.position.copy(cVec);
        ringMesh.quaternion.copy(quat);
        ringMesh.renderOrder = 997;
        faceOverlayGroup.add(ringMesh);

        const arrowLen = Math.max(0.75, faceSpanScene * 1.45);
        const shaftEnd = cVec.clone().addScaledVector(nVec, arrowLen);
        const arrowLine = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([cVec, shaftEnd]),
          new THREE.LineBasicMaterial({ color: '#38BDF8', depthTest: false }),
        );
        arrowLine.renderOrder = 997;
        faceOverlayGroup.add(arrowLine);

        const tip = new THREE.Mesh(
          new THREE.ConeGeometry(Math.max(0.09, faceSpanScene * 0.16), Math.max(0.24, faceSpanScene * 0.42), 12),
          new THREE.MeshBasicMaterial({ color: '#38BDF8', depthTest: false }),
        );
        tip.position.copy(shaftEnd);
        tip.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), nVec);
        tip.renderOrder = 997;
        faceOverlayGroup.add(tip);
      }

      if (p.solverBoundaryTags && p.solverBoundaryTags.length > 0) {
        const bcColorMap: Record<string, string> = {
          INLET: '#10B981',
          OUTLET: '#F43F5E',
          FIXED_SUPPORT: '#38BDF8',
          FORCE_LOAD: '#F59E0B',
          PRESSURE_LOAD: '#FBBF24',
          WALL_NO_SLIP: '#94A3B8',
          THERMAL_FLUX: '#FB923C',
          SYMMETRY: '#A78BFA',
          CONTACT_PAIR: '#E879F9',
        };
        for (const tag of p.solverBoundaryTags) {
          const hex = bcColorMap[tag.kind] ?? '#22D3EE';
          const cVec = new THREE.Vector3(
            tag.centerMm[0] * S,
            tag.centerMm[1] * S,
            tag.centerMm[2] * S,
          );
          const nVec = new THREE.Vector3(tag.normal[0], tag.normal[1], tag.normal[2]);
          if (nVec.lengthSq() < 1e-6) nVec.set(0, 0, 1);
          else nVec.normalize();
          const pinHeadPos = cVec.clone().addScaledVector(nVec, 0.85);

          const stem = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([cVec, pinHeadPos]),
            new THREE.LineBasicMaterial({ color: hex, depthTest: false }),
          );
          stem.renderOrder = 996;
          faceOverlayGroup.add(stem);

          const pinHead = new THREE.Mesh(
            new THREE.SphereGeometry(0.18, 14, 14),
            new THREE.MeshBasicMaterial({ color: hex, depthTest: false }),
          );
          pinHead.position.copy(pinHeadPos);
          pinHead.renderOrder = 997;
          faceOverlayGroup.add(pinHead);
        }
      }

      // ================= DYNAMIC SCALE-INVARIANT AUTO-FIT (1 mm to 50,000 mm + Off-Origin STEP) =================
      partGroup.updateMatrixWorld(true);
      const modelBox = new THREE.Box3().setFromObject(partGroup);
      if (!modelBox.isEmpty()) {
        currentModelBox = {
          min: { x: modelBox.min.x, y: modelBox.min.y, z: modelBox.min.z },
          max: { x: modelBox.max.x, y: modelBox.max.y, z: modelBox.max.z },
        };
        const frame = computeOptimalCameraFrame(
          currentModelBox,
          currentPresetMode,
          camera.fov,
          camera.aspect,
          S,
          0.78,
        );
        currentFitRadius = frame.radius;
        currentFitDistance = frame.distance;
        currentScaleBarLabel = frame.scaleBarLabel;
        currentFitCenter.set(frame.center.x, frame.center.y, frame.center.z);

        // Position Datum A/B/C planes to match the TRUE rendered model envelope & CAD orientation
        if (p.showDatums && datumGroup.children.length > 0) {
          disposeGroup(datumGroup);
          const spanX = Math.max(0.4, frame.size.x);
          const spanY = Math.max(0.4, frame.size.y);
          const spanZ = Math.max(0.4, frame.size.z);
          const pad = Math.max(0.25, frame.radius * 0.14);

          const datumAMat = new THREE.MeshBasicMaterial({
            color: '#06B6D4',
            transparent: true,
            opacity: 0.08,
            side: THREE.DoubleSide,
            depthWrite: false,
          });
          const datumCMat = new THREE.MeshBasicMaterial({
            color: '#F59E0B',
            transparent: true,
            opacity: 0.06,
            side: THREE.DoubleSide,
            depthWrite: false,
          });

          if (isZUpBuildPlate) {
            // Build-plate Z=0 primary datum lies flat on Three.js XZ plane at modelBox.min.y
            const datumAGeo = new THREE.PlaneGeometry(spanX + pad * 2, spanZ + pad * 2);
            const datumAMesh = new THREE.Mesh(datumAGeo, datumAMat);
            datumAMesh.rotation.x = -Math.PI / 2;
            datumAMesh.position.set(frame.center.x, modelBox.min.y - 0.01, frame.center.z);
            datumGroup.add(datumAMesh);
            const datumAEdges = new THREE.LineSegments(
              new THREE.EdgesGeometry(datumAGeo),
              new THREE.LineBasicMaterial({ color: '#06B6D4', transparent: true, opacity: 0.55 }),
            );
            datumAEdges.rotation.x = -Math.PI / 2;
            datumAEdges.position.set(frame.center.x, modelBox.min.y - 0.01, frame.center.z);
            datumGroup.add(datumAEdges);

            const axisGeo = new THREE.BufferGeometry().setFromPoints([
              new THREE.Vector3(frame.center.x, modelBox.min.y - pad * 0.4, frame.center.z),
              new THREE.Vector3(frame.center.x, modelBox.max.y + spanY * 0.45 + pad * 0.6, frame.center.z),
            ]);
            datumGroup.add(
              new THREE.Line(axisGeo, new THREE.LineBasicMaterial({ color: '#F59E0B' })),
            );

            const datumCGeo = new THREE.PlaneGeometry(spanX * 0.5 + pad, spanY + pad);
            const datumCMesh = new THREE.Mesh(datumCGeo, datumCMat);
            datumCMesh.position.set(
              frame.center.x + spanX * 0.25,
              frame.center.y,
              frame.center.z,
            );
            datumGroup.add(datumCMesh);
          } else {
            const datumAGeo = new THREE.PlaneGeometry(spanX + pad * 2, spanY + pad * 2);
            const datumAMesh = new THREE.Mesh(datumAGeo, datumAMat);
            datumAMesh.position.set(frame.center.x, frame.center.y, modelBox.min.z);
            datumGroup.add(datumAMesh);
            const datumAEdges = new THREE.LineSegments(
              new THREE.EdgesGeometry(datumAGeo),
              new THREE.LineBasicMaterial({ color: '#06B6D4', transparent: true, opacity: 0.55 }),
            );
            datumAEdges.position.set(frame.center.x, frame.center.y, modelBox.min.z);
            datumGroup.add(datumAEdges);

            const axisGeo = new THREE.BufferGeometry().setFromPoints([
              new THREE.Vector3(frame.center.x, frame.center.y, modelBox.min.z - spanZ * 0.25 - pad),
              new THREE.Vector3(frame.center.x, frame.center.y, modelBox.max.z + spanZ * 0.25 + pad),
            ]);
            datumGroup.add(
              new THREE.Line(axisGeo, new THREE.LineBasicMaterial({ color: '#F59E0B' })),
            );

            const datumCGeo = new THREE.PlaneGeometry(spanX * 0.55 + pad, spanZ + pad * 2);
            const datumCMesh = new THREE.Mesh(datumCGeo, datumCMat);
            datumCMesh.rotation.x = Math.PI / 2;
            datumCMesh.position.set(
              frame.center.x + spanX * 0.275,
              frame.center.y,
              frame.center.z,
            );
            datumGroup.add(datumCMesh);
          }
        }

        // Recompute section-cut plane span centered on TRUE rendered B-Rep bounds (works for off-origin STEP!)
        if (p.sectionCutPercent > 0) {
          const axis = p.sectionAxis ?? 'X';
          const cutPos = computeCenteredSectionConstant(
            currentModelBox,
            axis,
            p.sectionCutPercent,
          );
          if (axis === 'Y') clipPlane.set(new THREE.Vector3(0, -1, 0), cutPos);
          else if (axis === 'Z') clipPlane.set(new THREE.Vector3(0, 0, -1), cutPos);
          else clipPlane.set(new THREE.Vector3(-1, 0, 0), cutPos);
        } else {
          clipPlane.set(new THREE.Vector3(-1, 0, 0), frame.far);
        }

        // Snap ground grid & contact shadow cleanly beneath the lowest vertex & centered under the part
        grid.scale.set(frame.gridScale, 1, frame.gridScale);
        grid.position.set(frame.center.x, frame.floorY, frame.center.z);

        contactDisc.scale.set(frame.contactDiscScale, frame.contactDiscScale, 1);
        contactDisc.position.set(frame.center.x, frame.floorY + Math.max(0.01, frame.radius * 0.004), frame.center.z);

        // Scale camera clipping planes, zoom bounds, shadow frustum, and fog density to match part size
        camera.near = frame.near;
        camera.far = frame.far;
        camera.updateProjectionMatrix();

        controls.minDistance = frame.minDistance;
        controls.maxDistance = frame.maxDistance;

        if (scene.fog instanceof THREE.FogExp2) {
          scene.fog.density = frame.fogDensity;
        }

        if (!isSoftwareGl && keyLight.castShadow) {
          const shadowExtent = frame.shadowExtent;
          keyLight.position.set(
            frame.center.x + shadowExtent * 1.2,
            frame.center.y + shadowExtent * 1.5,
            frame.center.z + shadowExtent,
          );
          keyLight.target.position.copy(currentFitCenter);
          keyLight.target.updateMatrixWorld();
          keyLight.shadow.camera.left = -shadowExtent;
          keyLight.shadow.camera.right = shadowExtent;
          keyLight.shadow.camera.top = shadowExtent;
          keyLight.shadow.camera.bottom = -shadowExtent;
          keyLight.shadow.camera.far = shadowExtent * 6;
          keyLight.shadow.camera.updateProjectionMatrix();
        }

        // Update envelope & scale-bar HUD readout cleanly
        const spanMm: [number, number, number] = [
          Number((frame.size.x / S).toFixed(1)),
          Number((frame.size.y / S).toFixed(1)),
          Number((frame.size.z / S).toFixed(1)),
        ];
        const centerDistMm = Math.hypot(frame.center.x, frame.center.y, frame.center.z) / S;
        const effectiveOffsetMm = Math.max(centerDistMm, rawWorldCenterOffsetMm);
        const isOffOrigin = effectiveOffsetMm > Math.max(150, (frame.maxDim / S) * 0.85);
        setViewportMetrics((prev) => {
          if (
            prev &&
            prev.scaleBarLabel === frame.scaleBarLabel &&
            prev.isOffOrigin === isOffOrigin &&
            Math.abs(prev.spanMm[0] - spanMm[0]) < 0.2 &&
            Math.abs(prev.spanMm[1] - spanMm[1]) < 0.2 &&
            Math.abs(prev.spanMm[2] - spanMm[2]) < 0.2
          ) {
            return prev;
          }
          return { spanMm, scaleBarLabel: frame.scaleBarLabel, isOffOrigin };
        });

        // Auto-frame camera cleanly when switching parts, when scale jumps, OR when off-origin center shifts
        const specChanged = lastAutoFramedSpecId !== p.spec.id;
        const scaleChangedSignificantly =
          lastAutoFramedRadius === 0 ||
          Math.abs(frame.radius - lastAutoFramedRadius) / Math.max(0.25, lastAutoFramedRadius) > 0.18;
        const centerShifted =
          currentFitCenter.distanceTo(lastAutoFramedCenter) > Math.max(0.5, frame.radius * 0.25);

        if (specChanged || scaleChangedSignificantly || centerShifted) {
          lastAutoFramedSpecId = p.spec.id;
          lastAutoFramedRadius = frame.radius;
          lastAutoFramedCenter.copy(currentFitCenter);
          applyCameraPresetPosition(specChanged ? 'ISO' : currentPresetMode, true);
        }
      }

      continuousStream =
        Boolean(p.animateStreamlines) &&
        (p.domainMode === 'FLUID_CAVITY' || p.domainMode === 'HYBRID_CUTAWAY');
      if (container) {
        container.dataset.occtRendered = liveOcctSolid || liveAssemblyComponents || liveDiffReady ? 'true' : 'false';
        container.dataset.assemblyRendered = liveAssemblyComponents ? 'true' : 'false';
        container.dataset.diffRendered = liveDiffReady ? 'true' : 'false';
        container.dataset.hotspotsCount = String(p.solverHotspots?.length ?? 0);
        container.dataset.tpmsTriangles = String(p.tpmsLattice?.metrics.triangleCount ?? 0);
        container.dataset.fitRadius = currentFitRadius.toFixed(2);
        container.dataset.fitDistance = currentFitDistance.toFixed(2);
        container.dataset.fitCenter = `${currentFitCenter.x.toFixed(2)},${currentFitCenter.y.toFixed(2)},${currentFitCenter.z.toFixed(2)}`;
        container.dataset.scaleBar = currentScaleBarLabel;
      }
      // Flush immediately so OCCT B-Rep swaps paint on the very same frame without waiting for software-GL cooldown
      controls.update();
      renderer.render(scene, camera);
      requestRender();
    }

    function setPreset(preset: CameraPreset) {
      applyCameraPresetPosition(preset, false);
    }

    function fitView() {
      applyCameraPresetPosition(currentPresetMode, false);
    }

    apiRef.current = {
      rebuildModel,
      setPreset,
      fitView,
      requestRender,
      clearMeasure: () => {
        measurePtsRef.current = [];
        setMeasurement(null);
        rebuildMeasureGizmo();
      },
      setAnimateStreamlines: (active: boolean) => {
        continuousStream = active;
        if (active) requestRender();
      },
      setKinematicsPlaying: (active: boolean) => {
        kinematicsActive = active;
        if (active) {
          lastTime = performance.now();
          requestRender();
        }
      },
    };

    rebuildModel();
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(320, container.clientWidth);
      const h = Math.max(240, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      disposeGroup(partGroup);
      disposeGroup(datumGroup);
      disposeGroup(streamlineGroup);
      disposeGroup(measureGroup);
      disposeGroup(hotspotGroup);
      disposeGroup(faceOverlayGroup);
      contactTex.dispose();
      contactMat.dispose();
      metalBumpTex.dispose();
      envTex.dispose();
      controls.dispose();
      renderer.dispose();
      apiRef.current = null;
    };
  }, [viewportResetKey]);

  // Camera & caliper keyboard shortcuts (F: Fit View, I: ISO, M: Measure 3D)
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const k = ev.key.toLowerCase();
      if (k === 'f') {
        apiRef.current?.fitView();
      } else if (k === 'i') {
        setActivePreset('ISO');
        apiRef.current?.setPreset('ISO');
      } else if (k === 'm') {
        setMeasureMode((prev) => {
          const next = !prev;
          measureModeRef.current = next;
          if (!next) apiRef.current?.clearMeasure();
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    apiRef.current?.rebuildModel();
  }, [
    spec,
    envelope,
    domainMode,
    displayMode,
    fieldMode,
    buildAxis,
    showDatums,
    sectionCutPercent,
    sectionAxis,
    showMeshOverlay,
    meshDensity,
    animateStreamlines,
    selectedPartTag,
    occtState,
    assemblyMode,
    assemblyState,
    explodePercent,
    diffMode,
    diffState,
    solverHotspots,
    tpmsLattice,
    pickedFace,
    solverBoundaryTags,
  ]);

  const legendConfig = useMemo(() => {
    if (fieldMode === 'STRESS') {
      return {
        title: 'Von Mises Stress (MPa)',
        min: '18',
        mid: `${Math.round(feaSummary.vonMisesStressMpa * 0.55)}`,
        max: `${feaSummary.vonMisesStressMpa.toFixed(0)}`,
        gradient: 'linear-gradient(90deg, #1A40AD, #0DB3D9, #1EC773, #F5A61A, #F23357)',
      };
    }
    if (fieldMode === 'TEMP') {
      const tIn = spec.operatingConditions.inletTempK;
      const tOut = Math.round(tIn * 1.18 + 35);
      return {
        title: 'Wall Temperature (K)',
        min: `${tIn}`,
        mid: `${Math.round((tIn + tOut) / 2)}`,
        max: `${tOut}`,
        gradient: 'linear-gradient(90deg, #24389E, #14A3CC, #F2D638, #F5731F, #E01F38)',
      };
    }
    if (fieldMode === 'PRESSURE') {
      const pMax = spec.operatingConditions.designPressureBar;
      const pMin = Math.max(1, pMax * 0.86);
      return {
        title: 'Static Pressure (bar)',
        min: pMin.toFixed(1),
        mid: ((pMin + pMax) / 2).toFixed(1),
        max: pMax.toFixed(1),
        gradient: 'linear-gradient(90deg, #2E2985, #7A38C7, #0F9ED6, #3DE6DB)',
      };
    }
    if (fieldMode === 'OVERHANG') {
      return {
        title: `LPBF Overhang (${buildAxis.replace('_', ' ')})`,
        min: '<45° Crit',
        mid: '45–63°',
        max: 'Self-Supp',
        gradient: 'linear-gradient(90deg, #F43F5E 0%, #F43F5E 33%, #F59E0B 34%, #F59E0B 66%, #299E80 67%, #299E80 100%)',
      };
    }
    if (fieldMode === 'CNC_ACCESS') {
      return {
        title: 'CNC Tool Reachability',
        min: '3-Ax +Z',
        mid: 'Side/Flip',
        max: '5-Ax',
        gradient: 'linear-gradient(90deg, #10B981 0%, #10B981 33%, #22D3EE 34%, #22D3EE 66%, #F43F5E 67%, #F43F5E 100%)',
      };
    }
    return null;
  }, [fieldMode, feaSummary.vonMisesStressMpa, spec.operatingConditions, buildAxis]);

  return (
    <div className="relative flex-1 h-full bg-[#090D16] overflow-hidden">
      <div
        ref={mountRef}
        data-testid="cad-3d-viewport"
        data-envelope={envelope}
        data-domain={domainMode}
        data-field-mode={fieldMode}
        data-kinematics-playing={kinematicsPlaying ? 'true' : 'false'}
        data-body-meshes-count={String(occtState?.bodyMeshes?.length ?? 1)}
        className="w-full h-full cursor-grab active:cursor-grabbing"
      />

      {/* Top-Left minimal technical orientation readout (solid translucent backing, no backdrop-filter) */}
      <div
        data-testid="viewport-kernel-hud"
        className="pointer-events-none absolute top-3 left-3 z-10 max-w-[calc(100%-225px)] px-3 py-1.5 rounded bg-[#0C111C]/92 border border-[#1E2636] text-[11px] font-mono text-[#CBD5E1] flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums"
      >
        <span className="text-cyan-400 font-semibold">{spec.partNumber}</span>
        <span aria-hidden="true">·</span>
        <span>{envelope}</span>
        <span aria-hidden="true">·</span>
        {diffMode && diffState?.status === 'READY' && diffState.audit ? (
          <span className="text-emerald-300 font-semibold">
            OCCT 3D DIFF (+{diffState.audit.addedVolumeCm3.toFixed(2)} / -{diffState.audit.removedVolumeCm3.toFixed(2)} cm³ · Δ
            {diffState.audit.deltaMassGrams >= 0 ? '+' : ''}
            {diffState.audit.deltaMassGrams.toFixed(1)} g)
          </span>
        ) : diffMode && diffState?.status === 'COMPILING' ? (
          <span className="text-amber-300">Computing OCCT 3D Boolean Diff...</span>
        ) : assemblyMode && assemblyState?.status === 'READY' && assemblyState.audit ? (
          <span
            className={
              assemblyState.audit.clashStatus === 'INTERFERENCE_DETECTED'
                ? 'text-rose-400 font-semibold'
                : 'text-emerald-400 font-semibold'
            }
          >
            OCCT ASSEMBLY ({assemblyState.audit.bodyCount} bodies ·{' '}
            {assemblyState.audit.clashStatus})
          </span>
        ) : assemblyMode && assemblyState?.status === 'COMPILING' ? (
          <span className="text-amber-300">Compiling Multi-Body Assembly...</span>
        ) : occtState?.status === 'READY' && occtState.audit ? (
          <span className="text-emerald-400">
            OCCT 8.0 B-Rep (
            {occtState.audit.bodies && occtState.audit.bodies.length > 1
              ? `${occtState.audit.bodies.length} bodies · `
              : ''}
            {occtState.audit.faceCount} faces ·{' '}
            {occtState.audit.isValid ? 'VALID' : 'CHECK'})
          </span>
        ) : occtState?.status === 'COMPILING' ? (
          <span className="text-amber-300">Compiling OCCT 8.0 B-Rep...</span>
        ) : (
          <span>
            {fieldMode !== 'ALLOY'
              ? `Field: ${fieldMode}`
              : domainMode === 'FLUID_CAVITY'
                ? 'Negative Fluid Volume'
                : domainMode === 'HYBRID_CUTAWAY'
                  ? 'Solid + Fluid Overlay'
                  : 'Parametric Preview'}
          </span>
        )}
        {solverHotspots && solverHotspots.length > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-rose-400 font-semibold">
              {solverHotspots.length} Solver Hotspots
            </span>
          </>
        )}
      </div>

      {/* Scientific Field Colormap Scale Legend (Top-Right, opaque surface, zero backdrop-filter) */}
      {legendConfig && (
        <div
          data-testid="field-colormap-legend"
          className="pointer-events-none absolute top-3 right-3 z-10 w-[214px] px-3 py-2 rounded bg-[#0C111C]/94 border border-[#243047] space-y-1.5 text-[10px] font-mono tabular-nums"
        >
          <div className="text-[#E8EDF5] font-semibold truncate">{legendConfig.title}</div>
          <div
            className="h-2.5 w-full rounded-xs border border-[#2A3852]"
            style={{ background: legendConfig.gradient }}
          />
          <div className="flex items-center justify-between gap-2 text-[#94A3B8]">
            <span className="whitespace-nowrap">{legendConfig.min}</span>
            <span className="whitespace-nowrap">{legendConfig.mid}</span>
            <span className="whitespace-nowrap">{legendConfig.max}</span>
          </div>
        </div>
      )}

      {/* Scale-Invariant Physical Envelope & Engineering Scale Bar Readout (Top-Right, unobtrusive) */}
      {viewportMetrics && !legendConfig && (
        <div
          data-testid="viewport-scale-hud"
          className="pointer-events-none absolute top-3 right-3 z-10 px-2.5 py-1.5 rounded bg-[#0C111C]/92 border border-[#1E2636] text-[10px] font-mono text-[#94A3B8] tabular-nums space-y-1"
        >
          <div className="flex items-center justify-between gap-2.5">
            <span className="text-[#CBD5E1]">
              {viewportMetrics.spanMm[0]} × {viewportMetrics.spanMm[1]} × {viewportMetrics.spanMm[2]} mm
            </span>
            {viewportMetrics.isOffOrigin && (
              <span className="text-cyan-300 text-[9px]">AUTO-CENTERED</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center flex-1">
              <div className="w-[1px] h-2 bg-cyan-400" />
              <div className="h-[1.5px] flex-1 bg-cyan-400/80" />
              <div className="w-[1px] h-2 bg-cyan-400" />
            </div>
            <span className="text-cyan-300 font-semibold">{viewportMetrics.scaleBarLabel}</span>
          </div>
        </div>
      )}

      {contextLost && (
        <div className="absolute inset-0 z-20 bg-[#0A0D14]/95 flex flex-col items-center justify-center p-6 text-center space-y-3">
          <p className="text-sm font-semibold text-[#E8EDF5]">
            3D WebGL Context Suspended
          </p>
          <p className="text-xs text-[#8E9BB0] max-w-sm">
            Reset the viewport below to reinitialize hardware 3D rendering cleanly.
          </p>
          <button
            type="button"
            data-testid="reset-webgl-viewport-btn"
            onClick={() => {
              setContextLost(false);
              setViewportResetKey((k) => k + 1);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors"
          >
            <span>Reset 3D Viewport</span>
          </button>
        </div>
      )}

      {/* 3D Point-to-Point Caliper Readout HUD (Active when Measure 3D is on) */}
      {measureMode && (
        <div
          data-testid="caliper-3d-hud"
          className="absolute top-12 left-3 z-20 w-[268px] rounded-md bg-[#0C111C]/95 border border-amber-400/50 p-2.5 space-y-1.5 text-[11px] font-mono tabular-nums"
        >
          <div className="flex items-center justify-between">
            <span className="text-amber-300 font-semibold inline-flex items-center gap-1.5">
              <Ruler className="w-3.5 h-3.5" />
              <span>3D B-Rep Caliper (mm)</span>
            </span>
            <button
              type="button"
              onClick={() => apiRef.current?.clearMeasure()}
              className="text-[10px] text-[#94A3B8] hover:text-[#E8EDF5] inline-flex items-center gap-0.5"
            >
              <X className="w-3 h-3" />
              <span>Clear</span>
            </button>
          </div>
          {!measurement ? (
            <p className="text-[10px] text-[#94A3B8] font-sans">
              Click any 2 points on the 3D OpenCASCADE solid to probe true millimeter distance.
            </p>
          ) : measurement.distanceMm === null ? (
            <div className="text-[10px] text-cyan-300">
              P1: ({measurement.p1Mm.join(', ')}) mm · Click P2...
            </div>
          ) : (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-amber-300 bg-[#141C2B] px-2 py-1 rounded">
                <span>Distance D</span>
                <span>{measurement.distanceMm.toFixed(2)} mm</span>
              </div>
              <div className="grid grid-cols-3 gap-1 text-[10px] text-[#CBD5E1]">
                <span>ΔX {measurement.deltaMm?.[0].toFixed(2)}</span>
                <span>ΔY {measurement.deltaMm?.[1].toFixed(2)}</span>
                <span>ΔZ {measurement.deltaMm?.[2].toFixed(2)}</span>
              </div>
              <div className="text-[10px] text-[#8E9BB0]">
                R₁ {Math.hypot(measurement.p1Mm[0], measurement.p1Mm[1]).toFixed(2)} · R₂{' '}
                {measurement.p2Mm
                  ? Math.hypot(measurement.p2Mm[0], measurement.p2Mm[1]).toFixed(2)
                  : '0.00'}{' '}
                mm
              </div>
            </div>
          )}
        </div>
      )}

      {/* Collapsible Bottom Control Dock (Single-row, zero backdrop-filter) */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center max-w-[94%]">
        <button
          type="button"
          onClick={() => setDockCollapsed((c) => !c)}
          aria-expanded={!dockCollapsed}
          aria-label={dockCollapsed ? 'Show 3D camera controls' : 'Hide 3D camera controls'}
          className="px-3 py-1 rounded-t-md bg-[#0E1422]/95 border border-b-0 border-[#243047] text-[11px] font-medium text-[#94A3B8] hover:text-[#E8EDF5] flex items-center gap-1 transition-colors"
        >
          {dockCollapsed ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              <span>Controls</span>
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              <span>Hide Controls</span>
            </>
          )}
        </button>

        {!dockCollapsed && (
          <div className="px-2.5 py-1.5 rounded-md bg-[#0E1422]/95 border border-[#243047] flex items-center justify-center gap-2 whitespace-nowrap">
            <div className="flex items-center gap-1" role="group" aria-label="Camera views">
              {(['ISO', 'FRONT', 'SIDE', 'TOP'] as CameraPreset[]).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => apiRef.current?.setPreset(preset)}
                  className={`px-2 py-1 rounded text-[11px] font-mono whitespace-nowrap shrink-0 transition-colors ${
                    activePreset === preset
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                      : 'text-[#94A3B8] hover:text-[#E8EDF5] hover:bg-[#192234]'
                  }`}
                >
                  {preset}
                </button>
              ))}
              <button
                type="button"
                data-testid="fit-3d-view"
                title="Fit entire 3D model to viewport"
                onClick={() => apiRef.current?.fitView()}
                className="px-2 py-1 rounded text-[11px] font-mono whitespace-nowrap shrink-0 text-cyan-300 hover:bg-cyan-500/15 border border-transparent hover:border-cyan-500/30 inline-flex items-center gap-1 transition-colors"
              >
                <Maximize2 className="w-3 h-3" />
                <span>FIT</span>
              </button>
            </div>

            {onChangeDisplayMode && (
              <>
                <span className="h-4 w-px bg-[#243047] shrink-0" aria-hidden="true" />
                <div className="flex items-center gap-1" role="group" aria-label="Shading modes">
                  {(
                    [
                      { id: 'SHADED', label: 'Shaded' },
                      { id: 'TECHNICAL', label: 'Edges' },
                      { id: 'WIREFRAME', label: 'Wire' },
                      { id: 'SEMANTIC', label: 'Patches' },
                    ] as { id: ViewportDisplayMode; label: string }[]
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onChangeDisplayMode(m.id)}
                      className={`px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                        displayMode === m.id
                          ? 'bg-[#1D283D] text-[#E8EDF5] border border-[#334463]'
                          : 'text-[#94A3B8] hover:text-[#E8EDF5] hover:bg-[#192234]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </>
            )}

            <span className="h-4 w-px bg-[#243047] shrink-0" aria-hidden="true" />
            <button
              type="button"
              data-testid="toggle-3d-caliper"
              onClick={() => {
                setMeasureMode((prev) => {
                  const next = !prev;
                  measureModeRef.current = next;
                  if (!next) {
                    apiRef.current?.clearMeasure();
                  }
                  return next;
                });
              }}
              className={`px-2 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                measureMode
                  ? 'bg-amber-500/20 text-amber-200 border border-amber-400/50'
                  : 'text-[#94A3B8] hover:text-[#E8EDF5] hover:bg-[#192234]'
              }`}
            >
              <Ruler className="w-3 h-3 text-amber-400 shrink-0" />
              <span>Measure 3D</span>
            </button>

            {spec.kinematicJoints && spec.kinematicJoints.length > 0 && (
              <>
                <span className="h-4 w-px bg-[#243047] shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  data-testid="toggle-kinematics-btn"
                  onClick={() => {
                    setKinematicsPlaying((prev) => {
                      const next = !prev;
                      kinematicsPlayingRef.current = next;
                      apiRef.current?.setKinematicsPlaying(next);
                      return next;
                    });
                  }}
                  className={`px-2.5 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                    kinematicsPlaying
                      ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/60'
                      : 'bg-cyan-500/10 text-cyan-300 border border-cyan-500/35 hover:bg-cyan-500/20'
                  }`}
                >
                  {kinematicsPlaying ? (
                    <>
                      <Pause className="w-3 h-3 shrink-0" />
                      <span>Pause Motion</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3 h-3 shrink-0" />
                      <span>Simulate</span>
                    </>
                  )}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
