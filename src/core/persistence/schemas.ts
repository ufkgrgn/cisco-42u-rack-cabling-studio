import { z } from 'zod';

/**
 * Security & structural bounds aligned with canonical ProjectDocument contracts.
 */
export const MAX_PROJECT_BYTES = 32 * 1024 * 1024; // 32 MB
export const MAX_PROJECT_DEPTH = 64;
export const MAX_PROJECT_NODES = 1_000_000;
export const MAX_COLLECTION_ROWS = 50_000;
export const MAX_EVIDENCE_BYTES = 20 * 1024 * 1024; // 20 MB

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Computes UTF-8 byte length for payload size enforcement.
 */
export function getProjectByteLength(text: string): number {
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length * 3;
}

/**
 * Security & Integrity Guard:
 * Rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`),
 * non-finite numbers (`NaN`, `Infinity`, `-Infinity`), circular references,
 * excessive nesting depth (>64), and excessive node counts (>1,000,000).
 */
export function assertSafeProjectPayload(value: unknown): void {
  let nodes = 0;
  const seen = new WeakSet<object>();

  function inspect(item: unknown, depth: number): void {
    if (++nodes > MAX_PROJECT_NODES || depth > MAX_PROJECT_DEPTH) {
      throw new Error('Proje veri derinliği veya alan sınırı aşıldı.');
    }
    if (typeof item === 'number' && !Number.isFinite(item)) {
      throw new Error('Geçersiz sayısal proje değeri: sonlu olmayan sayı tespit edildi.');
    }
    if (!item || typeof item !== 'object') {
      return;
    }
    if (seen.has(item)) {
      throw new Error('Döngülü proje verisi tespit edildi.');
    }
    seen.add(item);

    if (Array.isArray(item)) {
      const ownKeys = Object.getOwnPropertyNames(item);
      for (const key of ownKeys) {
        if (FORBIDDEN_KEYS.has(key)) {
          throw new Error(`Güvenlik Uyarısı: Proje dosyasında yasaklı prototip anahtarı tespit edildi: '${key}'`);
        }
      }
      for (let i = 0; i < item.length; i++) {
        inspect(item[i], depth + 1);
      }
    } else {
      const record = item as Record<string, unknown>;
      const ownKeys = Object.getOwnPropertyNames(record);
      for (const key of ownKeys) {
        if (FORBIDDEN_KEYS.has(key)) {
          throw new Error(`Güvenlik Uyarısı: Proje dosyasında yasaklı prototip anahtarı tespit edildi: '${key}'`);
        }
        inspect(record[key], depth + 1);
      }
    }

    seen.delete(item);
  }

  inspect(value, 0);
}

/**
 * Shared identifier & timestamp primitives for canonical product records.
 */
export const RecordIdSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9_-]{1,160}$/, 'Identifier must contain only letters, numbers, hyphens, and underscores');
export type RecordId = z.infer<typeof RecordIdSchema>;

export const IsoTimestampSchema = z.string().refine(
  value => /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)),
  'Timestamp must be a valid ISO-8601 string with timezone offset'
);

export const CalendarDateSchema = z.string().refine(
  value => {
    if (value === '') return true;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return false;
    return new Date(parsed).toISOString().slice(0, 10) === value;
  },
  'Date must be a valid YYYY-MM-DD calendar date'
);

/**
 * Valid port physical connector types.
 * Expands legacy 'rj45', 'sfp', 'lc' with standard data center interfaces.
 */
export const PortTypeSchema = z.enum([
  'rj45',
  'sfp',
  'sfp+',
  'sfp28',
  'qsfp+',
  'qsfp28',
  'lc',
  'sc',
  'mpo',
  'dac',
  'c13',
  'c14',
  'c19',
  'c20',
  'terminal'
]);
export type PortType = z.infer<typeof PortTypeSchema>;

/**
 * Port definition on a physical faceplate.
 */
