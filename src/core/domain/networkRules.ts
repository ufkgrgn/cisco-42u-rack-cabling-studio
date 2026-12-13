// ============================================================================
// Pure Headless Network Rules & Port Compatibility Engine
// Zero DOM / browser / global references.
// ============================================================================

import type {
  CableCategory,
  CableEndpoint,
  CableRun,
  DeviceCatalogItem,
  DeviceInstance,
  PortDefinition,
  PortType,
  ProjectModel,
} from '../types';

import {moduleAt,fitsModule,emptySlot} from './hardware';

export type CatalogResolver = (catalogId: string) => DeviceCatalogItem | undefined;

export type CatalogResolverInput =
  | CatalogResolver
  | ReadonlyMap<string, DeviceCatalogItem>
  | Readonly<Record<string, DeviceCatalogItem>>;

export type NetworkRuleCode =
  | 'SELF_PORT'
  | 'SELF_LOOP'
  | 'PASSIVE_LOOPBACK'
  | 'PASSIVE_CROSS_CONNECT'
  | 'PORT_ALREADY_OCCUPIED'
  | 'COMBO_PORT_CONFLICT'
  | 'POWER_ISOLATION_VIOLATION'
  | 'POWER_GENDER_MISMATCH'
  | 'POWER_RATING_MISMATCH'
  | 'POWER_CONNECTOR_ADAPTER'
  | 'MEDIA_MISMATCH'
  | 'FORM_FACTOR_MISMATCH'
  | 'CONNECTOR_HYBRID'
  | 'BREAKOUT_REQUIRED'
  | 'SPEED_MISMATCH'
  | 'SPEED_DOWNGRADE'
  | 'POE_BOTH_PSE'
  | 'POE_PASSIVE_PASSTHROUGH'
  | 'POE_ACTIVE_TARGET'
  | 'CABLE_CATEGORY_MISMATCH'
  | 'MISSING_ENDPOINT';

export type PortMediaFamily =
  | 'copper'
  | 'optical-cage'
  | 'fiber-patch'
  | 'dac'
  | 'power'
  | 'terminal';

export interface PortEndpointContext {
  endpoint: CableEndpoint;
  port: PortDefinition;
  device?: DeviceInstance;
  catalogItem?: DeviceCatalogItem;
  /** Optional transceiver media connector installed inside an SFP/QSFP cage */
  transceiverConnector?: 'rj45' | 'lc' | 'sc' | 'mpo' | 'dac';
}

export interface PortConnectionValidationRequest {
  from: PortEndpointContext;
  to: PortEndpointContext;
  cableCategory?: CableCategory;
  existingCables?: readonly CableRun[];
  ignoreCableId?: string;
}

export interface PortValidationOptions {
  /** Enforce strict media, power, and self-loop compliance (default: true) */
  strictMode?: boolean;
}

