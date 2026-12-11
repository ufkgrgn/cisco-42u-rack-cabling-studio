/**
 * Zero-Dependency NetBox devicetype-library YAML Importer
 *
 * Parses standard NetBox device-type YAML documents (https://github.com/netbox-community/devicetype-library)
 * into validated RackStudio `DeviceCatalogItem` definitions with deterministic parametric port coordinates.
 */

import type { DeviceCatalogItem, DeviceCategory, PortDefinition, PortType } from '../types';
import { DeviceCatalogItemSchema, DeviceCategorySchema } from '../persistence/schemas';
import { safeYamlParse } from './yamlUtils';
import { assignParametricPortCoords } from './faceplateLayout';

export interface NetBoxInterfaceSpec {
  name: string;
  type: string;
  label?: string;
  mgmt_only?: boolean;
  poe_mode?: string;
  poe_type?: string;
  description?: string;
}

export interface NetBoxFrontPortSpec {
  name: string;
  type: string;
  label?: string;
  rear_port?: string;
  rear_port_position?: number;
  description?: string;
}

export interface NetBoxRearPortSpec {
  name: string;
  type: string;
  label?: string;
  positions?: number;
  description?: string;
}

export interface NetBoxPowerPortSpec {
  name: string;
  type?: string;
  label?: string;
  maximum_draw?: number;
  allocated_draw?: number;
  description?: string;
}

export interface NetBoxPowerOutletSpec {
  name: string;
  type?: string;
  label?: string;
  power_port?: string;
  feed_leg?: string;
  description?: string;
}

export interface NetBoxConsolePortSpec {
  name: string;
  type?: string;
  label?: string;
  description?: string;
}

export interface NetBoxDeviceTypeInput {
  manufacturer?: string;
  model?: string;
  slug?: string;
  part_number?: string;
  u_height?: number;
  is_full_depth?: boolean;
  airflow?: string;
  weight?: number;
  weight_unit?: string;
  comments?: string;
  description?: string;
  subdevice_role?: string;
  interfaces?: NetBoxInterfaceSpec[];
  'front-ports'?: NetBoxFrontPortSpec[];
  front_ports?: NetBoxFrontPortSpec[];
  'rear-ports'?: NetBoxRearPortSpec[];
  rear_ports?: NetBoxRearPortSpec[];
  'power-ports'?: NetBoxPowerPortSpec[];
  power_ports?: NetBoxPowerPortSpec[];
  'power-outlets'?: NetBoxPowerOutletSpec[];
  power_outlets?: NetBoxPowerOutletSpec[];
  'console-ports'?: NetBoxConsolePortSpec[];
  console_ports?: NetBoxConsolePortSpec[];
  'console-server-ports'?: NetBoxConsolePortSpec[];
  console_server_ports?: NetBoxConsolePortSpec[];
}

export interface NetBoxImportOptions {
  /** Override automatically inferred device category. */
  category?: DeviceCategory;
  /** Optional prefix prepended to the sanitized catalog ID. */
  idPrefix?: string;
  /** Mark imported item as custom (default: true). */
  isCustom?: boolean;
  /** Override computed chassis depth in millimeters. */
  defaultDepthMm?: number;
}

export interface NetBoxImportIssue {
  path: string;
  message: string;
}

export interface NetBoxImportResult {
  success: boolean;
  device?: DeviceCatalogItem;
  warnings: string[];
  errors: NetBoxImportIssue[];
}

const PROHIBITED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BTU_PER_WATT = 3.412142;

const SKIPPED_INTERFACE_TYPES = new Set([
  'virtual',
  'bridge',
  'lag',
  'ieee802.11a',
  'ieee802.11g',
  'ieee802.11n',
  'ieee802.11ac',
  'ieee802.11ad',
  'ieee802.11ax',
  'ieee802.11ay',
  'ieee802.15.1',
  'ieee802.15.4',
  'gsm',
  'cdma',
  'lte',
  '4g',
  '5g'
]);

const STACKING_INTERFACE_TYPES = new Set([
  'cisco-stackwise',
  'cisco-stackwise-plus',
  'cisco-stackwise-80',
  'cisco-stackwise-160',
  'cisco-stackwise-320',
  'cisco-stackwise-480',
  'cisco-stackwise-1t',
  'cisco-stackwise-virtual',
  'cisco-flexstack',
  'cisco-flexstack-plus',
  'cisco-stackpower',
  'juniper-vcp',
  'extreme-summitstack',
  'extreme-summitstack-128',
  'extreme-summitstack-256',
  'extreme-summitstack-512'
]);