export const PortDefinitionSchema = z.object({
  id: z.string().min(1).regex(/^[a-zA-Z0-9_.-]+$/, 'Port ID must be alphanumeric, dot, hyphen, or underscore'),
  name: z.string().min(1),
  type: PortTypeSchema,
  group: z.union([z.number().int().nonnegative(), z.string()]).optional(),
  row: z.number().int().nonnegative().optional(),
  speed: z.string().optional(),
  poe: z.boolean().optional(),
  xPct: z.number().min(0).max(1).optional(), // 0..1 normalized horizontal coordinate
  yPct: z.number().min(0).max(1).optional(), // 0..1 normalized vertical coordinate
  facing: z.enum(['front', 'rear']).optional(),
  connectorGender: z.enum(['female', 'male']).optional(),
  isCombo: z.boolean().optional(),
  comboPeerPortId: z.string().optional()
});
export type PortDefinition = z.infer<typeof PortDefinitionSchema>;

/**
 * Hardware Catalog Categories.
 */
export const DeviceCategorySchema = z.enum([
  'router',
  'switch',
  'server',
  'patch-panel',
  'pdu',
  'organizer',
  'accessory',
  'blank',
  'fiber-switch',
  'patch',
  'fiber',
  'compact',
  'custom',
  'shelf',
  'drawer',
  'fan'
]);
export type DeviceCategory = z.infer<typeof DeviceCategorySchema>;

/**
 * Hardware catalog item definition (Built-in or Custom).
 */
export const DeviceCatalogItemSchema = z.object({
  id: z.string().min(1).regex(/^[a-zA-Z0-9_.-]+$/, 'ID must contain only letters, numbers, hyphens, dots, and underscores'),
  name: z.string().min(1).max(150),
  category: DeviceCategorySchema,
  u: z.number().int().min(1).max(60),
  manufacturer: z.string().min(1).default('Cisco'),
  depthMm: z.number().positive().optional().default(400),
  weightKg: z.number().positive().optional(),
  powerWatts: z.number().nonnegative().optional().default(0),
  dualPsu: z.boolean().optional(),
  heatBtu: z.number().nonnegative().optional(),
  heatBtuPerHour: z.number().nonnegative().optional(),
  ports: z.array(PortDefinitionSchema).default([]),
  rearPorts: z.array(PortDefinitionSchema).optional().default([]),
  isCustom: z.boolean().optional().default(false),
  logo: z.string().optional(),
  modelTag: z.string().optional(),
  desc: z.string().optional(),
  sourceVersion: z.string().optional(),
  slots: z.array(z.any()).optional(),
  power: z.any().optional(),
  facia: z.any().optional(),
  compatibleTransceivers: z.array(z.string()).optional(),
  extensions: z.record(z.string(), z.unknown()).optional()
});
export type DeviceCatalogItem = z.infer<typeof DeviceCatalogItemSchema>;

/**
 * Cabinet Model catalog item schema.
 */
export const CabinetModelSchema = DeviceCatalogItemSchema.extend({
  heightMm: z.number().positive(),
  widthMm: z.number().positive(),
  depthMm: z.number().positive(),
  maxLoadKg: z.number().positive(),
  doorPerforationPct: z.number().min(0).max(100)
});
export type CabinetModel = z.infer<typeof CabinetModelSchema>;

/**
 * Pass-through port pair definition on patch panels / organizers.
 */
export const PassThroughPairSchema = z
  .object({
    from: z.string().min(1),
    to: z.string().min(1)
  })
  .passthrough();
export type PassThroughPair = z.infer<typeof PassThroughPairSchema>;

/**
 * Device instance placed within a rack cabinet.
 * Supports both modern `dev-*` IDs and legacy identifiers (e.g. `device-1`)
 * without breaking cable, observation, field event, or integration references.
 */
