import { mechanics } from '../../core/catalog/mechanics';
import * as THREE from 'three';
import type { DeviceCategory, PortType, RackModel } from '../../core/types';
import { computeParametricPortGeometry } from '../../core/catalog/faceplateLayout';
import {
  BASE_PLINTH_M,
  EIA_FACEPLATE_WIDTH_M,
  RAIL_INSET_M,
  RACK_GAP_M,
  U_HEIGHT_M,
  WORLD_SCALE,
  computeDevice3DPlacement,
  computeRack3DPlacements,
  type CatalogResolver,
  type DepthOverflowIssue,
  type Device3DPlacement,
  type LightingMode3D,
  type Rack3DPlacement,
  type Viewer3DEntityType,
  type Viewer3DEntityUserData,
} from './types';

export interface DatacenterLights3D {
  ambient: THREE.AmbientLight;
  hemi: THREE.HemisphereLight;
  keyLight: THREE.DirectionalLight;
  fillLight: THREE.DirectionalLight;
}

export interface DatacenterEnvironment3D {
  group: THREE.Group;
  lights: DatacenterLights3D;
  updateLighting: (mode: LightingMode3D) => void;
  dispose: () => void;
}

export interface BuildRacks3DOptions {
  selectedType?: Viewer3DEntityType | null;
  selectedId?: string | null;
  doorsOpen?: boolean;
}

export interface BuiltRacksAndDevices3D {
  group: THREE.Group;
  rackPlacements: Rack3DPlacement[];
  rackPlacementsById: Map<string, Rack3DPlacement>;
  devicePlacementsById: Map<string, Device3DPlacement>;
  depthOverflowIssues: DepthOverflowIssue[];
  doorPivots: THREE.Group[];
  railHolesMesh: THREE.InstancedMesh | null;
  portsMesh: THREE.InstancedMesh | null;
  ledsMesh: THREE.InstancedMesh | null;
  setDoorsOpen: (open: boolean) => void;
  getDoorsOpen: () => boolean;
  setSelection: (type: Viewer3DEntityType | null, id: string | null) => void;
  dispose: () => void;
}

interface PortInstanceSpec {
  position: THREE.Vector3;
  scale: THREE.Vector3;
  color: THREE.Color;
}

interface LedInstanceSpec {
  position: THREE.Vector3;
  scale: THREE.Vector3;
  color: THREE.Color;
}

interface DeviceSelectionTarget {
  group: THREE.Group;
  material: THREE.MeshStandardMaterial;
  baseEmissive: number;
  baseEmissiveIntensity: number;
  width: number;
  height: number;
  depth: number;
}

interface RackSelectionTarget {
  group: THREE.Group;
  material: THREE.MeshStandardMaterial;
  baseEmissive: number;
  baseEmissiveIntensity: number;
  width: number;
  height: number;
  depth: number;
  centerY: number;
}

const PASSIVE_CATEGORIES = new Set<DeviceCategory>(['blank', 'accessory', 'organizer']);
const DOOR_OPEN_ANGLE_RAD = -Math.PI * 0.65;
const SELECTION_EMISSIVE_HEX = 0x38bdf8;
const DEPTH_OVERFLOW_COLOR_HEX = 0xef4444;

function getCategoryChassisColor(category: DeviceCategory): number {
  switch (category) {
    case 'switch':
    case 'fiber-switch':
      return 0x243248;
    case 'router':
      return 0x334155;
    case 'server':
      return 0x1e293b;
    case 'patch-panel':
    case 'patch':
    case 'fiber':
      return 0x18202c;
    case 'pdu':
      return 0x27272a;
    default:
      return 0x2c3440;
  }
}

function getPortTypeColorHex(portType: PortType): number {
  switch (portType) {
    case 'sfp':
    case 'sfp+':
    case 'sfp28':
    case 'dac':
      return 0x0284c7;
    case 'qsfp+':
    case 'qsfp28':
      return 0x64748b;
    case 'lc':
    case 'sc':
    case 'mpo':
      return 0x0ea5e9;
    case 'c13':
    case 'c14':
    case 'c19':
    case 'c20':
      return 0x1e293b;
    case 'terminal':
      return 0x475569;
    case 'rj45':
    default:
      return 0x334155;
  }
}

function disposeMaterial(
  material: THREE.Material,
  disposedMaterials: Set<THREE.Material>,
  disposedTextures: Set<THREE.Texture>
): void {
  if (disposedMaterials.has(material)) return;
  for (const [, value] of Object.entries(material)) {
    if (value instanceof THREE.Texture && !disposedTextures.has(value)) {
      value.dispose();
      disposedTextures.add(value);
    }
  }
  material.dispose();
  disposedMaterials.add(material);
}

