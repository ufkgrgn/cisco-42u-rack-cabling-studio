import { describe, it, expect } from 'vitest';
import {
  importNetBoxDeviceTypeYaml,
  importNetBoxDeviceTypeObject,
  assignParametricPortCoords,
  computeParametricPortGeometry,
  EIA_FACEPLATE_WIDTH_MM,
  EIA_RACK_UNIT_HEIGHT_MM,
  type ParametricPort
} from '../../src/core/catalog';
import { DeviceCatalogItemSchema } from '../../src/core/persistence/schemas';
import type { PortDefinition } from '../../src/core/types';

function assertNormalizedAndNonOverlapping(ports: readonly PortDefinition[], label: string): void {
  const byFace = new Map<string, PortDefinition[]>();
  const seenIdsByFace = new Map<string, Set<string>>();

  for (const port of ports) {
    const face = port.facing ?? 'front';
    expect(port.xPct, `${label} port ${port.id} xPct defined`).toBeTypeOf('number');
    expect(port.yPct, `${label} port ${port.id} yPct defined`).toBeTypeOf('number');
    expect(Number.isFinite(port.xPct!), `${label} port ${port.id} xPct finite`).toBe(true);
    expect(Number.isFinite(port.yPct!), `${label} port ${port.id} yPct finite`).toBe(true);
    expect(port.xPct!, `${label} port ${port.id} xPct >= 0`).toBeGreaterThanOrEqual(0);
    expect(port.xPct!, `${label} port ${port.id} xPct <= 1`).toBeLessThanOrEqual(1);
    expect(port.yPct!, `${label} port ${port.id} yPct >= 0`).toBeGreaterThanOrEqual(0);
    expect(port.yPct!, `${label} port ${port.id} yPct <= 1`).toBeLessThanOrEqual(1);

    if (!seenIdsByFace.has(face)) seenIdsByFace.set(face, new Set());
    const idSet = seenIdsByFace.get(face)!;
    expect(idSet.has(port.id), `${label} duplicate port id "${port.id}" on ${face}`).toBe(false);
    idSet.add(port.id);

    if (!byFace.has(face)) byFace.set(face, []);
    byFace.get(face)!.push(port);
  }

  for (const [face, facePorts] of byFace.entries()) {
    for (let i = 0; i < facePorts.length; i++) {
      const a = facePorts[i]!;
      for (let j = i + 1; j < facePorts.length; j++) {
        const b = facePorts[j]!;
        const dx = Math.abs(a.xPct! - b.xPct!);
        const dy = Math.abs(a.yPct! - b.yPct!);
        const dist = Math.hypot(dx, dy);
        expect(
          dist,
          `${label} (${face}) ports "${a.id}" (${a.xPct}, ${a.yPct}) and "${b.id}" (${b.xPct}, ${b.yPct}) overlap`
        ).toBeGreaterThan(0.01);
      }
    }
  }
}

function assertBoundingBoxesDisjoint(ports: readonly ParametricPort[], uHeight: number, label: string): void {
  const heightMm = uHeight * EIA_RACK_UNIT_HEIGHT_MM;
  const byFace = new Map<string, ParametricPort[]>();

  for (const p of ports) {
    expect(p.xPct).toBeGreaterThanOrEqual(0);
    expect(p.xPct).toBeLessThanOrEqual(1);
    expect(p.yPct).toBeGreaterThanOrEqual(0);
    expect(p.yPct).toBeLessThanOrEqual(1);
    expect(p.widthPct).toBeGreaterThan(0);
    expect(p.heightPct).toBeGreaterThan(0);
    expect(p.xMm).toBeGreaterThanOrEqual(0);
    expect(p.xMm).toBeLessThanOrEqual(EIA_FACEPLATE_WIDTH_MM);
    expect(p.yMm).toBeGreaterThanOrEqual(0);
    expect(p.yMm).toBeLessThanOrEqual(heightMm);

    if (!byFace.has(p.facing)) byFace.set(p.facing, []);
    byFace.get(p.facing)!.push(p);
  }

  for (const [face, facePorts] of byFace.entries()) {
    for (let i = 0; i < facePorts.length; i++) {
      const a = facePorts[i]!;
      for (let j = i + 1; j < facePorts.length; j++) {
        const b = facePorts[j]!;
        const overlapX = Math.abs(a.xPct - b.xPct) < (a.widthPct + b.widthPct) / 2 - 1e-4;
        const overlapY = Math.abs(a.yPct - b.yPct) < (a.heightPct + b.heightPct) / 2 - 1e-4;
        expect(
          overlapX && overlapY,
          `${label} (${face}) bounding boxes overlap: "${a.id}" and "${b.id}"`
        ).toBe(false);
      }
    }
  }
}