export const DeviceInstanceSchema = z
  .object({
    instanceId: RecordIdSchema,
    catalogId: z.string().min(1),
    rackId: z.string().min(1),
    startU: z.number().int().min(1).max(60), // 1-indexed bottom unit (EIA-310-D standard)
    uHeight: z.number().int().min(1).max(60),
    face: z.enum(['front', 'rear']).default('front'),
    name: z.string().max(200).optional(),
    customLabel: z.string().max(100).optional(),
    hostname: z.string().max(255).optional(),
    ip: z.string().max(100).optional(),
    ipAddress: z.string().max(100).optional(),
    mac: z.string().max(64).optional(),
    macAddress: z.string().max(64).optional(),
    powerWatts: z.number().nonnegative().optional(),
    assetTag: z.string().optional(),
    serialNumber: z.string().optional(),
    notes: z.string().optional(),
    portsConfig: z.record(z.string(), z.any()).optional(),
    observed: z.record(z.string(), z.unknown()).optional(),
    passThroughPairs: z.array(PassThroughPairSchema).optional(),
    extensions: z.record(z.string(), z.unknown()).optional()
  })
  .refine(
    dev => dev.startU + dev.uHeight - 1 <= 60,
    dev => ({
      message: `Device spans from U${dev.startU} to U${dev.startU + dev.uHeight - 1}, exceeding the 60U maximum rack boundary.`
    })
  );
export type DeviceInstance = z.infer<typeof DeviceInstanceSchema>;

/**
 * EIA-310-D Rack Model.
 */
export const RackModelSchema = z
  .object({
    id: z.string().min(1).regex(/^[a-zA-Z0-9_-]+$/),
    name: z.string().min(1).max(100),
    totalU: z.number().int().min(1).max(60),
    widthMm: z.number().positive().default(600),
    depthMm: z.number().positive().default(1000),
    maxLoadKg: z.number().positive().default(1000),
    positionX: z.number().default(0), // World spatial coordinate
    locationId: RecordIdSchema.nullable().optional(),
    devices: z.array(DeviceInstanceSchema).default([]),
    extensions: z.record(z.string(), z.unknown()).optional()
  })
  .refine(
    rack => {
      // 1. Boundary check: All devices must fit within rack.totalU
      for (const dev of rack.devices) {
        if (dev.startU + dev.uHeight - 1 > rack.totalU) {
          return false;
        }
      }
      return true;
    },
    rack => ({ message: `Rack '${rack.id}' has devices placed beyond total height U${rack.totalU}.` })
  )
  .refine(
    rack => {
      // 2. Physical Collision check: No overlapping U units on the same face
      const faces = ['front', 'rear'] as const;
      for (const face of faces) {
        const faceDevices = rack.devices.filter(d => d.face === face);
        for (let i = 0; i < faceDevices.length; i++) {
          const a = faceDevices[i]!;
          const aTop = a.startU + a.uHeight - 1;
          for (let j = i + 1; j < faceDevices.length; j++) {
            const b = faceDevices[j]!;
            const bTop = b.startU + b.uHeight - 1;
            // Interval overlap: [a.startU, aTop] intersects [b.startU, bTop]
            if (Math.max(a.startU, b.startU) <= Math.min(aTop, bTop)) {
              return false;
            }
          }
        }
      }
      return true;
    },
    rack => ({ message: `Rack '${rack.id}' contains physically overlapping devices on the same mounting face.` })
  );
export type RackModel = z.infer<typeof RackModelSchema>;

/**
 * Cable Endpoint Reference.
 */
export const CableEndpointSchema = z.object({
  rackId: z.string().min(1),
  deviceInstanceId: z.string().min(1),
  portId: z.string().min(1),
  face: z.enum(['front', 'rear']).default('front'),
  label: z.string().max(200).optional(),
  extensions: z.record(z.string(), z.unknown()).optional()
});
export type CableEndpoint = z.infer<typeof CableEndpointSchema>;

/**
 * Standard Cable Run.
 */
