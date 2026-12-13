import { withPhysicalProfile } from '../physicalProfiles';
import type { DeviceCatalogItem, PortDefinition, PortType } from '../../types';

function calcBtu(watts: number): number {
  return Math.round(watts * 3.412142);
}

interface RowPortOptions {
  startIdx?: number;
  speed?: string;
  poe?: boolean;
  xStart?: number;
  xEnd?: number;
  idPrefix?: string;
  group?: string;
}

function make2RowPorts(
  count: number,
  prefix: string,
  type: PortType,
  opts: RowPortOptions = {}
): PortDefinition[] {
  const {
    startIdx = 1,
    speed = '1G',
    poe = false,
    xStart = 0.06,
    xEnd = 0.78,
    idPrefix = 'p',
    group
  } = opts;
  const cols = Math.ceil(count / 2);
  const ports: PortDefinition[] = [];
  for (let i = 0; i < count; i++) {
    const col = Math.floor(i / 2);
    const row = i % 2;
    const xPct = cols > 1
      ? Number((xStart + (col / (cols - 1)) * (xEnd - xStart)).toFixed(4))
      : Number(((xStart + xEnd) / 2).toFixed(4));
    const yPct = row === 0 ? 0.28 : 0.72;
    ports.push({
      id: `${idPrefix}${startIdx + i}`,
      name: `${prefix}${startIdx + i}`,
      type,
      row,
      speed,
      poe,
      xPct,
      yPct,
      facing: 'front',
      connectorGender: 'female',
      ...(group !== undefined ? { group } : {})
    });
  }
  return ports;
}

interface UplinkPortOptions {
  startIdx?: number;
  speed?: string;
  poe?: boolean;
  xStart?: number;
  xEnd?: number;
  idPrefix?: string;
  group?: string;
}

function makeUplinkPorts(
  count: number,
  prefix: string,
  type: PortType,
  opts: UplinkPortOptions = {}
): PortDefinition[] {
  const {
    startIdx = 1,
    speed = '10G',
    poe = false,
    xStart = 0.80,
    xEnd = 0.95,
    idPrefix = 'up',
    group = 'uplink'
  } = opts;
  const ports: PortDefinition[] = [];
  for (let i = 0; i < count; i++) {
    const xPct = count > 1
      ? Number((xStart + (i / (count - 1)) * (xEnd - xStart)).toFixed(4))
      : Number(((xStart + xEnd) / 2).toFixed(4));
    ports.push({
      id: `${idPrefix}${startIdx + i}`,
      name: `${prefix}${startIdx + i}`,
      type,
      row: 0,
      speed,
      poe,
      xPct,
      yPct: 0.5,
      facing: 'front',
      connectorGender: 'female',
      group
    });
  }
  return ports;
}

function dualPsuRear(idPrefix = 'psu'): PortDefinition[] {
  return [
    {
      id: `${idPrefix}-a`,
      name: 'PSU-A (AC C14)',
      type: 'c14',
      speed: 'AC',
      xPct: 0.14,
      yPct: 0.5,
      facing: 'rear',
      connectorGender: 'male'
    },
    {
      id: `${idPrefix}-b`,
      name: 'PSU-B (AC C14)',
      type: 'c14',
      speed: 'AC',
      xPct: 0.86,
      yPct: 0.5,
      facing: 'rear',
      connectorGender: 'male'
    }
  ];
}

function dcDevice(
  spec: Omit<DeviceCatalogItem, 'manufacturer' | 'heatBtu' | 'heatBtuPerHour'> & { powerWatts: number }
): DeviceCatalogItem {
  const btu = calcBtu(spec.powerWatts);
  return {
    ...spec,
    manufacturer: 'Cisco',
    heatBtu: btu,
    heatBtuPerHour: btu
  };
}

