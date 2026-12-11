import {
  ProjectV3,
  ProjectSchemaV3,
  DeviceCatalogItem,
  LocationRecord,
  ObservationRecord,
  FieldEventRecord,
  EvidenceRefRecord,
  HandoverRecord,
  IntegrationMappingRecord,
  MAX_PROJECT_BYTES,
  assertSafeProjectPayload,
  getProjectByteLength,
  withCanonicalProjectDefaults
} from './schemas';

export interface LegacyProjectV1 {
  version?: string; // '2.0-enterprise'
  timestamp?: string;
  devices?: Array<{
    instanceId: string;
    catalogKey: string;
    topU: number;
    uHeight: number;
    [key: string]: unknown;
  }>;
  cables?: Array<{
    id: string;
    from: { instanceId: string; portId: string; [key: string]: unknown };
    to: { instanceId: string; portId: string; [key: string]: unknown };
    color?: string;
    lengthMeters?: number;
    [key: string]: unknown;
  }>;
  heightU?: number;
  [key: string]: unknown;
}

export interface LegacyProjectV2 {
  version?: string; // '4.0-studio', '3.0.0', or unversioned
  timestamp?: string;
  activeRackId?: string;
  viewMode?: 'single' | 'multi' | string;
  cableRoutingMode?: 'structured' | 'direct' | string;
  portGeometryOverrides?: Record<string, unknown>;
  rackCounter?: number;
  cableCounter?: number;
  customCatalog?: Record<string, Record<string, unknown>>;
  racks?: Array<{
    id: string;
    name: string;
    heightU?: number;
    totalU?: number;
    locationId?: string | null;
    units?: unknown[];
    devices: Array<{
      instanceId: string;
      catalogKey?: string;
      catalogId?: string;
      topU?: number;
      startU?: number;
      uHeight?: number;
      u?: number;
      face?: string;
      customLabel?: string;
      [key: string]: unknown;
    }>;
    [key: string]: unknown;
  }>;
  cables?: Array<{
    id: string;
    from: {
      rackId?: string;
      instanceId?: string;
      deviceInstanceId?: string;
      portId: string;
      face?: string;
      [key: string]: unknown;
    };
    to: {
      rackId?: string;
      instanceId?: string;
      deviceInstanceId?: string;
      portId: string;
      face?: string;
      [key: string]: unknown;
    };
    color?: string;
    category?: 'copper' | 'fiber' | 'dac' | 'power';
    routingStyle?: 'structured' | 'direct';
    lengthMeters?: number;
    notes?: string;
    [key: string]: unknown;
  }>;
  meta?: {
    projectName?: string;
    createdAt?: string;
    updatedAt?: string;
    author?: string;
    [key: string]: unknown;
  };
  name?: string;
  id?: string;
  [key: string]: unknown;
}

/**
 * Live 2D application ProjectDocument (schemaVersion: 1) defined in
 * `js/2d/project-document.js`, `js/2d/project-records.js`, and `js/2d/types/product.d.ts`.
 */
export interface LegacyProjectDocumentV1 {
  schemaVersion: 1;
  projectId: string;
  revision: number;
  metadata: Record<string, unknown>;
  locations: LocationRecord[];
  topology: {
    racks: Array<{
      id: string;
      name: string;
      heightU: number;
      locationId?: string | null;
      devices: Array<{
        instanceId: string;
        catalogKey: string;
        topU: number;
        uHeight: number;
        [key: string]: unknown;
      }>;
      [key: string]: unknown;
    }>;
    cables: Array<{
      id: string;
      from: { rackId: string; instanceId: string; portId: string; face?: 'front' | 'rear'; [key: string]: unknown };
      to: { rackId: string; instanceId: string; portId: string; face?: 'front' | 'rear'; [key: string]: unknown };
      lengthMeters?: number;
      estimatedLengthMeters?: number | null;
      measuredLengthMeters?: number | null;
      purchaseLengthMeters?: number | null;
      [key: string]: unknown;
    }>;
    customCatalog?: Record<string, unknown>;
    portGeometryOverrides?: Record<string, unknown>;
    activeRackId?: string;
    viewMode?: 'single' | 'multi' | string;
    cableRoutingMode?: 'structured' | 'direct' | string;
    [key: string]: unknown;
  };
  catalogContext: Record<string, unknown>;
  observations: ObservationRecord[];
  fieldEvents: FieldEventRecord[];
  evidenceRefs: EvidenceRefRecord[];
  handoverRecords: HandoverRecord[];
  integrationMappings: IntegrationMappingRecord[];
  extensions: Record<string, unknown>;
  [key: string]: unknown;
}

type NormalizedCatalogCategory =
  | 'router'
  | 'switch'
  | 'server'
  | 'patch-panel'
  | 'pdu'
  | 'organizer'
  | 'accessory'
  | 'blank';

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,160}$/;
const VALID_LEGACY_VERSIONS = new Set(['2.0-enterprise', '3.0.0', '4.0-studio']);
const V1_DOC_COLLECTIONS = [
  'locations',
  'observations',
  'fieldEvents',
  'evidenceRefs',
  'handoverRecords',
  'integrationMappings'
] as const;

const V1_DOC_ROOT_KEYS = new Set<string>([
  'schemaVersion',
  'projectId',
  'revision',
  'metadata',
  'topology',
  'catalogContext',
  'extensions',
  ...V1_DOC_COLLECTIONS
]);

const V1_TOPOLOGY_KEYS = new Set<string>([
  'racks',
  'cables',
  'customCatalog',
  'portGeometryOverrides',
  'activeRackId',
  'viewMode',
  'cableRoutingMode'
]);

