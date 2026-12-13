import {extraWatts} from './hardware';
// ============================================================================
// Pure Headless Rack & Project Power Budget Engine
// Computes Watts, Amps (default 230V), BTU/h (W * 3.41214), PDU utilization,
// dual-PSU redundancy awareness, and load threshold status (ok/warn/critical).
// Zero DOM / browser / global references.
// ============================================================================

import type {
  CableRun,
  DeviceCatalogItem,
  DeviceInstance,
  ProjectModel,
  RackModel,
} from '../types';
import {
  CatalogResolverInput,
  isPassivePatchPanel,
  isPowerPortType,
  normalizeCatalogResolver,
} from './networkRules';

export const BTU_PER_WATT = 3.41214;
export const DEFAULT_VOLTAGE_V = 230;
export const DEFAULT_POWER_FACTOR = 1.0;
export const DEFAULT_WARN_UTILIZATION_PCT = 75;
export const DEFAULT_CRITICAL_UTILIZATION_PCT = 90;

export type PowerLoadStatus = 'ok' | 'warn' | 'critical';

export type PsuRedundancyStatus =
  | 'redundant'
  | 'single-pdu-dual-feed'
  | 'degraded'
  | 'unconnected'
  | 'single-psu';

export interface PowerBudgetOptions {
  /** Nominal AC line voltage in Volts (default: 230V) */
  voltageV?: number;
  /** Power factor cos(phi) in (0, 1] (default: 1.0) */
  powerFactor?: number;
  /** Utilization % threshold for 'warn' status (default: 75) */
  warnThresholdPct?: number;
  /** Utilization % threshold for 'critical' status (default: 90) */
  criticalThresholdPct?: number;
  /** Optional cable list for tracing PSU-to-PDU feed redundancy */
  cables?: readonly CableRun[];
  /** Optional fallback rack power limit in Watts if no PDU is installed */
  fallbackRackPowerLimitWatts?: number;
}

export interface DevicePowerSummary {
  instanceId: string;
  catalogId: string;
  label: string;
  watts: number;
  amps: number;
  btuPerHour: number;
  hasDualPsu: boolean;
  psuCount: number;
  connectedPsuCount: number;
  connectedPduIds: string[];
  redundancyStatus: PsuRedundancyStatus;
  powerKnown: boolean;
}

export interface PduPowerSummary {
  instanceId: string;
  catalogId: string;
  label: string;
  capacityWatts: number;
  capacityAmps: number;
  connectedLoadWatts: number;
  utilizationPct: number | null;
  status: PowerLoadStatus;
}

export interface RackPowerBudget {
  rackId: string;
  rackName: string;
  voltageV: number;
  powerFactor: number;
  totalWatts: number;
  totalAmps: number;
  totalBtuPerHour: number;
  pduCount: number;
  pduCapacityWatts: number;
  redundantPduCapacityWatts: number;
  pduUtilizationPct: number | null;
  failoverUtilizationPct: number | null;
  isOverloaded: boolean;
  redundancyFailoverSafe: boolean;
  dualPsuDeviceCount: number;
  singlePsuDeviceCount: number;
  status: PowerLoadStatus;
  devices: DevicePowerSummary[];
  pdus: PduPowerSummary[];
  unknownPowerDeviceIds: string[];
}

export interface ProjectPowerBudget {
  voltageV: number;
  powerFactor: number;
  totalWatts: number;
  totalAmps: number;
  totalBtuPerHour: number;
  totalPduCapacityWatts: number;
  overallPduUtilizationPct: number | null;
  status: PowerLoadStatus;
  racks: RackPowerBudget[];
  overloadedRackIds: string[];
  warnRackIds: string[];
}

const PASSIVE_ZERO_WATT_CATEGORIES = new Set<string>([
  'patch-panel',
  'patch',
  'fiber',
  'organizer',
  'accessory',
  'blank',
  'shelf',
  'drawer',
]);

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolveVoltage(voltageV?: number): number {
  if (typeof voltageV === 'number' && Number.isFinite(voltageV) && voltageV > 0) {
    return voltageV;
  }
  return DEFAULT_VOLTAGE_V;
}

function resolvePowerFactor(powerFactor?: number): number {
  if (typeof powerFactor === 'number' && Number.isFinite(powerFactor) && powerFactor > 0 && powerFactor <= 1) {
    return powerFactor;
  }
  return DEFAULT_POWER_FACTOR;
}