const rawDatacenterDevices: DeviceCatalogItem[] = [
  // 1. Datacenter Leaf / ToR (Nexus 9300 & 3100)
  dcDevice({
    id: 'cisco-nexus-93180yc-fx3',
    name: 'Cisco Nexus 93180YC-FX3 (48x 25G SFP28 + 6x 100G)',
    category: 'switch',
    u: 1,
    modelTag: 'N9K-C93180YC-FX3',
    desc: '48x 1/10/25G SFP28 + 6x 40/100G QSFP28 Cloud Scale leaf switch',
    depthMm: 542,
    weightKg: 8.6,
    powerWatts: 420,
    dualPsu: true,
    ports: [
      ...make2RowPorts(48, 'Eth1/', 'sfp28', { speed: '25G', xStart: 0.05, xEnd: 0.69 }),
      ...makeUplinkPorts(6, 'Eth1/', 'qsfp28', { startIdx: 49, speed: '100G', xStart: 0.76, xEnd: 0.95 })
    ],
    rearPorts: dualPsuRear('n9k93180fx3')
  }),
  dcDevice({
    id: 'cisco-nexus-93180yc-ex',
    name: 'Cisco Nexus 93180YC-EX (48x 25G SFP28 + 6x 100G)',
    category: 'switch',
    u: 1,
    modelTag: 'N9K-C93180YC-EX',
    desc: '48x 10/25G SFP28 + 6x 40/100G QSFP28 datacenter ToR leaf switch',
    depthMm: 572,
    weightKg: 8.9,
    powerWatts: 450,
    dualPsu: true,
    ports: [
      ...make2RowPorts(48, 'Eth1/', 'sfp28', { speed: '25G', xStart: 0.05, xEnd: 0.69 }),
      ...makeUplinkPorts(6, 'Eth1/', 'qsfp28', { startIdx: 49, speed: '100G', xStart: 0.76, xEnd: 0.95 })
    ],
    rearPorts: dualPsuRear('n9k93180ex')
  }),
  dcDevice({
    id: 'cisco-nexus-93108tc-fx3p',
    name: 'Cisco Nexus 93108TC-FX3P (48x 10G-T PoE + 6x 100G)',
    category: 'switch',
    u: 1,
    modelTag: 'N9K-C93108TC-FX3P',
    desc: '48x 100M/1G/10GBASE-T PoE+ + 6x 40/100G QSFP28 leaf switch',
    depthMm: 556,
    weightKg: 9.2,
    powerWatts: 520,
    dualPsu: true,
    ports: [
      ...make2RowPorts(48, 'Eth1/', 'rj45', { speed: '10G', poe: true, xStart: 0.05, xEnd: 0.69 }),
      ...makeUplinkPorts(6, 'Eth1/', 'qsfp28', { startIdx: 49, speed: '100G', xStart: 0.76, xEnd: 0.95 })
    ],
    rearPorts: dualPsuRear('n9k93108fx3p')
  }),
  dcDevice({
    id: 'cisco-nexus-93108tc-ex',
    name: 'Cisco Nexus 93108TC-EX (48x 10GBASE-T + 6x 100G)',
    category: 'switch',
    u: 1,
    modelTag: 'N9K-C93108TC-EX',
    desc: '48x 100M/1G/10GBASE-T + 6x 40/100G QSFP28 copper ToR switch',
    depthMm: 572,
    weightKg: 8.8,
    powerWatts: 460,
    dualPsu: true,
    ports: [
      ...make2RowPorts(48, 'Eth1/', 'rj45', { speed: '10G', xStart: 0.05, xEnd: 0.69 }),
      ...makeUplinkPorts(6, 'Eth1/', 'qsfp28', { startIdx: 49, speed: '100G', xStart: 0.76, xEnd: 0.95 })
    ],
    rearPorts: dualPsuRear('n9k93108ex')
  }),
  dcDevice({
    id: 'cisco-nexus-9348gc-fxp',
    name: 'Cisco Nexus 9348GC-FXP (48x 1G + 4x 25G + 2x 100G)',
    category: 'switch',
    u: 1,
    modelTag: 'N9K-C9348GC-FXP',
    desc: '48x 1GBASE-T OOB/Mgmt + 4x 25G SFP28 + 2x 100G QSFP28 switch',
    depthMm: 500,
    weightKg: 7.4,
    powerWatts: 195,
    dualPsu: true,
    ports: [
      ...make2RowPorts(48, 'Eth1/', 'rj45', { speed: '1G', xStart: 0.05, xEnd: 0.66 }),
      ...makeUplinkPorts(4, 'Eth1/', 'sfp28', { startIdx: 49, speed: '25G', xStart: 0.72, xEnd: 0.84 }),
      ...makeUplinkPorts(2, 'Eth1/', 'qsfp28', { startIdx: 53, speed: '100G', idPrefix: 'q', xStart: 0.89, xEnd: 0.95 })
    ],
    rearPorts: dualPsuRear('n9k9348fxp')
  }),
  dcDevice({
    id: 'cisco-nexus-3172pq',
    name: 'Cisco Nexus 3172PQ (48x 10G SFP+ + 6x 40G QSFP+)',
    category: 'switch',
    u: 1,
    modelTag: 'N3K-C3172PQ-10GE',
    desc: '48x 1/10G SFP+ + 6x 40G QSFP+ low-latency datacenter ToR switch',
    depthMm: 569,
    weightKg: 9.5,
    powerWatts: 340,
    dualPsu: true,
    ports: [
      ...make2RowPorts(48, 'Eth1/', 'sfp+', { speed: '10G', xStart: 0.05, xEnd: 0.69 }),
      ...makeUplinkPorts(6, 'Eth1/', 'qsfp+', { startIdx: 49, speed: '40G', xStart: 0.76, xEnd: 0.95 })
    ],
    rearPorts: dualPsuRear('n3k3172pq')
  }),

  // 2. Datacenter Spine 100G / 400G (Nexus 9300)
  dcDevice({
    id: 'cisco-nexus-9332c',
    name: 'Cisco Nexus 9332C (32x 100G QSFP28 Spine)',
    category: 'switch',
    u: 1,
    modelTag: 'N9K-C9332C',
    desc: '32x 40/100G QSFP28 Cloud Scale datacenter spine switch',
    depthMm: 564,
    weightKg: 9.8,
    powerWatts: 550,
    dualPsu: true,
    ports: make2RowPorts(32, 'Eth1/', 'qsfp28', { speed: '100G', xStart: 0.14, xEnd: 0.88 }),
    rearPorts: dualPsuRear('n9k9332c')
  }),
  dcDevice({
    id: 'cisco-nexus-93600cd-gx',
    name: 'Cisco Nexus 93600CD-GX (28x 100G + 8x 400G)',
    category: 'switch',
    u: 1,
    modelTag: 'N9K-C93600CD-GX',
    desc: '28x 100G QSFP28 + 8x 400G QSFP-DD high-density leaf/spine switch',
    depthMm: 590,
    weightKg: 10.6,
    powerWatts: 680,
    dualPsu: true,
    ports: [
      ...make2RowPorts(28, 'Eth1/', 'qsfp28', { speed: '100G', xStart: 0.08, xEnd: 0.64 }),
      ...make2RowPorts(8, 'Eth1/', 'qsfp28', { startIdx: 29, speed: '400G', idPrefix: 'q400-', xStart: 0.73, xEnd: 0.94, group: '400g' })
    ],
    rearPorts: dualPsuRear('n9k93600cdgx')
  }),
  dcDevice({
    id: 'cisco-nexus-9316d-gx',
    name: 'Cisco Nexus 9316D-GX (16x 400G QSFP-DD Spine)',
    category: 'switch',
    u: 1,
    modelTag: 'N9K-C9316D-GX',
    desc: '16x 400G QSFP-DD 6.4Tbps Cloud Scale spine switch',
    depthMm: 574,
    weightKg: 9.9,
    powerWatts: 540,
    dualPsu: true,
    ports: make2RowPorts(16, 'Eth1/', 'qsfp28', { speed: '400G', xStart: 0.22, xEnd: 0.88 }),
    rearPorts: dualPsuRear('n9k9316dgx')
  }),

  // 3. SAN Fibre Channel & UCS Fabric Interconnect
  dcDevice({
    id: 'cisco-mds-9148t',
    name: 'Cisco MDS 9148T (48x 32G FC SAN Switch)',
    category: 'fiber-switch',
    u: 1,
    modelTag: 'DS-C9148T-K9',
    desc: '48x 32G Fibre Channel SFP28 multiline SAN fabric switch',
    depthMm: 550,
    weightKg: 8.6,
    powerWatts: 280,
    dualPsu: true,
    ports: make2RowPorts(48, 'fc1/', 'sfp28', { speed: '32G FC', xStart: 0.08, xEnd: 0.88 }),
    rearPorts: dualPsuRear('mds9148t')
  }),
  dcDevice({
    id: 'cisco-mds-9132t',
    name: 'Cisco MDS 9132T (32x 32G FC SAN Switch)',
    category: 'fiber-switch',
    u: 1,
    modelTag: 'DS-C9132T-K9',
    desc: '32x 32G Fibre Channel SFP28 modular SAN fabric switch',
    depthMm: 550,
    weightKg: 8.3,
    powerWatts: 240,
    dualPsu: true,
    ports: make2RowPorts(32, 'fc1/', 'sfp28', { speed: '32G FC', xStart: 0.14, xEnd: 0.88 }),
    rearPorts: dualPsuRear('mds9132t')
  }),
  dcDevice({
    id: 'cisco-ucs-6454',
    name: 'Cisco UCS 6454 Fabric Interconnect (48x 25G + 6x 100G)',
    category: 'fiber-switch',
    u: 1,
    modelTag: 'UCS-FI-6454',
    desc: '54-port unified Ethernet/FC Fabric Interconnect for UCS blades & rack servers',
    depthMm: 559,
    weightKg: 9.3,
    powerWatts: 480,
    dualPsu: true,
    ports: [
      ...make2RowPorts(48, 'Eth1/', 'sfp28', { speed: '25G', xStart: 0.05, xEnd: 0.69 }),
      ...makeUplinkPorts(6, 'Eth1/', 'qsfp28', { startIdx: 49, speed: '100G', xStart: 0.76, xEnd: 0.95 })
    ],
    rearPorts: dualPsuRear('ucs6454')
  }),

  // 4. Enterprise Catalyst Missing 1U Models
  dcDevice({
    id: 'cisco-catalyst-9500-32c',
    name: 'Cisco Catalyst 9500-32C (32x 100G QSFP28 Core)',
    category: 'switch',
    u: 1,
    modelTag: 'C9500-32C',
    desc: '32x 40/100G QSFP28 campus distribution and core switch',
    depthMm: 540,
    weightKg: 9.7,
    powerWatts: 520,
    dualPsu: true,
    ports: make2RowPorts(32, 'Hu1/0/', 'qsfp28', { speed: '100G', xStart: 0.14, xEnd: 0.88 }),
    rearPorts: dualPsuRear('c950032c')
  }),
  dcDevice({
    id: 'cisco-catalyst-9300-24t',
    name: 'Cisco Catalyst 9300-24T (24x 1G Data + 4x 10G)',
    category: 'switch',
    u: 1,
    modelTag: 'C9300-24T',
    desc: '24x 1GBASE-T stackable enterprise access switch (non-PoE) + 4x 10G SFP+',
    depthMm: 445,
    weightKg: 6.4,
    powerWatts: 115,
    dualPsu: true,
    ports: [
      ...make2RowPorts(24, 'Gi1/0/', 'rj45', { speed: '1G', poe: false, xStart: 0.08, xEnd: 0.66 }),
      ...makeUplinkPorts(4, 'Te1/1/', 'sfp+', { speed: '10G', xStart: 0.76, xEnd: 0.94 })
    ],
    rearPorts: dualPsuRear('c930024t')
  }),
  dcDevice({
    id: 'cisco-catalyst-9300-48t',
    name: 'Cisco Catalyst 9300-48T (48x 1G Data + 4x 10G)',
    category: 'switch',
    u: 1,
    modelTag: 'C9300-48T',
    desc: '48x 1GBASE-T stackable enterprise access switch (non-PoE) + 4x 10G SFP+',
    depthMm: 445,
    weightKg: 6.8,
    powerWatts: 145,
    dualPsu: true,
    ports: [
      ...make2RowPorts(48, 'Gi1/0/', 'rj45', { speed: '1G', poe: false, xStart: 0.05, xEnd: 0.72 }),
      ...makeUplinkPorts(4, 'Te1/1/', 'sfp+', { speed: '10G', xStart: 0.79, xEnd: 0.95 })
    ],
    rearPorts: dualPsuRear('c930048t')
  }),
  dcDevice({
    id: 'cisco-catalyst-9300-24ux',
    name: 'Cisco Catalyst 9300-24UX (24x mGig UPOE + 4x 25G)',
    category: 'switch',
    u: 1,
    modelTag: 'C9300-24UX',
    desc: '24x 100M/1G/2.5G/5G/10G Multigigabit UPOE switch + 4x 25G SFP28 uplinks',
    depthMm: 488,
    weightKg: 7.5,
    powerWatts: 760,
    dualPsu: true,
    ports: [
      ...make2RowPorts(24, 'Twe1/0/', 'rj45', { speed: '10G', poe: true, xStart: 0.08, xEnd: 0.66 }),
      ...makeUplinkPorts(4, 'Twe1/1/', 'sfp28', { speed: '25G', xStart: 0.76, xEnd: 0.94 })
    ],
    rearPorts: dualPsuRear('c930024ux')
  }),
  dcDevice({
    id: 'cisco-catalyst-9300x-48tx',
    name: 'Cisco Catalyst 9300X-48TX (48x 10G mGig + 4x 100G)',
    category: 'switch',
    u: 1,
    modelTag: 'C9300X-48TX',
    desc: '48x 10G Multigigabit UPOE+ high-density Wi-Fi 6E/7 switch + 4x 100G uplinks',
    depthMm: 488,
    weightKg: 8.2,
    powerWatts: 960,
    dualPsu: true,
    ports: [
      ...make2RowPorts(48, 'Twe1/0/', 'rj45', { speed: '10G', poe: true, xStart: 0.05, xEnd: 0.70 }),
      ...makeUplinkPorts(4, 'Hu1/1/', 'qsfp28', { speed: '100G', xStart: 0.78, xEnd: 0.95 })
    ],
    rearPorts: dualPsuRear('c9300x48tx')
  }),
  dcDevice({
    id: 'cisco-catalyst-9200cx-12p',
    name: 'Cisco Catalyst 9200CX-12P (12x PoE+ Fanless Compact)',
    category: 'compact',
    u: 1,
    modelTag: 'C9200CX-12P-2X2G',
    desc: '12x 1G PoE+ compact fanless switch + 2x 10G SFP+ & 2x 1G RJ45 uplinks',
    depthMm: 277,
    weightKg: 3.1,
    powerWatts: 280,
    dualPsu: false,
    ports: [
      ...make2RowPorts(12, 'Gi1/0/', 'rj45', { speed: '1G', poe: true, xStart: 0.14, xEnd: 0.62 }),
      ...makeUplinkPorts(2, 'Te1/1/', 'sfp+', { speed: '10G', idPrefix: 'sfp', xStart: 0.72, xEnd: 0.80 }),
      ...makeUplinkPorts(2, 'Gi1/1/', 'rj45', { startIdx: 3, speed: '1G', idPrefix: 'cu', xStart: 0.86, xEnd: 0.94 })
    ],
    rearPorts: [
      {
        id: 'c9200cx-psu',
        name: 'AC Input (C14)',
        type: 'c14',
        speed: 'AC',
        xPct: 0.5,
        yPct: 0.5,
        facing: 'rear',
        connectorGender: 'male'
      }
    ]
  }),

  // 5. Datacenter Security & Edge Routing
  dcDevice({
    id: 'cisco-firewall-3130',
    name: 'Cisco Secure Firewall 3130 (8x 1G + 8x 10G + 4x 25G)',
    category: 'router',
    u: 1,
    modelTag: 'FPR3130-NGFW-K9',
    desc: '1U enterprise/datacenter NGFW appliance (43 Gbps firewall throughput)',
    depthMm: 508,
    weightKg: 9.1,
    powerWatts: 350,
    dualPsu: true,
    ports: [
      ...make2RowPorts(8, 'Eth1/', 'rj45', { speed: '1G', xStart: 0.14, xEnd: 0.42 }),
      ...make2RowPorts(8, 'Eth1/', 'sfp+', { startIdx: 9, speed: '10G', idPrefix: 'sfp', xStart: 0.49, xEnd: 0.72, group: '10g' }),
      ...makeUplinkPorts(4, 'Eth1/', 'sfp28', { startIdx: 17, speed: '25G', idPrefix: 'sfp28', xStart: 0.78, xEnd: 0.94, group: '25g' })
    ],
    rearPorts: dualPsuRear('fpr3130')
  }),
  dcDevice({
    id: 'cisco-catalyst-8300-1n1s-6t',
    name: 'Cisco Catalyst 8300-1N1S-6T (6x 1G + 2x 10G SD-WAN)',
    category: 'router',
    u: 1,
    modelTag: 'C8300-1N1S-6T',
    desc: '1U SD-WAN edge router with 6x 1G RJ45 + 2x 10G SFP+ built-in WAN ports',
    depthMm: 465,
    weightKg: 7.3,
    powerWatts: 250,
    dualPsu: true,
    ports: [
      ...makeUplinkPorts(6, 'Gi0/0/', 'rj45', { startIdx: 0, speed: '1G', idPrefix: 'wan', xStart: 0.18, xEnd: 0.56, group: 'wan-rj45' }),
      ...makeUplinkPorts(2, 'Te0/0/', 'sfp+', { startIdx: 0, speed: '10G', idPrefix: 'sfp', xStart: 0.68, xEnd: 0.80, group: 'wan-sfp+' })
    ],
    rearPorts: dualPsuRear('c8300-6t')
  })
];

export const CISCO_DATACENTER_DEVICES: DeviceCatalogItem[] = rawDatacenterDevices.map(withPhysicalProfile);