const KNOWN_CATALOG_ITEM_KEYS = new Set<string>([
  'id',
  'name',
  'category',
  'u',
  'manufacturer',
  'depthMm',
  'weightKg',
  'powerWatts',
  'dualPsu',
  'heatBtu',
  'heatBtuPerHour',
  'ports',
  'rearPorts',
  'isCustom',
  'logo',
  'modelTag',
  'desc',
  'sourceVersion',
  'slots',
  'power',
  'facia',
  'compatibleTransceivers',
  'extensions'
]);

const KNOWN_DEVICE_KEYS = new Set<string>([
  'instanceId',
  'catalogId',
  'catalogKey',
  'rackId',
  'startU',
  'topU',
  'uHeight',
  'u',
  'face',
  'name',
  'customLabel',
  'label',
  'hostname',
  'ip',
  'ipAddress',
  'mac',
  'macAddress',
  'powerWatts',
  'assetTag',
  'serialNumber',
  'notes',
  'portsConfig',
  'observed',
  'passThroughPairs',
  'extensions'
]);

const KNOWN_RACK_KEYS = new Set<string>([
  'id',
  'name',
  'heightU',
  'totalU',
  'units',
  'widthMm',
  'depthMm',
  'maxLoadKg',
  'positionX',
  'locationId',
  'devices',
  'extensions'
]);

const KNOWN_ENDPOINT_KEYS = new Set<string>([
  'rackId',
  'deviceInstanceId',
  'instanceId',
  'portId',
  'face',
  'label',
  'extensions'
]);

const KNOWN_CABLE_KEYS = new Set<string>([
  'id',
  'name',
  'from',
  'to',
  'color',
  'category',
  'routingStyle',
  'ductSide',
  'role',
  'medium',
  'lengthMeters',
  'estimatedLengthMeters',
  'measuredLengthMeters',
  'purchaseLengthMeters',
  'note',
  'notes',
  'extensions'
]);

const KNOWN_METADATA_KEYS = new Set<string>([
  'id',
  'name',
  'projectName',
  'customer',
  'owner',
  'status',
  'targetDate',
  'migratedFrom',
  'createdAt',
  'updatedAt',
  'author',
  'company',
  'notes',
  'generator',
  'schemaVersion',
  'extensions'
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function collectUnknownFields(source: Record<string, unknown>, knownKeys: Set<string>): Record<string, unknown> | undefined {
  const existingExt = isPlainObject(source.extensions) ? { ...source.extensions } : {};
  let hasAny = Object.keys(existingExt).length > 0;
  for (const [key, val] of Object.entries(source)) {
    if (!knownKeys.has(key) && val !== undefined) {
      existingExt[key] = val;
      hasAny = true;
    }
  }
  return hasAny ? existingExt : undefined;
}

function safeClone<T>(value: T): T {
  if (value === undefined || value === null) return value;
  assertSafeProjectPayload(value);
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error('Proje verisi serileştirilemedi.');
  }
  if (getProjectByteLength(serialized) > MAX_PROJECT_BYTES) {
    throw new Error('Proje verisi 32 MB sınırını aşıyor.');
  }
  return JSON.parse(serialized, (key, item) => {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`Güvenlik Uyarısı: Proje dosyasında yasaklı prototip anahtarı tespit edildi: '${key}'`);
    }
    return item;
  }) as T;
}

function sanitizeIdentifier(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && VALID_ID_REGEX.test(raw)) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const cleaned = raw
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 160);
    if (cleaned.length > 0 && VALID_ID_REGEX.test(cleaned)) {
      return cleaned;
    }
  }
  return fallback;
}

/**
 * Type guard identifying a live 2D `ProjectDocument` (`schemaVersion: 1`).
 */
export function isLegacyProjectDocumentV1(data: unknown): data is LegacyProjectDocumentV1 {
  return isPlainObject(data) && data.schemaVersion === 1;
}

/**
 * Detects project format generation:
 * - `3`: Canonical `ProjectSchemaV3` (`schemaVersion: 3`)
 * - `1`: Live `ProjectDocument` (`schemaVersion: 1`) OR legacy Generation 1 flat single-rack (`2.0-enterprise` / `devices` array)
 * - `2`: Legacy Generation 2 multi-rack (`4.0-studio` / `3.0.0` / `racks` array)
 *
 * Rejects unsupported `schemaVersion` or legacy `version` values and unsafe payloads.
 */
export function detectProjectVersion(data: unknown): 1 | 2 | 3 {
  if (!isPlainObject(data)) {
    throw new Error('Geçersiz proje verisi: Veri bir nesne olmalıdır.');
  }
  assertSafeProjectPayload(data);

  if (data.schemaVersion !== undefined) {
    if (data.schemaVersion === 3) {
      return 3;
    }
    if (data.schemaVersion === 1) {
      return 1;
    }
    throw new Error(`Desteklenmeyen proje sürümü (schemaVersion: ${String(data.schemaVersion)}).`);
  }

  if (data.version !== undefined && !VALID_LEGACY_VERSIONS.has(String(data.version))) {
    throw new Error(`Desteklenmeyen eski proje sürümü (version: ${String(data.version)}).`);
  }

  if (Array.isArray(data.racks)) {
    return 2;
  }
  if (Array.isArray(data.devices) && !data.racks) {
    return 1;
  }
  if (data.version === '2.0-enterprise') {
    return 1;
  }
  if (data.version === '4.0-studio' || data.version === '3.0.0') {
    return 2;
  }
  return 2; // Default to v2 migration attempt
}

/**
 * Normalizes legacy catalog category names to canonical V3 enum.
 */
