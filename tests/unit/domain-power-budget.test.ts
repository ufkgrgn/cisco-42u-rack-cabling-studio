// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  BTU_PER_WATT,
  DEFAULT_VOLTAGE_V,
  calculateRackPowerBudget,
  calculateProjectPowerBudget,
} from '../../src/core/domain';
import type {
  CableRun,
  DeviceCatalogItem,
  ProjectModel,
  RackModel,
} from '../../src/core/types';

const CATALOG: Record<string, DeviceCatalogItem> = {
  'pdu-16a': {
    id: 'pdu-16a',
    name: '1U 16A Basic PDU',
    category: 'pdu',
    u: 1,
    manufacturer: 'Estap',
    powerWatts: 3680,
    ports: [],
    rearPorts: [
      { id: 'out_1', name: 'C13 #1', type: 'c13', facing: 'rear' },
      { id: 'out_2', name: 'C13 #2', type: 'c13', facing: 'rear' },
      { id: 'out_3', name: 'C13 #3', type: 'c13', facing: 'rear' },
    ],
  },
  'server-dual-1000w': {
    id: 'server-dual-1000w',
    name: 'Dell PowerEdge 2U (Dual PSU)',
    category: 'server',
    u: 2,
    manufacturer: 'Dell',
    powerWatts: 1000,
    dualPsu: true,
    ports: [],
    rearPorts: [
      { id: 'psu_1', name: 'PSU 1', type: 'c14', facing: 'rear' },
      { id: 'psu_2', name: 'PSU 2', type: 'c14', facing: 'rear' },
    ],
  },
  'switch-single-460w': {
    id: 'switch-single-460w',
    name: 'Access Switch 48P',
    category: 'switch',
    u: 1,
    manufacturer: 'Cisco',
    powerWatts: 460,
    dualPsu: false,
    ports: [{ id: 'p1', name: 'Gi1/0/1', type: 'rj45', facing: 'front' }],
    rearPorts: [{ id: 'psu_1', name: 'PSU 1', type: 'c14', facing: 'rear' }],
  },
  'patch-24': {
    id: 'patch-24',
    name: '24P Patch Panel',
    category: 'patch-panel',
    u: 1,
    manufacturer: 'Generic',
    powerWatts: 0,
    ports: [{ id: 'pt_1', name: 'P1', type: 'rj45', facing: 'front' }],
  },
};

function makeRack(id: string, devices: RackModel['devices']): RackModel {
  return {
    id,
    name: `Rack ${id}`,
    totalU: 42,
    widthMm: 600,
    depthMm: 1000,
    maxLoadKg: 1000,
    positionX: 0,
    devices,
  };
}