function buildCisco9300Yaml(): string {
  const lines: string[] = [
    '---',
    '# Realistic NetBox devicetype-library Cisco Catalyst 9300-48P',
    'manufacturer: Cisco',
    'model: Catalyst 9300-48P',
    'slug: cisco-catalyst-9300-48p-nb',
    'part_number: C9300-48P-E',
    'u_height: 1',
    'is_full_depth: true',
    'weight: 16.33',
    'weight_unit: lb',
    'comments: |',
    '  [Cisco Catalyst 9300 Datasheet](https://www.cisco.com/c/en/us/products/switches/catalyst-9300-series-switches/)',
    '  48-port PoE+ enterprise access switch with modular 10G SFP+ uplinks.',
    'console-ports:',
    '  - name: con 0',
    '    type: rj-45',
    'power-ports:',
    '  - name: PSU-1',
    '    type: iec-60320-c14',
    '    maximum_draw: 715',
    '  - name: PSU-2',
    '    type: iec-60320-c14',
    '    maximum_draw: 715',
    'interfaces:'
  ];

  for (let i = 1; i <= 48; i++) {
    lines.push(`  - name: GigabitEthernet1/0/${i}`);
    lines.push('    type: 1000base-t');
    lines.push('    poe_mode: pse');
    lines.push('    poe_type: type2-ieee802.3at');
  }
  for (let i = 1; i <= 4; i++) {
    lines.push(`  - name: TenGigabitEthernet1/1/${i}`);
    lines.push('    type: 10gbase-x-sfpp');
  }
  lines.push('  - name: StackPort1');
  lines.push('    type: cisco-stackwise-480');
  lines.push('  - name: StackPort2');
  lines.push('    type: cisco-stackwise-480');
  lines.push('  - name: Vlan1');
  lines.push('    type: virtual');

  return lines.join('\n');
}

const JUNIPER_EX4400_YAML = `
manufacturer: Juniper
model: EX4400-24P
slug: juniper-ex4400-24p
part_number: EX4400-24P
u_height: 1
is_full_depth: false
weight: 4900
weight_unit: g
console-ports:
- name: con0
  type: rj-45
power-ports:
- name: PSU0
  type: iec-60320-c14
  maximum_draw: 1050
- name: PSU1
  type: iec-60320-c14
  maximum_draw: 1050
interfaces:
- name: me0
  type: 1000base-t
  mgmt_only: true
- name: ge-0/0/0
  type: 1000base-t
  poe_mode: pse
- name: ge-0/0/1
  type: 1000base-t
  poe_mode: pse
- name: ge-0/0/2
  type: 1000base-t
  poe_mode: pse
- name: ge-0/0/3
  type: 1000base-t
  poe_mode: pse
- name: ge-0/0/4
  type: 1000base-t
  poe_mode: pse
- name: ge-0/0/5
  type: 1000base-t
  poe_mode: pse
- name: ge-0/0/6
  type: 1000base-t
  poe_mode: pse
- name: ge-0/0/7
  type: 1000base-t
  poe_mode: pse
- name: ge-0/0/8
  type: 1000base-x-sfp
- name: xe-0/2/0
  type: 10gbase-x-sfpp
- name: et-0/2/1
  type: 25gbase-x-sfp28
- name: et-0/2/2
  type: 40gbase-x-qsfpp
- name: et-0/2/3
  type: 100gbase-x-qsfp28
`;

