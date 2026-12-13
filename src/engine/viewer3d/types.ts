import {physicalProfile} from '../../core/catalog/physicalProfiles';
import type { Camera, Scene } from 'three';
import {chassis} from '../../core/domain/hardware';
import type { DeviceCatalogItem, DeviceInstance, RackModel } from '../../core/types';

export type CameraPreset3D = 'iso' | 'front' | 'rear' | 'top' | 'focus';
export type LightingMode3D = 'studio' | 'datacenter';

export interface DepthOverflowIssue {
  rackId: string;
  rackName: string;
  deviceInstanceId: string;
  deviceLabel: string;
  deviceDepthMm: number;
  rackDepthMm: number;
  overflowMm: number;
}

export interface Viewer3DMetrics {
  renderCount: number;
  drawCalls: number;
  triangles: number;
  rackCount: number;
  deviceCount: number;
  cableCount: number;
  depthOverflows: number;
  idle: boolean;
}

export interface WebGLRendererInfoLike {
  render: {
    calls: number;
    triangles: number;
  };
}

export interface WebGLRendererLike {
  domElement: HTMLCanvasElement;
  info: WebGLRendererInfoLike;
  shadowMap?: {
    enabled: boolean;
    type?: number;
  };
  toneMapping?: number;
  toneMappingExposure?: number;
  outputColorSpace?: string;
  setPixelRatio: (value: number) => void;
  setSize: (width: number, height: number, updateStyle?: boolean) => void;
  render: (scene: Scene, camera: Camera) => void;
  dispose: () => void;
}

export interface Viewer3DOptions {
  container: HTMLElement;
  canvas?: HTMLCanvasElement;
  initialLighting?: LightingMode3D;
  initialDoorsOpen?: boolean;
  onSelectEntity?: (type: 'rack' | 'device' | 'cable' | null, id: string | null) => void;
  onMetrics?: (metrics: Viewer3DMetrics) => void;
  onDepthOverflows?: (issues: readonly DepthOverflowIssue[]) => void;
  createRenderer?: (canvas: HTMLCanvasElement, width: number, height: number) => WebGLRendererLike;
}

export interface Rack3DPlacement {
  rackId: string;
  centerX: number;
  widthM: number;
  heightM: number;
  depthM: number;
  totalU: number;
  baseY: number;
}

export interface Device3DPlacement {
  instanceId: string;
  rackId: string;
  centerX: number;
  centerY: number;
  frontZ: number;
  rearZ: number;
  bodyWidthM?: number;
  bodyHeightM?: number;
  chassisWidthM: number;
  chassisHeightM: number;
  chassisDepthM: number;
  face: 'front' | 'rear';
}

export type Viewer3DEntityType = 'rack' | 'device' | 'cable';

export interface Viewer3DEntityUserData {
  entityType: Viewer3DEntityType;
  entityId: string;
  rackId?: string;
  isDepthOverflow?: boolean;
  overflowMm?: number;
}

export type CatalogResolver = (catalogId: string) => DeviceCatalogItem | undefined;

/**
 * Consistent 3D scene scale factor:
 * 1 physical meter = 10 Three.js world units (1U = 0.4445 units, 600mm = 6.0 units).
 * All `*M` fields represent physical meters; world coordinate fields (`centerX`, `centerY`,
 * `frontZ`, `rearZ`, `baseY`) are expressed in Three.js world units (`meters * WORLD_SCALE`).
 */
export const WORLD_SCALE = 10;

/** EIA-310-D standard rack unit height in meters (44.45 mm). */
export const U_HEIGHT_M = 0.04445;

/** Default 19-inch cabinet outer width in meters (600 mm). */
export const RACK_WIDTH_M = 0.6;

/** Default horizontal aisle spacing between adjacent rack cabinets in meters (350 mm). */
export const RACK_GAP_M = 0.35;

/** Cabinet base plinth height in meters (80 mm). */
export const BASE_PLINTH_M = 0.08;

/** EIA-310-D 19-inch faceplate width in meters (482.6 mm). */
export const EIA_FACEPLATE_WIDTH_M = 0.4826;

/** Standard front/rear mounting rail setback from cabinet door plane in meters (40 mm). */
export const RAIL_INSET_M = 0.04;

