import { describe, it, expect, beforeEach } from 'vitest';
import { BUILT_IN_CATALOG } from '../../src/core/catalog';
import {
  getCatalogItem,
  getAllCatalogItems,
  registerCustomDevice,
  syncCustomCatalog,
  importNetBoxYaml,
  getParametricPorts,
  catalogSearchEngine,
  CATALOG_ALIASES,
} from '../../src/core/catalog/catalogRegistry';
import { DeviceCatalogItem } from '../../src/core/types';

describe('Hardware Catalog Engine (F3.1)', () => {
  beforeEach(() => {
    // Reset custom catalog registry
    syncCustomCatalog([], false);
  });

  it('contains at least 60 authoritative built-in enterprise catalog items', () => {
    expect(BUILT_IN_CATALOG.length).toBeGreaterThanOrEqual(60);
  });

  it('covers all required device categories', () => {
    const categories = new Set(BUILT_IN_CATALOG.map((item: DeviceCatalogItem) => item.category));
    expect(categories.has('switch')).toBe(true);
    expect(categories.has('router')).toBe(true);
    expect(categories.has('server')).toBe(true);
    expect(categories.has('accessory')).toBe(true);
    expect(categories.has('pdu')).toBe(true);
    expect(categories.has('patch-panel')).toBe(true);
  });

  it('resolves authoritative built-in devices by primary ID', () => {
    const c9300 = getCatalogItem('cisco-catalyst-9300-48p');
    expect(c9300).toBeDefined();
    expect(c9300?.manufacturer).toBe('Cisco');
    expect(c9300?.u).toBe(1);
    expect(c9300?.ports.length).toBe(52); // 48 access ports + 4 SFP+ uplinks

    const dellR650 = getCatalogItem('server-dell-r650');
    expect(dellR650).toBeDefined();
    expect(dellR650?.manufacturer).toBe('Dell');
    expect(dellR650?.u).toBe(1);

    const blank1u = getCatalogItem('blank-panel-1u');
    expect(blank1u).toBeDefined();
    expect(blank1u?.category).toBe('blank');
    expect(blank1u?.ports.length).toBe(0);
  });

  it('resolves legacy aliases without breaking backward compatibility', () => {
    // Legacy switch alias
    const switchAlias = getCatalogItem('cisco-3850-24s');
    expect(switchAlias).toBeDefined();
    expect(switchAlias?.name).toContain('3850');
    expect(switchAlias?.manufacturer).toBe('Cisco');

    // Legacy patch panel alias
    const patchAlias = getCatalogItem('patch-panel-24');
    expect(patchAlias).toBeDefined();
    expect(patchAlias?.name).toContain('Patch Panel');

    // Legacy cable organizer alias
    const organizerAlias = getCatalogItem('cable-organizer-1u');
    expect(organizerAlias).toBeDefined();
    expect(organizerAlias?.name).toContain('Brush Panel');

    // Legacy server alias
    const serverAlias = getCatalogItem('server-dell-r740');
    expect(serverAlias).toBeDefined();
    expect(serverAlias?.name).toContain('R750');
  });

  it('uses original hardware IDs and anchors for projects imported from v1', () => {
    const modernPorts = getCatalogItem('cisco-isr-4431')?.ports;
    try {
      syncCustomCatalog([], true);
      expect(getCatalogItem('cisco-isr-4431')?.ports).toContainEqual(expect.objectContaining({ id: 'ge0_0_2' }));
      expect(getCatalogItem('cisco-9300l-24p')?.ports[0]).toMatchObject({ id: 'p1', xPct: 0.38, yPct: 0.36 });
      expect(getCatalogItem('patch-cat6-48')?.ports).toHaveLength(48);
    } finally {
      syncCustomCatalog([], false);
    }
    expect(getCatalogItem('cisco-isr-4431')?.ports).toBe(modernPorts);
  });

  it('maintains 100% integrity of CATALOG_ALIASES targets in BUILT_IN_CATALOG', () => {
    const catalogIds = new Set(BUILT_IN_CATALOG.map((item: DeviceCatalogItem) => item.id));
    for (const [alias, targetId] of Object.entries(CATALOG_ALIASES)) {
      expect(
        catalogIds.has(targetId),
        `Alias "${alias}" targets "${targetId}" which is missing in BUILT_IN_CATALOG`,
      ).toBe(true);
    }
  });

  it('exposes the legacy D-ring organizer in the built-in catalog and search index', () => {
    const dring = getCatalogItem('organizer-dring-1u');
    expect(dring).toBeDefined();
    expect(dring?.category).toBe('organizer');
    expect(dring?.modelTag).toContain('D-RING');
    expect(BUILT_IN_CATALOG.some((item) => item.id === 'organizer-dring-1u')).toBe(true);
    expect(catalogSearchEngine.search('d-ring').some((item) => item.id === 'organizer-dring-1u')).toBe(true);
  });

  it('registers and retrieves custom user-defined devices', () => {
    const customDev: DeviceCatalogItem = {
      id: 'custom-firewall-test-1',
      name: 'Custom NGFW 1000',
      manufacturer: 'Fortinet',
      category: 'switch',
      u: 2,
      depthMm: 500,
      weightKg: 8.5,
      powerWatts: 150,
      heatBtuPerHour: 512,
      ports: [
        {
          id: 'p1',
          name: 'port1',
          type: 'rj45',
          facing: 'front',
          xPct: 0.1,
          yPct: 0.5,
        },
      ],
    };

    registerCustomDevice(customDev);

    const retrieved = getCatalogItem('custom-firewall-test-1');
    expect(retrieved).toBeDefined();
    expect(retrieved?.name).toBe('Custom NGFW 1000');
    expect(retrieved?.ports.length).toBe(1);

    const all = getAllCatalogItems();
    expect(all.some((d) => d.id === 'custom-firewall-test-1')).toBe(true);
  });

  it('syncs custom catalog items seamlessly with store updates', () => {
    const customList: DeviceCatalogItem[] = [
      {
        id: 'cust-1',
        name: 'Device A',
        manufacturer: 'Custom',
        category: 'custom',
        u: 1,
        depthMm: 400,
        weightKg: 5,
        powerWatts: 50,
        heatBtuPerHour: 171,
        ports: [],
      },
      {
        id: 'cust-2',
        name: 'Device B',
        manufacturer: 'Custom',
        category: 'custom',
        u: 3,
        depthMm: 600,
        weightKg: 15,
        powerWatts: 200,
        heatBtuPerHour: 682,
        ports: [],
      },
    ];

    syncCustomCatalog(customList);
    expect(getCatalogItem('cust-1')).toBeDefined();
    expect(getCatalogItem('cust-2')).toBeDefined();

    // Re-sync with only 1 item
    syncCustomCatalog([customList[0]!]);
    expect(getCatalogItem('cust-1')).toBeDefined();
    expect(getCatalogItem('cust-2')).toBeUndefined();
  });

  it('imports a NetBox YAML device into catalogRegistry and search index via importNetBoxYaml', () => {
    const yaml = [
      'manufacturer: Aruba',
      'model: CX 6200F 24G 4SFP+',
      'slug: aruba-cx-6200f-24g-4sfpp',
      'u_height: 1',
      'is_full_depth: false',
      'weight: 4.3',
      'weight_unit: kg',
      'interfaces:',
      ...Array.from({ length: 24 }, (_, i) => `  - name: 1/1/${i + 1}\n    type: 1000base-t\n    poe_mode: pse`),
      ...Array.from({ length: 4 }, (_, i) => `  - name: 1/1/${25 + i}\n    type: 10gbase-x-sfpp`),
      'power-ports:',
      '  - name: PSU-1',
      '    type: iec-60320-c14',
      '    maximum_draw: 450',
    ].join('\n');

    const result = importNetBoxYaml(yaml);
    expect(result.success).toBe(true);
    expect(result.device?.id).toBe('aruba-cx-6200f-24g-4sfpp');

    const registered = getCatalogItem('aruba-cx-6200f-24g-4sfpp');
    expect(registered).toBeDefined();
    expect(registered?.isCustom).toBe(true);
    expect(registered?.ports.length).toBe(28);
    expect(registered?.rearPorts?.length).toBe(1);

    const searchHits = catalogSearchEngine.search('6200F');
    expect(searchHits.some((item) => item.id === 'aruba-cx-6200f-24g-4sfpp')).toBe(true);

    // Clearing custom catalog removes it from both registry and search index
    syncCustomCatalog([]);
    expect(getCatalogItem('aruba-cx-6200f-24g-4sfpp')).toBeUndefined();
    expect(catalogSearchEngine.search('6200F').some((item) => item.id === 'aruba-cx-6200f-24g-4sfpp')).toBe(false);
  });

  it('computes parametric port coordinates via getParametricPorts for built-in, alias, and coordinate-less custom items', () => {
    // Built-in device with front & rear ports
    const allPorts = getParametricPorts('cisco-catalyst-9300-48p');
    const frontOnly = getParametricPorts('cisco-catalyst-9300-48p', { face: 'front' });
    const rearOnly = getParametricPorts('cisco-catalyst-9300-48p', { face: 'rear' });
    expect(frontOnly.length).toBe(52);
    expect(allPorts.length).toBe(frontOnly.length + rearOnly.length);
    expect(allPorts.every((p) => p.xPct >= 0 && p.xPct <= 1 && p.yPct >= 0 && p.yPct <= 1)).toBe(true);
    expect(allPorts.every((p) => p.widthMm > 0 && p.heightMm > 0)).toBe(true);

    // Alias resolution
    const aliasPorts = getParametricPorts('cisco-9300-48p', { face: 'front' });
    expect(aliasPorts.length).toBe(52);

    // Custom device registered WITHOUT xPct/yPct gets parametric coordinates automatically
    registerCustomDevice({
      id: 'custom-no-coords-switch',
      name: 'Coordinate-Less 8P Switch',
      manufacturer: 'Generic',
      category: 'switch',
      u: 1,
      ports: Array.from({ length: 8 }, (_, i) => ({
        id: `p_${i + 1}`,
        name: `Port ${i + 1}`,
        type: 'rj45',
      })),
    });

    const generated = getParametricPorts('custom-no-coords-switch', { face: 'front' });
    expect(generated.length).toBe(8);
    expect(generated.every((p) => Number.isFinite(p.xPct) && p.xPct >= 0 && p.xPct <= 1)).toBe(true);
    expect(generated.every((p) => Number.isFinite(p.yPct) && p.yPct >= 0 && p.yPct <= 1)).toBe(true);

    // Unknown catalog ID returns empty array
    expect(getParametricPorts('non-existent-device')).toEqual([]);
  });
});