function classifyUtilization(
  utilizationPct: number | null,
  warnThresholdPct: number,
  criticalThresholdPct: number
): PowerLoadStatus {
  if (utilizationPct === null) return 'ok';
  if (utilizationPct >= criticalThresholdPct) return 'critical';
  if (utilizationPct >= warnThresholdPct) return 'warn';
  return 'ok';
}

function worstStatus(a: PowerLoadStatus, b: PowerLoadStatus): PowerLoadStatus {
  const rank: Record<PowerLoadStatus, number> = { ok: 0, warn: 1, critical: 2 };
  return rank[a] >= rank[b] ? a : b;
}

function countPowerInlets(catalogItem?: DeviceCatalogItem): number {
  if (!catalogItem) return 0;
  const allPorts = [...(catalogItem.ports ?? []), ...(catalogItem.rearPorts ?? [])];
  return allPorts.filter((p) => {
    const t = String(p.type).toLowerCase();
    return t === 'c14' || t === 'c20';
  }).length;
}

function isPassiveZeroWattDevice(catalogItem?: DeviceCatalogItem, catalogId?: string): boolean {
  if (!catalogItem) return false;
  if (PASSIVE_ZERO_WATT_CATEGORIES.has(catalogItem.category)) return true;
  return isPassivePatchPanel(catalogItem, catalogId);
}

function isPowerCable(cable: CableRun, pduSet: ReadonlySet<string>): boolean {
  if (cable.category === 'power') return true;
  return pduSet.has(cable.from.deviceInstanceId) || pduSet.has(cable.to.deviceInstanceId);
}

function isDevicePdu(catalogItem?: DeviceCatalogItem): boolean {
  return catalogItem?.category === 'pdu';
}

/**
 * Calculates watts, amps, BTU/h, PDU utilization, dual-PSU redundancy status,
 * and load threshold status for a single rack.
 */