export function normalizeCategory(cat?: string): NormalizedCatalogCategory {
  if (!cat) return 'accessory';
  switch (cat.toLowerCase()) {
    case 'fiber-switch':
    case 'compact':
      return 'switch';
    case 'patch':
    case 'fiber':
      return 'patch-panel';
    case 'router':
      return 'router';
    case 'switch':
      return 'switch';
    case 'server':
      return 'server';
    case 'patch-panel':
      return 'patch-panel';
    case 'pdu':
      return 'pdu';
    case 'organizer':
      return 'organizer';
    case 'accessory':
      return 'accessory';
    case 'blank':
      return 'blank';
    default:
      return 'accessory';
  }
}

/**
 * Infers cable category from port ID naming conventions.
 */
export function inferCableCategory(portId?: string): 'copper' | 'fiber' | 'dac' | 'power' {
  if (!portId) return 'copper';
  const p = portId.toLowerCase();
  if (p.startsWith('lc') || p.startsWith('sfp') || p.startsWith('up') || p.includes('fiber')) {
    return 'fiber';
  }
  if (p.startsWith('c13') || p.startsWith('c14') || p.includes('power')) {
    return 'power';
  }
  if (p.includes('qsfp') || p.includes('dac')) {
    return 'dac';
  }
  return 'copper';
}

function normalizeCustomCatalogMap(rawCatalog: unknown): Record<string, DeviceCatalogItem> {
  const customCatalog: Record<string, DeviceCatalogItem> = {};
  if (!isPlainObject(rawCatalog)) {
    return customCatalog;
  }

  for (const [catKey, catItem] of Object.entries(rawCatalog)) {
    if (!isPlainObject(catItem)) continue;
    const itemExtensions = collectUnknownFields(catItem, KNOWN_CATALOG_ITEM_KEYS);

    const item: DeviceCatalogItem = {
      id: typeof catItem.id === 'string' && catItem.id.length > 0 ? catItem.id : catKey,
      name: typeof catItem.name === 'string' && catItem.name.length > 0 ? catItem.name : catKey,
      category: normalizeCategory(typeof catItem.category === 'string' ? catItem.category : undefined),
      u: typeof catItem.u === 'number' && Number.isInteger(catItem.u) && catItem.u >= 1 && catItem.u <= 60 ? catItem.u : 1,
      manufacturer: typeof catItem.manufacturer === 'string' && catItem.manufacturer.length > 0 ? catItem.manufacturer : 'Custom',
      depthMm: typeof catItem.depthMm === 'number' && Number.isFinite(catItem.depthMm) && catItem.depthMm > 0 ? catItem.depthMm : 400,
      powerWatts: typeof catItem.powerWatts === 'number' && Number.isFinite(catItem.powerWatts) && catItem.powerWatts >= 0 ? catItem.powerWatts : 0,
      ports: Array.isArray(catItem.ports) ? (catItem.ports as DeviceCatalogItem['ports']) : [],
      rearPorts: Array.isArray(catItem.rearPorts) ? (catItem.rearPorts as DeviceCatalogItem['rearPorts']) : [],
      isCustom: typeof catItem.isCustom === 'boolean' ? catItem.isCustom : true,
      modelTag: typeof catItem.modelTag === 'string' ? catItem.modelTag : 'CUSTOM',
      ...(typeof catItem.weightKg === 'number' && catItem.weightKg > 0 ? { weightKg: catItem.weightKg } : {}),
      ...(typeof catItem.dualPsu === 'boolean' ? { dualPsu: catItem.dualPsu } : {}),
      ...(typeof catItem.heatBtu === 'number' && catItem.heatBtu >= 0 ? { heatBtu: catItem.heatBtu } : {}),
      ...(typeof catItem.heatBtuPerHour === 'number' && catItem.heatBtuPerHour >= 0 ? { heatBtuPerHour: catItem.heatBtuPerHour } : {}),
      ...(typeof catItem.logo === 'string' ? { logo: catItem.logo } : {}),
      ...(typeof catItem.desc === 'string' ? { desc: catItem.desc } : {}),
      ...(typeof catItem.sourceVersion === 'string' ? { sourceVersion: catItem.sourceVersion } : {}),
      ...(Array.isArray(catItem.slots) ? { slots: catItem.slots } : {}),
      ...(catItem.power !== undefined ? { power: catItem.power } : {}),
      ...(catItem.facia !== undefined ? { facia: catItem.facia } : {}),
      ...(Array.isArray(catItem.compatibleTransceivers) ? { compatibleTransceivers: catItem.compatibleTransceivers as string[] } : {}),
      ...(itemExtensions ? { extensions: itemExtensions } : {})
    };
    customCatalog[catKey] = item;
  }

  return customCatalog;
}

interface NormalizedTopologyResult {
  racks: ProjectV3['racks'];
  cables: ProjectV3['cables'];
  activeRackId: string;
  customCatalog: Record<string, DeviceCatalogItem>;
  deviceIdMap: Map<string, string>;
}