interface MappedInterfaceInfo {
  type: PortType;
  speed?: string;
  facing?: 'front' | 'rear';
  skip?: boolean;
  fallback?: boolean;
}

const INTERFACE_TYPE_MAP: Record<string, { type: PortType; speed?: string }> = {
  // Copper Ethernet
  '100base-tx': { type: 'rj45', speed: '100M' },
  '100base-t': { type: 'rj45', speed: '100M' },
  '1000base-t': { type: 'rj45', speed: '1G' },
  '2.5gbase-t': { type: 'rj45', speed: '2.5G' },
  '5gbase-t': { type: 'rj45', speed: '5G' },
  '10gbase-t': { type: 'rj45', speed: '10G' },
  '100base-fx': { type: 'lc', speed: '100M' },
  '100base-lfx': { type: 'lc', speed: '100M' },

  // 1G Optical
  '1000base-x-sfp': { type: 'sfp', speed: '1G' },
  '1000base-x-gbic': { type: 'sfp', speed: '1G' },
  '1000base-kx': { type: 'sfp', speed: '1G' },

  // 10G Optical / DAC
  '10gbase-x-sfpp': { type: 'sfp+', speed: '10G' },
  '10gbase-x-xfp': { type: 'sfp+', speed: '10G' },
  '10gbase-x-xenpak': { type: 'sfp+', speed: '10G' },
  '10gbase-x-x2': { type: 'sfp+', speed: '10G' },
  '10gbase-cx4': { type: 'dac', speed: '10G' },
  '10gbase-kr': { type: 'sfp+', speed: '10G' },
  '10gbase-x-dac': { type: 'dac', speed: '10G' },
  'dac': { type: 'dac', speed: '10G' },
  'twinax': { type: 'dac', speed: '10G' },

  // 25G / 50G Optical
  '25gbase-x-sfp28': { type: 'sfp28', speed: '25G' },
  '50gbase-x-sfp28': { type: 'sfp28', speed: '50G' },
  '50gbase-x-sfp56': { type: 'sfp28', speed: '50G' },

  // 40G Optical
  '40gbase-x-qsfpp': { type: 'qsfp+', speed: '40G' },

  // 100G / 200G / 400G / 800G Optical
  '100gbase-x-qsfp28': { type: 'qsfp28', speed: '100G' },
  '100gbase-x-qsfpdd': { type: 'qsfp28', speed: '100G' },
  '100gbase-x-cfp': { type: 'qsfp28', speed: '100G' },
  '100gbase-x-cfp2': { type: 'qsfp28', speed: '100G' },
  '100gbase-x-cfp4': { type: 'qsfp28', speed: '100G' },
  '100gbase-x-cpak': { type: 'qsfp28', speed: '100G' },
  '100gbase-x-cxp': { type: 'qsfp28', speed: '100G' },
  '100gbase-x-dsfp': { type: 'qsfp28', speed: '100G' },
  '100gbase-x-sfpdd': { type: 'qsfp28', speed: '100G' },
  '200gbase-x-qsfp56': { type: 'qsfp28', speed: '200G' },
  '200gbase-x-qsfpdd': { type: 'qsfp28', speed: '200G' },
  '200gbase-x-cfp2': { type: 'qsfp28', speed: '200G' },
  '400gbase-x-qsfpdd': { type: 'qsfp28', speed: '400G' },
  '400gbase-x-osfp': { type: 'qsfp28', speed: '400G' },
  '400gbase-x-qsfp112': { type: 'qsfp28', speed: '400G' },
  '800gbase-x-qsfpdd': { type: 'qsfp28', speed: '800G' },
  '800gbase-x-osfp': { type: 'qsfp28', speed: '800G' },

  // Fibre Channel
  '1gfc-sfp': { type: 'sfp', speed: '1G FC' },
  '2gfc-sfp': { type: 'sfp', speed: '2G FC' },
  '4gfc-sfp': { type: 'sfp', speed: '4G FC' },
  '8gfc-sfpp': { type: 'sfp+', speed: '8G FC' },
  '16gfc-sfpp': { type: 'sfp+', speed: '16G FC' },
  '32gfc-sfp28': { type: 'sfp28', speed: '32G FC' },
  '64gfc-qsfpp': { type: 'qsfp+', speed: '64G FC' },
  '128gfc-qsfp28': { type: 'qsfp28', speed: '128G FC' },

  // InfiniBand
  'infiniband-fdr': { type: 'qsfp+', speed: '56G' },
  'infiniband-edr': { type: 'qsfp28', speed: '100G' },
  'infiniband-hdr': { type: 'qsfp28', speed: '200G' },
  'infiniband-ndr': { type: 'qsfp28', speed: '400G' }
};

