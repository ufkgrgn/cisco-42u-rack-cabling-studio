import { DeviceCatalogItem } from '../types';
import { withPhysicalProfile } from './physicalProfiles';
import { CISCO_DEVICES } from './data/ciscoDevices';
import { CISCO_DATACENTER_DEVICES } from './data/ciscoDatacenterDevices';
import { SERVER_DEVICES } from './data/serverDevices';
import { CABINET_MODELS } from './data/cabinetModels';
import { ACCESSORIES } from './data/accessories';
import { PDU_DEVICES } from './data/pduDevices';
import { PATCH_PANELS } from './data/patchPanels';
import { TRANSCEIVERS } from './data/transceivers';
import legacyCatalog from './data/legacyCatalog.json';
import { CatalogSearchEngine } from './search/CatalogSearchEngine';
import {
  assignParametricPortCoords,
  computeParametricPortGeometry,
  type ParametricPort
} from './faceplateLayout';
import {
  importNetBoxDeviceTypeYaml,
  type NetBoxImportOptions,
  type NetBoxImportResult
} from './netboxImporter';

export { TRANSCEIVERS };

const legacyItems = (legacyCatalog as DeviceCatalogItem[]).map(withPhysicalProfile);
const legacyBySku = new Map(legacyItems
  .filter((item) => item.modelTag && item.ports.length && item.ports.every((port) => port.xPct !== undefined))
  .map((item) => [item.modelTag!.toLowerCase(), item]));

function alignSwitchFaceplate(item: DeviceCatalogItem): DeviceCatalogItem {
  if (item.category !== 'switch' || !item.modelTag) return item;
  const reference = legacyBySku.get(item.modelTag.toLowerCase());
  if (!reference || reference.ports.length !== item.ports.length) return item;
  const sameBanks = item.ports.every((port, index) =>
    (port.type === 'rj45') === (reference.ports[index]?.type === 'rj45'));
  if (!sameBanks) return item;
  return {
    ...item,
    ports: item.ports.map((port, index) => {
      const { xPct, yPct } = reference.ports[index]!;
      return { ...port, xPct, yPct };
    }),
  };
}

// Include switch SKUs available only in the v1 library, keeping canonical IDs for duplicates.
const skuKey = (item: DeviceCatalogItem) => (item.modelTag || item.name).toUpperCase().split(' ')[0]!;
const knownModels = new Set([...CISCO_DEVICES, ...CISCO_DATACENTER_DEVICES].map(skuKey));
const additionalSwitches = legacyItems.filter(item => {
  if (item.manufacturer !== 'Cisco' || !['switch','fiber-switch','compact'].includes(item.category)) return false;
  const sku = skuKey(item);
  if (knownModels.has(sku) || (!item.id.startsWith('cisco-m-') &&
      legacyItems.some(other => other.id.startsWith('cisco-m-') && skuKey(other) === sku))) return false;
  knownModels.add(sku);
  return true;
}).map(item => ({
  ...item,
  ports: assignParametricPortCoords(item.ports, item.u, {category:item.category,preserveExisting:true}),
  rearPorts: assignParametricPortCoords(item.rearPorts ?? [], item.u, {category:item.category,preserveExisting:true,defaultFacing:'rear'}),
}));

// Master built-in catalog list containing all authoritative hardware definitions
export const BUILT_IN_CATALOG: DeviceCatalogItem[] = [
  ...CISCO_DEVICES.map(alignSwitchFaceplate),
  ...CISCO_DATACENTER_DEVICES,
  ...additionalSwitches,
  ...SERVER_DEVICES,
  ...CABINET_MODELS,
  ...ACCESSORIES,
  ...PDU_DEVICES,
  ...PATCH_PANELS
];

// Legacy keys can refer to different hardware or port IDs than a modern alias.
let preferLegacyPorts = false;

// Legacy alias map to guarantee 100% backward compatibility
export const CATALOG_ALIASES: Record<string, string> = {
  'cisco-3850-24s': 'cisco-catalyst-3850-24s',
  'cisco-c9300-48p': 'cisco-catalyst-9300-48p',
  'cisco-9300-48p': 'cisco-catalyst-9300-48p',
  'cisco-catalyst-9300': 'cisco-catalyst-9300-48p',
  'cisco-9300-48u': 'cisco-catalyst-9300-48p',
  'cisco-asr-1001-x': 'cisco-asr-1001x',
  'nexus-93180yc': 'cisco-nexus-93180yc',
  'cisco-9500-24y4c': 'cisco-catalyst-9500-24y4c',
  'cisco-9300x-48hx': 'cisco-catalyst-9300x-48hx',
  'cisco-9300l-24p': 'cisco-catalyst-9300l-24p',
  'cisco-9200l-24p': 'cisco-catalyst-9200l-24p',
  'cisco-9200-48p': 'cisco-catalyst-9200-48p',
  'cisco-1000-24p': 'cisco-catalyst-1000-24p',
  'cisco-1000-48p': 'cisco-catalyst-1000-48p',
  'cisco-2960x-24ps': 'cisco-catalyst-2960x-24ps',
  'cisco-2960xr-24ps': 'cisco-catalyst-2960xr-24ps',
  'cisco-2960x-24ts': 'cisco-catalyst-2960x-24ts',
  'cisco-2960-24pc': 'cisco-catalyst-2960-24pc',
  'cisco-2960-24tc': 'cisco-catalyst-2960-24tc',
  'cisco-2960-48tc': 'cisco-catalyst-2960-48tc',
  'cisco-3560x-24t': 'cisco-catalyst-3560x-24t',
  'cisco-3560-8pc': 'cisco-catalyst-3560-8pc',
  'cisco-2960cx-8pc': 'cisco-catalyst-2960cx-8pc',
  'cisco-2960g-8tc': 'cisco-catalyst-2960g-8tc',
  'patch-panel-24': 'patch-cat6a-24-stp',
  'patch-cat6-24': 'patch-cat6a-24-stp',
  'cable-organizer-1u': 'brush-panel-1u',
  'organizer-1u': 'brush-panel-1u',
  'organizer-2u': 'organizer-2u-5ring',
  'server-dell-r740': 'server-dell-r750',
  'fiber-odf-24': 'fiber-odf-24-om4',
  'fiber-odf-48': 'fiber-odf-48-om4',
  'pdu-8port-1u': 'pdu-1u-basic-8c13'
};