export interface PortValidationIssue {
  code: NetworkRuleCode;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface PortValidationResult {
  valid: boolean;
  allowed: boolean;
  errors: PortValidationIssue[];
  warnings: PortValidationIssue[];
  recommendedCategory: CableCategory;
  recommendedRole?: 'uplink' | 'trunk' | 'fiber' | 'power' | 'access';
  recommendedColor?: string;
  isSwitchToSwitch: boolean;
  isFiber: boolean;
  requiresTrunkConfirmation: boolean;
  effectiveSpeedMbps: number | null;
}

export const FIBER_SINGLEMODE_YELLOW = '#facc15';
export const UPLINK_CYAN = '#00d2ff';
export const TRUNK_PURPLE = '#7c3aed';
export const POWER_BLACK = '#1f2937';

const SFP_FAMILY_TYPES = new Set<string>(['sfp', 'sfp+', 'sfp28']);
const QSFP_FAMILY_TYPES = new Set<string>(['qsfp', 'qsfp+', 'qsfp28']);
const FIBER_CONNECTOR_TYPES = new Set<string>(['lc', 'sc', 'mpo', 'fiber']);
const POWER_PORT_TYPES = new Set<string>(['c13', 'c14', 'c19', 'c20', 'power']);
const POWER_OUTLET_TYPES = new Set<string>(['c13', 'c19']);
const POWER_INLET_TYPES = new Set<string>(['c14', 'c20']);

const DEFAULT_SPEED_MBPS_BY_TYPE: Readonly<Record<string, number>> = {
  sfp: 1000,
  'sfp+': 10000,
  sfp28: 25000,
  qsfp: 40000,
  'qsfp+': 40000,
  qsfp28: 100000,
};

/**
 * Normalizes any supported catalog resolver input (callback, Map, or Record)
 * along with an optional project customCatalog into a pure lookup function.
 */
export function normalizeCatalogResolver(
  resolver?: CatalogResolverInput,
  customCatalog?: Readonly<Record<string, DeviceCatalogItem>>
): CatalogResolver {
  return (catalogId: string): DeviceCatalogItem | undefined => {
    if (!catalogId) return undefined;
    if (customCatalog && Object.prototype.hasOwnProperty.call(customCatalog, catalogId)) {
      const customItem = customCatalog[catalogId];
      if (customItem) return customItem;
    }
    if (!resolver) return undefined;
    if (typeof resolver === 'function') {
      return resolver(catalogId);
    }
    if (resolver instanceof Map) {
      return resolver.get(catalogId);
    }
    return (resolver as Readonly<Record<string, DeviceCatalogItem>>)[catalogId];
  };
}

/**
 * Produces a canonical string key for a physical port endpoint.
 */
export function getEndpointPortKey(endpoint: CableEndpoint): string {
  return `${endpoint.rackId}:${endpoint.deviceInstanceId}:${endpoint.face}:${endpoint.portId}`;
}

/**
 * Finds a port definition on a catalog item matching portId and preferred face.
 */
export function findCatalogPort(
  catalogItem: DeviceCatalogItem | undefined,
  portId: string,
  face?: 'front' | 'rear'
): { port: PortDefinition; matchedFace: 'front' | 'rear' } | undefined {
  if (!catalogItem || !portId) return undefined;

  const frontPorts = catalogItem.ports ?? [];
  const rearPorts = catalogItem.rearPorts ?? [];

  if (face === 'rear') {
    const rearMatch = rearPorts.find((p) => p.id === portId);
    if (rearMatch) return { port: rearMatch, matchedFace: 'rear' };
    const frontFallback = frontPorts.find((p) => p.id === portId);
    if (frontFallback) return { port: frontFallback, matchedFace: frontFallback.facing ?? 'front' };
    return undefined;
  }

  const frontMatch = frontPorts.find((p) => p.id === portId);
  if (frontMatch) return { port: frontMatch, matchedFace: frontMatch.facing ?? 'front' };

  const rearFallback = rearPorts.find((p) => p.id === portId);
  if (rearFallback) return { port: rearFallback, matchedFace: rearFallback.facing ?? 'rear' };

  return undefined;
}

/**
 * Checks whether a port type is an SFP or QSFP pluggable transceiver cage.
 */
export function isSfpCageType(type: string | undefined): boolean {
  if (!type) return false;
  const normalized = type.toLowerCase().trim();
  return SFP_FAMILY_TYPES.has(normalized) || QSFP_FAMILY_TYPES.has(normalized);
}

/**
 * Checks whether a port type is a dedicated optical fiber connector (LC, SC, MPO).
 */
export function isFiberConnectorType(type: string | undefined): boolean {
  if (!type) return false;
  return FIBER_CONNECTOR_TYPES.has(type.toLowerCase().trim());
}

/**
 * Checks whether a port type is an IEC AC power connector (C13/C14/C19/C20).
 */
export function isPowerPortType(type: string | undefined): boolean {
  if (!type) return false;
  return POWER_PORT_TYPES.has(type.toLowerCase().trim());
}

/**
 * Classifies a port into its physical media family.
 */
export function getPortMediaFamily(
  portType: PortType | string,
  transceiverConnector?: 'rj45' | 'lc' | 'sc' | 'mpo' | 'dac'
): PortMediaFamily {
  const normalized = String(portType).toLowerCase().trim();
  if (isPowerPortType(normalized)) return 'power';
  if (normalized === 'terminal') return 'terminal';
  if (normalized === 'rj45') return 'copper';
  if (normalized === 'dac') return 'dac';
  if (isFiberConnectorType(normalized)) return 'fiber-patch';
  if (isSfpCageType(normalized)) {
    if (transceiverConnector === 'rj45') return 'copper';
    if (transceiverConnector === 'dac') return 'dac';
    if (transceiverConnector === 'lc' || transceiverConnector === 'sc' || transceiverConnector === 'mpo') {
      return 'fiber-patch';
    }
    return 'optical-cage';
  }
  return 'copper';
}

/**
 * Identifies passive structured cabling panels (copper patch panels & fiber ODFs).
 */
export function isPassivePatchPanel(
  catalogItem?: DeviceCatalogItem | null,
  catalogId?: string
): boolean {
  if (!catalogItem && !catalogId) return false;
  const category = String(catalogItem?.category ?? '').toLowerCase();
  if (
    category === 'switch' ||
    category === 'fiber-switch' ||
    category === 'router' ||
    category === 'server' ||
    category === 'pdu' ||
    category === 'compact' ||
    category === 'fan'
  ) {
    return false;
  }
  const id = String(catalogId ?? catalogItem?.id ?? '').toLowerCase();
  const name = String(catalogItem?.name ?? '').toLowerCase();
  return (
    category === 'patch' ||
    category === 'patch-panel' ||
    category === 'fiber' ||
    id.startsWith('patch-') ||
    id.startsWith('fiber-odf') ||
    name.includes('patch') ||
    name.includes('odf')
  );
}

/**
 * Checks whether a catalog item is a network switching device.
 */
export function isSwitchCategory(catalogItem?: DeviceCatalogItem | null): boolean {
  if (!catalogItem) return false;
  return (
    catalogItem.category === 'switch' ||
    catalogItem.category === 'fiber-switch' ||
    catalogItem.category === 'compact'
  );
}

/**
 * Evaluates whether a port is classified as an Uplink / Core / Trunk port.
 */
export function isUplinkPort(
  port: PortDefinition | undefined,
  catalogItem?: DeviceCatalogItem | null
): boolean {
  if (!port) return false;
  const pId = port.id.toLowerCase();
  const pName = port.name.toLowerCase();
  const pSpeed = String(port.speed ?? '').toLowerCase();
  const pType = String(port.type).toLowerCase();

  if (pId.startsWith('up')) return true;
  if (pSpeed.includes('uplink') || pSpeed.includes('spine') || pSpeed.includes('core')) {
    return true;
  }
  if (
    pName.startsWith('te') ||
    pName.startsWith('fo') ||
    pName.startsWith('twe') ||
    pName.startsWith('hu') ||
    pName.startsWith('25ge') ||
    pName.startsWith('100ge')
  ) {
    return true;
  }
  if (catalogItem && isSfpCageType(pType)) {
    const hasCopperPorts = catalogItem.ports.some((p) => p.type === 'rj45');
    if (hasCopperPorts) return true;
  }
  return false;
}

/**
 * Evaluates whether a port carries optical fiber (LC/SC/MPO or optical SFP/QSFP cage).
 */
export function isFiberPort(
  port: PortDefinition | undefined,
  catalogItem?: DeviceCatalogItem | null,
  transceiverConnector?: 'rj45' | 'lc' | 'sc' | 'mpo' | 'dac'
): boolean {
  if (!port) return false;
  if (transceiverConnector === 'rj45' || transceiverConnector === 'dac') return false;
  if (transceiverConnector === 'lc' || transceiverConnector === 'sc' || transceiverConnector === 'mpo') {
    return true;
  }
  const pType = String(port.type).toLowerCase();
  if (isFiberConnectorType(pType)) return true;
  if (isSfpCageType(pType)) return true;
  if (catalogItem?.category === 'fiber' && !isPowerPortType(pType) && pType !== 'rj45' && pType !== 'terminal') {
    return true;
  }
  return false;
}

/**
 * Parses human-readable link speed strings (e.g. "10G", "100M", "2.5G", "25GBASE-SR", "1000BASE-T")
 * into numeric Mbps. Falls back to nominal port-type speed for SFP/QSFP cages.
 */
export function parsePortSpeedMbps(port: PortDefinition | undefined): number | null {
  if (!port) return null;
  const raw = String(port.speed ?? '').trim().toUpperCase();
  if (raw) {
    // Legacy labels such as "10/100/1000 Gigabit" list Mbps, not 1000 Gbps.
    const rates=raw.match(/^(?:\d+\/)+\d+(?=\s|$)/);
    if(rates)return Math.max(...rates[0].split('/').map(Number));
    const gigabits=raw.includes('/')?[...raw.matchAll(/(\d+(?:\.\d+)?)\s*G(?:B|E|BPS|BASE)?/g)]:[];
    if(gigabits.length>1)return Math.round(1000*Math.max(...gigabits.map(m=>Number(m[1]))));

    const gMatch = raw.match(/(\d+(?:\.\d+)?)\s*G(?:B|E|BPS|BASE)?/);
    if (gMatch && gMatch[1]) {
      const value = Number.parseFloat(gMatch[1]);
      if (Number.isFinite(value) && value > 0) return Math.round(value * 1000);
    }
    // Match Mbps forms: e.g. "1000BASE-T", "100M", "100MBPS"
    const mMatch = raw.match(/(\d+(?:\.\d+)?)\s*(?:M(?:B|BPS)?|BASE)/);
    if (mMatch && mMatch[1]) {
      const value = Number.parseFloat(mMatch[1]);
      if (Number.isFinite(value) && value > 0) return Math.round(value);
    }
  }

  const pType = String(port.type).toLowerCase();
  const nominal = DEFAULT_SPEED_MBPS_BY_TYPE[pType];
  if (nominal !== undefined) return nominal;

  return null;
}

function getEffectiveSpeedMbps(portA: PortDefinition, portB: PortDefinition): number | null {
  const speedA = parsePortSpeedMbps(portA);
  const speedB = parsePortSpeedMbps(portB);
  if (speedA !== null && speedB !== null) return Math.min(speedA, speedB);
  return speedA ?? speedB ?? null;
}

function validatePowerPair(
  typeA: string,
  typeB: string,
  strictMode: boolean,
  errors: PortValidationIssue[],
  warnings: PortValidationIssue[]
): void {
  if (typeA === 'power' || typeB === 'power') {
    return;
  }

  const isOutletA = POWER_OUTLET_TYPES.has(typeA);
  const isOutletB = POWER_OUTLET_TYPES.has(typeB);
  const isInletA = POWER_INLET_TYPES.has(typeA);
  const isInletB = POWER_INLET_TYPES.has(typeB);

  if ((isOutletA && isOutletB) || (isInletA && isInletB)) {
    const issue: PortValidationIssue = {
      code: 'POWER_GENDER_MISMATCH',
      severity: strictMode ? 'error' : 'warning',
      message: `Invalid IEC power gender pairing: cannot connect ${typeA.toUpperCase()} directly to ${typeB.toUpperCase()} (must pair outlet C13/C19 with inlet C14/C20).`,
    };
    if (strictMode) errors.push(issue);
    else warnings.push(issue);
    return;
  }

  const outlet = isOutletA ? typeA : typeB;
  const inlet = isInletA ? typeA : typeB;

  if (outlet === 'c13' && inlet === 'c20') {
    const issue: PortValidationIssue = {
      code: 'POWER_RATING_MISMATCH',
      severity: strictMode ? 'error' : 'warning',
      message: 'Power rating mismatch: 10A IEC C13 outlet cannot safely feed a 16A IEC C20 inlet.',
    };
    if (strictMode) errors.push(issue);
    else warnings.push(issue);
    return;
  }

  if (outlet === 'c19' && inlet === 'c14') {
    warnings.push({
      code: 'POWER_CONNECTOR_ADAPTER',
      severity: 'warning',
      message: 'C19 (16A) outlet to C14 (10A) inlet requires a C20-to-C13 adapter power cord.',
    });
  }
}

function validateDataMediaAndSpeed(
  ctxA: PortEndpointContext,
  ctxB: PortEndpointContext,
  strictMode: boolean,
  errors: PortValidationIssue[],
  warnings: PortValidationIssue[]
): { recommendedCategory: CableCategory; isFiber: boolean } {
  const typeA = String(ctxA.port.type).toLowerCase();
  const typeB = String(ctxB.port.type).toLowerCase();
  const familyA = getPortMediaFamily(typeA, ctxA.transceiverConnector);
  const familyB = getPortMediaFamily(typeB, ctxB.transceiverConnector);

  const pushStrictable = (code: NetworkRuleCode, message: string): void => {
    if (strictMode) {
      errors.push({ code, severity: 'error', message });
    } else {
      warnings.push({ code, severity: 'warning', message });
    }
  };

  // Terminal ports can only pair with terminal ports
  if (familyA === 'terminal' || familyB === 'terminal') {
    if (familyA !== familyB) {
      pushStrictable(
        'MEDIA_MISMATCH',
        `Physical media mismatch: terminal port (${typeA.toUpperCase()}) cannot connect to ${typeB.toUpperCase()}.`
      );
    }
    return { recommendedCategory: 'copper', isFiber: false };
  }

  // Copper RJ45 vs optical / SFP / DAC
  if (familyA === 'copper' || familyB === 'copper') {
    if (familyA !== familyB) {
      pushStrictable(
        'MEDIA_MISMATCH',
        `Physical media mismatch: copper ${typeA.toUpperCase()} cannot connect directly to ${typeB.toUpperCase()} without a compatible media converter or copper transceiver.`
      );
      return { recommendedCategory: 'copper', isFiber: false };
    }

    // Both copper RJ45
    const speedA = parsePortSpeedMbps(ctxA.port);
    const speedB = parsePortSpeedMbps(ctxB.port);
    if (speedA !== null && speedB !== null && speedA !== speedB) {
      warnings.push({
        code: 'SPEED_DOWNGRADE',
        severity: 'warning',
        message: `Copper link speed mismatch (${speedA} Mbps vs ${speedB} Mbps): link will auto-negotiate down to ${Math.min(speedA, speedB)} Mbps.`,
      });
    }
    return { recommendedCategory: 'copper', isFiber: false };
  }

  // DAC handling
  if (familyA === 'dac' || familyB === 'dac') {
    const otherFamily = familyA === 'dac' ? familyB : familyA;
    const otherType = familyA === 'dac' ? typeB : typeA;
    if (otherFamily === 'fiber-patch') {
      pushStrictable(
        'MEDIA_MISMATCH',
        `Physical media mismatch: Twinax DAC cannot connect to optical fiber connector (${otherType.toUpperCase()}).`
      );
      return { recommendedCategory: 'dac', isFiber: false };
    }
    if (otherType === 'sfp') {
      warnings.push({
        code: 'SPEED_DOWNGRADE',
        severity: 'warning',
        message: 'DAC connected to 1G SFP cage; verify active/passive SFP DAC compatibility.',
      });
    }
    return { recommendedCategory: 'dac', isFiber: false };
  }

  // Optical fiber connectors & SFP/QSFP cages
  const effTypeA = ctxA.transceiverConnector ?? typeA;
  const effTypeB = ctxB.transceiverConnector ?? typeB;

  // LC <-> SC hybrid patch
  if ((effTypeA === 'lc' && effTypeB === 'sc') || (effTypeA === 'sc' && effTypeB === 'lc')) {
    warnings.push({
      code: 'CONNECTOR_HYBRID',
      severity: 'warning',
      message: 'Hybrid optical connector pairing (LC to SC): requires an LC-to-SC hybrid fiber patch cord.',
    });
  }

  // MPO <-> LC/SC breakout
  if (
    (effTypeA === 'mpo' && (effTypeB === 'lc' || effTypeB === 'sc')) ||
    (effTypeB === 'mpo' && (effTypeA === 'lc' || effTypeA === 'sc'))
  ) {
    warnings.push({
      code: 'BREAKOUT_REQUIRED',
      severity: 'warning',
      message: `Parallel MPO to ${effTypeA === 'mpo' ? effTypeB.toUpperCase() : effTypeA.toUpperCase()} requires an MPO-to-duplex breakout harness.`,
    });
  }

  // MPO <-> 1G SFP (not supported on 1G SFP)
  if ((effTypeA === 'mpo' && effTypeB === 'sfp') || (effTypeB === 'mpo' && effTypeA === 'sfp')) {
    pushStrictable(
      'FORM_FACTOR_MISMATCH',
      'Incompatible optical interface: parallel MPO-12 connector is not compatible with a 1G SFP cage.'
    );
  }

  // SFP family vs QSFP family cage compatibility
  const isSfpA = SFP_FAMILY_TYPES.has(typeA);
  const isSfpB = SFP_FAMILY_TYPES.has(typeB);
  const isQsfpA = QSFP_FAMILY_TYPES.has(typeA);
  const isQsfpB = QSFP_FAMILY_TYPES.has(typeB);

  if ((isSfpA && isQsfpB) || (isQsfpA && isSfpB)) {
    const sfpType = isSfpA ? typeA : typeB;
    const qsfpType = isQsfpA ? typeA : typeB;
    if (sfpType === 'sfp') {
      pushStrictable(
        'FORM_FACTOR_MISMATCH',
        `Incompatible optical cages: ${qsfpType.toUpperCase()} cannot directly break out to 1G SFP without a QSA adapter.`
      );
    } else if (
      (qsfpType === 'qsfp+' && sfpType === 'sfp+') ||
      (qsfpType === 'qsfp28' && (sfpType === 'sfp28' || sfpType === 'sfp+'))
    ) {
      warnings.push({
        code: 'BREAKOUT_REQUIRED',
        severity: 'warning',
        message: `${qsfpType.toUpperCase()} to ${sfpType.toUpperCase()} link requires a 4x breakout cable or QSA adapter module.`,
      });
    } else {
      pushStrictable(
        'SPEED_MISMATCH',
        `Speed/form-factor mismatch between ${qsfpType.toUpperCase()} and ${sfpType.toUpperCase()}.`
      );
    }
  } else if (isSfpA && isSfpB && typeA !== typeB) {
    const pair = [typeA, typeB].sort().join(':');
    if (pair === 'sfp:sfp28') {
      pushStrictable(
        'SPEED_MISMATCH',
        'Incompatible optical speed: 25G SFP28 cage cannot directly link with 1G SFP without explicit 1G support.'
      );
    } else {
      warnings.push({
        code: 'SPEED_DOWNGRADE',
        severity: 'warning',
        message: `Optical cage generation mismatch (${typeA.toUpperCase()} to ${typeB.toUpperCase()}): link will operate at the lower transceiver speed.`,
      });
    }
  } else if (isQsfpA && isQsfpB && typeA !== typeB) {
    warnings.push({
      code: 'SPEED_DOWNGRADE',
      severity: 'warning',
      message: `QSFP generation mismatch (${typeA.toUpperCase()} to ${typeB.toUpperCase()}): QSFP28 port will step down to 40G QSFP+.`,
    });
  } else if (familyA === 'optical-cage' && familyB === 'optical-cage') {
    const speedA = parsePortSpeedMbps(ctxA.port);
    const speedB = parsePortSpeedMbps(ctxB.port);
    if (speedA !== null && speedB !== null && speedA !== speedB) {
      warnings.push({
        code: 'SPEED_DOWNGRADE',
        severity: 'warning',
        message: `Optical speed mismatch (${speedA} Mbps vs ${speedB} Mbps): verify matching transceivers.`,
      });
    }
  }

  return { recommendedCategory: 'fiber', isFiber: true };
}

/**
 * Validates a proposed or existing physical port-to-port connection against
 * network engineering rules: self-loop, duplicate occupancy, combo exclusion,
 * IEC power isolation & pairing, copper/fiber/SFP/QSFP/DAC media & speed rules,
 * PoE safety advisories, and uplink/trunk classification.
 */
export function validatePortConnection(
  request: PortConnectionValidationRequest,
  options: PortValidationOptions = {}
): PortValidationResult {
  const strictMode = options.strictMode ?? true;
  const errors: PortValidationIssue[] = [];
  const warnings: PortValidationIssue[] = [];

  const {existingCables,ignoreCableId,cableCategory}=request;
  function installed(ctx:PortEndpointContext){
    if(emptySlot(ctx.device,ctx.port.id))errors.push({code:'MISSING_ENDPOINT',severity:'error',message:ctx.port.name+' belongs to an empty slot.'});
    const m=moduleAt(ctx.device,ctx.port.id);
    if(!m)return ctx;
    if(!fitsModule(ctx.catalogItem,ctx.port,m)){
      errors.push({code:'FORM_FACTOR_MISMATCH',severity:'error',message:m.partNumber+' is incompatible with '+ctx.port.name});
    }
    return {...ctx,transceiverConnector:m.connector,port:{...ctx.port,speed:m.standard}};
  }
  const from=installed(request.from),to=installed(request.to);
  const a=moduleAt(from.device,from.port.id),b=moduleAt(to.device,to.port.id);
  if(a && b && (a.isDac!==b.isDac || (a.isDac && a.id!==b.id) ||
    (a.wavelength && b.wavelength && a.wavelength!==b.wavelength))){
    errors.push({code:'MEDIA_MISMATCH',severity:'error',message:'Module pair mismatch · '+a.partNumber+' / '+b.partNumber});
  }
  const fromKey = getEndpointPortKey(from.endpoint);
  const toKey = getEndpointPortKey(to.endpoint);

  // 1. Self-port check (always blocked, even in non-strict mode)
  if (fromKey === toKey) {
    errors.push({
      code: 'SELF_PORT',
      severity: 'error',
      message: `Port '${from.endpoint.portId}' on device '${from.endpoint.deviceInstanceId}' cannot connect to itself.`,
    });
  }

  // 2. Duplicate endpoint / already occupied port check & combo port mutual exclusion
  if (existingCables && existingCables.length > 0) {
    const occupiedPorts = new Set<string>();
    const occupiedByDevice = new Map<string, Set<string>>();

    for (const cable of existingCables) {
      if (ignoreCableId && cable.id === ignoreCableId) continue;
      for (const ep of [cable.from, cable.to]) {
        occupiedPorts.add(getEndpointPortKey(ep));
        let devSet = occupiedByDevice.get(ep.deviceInstanceId);
        if (!devSet) {
          devSet = new Set<string>();
          occupiedByDevice.set(ep.deviceInstanceId, devSet);
        }
        devSet.add(ep.portId);
      }
    }

    if (occupiedPorts.has(fromKey)) {
      errors.push({
        code: 'PORT_ALREADY_OCCUPIED',
        severity: 'error',
        message: `Source port '${from.endpoint.portId}' on '${from.endpoint.deviceInstanceId}' is already connected to another cable.`,
      });
    }
    if (occupiedPorts.has(toKey) && toKey !== fromKey) {
      errors.push({
        code: 'PORT_ALREADY_OCCUPIED',
        severity: 'error',
        message: `Target port '${to.endpoint.portId}' on '${to.endpoint.deviceInstanceId}' is already connected to another cable.`,
      });
    }

    // Combo port peer mutual exclusion
    for (const ctx of [from, to]) {
      if (ctx.port.isCombo && ctx.port.comboPeerPortId) {
        const peerUsed = occupiedByDevice.get(ctx.endpoint.deviceInstanceId)?.has(ctx.port.comboPeerPortId);
        const peerIsOtherEnd =
          from.endpoint.deviceInstanceId === to.endpoint.deviceInstanceId &&
          (from.endpoint.portId === ctx.port.comboPeerPortId || to.endpoint.portId === ctx.port.comboPeerPortId);
        if (peerUsed || peerIsOtherEnd) {
          errors.push({
            code: 'COMBO_PORT_CONFLICT',
            severity: 'error',
            message: `Combo port '${ctx.port.id}' on '${ctx.endpoint.deviceInstanceId}' cannot be used simultaneously with combo peer '${ctx.port.comboPeerPortId}'.`,
          });
        }
      }
    }
  }

  const isPatchA = isPassivePatchPanel(from.catalogItem, from.device?.catalogId);
  const isPatchB = isPassivePatchPanel(to.catalogItem, to.device?.catalogId);

  // 3. Same-device loop check (STP / broadcast storm protection)
  if (
    fromKey !== toKey &&
    from.endpoint.rackId === to.endpoint.rackId &&
    from.endpoint.deviceInstanceId === to.endpoint.deviceInstanceId
  ) {
    if (isPatchA) {
      warnings.push({
        code: 'PASSIVE_LOOPBACK',
        severity: 'warning',
        message: `Intra-panel cross-connect/loopback on passive panel '${from.endpoint.deviceInstanceId}'.`,
      });
    } else if (strictMode) {
      errors.push({
        code: 'SELF_LOOP',
        severity: 'error',
        message: `Physical self-loop blocked on active device '${from.endpoint.deviceInstanceId}' (STP / loop protection).`,
      });
    } else {
      warnings.push({
        code: 'SELF_LOOP',
        severity: 'warning',
        message: `Physical self-loop on active device '${from.endpoint.deviceInstanceId}' permitted because strict mode is disabled.`,
      });
    }
  }

  // 4. Power isolation & IEC 60320 pairing
  const typeA = String(from.port.type).toLowerCase();
  const typeB = String(to.port.type).toLowerCase();
  const isPowerA = isPowerPortType(typeA);
  const isPowerB = isPowerPortType(typeB);

  let recommendedCategory: CableCategory = 'copper';
  let isFiber = false;

  if (isPowerA || isPowerB) {
    recommendedCategory = 'power';
    if (!isPowerA || !isPowerB) {
      errors.push({
        code: 'POWER_ISOLATION_VIOLATION',
        severity: 'error',
        message: `Electrical isolation violation: AC power port (${isPowerA ? typeA.toUpperCase() : typeB.toUpperCase()}) cannot connect to data port (${isPowerA ? typeB.toUpperCase() : typeA.toUpperCase()}).`,
      });
    } else {
      validatePowerPair(typeA, typeB, strictMode, errors, warnings);
    }
  } else {
    const mediaResult = validateDataMediaAndSpeed(from, to, strictMode, errors, warnings);
    recommendedCategory = mediaResult.recommendedCategory;
    isFiber = mediaResult.isFiber;
  }

  // 5. Cable category consistency check (if caller provided explicit cableCategory)
  if (cableCategory && cableCategory !== recommendedCategory) {
    const isPowerCategoryConflict = cableCategory === 'power' || recommendedCategory === 'power';
    if (isPowerCategoryConflict && strictMode) {
      errors.push({
        code: 'CABLE_CATEGORY_MISMATCH',
        severity: 'error',
        message: `Cable category '${cableCategory}' is incompatible with port media requiring '${recommendedCategory}'.`,
      });
    } else {
      warnings.push({
        code: 'CABLE_CATEGORY_MISMATCH',
        severity: 'warning',
        message: `Cable category '${cableCategory}' does not match recommended media category '${recommendedCategory}'.`,
      });
    }
  }

  // 6. Inter-panel cross-connect advisory
  if (isPatchA && isPatchB && from.endpoint.deviceInstanceId !== to.endpoint.deviceInstanceId) {
    warnings.push({
      code: 'PASSIVE_CROSS_CONNECT',
      severity: 'info',
      message: 'Passive patch panel cross-connect between two distribution panels.',
    });
  }

  // 7. PoE advisories
  const poeA = Boolean(from.port.poe);
  const poeB = Boolean(to.port.poe);
  if (poeA && poeB) {
    warnings.push({
      code: 'POE_BOTH_PSE',
      severity: 'warning',
      message: 'Both endpoints are PoE-enabled (PSE-to-PSE): verify PoE negotiation or disable PoE on inter-switch links.',
    });
  } else if (poeA || poeB) {
    const remoteIsPatch = poeA ? isPatchB : isPatchA;
    const remoteCatalog = poeA ? to.catalogItem : from.catalogItem;
    if (remoteIsPatch) {
      warnings.push({
        code: 'POE_PASSIVE_PASSTHROUGH',
        severity: 'info',
        message: 'PoE port feeds a passive patch panel: ensure horizontal cabling meets PoE/PoE+ thermal rating.',
      });
    } else if (
      remoteCatalog &&
      (remoteCatalog.category === 'router' ||
        remoteCatalog.category === 'server' ||
        isSwitchCategory(remoteCatalog))
    ) {
      warnings.push({
        code: 'POE_ACTIVE_TARGET',
        severity: 'warning',
        message: `PoE-enabled port connected to active ${remoteCatalog.category} device: consider disabling PoE on non-PD uplinks.`,
      });
    }
  }

  // 8. Uplink / Trunk / Fiber auto-classification
  const isSrcSwitch = isSwitchCategory(from.catalogItem);
  const isTgtSwitch = isSwitchCategory(to.catalogItem);
  const isSwitchToSwitch = isSrcSwitch && isTgtSwitch;
  const isSrcUplink = isUplinkPort(from.port, from.catalogItem);
  const isTgtUplink = isUplinkPort(to.port, to.catalogItem);
  const isSrcRouter = from.catalogItem?.category === 'router';
  const isTgtRouter = to.catalogItem?.category === 'router';

  let recommendedRole: PortValidationResult['recommendedRole'];
  let recommendedColor: string | undefined;
  let requiresTrunkConfirmation = false;

  if (recommendedCategory === 'power') {
    recommendedRole = 'power';
    recommendedColor = POWER_BLACK;
  } else if (isSwitchToSwitch) {
    requiresTrunkConfirmation = true;
    if (isFiber) {
      recommendedRole = 'trunk';
      recommendedColor = FIBER_SINGLEMODE_YELLOW;
    } else if (isSrcUplink && isTgtUplink) {
      recommendedRole = 'uplink';
      recommendedColor = UPLINK_CYAN;
    } else {
      recommendedRole = 'trunk';
      recommendedColor = TRUNK_PURPLE;
    }
  } else if (isFiber) {
    recommendedRole = 'fiber';
    recommendedColor = FIBER_SINGLEMODE_YELLOW;
  } else if (
    (isSrcUplink && (isTgtRouter || to.catalogItem?.category === 'fiber-switch')) ||
    (isTgtUplink && (isSrcRouter || from.catalogItem?.category === 'fiber-switch'))
  ) {
    recommendedRole = 'uplink';
    recommendedColor = UPLINK_CYAN;
  } else {
    recommendedRole = 'access';
  }

  const valid = errors.length === 0;
  return {
    valid,
    allowed: valid,
    errors,
    warnings,
    recommendedCategory,
    recommendedRole,
    recommendedColor,
    isSwitchToSwitch,
    isFiber,
    requiresTrunkConfirmation,
    effectiveSpeedMbps: isPowerA || isPowerB ? null : getEffectiveSpeedMbps(from.port, to.port),
  };
}

/**
 * Convenience wrapper validating a CableRun directly against a ProjectModel
 * and catalog resolver.
 */
export function validateCableRun(
  project: ProjectModel,
  cable: CableRun,
  catalogResolver: CatalogResolverInput,
  options: PortValidationOptions = {}
): PortValidationResult {
  const resolve = normalizeCatalogResolver(catalogResolver, project.customCatalog);
  const rackMap = new Map(project.racks.map((r) => [r.id, r]));

  const resolveEndpoint = (ep: CableEndpoint): PortEndpointContext | null => {
    const rack = rackMap.get(ep.rackId);
    const device = rack?.devices.find((d) => d.instanceId === ep.deviceInstanceId);
    if (!device) return null;
    const catalogItem = resolve(device.catalogId);
    const found = findCatalogPort(catalogItem, ep.portId, ep.face);
    if (!found) return null;
    return {
      endpoint: ep,
      port: found.port,
      device,
      catalogItem,
    };
  };

  const fromCtx = resolveEndpoint(cable.from);
  const toCtx = resolveEndpoint(cable.to);

  if (!fromCtx || !toCtx) {
    const missingErrors: PortValidationIssue[] = [];
    if (!fromCtx) {
      missingErrors.push({
        code: 'MISSING_ENDPOINT',
        severity: 'error',
        message: `Cable '${cable.id}' source endpoint '${getEndpointPortKey(cable.from)}' could not be resolved.`,
      });
    }
    if (!toCtx) {
      missingErrors.push({
        code: 'MISSING_ENDPOINT',
        severity: 'error',
        message: `Cable '${cable.id}' target endpoint '${getEndpointPortKey(cable.to)}' could not be resolved.`,
      });
    }
    return {
      valid: false,
      allowed: false,
      errors: missingErrors,
      warnings: [],
      recommendedCategory: cable.category,
      isSwitchToSwitch: false,
      isFiber: cable.category === 'fiber',
      requiresTrunkConfirmation: false,
      effectiveSpeedMbps: null,
    };
  }

  return validatePortConnection(
    {
      from: fromCtx,
      to: toCtx,
      cableCategory: cable.category,
      existingCables: project.cables,
      ignoreCableId: cable.id,
    },
    options
  );
}