describe('Domain Engine: Power Budget & Dual-PSU Redundancy (Headless)', () => {
  it('runs without DOM globals', () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');
  });

  it('computes Watts, Amps at 230V and 120V, BTU/h = W * 3.41214, and excludes PDU capacity from load', () => {
    const rack = makeRack('r1', [
      { instanceId: 'dev-pdu1', catalogId: 'pdu-16a', rackId: 'r1', startU: 1, uHeight: 1, face: 'rear' },
      { instanceId: 'dev-srv1', catalogId: 'server-dual-1000w', rackId: 'r1', startU: 5, uHeight: 2, face: 'front' },
      { instanceId: 'dev-sw1', catalogId: 'switch-single-460w', rackId: 'r1', startU: 10, uHeight: 1, face: 'front' },
      { instanceId: 'dev-pp1', catalogId: 'patch-24', rackId: 'r1', startU: 12, uHeight: 1, face: 'front' },
    ]);

    const budget230 = calculateRackPowerBudget(rack, CATALOG);
    expect(budget230.voltageV).toBe(DEFAULT_VOLTAGE_V);
    expect(budget230.totalWatts).toBe(1460); // 1000 + 460 + 0 (PDU 3680W is capacity, not load!)
    expect(budget230.totalAmps).toBe(Number((1460 / 230).toFixed(2)));
    expect(budget230.totalBtuPerHour).toBe(Number((1460 * BTU_PER_WATT).toFixed(2)));
    expect(budget230.pduCount).toBe(1);
    expect(budget230.pduCapacityWatts).toBe(3680);
    expect(budget230.pduUtilizationPct).toBe(Number(((1460 / 3680) * 100).toFixed(2)));
    expect(budget230.status).toBe('ok');
    expect(budget230.isOverloaded).toBe(false);
    expect(budget230.dualPsuDeviceCount).toBe(1);
    expect(budget230.singlePsuDeviceCount).toBe(1);

    // Configurable voltage (120V North America)
    const budget120 = calculateRackPowerBudget(rack, CATALOG, { voltageV: 120 });
    expect(budget120.voltageV).toBe(120);
    expect(budget120.totalAmps).toBe(Number((1460 / 120).toFixed(2)));
    expect(budget120.totalBtuPerHour).toBe(budget230.totalBtuPerHour);
  });

  it('transitions load threshold status accurately across ok -> warn -> critical -> overloaded', () => {
    // 1x 3680W PDU:
    // 2900W = 78.8% -> warn (>= 75%)
    const warnRack = makeRack('r-warn', [
      { instanceId: 'dev-pdu1', catalogId: 'pdu-16a', rackId: 'r-warn', startU: 1, uHeight: 1, face: 'rear' },
      { instanceId: 'dev-srv1', catalogId: 'server-dual-1000w', rackId: 'r-warn', startU: 5, uHeight: 2, face: 'front', powerWatts: 2900 },
    ]);
    const warnBudget = calculateRackPowerBudget(warnRack, CATALOG);
    expect(warnBudget.status).toBe('warn');
    expect(warnBudget.isOverloaded).toBe(false);

    // 3400W = 92.39% -> critical (>= 90%)
    const critRack = makeRack('r-crit', [
      { instanceId: 'dev-pdu1', catalogId: 'pdu-16a', rackId: 'r-crit', startU: 1, uHeight: 1, face: 'rear' },
      { instanceId: 'dev-srv1', catalogId: 'server-dual-1000w', rackId: 'r-crit', startU: 5, uHeight: 2, face: 'front', powerWatts: 3400 },
    ]);
    const critBudget = calculateRackPowerBudget(critRack, CATALOG);
    expect(critBudget.status).toBe('critical');
    expect(critBudget.isOverloaded).toBe(false);

    // 4000W = 108.7% -> critical & overloaded
    const overRack = makeRack('r-over', [
      { instanceId: 'dev-pdu1', catalogId: 'pdu-16a', rackId: 'r-over', startU: 1, uHeight: 1, face: 'rear' },
      { instanceId: 'dev-srv1', catalogId: 'server-dual-1000w', rackId: 'r-over', startU: 5, uHeight: 2, face: 'front', powerWatts: 4000 },
    ]);
    const overBudget = calculateRackPowerBudget(overRack, CATALOG);
    expect(overBudget.status).toBe('critical');
    expect(overBudget.isOverloaded).toBe(true);
  });

  it('tracks dual-PSU redundancy across A+B PDUs, single-PDU dual-feed SPOF, and N-1 failover limits', () => {
    const rack = makeRack('r-ab', [
      { instanceId: 'dev-pdu-a', catalogId: 'pdu-16a', rackId: 'r-ab', startU: 1, uHeight: 1, face: 'rear' },
      { instanceId: 'dev-pdu-b', catalogId: 'pdu-16a', rackId: 'r-ab', startU: 2, uHeight: 1, face: 'rear' },
      { instanceId: 'dev-srv-redundant', catalogId: 'server-dual-1000w', rackId: 'r-ab', startU: 5, uHeight: 2, face: 'front', powerWatts: 2000 },
      { instanceId: 'dev-srv-spof', catalogId: 'server-dual-1000w', rackId: 'r-ab', startU: 8, uHeight: 2, face: 'front', powerWatts: 2000 },
    ]);

    const cables: CableRun[] = [
      // Properly redundant across PDU A and PDU B
      {
        id: 'c1',
        from: { rackId: 'r-ab', deviceInstanceId: 'dev-pdu-a', portId: 'out_1', face: 'rear' },
        to: { rackId: 'r-ab', deviceInstanceId: 'dev-srv-redundant', portId: 'psu_1', face: 'rear' },
        color: 'Black',
        category: 'power',
        routingStyle: 'structured',
      },
      {
        id: 'c2',
        from: { rackId: 'r-ab', deviceInstanceId: 'dev-pdu-b', portId: 'out_1', face: 'rear' },
        to: { rackId: 'r-ab', deviceInstanceId: 'dev-srv-redundant', portId: 'psu_2', face: 'rear' },
        color: 'Black',
        category: 'power',
        routingStyle: 'structured',
      },
      // Both PSUs plugged into PDU A -> single point of failure!
      {
        id: 'c3',
        from: { rackId: 'r-ab', deviceInstanceId: 'dev-pdu-a', portId: 'out_2', face: 'rear' },
        to: { rackId: 'r-ab', deviceInstanceId: 'dev-srv-spof', portId: 'psu_1', face: 'rear' },
        color: 'Black',
        category: 'power',
        routingStyle: 'structured',
      },
      {
        id: 'c4',
        from: { rackId: 'r-ab', deviceInstanceId: 'dev-pdu-a', portId: 'out_3', face: 'rear' },
        to: { rackId: 'r-ab', deviceInstanceId: 'dev-srv-spof', portId: 'psu_2', face: 'rear' },
        color: 'Black',
        category: 'power',
        routingStyle: 'structured',
      },
    ];

    const budget = calculateRackPowerBudget(rack, CATALOG, { cables });
    expect(budget.totalWatts).toBe(4000);
    expect(budget.pduCapacityWatts).toBe(7360);
    expect(budget.redundantPduCapacityWatts).toBe(3680);
    // Normal utilization is 54.35%, but N-1 failover utilization is 108.7% -> NOT failover safe!
    expect(budget.pduUtilizationPct).toBe(54.35);
    expect(budget.failoverUtilizationPct).toBe(108.7);
    expect(budget.redundancyFailoverSafe).toBe(false);
    // PDU-A carries 1000W + 2000W = 3000W (81.52% -> warn)
    expect(budget.status).toBe('warn');

    const srvRedundant = budget.devices.find((d) => d.instanceId === 'dev-srv-redundant')!;
    const srvSpof = budget.devices.find((d) => d.instanceId === 'dev-srv-spof')!;
    expect(srvRedundant.redundancyStatus).toBe('redundant');
    expect(srvRedundant.connectedPduIds.sort()).toEqual(['dev-pdu-a', 'dev-pdu-b']);
    expect(srvSpof.redundancyStatus).toBe('single-pdu-dual-feed');
  });

  it('aggregates project-wide power across multiple racks and identifies overloaded/warn racks', () => {
    const project: ProjectModel = {
      schemaVersion: 3,
      id: 'proj-pwr',
      name: 'DC Row A',
      metadata: { createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      activeRackId: 'r1',
      racks: [
        makeRack('r1', [
          { instanceId: 'dev-pdu1', catalogId: 'pdu-16a', rackId: 'r1', startU: 1, uHeight: 1, face: 'rear' },
          { instanceId: 'dev-srv1', catalogId: 'server-dual-1000w', rackId: 'r1', startU: 5, uHeight: 2, face: 'front' },
        ]),
        makeRack('r2', [
          { instanceId: 'dev-pdu2', catalogId: 'pdu-16a', rackId: 'r2', startU: 1, uHeight: 1, face: 'rear' },
          { instanceId: 'dev-srv2', catalogId: 'server-dual-1000w', rackId: 'r2', startU: 5, uHeight: 2, face: 'front', powerWatts: 4000 },
        ]),
      ],
      cables: [],
      customCatalog: {},
    };

    const summary = calculateProjectPowerBudget(project, CATALOG);
    expect(summary.totalWatts).toBe(5000);
    expect(summary.totalPduCapacityWatts).toBe(7360);
    expect(summary.totalAmps).toBe(Number((5000 / 230).toFixed(2)));
    expect(summary.totalBtuPerHour).toBe(Number((5000 * BTU_PER_WATT).toFixed(2)));
    expect(summary.status).toBe('critical');
    expect(summary.overloadedRackIds).toEqual(['r2']);
    expect(summary.warnRackIds).toEqual([]);
  });

  it('handles empty racks, powerFactor < 1, degraded single-cable dual-PSU, and unknown catalog power', () => {
    const emptyRack = makeRack('r-empty', []);
    const emptyBudget = calculateRackPowerBudget(emptyRack, CATALOG);
    expect(emptyBudget.totalWatts).toBe(0);
    expect(emptyBudget.totalAmps).toBe(0);
    expect(emptyBudget.totalBtuPerHour).toBe(0);
    expect(emptyBudget.pduUtilizationPct).toBeNull();
    expect(emptyBudget.status).toBe('ok');

    const rack = makeRack('r-edge', [
      { instanceId: 'dev-pdu-1', catalogId: 'pdu-16a', rackId: 'r-edge', startU: 1, uHeight: 1, face: 'rear' },
      { instanceId: 'dev-srv-degraded', catalogId: 'server-dual-1000w', rackId: 'r-edge', startU: 5, uHeight: 2, face: 'front' },
      { instanceId: 'dev-unknown', catalogId: 'unknown-vendor-box', rackId: 'r-edge', startU: 10, uHeight: 1, face: 'front' },
    ]);

    const cables: CableRun[] = [
      {
        id: 'c-single',
        from: { rackId: 'r-edge', deviceInstanceId: 'dev-pdu-1', portId: 'out_1', face: 'rear' },
        to: { rackId: 'r-edge', deviceInstanceId: 'dev-srv-degraded', portId: 'psu_1', face: 'rear' },
        color: 'Black',
        category: 'power',
        routingStyle: 'structured',
      },
    ];

    const budget = calculateRackPowerBudget(rack, CATALOG, { powerFactor: 0.9, cables });
    expect(budget.totalWatts).toBe(1000);
    expect(budget.totalAmps).toBe(Number((1000 / (230 * 0.9)).toFixed(2)));
    expect(budget.unknownPowerDeviceIds).toEqual(['dev-unknown']);
    const degradedDev = budget.devices.find((d) => d.instanceId === 'dev-srv-degraded')!;
    expect(degradedDev.redundancyStatus).toBe('degraded');
    expect(degradedDev.connectedPsuCount).toBe(1);
  });
});
