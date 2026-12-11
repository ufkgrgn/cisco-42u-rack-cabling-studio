// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  validatePortConnection,
  validateCableRun,
  isSfpCageType,
  isFiberConnectorType,
  isPowerPortType,
  isPassivePatchPanel,
  parsePortSpeedMbps,
  FIBER_SINGLEMODE_YELLOW,
  UPLINK_CYAN,
  TRUNK_PURPLE,
  type PortEndpointContext,
} from '../../src/core/domain';
import type {
  CableRun,
  DeviceCatalogItem,
  PortDefinition,
  ProjectModel,
} from '../../src/core/types';

function makeEndpointCtx(
  deviceInstanceId: string,
  port: PortDefinition,
  catalogItem?: DeviceCatalogItem,
  options: { rackId?: string; face?: 'front' | 'rear'; transceiverConnector?: PortEndpointContext['transceiverConnector'] } = {}
): PortEndpointContext {
  return {
    endpoint: {
      rackId: options.rackId ?? 'rack-1',
      deviceInstanceId,
      portId: port.id,
      face: options.face ?? port.facing ?? 'front',
    },
    port,
    catalogItem,
    transceiverConnector: options.transceiverConnector,
  };
}

const SWITCH_CATALOG: DeviceCatalogItem = {
  id: 'cisco-c9300-48p',
  name: 'Cisco Catalyst 9300-48P',
  category: 'switch',
  u: 1,
  manufacturer: 'Cisco',
  ports: [
    { id: 'p1', name: 'Gi1/0/1', type: 'rj45', speed: '1G', poe: true, facing: 'front' },
    { id: 'p2', name: 'Gi1/0/2', type: 'rj45', speed: '1G', poe: true, facing: 'front' },
    { id: 'p3', name: 'Gi1/0/3', type: 'rj45', speed: '100M', poe: false, facing: 'front' },
    { id: 'up1', name: 'Te1/1/1', type: 'sfp+', speed: '10G', facing: 'front' },
    { id: 'up2', name: 'Te1/1/2', type: 'sfp+', speed: '10G', facing: 'front' },
    { id: 'sfp1', name: 'Gi1/1/3', type: 'sfp', speed: '1G', facing: 'front' },
    { id: 'sfp28_1', name: 'Twe1/1/1', type: 'sfp28', speed: '25G', facing: 'front' },
    { id: 'qsfp_1', name: 'Fo1/1/1', type: 'qsfp+', speed: '40G', facing: 'front' },
    { id: 'qsfp28_1', name: 'Hu1/1/1', type: 'qsfp28', speed: '100G', facing: 'front' },
    { id: 'dac1', name: 'DAC 1', type: 'dac', speed: '10G', facing: 'front' },
    { id: 'combo_cu', name: 'Combo Cu', type: 'rj45', speed: '1G', isCombo: true, comboPeerPortId: 'combo_sfp', facing: 'front' },
    { id: 'combo_sfp', name: 'Combo SFP', type: 'sfp', speed: '1G', isCombo: true, comboPeerPortId: 'combo_cu', facing: 'front' },
  ],
  rearPorts: [
    { id: 'psu_1', name: 'PSU 1', type: 'c14', facing: 'rear' },
    { id: 'psu_2', name: 'PSU 2', type: 'c20', facing: 'rear' },
  ],
};

const PATCH_CATALOG: DeviceCatalogItem = {
  id: 'patch-cat6a-24-stp',
  name: 'Cat6A 24-Port Patch Panel',
  category: 'patch-panel',
  u: 1,
  manufacturer: 'Generic',
  ports: [
    { id: 'pt_1', name: 'P 1', type: 'rj45', facing: 'front' },
    { id: 'pt_2', name: 'P 2', type: 'rj45', facing: 'front' },
  ],
};