/**
 * Safely traverses a Three.js object tree and disposes all unique BufferGeometry,
 * Material, Texture, and InstancedMesh resources without duplicating calls on shared assets.
 */
export function disposeObjectTree(root: THREE.Object3D): void {
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  const disposedMaterials = new Set<THREE.Material>();
  const disposedTextures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      obj.dispose();
    }
    if ('geometry' in obj && obj.geometry instanceof THREE.BufferGeometry) {
      if (!disposedGeometries.has(obj.geometry)) {
        obj.geometry.dispose();
        disposedGeometries.add(obj.geometry);
      }
    }
    if ('material' in obj && obj.material) {
      const matField = obj.material;
      if (Array.isArray(matField)) {
        for (const mat of matField) {
          if (mat instanceof THREE.Material) {
            disposeMaterial(mat, disposedMaterials, disposedTextures);
          }
        }
      } else if (matField instanceof THREE.Material) {
        disposeMaterial(matField, disposedMaterials, disposedTextures);
      }
    }
  });
}

/**
 * Builds the 3D datacenter floor, metric grid, and configurable studio/datacenter lighting rig.
 */
export function buildDatacenterEnvironment(mode: LightingMode3D = 'studio'): DatacenterEnvironment3D {
  const group = new THREE.Group();
  group.name = 'datacenter_environment';

  const floorSize = 180;
  const floorGeo = new THREE.PlaneGeometry(floorSize, floorSize);
  const floorMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.45,
    metalness: 0.5,
  });
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.name = 'datacenter_floor';
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.receiveShadow = true;
  group.add(floorMesh);

  const grid = new THREE.GridHelper(floorSize, 90, 0x334155, 0x1e293b);
  grid.name = 'datacenter_grid';
  grid.position.y = 0.01;
  const gridMaterials = Array.isArray(grid.material) ? grid.material : [grid.material];
  for (const gm of gridMaterials) {
    gm.transparent = true;
    gm.opacity = 0.28;
  }
  group.add(grid);

  const ambient = new THREE.AmbientLight(0xffffff, 1.4);
  ambient.name = 'env_ambient_light';
  group.add(ambient);

  const hemi = new THREE.HemisphereLight(0xe2e8f0, 0x1e293b, 1.3);
  hemi.name = 'env_hemi_light';
  hemi.position.set(0, 35, 0);
  group.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
  keyLight.name = 'env_key_light';
  keyLight.position.set(18, 32, 24);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 1;
  keyLight.shadow.camera.far = 100;
  group.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0x93c5fd, 1.2);
  fillLight.name = 'env_fill_light';
  fillLight.position.set(-20, 18, -22);
  group.add(fillLight);

  const lights: DatacenterLights3D = { ambient, hemi, keyLight, fillLight };

  const updateLighting = (nextMode: LightingMode3D): void => {
    if (nextMode === 'datacenter') {
      ambient.color.setHex(0xcbd5e1);
      ambient.intensity = 0.9;
      hemi.color.setHex(0x60a5fa);
      hemi.groundColor.setHex(0x090d16);
      hemi.intensity = 1.0;
      keyLight.color.setHex(0xe0f2fe);
      keyLight.intensity = 1.8;
      fillLight.color.setHex(0x38bdf8);
      fillLight.intensity = 1.1;
      floorMat.color.setHex(0x080d18);
      for (const gm of gridMaterials) {
        gm.opacity = 0.2;
      }
    } else {
      ambient.color.setHex(0xffffff);
      ambient.intensity = 1.45;
      hemi.color.setHex(0xf1f5f9);
      hemi.groundColor.setHex(0x1e293b);
      hemi.intensity = 1.35;
      keyLight.color.setHex(0xffffff);
      keyLight.intensity = 2.4;
      fillLight.color.setHex(0x93c5fd);
      fillLight.intensity = 1.25;
      floorMat.color.setHex(0x0f172a);
      for (const gm of gridMaterials) {
        gm.opacity = 0.3;
      }
    }
  };

  updateLighting(mode);

  return {
    group,
    lights,
    updateLighting,
    dispose: () => {
      disposeObjectTree(group);
    },
  };
}

