// ============================================================================
// Pure Headless Automated Engineering Rule Checker
// Evaluates mechanical (depth, weight, U bounds/collisions), electrical
// (power/PDU overload, dual-PSU redundancy), catalog, metadata, and cabling
// (dangling references, incompatible endpoints, duplicate port occupancy) rules.
// Zero DOM / browser / global references.
// ============================================================================

import type {
  CableEndpoint,
  DeviceCatalogItem,
  DeviceInstance,
  ProjectModel,
  RackModel,
} from '../types';
import {
  CatalogResolverInput,
  findCatalogPort,
  normalizeCatalogResolver,
  validatePortConnection,
} from './networkRules';
import {
  calculateProjectPowerBudget,
  PowerBudgetOptions,
  ProjectPowerBudget,
} from './powerBudget';

export type EngineeringIssueSeverity = 'error' | 'warning' | 'info';

import {chassis} from './hardware';
export type EngineeringIssueCode =
  | 'DESIGN_REVIEW'
  | 'DEPTH_OVERFLOW'
  | 'DEPTH_TIGHT_CLEARANCE'
  | 'WEIGHT_CAPACITY_EXCEEDED'
  | 'WEIGHT_CAPACITY_WARNING'
  | 'DEVICE_OUT_OF_BOUNDS'
  | 'DEVICE_U_COLLISION'
  | 'PDU_OVERLOAD'
  | 'POWER_LOAD_CRITICAL'
  | 'POWER_LOAD_WARNING'
  | 'PDU_REDUNDANCY_OVERLOAD'
  | 'RACK_NO_PDU'
  | 'DUAL_PSU_REDUNDANCY_DEGRADED'
  | 'UNKNOWN_CATALOG_ITEM'
  | 'DANGLING_CABLE_RACK'
  | 'DANGLING_CABLE_DEVICE'
  | 'DANGLING_CABLE_PORT'
  | 'INCOMPATIBLE_CABLE_ENDPOINTS'
  | 'CABLE_RULE_WARNING'
  | 'DUPLICATE_SERIAL_NUMBER'
  | 'DUPLICATE_ASSET_TAG';

export interface EngineeringEntityRef {
  kind: 'project' | 'rack' | 'device' | 'cable' | 'port';
  id: string;
  rackId?: string;
  deviceInstanceId?: string;
  portId?: string;
}

export interface EngineeringIssue {
  id: string;
  code: EngineeringIssueCode;
  severity: EngineeringIssueSeverity;
  entityRef: EngineeringEntityRef;
  message: string;
  details?: Record<string, unknown>;
}

export interface EngineeringCheckOptions {
  /** Power budget calculation parameters (voltage, thresholds, etc.) */
  powerOptions?: Omit<PowerBudgetOptions, 'cables'>;
  /** Warn when device depth exceeds this fraction of rack depth (default: 0.9) */
  depthClearanceWarningRatio?: number;
  /** Warn when rack weight exceeds this fraction of maxLoadKg (default: 0.85) */
  weightWarningRatio?: number;
  /** Enforce strict network rules on cables (default: true) */
  strictNetworkRules?: boolean;
}