function normalizeTopologyCore(topology: {
  racks?: unknown[];
  cables?: unknown[];
  customCatalog?: unknown;
  activeRackId?: unknown;
}): NormalizedTopologyResult {
  const customCatalog = normalizeCustomCatalogMap(topology.customCatalog);
  const deviceIdMap = new Map<string, string>();
  const usedDeviceIds = new Set<string>();

  const sourceRacks: Array<Record<string, unknown>> =
    Array.isArray(topology.racks) && topology.racks.length > 0
      ? topology.racks.filter(isPlainObject)
      : [{ id: 'rack-1', name: 'MDF - Dağıtım Kabini', heightU: 42, devices: [] }];

  const racks: ProjectV3['racks'] = sourceRacks.map((r, rIdx) => {
    const rawTotalU = r.heightU ?? r.totalU ?? 42;
    const totalU = typeof rawTotalU === 'number' && Number.isInteger(rawTotalU) && rawTotalU >= 1 && rawTotalU <= 60 ? rawTotalU : 42;
    const rackId = sanitizeIdentifier(r.id, `rack-${rIdx + 1}`);

    const rawDevices = Array.isArray(r.devices) ? r.devices.filter(isPlainObject) : [];
    const devices = rawDevices.map((d, dIdx) => {
      const rawU = d.uHeight ?? d.u;
      const uHeight = typeof rawU === 'number' && Number.isInteger(rawU) && rawU >= 1 && rawU <= 60 ? rawU : 1;

      let startU: number;
      if (typeof d.startU === 'number' && Number.isInteger(d.startU)) {
        startU = d.startU;
      } else if (typeof d.topU === 'number' && Number.isInteger(d.topU)) {
        startU = d.topU - uHeight + 1;
      } else {
        startU = 1;
      }
      startU = Math.max(1, Math.min(totalU - uHeight + 1, startU));

      const rawId = typeof d.instanceId === 'string' && d.instanceId.length > 0 ? d.instanceId : `dev-${rIdx + 1}-${dIdx + 1}`;
      let instanceId = sanitizeIdentifier(rawId, `dev-${rIdx + 1}-${dIdx + 1}`);
      if (usedDeviceIds.has(instanceId)) {
        let suffix = 2;
        while (usedDeviceIds.has(`${instanceId}-${suffix}`)) {
          suffix++;
        }
        instanceId = `${instanceId}-${suffix}`;
      }
      usedDeviceIds.add(instanceId);
      if (typeof d.instanceId === 'string' && d.instanceId !== instanceId) {
        deviceIdMap.set(d.instanceId, instanceId);
      }

      const resolvedCustomLabel =
        typeof d.customLabel === 'string' ? d.customLabel : typeof d.label === 'string' ? d.label : undefined;
      const deviceExtensions = collectUnknownFields(d, KNOWN_DEVICE_KEYS);

      return {
        instanceId,
        catalogId:
          typeof d.catalogId === 'string' && d.catalogId.length > 0
            ? d.catalogId
            : typeof d.catalogKey === 'string' && d.catalogKey.length > 0
              ? d.catalogKey
              : 'cisco-catalyst-9300',
        rackId,
        startU,
        uHeight,
        face: (d.face === 'rear' ? 'rear' : 'front') as 'front' | 'rear',
        ...(typeof d.name === 'string' ? { name: d.name } : {}),
        ...(resolvedCustomLabel !== undefined ? { customLabel: resolvedCustomLabel } : {}),
        ...(typeof d.hostname === 'string' ? { hostname: d.hostname } : {}),
        ...(typeof d.ip === 'string' ? { ip: d.ip } : {}),
        ...(typeof d.ipAddress === 'string' ? { ipAddress: d.ipAddress } : {}),
        ...(typeof d.mac === 'string' ? { mac: d.mac } : {}),
        ...(typeof d.macAddress === 'string' ? { macAddress: d.macAddress } : {}),
        ...(typeof d.powerWatts === 'number' && Number.isFinite(d.powerWatts) ? { powerWatts: d.powerWatts } : {}),
        ...(typeof d.assetTag === 'string' ? { assetTag: d.assetTag } : {}),
        ...(typeof d.serialNumber === 'string' ? { serialNumber: d.serialNumber } : {}),
        ...(typeof d.notes === 'string' ? { notes: d.notes } : {}),
        ...(isPlainObject(d.portsConfig) ? { portsConfig: d.portsConfig } : {}),
        ...(isPlainObject(d.observed) ? { observed: d.observed } : {}),
        ...(Array.isArray(d.passThroughPairs) ? { passThroughPairs: d.passThroughPairs as Array<{ from: string; to: string }> } : {}),
        ...(deviceExtensions ? { extensions: deviceExtensions } : {})
      };
    });

    const rackExtensions = collectUnknownFields(r, KNOWN_RACK_KEYS);

    return {
      id: rackId,
      name: typeof r.name === 'string' && r.name.length > 0 ? r.name : `Kabin ${rIdx + 1}`,
      totalU,
      widthMm: typeof r.widthMm === 'number' && Number.isFinite(r.widthMm) && r.widthMm > 0 ? r.widthMm : 600,
      depthMm: typeof r.depthMm === 'number' && Number.isFinite(r.depthMm) && r.depthMm > 0 ? r.depthMm : 1000,
      maxLoadKg: typeof r.maxLoadKg === 'number' && Number.isFinite(r.maxLoadKg) && r.maxLoadKg > 0 ? r.maxLoadKg : 1000,
      positionX: typeof r.positionX === 'number' && Number.isFinite(r.positionX) ? r.positionX : rIdx * 750,
      ...(typeof r.locationId === 'string' || r.locationId === null ? { locationId: r.locationId } : {}),
      devices,
      ...(rackExtensions ? { extensions: rackExtensions } : {})
    };
  });

  const activeRackId =
    typeof topology.activeRackId === 'string' && racks.some(r => r.id === topology.activeRackId)
      ? topology.activeRackId
      : racks[0]!.id;

  const rawCables = Array.isArray(topology.cables) ? topology.cables.filter(isPlainObject) : [];
  const cables: ProjectV3['cables'] = rawCables.map((c, cIdx) => {
    const rawFrom = isPlainObject(c.from) ? c.from : {};
    const rawTo = isPlainObject(c.to) ? c.to : {};

    const fromRack = typeof rawFrom.rackId === 'string' && rawFrom.rackId.length > 0 ? rawFrom.rackId : activeRackId;
    const toRack = typeof rawTo.rackId === 'string' && rawTo.rackId.length > 0 ? rawTo.rackId : activeRackId;

    const rawFromInst =
      typeof rawFrom.deviceInstanceId === 'string' && rawFrom.deviceInstanceId.length > 0
        ? rawFrom.deviceInstanceId
        : typeof rawFrom.instanceId === 'string' && rawFrom.instanceId.length > 0
          ? rawFrom.instanceId
          : 'dev-unknown';
    const rawToInst =
      typeof rawTo.deviceInstanceId === 'string' && rawTo.deviceInstanceId.length > 0
        ? rawTo.deviceInstanceId
        : typeof rawTo.instanceId === 'string' && rawTo.instanceId.length > 0
          ? rawTo.instanceId
          : 'dev-unknown';

    const fromInst = deviceIdMap.get(rawFromInst) ?? sanitizeIdentifier(rawFromInst, 'dev-unknown');
    const toInst = deviceIdMap.get(rawToInst) ?? sanitizeIdentifier(rawToInst, 'dev-unknown');

    const fromExtensions = collectUnknownFields(rawFrom, KNOWN_ENDPOINT_KEYS);
    const toExtensions = collectUnknownFields(rawTo, KNOWN_ENDPOINT_KEYS);
    const cableExtensions = collectUnknownFields(c, KNOWN_CABLE_KEYS);

    const color = typeof c.color === 'string' && c.color.trim().length > 0 ? c.color : '#2563eb';
    const lengthMeters =
      typeof c.lengthMeters === 'number' && Number.isFinite(c.lengthMeters) && c.lengthMeters >= 0
        ? c.lengthMeters
        : 1.5;

    const validCategory =
      c.category === 'copper' || c.category === 'fiber' || c.category === 'dac' || c.category === 'power'
        ? c.category
        : inferCableCategory(typeof rawFrom.portId === 'string' ? rawFrom.portId : undefined);

    const validDuctSide =
      c.ductSide === 'auto' || c.ductSide === 'left' || c.ductSide === 'right' ? c.ductSide : undefined;

    return {
      id: sanitizeIdentifier(c.id, `CBL-${String(cIdx + 1).padStart(3, '0')}`),
      ...(typeof c.name === 'string' ? { name: c.name } : {}),
      from: {
        rackId: fromRack,
        deviceInstanceId: fromInst,
        portId: typeof rawFrom.portId === 'string' && rawFrom.portId.length > 0 ? rawFrom.portId : 'p1',
        face: (rawFrom.face === 'rear' ? 'rear' : 'front') as 'front' | 'rear',
        ...(typeof rawFrom.label === 'string' ? { label: rawFrom.label } : {}),
        ...(fromExtensions ? { extensions: fromExtensions } : {})
      },
      to: {
        rackId: toRack,
        deviceInstanceId: toInst,
        portId: typeof rawTo.portId === 'string' && rawTo.portId.length > 0 ? rawTo.portId : 'p2',
        face: (rawTo.face === 'rear' ? 'rear' : 'front') as 'front' | 'rear',
        ...(typeof rawTo.label === 'string' ? { label: rawTo.label } : {}),
        ...(toExtensions ? { extensions: toExtensions } : {})
      },
      color,
      category: validCategory,
      routingStyle: (c.routingStyle === 'direct' ? 'direct' : 'structured') as 'structured' | 'direct',
      ...(validDuctSide !== undefined ? { ductSide: validDuctSide } : {}),
      ...(typeof c.role === 'string' ? { role: c.role } : {}),
      ...(typeof c.medium === 'string' ? { medium: c.medium } : {}),
      lengthMeters,
      ...(typeof c.estimatedLengthMeters === 'number' || c.estimatedLengthMeters === null
        ? { estimatedLengthMeters: c.estimatedLengthMeters }
        : {}),
      ...(typeof c.measuredLengthMeters === 'number' || c.measuredLengthMeters === null
        ? { measuredLengthMeters: c.measuredLengthMeters }
        : {}),
      ...(typeof c.purchaseLengthMeters === 'number' || c.purchaseLengthMeters === null
        ? { purchaseLengthMeters: c.purchaseLengthMeters }
        : {}),
      ...(typeof c.note === 'string' ? { note: c.note } : {}),
      ...(typeof c.notes === 'string' ? { notes: c.notes } : {}),
      ...(cableExtensions ? { extensions: cableExtensions } : {})
    };
  });

  return { racks, cables, activeRackId, customCatalog, deviceIdMap };
}