const DELL_POWEREDGE_2U_YAML = `
manufacturer: Dell
model: PowerEdge R750
slug: dell-poweredge-r750-nb
part_number: R750-2U
u_height: 2
is_full_depth: true
airflow: front-to-rear
weight: 28.6
weight_unit: kg
comments: Dual-socket 2U enterprise rack server.
console-ports:
  - name: Front VGA
    type: other
interfaces:
  - name: iDRAC
    type: 1000base-t
    mgmt_only: true
  - name: NIC.Integrated.1-1-1
    type: 10gbase-t
  - name: NIC.Integrated.1-2-1
    type: 10gbase-t
  - name: NIC.Slot.1-1-1
    type: 25gbase-x-sfp28
  - name: NIC.Slot.1-2-1
    type: 25gbase-x-sfp28
power-ports:
  - name: PSU1
    type: iec-60320-c14
    maximum_draw: 1400
    allocated_draw: 1100
  - name: PSU2
    type: iec-60320-c14
    maximum_draw: 1400
    allocated_draw: 1100
`;

function buildFiberOdf24Yaml(): string {
  const lines: string[] = [
    'manufacturer: Corning',
    'model: CCH-01U 24-Port LC ODF Patch Panel',
    'slug: corning-cch-01u-24lc',
    'u_height: 1',
    'is_full_depth: false',
    'weight: 2.4',
    'weight_unit: kg',
    'front-ports:'
  ];
  for (let i = 1; i <= 24; i++) {
    lines.push(`  - name: LC-${String(i).padStart(2, '0')}`);
    lines.push('    type: lc-upc');
    lines.push(`    rear_port: RP-${String(i).padStart(2, '0')}`);
    lines.push('    rear_port_position: 1');
  }
  lines.push('rear-ports:');
  for (let i = 1; i <= 24; i++) {
    lines.push(`  - name: RP-${String(i).padStart(2, '0')}`);
    lines.push('    type: lc-upc');
    lines.push('    positions: 1');
  }
  return lines.join('\n');
}

const RACK_PDU_YAML = `
manufacturer: APC
model: AP7921B Rack PDU Switched 1U
slug: apc-ap7921b-switched-pdu
part_number: AP7921B
u_height: 1
is_full_depth: false
weight: 2.3
weight_unit: kg
console-ports:
  - name: Serial
    type: rj-11
interfaces:
  - name: Network
    type: 100base-tx
    mgmt_only: true
power-ports:
  - name: Inlet
    type: iec-60320-c20
    maximum_draw: 3680
power-outlets:
  - name: Outlet 1
    type: iec-60320-c13
  - name: Outlet 2
    type: iec-60320-c13
  - name: Outlet 3
    type: iec-60320-c13
  - name: Outlet 4
    type: iec-60320-c13
  - name: Outlet 5
    type: iec-60320-c13
  - name: Outlet 6
    type: iec-60320-c13
  - name: Outlet 7
    type: iec-60320-c13
  - name: Outlet 8
    type: iec-60320-c13
  - name: Outlet 9
    type: iec-60320-c19
  - name: Outlet 10
    type: iec-60320-c19
`;