function assertNoPollution(value: unknown, path = 'root'): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoPollution(value[i], `${path}[${i}]`);
    }
    return;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(record)) {
    if (PROHIBITED_KEYS.has(key)) {
      throw new Error(`Prototype pollution attempt detected via prohibited key "${key}" at ${path}`);
    }
    assertNoPollution(record[key], `${path}.${key}`);
  }
}

function sanitizeText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/javascript:[^"']*/gi, '')
    .replace(/<[^>]*>/g, '')
    .trim();
}

function sanitizeSlugId(raw: string, prefix?: string): string {
  const combined = prefix ? `${prefix}-${raw}` : raw;
  return combined
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
}

function sanitizePortId(rawName: string, fallbackPrefix: string, index: number, usedIds: Set<string>): string {
  let base = rawName
    .trim()
    .replace(/[/\\:\s]+/g, '_')
    .replace(/[^a-zA-Z0-9_.-]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!base) {
    base = `${fallbackPrefix}_${index + 1}`;
  }

  let candidate = base;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix++;
  }
  usedIds.add(candidate);
  return candidate;
}

/**
 * Maps a NetBox interface `type` slug into a RackStudio PortType + optional speed.
 */
export function mapNetBoxInterfaceType(netboxType: string): MappedInterfaceInfo {
  const key = netboxType.trim().toLowerCase();
  if (!key) {
    return { type: 'rj45', fallback: true };
  }

  if (SKIPPED_INTERFACE_TYPES.has(key)) {
    return { type: 'rj45', skip: true };
  }

  if (STACKING_INTERFACE_TYPES.has(key) || key.includes('stackwise') || key.includes('flexstack')) {
    return { type: 'dac', facing: 'rear' };
  }

  const exact = INTERFACE_TYPE_MAP[key];
  if (exact) {
    return { ...exact, facing: 'front' };
  }

  // Heuristic fallback for future/custom NetBox interface slugs
  if (key.includes('qsfp28') || key.includes('qsfp56') || key.includes('qsfpdd') || key.includes('osfp')) {
    return { type: 'qsfp28', fallback: true };
  }
  if (key.includes('qsfp')) {
    return { type: 'qsfp+', fallback: true };
  }
  if (key.includes('sfp28') || key.includes('sfp56')) {
    return { type: 'sfp28', fallback: true };
  }
  if (key.includes('sfpp') || key.includes('sfp+')) {
    return { type: 'sfp+', fallback: true };
  }
  if (key.includes('sfp')) {
    return { type: 'sfp', fallback: true };
  }
  if (key.includes('dac') || key.includes('twinax')) {
    return { type: 'dac', fallback: true };
  }
  if (key.includes('base-t') || key.includes('rj45') || key.includes('8p8c')) {
    return { type: 'rj45', fallback: true };
  }
  if (key.includes('lc')) {
    return { type: 'lc', fallback: true };
  }
  if (key.includes('sc')) {
    return { type: 'sc', fallback: true };
  }
  if (key.includes('mpo') || key.includes('mtp')) {
    return { type: 'mpo', fallback: true };
  }

  return { type: 'rj45', fallback: true };
}

/**
 * Maps a NetBox front-port / rear-port passive connector type (lc, sc, 8p8c, mpo, etc.).
 */