describe('Cisco switch library', () => {
  it('lists selectable families with complete front coordinates and distinct catalog ids', () => {
    expect(new Set(BUILT_IN_CATALOG.map(item => item.id)).size).toBe(BUILT_IN_CATALOG.length);

    const switches = BUILT_IN_CATALOG.filter(item => item.manufacturer === 'Cisco' &&
      ['switch','compact','fiber-switch'].includes(item.category));
    expect(new Set(switches.map(item=>item.id)).size).toBe(switches.length);
    for (const tag of ['C9500-32QC','N9K-C9336C-FX2','CBS350-48P-4G','C9300L-48P-4X']) {
      expect(switches.some(item=>item.modelTag === tag)).toBe(true);
    }
    for (const item of switches) {
      expect(item.ports.length).toBeGreaterThan(0);
      expect(item.ports.every(p=>Number.isFinite(p.xPct) && Number.isFinite(p.yPct))).toBe(true);
    }
  });

  it('includes expanded Cisco datacenter, SAN, Catalyst, and edge models with valid port geometry', () => {
    const expectedIds = [
      'cisco-nexus-93180yc-fx3',
      'cisco-nexus-93108tc-fx3p',
      'cisco-nexus-9348gc-fxp',
      'cisco-nexus-9332c',
      'cisco-mds-9148t',
      'cisco-ucs-6454',
      'cisco-catalyst-9500-32c',
      'cisco-catalyst-9300-48t',
      'cisco-firewall-3130',
      'cisco-catalyst-8300-1n1s-6t'
    ];
    for (const id of expectedIds) {
      const item = getCatalogItem(id);
      expect(item, `missing catalog item: ${id}`).toBeDefined();
      expect(item!.u).toBe(1);
      expect(item!.manufacturer).toBe('Cisco');
      expect(item!.ports.every(p => Number.isFinite(p.xPct) && Number.isFinite(p.yPct))).toBe(true);
      expect((item!.rearPorts ?? []).every(p => Number.isFinite(p.xPct) && Number.isFinite(p.yPct))).toBe(true);
    }

    const fx3Results = catalogSearchEngine.search('93180YC-FX3');
    expect(fx3Results.some(r => r.id === 'cisco-nexus-93180yc-fx3')).toBe(true);
    const mdsResults = catalogSearchEngine.search('MDS 9148T');
    expect(mdsResults.some(r => r.id === 'cisco-mds-9148t')).toBe(true);
  });
});