// Singleton master registry map
export const catalogRegistry = new Map<string, DeviceCatalogItem>();

function initBuiltInRegistry(): void {
  // Register canonical items
  for (const item of BUILT_IN_CATALOG) {
    catalogRegistry.set(item.id, item);
  }

  // Register legacy aliases pointing to target items
  for (const [aliasId, canonicalId] of Object.entries(CATALOG_ALIASES)) {
    const canonicalItem = catalogRegistry.get(canonicalId);
    if (canonicalItem && !catalogRegistry.has(aliasId)) {
      catalogRegistry.set(aliasId, {
        ...canonicalItem,
        id: aliasId // Keep alias ID so tests checking dev.catalogId get exact match
      });
    }
  }
  for (const item of legacyItems) {
    if (preferLegacyPorts || !catalogRegistry.has(item.id)) catalogRegistry.set(item.id, item);
  }
}

initBuiltInRegistry();

// Search Engine Singleton
export const catalogSearchEngine = new CatalogSearchEngine(BUILT_IN_CATALOG);

/**
 * Resolves a catalog item by ID or alias.
 */
export function getCatalogItem(id: string): DeviceCatalogItem | undefined {
  if (!id) return undefined;
  if (catalogRegistry.has(id)) {
    return catalogRegistry.get(id);
  }
  const canonicalId = CATALOG_ALIASES[id];
  if (canonicalId && catalogRegistry.has(canonicalId)) {
    return catalogRegistry.get(canonicalId);
  }
  return undefined;
}

/**
 * Returns all active catalog items (built-in and custom).
 */
export function getAllCatalogItems(): DeviceCatalogItem[] {
  return Array.from(catalogRegistry.values());
}

/**
 * Registers a user-defined custom device definition into the active registry.
 */
export function registerCustomDevice(device: DeviceCatalogItem): void {
  const customItem: DeviceCatalogItem = {
    ...device,
    isCustom: true
  };
  catalogRegistry.set(customItem.id, customItem);
  catalogSearchEngine.addCustomItem(customItem);
}

/**
 * Synchronizes runtime custom devices from project state into catalog registry.
 */
export function syncCustomCatalog(
  customCatalog?: Record<string, DeviceCatalogItem> | DeviceCatalogItem[],
  legacyPortIds = preferLegacyPorts
): void {
  // Clear any existing custom devices
  for (const [key, item] of catalogRegistry.entries()) {
    if (item.isCustom) {
      catalogRegistry.delete(key);
      catalogSearchEngine.removeCustomItem(key);
    }
  }
  if (preferLegacyPorts !== legacyPortIds) {
    catalogRegistry.clear();
    preferLegacyPorts = legacyPortIds;
  }
  initBuiltInRegistry();

  // Re-register active custom items
  if (customCatalog) {
    const items = Array.isArray(customCatalog) ? customCatalog : Object.values(customCatalog);
    for (const item of items) {
      const customItem: DeviceCatalogItem = {
        ...item,
        isCustom: true
      };
      catalogRegistry.set(customItem.id, customItem);
      catalogSearchEngine.addCustomItem(customItem);
    }
  }
}

export interface GetParametricPortsOptions {
  /** Which faceplate side to return: 'front', 'rear', or 'all' (default: 'all'). */
  face?: 'front' | 'rear' | 'all';
  /** Recompute coordinates parametrically even if the catalog item already stores xPct/yPct. */
  forceRecalculate?: boolean;
}

/**
 * Imports a NetBox devicetype-library YAML specification, registers it into the active
 * catalog registry and search engine, and returns the structured import result.
 */
export function importNetBoxYaml(
  yamlText: string,
  options?: NetBoxImportOptions
): NetBoxImportResult {
  const result = importNetBoxDeviceTypeYaml(yamlText, { isCustom: true, ...options });
  if (result.success && result.device) {
    registerCustomDevice(result.device);
    return {
      ...result,
      device: getCatalogItem(result.device.id) ?? result.device
    };
  }
  return result;
}

/**
 * Returns deterministic parametric port coordinates (normalized xPct/yPct and physical mm)
 * for any catalog item (built-in, legacy alias, or custom/NetBox imported) without DOM measurement.
 */
export function getParametricPorts(
  catalogId: string,
  options: GetParametricPortsOptions = {}
): ParametricPort[] {
  const item = getCatalogItem(catalogId);
  if (!item) return [];

  const face = options.face ?? 'all';
  const preserveExisting = !options.forceRecalculate;
  const result: ParametricPort[] = [];

  if (face === 'all' || face === 'front') {
    result.push(
      ...computeParametricPortGeometry(item.ports, item.u, {
        preserveExisting,
        category: item.category,
        defaultFacing: 'front'
      })
    );
  }

  if (face === 'all' || face === 'rear') {
    result.push(
      ...computeParametricPortGeometry(item.rearPorts ?? [], item.u, {
        preserveExisting,
        category: item.category,
        defaultFacing: 'rear'
      })
    );
  }

  return result;
}