export function mapNetBoxPassThroughType(netboxType: string): { type: PortType; fallback?: boolean } {
  const key = netboxType.trim().toLowerCase();
  if (!key) return { type: 'rj45', fallback: true };

  if (key === 'lc' || key.startsWith('lc-') || key === 'lsh' || key.startsWith('lsh-')) {
    return { type: 'lc' };
  }
  if (key === 'sc' || key.startsWith('sc-') || key === 'fc' || key === 'st' || key === 'mtrj') {
    return { type: 'sc' };
  }
  if (
    key === '8p8c' ||
    key === '8p6c' ||
    key === '8p4c' ||
    key === '8p2c' ||
    key === '6p6c' ||
    key === '6p4c' ||
    key === '4p4c' ||
    key === 'gg45' ||
    key === 'tera-4p' ||
    key === '110-punch' ||
    key === 'krone' ||
    key === 'rj45'
  ) {
    return { type: 'rj45' };
  }
  if (key === 'mpo' || key.startsWith('mpo-') || key === 'mtp' || key.startsWith('mtp-') || key === 'splice') {
    return { type: 'mpo' };
  }
  if (key === 'bnc' || key === 'coaxial' || key === 'mrj21' || key === 'sma' || key === 'n' || key === 'f' || key === 'other') {
    return { type: 'terminal' };
  }

  return { type: 'rj45', fallback: true };
}

/**
 * Maps a NetBox `power-ports` inlet type to RackStudio PortType (`c14` / `c20` / `terminal`).
 */
export function mapNetBoxPowerPortType(netboxType?: string): PortType {
  const key = (netboxType ?? '').trim().toLowerCase();
  if (!key || key === 'iec-60320-c14' || key === 'iec-60320-c16' || key === 'iec-60320-c18' || key === 'iec-60320-c6' || key === 'iec-60320-c8') {
    return 'c14';
  }
  if (
    key === 'iec-60320-c20' ||
    key === 'iec-60320-c22' ||
    key.includes('iec-60309') ||
    key.includes('l6-30') ||
    key.includes('l6-20') ||
    key.includes('l5-30') ||
    key.includes('cs8265') ||
    key.includes('cs8365') ||
    key.includes('30p') ||
    key.includes('20p')
  ) {
    return 'c20';
  }
  if (key === 'dc-terminal' || key === 'hardwired' || key === 'molex-2p') {
    return 'terminal';
  }
  return 'c14';
}

/**
 * Maps a NetBox `power-outlets` receptacle type to RackStudio PortType (`c13` / `c19`).
 */
export function mapNetBoxPowerOutletType(netboxType?: string): PortType {
  const key = (netboxType ?? '').trim().toLowerCase();
  if (!key || key === 'iec-60320-c13' || key === 'iec-60320-c15' || key === 'iec-60320-c5' || key === 'iec-60320-c7') {
    return 'c13';
  }
  if (
    key === 'iec-60320-c19' ||
    key === 'iec-60320-c21' ||
    key.includes('iec-60309') ||
    key.includes('l6-20r') ||
    key.includes('l6-30r')
  ) {
    return 'c19';
  }
  return 'c13';
}

/**
 * Converts NetBox weight + weight_unit into kilograms.
 */
export function convertWeightToKg(weight: number, weightUnit?: string): { kg: number; warning?: string } {
  const unit = (weightUnit ?? 'kg').trim().toLowerCase();
  switch (unit) {
    case 'kg':
    case 'kilogram':
    case 'kilograms':
      return { kg: Number(weight.toFixed(3)) };
    case 'g':
    case 'gram':
    case 'grams':
      return { kg: Number((weight / 1000).toFixed(3)) };
    case 'lb':
    case 'lbs':
    case 'pound':
    case 'pounds':
      return { kg: Number((weight * 0.45359237).toFixed(3)) };
    case 'oz':
    case 'ounce':
    case 'ounces':
      return { kg: Number((weight * 0.028349523125).toFixed(3)) };
    default:
      return {
        kg: Number(weight.toFixed(3)),
        warning: `Unknown NetBox weight_unit "${weightUnit}", assumed kilograms.`
      };
  }
}

/**
 * Sensibly infers a RackStudio DeviceCategory from NetBox device metadata and ports.
 */