function remapEntityRefList<T extends { entityRef?: { kind: string; id: string } }>(
  items: T[],
  deviceIdMap: Map<string, string>
): T[] {
  if (deviceIdMap.size === 0) return items;
  return items.map(item => {
    if (item.entityRef && item.entityRef.kind === 'device' && deviceIdMap.has(item.entityRef.id)) {
      return {
        ...item,
        entityRef: {
          ...item.entityRef,
          id: deviceIdMap.get(item.entityRef.id)!
        }
      };
    }
    return item;
  });
}

/**
 * Migration Step 1: Legacy Generation 1 (Flat Single Rack) -> V2 (Multi-Rack intermediate)
 */
export function migrateV1ToV2(v1: LegacyProjectV1): LegacyProjectV2 {
  const cloned = safeClone(v1);
  const defaultHeight = cloned.heightU || 42;
  const rackId = 'rack-1';

  const racks = [
    {
      id: rackId,
      name: 'MDF - Ana Dağıtım Kabini',
      heightU: defaultHeight,
      units: [],
      devices: (cloned.devices || []).map(d => ({ ...d }))
    }
  ];

  const cables = (cloned.cables || []).map(c => ({
    ...c,
    from: {
      ...c.from,
      rackId,
      instanceId: c.from.instanceId,
      portId: c.from.portId
    },
    to: {
      ...c.to,
      rackId,
      instanceId: c.to.instanceId,
      portId: c.to.portId
    }
  }));

  const { devices: _devices, heightU: _heightU, ...rest } = cloned;

  return {
    ...rest,
    version: '4.0-studio',
    timestamp: cloned.timestamp || new Date().toISOString(),
    activeRackId: rackId,
    racks,
    cables,
    customCatalog: isPlainObject(cloned.customCatalog)
      ? (cloned.customCatalog as Record<string, Record<string, unknown>>)
      : {}
  };
}