const ODF_CATALOG: DeviceCatalogItem = {
  id: 'fiber-odf-24',
  name: '24-Port Fiber ODF',
  category: 'patch-panel',
  u: 1,
  manufacturer: 'Generic',
  ports: [
    { id: 'lc_1', name: 'LC 1', type: 'lc', facing: 'front' },
    { id: 'sc_1', name: 'SC 1', type: 'sc', facing: 'front' },
    { id: 'mpo_1', name: 'MPO 1', type: 'mpo', facing: 'front' },
  ],
};

const PDU_CATALOG: DeviceCatalogItem = {
  id: 'pdu-1u-basic',
  name: '1U Rack PDU',
  category: 'pdu',
  u: 1,
  manufacturer: 'Estap',
  powerWatts: 3680,
  ports: [
    { id: 'sensor', name: 'Env Sensor', type: 'terminal', facing: 'front' },
  ],
  rearPorts: [
    { id: 'out_c13_1', name: 'C13 #1', type: 'c13', facing: 'rear' },
    { id: 'out_c13_2', name: 'C13 #2', type: 'c13', facing: 'rear' },
    { id: 'out_c19_1', name: 'C19 #1', type: 'c19', facing: 'rear' },
  ],
};

describe('Domain Engine: Network Rules & Port Compatibility (Headless)', () => {
  it('executes in pure headless Node runtime without DOM globals', () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');
    expect(typeof localStorage).toBe('undefined');
  });

  it('classifies port types and parses speeds accurately', () => {
    expect(isSfpCageType('sfp')).toBe(true);
    expect(isSfpCageType('sfp+')).toBe(true);
    expect(isSfpCageType('sfp28')).toBe(true);
    expect(isSfpCageType('qsfp+')).toBe(true);
    expect(isSfpCageType('qsfp28')).toBe(true);
    expect(isSfpCageType('rj45')).toBe(false);

    expect(isFiberConnectorType('lc')).toBe(true);
    expect(isFiberConnectorType('sc')).toBe(true);
    expect(isFiberConnectorType('mpo')).toBe(true);
    expect(isFiberConnectorType('dac')).toBe(false);

    expect(isPowerPortType('c13')).toBe(true);
    expect(isPowerPortType('c14')).toBe(true);
    expect(isPowerPortType('c19')).toBe(true);
    expect(isPowerPortType('c20')).toBe(true);
    expect(isPowerPortType('rj45')).toBe(false);

    expect(isPassivePatchPanel(PATCH_CATALOG)).toBe(true);
    expect(isPassivePatchPanel(SWITCH_CATALOG)).toBe(false);

    expect(parsePortSpeedMbps({ id: 'a', name: 'a', type: 'rj45', speed: '100M' })).toBe(100);
    expect(parsePortSpeedMbps({ id: 'a', name: 'a', type: 'rj45', speed: '2.5G' })).toBe(2500);
    expect(parsePortSpeedMbps({ id: 'a', name: 'a', type: 'rj45', speed: '1000BASE-T' })).toBe(1000);
    expect(parsePortSpeedMbps({ id: 'a', name: 'a', type: 'sfp+' })).toBe(10000);
    expect(parsePortSpeedMbps({ id: 'a', name: 'a', type: 'qsfp28' })).toBe(100000);
  });

  describe('Self-port, self-loop, duplicate occupancy, and combo conflicts', () => {
    it('blocks connecting a port to itself', () => {
      const p1 = SWITCH_CATALOG.ports[0]!;
      const res = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', p1, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw1', p1, SWITCH_CATALOG),
      });
      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.code === 'SELF_PORT')).toBe(true);
    });

    it('blocks active-device self-loop in strict mode, allows with warning in non-strict mode', () => {
      const p1 = SWITCH_CATALOG.ports[0]!;
      const p2 = SWITCH_CATALOG.ports[1]!;

      const strictRes = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', p1, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw1', p2, SWITCH_CATALOG),
      });
      expect(strictRes.valid).toBe(false);
      expect(strictRes.errors.some((e) => e.code === 'SELF_LOOP')).toBe(true);

      const looseRes = validatePortConnection(
        {
          from: makeEndpointCtx('dev-sw1', p1, SWITCH_CATALOG),
          to: makeEndpointCtx('dev-sw1', p2, SWITCH_CATALOG),
        },
        { strictMode: false }
      );
      expect(looseRes.valid).toBe(true);
      expect(looseRes.warnings.some((w) => w.code === 'SELF_LOOP')).toBe(true);
    });

    it('allows passive patch panel loopback with advisory warning', () => {
      const pt1 = PATCH_CATALOG.ports[0]!;
      const pt2 = PATCH_CATALOG.ports[1]!;
      const res = validatePortConnection({
        from: makeEndpointCtx('dev-pp1', pt1, PATCH_CATALOG),
        to: makeEndpointCtx('dev-pp1', pt2, PATCH_CATALOG),
      });
      expect(res.valid).toBe(true);
      expect(res.warnings.some((w) => w.code === 'PASSIVE_LOOPBACK')).toBe(true);
    });

    it('blocks duplicate endpoint occupancy and combo port peer conflict', () => {
      const p1 = SWITCH_CATALOG.ports[0]!;
      const p2 = SWITCH_CATALOG.ports[1]!;
      const comboCu = SWITCH_CATALOG.ports.find((p) => p.id === 'combo_cu')!;
      const comboSfp = SWITCH_CATALOG.ports.find((p) => p.id === 'combo_sfp')!;

      const existingCables: CableRun[] = [
        {
          id: 'cbl-existing',
          from: { rackId: 'rack-1', deviceInstanceId: 'dev-sw1', portId: 'p1', face: 'front' },
          to: { rackId: 'rack-1', deviceInstanceId: 'dev-pp1', portId: 'pt_1', face: 'front' },
          color: 'Blue',
          category: 'copper',
          routingStyle: 'structured',
        },
        {
          id: 'cbl-combo',
          from: { rackId: 'rack-1', deviceInstanceId: 'dev-sw1', portId: 'combo_sfp', face: 'front' },
          to: { rackId: 'rack-1', deviceInstanceId: 'dev-odf1', portId: 'lc_1', face: 'front' },
          color: 'Yellow',
          category: 'fiber',
          routingStyle: 'structured',
        },
      ];

      const dupRes = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', p1, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', p2, SWITCH_CATALOG),
        existingCables,
      });
      expect(dupRes.valid).toBe(false);
      expect(dupRes.errors.some((e) => e.code === 'PORT_ALREADY_OCCUPIED')).toBe(true);

      // Re-validating the existing cable itself ignores its own id
      const ignoreSelfRes = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', p1, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-pp1', PATCH_CATALOG.ports[0]!, PATCH_CATALOG),
        existingCables,
        ignoreCableId: 'cbl-existing',
      });
      expect(ignoreSelfRes.valid).toBe(true);

      // Combo peer conflict: combo_sfp is already occupied, so combo_cu is blocked
      const comboRes = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', comboCu, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-pp1', PATCH_CATALOG.ports[1]!, PATCH_CATALOG),
        existingCables,
      });
      expect(comboRes.valid).toBe(false);
      expect(comboRes.errors.some((e) => e.code === 'COMBO_PORT_CONFLICT')).toBe(true);
      expect(comboSfp.comboPeerPortId).toBe('combo_cu');
    });
  });

  describe('Media, optical, DAC, speed, and PoE compatibility', () => {
    it('blocks direct copper RJ45 to optical LC/SC/MPO and bare SFP cages', () => {
      const rj45 = SWITCH_CATALOG.ports[0]!;
      const lc = ODF_CATALOG.ports[0]!;
      const sfpPlus = SWITCH_CATALOG.ports.find((p) => p.id === 'up1')!;

      const rj45ToLc = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', rj45, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-odf1', lc, ODF_CATALOG),
      });
      expect(rj45ToLc.valid).toBe(false);
      expect(rj45ToLc.errors.some((e) => e.code === 'MEDIA_MISMATCH')).toBe(true);

      const rj45ToSfp = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', rj45, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', sfpPlus, SWITCH_CATALOG),
      });
      expect(rj45ToSfp.valid).toBe(false);
      expect(rj45ToSfp.errors.some((e) => e.code === 'MEDIA_MISMATCH')).toBe(true);

      // Allowed when a copper RJ45 transceiver (e.g. GLC-TE / SFP-10G-T) is installed in the cage
      const withCopperTransceiver = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', rj45, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', sfpPlus, SWITCH_CATALOG, { transceiverConnector: 'rj45' }),
      });
      expect(withCopperTransceiver.valid).toBe(true);
      expect(withCopperTransceiver.recommendedCategory).toBe('copper');
    });

    it('handles optical SFP/SFP+/SFP28/QSFP+/QSFP28, LC/SC/MPO, and DAC rules', () => {
      const sfp1g = SWITCH_CATALOG.ports.find((p) => p.id === 'sfp1')!;
      const sfp10g = SWITCH_CATALOG.ports.find((p) => p.id === 'up1')!;
      const sfp25g = SWITCH_CATALOG.ports.find((p) => p.id === 'sfp28_1')!;
      const qsfp40g = SWITCH_CATALOG.ports.find((p) => p.id === 'qsfp_1')!;
      const qsfp100g = SWITCH_CATALOG.ports.find((p) => p.id === 'qsfp28_1')!;
      const dac = SWITCH_CATALOG.ports.find((p) => p.id === 'dac1')!;
      const lc = ODF_CATALOG.ports[0]!;
      const sc = ODF_CATALOG.ports[1]!;
      const mpo = ODF_CATALOG.ports[2]!;

      // SFP+ to SFP+ switch uplink -> fiber trunk, yellow
      const sfpPlusPair = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', sfp10g, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', sfp10g, SWITCH_CATALOG),
      });
      expect(sfpPlusPair.valid).toBe(true);
      expect(sfpPlusPair.isFiber).toBe(true);
      expect(sfpPlusPair.recommendedCategory).toBe('fiber');
      expect(sfpPlusPair.recommendedColor).toBe(FIBER_SINGLEMODE_YELLOW);
      expect(sfpPlusPair.effectiveSpeedMbps).toBe(10000);

      // SFP28 to 1G SFP -> blocked speed mismatch
      const sfp28To1g = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', sfp25g, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', sfp1g, SWITCH_CATALOG),
      });
      expect(sfp28To1g.valid).toBe(false);
      expect(sfp28To1g.errors.some((e) => e.code === 'SPEED_MISMATCH')).toBe(true);

      // QSFP28 to QSFP+ -> allowed with speed downgrade warning
      const qsfpDowngrade = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', qsfp100g, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', qsfp40g, SWITCH_CATALOG),
      });
      expect(qsfpDowngrade.valid).toBe(true);
      expect(qsfpDowngrade.warnings.some((w) => w.code === 'SPEED_DOWNGRADE')).toBe(true);
      expect(qsfpDowngrade.effectiveSpeedMbps).toBe(40000);

      // QSFP28 to SFP28 -> allowed with breakout warning
      const qsfpBreakout = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', qsfp100g, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', sfp25g, SWITCH_CATALOG),
      });
      expect(qsfpBreakout.valid).toBe(true);
      expect(qsfpBreakout.warnings.some((w) => w.code === 'BREAKOUT_REQUIRED')).toBe(true);

      // LC to SC -> hybrid warning; MPO to LC -> breakout warning
      const lcToSc = validatePortConnection({
        from: makeEndpointCtx('dev-odf1', lc, ODF_CATALOG),
        to: makeEndpointCtx('dev-odf2', sc, ODF_CATALOG),
      });
      expect(lcToSc.valid).toBe(true);
      expect(lcToSc.warnings.some((w) => w.code === 'CONNECTOR_HYBRID')).toBe(true);

      const mpoToLc = validatePortConnection({
        from: makeEndpointCtx('dev-odf1', mpo, ODF_CATALOG),
        to: makeEndpointCtx('dev-odf2', lc, ODF_CATALOG),
      });
      expect(mpoToLc.valid).toBe(true);
      expect(mpoToLc.warnings.some((w) => w.code === 'BREAKOUT_REQUIRED')).toBe(true);

      // DAC to SFP+ valid ('dac'); DAC to LC optical blocked
      const dacToSfp = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', dac, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', sfp10g, SWITCH_CATALOG),
      });
      expect(dacToSfp.valid).toBe(true);
      expect(dacToSfp.recommendedCategory).toBe('dac');

      const dacToLc = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', dac, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-odf1', lc, ODF_CATALOG),
      });
      expect(dacToLc.valid).toBe(false);
      expect(dacToLc.errors.some((e) => e.code === 'MEDIA_MISMATCH')).toBe(true);
    });

    it('emits PoE warnings, speed downgrade warnings, and switch-to-switch trunk recommendations', () => {
      const p1Poe = SWITCH_CATALOG.ports[0]!; // 1G PoE
      const p3NoPoe = SWITCH_CATALOG.ports[2]!; // 100M non-PoE

      const poeToPoe = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', p1Poe, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', p1Poe, SWITCH_CATALOG),
      });
      expect(poeToPoe.valid).toBe(true);
      expect(poeToPoe.isSwitchToSwitch).toBe(true);
      expect(poeToPoe.recommendedRole).toBe('trunk');
      expect(poeToPoe.recommendedColor).toBe(TRUNK_PURPLE);
      expect(poeToPoe.warnings.some((w) => w.code === 'POE_BOTH_PSE')).toBe(true);

      const speedDown = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', p1Poe, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', p3NoPoe, SWITCH_CATALOG),
      });
      expect(speedDown.valid).toBe(true);
      expect(speedDown.effectiveSpeedMbps).toBe(100);
      expect(speedDown.warnings.some((w) => w.code === 'SPEED_DOWNGRADE')).toBe(true);
      expect(speedDown.warnings.some((w) => w.code === 'POE_ACTIVE_TARGET')).toBe(true);

      // Uplink copper to router WAN -> UPLINK_CYAN
      const routerCatalog: DeviceCatalogItem = {
        id: 'cisco-isr',
        name: 'ISR',
        category: 'router',
        u: 1,
        manufacturer: 'Cisco',
        ports: [{ id: 'ge0', name: 'GE0/0/0', type: 'rj45', speed: '1G', facing: 'front' }],
      };
      const swUplinkCu: PortDefinition = { id: 'up_cu1', name: 'Te1/0/1', type: 'rj45', speed: '10G Uplink', facing: 'front' };
      const uplinkRes = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', swUplinkCu, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-rtr1', routerCatalog.ports[0]!, routerCatalog),
      });
      expect(uplinkRes.valid).toBe(true);
      expect(uplinkRes.recommendedRole).toBe('uplink');
      expect(uplinkRes.recommendedColor).toBe(UPLINK_CYAN);
    });
  });

  describe('IEC 60320 AC Power isolation & pairing (C13/C14/C19/C20)', () => {
    const c13 = PDU_CATALOG.rearPorts![0]!;
    const c13Two = PDU_CATALOG.rearPorts![1]!;
    const c19 = PDU_CATALOG.rearPorts![2]!;
    const c14 = SWITCH_CATALOG.rearPorts![0]!;
    const c20 = SWITCH_CATALOG.rearPorts![1]!;
    const rj45 = SWITCH_CATALOG.ports[0]!;

    it('allows standard C13<->C14 and C19<->C20 power cords', () => {
      const c13ToC14 = validatePortConnection({
        from: makeEndpointCtx('dev-pdu1', c13, PDU_CATALOG, { face: 'rear' }),
        to: makeEndpointCtx('dev-sw1', c14, SWITCH_CATALOG, { face: 'rear' }),
        cableCategory: 'power',
      });
      expect(c13ToC14.valid).toBe(true);
      expect(c13ToC14.recommendedCategory).toBe('power');
      expect(c13ToC14.recommendedRole).toBe('power');

      const c19ToC20 = validatePortConnection({
        from: makeEndpointCtx('dev-pdu1', c19, PDU_CATALOG, { face: 'rear' }),
        to: makeEndpointCtx('dev-sw1', c20, SWITCH_CATALOG, { face: 'rear' }),
        cableCategory: 'power',
      });
      expect(c19ToC20.valid).toBe(true);
      expect(c19ToC20.warnings).toHaveLength(0);
    });

    it('blocks power-to-network, same-gender power, and 10A C13 feeding 16A C20; warns on C19-to-C14 adapter', () => {
      const pwrToData = validatePortConnection({
        from: makeEndpointCtx('dev-pdu1', c13, PDU_CATALOG, { face: 'rear' }),
        to: makeEndpointCtx('dev-sw1', rj45, SWITCH_CATALOG),
      });
      expect(pwrToData.valid).toBe(false);
      expect(pwrToData.errors.some((e) => e.code === 'POWER_ISOLATION_VIOLATION')).toBe(true);

      const outletToOutlet = validatePortConnection({
        from: makeEndpointCtx('dev-pdu1', c13, PDU_CATALOG, { face: 'rear' }),
        to: makeEndpointCtx('dev-pdu2', c13Two, PDU_CATALOG, { face: 'rear' }),
      });
      expect(outletToOutlet.valid).toBe(false);
      expect(outletToOutlet.errors.some((e) => e.code === 'POWER_GENDER_MISMATCH')).toBe(true);

      const c13ToC20 = validatePortConnection({
        from: makeEndpointCtx('dev-pdu1', c13, PDU_CATALOG, { face: 'rear' }),
        to: makeEndpointCtx('dev-sw1', c20, SWITCH_CATALOG, { face: 'rear' }),
      });
      expect(c13ToC20.valid).toBe(false);
      expect(c13ToC20.errors.some((e) => e.code === 'POWER_RATING_MISMATCH')).toBe(true);

      const c19ToC14 = validatePortConnection({
        from: makeEndpointCtx('dev-pdu1', c19, PDU_CATALOG, { face: 'rear' }),
        to: makeEndpointCtx('dev-sw1', c14, SWITCH_CATALOG, { face: 'rear' }),
      });
      expect(c19ToC14.valid).toBe(true);
      expect(c19ToC14.warnings.some((w) => w.code === 'POWER_CONNECTOR_ADAPTER')).toBe(true);
    });

    it('validates a CableRun directly via validateCableRun helper', () => {
      const project: ProjectModel = {
        schemaVersion: 3,
        id: 'p-net',
        name: 'Net Test',
        metadata: { createdAt: '2026-01-01', updatedAt: '2026-01-01' },
        activeRackId: 'rack-1',
        racks: [
          {
            id: 'rack-1',
            name: 'MDF',
            totalU: 42,
            widthMm: 600,
            depthMm: 1000,
            maxLoadKg: 1000,
            positionX: 0,
            devices: [
              { instanceId: 'dev-pdu1', catalogId: PDU_CATALOG.id, rackId: 'rack-1', startU: 1, uHeight: 1, face: 'rear' },
              { instanceId: 'dev-sw1', catalogId: SWITCH_CATALOG.id, rackId: 'rack-1', startU: 10, uHeight: 1, face: 'front' },
            ],
          },
        ],
        cables: [
          {
            id: 'cbl-pwr-1',
            from: { rackId: 'rack-1', deviceInstanceId: 'dev-pdu1', portId: 'out_c13_1', face: 'rear' },
            to: { rackId: 'rack-1', deviceInstanceId: 'dev-sw1', portId: 'psu_1', face: 'rear' },
            color: 'Black',
            category: 'power',
            routingStyle: 'structured',
          },
        ],
        customCatalog: {
          [PDU_CATALOG.id]: PDU_CATALOG,
          [SWITCH_CATALOG.id]: SWITCH_CATALOG,
        },
      };

      const res = validateCableRun(project, project.cables[0]!, {});
      expect(res.valid).toBe(true);
      expect(res.recommendedCategory).toBe('power');

      // Missing endpoint in validateCableRun
      const danglingCable: CableRun = {
        ...project.cables[0]!,
        id: 'cbl-dangling',
        to: { rackId: 'rack-1', deviceInstanceId: 'dev-missing', portId: 'psu_1', face: 'rear' },
      };
      const danglingRes = validateCableRun(project, danglingCable, {});
      expect(danglingRes.valid).toBe(false);
      expect(danglingRes.errors.some((e) => e.code === 'MISSING_ENDPOINT')).toBe(true);
    });

    it('blocks terminal-to-data, MPO-to-1G-SFP, QSFP+-to-1G-SFP, and power category conflicts; advises on passive cross-connect & PoE pass-through', () => {
      const terminal = PDU_CATALOG.ports[0]!;
      const rj45Poe = SWITCH_CATALOG.ports[0]!;
      const sfp1g = SWITCH_CATALOG.ports.find((p) => p.id === 'sfp1')!;
      const qsfp40g = SWITCH_CATALOG.ports.find((p) => p.id === 'qsfp_1')!;
      const mpo = ODF_CATALOG.ports[2]!;
      const pt1 = PATCH_CATALOG.ports[0]!;

      const termToRj45 = validatePortConnection({
        from: makeEndpointCtx('dev-pdu1', terminal, PDU_CATALOG),
        to: makeEndpointCtx('dev-sw1', rj45Poe, SWITCH_CATALOG),
      });
      expect(termToRj45.valid).toBe(false);
      expect(termToRj45.errors.some((e) => e.code === 'MEDIA_MISMATCH')).toBe(true);

      const mpoTo1g = validatePortConnection({
        from: makeEndpointCtx('dev-odf1', mpo, ODF_CATALOG),
        to: makeEndpointCtx('dev-sw1', sfp1g, SWITCH_CATALOG),
      });
      expect(mpoTo1g.valid).toBe(false);
      expect(mpoTo1g.errors.some((e) => e.code === 'FORM_FACTOR_MISMATCH')).toBe(true);

      const qsfpTo1g = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', qsfp40g, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-sw2', sfp1g, SWITCH_CATALOG),
      });
      expect(qsfpTo1g.valid).toBe(false);
      expect(qsfpTo1g.errors.some((e) => e.code === 'FORM_FACTOR_MISMATCH')).toBe(true);

      const powerCatOnCopper = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', rj45Poe, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-pp1', pt1, PATCH_CATALOG),
        cableCategory: 'power',
      });
      expect(powerCatOnCopper.valid).toBe(false);
      expect(powerCatOnCopper.errors.some((e) => e.code === 'CABLE_CATEGORY_MISMATCH')).toBe(true);

      const poeToPatch = validatePortConnection({
        from: makeEndpointCtx('dev-sw1', rj45Poe, SWITCH_CATALOG),
        to: makeEndpointCtx('dev-pp1', pt1, PATCH_CATALOG),
      });
      expect(poeToPatch.valid).toBe(true);
      expect(poeToPatch.warnings.some((w) => w.code === 'POE_PASSIVE_PASSTHROUGH')).toBe(true);

      const panelToPanel = validatePortConnection({
        from: makeEndpointCtx('dev-pp1', pt1, PATCH_CATALOG),
        to: makeEndpointCtx('dev-pp2', pt1, PATCH_CATALOG),
      });
      expect(panelToPanel.valid).toBe(true);
      expect(panelToPanel.warnings.some((w) => w.code === 'PASSIVE_CROSS_CONNECT')).toBe(true);
    });
  });
});