export function calculateRackPowerBudget(
  rack: RackModel,
  catalogResolver?: CatalogResolverInput,
  options: PowerBudgetOptions = {}
): RackPowerBudget {
  const resolve = normalizeCatalogResolver(catalogResolver);
  const voltageV = resolveVoltage(options.voltageV);
  const powerFactor = resolvePowerFactor(options.powerFactor);
  const warnThresholdPct = options.warnThresholdPct ?? DEFAULT_WARN_UTILIZATION_PCT;
  const criticalThresholdPct = options.criticalThresholdPct ?? DEFAULT_CRITICAL_UTILIZATION_PCT;

  const pduEntries: Array<{ device: DeviceInstance; catalog?: DeviceCatalogItem; capacityWatts: number }> = [];
  const loadEntries: Array<{ device: DeviceInstance; catalog?: DeviceCatalogItem }> = [];

  for (const device of rack.devices) {
    const catalog = resolve(device.catalogId);
    if (isDevicePdu(catalog)) {
      const capacity =
        typeof device.powerWatts === 'number' && Number.isFinite(device.powerWatts)
          ? device.powerWatts
          : catalog?.powerWatts ?? 0;
      pduEntries.push({ device, catalog, capacityWatts: Math.max(0, capacity) });
    } else {
      loadEntries.push({ device, catalog });
    }
  }

  const pduIdSet = new Set(pduEntries.map((p) => p.device.instanceId));

  // Map power cable feeds from PDUs to load devices
  const devicePduFeeds = new Map<string, string[]>();
  const pduAssignedWatts = new Map<string, number>();

  if (options.cables && options.cables.length > 0 && pduIdSet.size > 0) {
    for (const cable of options.cables) {
      if (!isPowerCable(cable, pduIdSet)) continue;
      const fromIsPdu = pduIdSet.has(cable.from.deviceInstanceId);
      const toIsPdu = pduIdSet.has(cable.to.deviceInstanceId);
      if (fromIsPdu === toIsPdu) continue;

      const pduId = fromIsPdu ? cable.from.deviceInstanceId : cable.to.deviceInstanceId;
      const loadDeviceId = fromIsPdu ? cable.to.deviceInstanceId : cable.from.deviceInstanceId;

      // Ignore management RJ45 ports on intelligent PDUs if explicitly non-power
      const pduEntry = pduEntries.find((p) => p.device.instanceId === pduId);
      const pduPortId = fromIsPdu ? cable.from.portId : cable.to.portId;
      const pduPort = [...(pduEntry?.catalog?.ports ?? []), ...(pduEntry?.catalog?.rearPorts ?? [])].find(
        (p) => p.id === pduPortId
      );
      if (pduPort && !isPowerPortType(pduPort.type)) continue;

      let feeds = devicePduFeeds.get(loadDeviceId);
      if (!feeds) {
        feeds = [];
        devicePduFeeds.set(loadDeviceId, feeds);
      }
      feeds.push(pduId);
    }
  }

  let totalWatts = 0;
  let dualPsuDeviceCount = 0;
  let singlePsuDeviceCount = 0;
  const unknownPowerDeviceIds: string[] = [];
  const devices: DevicePowerSummary[] = [];

  for (const { device, catalog } of loadEntries) {
    const hasExplicitDeviceWatts =
      typeof device.powerWatts === 'number' && Number.isFinite(device.powerWatts);
    const hasCatalogWatts =
      typeof catalog?.powerWatts === 'number' && Number.isFinite(catalog.powerWatts);
    const isPassive = isPassiveZeroWattDevice(catalog, device.catalogId);

    const powerKnown = hasExplicitDeviceWatts || hasCatalogWatts || isPassive;
    const watts = extraWatts(device)+(hasExplicitDeviceWatts
      ? Math.max(0, device.powerWatts!)
      : hasCatalogWatts
        ? Math.max(0, catalog!.powerWatts!)
        : 0);

    if (!powerKnown) {
      unknownPowerDeviceIds.push(device.instanceId);
    }

    totalWatts += watts;

    const inletCount = countPowerInlets(catalog);
    const hasDualPsu = Boolean(catalog?.dualPsu) || inletCount >= 2;
    const psuCount = hasDualPsu ? Math.max(2, inletCount) : isPassive ? 0 : Math.max(1, inletCount);

    if (!isPassive && (watts > 0 || catalog !== undefined)) {
      if (hasDualPsu) dualPsuDeviceCount += 1;
      else singlePsuDeviceCount += 1;
    }

    const rawFeeds = devicePduFeeds.get(device.instanceId) ?? [];
    const uniquePduIds = Array.from(new Set(rawFeeds));
    const connectedPsuCount = rawFeeds.length;

    // Distribute load across connected PDUs for per-PDU utilization estimates
    if (uniquePduIds.length > 0 && watts > 0) {
      const share = watts / uniquePduIds.length;
      for (const pduId of uniquePduIds) {
        pduAssignedWatts.set(pduId, (pduAssignedWatts.get(pduId) ?? 0) + share);
      }
    }

    let redundancyStatus: PsuRedundancyStatus;
    if (!hasDualPsu) {
      redundancyStatus = 'single-psu';
    } else if (connectedPsuCount === 0) {
      redundancyStatus = 'unconnected';
    } else if (uniquePduIds.length >= 2) {
      redundancyStatus = 'redundant';
    } else if (connectedPsuCount >= 2) {
      redundancyStatus = 'single-pdu-dual-feed';
    } else {
      redundancyStatus = 'degraded';
    }

    const amps = watts / (voltageV * powerFactor);
    const btuPerHour = watts * BTU_PER_WATT;

    devices.push({
      instanceId: device.instanceId,
      catalogId: device.catalogId,
      label: device.customLabel || catalog?.name || device.catalogId,
      watts: round2(watts),
      amps: round2(amps),
      btuPerHour: round2(btuPerHour),
      hasDualPsu,
      psuCount,
      connectedPsuCount,
      connectedPduIds: uniquePduIds,
      redundancyStatus,
      powerKnown,
    });
  }

  const pduCapacityWatts = pduEntries.reduce((sum, p) => sum + p.capacityWatts, 0);
  const maxSinglePduWatts = pduEntries.reduce((max, p) => Math.max(max, p.capacityWatts), 0);
  const redundantPduCapacityWatts =
    pduEntries.length >= 2 ? Math.max(0, pduCapacityWatts - maxSinglePduWatts) : pduCapacityWatts;

  const effectiveLimitWatts =
    pduCapacityWatts > 0
      ? pduCapacityWatts
      : typeof options.fallbackRackPowerLimitWatts === 'number' && options.fallbackRackPowerLimitWatts > 0
        ? options.fallbackRackPowerLimitWatts
        : 0;

  const pduUtilizationPct =
    effectiveLimitWatts > 0 ? round2((totalWatts / effectiveLimitWatts) * 100) : null;

  const failoverUtilizationPct =
    pduEntries.length >= 2 && redundantPduCapacityWatts > 0
      ? round2((totalWatts / redundantPduCapacityWatts) * 100)
      : null;

  const isOverloaded = pduUtilizationPct !== null && pduUtilizationPct > 100;
  const redundancyFailoverSafe =
    pduEntries.length < 2 || failoverUtilizationPct === null || failoverUtilizationPct <= 100;

  const pdus: PduPowerSummary[] = pduEntries.map(({ device, catalog, capacityWatts }) => {
    const connectedLoad = pduAssignedWatts.get(device.instanceId) ?? 0;
    const util = capacityWatts > 0 ? round2((connectedLoad / capacityWatts) * 100) : null;
    return {
      instanceId: device.instanceId,
      catalogId: device.catalogId,
      label: device.customLabel || catalog?.name || device.catalogId,
      capacityWatts: round2(capacityWatts),
      capacityAmps: round2(capacityWatts / (voltageV * powerFactor)),
      connectedLoadWatts: round2(connectedLoad),
      utilizationPct: util,
      status: classifyUtilization(util, warnThresholdPct, criticalThresholdPct),
    };
  });

  let status = classifyUtilization(pduUtilizationPct, warnThresholdPct, criticalThresholdPct);
  if (isOverloaded) {
    status = 'critical';
  } else if (!redundancyFailoverSafe && status === 'ok') {
    status = 'warn';
  }
  for (const pdu of pdus) {
    status = worstStatus(status, pdu.status);
  }

  const totalAmps = totalWatts / (voltageV * powerFactor);
  const totalBtuPerHour = totalWatts * BTU_PER_WATT;

  return {
    rackId: rack.id,
    rackName: rack.name,
    voltageV,
    powerFactor,
    totalWatts: round2(totalWatts),
    totalAmps: round2(totalAmps),
    totalBtuPerHour: round2(totalBtuPerHour),
    pduCount: pduEntries.length,
    pduCapacityWatts: round2(pduCapacityWatts),
    redundantPduCapacityWatts: round2(redundantPduCapacityWatts),
    pduUtilizationPct,
    failoverUtilizationPct,
    isOverloaded,
    redundancyFailoverSafe,
    dualPsuDeviceCount,
    singlePsuDeviceCount,
    status,
    devices,
    pdus,
    unknownPowerDeviceIds,
  };
}