/**
 * Migration Step 2: Legacy Generation 2 (4.0-studio / 3.0.0) -> Canonical ProjectSchemaV3
 */
export function migrateV2ToV3(v2: LegacyProjectV2): ProjectV3 {
  const cloned = safeClone(v2);
  const now = new Date().toISOString();
  const legacyExtensions: Record<string, unknown> = {};

  // Extract non-standard properties for lossless storage
  const knownV2Keys = new Set([
    'schemaVersion',
    'id',
    'name',
    'metadata',
    'activeRackId',
    'viewMode',
    'cableRoutingMode',
    'portGeometryOverrides',
    'racks',
    'cables',
    'customCatalog',
    'checksum'
  ]);
  for (const [key, val] of Object.entries(cloned)) {
    if (!knownV2Keys.has(key)) {
      legacyExtensions[key] = val;
    }
  }

  const { racks, cables, activeRackId, customCatalog } = normalizeTopologyCore({
    racks: cloned.racks,
    cables: cloned.cables,
    customCatalog: cloned.customCatalog,
    activeRackId: cloned.activeRackId
  });

  const projectName = cloned.name || cloned.meta?.projectName || 'Migrated Enterprise Topology';
  const createdAt = cloned.timestamp || cloned.meta?.createdAt || now;
  const viewMode = cloned.viewMode === 'multi' ? 'multi' : 'single';
  const cableRoutingMode = cloned.cableRoutingMode === 'direct' ? 'direct' : 'structured';
  const portGeometryOverrides = isPlainObject(cloned.portGeometryOverrides) ? cloned.portGeometryOverrides : {};

  const projectV3: ProjectV3 = {
    schemaVersion: 3,
    id: sanitizeIdentifier(cloned.id, `proj-${Date.now()}`),
    name: projectName,
    revision: 0,
    metadata: {
      createdAt,
      updatedAt: now,
      author: cloned.meta?.author || 'Migration Engine',
      generator: 'Cisco 42U Rack & Cabling Studio v3 (Migration Engine)',
      ...(cloned.version ? { migratedFrom: String(cloned.version) } : {})
    },
    activeRackId,
    viewMode,
    cableRoutingMode,
    portGeometryOverrides,
    racks,
    cables,
    customCatalog,
    locations: [],
    observations: [],
    fieldEvents: [],
    evidenceRefs: [],
    handoverRecords: [],
    integrationMappings: [],
    catalogContext: {},
    extensions: {},
    legacyExtensions
  };

  return ProjectSchemaV3.parse(projectV3);
}

/**
 * Lossless Migration: Live 2D `ProjectDocument` (`schemaVersion: 1`) -> Canonical `ProjectSchemaV3`.
 */