export function inferNetBoxCategory(
  input: NetBoxDeviceTypeInput,
  counts: {
    interfaceCount: number;
    frontPortCount: number;
    rearPortCount: number;
    powerPortCount: number;
    powerOutletCount: number;
  }
): DeviceCategory {
  const haystack = `${input.manufacturer ?? ''} ${input.model ?? ''} ${input.slug ?? ''} ${input.part_number ?? ''} ${input.comments ?? ''} ${input.description ?? ''}`;

  // 1. PDU: explicit power outlets or PDU naming
  if (
    counts.powerOutletCount >= 2 ||
    /\b(pdu|rack\s*pdu|power\s*distribution|ap7\d{3}|ap8\d{3}|ap9\d{3}|switched\s*pdu|metered\s*pdu)\b/i.test(
      haystack
    )
  ) {
    return 'pdu';
  }

  // 2. Patch panel / ODF: passive front/rear ports without active switch interfaces
  if (
    ((counts.frontPortCount > 0 || counts.rearPortCount > 0) && counts.interfaceCount <= 1) ||
    /\b(patch[\s-]?panel|odf|fiber[\s-]?panel|distribution[\s-]?frame|coupler[\s-]?panel|lgx)\b/i.test(haystack)
  ) {
    return 'patch-panel';
  }

  // 3. Server: enterprise compute/storage hardware naming or full-depth compute profile
  if (
    /\b(poweredge|proliant|thinksystem|primergy|ucs[\s-]?c|supermicro|server|dl\d{3}|sr\d{3}|rs\d{3}|synology|qnap|truenas|storage[\s-]?node|compute[\s-]?node)\b/i.test(
      haystack
    )
  ) {
    return 'server';
  }

  // 4. Router / Security Gateway / Firewall
  if (
    /\b(router|isr\b|asr\b|csr\b|ncs\b|mx\d{2,4}|srx\d{2,4}|ccr\d|rb\d{3,4}|edgerouter|fortigate|palo\s*alto|pa-\d|firepower|asa\d|netgate|pfsense|opnsense|firewall|gateway)\b/i.test(
      haystack
    )
  ) {
    return 'router';
  }

  // 5. Switch: network switch model families or high port count (>= 8 interfaces)
  if (
    /\b(switch|catalyst|c9[23456]\d{2}|c2960|c3[5678]\d{2}|c1000|nexus|n9k|n3k|ex\d{3,4}|qfx\d|aruba|cx\s*\d{4}|2930|2530|2540|6[1234]00|arista|dcs-7\d{3}|unifi\s*usw|usw-|crs\d|css\d|meraki\s*ms|ms\d{3}|icx\d)\b/i.test(
      haystack
    ) ||
    counts.interfaceCount >= 8
  ) {
    return 'switch';
  }

  // 6. Full-depth multi-U chassis with few NICs and PSU(s) -> likely a server
  if (input.is_full_depth === true && (input.u_height ?? 1) >= 2 && counts.interfaceCount <= 8 && counts.powerPortCount > 0) {
    return 'server';
  }

  // 7. Passive / zero-port hardware -> accessory
  if (counts.interfaceCount === 0 && counts.frontPortCount === 0 && counts.powerOutletCount === 0) {
    return 'accessory';
  }

  return counts.interfaceCount >= 4 ? 'switch' : 'router';
}