export const CableRunSchema = z
  .object({
    id: z.string().min(1).regex(/^[a-zA-Z0-9_-]+$/),
    name: z.string().max(200).optional(),
    from: CableEndpointSchema,
    to: CableEndpointSchema,
    color: z.string(),
    category: z.enum(['copper', 'fiber', 'dac', 'power']).default('copper'),
    routingStyle: z.enum(['structured', 'direct']).default('structured'),
    ductSide: z.enum(['auto', 'left', 'right']).optional(),
    role: z.string().optional(),
    medium: z.string().max(100).optional(),
    lengthMeters: z.number().nonnegative('Cable length must be non-negative').optional().default(1.5),
    estimatedLengthMeters: z.number().nonnegative().nullable().optional(),
    measuredLengthMeters: z.number().nonnegative().nullable().optional(),
    purchaseLengthMeters: z.number().nonnegative().nullable().optional(),
    note: z.string().max(64000).optional(),
    notes: z.string().optional(),
    extensions: z.record(z.string(), z.unknown()).optional()
  })
  .refine(
    c => !(c.from.rackId === c.to.rackId && c.from.deviceInstanceId === c.to.deviceInstanceId && c.from.portId === c.to.portId),
    { message: 'A cable cannot connect a port to itself.' }
  );
export type CableRun = z.infer<typeof CableRunSchema>;

/**
 * Canonical Entity Reference used across field/product records.
 */
export const EntityKindSchema = z.enum(['project', 'location', 'rack', 'device', 'cable']);
export type EntityKind = z.infer<typeof EntityKindSchema>;

export const EntityRefSchema = z.object({
  kind: EntityKindSchema,
  id: RecordIdSchema
});
export type EntityRef = z.infer<typeof EntityRefSchema>;

const ProjectRecordBaseFields = {
  id: RecordIdSchema,
  projectId: RecordIdSchema.optional(),
  name: z.string().max(2000).optional(),
  note: z.string().max(64000).optional(),
  entityRef: EntityRefSchema.optional(),
  recordedAt: IsoTimestampSchema.optional(),
  collectedAt: IsoTimestampSchema.optional(),
  createdAt: IsoTimestampSchema.optional()
};

/**
 * Physical Site Hierarchy Locations (site -> building -> floor -> room).
 */
export const LocationKindSchema = z.enum(['site', 'building', 'floor', 'room']);
export type LocationKind = z.infer<typeof LocationKindSchema>;

export const LocationRecordSchema = z
  .object({
    ...ProjectRecordBaseFields,
    kind: LocationKindSchema.optional(),
    parentId: RecordIdSchema.nullable().optional()
  })
  .passthrough();
export type LocationRecord = z.infer<typeof LocationRecordSchema>;

/**
 * Field / Inventory Observation Record.
 */
export const ObservationSubjectSchema = z
  .object({
    kind: z.enum(['device', 'port', 'cable']),
    portId: z.string().min(1).max(200).optional()
  })
  .passthrough();

export const ObservationMappingSchema = z
  .object({
    status: z.enum(['matched', 'ambiguous', 'unmatched']),
    candidateIds: z.array(RecordIdSchema).max(MAX_COLLECTION_ROWS),
    reason: z.string().optional()
  })
  .passthrough();