export function migrateProjectDocumentV1ToV3(doc: LegacyProjectDocumentV1): ProjectV3 {
  const cloned = safeClone(doc);

  if (!isPlainObject(cloned) || cloned.schemaVersion !== 1) {
    throw new Error('Desteklenmeyen proje sürümü: schemaVersion 1 bekleniyor.');
  }
  if (typeof cloned.projectId !== 'string' || !VALID_ID_REGEX.test(cloned.projectId)) {
    throw new Error('Geçersiz proje kimliği.');
  }
  if (!Number.isSafeInteger(cloned.revision) || cloned.revision < 0) {
    throw new Error('Geçersiz proje revizyonu.');
  }
  if (!isPlainObject(cloned.topology)) {
    throw new Error('Geçersiz proje topolojisi.');
  }
  for (const col of V1_DOC_COLLECTIONS) {
    if (cloned[col] !== undefined && !Array.isArray(cloned[col])) {
      throw new Error(`Geçersiz proje koleksiyonu: ${col}`);
    }
  }
  for (const objKey of ['metadata', 'catalogContext', 'extensions'] as const) {
    if (cloned[objKey] !== undefined && !isPlainObject(cloned[objKey])) {
      throw new Error(`Geçersiz proje alanı: ${objKey}`);
    }
  }

  const now = new Date().toISOString();
  const rawMeta = isPlainObject(cloned.metadata) ? cloned.metadata : {};
  const rawTopology = cloned.topology;

  const { racks, cables, activeRackId, customCatalog, deviceIdMap } = normalizeTopologyCore({
    racks: Array.isArray(rawTopology.racks) ? rawTopology.racks : [],
    cables: Array.isArray(rawTopology.cables) ? rawTopology.cables : [],
    customCatalog: rawTopology.customCatalog,
    activeRackId: rawTopology.activeRackId
  });

  // Capture unknown root keys and unknown topology keys for 100% lossless round-trip
  const rootExtras: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(cloned)) {
    if (!V1_DOC_ROOT_KEYS.has(key)) {
      rootExtras[key] = val;
    }
  }

  const topologyExtras: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(rawTopology)) {
    if (!V1_TOPOLOGY_KEYS.has(key)) {
      topologyExtras[key] = val;
    }
  }

  const legacyExtensions: Record<string, unknown> = {
    ...rootExtras
  };
  if (Object.keys(rootExtras).length > 0) {
    legacyExtensions.__v1RootExtras = rootExtras;
  }
  if (Object.keys(topologyExtras).length > 0) {
    legacyExtensions.__v1TopologyExtras = topologyExtras;
  }

  // Track which V3 synthetic metadata fields were absent in V1 so round-trip stays clean
  legacyExtensions.__v1MetaPresent = {
    createdAt: rawMeta.createdAt !== undefined,
    updatedAt: rawMeta.updatedAt !== undefined,
    author: rawMeta.author !== undefined,
    generator: rawMeta.generator !== undefined
  };

  const projectName =
    typeof rawMeta.name === 'string' && rawMeta.name.trim().length > 0
      ? rawMeta.name
      : typeof rawMeta.projectName === 'string' && rawMeta.projectName.trim().length > 0
        ? rawMeta.projectName
        : 'Adsız proje';

  const createdAt = typeof rawMeta.createdAt === 'string' && rawMeta.createdAt.length > 0 ? rawMeta.createdAt : now;
  const updatedAt = typeof rawMeta.updatedAt === 'string' && rawMeta.updatedAt.length > 0 ? rawMeta.updatedAt : createdAt;
  const metaExtensions = collectUnknownFields(rawMeta, KNOWN_METADATA_KEYS);

  const locations = Array.isArray(cloned.locations) ? cloned.locations : [];
  const observations = remapEntityRefList(Array.isArray(cloned.observations) ? cloned.observations : [], deviceIdMap);
  const fieldEvents = remapEntityRefList(Array.isArray(cloned.fieldEvents) ? cloned.fieldEvents : [], deviceIdMap);
  const evidenceRefs = Array.isArray(cloned.evidenceRefs) ? cloned.evidenceRefs : [];
  const handoverRecords = Array.isArray(cloned.handoverRecords) ? cloned.handoverRecords : [];
  const integrationMappings = remapEntityRefList(
    Array.isArray(cloned.integrationMappings) ? cloned.integrationMappings : [],
    deviceIdMap
  );

  const projectV3: ProjectV3 = {
    schemaVersion: 3,
    id: cloned.projectId,
    name: projectName,
    revision: cloned.revision,
    metadata: {
      ...(typeof rawMeta.id === 'string' ? { id: rawMeta.id } : {}),
      name: typeof rawMeta.name === 'string' ? rawMeta.name : projectName,
      ...(typeof rawMeta.projectName === 'string' ? { projectName: rawMeta.projectName } : {}),
      ...(typeof rawMeta.customer === 'string' ? { customer: rawMeta.customer } : {}),
      ...(typeof rawMeta.owner === 'string' ? { owner: rawMeta.owner } : {}),
      ...(typeof rawMeta.status === 'string' ? { status: rawMeta.status } : {}),
      ...(typeof rawMeta.targetDate === 'string' ? { targetDate: rawMeta.targetDate } : {}),
      ...(typeof rawMeta.migratedFrom === 'string' ? { migratedFrom: rawMeta.migratedFrom } : {}),
      ...(typeof rawMeta.company === 'string' ? { company: rawMeta.company } : {}),
      ...(typeof rawMeta.notes === 'string' ? { notes: rawMeta.notes } : {}),
      ...(typeof rawMeta.schemaVersion === 'string' || typeof rawMeta.schemaVersion === 'number'
        ? { schemaVersion: rawMeta.schemaVersion }
        : {}),
      createdAt,
      updatedAt,
      author:
        typeof rawMeta.author === 'string' && rawMeta.author.length > 0
          ? rawMeta.author
          : typeof rawMeta.owner === 'string' && rawMeta.owner.length > 0
            ? rawMeta.owner
            : 'Network Engineer',
      generator:
        typeof rawMeta.generator === 'string' && rawMeta.generator.length > 0
          ? rawMeta.generator
          : 'Cisco 42U Rack & Cabling Studio v3',
      ...(metaExtensions ? { extensions: metaExtensions } : {})
    },
    activeRackId,
    viewMode: rawTopology.viewMode === 'multi' ? 'multi' : 'single',
    cableRoutingMode: rawTopology.cableRoutingMode === 'direct' ? 'direct' : 'structured',
    portGeometryOverrides: isPlainObject(rawTopology.portGeometryOverrides) ? rawTopology.portGeometryOverrides : {},
    racks,
    cables,
    customCatalog,
    locations,
    observations,
    fieldEvents,
    evidenceRefs,
    handoverRecords,
    integrationMappings,
    catalogContext: isPlainObject(cloned.catalogContext) ? cloned.catalogContext : {},
    extensions: isPlainObject(cloned.extensions) ? cloned.extensions : {},
    legacyExtensions
  };

  return ProjectSchemaV3.parse(projectV3);
}

/**
 * Full Lossless Migration Pipeline Entrypoint.
 * Handles:
 * - Canonical `schemaVersion: 3`
 * - Live 2D `ProjectDocument` (`schemaVersion: 1`)
 * - Legacy Generation 2 (`4.0-studio`, `3.0.0`, multi-rack `racks[]`)
 * - Legacy Generation 1 (`2.0-enterprise`, flat single-rack `devices[]`)
 */