/**
 * Calculates per-rack and aggregated project-wide power budgets.
 */
export function calculateProjectPowerBudget(
  project: ProjectModel,
  catalogResolver?: CatalogResolverInput,
  options: PowerBudgetOptions = {}
): ProjectPowerBudget {
  const resolve = normalizeCatalogResolver(catalogResolver, project.customCatalog);
  const voltageV = resolveVoltage(options.voltageV);
  const powerFactor = resolvePowerFactor(options.powerFactor);
  const warnThresholdPct = options.warnThresholdPct ?? DEFAULT_WARN_UTILIZATION_PCT;
  const criticalThresholdPct = options.criticalThresholdPct ?? DEFAULT_CRITICAL_UTILIZATION_PCT;

  const rackOptions: PowerBudgetOptions = {
    ...options,
    voltageV,
    powerFactor,
    warnThresholdPct,
    criticalThresholdPct,
    cables: options.cables ?? project.cables,
  };

  const racks = project.racks.map((rack) => calculateRackPowerBudget(rack, resolve, rackOptions));

  const totalWatts = racks.reduce((sum, r) => sum + r.totalWatts, 0);
  const totalPduCapacityWatts = racks.reduce((sum, r) => sum + r.pduCapacityWatts, 0);
  const totalAmps = totalWatts / (voltageV * powerFactor);
  const totalBtuPerHour = totalWatts * BTU_PER_WATT;
  const overallPduUtilizationPct =
    totalPduCapacityWatts > 0 ? round2((totalWatts / totalPduCapacityWatts) * 100) : null;

  let status = classifyUtilization(overallPduUtilizationPct, warnThresholdPct, criticalThresholdPct);
  const overloadedRackIds: string[] = [];
  const warnRackIds: string[] = [];

  for (const r of racks) {
    status = worstStatus(status, r.status);
    if (r.isOverloaded || r.status === 'critical') {
      overloadedRackIds.push(r.rackId);
    } else if (r.status === 'warn') {
      warnRackIds.push(r.rackId);
    }
  }

  return {
    voltageV,
    powerFactor,
    totalWatts: round2(totalWatts),
    totalAmps: round2(totalAmps),
    totalBtuPerHour: round2(totalBtuPerHour),
    totalPduCapacityWatts: round2(totalPduCapacityWatts),
    overallPduUtilizationPct,
    status,
    racks,
    overloadedRackIds,
    warnRackIds,
  };
}