export const ObservationRecordSchema = z
  .object({
    ...ProjectRecordBaseFields,
    observationVersion: z.literal(1).optional(),
    receivedAt: IsoTimestampSchema.optional(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    subject: ObservationSubjectSchema.optional(),
    mapping: ObservationMappingSchema.optional(),
    parentObservationId: RecordIdSchema.optional(),
    source: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    raw: z.record(z.string(), z.unknown()).optional(),
    normalized: z.record(z.string(), z.unknown()).optional()
  })
  .passthrough();
export type ObservationRecord = z.infer<typeof ObservationRecordSchema>;

/**
 * Field Installation / Labeling / Test Event Record.
 */
export const FieldEventResultSchema = z.enum(['unknown', 'pass', 'fail', 'partial', 'not-tested']);
export type FieldEventResult = z.infer<typeof FieldEventResultSchema>;

export const FieldEventRecordSchema = z
  .object({
    ...ProjectRecordBaseFields,
    fieldEventVersion: z.literal(1).optional(),
    technician: z.string().max(200).optional(),
    receivedAt: IsoTimestampSchema.optional(),
    scope: z.record(z.string(), z.unknown()).optional(),
    parentEventId: RecordIdSchema.optional(),
    reason: z.string().max(2000).optional(),
    kind: z.string().max(2000).optional(),
    result: FieldEventResultSchema.optional(),
    expectedRevision: z.number().int().nonnegative().optional(),
    evidenceIds: z.array(RecordIdSchema).optional()
  })
  .passthrough();
export type FieldEventRecord = z.infer<typeof FieldEventRecordSchema>;

/**
 * Evidence Attachment Reference Record.
 */
export const EvidenceMimeSchema = z.enum([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json'
]);
export type EvidenceMime = z.infer<typeof EvidenceMimeSchema>;

export const EvidenceRefRecordSchema = z
  .object({
    ...ProjectRecordBaseFields,
    blobId: RecordIdSchema.optional(),
    filename: z.string().max(2000).optional(),
    bytes: z.number().int().min(0).max(MAX_EVIDENCE_BYTES).optional(),
    mime: EvidenceMimeSchema.optional(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional()
  })
  .passthrough();
export type EvidenceRefRecord = z.infer<typeof EvidenceRefRecordSchema>;

/**
 * Handover Sign-Off / Package Record.
 */
export const HandoverRecordSchema = z
  .object({
    ...ProjectRecordBaseFields,
    revision: z.number().int().nonnegative().optional(),
    status: z.string().max(2000).optional()
  })
  .passthrough();
export type HandoverRecord = z.infer<typeof HandoverRecordSchema>;

/**
 * External System Integration Mapping (e.g. NetBox, DCIM, CMDB).
 */
export const IntegrationMappingRecordSchema = z
  .object({
    ...ProjectRecordBaseFields,
    sourceSystem: z.string().max(2000).optional(),
    sourceInstance: z.string().max(2000).optional(),
    externalId: z.string().max(2000).optional()
  })
  .passthrough();
export type IntegrationMappingRecord = z.infer<typeof IntegrationMappingRecordSchema>;

/**
 * Project Metadata.
 */
export const ProjectMetadataSchema = z.object({
  id: z.string().optional(),
  name: z.string().max(2000).optional(),
  projectName: z.string().optional(),
  customer: z.string().max(2000).optional(),
  owner: z.string().max(2000).optional(),
  status: z.string().max(2000).optional(),
  targetDate: CalendarDateSchema.optional(),
  migratedFrom: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  author: z.string().optional().default('Network Engineer'),
  company: z.string().optional(),
  notes: z.string().optional(),
  generator: z.string().default('Cisco 42U Rack & Cabling Studio v3'),
  schemaVersion: z.union([z.string(), z.number()]).optional(),
  extensions: z.record(z.string(), z.unknown()).optional()
});
export type ProjectMetadata = z.infer<typeof ProjectMetadataSchema>;

/**
 * View mode in 2D Rack Studio.
 */
export const ViewModeSchema = z.enum(['single', 'multi']);
export type ViewMode = z.infer<typeof ViewModeSchema>;

/**
 * Internal V3 project body schema (validated after raw-payload security guard).
 */
const ProjectBodySchemaV3 = z
  .object({
    schemaVersion: z.literal(3),
    id: z.string().min(1),
    name: z.string().min(1).max(150),
    revision: z.number().int().nonnegative().optional(),
    metadata: ProjectMetadataSchema,
    activeRackId: z.string().min(1),
    viewMode: ViewModeSchema.optional(),
    cableRoutingMode: z.enum(['structured', 'direct']).optional(),
    portGeometryOverrides: z.record(z.string(), z.unknown()).optional(),
    racks: z.array(RackModelSchema).min(1, 'Project must contain at least one rack cabinet'),
    cables: z.array(CableRunSchema).default([]),
    customCatalog: z.record(z.string(), DeviceCatalogItemSchema).default({}),
    locations: z.array(LocationRecordSchema).max(MAX_COLLECTION_ROWS).optional(),
    observations: z.array(ObservationRecordSchema).max(MAX_COLLECTION_ROWS).optional(),
    fieldEvents: z.array(FieldEventRecordSchema).max(MAX_COLLECTION_ROWS).optional(),
    evidenceRefs: z.array(EvidenceRefRecordSchema).max(MAX_COLLECTION_ROWS).optional(),
    handoverRecords: z.array(HandoverRecordSchema).max(MAX_COLLECTION_ROWS).optional(),
    integrationMappings: z.array(IntegrationMappingRecordSchema).max(MAX_COLLECTION_ROWS).optional(),
    catalogContext: z.record(z.string(), z.unknown()).optional(),
    extensions: z.record(z.string(), z.unknown()).optional(),
    checksum: z.string().optional(),
    legacyExtensions: z.record(z.string(), z.any()).optional()
  })
  .refine(
    p => p.racks.some(r => r.id === p.activeRackId),
    p => ({ message: `Active rack ID '${p.activeRackId}' does not exist in the project rack collection.` })
  )
  .refine(
    p => {
      // Unique device instance IDs across entire multi-rack project
      const instanceIds = new Set<string>();
      for (const r of p.racks) {
        for (const d of r.devices) {
          if (instanceIds.has(d.instanceId)) return false;
          instanceIds.add(d.instanceId);
        }
      }
      return true;
    },
    { message: 'Duplicate device instance ID found across racks.' }
  )
  .refine(
    p => {
      // Unique rack IDs
      const rackIds = new Set<string>();
      for (const r of p.racks) {
        if (rackIds.has(r.id)) return false;
        rackIds.add(r.id);
      }
      return true;
    },
    { message: 'Duplicate rack ID found.' }
  )
  .refine(
    p => {
      // Port Mutual Exclusion: Each physical port can connect at most ONE cable endpoint
      const portUsage = new Set<string>();
      for (const c of p.cables) {
        const fromKey = `${c.from.rackId}:${c.from.deviceInstanceId}:${c.from.face}:${c.from.portId}`;
        const toKey = `${c.to.rackId}:${c.to.deviceInstanceId}:${c.to.face}:${c.to.portId}`;
        if (portUsage.has(fromKey) || portUsage.has(toKey)) {
          return false;
        }
        portUsage.add(fromKey);
        portUsage.add(toKey);
      }
      return true;
    },
    { message: 'Port collision: One or more ports are connected to multiple cables.' }
  )
  .superRefine((p, ctx) => {
    const collectionEntries: Array<[string, Array<{ id: string; projectId?: string }> | undefined]> = [
      ['locations', p.locations],
      ['observations', p.observations],
      ['fieldEvents', p.fieldEvents],
      ['evidenceRefs', p.evidenceRefs],
      ['handoverRecords', p.handoverRecords],
      ['integrationMappings', p.integrationMappings]
    ];

    const idsByCollection = new Map<string, Set<string>>();
    for (const [colName, rows] of collectionEntries) {
      if (!rows) continue;
      const seen = new Set<string>();
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!;
        if (seen.has(row.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [colName, i, 'id'],
            message: `Duplicate record ID '${row.id}' in ${colName}.`
          });
        }
        seen.add(row.id);
        if (row.projectId !== undefined && row.projectId !== p.id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [colName, i, 'projectId'],
            message: `Record '${row.id}' in ${colName} belongs to project '${row.projectId}', expected '${p.id}'.`
          });
        }
      }
      idsByCollection.set(colName, seen);
    }

    // Location hierarchy & acyclicity
    const locationList = p.locations ?? [];
    const locationsMap = new Map(locationList.map(loc => [loc.id, loc]));
    const locationKinds: LocationKind[] = ['site', 'building', 'floor', 'room'];

    for (let i = 0; i < locationList.length; i++) {
      const loc = locationList[i]!;
      if (loc.parentId !== undefined && loc.parentId !== null) {
        const parent = locationsMap.get(loc.parentId);
        if (!parent || parent.id === loc.id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['locations', i, 'parentId'],
            message: `Invalid location parentId '${loc.parentId}' on '${loc.id}'.`
          });
          continue;
        }
        if (loc.kind && parent.kind && locationKinds.indexOf(parent.kind) >= locationKinds.indexOf(loc.kind)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['locations', i, 'parentId'],
            message: `Location hierarchy violation: '${parent.kind}' cannot be parent of '${loc.kind}'.`
          });
        }
        const visited = new Set<string>([loc.id]);
        let cursor: LocationRecord | undefined = parent;
        while (cursor) {
          if (visited.has(cursor.id) || visited.size > MAX_PROJECT_DEPTH) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['locations', i, 'parentId'],
              message: `Location cycle or depth limit exceeded starting at '${loc.id}'.`
            });
            break;
          }
          visited.add(cursor.id);
          cursor = cursor.parentId ? locationsMap.get(cursor.parentId) : undefined;
        }
      }
    }

    // Rack location references
    for (let i = 0; i < p.racks.length; i++) {
      const rack = p.racks[i]!;
      if (rack.locationId !== undefined && rack.locationId !== null) {
        const room = locationsMap.get(rack.locationId);
        if (!room || (room.kind !== undefined && room.kind !== 'room')) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['racks', i, 'locationId'],
            message: `Rack '${rack.id}' references invalid or non-room location '${rack.locationId}'.`
          });
        }
      }
    }

    // Field event contracts
    const evidenceIds = idsByCollection.get('evidenceRefs') ?? new Set<string>();
    const fieldEvents = p.fieldEvents ?? [];
    for (let i = 0; i < fieldEvents.length; i++) {
      const ev = fieldEvents[i]!;
      if (ev.expectedRevision !== undefined && p.revision !== undefined && ev.expectedRevision > p.revision) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fieldEvents', i, 'expectedRevision'],
          message: `Field event '${ev.id}' expectedRevision (${ev.expectedRevision}) exceeds project revision (${p.revision}).`
        });
      }
      if (ev.evidenceIds !== undefined) {
        if (new Set(ev.evidenceIds).size !== ev.evidenceIds.length || ev.evidenceIds.some(eid => !evidenceIds.has(eid))) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fieldEvents', i, 'evidenceIds'],
            message: `Field event '${ev.id}' references missing or duplicate evidence IDs.`
          });
        }
      }
      if (ev.fieldEventVersion !== undefined) {
        const validKind = ev.kind === 'installed' || ev.kind === 'labeled' || ev.kind === 'test';
        const validEntity = ev.entityRef && (ev.entityRef.kind === 'device' || ev.entityRef.kind === 'cable');
        const validTech = typeof ev.technician === 'string' && ev.technician.trim().length > 0 && ev.technician.length <= 200;
        if (
          !validKind ||
          !ev.result ||
          !validEntity ||
          !ev.recordedAt ||
          !ev.receivedAt ||
          !ev.scope ||
          !validTech ||
          !Array.isArray(ev.evidenceIds)
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fieldEvents', i],
            message: `Field event '${ev.id}' fails version 1 required contract fields.`
          });
        } else {
          if (ev.parentEventId) {
            const parentIdx = fieldEvents.findIndex(other => other.id === ev.parentEventId);
            const parent = parentIdx >= 0 ? fieldEvents[parentIdx] : undefined;
            if (
              !parent ||
              parentIdx >= i ||
              parent.kind !== ev.kind ||
              parent.entityRef?.id !== ev.entityRef?.id ||
              parent.entityRef?.kind !== ev.entityRef?.kind ||
              !ev.reason?.trim()
            ) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['fieldEvents', i, 'parentEventId'],
                message: `Field event '${ev.id}' has invalid correction reference '${ev.parentEventId}'.`
              });
            }
          }
          if (ev.kind === 'test' && ev.result === 'pass' && ev.evidenceIds.length === 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['fieldEvents', i, 'evidenceIds'],
              message: `Passing test field event '${ev.id}' requires at least one evidence attachment.`
            });
          }
        }
      }
    }

    // Observation v1 contracts
    const observations = p.observations ?? [];
    for (let i = 0; i < observations.length; i++) {
      const obs = observations[i]!;
      if (obs.observationVersion !== undefined) {
        const srcObj = obs.source && typeof obs.source === 'object' && !Array.isArray(obs.source)
          ? (obs.source as Record<string, unknown>)
          : null;
        const validCore =
          typeof obs.contentHash === 'string' &&
          /^[a-f0-9]{64}$/.test(obs.contentHash) &&
          !!obs.receivedAt &&
          !!obs.raw &&
          !!obs.normalized &&
          !!srcObj &&
          typeof srcObj.system === 'string';
        const validFile =
          !srcObj ||
          srcObj.system !== 'file' ||
          (typeof srcObj.filename === 'string' &&
            typeof srcObj.sha256 === 'string' &&
            /^[a-f0-9]{64}$/.test(srcObj.sha256));
        const validSubject =
          !!obs.subject &&
          (obs.subject.kind !== 'port' || (typeof obs.subject.portId === 'string' && obs.subject.portId.length > 0 && obs.subject.portId.length <= 200));
        const validMapping =
          !!obs.mapping &&
          (obs.mapping.status === 'matched') === !!obs.entityRef &&
          (!obs.entityRef || obs.entityRef.kind === (obs.subject?.kind === 'cable' ? 'cable' : 'device'));

        if (!validCore || !validFile || !validSubject || !validMapping) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['observations', i],
            message: `Observation '${obs.id}' fails version 1 contract.`
          });
        }
      }
    }

    // Handover revision bounds
    const handovers = p.handoverRecords ?? [];
    for (let i = 0; i < handovers.length; i++) {
      const hr = handovers[i]!;
      if (hr.revision !== undefined && p.revision !== undefined && hr.revision > p.revision) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['handoverRecords', i, 'revision'],
          message: `Handover record '${hr.id}' revision (${hr.revision}) exceeds project revision (${p.revision}).`
        });
      }
    }

    // Integration mapping external key uniqueness
    const mappings = p.integrationMappings ?? [];
    const seenExternalKeys = new Set<string>();
    for (let i = 0; i < mappings.length; i++) {
      const m = mappings[i]!;
      if (m.sourceSystem && m.sourceInstance && m.externalId) {
        const key = JSON.stringify([m.sourceSystem, m.sourceInstance, m.externalId]);
        if (seenExternalKeys.has(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['integrationMappings', i, 'externalId'],
            message: `Duplicate external integration mapping key (${m.sourceSystem}/${m.sourceInstance}/${m.externalId}).`
          });
        }
        seenExternalKeys.add(key);
      }
    }
  });