export function migrateToV3(data: unknown): ProjectV3 {
  assertSafeProjectPayload(data);
  const version = detectProjectVersion(data);
  switch (version) {
    case 3:
      return withCanonicalProjectDefaults(ProjectSchemaV3.parse(data));
    case 2:
      return migrateV2ToV3(data as LegacyProjectV2);
    case 1: {
      if (isLegacyProjectDocumentV1(data)) {
        return migrateProjectDocumentV1ToV3(data);
      }
      const v2 = migrateV1ToV2(data as LegacyProjectV1);
      return migrateV2ToV3(v2);
    }
  }
}

/**
 * Lossless Exporter: Canonical `ProjectV3` -> Live 2D `ProjectDocument` (`schemaVersion: 1`).
 * Guarantees compatibility with `js/2d/project-document.js` (`RS.ProjectDocument.normalize`)
 * and `js/2d/project-records.js` (`RS.ProjectRecords.validate`).
 */
export function exportToLegacyV1(project: ProjectV3): LegacyProjectDocumentV1 {
  const validated = ProjectSchemaV3.parse(project);
  const cloned = safeClone(validated);

  const projectId = sanitizeIdentifier(cloned.id, `project-${Date.now()}`);
  const revision = Number.isSafeInteger(cloned.revision) && (cloned.revision ?? 0) >= 0 ? (cloned.revision as number) : 0;

  const legacyExt = isPlainObject(cloned.legacyExtensions) ? cloned.legacyExtensions : {};
  const v1RootExtras = isPlainObject(legacyExt.__v1RootExtras) ? legacyExt.__v1RootExtras : {};
  const v1TopologyExtras = isPlainObject(legacyExt.__v1TopologyExtras) ? legacyExt.__v1TopologyExtras : {};
  const v1MetaPresent = isPlainObject(legacyExt.__v1MetaPresent) ? legacyExt.__v1MetaPresent : null;

  // Rebuild metadata cleanly and unpack entity extensions
  const { extensions: metaExtra, ...metaBody } = cloned.metadata;
  const metadata: Record<string, unknown> = {
    ...(isPlainObject(metaExtra) ? metaExtra : {}),
    ...metaBody,
    name: cloned.metadata.name || cloned.name
  };
  if (v1MetaPresent) {
    if (!v1MetaPresent.updatedAt) delete metadata.updatedAt;
    if (!v1MetaPresent.author) delete metadata.author;
    if (!v1MetaPresent.generator) delete metadata.generator;
    if (!v1MetaPresent.createdAt) delete metadata.createdAt;
  }

  // Unpack custom catalog extensions
  const customCatalog: Record<string, unknown> = {};
  for (const [catKey, catItem] of Object.entries(cloned.customCatalog ?? {})) {
    const { extensions: catExtra, ...catBody } = catItem;
    customCatalog[catKey] = {
      ...(isPlainObject(catExtra) ? catExtra : {}),
      ...catBody
    };
  }

  // Convert racks & devices back to V1 coordinates (`topU = startU + uHeight - 1`, `catalogKey`, `heightU`)
  const racks = cloned.racks.map(rack => {
    const { id, name, totalU, devices, extensions: rackExtra, ...extraRackFields } = rack;

    const v1Devices = devices.map(dev => {
      const {
        instanceId,
        catalogId,
        rackId: _rackId,
        startU,
        uHeight,
        extensions: devExtra,
        ...extraDeviceFields
      } = dev;

      return {
        ...(isPlainObject(devExtra) ? devExtra : {}),
        ...extraDeviceFields,
        instanceId,
        catalogKey: catalogId,
        uHeight,
        topU: startU + uHeight - 1
      };
    });

    return {
      ...(isPlainObject(rackExtra) ? rackExtra : {}),
      ...extraRackFields,
      id,
      name,
      heightU: totalU,
      devices: v1Devices
    };
  });

  // Convert cables back to V1 endpoints (`instanceId` instead of `deviceInstanceId`)
  const cables = cloned.cables.map(cable => {
    const { id, from, to, extensions: cableExtra, ...extraCableFields } = cable;

    const { deviceInstanceId: fromInst, extensions: fromExtra, ...fromRest } = from;
    const { deviceInstanceId: toInst, extensions: toExtra, ...toRest } = to;

    return {
      ...(isPlainObject(cableExtra) ? cableExtra : {}),
      ...extraCableFields,
      id,
      from: {
        ...(isPlainObject(fromExtra) ? fromExtra : {}),
        ...fromRest,
        instanceId: fromInst
      },
      to: {
        ...(isPlainObject(toExtra) ? toExtra : {}),
        ...toRest,
        instanceId: toInst
      }
    };
  });

  const documentV1: LegacyProjectDocumentV1 = {
    schemaVersion: 1,
    projectId,
    revision,
    metadata,
    locations: cloned.locations ?? [],
    topology: {
      ...v1TopologyExtras,
      activeRackId: cloned.activeRackId,
      viewMode: cloned.viewMode ?? 'single',
      cableRoutingMode: cloned.cableRoutingMode ?? 'structured',
      portGeometryOverrides: cloned.portGeometryOverrides ?? {},
      customCatalog,
      racks,
      cables
    },
    catalogContext: cloned.catalogContext ?? {},
    observations: cloned.observations ?? [],
    fieldEvents: cloned.fieldEvents ?? [],
    evidenceRefs: cloned.evidenceRefs ?? [],
    handoverRecords: cloned.handoverRecords ?? [],
    integrationMappings: cloned.integrationMappings ?? [],
    extensions: cloned.extensions ?? {}
  };

  // Restore any non-reserved root extra fields captured from the V1 document
  for (const [key, val] of Object.entries(v1RootExtras)) {
    if (!V1_DOC_ROOT_KEYS.has(key) && !FORBIDDEN_KEYS.has(key)) {
      documentV1[key] = val;
    }
  }

  return documentV1;
}