function createDoorGroup(
  rackId: string,
  side: 'front' | 'rear',
  rackWidthWorld: number,
  rackHeightWorld: number,
  rackDepthWorld: number,
  baseY: number
): THREE.Group {
  const pivot = new THREE.Group();
  pivot.name = `door_pivot_${side}_${rackId}`;
  pivot.userData = { isDoorPivot: true, doorSide: side, rackId };

  const halfW = rackWidthWorld / 2;
  const halfD = rackDepthWorld / 2;
  const doorOffsetZ = 0.05;
  const sign = side === 'front' ? 1 : -1;

  // Front door hinges at left (-halfW, +halfD); rear door hinges at right (+halfW, -halfD)
  pivot.position.set(side === 'front' ? -halfW : halfW, 0, sign * (halfD + doorOffsetZ));

  const panelW = Math.max(0.4, rackWidthWorld - 0.16);
  const panelH = Math.max(0.5, rackHeightWorld);
  const panelCenterX = side === 'front' ? halfW : -halfW;
  const panelCenterY = baseY + panelH / 2;

  const panelGeo = new THREE.BoxGeometry(panelW, panelH, 0.04);
  const panelMat = new THREE.MeshStandardMaterial({
    color: side === 'front' ? 0x93c5fd : 0x1e293b,
    metalness: side === 'front' ? 0.15 : 0.7,
    roughness: side === 'front' ? 0.15 : 0.45,
    transparent: true,
    opacity: side === 'front' ? 0.14 : 0.28,
    depthWrite: false,
  });
  const panelMesh = new THREE.Mesh(panelGeo, panelMat);
  panelMesh.name = `door_panel_${side}_${rackId}`;
  panelMesh.position.set(panelCenterX, panelCenterY, 0);
  panelMesh.userData = { isDoor: true, doorSide: side, rackId };
  pivot.add(panelMesh);

  const handleGeo = new THREE.BoxGeometry(0.1, Math.min(1.6, panelH * 0.22), 0.12);
  const handleMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    metalness: 0.75,
    roughness: 0.3,
  });
  const handleMesh = new THREE.Mesh(handleGeo, handleMat);
  handleMesh.position.set(
    side === 'front' ? rackWidthWorld - 0.28 : -(rackWidthWorld - 0.28),
    panelCenterY,
    sign * 0.08
  );
  pivot.add(handleMesh);

  return pivot;
}

/**
 * Builds multi-rack 3D enclosures, hinged front/rear doors, InstancedMesh EIA rail holes,
 * InstancedMesh device ports and status LEDs, device chassis meshes, and rear depth-overflow warnings.
 */