const DEFAULT_RACK_DEPTH_M = 1.0;
const DEFAULT_RACK_TOTAL_U = 42;
const DEFAULT_DEVICE_DEPTH_M = 0.45;

/**
 * Computes deterministic world-space placements for an array of rack cabinets,
 * centered horizontally around X = 0 with `RACK_GAP_M` spacing between cabinets.
 */
export function computeRack3DPlacements(racks: readonly RackModel[]): Rack3DPlacement[] {
  if (racks.length === 0) return [];

  const dims = racks.map((rack) => {
    const widthM = Number.isFinite(rack.widthMm) && rack.widthMm > 0 ? rack.widthMm / 1000 : RACK_WIDTH_M;
    const depthM = Number.isFinite(rack.depthMm) && rack.depthMm > 0 ? rack.depthMm / 1000 : DEFAULT_RACK_DEPTH_M;
    const totalU =
      Number.isFinite(rack.totalU) && rack.totalU > 0 ? Math.max(1, Math.round(rack.totalU)) : DEFAULT_RACK_TOTAL_U;
    const heightM = totalU * U_HEIGHT_M;
    return { rack, widthM, depthM, totalU, heightM };
  });

  const totalSpanM =
    dims.reduce((sum, item) => sum + item.widthM, 0) + Math.max(0, dims.length - 1) * RACK_GAP_M;

  let cursorM = -totalSpanM / 2;
  const baseY = BASE_PLINTH_M * WORLD_SCALE;

  return dims.map(({ rack, widthM, depthM, totalU, heightM }) => {
    const centerX = (cursorM + widthM / 2) * WORLD_SCALE;
    cursorM += widthM + RACK_GAP_M;

    return {
      rackId: rack.id,
      centerX,
      widthM,
      heightM,
      depthM,
      totalU,
      baseY,
    };
  });
}

/**
 * Computes exact 3D world placement for a mounted device inside its parent rack,
 * adhering to EIA-310-D U-slot elevation (`startU` 1-indexed from bottom) and catalog depth.
 */
export function computeDevice3DPlacement(
  rackPlacement: Rack3DPlacement,
  device: DeviceInstance,
  catalogItem?: DeviceCatalogItem | null
): Device3DPlacement {
  const rawUHeight = device.uHeight || catalogItem?.u || 1;
  const uHeight = Math.max(1, Number.isFinite(rawUHeight) ? Math.round(rawUHeight) : 1);
  const startU = Math.max(1, Number.isFinite(device.startU) ? Math.round(device.startU) : 1);
  const face: 'front' | 'rear' = device.face === 'rear' ? 'rear' : 'front';

  const chassisWidthM = Math.min(EIA_FACEPLATE_WIDTH_M, Math.max(0.2, rackPlacement.widthM - 0.06));
  const chassisHeightM = uHeight * U_HEIGHT_M;
  const profile=physicalProfile(catalogItem??undefined);
  const rawDepthMm = chassis(device).depth??catalogItem?.depthMm;
  const chassisDepthM =
    typeof rawDepthMm === 'number' && Number.isFinite(rawDepthMm) && rawDepthMm > 0
      ? rawDepthMm / 1000
      : DEFAULT_DEVICE_DEPTH_M;

  const centerX = rackPlacement.centerX;
  const centerY = rackPlacement.baseY + (startU - 1 + uHeight / 2) * U_HEIGHT_M * WORLD_SCALE;

  const rackHalfDepthWorld = (rackPlacement.depthM * WORLD_SCALE) / 2;
  const railInsetWorld = RAIL_INSET_M * WORLD_SCALE;
  const chassisDepthWorld = chassisDepthM * WORLD_SCALE;

  const frontZ =
    face === 'front'
      ? rackHalfDepthWorld - railInsetWorld
      : -rackHalfDepthWorld + railInsetWorld + chassisDepthWorld;
  const rearZ = frontZ - chassisDepthWorld;

  return {
    instanceId: device.instanceId,
    rackId: device.rackId || rackPlacement.rackId,
    centerX,
    centerY,
    frontZ,
    rearZ,
    bodyWidthM:profile?Math.min(chassisWidthM-.001,profile.widthMm/1000):undefined,
    bodyHeightM:profile&&uHeight===1?Math.min(chassisHeightM,profile.heightMm/1000):undefined,
    chassisWidthM,
    chassisHeightM,
    chassisDepthM,
    face,
  };
}