function inferDepthMm(isFullDepth: boolean | undefined, category: DeviceCategory, override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {
    return override;
  }
  if (isFullDepth === true) {
    switch (category) {
      case 'server':
        return 750;
      case 'pdu':
        return 220;
      case 'patch-panel':
        return 260;
      default:
        return 480;
    }
  }
  if (isFullDepth === false) {
    switch (category) {
      case 'patch-panel':
        return 160;
      case 'pdu':
        return 100;
      case 'accessory':
        return 180;
      default:
        return 320;
    }
  }
  switch (category) {
    case 'server':
      return 750;
    case 'patch-panel':
      return 160;
    case 'pdu':
      return 120;
    default:
      return 450;
  }
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * Imports a parsed NetBox `devicetype-library` object into a validated `DeviceCatalogItem`
 * with deterministic parametric port coordinates.
 */
export function importNetBoxDeviceTypeObject(
  obj: unknown,
  options: NetBoxImportOptions = {}
): NetBoxImportResult {
  const warnings: string[] = [];
  const errors: NetBoxImportIssue[] = [];

  try {
    assertNoPollution(obj);
  } catch (err) {
    return {
      success: false,
      warnings,
      errors: [{ path: 'root', message: (err as Error).message }]
    };
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return {
      success: false,
      warnings,
      errors: [{ path: 'root', message: 'NetBox device-type input must be a YAML/JSON object.' }]
    };
  }

  const input = obj as NetBoxDeviceTypeInput;

  const manufacturer = sanitizeText(input.manufacturer);
  const model = sanitizeText(input.model);

  if (!manufacturer) {
    errors.push({ path: 'manufacturer', message: 'Required NetBox field "manufacturer" is missing or empty.' });
  }
  if (!model) {
    errors.push({ path: 'model', message: 'Required NetBox field "model" is missing or empty.' });
  }

  if (options.category !== undefined) {
    const catCheck = DeviceCategorySchema.safeParse(options.category);
    if (!catCheck.success) {
      errors.push({ path: 'options.category', message: `Invalid category override: "${String(options.category)}"` });
    }
  }

  // Validate u_height
  let uHeight = 1;
  if (input.u_height !== undefined && input.u_height !== null) {
    if (typeof input.u_height !== 'number' || !Number.isFinite(input.u_height)) {
      errors.push({ path: 'u_height', message: 'NetBox field "u_height" must be a finite number.' });
    } else if (input.u_height < 0 || input.u_height > 60) {
      errors.push({ path: 'u_height', message: `NetBox field "u_height" (${input.u_height}) must be between 0 and 60.` });
    } else if (input.u_height === 0) {
      uHeight = 1;
      warnings.push('NetBox u_height 0 mapped to 1U for rack slot compatibility.');
    } else if (!Number.isInteger(input.u_height)) {
      uHeight = Math.ceil(input.u_height);
      warnings.push(`Fractional NetBox u_height (${input.u_height}) rounded up to ${uHeight}U.`);
    } else {
      uHeight = input.u_height;
    }
  }

  // Validate weight
  let weightKg: number | undefined;
  if (input.weight !== undefined && input.weight !== null) {
    if (typeof input.weight !== 'number' || !Number.isFinite(input.weight) || input.weight < 0) {
      errors.push({ path: 'weight', message: 'NetBox field "weight" must be a non-negative finite number.' });
    } else if (input.weight > 0) {
      const converted = convertWeightToKg(input.weight, input.weight_unit);
      if (converted.warning) warnings.push(converted.warning);
      if (converted.kg > 0) {
        weightKg = converted.kg;
      }
    }
  }

  // Sanitize ID from slug or manufacturer + model
  const rawSlug = typeof input.slug === 'string' && input.slug.trim().length > 0
    ? input.slug
    : `${manufacturer}-${model}`;
  const id = sanitizeSlugId(rawSlug, options.idPrefix);
  if (!id) {
    errors.push({ path: 'slug', message: 'Unable to derive a valid catalog ID from NetBox slug/model.' });
  }

  if (errors.length > 0) {
    return { success: false, warnings, errors };
  }

  const rawInterfaces = asArray<NetBoxInterfaceSpec>(input.interfaces);
  const rawFrontPorts = asArray<NetBoxFrontPortSpec>(input['front-ports'] ?? input.front_ports);
  const rawRearPorts = asArray<NetBoxRearPortSpec>(input['rear-ports'] ?? input.rear_ports);
  const rawPowerPorts = asArray<NetBoxPowerPortSpec>(input['power-ports'] ?? input.power_ports);
  const rawPowerOutlets = asArray<NetBoxPowerOutletSpec>(input['power-outlets'] ?? input.power_outlets);
  const rawConsolePorts = [
    ...asArray<NetBoxConsolePortSpec>(input['console-ports'] ?? input.console_ports),
    ...asArray<NetBoxConsolePortSpec>(input['console-server-ports'] ?? input.console_server_ports)
  ];

  // Build front and rear port definitions
  const frontPorts: PortDefinition[] = [];
  const rearPorts: PortDefinition[] = [];
  const usedFrontIds = new Set<string>();
  const usedRearIds = new Set<string>();

  // 1. Console ports -> front terminal ports
  for (let i = 0; i < rawConsolePorts.length; i++) {
    const spec = rawConsolePorts[i];
    if (!spec || typeof spec !== 'object') continue;
    const rawName = sanitizeText(spec.name) || `Console ${i + 1}`;
    frontPorts.push({
      id: sanitizePortId(rawName, 'console', i, usedFrontIds),
      name: rawName,
      type: 'terminal',
      facing: 'front'
    });
  }

  // 2. Network interfaces -> front (or rear for stacking ports)
  let physicalInterfaceCount = 0;
  for (let i = 0; i < rawInterfaces.length; i++) {
    const spec = rawInterfaces[i];
    if (!spec || typeof spec !== 'object') continue;
    const rawName = sanitizeText(spec.name) || `Interface ${i + 1}`;
    const rawType = typeof spec.type === 'string' ? spec.type : '';
    const mapped = mapNetBoxInterfaceType(rawType);

    if (mapped.skip) {
      warnings.push(`Skipped non-physical NetBox interface "${rawName}" (type: ${rawType}).`);
      continue;
    }

    if (mapped.fallback && rawType) {
      warnings.push(`Mapped unrecognized NetBox interface type "${rawType}" on "${rawName}" to "${mapped.type}".`);
    }

    physicalInterfaceCount++;
    const poeMode = typeof spec.poe_mode === 'string' ? spec.poe_mode.trim().toLowerCase() : '';
    const hasPoe = poeMode === 'pse' || (Boolean(spec.poe_type) && poeMode !== 'pd');

    if (mapped.facing === 'rear') {
      rearPorts.push({
        id: sanitizePortId(rawName, 'stack', i, usedRearIds),
        name: rawName,
        type: mapped.type,
        ...(mapped.speed ? { speed: mapped.speed } : {}),
        facing: 'rear'
      });
    } else {
      frontPorts.push({
        id: sanitizePortId(rawName, 'if', i, usedFrontIds),
        name: rawName,
        type: mapped.type,
        ...(mapped.speed ? { speed: mapped.speed } : {}),
        ...(hasPoe ? { poe: true } : {}),
        facing: 'front'
      });
    }
  }

  // 3. Passive front-ports
  for (let i = 0; i < rawFrontPorts.length; i++) {
    const spec = rawFrontPorts[i];
    if (!spec || typeof spec !== 'object') continue;
    const rawName = sanitizeText(spec.name) || `Front Port ${i + 1}`;
    const rawType = typeof spec.type === 'string' ? spec.type : '';
    const mapped = mapNetBoxPassThroughType(rawType);
    if (mapped.fallback && rawType) {
      warnings.push(`Mapped unrecognized NetBox front-port type "${rawType}" on "${rawName}" to "${mapped.type}".`);
    }
    frontPorts.push({
      id: sanitizePortId(rawName, 'fp', i, usedFrontIds),
      name: rawName,
      type: mapped.type,
      facing: 'front'
    });
  }

  // 4. Passive rear-ports
  for (let i = 0; i < rawRearPorts.length; i++) {
    const spec = rawRearPorts[i];
    if (!spec || typeof spec !== 'object') continue;
    const rawName = sanitizeText(spec.name) || `Rear Port ${i + 1}`;
    const rawType = typeof spec.type === 'string' ? spec.type : '';
    const mapped = mapNetBoxPassThroughType(rawType);
    if (mapped.fallback && rawType) {
      warnings.push(`Mapped unrecognized NetBox rear-port type "${rawType}" on "${rawName}" to "${mapped.type}".`);
    }
    rearPorts.push({
      id: sanitizePortId(rawName, 'rp', i, usedRearIds),
      name: rawName,
      type: mapped.type,
      facing: 'rear'
    });
  }

  // 5. Power outlets -> front C13/C19 receptacles (e.g. Rack PDUs)
  for (let i = 0; i < rawPowerOutlets.length; i++) {
    const spec = rawPowerOutlets[i];
    if (!spec || typeof spec !== 'object') continue;
    const rawName = sanitizeText(spec.name) || `Outlet ${i + 1}`;
    const portType = mapNetBoxPowerOutletType(spec.type);
    frontPorts.push({
      id: sanitizePortId(rawName, 'outlet', i, usedFrontIds),
      name: rawName,
      type: portType,
      facing: 'front',
      connectorGender: 'female'
    });
  }

  // 6. Power ports (inlets / PSUs) -> rear C14/C20 inlets + wattage telemetry
  let maxAllocatedDraw = 0;
  let maxMaximumDraw = 0;
  for (let i = 0; i < rawPowerPorts.length; i++) {
    const spec = rawPowerPorts[i];
    if (!spec || typeof spec !== 'object') continue;
    const rawName = sanitizeText(spec.name) || `PSU ${i + 1}`;
    const portType = mapNetBoxPowerPortType(spec.type);
    if (typeof spec.allocated_draw === 'number' && Number.isFinite(spec.allocated_draw) && spec.allocated_draw > 0) {
      maxAllocatedDraw = Math.max(maxAllocatedDraw, spec.allocated_draw);
    }
    if (typeof spec.maximum_draw === 'number' && Number.isFinite(spec.maximum_draw) && spec.maximum_draw > 0) {
      maxMaximumDraw = Math.max(maxMaximumDraw, spec.maximum_draw);
    }
    rearPorts.push({
      id: sanitizePortId(rawName, 'psu', i, usedRearIds),
      name: rawName,
      type: portType,
      facing: 'rear',
      connectorGender: 'male'
    });
  }

  const category: DeviceCategory =
    options.category ??
    inferNetBoxCategory(input, {
      interfaceCount: physicalInterfaceCount,
      frontPortCount: rawFrontPorts.length,
      rearPortCount: rawRearPorts.length,
      powerPortCount: rawPowerPorts.length,
      powerOutletCount: rawPowerOutlets.length
    });

  // Compute deterministic parametric coordinates for both front and rear faces
  const positionedFrontPorts = assignParametricPortCoords(frontPorts, uHeight, {
    category,
    defaultFacing: 'front'
  });
  const positionedRearPorts = assignParametricPortCoords(rearPorts, uHeight, {
    category,
    defaultFacing: 'rear'
  });

  // Display name: include manufacturer prefix if model doesn't already include it
  const displayName = (
    model.toLowerCase().startsWith(manufacturer.toLowerCase()) ? model : `${manufacturer} ${model}`
  ).slice(0, 150);

  const depthMm = inferDepthMm(input.is_full_depth, category, options.defaultDepthMm);
  const powerWatts = maxAllocatedDraw > 0 ? Math.round(maxAllocatedDraw) : Math.round(maxMaximumDraw);
  const heatBtu = Math.round(powerWatts * BTU_PER_WATT);
  const dualPsu = category !== 'pdu' && rawPowerPorts.length >= 2;

  const modelTag = sanitizeText(input.part_number) || model;
  const rawDesc = sanitizeText(input.comments ?? input.description);
  const desc = rawDesc ? rawDesc.slice(0, 1000) : undefined;

  const candidate: DeviceCatalogItem = {
    id,
    name: displayName,
    category,
    u: uHeight,
    manufacturer,
    depthMm,
    ...(weightKg !== undefined ? { weightKg } : {}),
    powerWatts,
    ...(dualPsu ? { dualPsu } : {}),
    heatBtu,
    heatBtuPerHour: heatBtu,
    ports: positionedFrontPorts,
    rearPorts: positionedRearPorts,
    isCustom: options.isCustom ?? true,
    modelTag,
    ...(desc ? { desc } : {})
  };

  // Validate against canonical DeviceCatalogItemSchema
  const validated = DeviceCatalogItemSchema.safeParse(candidate);
  if (!validated.success) {
    return {
      success: false,
      warnings,
      errors: validated.error.issues.map(issue => ({
        path: issue.path.join('.') || 'root',
        message: issue.message
      }))
    };
  }

  return {
    success: true,
    device: validated.data,
    warnings,
    errors: []
  };
}

/**
 * Parses and imports a standard NetBox `devicetype-library` YAML string into a
 * validated `DeviceCatalogItem` with deterministic parametric port coordinates.
 */
export function importNetBoxDeviceTypeYaml(
  yamlText: string,
  options: NetBoxImportOptions = {}
): NetBoxImportResult {
  if (typeof yamlText !== 'string' || yamlText.trim().length === 0) {
    return {
      success: false,
      warnings: [],
      errors: [{ path: 'yaml', message: 'NetBox YAML input is empty.' }]
    };
  }

  let parsed: unknown;
  try {
    parsed = safeYamlParse(yamlText);
  } catch (err) {
    return {
      success: false,
      warnings: [],
      errors: [{ path: 'yaml', message: `Malformed YAML syntax: ${(err as Error).message}` }]
    };
  }

  return importNetBoxDeviceTypeObject(parsed, options);
}