export function buildRacksAndDevices3D(
  racks: readonly RackModel[],
  catalogResolver: CatalogResolver,
  options: BuildRacks3DOptions = {}
): BuiltRacksAndDevices3D {
  const group = new THREE.Group();
  group.name = 'racks_and_devices_3d';

  const rackPlacements = computeRack3DPlacements(racks);
  const rackPlacementsById = new Map<string, Rack3DPlacement>();
  const devicePlacementsById = new Map<string, Device3DPlacement>();
  const depthOverflowIssues: DepthOverflowIssue[] = [];
  const doorPivots: THREE.Group[] = [];

  const railHoleMatrices: THREE.Matrix4[] = [];
  const portInstances: PortInstanceSpec[] = [];
  const ledInstances: LedInstanceSpec[] = [];

  const rackSelectionTargets = new Map<string, RackSelectionTarget>();
  const deviceSelectionTargets = new Map<string, DeviceSelectionTarget>();

  const uHeightWorld = U_HEIGHT_M * WORLD_SCALE;
  const railInsetWorld = RAIL_INSET_M * WORLD_SCALE;
  const plinthHeightWorld = BASE_PLINTH_M * WORLD_SCALE;

  // Shared materials & geometries reused across static rack parts
  const railMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.75, roughness: 0.4 });
  const sideMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    metalness: 0.65,
    roughness: 0.45,
    transparent: true,
    opacity: 0.35,
  });
  const earMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.85, roughness: 0.25 });

  let maxRackTopY = plinthHeightWorld;

  const dummyMatrix = new THREE.Matrix4();
  const holeFractions = [0.22, 0.5, 0.78];

  for (let rIdx = 0; rIdx < racks.length; rIdx++) {
    const rack = racks[rIdx];
    const rackPlacement = rackPlacements[rIdx];
    if (!rack || !rackPlacement) continue;

    rackPlacementsById.set(rack.id, rackPlacement);

    const rackW = rackPlacement.widthM * WORLD_SCALE;
    const rackH = rackPlacement.heightM * WORLD_SCALE;
    const rackD = rackPlacement.depthM * WORLD_SCALE;
    const halfW = rackW / 2;
    const halfD = rackD / 2;
    const rackTopY = rackPlacement.baseY + rackH;
    if (rackTopY > maxRackTopY) maxRackTopY = rackTopY;

    const rackGroup = new THREE.Group();
    rackGroup.name = `rack_${rack.id}`;
    rackGroup.position.set(rackPlacement.centerX, 0, 0);
    const rackUserData: Viewer3DEntityUserData = {
      entityType: 'rack',
      entityId: rack.id,
      rackId: rack.id,
    };
    rackGroup.userData = rackUserData;

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x262f3b,
      metalness: 0.78,
      roughness: 0.34,
    });

    const roofThickness = 0.16;
    const pillarSize = 0.26;
    const pillarHeight = rackH + plinthHeightWorld * 0.5;
    const pillarGeo = new THREE.BoxGeometry(pillarSize, pillarHeight, pillarSize);
    const pillarOffsetW = halfW - pillarSize / 2;
    const pillarOffsetD = halfD - pillarSize / 2;
    const pillarCenterY = rackPlacement.baseY + rackH / 2;

    const pillarCoords: readonly [number, number, number][] = [
      [-pillarOffsetW, pillarCenterY, -pillarOffsetD],
      [pillarOffsetW, pillarCenterY, -pillarOffsetD],
      [-pillarOffsetW, pillarCenterY, pillarOffsetD],
      [pillarOffsetW, pillarCenterY, pillarOffsetD],
    ];
    for (const [px, py, pz] of pillarCoords) {
      const pillar = new THREE.Mesh(pillarGeo, frameMat);
      pillar.position.set(px, py, pz);
      pillar.castShadow = true;
      pillar.receiveShadow = true;
      pillar.userData = { ...rackUserData };
      rackGroup.add(pillar);
    }

    // Plinth & Roof
    const plinthGeo = new THREE.BoxGeometry(rackW, plinthHeightWorld, rackD);
    const plinth = new THREE.Mesh(plinthGeo, frameMat);
    plinth.position.set(0, plinthHeightWorld / 2, 0);
    plinth.receiveShadow = true;
    plinth.userData = { ...rackUserData };
    rackGroup.add(plinth);

    const roofGeo = new THREE.BoxGeometry(rackW, roofThickness, rackD);
    const roof = new THREE.Mesh(roofGeo, frameMat);
    roof.position.set(0, rackTopY + roofThickness / 2, 0);
    roof.castShadow = true;
    roof.userData = { ...rackUserData };
    rackGroup.add(roof);

    // Clean top header accent bar
    const headerBarGeo = new THREE.BoxGeometry(Math.max(0.4, rackW - 0.5), 0.28, 0.1);
    const headerBarMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.22,
      metalness: 0.6,
      roughness: 0.3,
    });
    const headerBar = new THREE.Mesh(headerBarGeo, headerBarMat);
    headerBar.name = `rack_header_${rack.id}`;
    headerBar.position.set(0, rackTopY + roofThickness + 0.14, halfD - 0.04);
    headerBar.userData = { ...rackUserData };
    rackGroup.add(headerBar);

    // Subtle side enclosure panels
    const sideGeo = new THREE.BoxGeometry(0.04, rackH, Math.max(0.5, rackD - 0.5));
    const sideLeft = new THREE.Mesh(sideGeo, sideMat);
    sideLeft.position.set(-halfW + 0.04, rackPlacement.baseY + rackH / 2, 0);
    rackGroup.add(sideLeft);

    const sideRight = new THREE.Mesh(sideGeo, sideMat);
    sideRight.position.set(halfW - 0.04, rackPlacement.baseY + rackH / 2, 0);
    rackGroup.add(sideRight);

    // 4 Vertical EIA-310-D mounting rails
    const railOffsetX = Math.min(halfW - 0.24, (EIA_FACEPLATE_WIDTH_M * WORLD_SCALE) / 2 - 0.06);
    const railFrontZ = halfD - railInsetWorld;
    const railRearZ = -halfD + railInsetWorld;
    const railGeo = new THREE.BoxGeometry(0.14, rackH, 0.08);
    const railCoords: readonly [number, number][] = [
      [-railOffsetX, railFrontZ],
      [railOffsetX, railFrontZ],
      [-railOffsetX, railRearZ],
      [railOffsetX, railRearZ],
    ];
    for (const [rx, rz] of railCoords) {
      const rail = new THREE.Mesh(railGeo, railMat);
      rail.position.set(rx, rackPlacement.baseY + rackH / 2, rz);
      rail.userData = { ...rackUserData };
      rackGroup.add(rail);
    }

    // Collect world-space transforms for EIA-310-D mounting holes (3 holes per U per rail)
    for (let u = 1; u <= rackPlacement.totalU; u++) {
      const uBottomY = rackPlacement.baseY + (u - 1) * uHeightWorld;
      for (const frac of holeFractions) {
        const holeY = uBottomY + frac * uHeightWorld;
        for (const [rx, rz] of railCoords) {
          const zBias = rz >= 0 ? 0.042 : -0.042;
          dummyMatrix.makeTranslation(rackPlacement.centerX + rx, holeY, rz + zBias);
          railHoleMatrices.push(dummyMatrix.clone());
        }
      }
    }

    // Hinged front & rear doors
    const frontDoor = createDoorGroup(rack.id, 'front', rackW, rackH, rackD, rackPlacement.baseY);
    const rearDoor = createDoorGroup(rack.id, 'rear', rackW, rackH, rackD, rackPlacement.baseY);
    rackGroup.add(frontDoor, rearDoor);
    doorPivots.push(frontDoor, rearDoor);

    rackSelectionTargets.set(rack.id, {
      group: rackGroup,
      material: frameMat,
      baseEmissive: 0x000000,
      baseEmissiveIntensity: 0,
      width: rackW + 0.08,
      height: rackH + plinthHeightWorld + roofThickness,
      depth: rackD + 0.08,
      centerY: (rackH + plinthHeightWorld + roofThickness) / 2,
    });

    // Mounted devices inside this rack
    for (const dev of rack.devices) {
      const catalogItem = catalogResolver(dev.catalogId);
      const devPlacement = computeDevice3DPlacement(rackPlacement, dev, catalogItem);
      devicePlacementsById.set(dev.instanceId, devPlacement);

      const chassisW = devPlacement.chassisWidthM * WORLD_SCALE;
      const profile = mechanics(catalogItem);
      // The mounting envelope still anchors the ports and cable endpoints.
      const chassisH = devPlacement.bodyHeightM
        ? devPlacement.bodyHeightM * WORLD_SCALE
        : Math.max(0.12, devPlacement.chassisHeightM * WORLD_SCALE - 0.015);
      const chassisD = devPlacement.chassisDepthM * WORLD_SCALE;
      const innerChassisW = devPlacement.bodyWidthM
        ? devPlacement.bodyWidthM * WORLD_SCALE
        : Math.max(0.2, chassisW - 0.4);
      const centerZ = (devPlacement.frontZ + devPlacement.rearZ) / 2;
      const category: DeviceCategory = catalogItem?.category ?? 'switch';

      const deviceGroup = new THREE.Group();
      deviceGroup.name = `device_${dev.instanceId}`;
      deviceGroup.position.set(0, devPlacement.centerY, centerZ);

      const devUserData: Viewer3DEntityUserData = {
        entityType: 'device',
        entityId: dev.instanceId,
        rackId: rack.id,
      };
      deviceGroup.userData = devUserData;

      const chassisMat = new THREE.MeshStandardMaterial({
        color: getCategoryChassisColor(category),
        metalness: 0.46,
        roughness: 0.44,
      });
      const chassisGeo = new THREE.BoxGeometry(innerChassisW, chassisH, chassisD);
      const chassisMesh = new THREE.Mesh(chassisGeo, chassisMat);
      chassisMesh.name = `chassis_${dev.instanceId}`;
      chassisMesh.castShadow = true;
      chassisMesh.receiveShadow = true;
      chassisMesh.userData = { ...devUserData };
      deviceGroup.add(chassisMesh);

      // 19" mounting ears
      const earW = (chassisW - innerChassisW) / 2;
      const earGeo = new THREE.BoxGeometry(earW, chassisH, 0.05);
      const earZ = devPlacement.face === 'front' ? chassisD / 2 - 0.025 : -chassisD / 2 + 0.025;
      const leftEar = new THREE.Mesh(earGeo, earMat);
      leftEar.position.set(-innerChassisW / 2 - earW / 2, 0, earZ);
      leftEar.userData = { ...devUserData };
      deviceGroup.add(leftEar);

      const rightEar = new THREE.Mesh(earGeo, earMat);
      rightEar.position.set(innerChassisW / 2 + earW / 2, 0, earZ);
      rightEar.userData = { ...devUserData };
      deviceGroup.add(rightEar);

      // Front/Rear bezel plate
      const bezelGeo = new THREE.BoxGeometry(innerChassisW, chassisH, 0.025);
      const bezelMat = new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        metalness: 0.6,
        roughness: 0.35,
      });
      const bezelMesh = new THREE.Mesh(bezelGeo, bezelMat);
      bezelMesh.position.set(0, 0, devPlacement.face === 'front' ? chassisD / 2 + 0.012 : -chassisD / 2 - 0.012);
      bezelMesh.userData = { ...devUserData };
      deviceGroup.add(bezelMesh);

      deviceSelectionTargets.set(dev.instanceId, {
        group: deviceGroup,
        material: chassisMat,
        baseEmissive: 0x000000,
        baseEmissiveIntensity: 0,
        width: chassisW + 0.06,
        height: chassisH + 0.04,
        depth: chassisD + 0.08,
      });

      rackGroup.add(deviceGroup);

      // Depth overflow detection & translucent crimson rear protrusion warning volume
      const deviceDepthMm = devPlacement.chassisDepthM*1000;
      const rackDepthMm = rack.depthMm > 0 ? rack.depthMm : 1000;

      if (deviceDepthMm > rackDepthMm) {
        const overflowMm = deviceDepthMm - rackDepthMm;
        depthOverflowIssues.push({
          rackId: rack.id,
          rackName: rack.name,
          deviceInstanceId: dev.instanceId,
          deviceLabel: dev.customLabel || catalogItem?.name || dev.catalogId,
          deviceDepthMm,
          rackDepthMm,
          overflowMm,
        });

        const overflowDepthWorld = (overflowMm / 1000) * WORLD_SCALE;
        const overflowGeo = new THREE.BoxGeometry(innerChassisW, chassisH, overflowDepthWorld);
        const overflowMat = new THREE.MeshBasicMaterial({
          color: DEPTH_OVERFLOW_COLOR_HEX,
          transparent: true,
          opacity: 0.35,
          depthWrite: false,
        });
        const overflowMesh = new THREE.Mesh(overflowGeo, overflowMat);
        overflowMesh.name = `depth_overflow_${dev.instanceId}`;
        const overflowCenterZ =
          devPlacement.face === 'front'
            ? -halfD - overflowDepthWorld / 2
            : halfD + overflowDepthWorld / 2;
        overflowMesh.position.set(0, devPlacement.centerY, overflowCenterZ);
        overflowMesh.userData = {
          entityType: 'device',
          entityId: dev.instanceId,
          rackId: rack.id,
          isDepthOverflow: true,
          overflowMm,
        } satisfies Viewer3DEntityUserData;

        // Wireframe outline child for high visibility against dark datacenter background
        const edgesGeo = new THREE.EdgesGeometry(overflowGeo);
        const edgesMat = new THREE.LineBasicMaterial({
          color: DEPTH_OVERFLOW_COLOR_HEX,
          transparent: true,
          opacity: 0.9,
        });
        const wireframeEdges = new THREE.LineSegments(edgesGeo, edgesMat);
        overflowMesh.add(wireframeEdges);

        rackGroup.add(overflowMesh);
      }

      // Parametric ports & LEDs collected into global InstancedMeshes
      const uHeight = Math.max(1, dev.uHeight || catalogItem?.u || 1);
      const frontPorts = computeParametricPortGeometry(catalogItem?.ports ?? [], uHeight, {
        preserveExisting: true,
        category,
        defaultFacing: 'front',
      });
      const rearPorts = computeParametricPortGeometry(catalogItem?.rearPorts ?? [], uHeight, {
        preserveExisting: true,
        category,
        defaultFacing: 'rear',
      });
      const allPorts = [...frontPorts, ...rearPorts];

      // Share the existing instanced housing batch, including the fan grilles.
      const side=dev.face==='rear'?1:-1;
      const back=side===1?devPlacement.frontZ:devPlacement.rearZ;
      if(profile)for(const bay of profile.bays){
        const x=devPlacement.centerX+side*(bay.x-.5)*innerChassisW;
        const width=bay.width*innerChassisW;
        const block=(dx:number,y:number,w:number,h:number,z:number,color:number)=>portInstances.push({
          position:new THREE.Vector3(x+dx,devPlacement.centerY+y,back+side*z),
          scale:new THREE.Vector3(w,h,.012),color:new THREE.Color(color)});
        block(0,0,width,chassisH*.88,.007,0x657481);
        block(0,0,width*.85,chassisH*.72,.014,0x141c23);
        if(bay.kind==='Fan')for(let i=-3;i<=3;i++)block(0,i*.038,width*(.78-.025*i*i),.013,.024,0x86949f);
        else block(0,-chassisH*.32,width*.7,.023,.025,0xb5c1cb);
      }
      for (const port of allPorts) {
        const rear=profile?(port.facing==='rear')!==(dev.face==='rear'):port.facing==='rear';
        const portX = devPlacement.centerX + (port.xPct - 0.5) * (profile?innerChassisW:chassisW)*(profile&&rear?-1:1);
        const portY = devPlacement.centerY + (0.5 - port.yPct) * chassisH;
        const isRearPort = rear;
        const portZ = isRearPort ? devPlacement.rearZ - 0.025 : devPlacement.frontZ + 0.025;
        const portW = Math.max(0.05, port.widthPct * chassisW * 0.9);
        const portH = Math.max(0.05, port.heightPct * chassisH * 0.85);

        portInstances.push({
          position: new THREE.Vector3(portX, portY, portZ),
          scale: new THREE.Vector3(portW, portH, 0.045),
          color: new THREE.Color(getPortTypeColorHex(port.type)),
        });

        const ledOffsetZ = isRearPort ? -0.022 : 0.022;
        const isOptical =
          port.type === 'sfp' ||
          port.type === 'sfp+' ||
          port.type === 'sfp28' ||
          port.type === 'qsfp+' ||
          port.type === 'qsfp28' ||
          port.type === 'lc' ||
          port.type === 'sc' ||
          port.type === 'mpo';
        ledInstances.push({
          position: new THREE.Vector3(portX - portW * 0.32, portY + portH * 0.34, portZ + ledOffsetZ),
          scale: new THREE.Vector3(0.45, 0.45, 0.6),
          color: new THREE.Color(isOptical ? 0x00d2ff : 0x22c55e),
        });
      }

      if (!PASSIVE_CATEGORIES.has(category)) {
        const bezelZ = devPlacement.face === 'front' ? devPlacement.frontZ + 0.032 : devPlacement.rearZ - 0.032;
        const bezelLeftX = devPlacement.centerX - innerChassisW / 2 + 0.14;
        const bezelTopY = devPlacement.centerY + chassisH * 0.25;
        ledInstances.push(
          {
            position: new THREE.Vector3(bezelLeftX, bezelTopY, bezelZ),
            scale: new THREE.Vector3(1, 1, 1),
            color: new THREE.Color(0x00e5ff),
          },
          {
            position: new THREE.Vector3(bezelLeftX + 0.08, bezelTopY, bezelZ),
            scale: new THREE.Vector3(1, 1, 1),
            color: new THREE.Color(0x22c55e),
          }
        );
      }
    }

    group.add(rackGroup);
  }

  // Overhead cable ladder tray for multi-rack topologies
  if (racks.length > 1 && rackPlacements.length > 1) {
    const first = rackPlacements[0]!;
    const last = rackPlacements[rackPlacements.length - 1]!;
    const leftEdge = first.centerX - (first.widthM * WORLD_SCALE) / 2;
    const rightEdge = last.centerX + (last.widthM * WORLD_SCALE) / 2;
    const traySpan = rightEdge - leftEdge + RACK_GAP_M * WORLD_SCALE;
    const trayCenterX = (leftEdge + rightEdge) / 2;
    const trayY = maxRackTopY + 0.55;

    const trayGroup = new THREE.Group();
    trayGroup.name = 'overhead_cable_tray';
    const trayMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.8, roughness: 0.3 });
    const railGeo = new THREE.BoxGeometry(traySpan, 0.08, 0.08);

    const frontRail = new THREE.Mesh(railGeo, trayMat);
    frontRail.position.set(trayCenterX, trayY, 0.9);
    trayGroup.add(frontRail);

    const rearRail = new THREE.Mesh(railGeo, trayMat);
    rearRail.position.set(trayCenterX, trayY, -0.9);
    trayGroup.add(rearRail);

    group.add(trayGroup);
  }

  // Single InstancedMesh for ALL EIA-310-D rail mounting holes across ALL racks
  let railHolesMesh: THREE.InstancedMesh | null = null;
  if (railHoleMatrices.length > 0) {
    const holeGeo = new THREE.BoxGeometry(0.06, 0.06, 0.03);
    const holeMat = new THREE.MeshBasicMaterial({ color: 0x0b1016 });
    railHolesMesh = new THREE.InstancedMesh(holeGeo, holeMat, railHoleMatrices.length);
    railHolesMesh.name = 'eia_rail_holes_instanced';
    railHolesMesh.frustumCulled = false;
    for (let i = 0; i < railHoleMatrices.length; i++) {
      railHolesMesh.setMatrixAt(i, railHoleMatrices[i]!);
    }
    railHolesMesh.instanceMatrix.needsUpdate = true;
    group.add(railHolesMesh);
  }

  // Single InstancedMesh for ALL device port housings across ALL mounted devices
  let portsMesh: THREE.InstancedMesh | null = null;
  if (portInstances.length > 0) {
    const portGeo = new THREE.BoxGeometry(1, 1, 1);
    const portMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      metalness: 0.72,
      roughness: 0.3,
    });
    portsMesh = new THREE.InstancedMesh(portGeo, portMat, portInstances.length);
    portsMesh.name = 'device_ports_instanced';
    portsMesh.frustumCulled = false;

    const identityQuat = new THREE.Quaternion();
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < portInstances.length; i++) {
      const spec = portInstances[i]!;
      matrix.compose(spec.position, identityQuat, spec.scale);
      portsMesh.setMatrixAt(i, matrix);
      portsMesh.setColorAt(i, spec.color);
    }
    portsMesh.instanceMatrix.needsUpdate = true;
    if (portsMesh.instanceColor) portsMesh.instanceColor.needsUpdate = true;
    group.add(portsMesh);
  }

  // Single InstancedMesh for ALL status LEDs across ALL mounted devices
  let ledsMesh: THREE.InstancedMesh | null = null;
  if (ledInstances.length > 0) {
    const ledGeo = new THREE.BoxGeometry(0.04, 0.04, 0.025);
    const ledMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x22c55e,
      emissiveIntensity: 0.7,
      roughness: 0.25,
    });
    ledsMesh = new THREE.InstancedMesh(ledGeo, ledMat, ledInstances.length);
    ledsMesh.name = 'device_leds_instanced';
    ledsMesh.frustumCulled = false;

    const identityQuat = new THREE.Quaternion();
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < ledInstances.length; i++) {
      const spec = ledInstances[i]!;
      matrix.compose(spec.position, identityQuat, spec.scale);
      ledsMesh.setMatrixAt(i, matrix);
      ledsMesh.setColorAt(i, spec.color);
    }
    ledsMesh.instanceMatrix.needsUpdate = true;
    if (ledsMesh.instanceColor) ledsMesh.instanceColor.needsUpdate = true;
    group.add(ledsMesh);
  }

  // Door open/close state controller without rebuilding scene
  let doorsOpenState = Boolean(options.doorsOpen);
  const setDoorsOpen = (open: boolean): void => {
    doorsOpenState = Boolean(open);
    const targetRotationY = doorsOpenState ? DOOR_OPEN_ANGLE_RAD : 0;
    for (const pivot of doorPivots) {
      pivot.rotation.y = targetRotationY;
    }
  };
  setDoorsOpen(doorsOpenState);

  // Selection highlight state controller without rebuilding scene
  let selectionOutline: THREE.LineSegments | null = null;
  let activeSelectedDeviceId: string | null = null;
  let activeSelectedRackId: string | null = null;

  const clearSelection = (): void => {
    if (activeSelectedDeviceId) {
      const prevDev = deviceSelectionTargets.get(activeSelectedDeviceId);
      if (prevDev) {
        prevDev.material.emissive.setHex(prevDev.baseEmissive);
        prevDev.material.emissiveIntensity = prevDev.baseEmissiveIntensity;
      }
      activeSelectedDeviceId = null;
    }
    if (activeSelectedRackId) {
      const prevRack = rackSelectionTargets.get(activeSelectedRackId);
      if (prevRack) {
        prevRack.material.emissive.setHex(prevRack.baseEmissive);
        prevRack.material.emissiveIntensity = prevRack.baseEmissiveIntensity;
      }
      activeSelectedRackId = null;
    }
    if (selectionOutline) {
      if (selectionOutline.parent) {
        selectionOutline.parent.remove(selectionOutline);
      }
      disposeObjectTree(selectionOutline);
      selectionOutline = null;
    }
  };

  const setSelection = (type: Viewer3DEntityType | null, id: string | null): void => {
    clearSelection();
    if (!type || !id) return;

    if (type === 'device') {
      const target = deviceSelectionTargets.get(id);
      if (!target) return;
      target.material.emissive.setHex(SELECTION_EMISSIVE_HEX);
      target.material.emissiveIntensity = 0.45;
      activeSelectedDeviceId = id;

      const boxGeo = new THREE.BoxGeometry(target.width, target.height, target.depth);
      const edges = new THREE.EdgesGeometry(boxGeo);
      boxGeo.dispose();
      const lineMat = new THREE.LineBasicMaterial({
        color: SELECTION_EMISSIVE_HEX,
        transparent: true,
        opacity: 0.95,
      });
      selectionOutline = new THREE.LineSegments(edges, lineMat);
      selectionOutline.name = '__selection_outline__';
      target.group.add(selectionOutline);
      return;
    }

    if (type === 'rack') {
      const target = rackSelectionTargets.get(id);
      if (!target) return;
      target.material.emissive.setHex(SELECTION_EMISSIVE_HEX);
      target.material.emissiveIntensity = 0.35;
      activeSelectedRackId = id;

      const boxGeo = new THREE.BoxGeometry(target.width, target.height, target.depth);
      const edges = new THREE.EdgesGeometry(boxGeo);
      boxGeo.dispose();
      const lineMat = new THREE.LineBasicMaterial({
        color: SELECTION_EMISSIVE_HEX,
        transparent: true,
        opacity: 0.9,
      });
      selectionOutline = new THREE.LineSegments(edges, lineMat);
      selectionOutline.name = '__selection_outline__';
      selectionOutline.position.set(0, target.centerY, 0);
      target.group.add(selectionOutline);
    }
  };

  setSelection(options.selectedType ?? null, options.selectedId ?? null);

  return {
    group,
    rackPlacements,
    rackPlacementsById,
    devicePlacementsById,
    depthOverflowIssues,
    doorPivots,
    railHolesMesh,
    portsMesh,
    ledsMesh,
    setDoorsOpen,
    getDoorsOpen: () => doorsOpenState,
    setSelection,
    dispose: () => {
      clearSelection();
      disposeObjectTree(group);
    },
  };
}