describe('NetBox devicetype-library YAML Importer', () => {
  it('imports a realistic Cisco Catalyst 9300-48P YAML with 48 PoE+ RJ45, 4 SFP+, console, rear stack & dual PSUs', () => {
    const result = importNetBoxDeviceTypeYaml(buildCisco9300Yaml());
    expect(result.success).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.device).toBeDefined();

    const dev = result.device!;
    expect(DeviceCatalogItemSchema.safeParse(dev).success).toBe(true);

    expect(dev.id).toBe('cisco-catalyst-9300-48p-nb');
    expect(dev.manufacturer).toBe('Cisco');
    expect(dev.name).toBe('Cisco Catalyst 9300-48P');
    expect(dev.category).toBe('switch');
    expect(dev.u).toBe(1);
    expect(dev.depthMm).toBe(480);
    expect(dev.weightKg).toBeCloseTo(7.407, 2); // 16.33 lb -> kg
    expect(dev.dualPsu).toBe(true);
    expect(dev.powerWatts).toBe(715);
    expect(dev.heatBtuPerHour).toBe(Math.round(715 * 3.412142));
    expect(dev.desc).toContain('Catalyst 9300');

    // Virtual interface skipped with warning
    expect(result.warnings.some(w => w.includes('Vlan1'))).toBe(true);

    // Front ports: 1 console + 48 RJ45 + 4 SFP+ = 53
    expect(dev.ports.length).toBe(53);
    const consolePorts = dev.ports.filter(p => p.type === 'terminal');
    const rj45Ports = dev.ports.filter(p => p.type === 'rj45');
    const sfpPlusPorts = dev.ports.filter(p => p.type === 'sfp+');
    expect(consolePorts.length).toBe(1);
    expect(rj45Ports.length).toBe(48);
    expect(sfpPlusPorts.length).toBe(4);
    expect(rj45Ports.every(p => p.poe === true && p.speed === '1G')).toBe(true);
    expect(sfpPlusPorts.every(p => p.speed === '10G')).toBe(true);

    // Rear ports: 2 stack DAC + 2 C14 PSUs = 4
    expect(dev.rearPorts?.length).toBe(4);
    expect(dev.rearPorts?.filter(p => p.type === 'dac').length).toBe(2);
    expect(dev.rearPorts?.filter(p => p.type === 'c14').length).toBe(2);

    // Parametric layout zones: console left of RJ45 block, SFP+ uplinks right-aligned, RJ45 dual-row
    const minRj45X = Math.min(...rj45Ports.map(p => p.xPct!));
    const maxRj45X = Math.max(...rj45Ports.map(p => p.xPct!));
    const minSfpX = Math.min(...sfpPlusPorts.map(p => p.xPct!));
    expect(consolePorts[0]!.xPct!).toBeLessThan(minRj45X);
    expect(minSfpX).toBeGreaterThan(maxRj45X);

    const uniqueRj45Rows = new Set(rj45Ports.map(p => p.yPct));
    expect(uniqueRj45Rows.size).toBe(2);

    assertNormalizedAndNonOverlapping(dev.ports, 'Cisco 9300 front');
    assertNormalizedAndNonOverlapping(dev.rearPorts ?? [], 'Cisco 9300 rear');
  });

  it('imports Juniper/Aruba switch YAML with unindented PyYAML lists and 1G/10G/25G/40G/100G optical port types', () => {
    const result = importNetBoxDeviceTypeYaml(JUNIPER_EX4400_YAML);
    expect(result.success).toBe(true);
    const dev = result.device!;
    expect(DeviceCatalogItemSchema.safeParse(dev).success).toBe(true);

    expect(dev.manufacturer).toBe('Juniper');
    expect(dev.category).toBe('switch');
    expect(dev.weightKg).toBe(4.9); // 4900 g -> 4.9 kg
    expect(dev.depthMm).toBe(320); // is_full_depth: false

    const types = new Set(dev.ports.map(p => p.type));
    expect(types.has('terminal')).toBe(true);
    expect(types.has('rj45')).toBe(true);
    expect(types.has('sfp')).toBe(true);
    expect(types.has('sfp+')).toBe(true);
    expect(types.has('sfp28')).toBe(true);
    expect(types.has('qsfp+')).toBe(true);
    expect(types.has('qsfp28')).toBe(true);

    assertNormalizedAndNonOverlapping(dev.ports, 'Juniper EX4400 front');
    assertNormalizedAndNonOverlapping(dev.rearPorts ?? [], 'Juniper EX4400 rear');
  });

  it('imports a Dell PowerEdge 2U server YAML with dual PSUs, allocated wattage, and 2U height', () => {
    const result = importNetBoxDeviceTypeYaml(DELL_POWEREDGE_2U_YAML);
    expect(result.success).toBe(true);
    const dev = result.device!;
    expect(DeviceCatalogItemSchema.safeParse(dev).success).toBe(true);

    expect(dev.id).toBe('dell-poweredge-r750-nb');
    expect(dev.category).toBe('server');
    expect(dev.u).toBe(2);
    expect(dev.depthMm).toBe(750);
    expect(dev.weightKg).toBe(28.6);
    expect(dev.dualPsu).toBe(true);
    expect(dev.powerWatts).toBe(1100); // prefers allocated_draw over maximum_draw
    expect(dev.ports.filter(p => p.type === 'rj45').length).toBe(3);
    expect(dev.ports.filter(p => p.type === 'sfp28').length).toBe(2);
    expect(dev.ports.filter(p => p.type === 'terminal').length).toBe(1);
    expect(dev.rearPorts?.filter(p => p.type === 'c14').length).toBe(2);

    assertNormalizedAndNonOverlapping(dev.ports, 'Dell R750 front');
    assertNormalizedAndNonOverlapping(dev.rearPorts ?? [], 'Dell R750 rear');
  });

  it('imports a 24-port LC ODF fiber patch panel with single-row LC front and rear coordinates', () => {
    const result = importNetBoxDeviceTypeYaml(buildFiberOdf24Yaml());
    expect(result.success).toBe(true);
    const dev = result.device!;
    expect(DeviceCatalogItemSchema.safeParse(dev).success).toBe(true);

    expect(dev.category).toBe('patch-panel');
    expect(dev.depthMm).toBe(160);
    expect(dev.ports.length).toBe(24);
    expect(dev.rearPorts?.length).toBe(24);
    expect(dev.ports.every(p => p.type === 'lc' && p.facing === 'front')).toBe(true);
    expect(dev.rearPorts?.every(p => p.type === 'lc' && p.facing === 'rear')).toBe(true);

    // 24-port ODF uses a single horizontal row (yPct = 0.5) with strictly increasing xPct
    expect(dev.ports.every(p => p.yPct === 0.5)).toBe(true);
    for (let i = 1; i < dev.ports.length; i++) {
      expect(dev.ports[i]!.xPct!).toBeGreaterThan(dev.ports[i - 1]!.xPct!);
    }

    assertNormalizedAndNonOverlapping(dev.ports, '24-LC ODF front');
    assertNormalizedAndNonOverlapping(dev.rearPorts ?? [], '24-LC ODF rear');
  });

  it('maps SC, 8P8C copper, and MPO passive front/rear pass-through ports accurately', () => {
    const result = importNetBoxDeviceTypeObject({
      manufacturer: 'Panduit',
      model: 'Hybrid Patch Panel 1U',
      slug: 'panduit-hybrid-panel',
      u_height: 1,
      is_full_depth: false,
      'front-ports': [
        { name: 'RJ-1', type: '8p8c' },
        { name: 'SC-1', type: 'sc-apc' },
        { name: 'MPO-1', type: 'mpo-12' },
        { name: 'LC-1', type: 'lc-pc' }
      ],
      'rear-ports': [
        { name: 'Punch-1', type: '110-punch' },
        { name: 'MPO-Rear', type: 'mpo-24' }
      ]
    });

    expect(result.success).toBe(true);
    const dev = result.device!;
    expect(dev.category).toBe('patch-panel');
    expect(dev.ports.map(p => p.type)).toEqual(['rj45', 'sc', 'mpo', 'lc']);
    expect(dev.rearPorts?.map(p => p.type)).toEqual(['rj45', 'mpo']);
    assertNormalizedAndNonOverlapping(dev.ports, 'Hybrid panel front');
    assertNormalizedAndNonOverlapping(dev.rearPorts ?? [], 'Hybrid panel rear');
  });

  it('imports a Rack PDU with C13/C19 power outlets, C20 mains inlet, and handles 0U vertical PDU clamping', () => {
    const result = importNetBoxDeviceTypeYaml(RACK_PDU_YAML);
    expect(result.success).toBe(true);
    const dev = result.device!;
    expect(DeviceCatalogItemSchema.safeParse(dev).success).toBe(true);

    expect(dev.category).toBe('pdu');
    expect(dev.ports.filter(p => p.type === 'c13').length).toBe(8);
    expect(dev.ports.filter(p => p.type === 'c19').length).toBe(2);
    expect(dev.ports.filter(p => p.type === 'rj45').length).toBe(1);
    expect(dev.ports.filter(p => p.type === 'terminal').length).toBe(1);
    expect(dev.rearPorts?.length).toBe(1);
    expect(dev.rearPorts?.[0]?.type).toBe('c20');

    assertNormalizedAndNonOverlapping(dev.ports, 'APC PDU front');
    assertNormalizedAndNonOverlapping(dev.rearPorts ?? [], 'APC PDU rear');

    // Test 0U vertical PDU clamps to u: 1 with a warning
    const zeroUPdu = importNetBoxDeviceTypeObject({
      manufacturer: 'APC',
      model: 'AP8953 Vertical PDU',
      u_height: 0,
      'power-outlets': Array.from({ length: 16 }, (_, i) => ({
        name: `Outlet ${i + 1}`,
        type: i < 12 ? 'iec-60320-c13' : 'iec-60320-c19'
      })),
      'power-ports': [{ name: 'Mains', type: 'iec-60320-c20' }]
    });
    expect(zeroUPdu.success).toBe(true);
    expect(zeroUPdu.device?.u).toBe(1);
    expect(zeroUPdu.device?.category).toBe('pdu');
    expect(zeroUPdu.warnings.some(w => w.includes('u_height 0'))).toBe(true);
    assertNormalizedAndNonOverlapping(zeroUPdu.device!.ports, '0U Vertical PDU');
  });

  it('supports optional category override, idPrefix, and sanitizes XSS in metadata while keeping Unicode', () => {
    const result = importNetBoxDeviceTypeObject(
      {
        manufacturer: '<script>evil()</script>Aruba',
        model: 'CX 6300M <b>Özel</b>',
        slug: 'Aruba CX/6300M',
        u_height: 1,
        interfaces: [
          { name: '1/1/1', type: '1000base-t' },
          { name: '1/1/2', type: '1000base-t' }
        ]
      },
      { category: 'router', idPrefix: 'nb' }
    );

    expect(result.success).toBe(true);
    const dev = result.device!;
    expect(dev.category).toBe('router');
    expect(dev.id).toBe('nb-aruba-cx-6300m');
    expect(dev.manufacturer).toBe('Aruba');
    expect(dev.name).not.toContain('<b>');
    expect(dev.name).toContain('Özel');
  });

  it('rejects malformed YAML, prototype pollution, missing required fields, and out-of-range u_height cleanly', () => {
    // 1. Empty YAML
    const emptyRes = importNetBoxDeviceTypeYaml('   \n  ');
    expect(emptyRes.success).toBe(false);
    expect(emptyRes.errors.length).toBeGreaterThan(0);

    // 2. Unterminated quoted string
    const unterminatedRes = importNetBoxDeviceTypeYaml('manufacturer: Cisco\nmodel: "Broken Switch\nu_height: 1');
    expect(unterminatedRes.success).toBe(false);
    expect(unterminatedRes.errors[0]?.path).toBe('yaml');

    // 3. Unclosed flow collection
    const badFlowRes = importNetBoxDeviceTypeYaml('manufacturer: Cisco\nmodel: C9300\ninterfaces: [broken');
    expect(badFlowRes.success).toBe(false);

    // 4. Prototype pollution in YAML
    const protoYaml = '__proto__:\n  polluted: true\nmanufacturer: Evil\nmodel: Hack';
    const protoRes = importNetBoxDeviceTypeYaml(protoYaml);
    expect(protoRes.success).toBe(false);
    expect(protoRes.errors[0]?.message).toMatch(/pollution/i);

    // 5. Prototype pollution in object
    const pollutedObj = JSON.parse('{"__proto__":{"polluted":true},"manufacturer":"Evil","model":"Hack"}');
    const protoObjRes = importNetBoxDeviceTypeObject(pollutedObj);
    expect(protoObjRes.success).toBe(false);
    expect(protoObjRes.errors[0]?.message).toMatch(/pollution/i);

    // 6. Missing required manufacturer / model
    const missingRes = importNetBoxDeviceTypeYaml('u_height: 1\nslug: orphan');
    expect(missingRes.success).toBe(false);
    expect(missingRes.errors.some(e => e.path === 'manufacturer')).toBe(true);
    expect(missingRes.errors.some(e => e.path === 'model')).toBe(true);

    // 7. Out-of-range u_height and negative weight
    const boundsRes = importNetBoxDeviceTypeObject({
      manufacturer: 'Cisco',
      model: 'Giant Chassis',
      u_height: 65,
      weight: -5
    });
    expect(boundsRes.success).toBe(false);
    expect(boundsRes.errors.some(e => e.path === 'u_height')).toBe(true);
    expect(boundsRes.errors.some(e => e.path === 'weight')).toBe(true);
  });
});