/**
 * Master Project Schema V3.
 * Inspects the raw input for prototype pollution, non-finite numbers, cycles,
 * and excessive depth BEFORE object parsing strips unknown keys.
 */
export const ProjectSchemaV3 = z
  .unknown()
  .superRefine((raw, ctx) => {
    try {
      assertSafeProjectPayload(raw);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : String(err)
      });
    }
  })
  .pipe(ProjectBodySchemaV3);

export type ProjectV3 = z.infer<typeof ProjectSchemaV3>;

/**
 * Canonical empty defaults for additive V3 product fields.
 */
export function withCanonicalProjectDefaults(project: ProjectV3): ProjectV3 {
  return {
    ...project,
    revision: project.revision ?? 0,
    viewMode: project.viewMode ?? 'single',
    cableRoutingMode: project.cableRoutingMode ?? 'structured',
    portGeometryOverrides: project.portGeometryOverrides ?? {},
    locations: project.locations ?? [],
    observations: project.observations ?? [],
    fieldEvents: project.fieldEvents ?? [],
    evidenceRefs: project.evidenceRefs ?? [],
    handoverRecords: project.handoverRecords ?? [],
    integrationMappings: project.integrationMappings ?? [],
    catalogContext: project.catalogContext ?? {},
    extensions: project.extensions ?? {}
  };
}