export interface EngineeringCheckResult {
  passed: boolean;
  issues: EngineeringIssue[];
  summary: {
    total: number;
    errors: number;
    warnings: number;
    infos: number;
  };
  powerBudget: ProjectPowerBudget;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Runs all automated engineering compliance checks across a ProjectModel.
 */
export function runEngineeringChecks(
  project: ProjectModel,
  catalogResolver?: CatalogResolverInput,
  options: EngineeringCheckOptions = {}
): EngineeringCheckResult {
  const resolve = normalizeCatalogResolver(catalogResolver, project.customCatalog);
  const depthWarnRatio = options.depthClearanceWarningRatio ?? 0.9;
  const weightWarnRatio = options.weightWarningRatio ?? 0.85;
  const strictNetworkRules = options.strictNetworkRules ?? true;

  const issues: EngineeringIssue[] = [];
  const issueCounter = new Map<string, number>();

  const pushIssue = (
    severity: EngineeringIssueSeverity,
    code: EngineeringIssueCode,
    entityRef: EngineeringEntityRef,
    message: string,
    details?: Record<string, unknown>
  ): void => {
    const baseKey = `${code}:${entityRef.kind}:${entityRef.id}`;
    const count = (issueCounter.get(baseKey) ?? 0) + 1;
    issueCounter.set(baseKey, count);
    const id = count === 1 ? baseKey : `${baseKey}#${count}`;
    issues.push({
      id,
      code,
      severity,
      entityRef,
      message,
      details,
    });
  };

  // Build rack & device lookup maps for O(1) resolution
  const rackMap = new Map<string, RackModel>();
  const deviceInRackMap = new Map<
    string,
    { rack: RackModel; device: DeviceInstance; catalog?: DeviceCatalogItem }
  >();
  const seenSerials = new Map<string, string>();
  const seenAssetTags = new Map<string, string>();

  // 1. Per-rack mechanical, catalog, placement, and metadata checks
  for (const rack of project.racks) {
    rackMap.set(rack.id, rack);
    let totalWeightKg = 0;

    // Check U collisions per face
    const faceBuckets: Record<'front' | 'rear', DeviceInstance[]> = { front: [], rear: [] };

    for (const device of rack.devices) {
      const catalog = resolve(device.catalogId);
      deviceInRackMap.set(`${rack.id}:${device.instanceId}`, { rack, device, catalog });
      faceBuckets[device.face].push(device);

      // U bounds check
      const topU = device.startU + device.uHeight - 1;
      if (device.startU < 1 || topU > rack.totalU) {
        pushIssue(
          'error',
          'DEVICE_OUT_OF_BOUNDS',
          { kind: 'device', id: device.instanceId, rackId: rack.id, deviceInstanceId: device.instanceId },
          `Device '${device.instanceId}' spans U${device.startU}–U${topU}, exceeding rack '${rack.name}' (${rack.totalU}U).`,
          { startU: device.startU, uHeight: device.uHeight, topU, rackTotalU: rack.totalU }
        );
      }

      if (!catalog) {
        pushIssue(
          'warning',
          'UNKNOWN_CATALOG_ITEM',
          { kind: 'device', id: device.instanceId, rackId: rack.id, deviceInstanceId: device.instanceId },
          `Catalog specification '${device.catalogId}' not found for device '${device.instanceId}'.`,
          { catalogId: device.catalogId }
        );
      } else {
        const depthMm=chassis(device).depth??catalog.depthMm;
        if (typeof depthMm === 'number' && Number.isFinite(depthMm)) {
          if (depthMm > rack.depthMm) {
            pushIssue(
              'error',
              'DEPTH_OVERFLOW',
              { kind: 'device', id: device.instanceId, rackId: rack.id, deviceInstanceId: device.instanceId },
              `Depth overflow: '${device.customLabel || catalog.name}' (${depthMm}mm) exceeds rack '${rack.name}' depth (${rack.depthMm}mm).`,
              { deviceDepthMm: depthMm, rackDepthMm: rack.depthMm, overflowMm: round2(depthMm - rack.depthMm) }
            );
          } else if (depthMm > rack.depthMm * depthWarnRatio) {
            pushIssue(
              'warning',
              'DEPTH_TIGHT_CLEARANCE',
              { kind: 'device', id: device.instanceId, rackId: rack.id, deviceInstanceId: device.instanceId },
              `Tight rear clearance: '${device.customLabel || catalog.name}' (${depthMm}mm) leaves only ${round2(rack.depthMm - depthMm)}mm inside ${rack.depthMm}mm rack '${rack.name}'.`,
              { deviceDepthMm: depthMm, rackDepthMm: rack.depthMm }
            );
          }
        }

        // Accumulate rack weight
        if (typeof catalog.weightKg === 'number' && Number.isFinite(catalog.weightKg)) {
          totalWeightKg += catalog.weightKg;
        }
      }

      // Duplicate serial number / asset tag checks
      const serial = device.serialNumber?.trim().toLowerCase();
      if (serial) {
        const prev = seenSerials.get(serial);
        if (prev) {
          pushIssue(
            'warning',
            'DUPLICATE_SERIAL_NUMBER',
            { kind: 'device', id: device.instanceId, rackId: rack.id, deviceInstanceId: device.instanceId },
            `Duplicate serial number '${device.serialNumber}' also assigned to device '${prev}'.`,
            { serialNumber: device.serialNumber, duplicateOf: prev }
          );
        } else {
          seenSerials.set(serial, device.instanceId);
        }
      }

      const assetTag = device.assetTag?.trim().toLowerCase();
      if (assetTag) {
        const prev = seenAssetTags.get(assetTag);
        if (prev) {
          pushIssue(
            'warning',
            'DUPLICATE_ASSET_TAG',
            { kind: 'device', id: device.instanceId, rackId: rack.id, deviceInstanceId: device.instanceId },
            `Duplicate asset tag '${device.assetTag}' also assigned to device '${prev}'.`,
            { assetTag: device.assetTag, duplicateOf: prev }
          );
        } else {
          seenAssetTags.set(assetTag, device.instanceId);
        }
      }
    }

    // Same-face U interval overlap check
    for (const face of ['front', 'rear'] as const) {
      const sorted = [...faceBuckets[face]].sort((a, b) => a.startU - b.startU);
      for (let i = 0; i < sorted.length; i++) {
        const a = sorted[i]!;
        const aTop = a.startU + a.uHeight - 1;
        for (let j = i + 1; j < sorted.length; j++) {
          const b = sorted[j]!;
          if (b.startU > aTop) break;
          pushIssue(
            'error',
            'DEVICE_U_COLLISION',
            { kind: 'device', id: b.instanceId, rackId: rack.id, deviceInstanceId: b.instanceId },
            `Physical U collision on ${face} face of rack '${rack.name}': '${b.instanceId}' (U${b.startU}–U${b.startU + b.uHeight - 1}) overlaps '${a.instanceId}' (U${a.startU}–U${aTop}).`,
            { conflictingInstanceId: a.instanceId, face }
          );
        }
      }
    }

    // Rack weight capacity check
    totalWeightKg = round2(totalWeightKg);
    if (totalWeightKg > rack.maxLoadKg) {
      pushIssue(
        'error',
        'WEIGHT_CAPACITY_EXCEEDED',
        { kind: 'rack', id: rack.id, rackId: rack.id },
        `Rack '${rack.name}' total weight (${totalWeightKg} kg) exceeds max load capacity (${rack.maxLoadKg} kg).`,
        { totalWeightKg, maxLoadKg: rack.maxLoadKg, excessKg: round2(totalWeightKg - rack.maxLoadKg) }
      );
    } else if (totalWeightKg >= rack.maxLoadKg * weightWarnRatio) {
      pushIssue(
        'warning',
        'WEIGHT_CAPACITY_WARNING',
        { kind: 'rack', id: rack.id, rackId: rack.id },
        `Rack '${rack.name}' weight (${totalWeightKg} kg) is near max load capacity (${rack.maxLoadKg} kg).`,
        { totalWeightKg, maxLoadKg: rack.maxLoadKg }
      );
    }
  }

  // 2. Power / PDU overload & dual-PSU redundancy checks
  const powerBudget = calculateProjectPowerBudget(project, resolve, options.powerOptions);
  for (const rackBudget of powerBudget.racks) {
    if (rackBudget.totalWatts > 0 && rackBudget.pduCount === 0) {
      pushIssue(
        'warning',
        'RACK_NO_PDU',
        { kind: 'rack', id: rackBudget.rackId, rackId: rackBudget.rackId },
        `Rack '${rackBudget.rackName}' draws ${rackBudget.totalWatts}W but has no PDU installed.`,
        { totalWatts: rackBudget.totalWatts }
      );
    }

    if (rackBudget.isOverloaded) {
      pushIssue(
        'error',
        'PDU_OVERLOAD',
        { kind: 'rack', id: rackBudget.rackId, rackId: rackBudget.rackId },
        `PDU overload in rack '${rackBudget.rackName}': ${rackBudget.totalWatts}W exceeds total PDU capacity ${rackBudget.pduCapacityWatts}W (${rackBudget.pduUtilizationPct}%).`,
        {
          totalWatts: rackBudget.totalWatts,
          pduCapacityWatts: rackBudget.pduCapacityWatts,
          pduUtilizationPct: rackBudget.pduUtilizationPct,
        }
      );
    } else if (rackBudget.status === 'critical') {
      pushIssue(
        'error',
        'POWER_LOAD_CRITICAL',
        { kind: 'rack', id: rackBudget.rackId, rackId: rackBudget.rackId },
        `Critical power load in rack '${rackBudget.rackName}': ${rackBudget.totalWatts}W (${rackBudget.pduUtilizationPct}% of ${rackBudget.pduCapacityWatts}W capacity).`,
        {
          totalWatts: rackBudget.totalWatts,
          pduCapacityWatts: rackBudget.pduCapacityWatts,
          pduUtilizationPct: rackBudget.pduUtilizationPct,
        }
      );
    } else if (!rackBudget.redundancyFailoverSafe) {
      pushIssue(
        'warning',
        'PDU_REDUNDANCY_OVERLOAD',
        { kind: 'rack', id: rackBudget.rackId, rackId: rackBudget.rackId },
        `Redundancy failover risk in rack '${rackBudget.rackName}': ${rackBudget.totalWatts}W exceeds N-1 redundant PDU capacity ${rackBudget.redundantPduCapacityWatts}W (${rackBudget.failoverUtilizationPct}%).`,
        {
          totalWatts: rackBudget.totalWatts,
          redundantPduCapacityWatts: rackBudget.redundantPduCapacityWatts,
          failoverUtilizationPct: rackBudget.failoverUtilizationPct,
        }
      );
    } else if (rackBudget.status === 'warn') {
      pushIssue(
        'warning',
        'POWER_LOAD_WARNING',
        { kind: 'rack', id: rackBudget.rackId, rackId: rackBudget.rackId },
        `Elevated power load in rack '${rackBudget.rackName}': ${rackBudget.totalWatts}W (${rackBudget.pduUtilizationPct}% of ${rackBudget.pduCapacityWatts}W capacity).`,
        {
          totalWatts: rackBudget.totalWatts,
          pduCapacityWatts: rackBudget.pduCapacityWatts,
          pduUtilizationPct: rackBudget.pduUtilizationPct,
        }
      );
    }

    for (const devPower of rackBudget.devices) {
      if (
        devPower.redundancyStatus === 'single-pdu-dual-feed' ||
        devPower.redundancyStatus === 'degraded'
      ) {
        pushIssue(
          'warning',
          'DUAL_PSU_REDUNDANCY_DEGRADED',
          {
            kind: 'device',
            id: devPower.instanceId,
            rackId: rackBudget.rackId,
            deviceInstanceId: devPower.instanceId,
          },
          devPower.redundancyStatus === 'single-pdu-dual-feed'
            ? `Dual-PSU device '${devPower.label}' has both PSUs connected to the same PDU ('${devPower.connectedPduIds[0]}').`
            : `Dual-PSU device '${devPower.label}' has only ${devPower.connectedPsuCount} PSU connected.`,
          {
            redundancyStatus: devPower.redundancyStatus,
            connectedPduIds: devPower.connectedPduIds,
            connectedPsuCount: devPower.connectedPsuCount,
          }
        );
      }
    }
  }

  // 3. Cable dangling reference & endpoint compatibility checks
  const resolveCableEndpoint = (
    cableId: string,
    side: 'from' | 'to',
    ep: CableEndpoint
  ) => {
    const rack = rackMap.get(ep.rackId);
    if (!rack) {
      pushIssue(
        'error',
        'DANGLING_CABLE_RACK',
        { kind: 'cable', id: cableId, rackId: ep.rackId },
        `Cable '${cableId}' ${side}-endpoint references missing rack '${ep.rackId}'.`,
        { side, rackId: ep.rackId }
      );
      return null;
    }

    const entry = deviceInRackMap.get(`${ep.rackId}:${ep.deviceInstanceId}`);
    if (!entry) {
      pushIssue(
        'error',
        'DANGLING_CABLE_DEVICE',
        { kind: 'cable', id: cableId, rackId: ep.rackId, deviceInstanceId: ep.deviceInstanceId },
        `Cable '${cableId}' ${side}-endpoint references missing device '${ep.deviceInstanceId}' in rack '${ep.rackId}'.`,
        { side, rackId: ep.rackId, deviceInstanceId: ep.deviceInstanceId }
      );
      return null;
    }

    if (!entry.catalog) {
      return null;
    }

    const foundPort = findCatalogPort(entry.catalog, ep.portId, ep.face);
    if (!foundPort) {
      pushIssue(
        'error',
        'DANGLING_CABLE_PORT',
        {
          kind: 'cable',
          id: cableId,
          rackId: ep.rackId,
          deviceInstanceId: ep.deviceInstanceId,
          portId: ep.portId,
        },
        `Cable '${cableId}' ${side}-endpoint references unknown port '${ep.portId}' on device '${ep.deviceInstanceId}' (${entry.catalog.id}).`,
        { side, portId: ep.portId, catalogId: entry.catalog.id }
      );
      return null;
    }

    return {
      endpoint: ep,
      port: foundPort.port,
      device: entry.device,
      catalogItem: entry.catalog,
    };
  };

  // Occupancy and combo conflicts can only involve a device at either end.
  const attached=new Map<string,ProjectModel['cables']>();
  for(const c of project.cables)for(const ep of [c.from,c.to]){
    const list=attached.get(ep.deviceInstanceId);
    if(list)list.push(c);else attached.set(ep.deviceInstanceId,[c]);
  }
  for (const cable of project.cables) {
    const fromCtx = resolveCableEndpoint(cable.id, 'from', cable.from);
    const toCtx = resolveCableEndpoint(cable.id, 'to', cable.to);
    if (!fromCtx || !toCtx) continue;

    const validation = validatePortConnection(
      {
        from: fromCtx,
        to: toCtx,
        cableCategory: cable.category,
        existingCables: [...attached.get(cable.from.deviceInstanceId)!,...attached.get(cable.to.deviceInstanceId)!],
        ignoreCableId: cable.id,
      },
      { strictMode: strictNetworkRules }
    );

    for (const err of validation.errors) {
      pushIssue(
        'error',
        'INCOMPATIBLE_CABLE_ENDPOINTS',
        { kind: 'cable', id: cable.id },
        `Cable '${cable.id}': ${err.message}`,
        { ruleCode: err.code }
      );
    }

    for (const warn of validation.warnings) {
      pushIssue(
        warn.severity === 'info' ? 'info' : 'warning',
        'CABLE_RULE_WARNING',
        { kind: 'cable', id: cable.id },
        `Cable '${cable.id}': ${warn.message}`,
        { ruleCode: warn.code }
      );
    }
  }

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const infos = issues.filter((i) => i.severity === 'info').length;

  return {
    passed: errors === 0,
    issues,
    summary: {
      total: issues.length,
      errors,
      warnings,
      infos,
    },
    powerBudget,
  };
}