describe('Parametric Faceplate Coordinate Generator (assignParametricPortCoords)', () => {
  it('generates deterministic, non-overlapping bounding boxes for 48-port switch + 6 QSFP28 uplinks + console', () => {
    const rawPorts: PortDefinition[] = [
      { id: 'con0', name: 'Console', type: 'terminal', facing: 'front' },
      ...Array.from({ length: 48 }, (_, i) => ({
        id: `eth_${i + 1}`,
        name: `Eth1/${i + 1}`,
        type: 'sfp28' as const,
        facing: 'front' as const
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `qsfp_${i + 1}`,
        name: `Eth1/${49 + i}`,
        type: 'qsfp28' as const,
        facing: 'front' as const
      })),
      { id: 'psu1', name: 'PSU 1', type: 'c14', facing: 'rear' },
      { id: 'psu2', name: 'PSU 2', type: 'c14', facing: 'rear' }
    ];

    const first = assignParametricPortCoords(rawPorts, 1, { category: 'switch' });
    const second = assignParametricPortCoords(rawPorts, 1, { category: 'switch' });

    // Pure determinism & original index preservation
    expect(first).toEqual(second);
    expect(first.map(p => p.id)).toEqual(rawPorts.map(p => p.id));

    assertNormalizedAndNonOverlapping(first, 'Nexus 48+6 mixed');

    const geom = computeParametricPortGeometry(rawPorts, 1, { category: 'switch' });
    assertBoundingBoxesDisjoint(geom, 1, 'Nexus 48+6 geometry');

    // Verify all-fiber switch puts SFP28 primary block left of QSFP28 right-aligned uplink bay
    const maxPrimaryX = Math.max(...first.filter(p => p.type === 'sfp28').map(p => p.xPct!));
    const minUplinkX = Math.min(...first.filter(p => p.type === 'qsfp28').map(p => p.xPct!));
    expect(minUplinkX).toBeGreaterThan(maxPrimaryX);
  });

  it('produces non-overlapping multi-row coordinates for 96-port 2U high-density patch panel', () => {
    const ports: PortDefinition[] = Array.from({ length: 96 }, (_, i) => ({
      id: `lc_${i + 1}`,
      name: `LC ${i + 1}`,
      type: 'lc',
      facing: 'front'
    }));

    const positioned = assignParametricPortCoords(ports, 2, { category: 'patch-panel' });
    expect(positioned.length).toBe(96);
    assertNormalizedAndNonOverlapping(positioned, '96-port 2U LC ODF');

    const geom = computeParametricPortGeometry(ports, 2, { category: 'patch-panel' });
    assertBoundingBoxesDisjoint(geom, 2, '96-port 2U LC ODF geom');

    const rows = new Set(positioned.map(p => p.yPct));
    expect(rows.size).toBe(4);
  });
});
